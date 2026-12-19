"""FastAPI entry point: REST API, WebSocket /ws/live, and static React serving."""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import logging
from pathlib import Path
from typing import Any, Literal, Optional
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import pandas as pd
from pydantic import BaseModel, ValidationError

from app.config import get_settings
from app.database import Database
from app.mqtt_bridge import MqttBridge
from app.path_recorder import PathRecorderManager
from app.recorder import TelemetryRecorder
from app.route_importer import parse_route_file, resolve_waypoints_to_local_en
from app.schemas import (
    ManualCommand,
    ManualCommandRequest,
    MissionCommand,
    MissionCommandRequest,
    PathRecorderCaptureRequest,
    PathRecorderSimplifyRequest,
    PathRecorderStartRequest,
    PathRecorderStopRequest,
    PhoneGpsPayload,
    RouteCommand,
    RouteCreateRequest,
    Waypoint,
    GeoWaypoint,
    WsEnvelope,
)
from app.ws_manager import WebSocketManager

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")

# shared singletons for FastAPI lifespan
settings = get_settings()
db = Database(settings.sqlite_db_path)
recorder = TelemetryRecorder(settings.exports_dir)
path_recorder = PathRecorderManager()
ws_manager = WebSocketManager()
mqtt_bridge = MqttBridge(
    settings=settings,
    db=db,
    recorder=recorder,
    ws_manager=ws_manager,
    path_recorder=path_recorder,
)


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
        "phone_gps": mqtt_bridge.get_phone_gps_status(),
    }


PHONE_GPS_MAX_ACCURACY_M = 25.0


@app.post("/api/gps/phone")
async def ingest_phone_gps(payload: PhoneGpsPayload) -> dict[str, Any]:
    if payload.accuracy_m > PHONE_GPS_MAX_ACCURACY_M:
        return {
            "accepted": False,
            "reason": "low_accuracy",
            "accuracy_m": round(payload.accuracy_m, 2),
            "max_accuracy_m": PHONE_GPS_MAX_ACCURACY_M,
            "status": mqtt_bridge.get_phone_gps_status(),
        }
    return await mqtt_bridge.publish_external_gps(payload)


@app.get("/api/gps/phone/status")
async def get_phone_gps_status() -> dict[str, Any]:
    return mqtt_bridge.get_phone_gps_status()


@app.get("/api/routes")
async def list_routes() -> list[dict[str, Any]]:
    return await db.list_routes()


@app.post("/api/routes", status_code=201)
async def create_route(payload: RouteCreateRequest) -> dict[str, Any]:
    return await db.create_route(payload)

