from enum import Enum
from typing import Annotated, Literal, Any, Optional

from pydantic import BaseModel, Field, conlist

# state 
class ConnState(str, Enum):
    """used for status or state of a connection""" 
    ONLINE = "ONLINE"
    OFFLINE = "OFFLINE"


class MissionState(str, Enum):
    """used for status or state of the mission"""
    IDLE = "IDLE"
    PATH_LOADED = "PATH_LOADED"
    ROUTE_LOADED = "ROUTE_LOADED"
    RUNNING = "RUNNING"
    COMPLETED = "COMPLETED"
    PAUSED = "PAUSED"
    PAUSED_COMMS_LOSS = "PAUSED_COMMS_LOSS"
    LOST_COMMS = "COMMS_LOST"
    STOPPED = "STOPPED"
    ESTOP = "ESTOP"
    FAULT = "FAULT"


class MissionAction(str, Enum):
    """used for status or state of the action's robot"""
    SET_HOME = "SET_HOME"
    SET_BACK = "SET_BACK"
    START = "START"
    PAUSE = "PAUSE"
    RESUME = "RESUME"
    RETURN = "RETURN"
    STOP = "STOP"
    ESTOP = "ESTOP"
    RESET = "RESET"

# payload MQTT
class RobotStatus(BaseModel):
    """payload robot/status communication from esp32 to backend"""
    conn_state : ConnState # LWT to get to know the backend the system is online or offline
    mission_state : Optional[MissionState] = None
    active_route_id: Optional[str] = None
    gps_fix_type: Optional[int] = None
    gps_sats: Optional[int] = None
    gps_hdop: Optional[float] = None
    cmps12_ready: Optional[bool] = None
    origin_set: Optional[bool] = None
    origin_lat: Optional[float] = None
    origin_lon: Optional[float] = None
    gps_mode: Optional[str] = None
    wifi_rssi: Optional[int] = None
    manual_active: Optional[bool] = None
    fault_code: Optional[str] = None
    ts_ms: Optional[int] = None

WheelArray = Annotated[list[float], conlist(float, min_length=4, max_length=4)]

class RobotTelemetry(BaseModel):
    """payload robot/telemtry state for telemetry data from esp32 to backend"""
    ts_ms: int
    seq: int
    mission_state: MissionState
    waypoint_id: int
    lat: Optional[float] = None
    lon: Optional[float] = None
    fix_type: int
    sats: int
    hdop: Optional[float] = None
    east_m: Optional[float] = None
    north_m: Optional[float] = None
    heading_deg: Optional[float] = None
    yaw_rate_dps: float
    target_vx: float
    target_vy: float
    target_wz: float
    meas_vx: Optional[float] = None
    meas_vy: Optional[float] = None
    meas_wz: Optional[float] = None
    target_rpm: Optional[WheelArray] = None
    meas_rpm: Optional[WheelArray] = None
    cross_track_error_m: Optional[float] = None
    battery_v: Optional[float] = None
    motor_current_a: Optional[float] = None
class Waypoint(BaseModel):
    wp_id: int = Field(..., ge=1)
    east_m: float
    north_m: float
    target_speed_mps: float = Field(..., gt=0.0)
    target_heading_deg: Optional[float] = None  # None = Tangent-Aligned mode

# geowaypoint in geographic coordinates (lat/lon) WGS84
class GeoWaypoint(BaseModel):
    wp_id: int = Field(..., ge=1)
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    target_speed_mps: float = Field(..., gt=0.0)
    target_heading_deg: Optional[float] = None

class RouteCommand(BaseModel):
    """payload for `robot/cmd/route` (Backend -> ESP32)."""
    cmd_id: str
    route_id: str
    coord_frame: Literal["LOCAL_EN"] = "LOCAL_EN"
    waypoints: list[Waypoint] = Field(..., min_length=1)

class MissionCommand(BaseModel):
    """payload for `robot/cmd/mission` (Backend -> ESP32)."""
    cmd_id: str
    action: MissionAction
    experiment_id: Optional[str] = None

class RobotAck(BaseModel):
    """payload for `robot/ack` (ESP32 -> Backend)."""
    cmd_id: str
    accepted: bool
    reason: Optional[str] = None
    mission_state: MissionState
    ts_ms: int

class HeartbeatPayload(BaseModel):
    """payload for `robot/heartbeat` (Backend -> ESP32, 1 Hz)."""
    seq: int
    ts_unix_ms: int

# payload HTTP from backend to dashboard
class RouteCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    coord_frame: Literal["LOCAL_EN", "GEO_LATLON"] = "LOCAL_EN"
    waypoints: list[Waypoint] | list[GeoWaypoint] = Field(..., min_length=1)


class MissionCommandRequest(BaseModel):
    action: MissionAction


class ManualCommandRequest(BaseModel):
    vx: float = Field(..., ge=-1.0, le=1.0)
    vy: float = Field(..., ge=-1.0, le=1.0)
    wz: float = Field(..., ge=-1.0, le=1.0)


class ManualCommand(BaseModel):
    """payload for `robot/cmd/manual` (Backend -> ESP32, QoS 0)."""
    cmd_id: str
    vx: float
    vy: float
    wz: float


class PathRecorderStartRequest(BaseModel):
    mode: Literal["static", "continuous"] = "static"


class PathRecorderCaptureRequest(BaseModel):
    duration_s: float = Field(default=4.0, ge=0.2, le=15.0)
    target_speed_mps: float = Field(default=0.8, gt=0.0, le=2.0)


class PathRecorderStopRequest(BaseModel):
    epsilon_m: float = Field(default=1.0, ge=0.05, le=10.0)
    target_speed_mps: float = Field(default=0.8, gt=0.0, le=2.0)


class PathRecorderSimplifyRequest(BaseModel):
    epsilon_m: float = Field(default=1.0, ge=0.05, le=10.0)
    target_speed_mps: float = Field(default=0.8, gt=0.0, le=2.0)


class PhoneGpsPayload(BaseModel):
    """incoming GPS fix from the phone browser (HTTPS Geolocation API)."""
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    accuracy_m: float = Field(..., gt=0.0, le=500.0)
    speed_mps: Optional[float] = Field(default=None, ge=0.0, le=50.0)
    heading_deg: Optional[float] = Field(default=None, ge=0.0, le=360.0)
    ts_ms: Optional[int] = None


class PhoneGpsStatus(BaseModel):
    """live health summary of phone GPS stream."""
    active: bool = False
    accuracy_m: Optional[float] = None
    hdop: Optional[float] = None
    sats: Optional[int] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    age_ms: Optional[int] = None
    fix_count: int = 0


class WsEnvelope(BaseModel):
    """uniform WebSocket wrapper for `/ws/live`."""
    type: Literal["telemetry", "status", "ack"]
    data: dict[str, Any]
