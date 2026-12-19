import asyncio
import json
import logging
import math
import os
import time
from typing import Any, Optional

import aiomqtt
from pydantic import ValidationError

from app.config import MqttTopics, Settings
from app.database import Database
from app.path_recorder import PathRecorderManager
from app.recorder import TelemetryRecorder, latlon_to_local_en
from app.schemas import (
    ConnState,
    HeartbeatPayload,
    ManualCommand,
    MissionCommand,
    PhoneGpsPayload,
    RobotAck,
    RobotStatus,
    RobotTelemetry,
    RouteCommand,
)
from app.ws_manager import WebSocketManager

logger = logging.getLogger(__name__)

TERMINAL_STATES = {"COMPLETED", "STOPPED", "ESTOP", "FAULT"}

class MqttBridge:
    def __init__(
        self,
        settings: Settings,
        db: Database,
        recorder: TelemetryRecorder,
        ws_manager: WebSocketManager,
        path_recorder: Optional[PathRecorderManager] = None,
    ) -> None:
        self.settings = settings
        self.db = db
        self.recorder = recorder
        self.ws_manager = ws_manager
        self.path_recorder = path_recorder

        self.broker_connected: bool = False
        self.latest_status: RobotStatus = RobotStatus(conn_state=ConnState.OFFLINE)
        self.origin_lat: Optional[float] = None
        self.origin_lon: Optional[float] = None

        self._client: Optional[aiomqtt.Client] = None
        self._tasks: list[asyncio.Task[Any]] = []
        self._stop_event = asyncio.Event()
        self._heartbeat_seq: int = 0
        self._pending_acks: dict[str, asyncio.Future[RobotAck]] = {}
        self._phone_gps_last: Optional[dict[str, Any]] = None
        self._phone_gps_rx_mono: float = 0.0
        self._phone_gps_count: int = 0

    # start background tasks for MQTT listener and hearbeat tasks
    async def start(self) -> None:
        self._stop_event.clear()
        self._tasks = [
        asyncio.create_task(self._connection_loop(), name="mqtt-listener"),
        asyncio.create_task(self._heartbeat_loop(), name="mqtt-heartbeat"),
    ]

    # cancel background tasks on FastAPI shutdown
    async def stop(self) -> None:
        self._stop_event.set()
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks.clear()
        self.broker_connected = False
        self._client = None

    """background loops for MQTT connection and heartbeat publishing"""
    async def _connection_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                async with aiomqtt.Client(
                    hostname=self.settings.mqtt_broker_host,
                    port=self.settings.mqtt_broker_port,
                    username=self.settings.mqtt_username,
                    password=self.settings.mqtt_password,
                    identifier=f"{self.settings.mqtt_client_id}-{os.getpid()}",
                ) as client:
                    self._client = client
                    self.broker_connected = True
                    logger.info(
                        "Connected to MQTT broker %s:%d",
                        self.settings.mqtt_broker_host,
                        self.settings.mqtt_broker_port,
                    )

                    await client.subscribe(MqttTopics.STATUS.topic, qos=MqttTopics.STATUS.qos)
                    await client.subscribe(MqttTopics.TELEMETRY.topic, qos=MqttTopics.TELEMETRY.qos)
                    await client.subscribe(MqttTopics.ACK.topic, qos=MqttTopics.ACK.qos)

                    async for message in client.messages:
                        await self._handle_message(
                            str(message.topic),
                            message.payload.decode("utf-8", errors="replace"),
                        )
                    
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self.broker_connected = False
                self._client = None
                logger.warning(
                    "MQTT disconnected (%s). Reconnecting in %.1fs...",
                    exc,
                    self.settings.mqtt_reconnect_interval_s,
                )
                await asyncio.sleep(self.settings.mqtt_reconnect_interval_s)

    async def _heartbeat_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                if self.broker_connected and self._client is not None:
                    self._heartbeat_seq += 1
                    hb = HeartbeatPayload(
                        seq=self._heartbeat_seq,
                        ts_unix_ms=int(time.time() * 1000),
                    )
                    await self._client.publish(
                        MqttTopics.HEARTBEAT.topic,
                        payload=hb.model_dump_json(),
                        qos=MqttTopics.HEARTBEAT.qos,
                        retain=MqttTopics.HEARTBEAT.retain,
                    )
                await asyncio.sleep(self.settings.heartbeat_interval_s)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("Heartbeat publish failed: %s", exc)
                await asyncio.sleep(self.settings.heartbeat_interval_s)

    """incoming message handlers"""
    async def _handle_message(self, topic: str, raw_payload: str) -> None:
        try:
            if topic == MqttTopics.STATUS.topic:
                await self._on_status(raw_payload)
            elif topic == MqttTopics.TELEMETRY.topic:
                await self._on_telemetry(raw_payload)
            elif topic == MqttTopics.ACK.topic:
                await self._on_ack(raw_payload)
        except ValidationError as exc:
            logger.warning("Invalid JSON payload on %s: %s", topic, exc)

    async def _on_status(self, raw_payload: str) -> None:
        status = RobotStatus.model_validate_json(raw_payload)
        self.latest_status = status

        if status.origin_set and status.origin_lat is not None and status.origin_lon is not None:
            self.origin_lat = status.origin_lat
            self.origin_lon = status.origin_lon

        # auto-stop recording if robot reaches a terminal mission state
        if (
            self.recorder.is_recording
            and status.mission_state is not None
            and status.mission_state.value in TERMINAL_STATES
        ):
            summary = self.recorder.stop()
            if summary["experiment_id"]:
                await self.db.finish_experiment(
                    experiment_id=summary["experiment_id"],
                    finish_state=status.mission_state.value,
                    sample_count=summary["sample_count"],
                    metrics=summary["metrics"],
                )

        await self.ws_manager.broadcast("status", status.model_dump(mode="json"))

    async def _on_telemetry(self, raw_payload: str) -> None:
        telemetry = RobotTelemetry.model_validate_json(raw_payload)
        server_ts = int(time.time() * 1000)

        self.recorder.record(
            telemetry,
            origin_lat=self.origin_lat,
            origin_lon=self.origin_lon,
            server_ts_unix_ms=server_ts,
        )
        if self.path_recorder is not None:
            self.path_recorder.on_telemetry(
                telemetry,
                origin_lat=self.origin_lat,
                origin_lon=self.origin_lon,
            )

        raw_e, raw_n = latlon_to_local_en(
            telemetry.lat, telemetry.lon, self.origin_lat, self.origin_lon
        )
        ws_data = telemetry.model_dump(mode="json")
        ws_data["server_ts_unix_ms"] = server_ts
        ws_data["raw_gps_east_m"] = raw_e
        ws_data["raw_gps_north_m"] = raw_n

        await self.ws_manager.broadcast("telemetry", ws_data)

    async def _on_ack(self, raw_payload: str) -> None:
        ack = RobotAck.model_validate_json(raw_payload)
        future = self._pending_acks.get(ack.cmd_id)
        if future is not None and not future.done():
            future.set_result(ack)

        await self.ws_manager.broadcast("ack", ack.model_dump(mode="json"))

    """outgoing command methods"""
    async def _publish_and_wait_ack(
        self,
        topic: str,
        qos: int,
        cmd_id: str,
        payload_json: str,
    ) -> RobotAck:
        if not self.broker_connected or self._client is None:
            raise ConnectionError("MQTT broker is not connected.")

        loop = asyncio.get_running_loop()
        future: asyncio.Future[RobotAck] = loop.create_future()
        self._pending_acks[cmd_id] = future

        try:
            await self._client.publish(topic, payload=payload_json, qos=qos, retain=False)
            return await asyncio.wait_for(future, timeout=self.settings.ack_timeout_s)
        finally:
            self._pending_acks.pop(cmd_id, None)

    async def send_route(self, cmd: RouteCommand) -> RobotAck:
        return await self._publish_and_wait_ack(
            topic=MqttTopics.CMD_ROUTE.topic,
            qos=MqttTopics.CMD_ROUTE.qos,
            cmd_id=cmd.cmd_id,
            payload_json=cmd.model_dump_json(),
        )

    async def send_mission_command(self, cmd: MissionCommand) -> RobotAck:
        return await self._publish_and_wait_ack(
            topic=MqttTopics.CMD_MISSION.topic,
            qos=MqttTopics.CMD_MISSION.qos,
            cmd_id=cmd.cmd_id,
            payload_json=cmd.model_dump_json(),
        )

    async def send_manual_command(self, cmd: ManualCommand) -> None:
        if not self.broker_connected or self._client is None:
            raise ConnectionError("MQTT broker is not connected.")
        await self._client.publish(
            MqttTopics.CMD_MANUAL.topic,
            payload=cmd.model_dump_json(),
            qos=MqttTopics.CMD_MANUAL.qos,
            retain=MqttTopics.CMD_MANUAL.retain,
        )

    def get_phone_gps_status(self, stale_s: float = 3.5) -> dict[str, Any]:
        if self._phone_gps_last is None or self._phone_gps_rx_mono <= 0.0:
            return {
                "active": False,
                "accuracy_m": None,
                "hdop": None,
                "sats": None,
                "lat": None,
                "lon": None,
                "age_ms": None,
                "fix_count": self._phone_gps_count,
            }
        age_s = max(0.0, time.monotonic() - self._phone_gps_rx_mono)
        return {
            "active": age_s <= stale_s,
            "accuracy_m": self._phone_gps_last["accuracy_m"],
            "hdop": self._phone_gps_last["hdop"],
            "sats": self._phone_gps_last["sats"],
            "lat": self._phone_gps_last["lat"],
            "lon": self._phone_gps_last["lon"],
            "age_ms": int(round(age_s * 1000)),
            "fix_count": self._phone_gps_count,
        }

    async def publish_external_gps(self, payload: PhoneGpsPayload) -> dict[str, Any]:
        acc = float(payload.accuracy_m)
        hdop = round(max(0.7, min(10.0, acc / 4.0)), 2)
        if acc <= 5.0:
            sats = 12
        elif acc <= 10.0:
            sats = 9
        elif acc <= 20.0:
            sats = 7
        else:
            sats = 5

        speed = (
            round(float(payload.speed_mps), 2)
            if payload.speed_mps is not None and math.isfinite(payload.speed_mps)
            else 0.0
        )
        cog = (
            round(float(payload.heading_deg) % 360.0, 1)
            if payload.heading_deg is not None and math.isfinite(payload.heading_deg)
            else None
        )

        ext_msg: dict[str, Any] = {
            "lat": round(float(payload.lat), 7),
            "lon": round(float(payload.lon), 7),
            "hdop": hdop,
            "sats": sats,
            "speed_mps": speed,
            "accuracy_m": round(acc, 2),
        }
        if cog is not None:
            ext_msg["cog_deg"] = cog

        self._phone_gps_last = ext_msg
        self._phone_gps_rx_mono = time.monotonic()
        self._phone_gps_count += 1

        forwarded = False
        if self.broker_connected and self._client is not None:
            await self._client.publish(
                MqttTopics.GPS_EXT.topic,
                payload=json.dumps(ext_msg, separators=(",", ":")),
                qos=MqttTopics.GPS_EXT.qos,
                retain=MqttTopics.GPS_EXT.retain,
            )
            forwarded = True

        return {
            "accepted": True,
            "forwarded": forwarded,
            "status": self.get_phone_gps_status(),
        }