@app.post("/api/routes/import", status_code=201)
async def import_route(
    file: UploadFile = File(...),
    name: Optional[str] = Form(default=None),
) -> dict[str, Any]:
    raw_bytes = await file.read()
    try:
        route_req = parse_route_file(
            filename=file.filename or "route.json",
            raw_bytes=raw_bytes,
            route_name=name,
        )
    except (ValueError, KeyError, ValidationError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return await db.create_route(route_req)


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

    try:
        waypoints = resolve_waypoints_to_local_en(
            route, mqtt_bridge.origin_lat, mqtt_bridge.origin_lon
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    cmd = RouteCommand(
        cmd_id=f"cmd-{uuid.uuid4().hex[:8]}",
        route_id=route["id"],
        waypoints=waypoints,
    )
    
    try:
        ack = await mqtt_bridge.send_route(cmd)
    except ConnectionError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except (TimeoutError, asyncio.TimeoutError) as exc:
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
    except (TimeoutError, asyncio.TimeoutError) as exc:
        raise HTTPException(status_code=504, detail="Timed out waiting for robot/ack (3s).") from exc

    # syncrhonize experiment recording state with robot mission state
    if action_str == "START" and ack.accepted and exp_id is not None and not recorder.is_recording:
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


@app.post("/api/missions/manual")
async def send_manual_command(payload: ManualCommandRequest) -> dict[str, Any]:
    cmd = ManualCommand(
        cmd_id=f"man-{uuid.uuid4().hex[:8]}",
        vx=payload.vx,
        vy=payload.vy,
        wz=payload.wz,
    )
    try:
        await mqtt_bridge.send_manual_command(cmd)
    except ConnectionError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"sent": True, "cmd_id": cmd.cmd_id}


# ------------------------------------------------------------------
# Teach-and-Repeat Path Recorder API (Static mean/stdev + Continuous RDP)
# ------------------------------------------------------------------

@app.get("/api/path-recorder/status")
async def get_path_recorder_status() -> dict[str, Any]:
    return path_recorder.status()


@app.post("/api/path-recorder/start")
async def start_path_recorder(
    payload: Optional[PathRecorderStartRequest] = None,
) -> dict[str, Any]:
    if _is_robot_running():
        raise HTTPException(status_code=409, detail="Cannot record path while robot is RUNNING.")
    mode = payload.mode if payload else "static"
    return path_recorder.start(mode)


@app.post("/api/path-recorder/capture-point")
async def capture_path_recorder_point(
    payload: Optional[PathRecorderCaptureRequest] = None,
) -> dict[str, Any]:
    req = payload or PathRecorderCaptureRequest()
    try:
        return await path_recorder.capture_static_point(
            duration_s=req.duration_s,
            target_speed_mps=req.target_speed_mps,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/path-recorder/accept-point")
async def accept_path_recorder_point() -> dict[str, Any]:
    try:
        return path_recorder.accept_static_point()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/path-recorder/stop")
async def stop_path_recorder(
    payload: Optional[PathRecorderStopRequest] = None,
) -> dict[str, Any]:
    req = payload or PathRecorderStopRequest()
    return path_recorder.stop(
        epsilon_m=req.epsilon_m,
        target_speed_mps=req.target_speed_mps,
    )


@app.post("/api/path-recorder/simplify")
async def simplify_recorded_path(
    payload: Optional[PathRecorderSimplifyRequest] = None,
) -> dict[str, Any]:
    req = payload or PathRecorderSimplifyRequest()
    try:
        return path_recorder.simplify(
            epsilon_m=req.epsilon_m,
            target_speed_mps=req.target_speed_mps,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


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

class ManualRecordingStartRequest(BaseModel):
    route_id: Optional[str] = None


@app.post("/api/recording/start", status_code=201)
async def start_manual_recording(
    payload: Optional[ManualRecordingStartRequest] = None,
) -> dict[str, Any]:
    if recorder.is_recording:
        raise HTTPException(status_code=409, detail="Recording is already active.")

    exp_id = f"exp-manual-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}"
    route_id = (payload.route_id if payload else None) or mqtt_bridge.latest_status.active_route_id
    csv_path, pq_path = recorder.start(exp_id)
    exp = await db.create_experiment(
        route_id=route_id,
        csv_path=csv_path,
        parquet_path=pq_path,
        experiment_id=exp_id,
    )
    return exp


@app.post("/api/recording/stop")
async def stop_manual_recording() -> dict[str, Any]:
    if not recorder.is_recording:
        raise HTTPException(status_code=409, detail="No active recording session.")

    summary = recorder.stop()
    if summary["experiment_id"]:
        await db.finish_experiment(
            experiment_id=summary["experiment_id"],
            finish_state="MANUAL_STOP",
            sample_count=summary["sample_count"],
            metrics=summary["metrics"],
        )
    return summary


@app.delete("/api/experiments/{exp_id}")
async def delete_experiment(exp_id: str) -> dict[str, Any]:
    if _is_robot_running() or recorder.active_exp_id == exp_id:
        raise HTTPException(
            status_code=409,
            detail="Cannot delete experiment while robot is RUNNING or recording is active.",
        )

    exp = await db.delete_experiment(exp_id)
    if exp is None:
        raise HTTPException(status_code=404, detail="Experiment not found.")

    for key in ("csv_path", "parquet_path"):
        if exp.get(key):
            Path(exp[key]).unlink(missing_ok=True)

    return {"deleted": True, "experiment_id": exp_id}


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

        # Accept low-latency manual drive frames over the already-open WebSocket (zero HTTP overhead)
        while True:
            raw_text = await websocket.receive_text()
            try:
                msg = json.loads(raw_text)
            except ValueError:
                continue
            if isinstance(msg, dict) and msg.get("type") == "manual":
                try:
                    req = ManualCommandRequest(
                        vx=float(msg.get("vx", 0.0)),
                        vy=float(msg.get("vy", 0.0)),
                        wz=float(msg.get("wz", 0.0)),
                    )
                    cmd = ManualCommand(
                        cmd_id=f"ws-{uuid.uuid4().hex[:8]}",
                        vx=req.vx,
                        vy=req.vy,
                        wz=req.wz,
                    )
                    await mqtt_bridge.send_manual_command(cmd)
                except (ValidationError, ValueError, TypeError, ConnectionError):
                    pass
    except WebSocketDisconnect:
        pass
    finally:
        ws_manager.disconnect(websocket)


# deliver builded React frontend if it exists, otherwise just serve FastAPI endpoints
if settings.frontend_dist_dir.exists():
    @app.get("/phone-gps")
    async def serve_phone_gps_page() -> FileResponse:
        return FileResponse(settings.frontend_dist_dir / "index.html")

    app.mount("/", StaticFiles(directory=settings.frontend_dist_dir, html=True), name="frontend")