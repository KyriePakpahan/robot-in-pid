"""FastAPI entry point: REST API, WebSocket /ws/live, and static React serving."""

from contextlib import asynccontextmanager
from datetime import datetime, timezone
import logging
from pathlib import Path
from typing import Any, Literal
import uuid

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import pandas as pd
from pydantic import BaseModel

from app.config import get_settings
from app.database import Database
from app.mqtt_bridge import MqttBridge
from app.recorder import TelemetryRecorder
from app.schemas import (
    MissionCommand,
    MissionCommandRequest,
    RouteCommand,
    RouteCreateRequest,
    Waypoint,
    WsEnvelope,
)
from app.ws_manager import WebSocketManager

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")

# shared singletons for FastAPI lifespan
settings = get_settings()
db = Database(settings.sqlite_db_path)
recorder = TelemetryRecorder(settings.exports_dir)
ws_manager = WebSocketManager()
mqtt_bridge = MqttBridge(settings=settings, db=db, recorder=recorder, ws_manager=ws_manager)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Startup & shutdown lifecycle hook for FastAPI."""
    settings.ensure_directories()
    await db.init_db()
    await mqtt_bridge.start()
    yield
    if recorder.is_recording:
        summary = recorder.stop()
        if summary["experiment_id"]:
            await db.finish_experiment(
                experiment_id=summary["experiment_id"],
                finish_state="STOPPED",
                sample_count=summary["sample_count"],
                metrics=summary["metrics"],
            )
    await mqtt_bridge.stop()


app = FastAPI(title="Smart Mecanum Transporter IoT Backend", lifespan=lifespan)

# gain access from vite dev server (localhost:5173) or any other origin for testing purposes
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _is_robot_running() -> bool:
    st = mqtt_bridge.latest_status.mission_state
    return st is not None and st.value == "RUNNING"


class UploadRouteRequest(BaseModel):
    route_id: str


# ------------------------------------------------------------------
# 1. Health & Routes API (PRD Section 5.2)
# ------------------------------------------------------------------

@app.get("/api/health")
async def get_health() -> dict[str, Any]:
    return {
        "status": "ok",
        "broker_connected": mqtt_bridge.broker_connected,
        "robot_status": mqtt_bridge.latest_status.model_dump(mode="json"),
        "ws_clients": ws_manager.active_count,
        "is_recording": recorder.is_recording,
    }


@app.get("/api/routes")
async def list_routes() -> list[dict[str, Any]]:
    return await db.list_routes()


@app.post("/api/routes", status_code=201)
async def create_route(payload: RouteCreateRequest) -> dict[str, Any]:
    return await db.create_route(payload)


@app.delete("/api/routes/{route_id}")
async def delete_route(route_id: str) -> dict[str, Any]:
    if _is_robot_running():
        raise HTTPException(status_code=409, detail="Cannot delete route while robot is RUNNING.")
    deleted = await db.delete_route(route_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Route not found.")
    return {"deleted": True, "route_id": route_id}


# mission control endpoints: upload route, start/stop mission, and manage experiment recording

@app.post("/api/missions/upload-route")
async def upload_route(payload: UploadRouteRequest) -> dict[str, Any]:
    if _is_robot_running():
        raise HTTPException(status_code=409, detail="Cannot upload route while robot is RUNNING.")

    route = await db.get_route(payload.route_id)
    if route is None:
        raise HTTPException(status_code=404, detail="Route not found.")

    cmd = RouteCommand(
        cmd_id=f"cmd-{uuid.uuid4().hex[:8]}",
        route_id=route["id"],
        waypoints=[Waypoint(**wp) for wp in route["waypoints"]],
    )
    try:
        ack = await mqtt_bridge.send_route(cmd)
    except ConnectionError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail="Timed out waiting for robot/ack (3s).") from exc

    return {"cmd_id": cmd.cmd_id, "ack": ack.model_dump(mode="json")}


@app.post("/api/missions/command")
async def send_mission_command(payload: MissionCommandRequest) -> dict[str, Any]:
    action_str = payload.action.value
    exp_id: str | None = None

    if action_str == "START":
        exp_id = f"exp-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}"

    cmd = MissionCommand(
        cmd_id=f"cmd-{uuid.uuid4().hex[:8]}",
        action=payload.action,
        experiment_id=exp_id,
    )

    try:
        ack = await mqtt_bridge.send_mission_command(cmd)
    except ConnectionError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail="Timed out waiting for robot/ack (3s).") from exc

    # syncrhonize experiment recording state with robot mission state
    if action_str == "START" and ack.accepted and exp_id is not None:
        csv_path, pq_path = recorder.start(exp_id)
        await db.create_experiment(
            route_id=mqtt_bridge.latest_status.active_route_id,
            csv_path=csv_path,
            parquet_path=pq_path,
            experiment_id=exp_id,
        )
    elif action_str in {"STOP", "ESTOP"} and recorder.is_recording:
        summary = recorder.stop()
        if summary["experiment_id"]:
            await db.finish_experiment(
                experiment_id=summary["experiment_id"],
                finish_state=action_str,
                sample_count=summary["sample_count"],
                metrics=summary["metrics"],
            )

    return {"cmd_id": cmd.cmd_id, "experiment_id": exp_id, "ack": ack.model_dump(mode="json")}


# experimental endpoints for telemetry recording and metrics computation 

@app.get("/api/experiments")
async def list_experiments() -> list[dict[str, Any]]:
    return await db.list_experiments()


@app.get("/api/experiments/{exp_id}/telemetry")
async def get_experiment_telemetry(exp_id: str) -> dict[str, Any]:
    exp = await db.get_experiment(exp_id)
    if exp is None:
        raise HTTPException(status_code=404, detail="Experiment not found.")

    csv_path = Path(exp["csv_path"])
    if not csv_path.exists():
        raise HTTPException(status_code=404, detail="Telemetry CSV file not found.")

    df = pd.read_csv(csv_path)
    # conver NaN to None for JSON serialization
    records = df.where(pd.notnull(df), None).to_dict(orient="records")
    return {"experiment": exp, "samples": records}


@app.get("/api/experiments/{exp_id}/export")
async def export_experiment(
    exp_id: str,
    format: Literal["csv", "parquet"] = Query(default="csv"),
) -> FileResponse:
    exp = await db.get_experiment(exp_id)
    if exp is None:
        raise HTTPException(status_code=404, detail="Experiment not found.")

    file_path = Path(exp["csv_path"] if format == "csv" else exp["parquet_path"])
    if not file_path.exists():
        raise HTTPException(status_code=404, detail=f"Export file ({format}) not found.")

    media_type = "text/csv" if format == "csv" else "application/octet-stream"
    return FileResponse(path=file_path, filename=file_path.name, media_type=media_type)


# websocket livestream for telemetry, status, and ack messages 

@app.websocket("/ws/live")
async def ws_live(websocket: WebSocket) -> None:
    await ws_manager.connect(websocket)
    try:
        # send initial status message to new client
        initial = WsEnvelope(
            type="status",
            data=mqtt_bridge.latest_status.model_dump(mode="json"),
        )
        await websocket.send_text(initial.model_dump_json())

        # just keep the connection open and ignore any messages from the client
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnect(websocket)


# deliver builded React frontend if it exists, otherwise just serve FastAPI endpoints
if settings.frontend_dist_dir.exists():
    app.mount("/", StaticFiles(directory=settings.frontend_dist_dir, html=True), name="frontend")