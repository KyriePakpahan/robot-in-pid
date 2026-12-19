from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Optional

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# directory paths
BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

@dataclass(frozen=True)
class TopicSpec:
    """transport-layer specification for an MQTT topic (outside JSON payload)."""
    topic: str
    qos: int
    retain: bool = False


class MqttTopics:
    """official MQTT topic & transport contract."""
    STATUS = TopicSpec("robot/status", qos=1, retain=True)
    TELEMETRY = TopicSpec("robot/telemetry", qos=0, retain=False)
    CMD_ROUTE = TopicSpec("robot/cmd/route", qos=1, retain=False)
    CMD_MISSION = TopicSpec("robot/cmd/mission", qos=1, retain=False)
    CMD_MANUAL = TopicSpec("robot/cmd/manual", qos=0, retain=False)
    ACK = TopicSpec("robot/ack", qos=1, retain=False)
    HEARTBEAT = TopicSpec("robot/heartbeat", qos=0, retain=False)
    GPS_EXT = TopicSpec("robot/gps/ext", qos=0, retain=False)


class Settings(BaseSettings):
    """runtime settings for the FastAPI IoT backend."""

    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # HTTP Server 
    app_host: str = "0.0.0.0"
    app_port: int = Field(default=8000, ge=1, le=65535)

    # Eclipse Mosquitto Broker
    mqtt_broker_host: str = "127.0.0.1"
    mqtt_broker_port: int = Field(default=1883, ge=1, le=65535)
    mqtt_client_id: str = "mecanum-backend"
    mqtt_username: Optional[str] = None
    mqtt_password: Optional[str] = None
    mqtt_reconnect_interval_s: float = Field(default=1.0, gt=0.0)

    # Timing & Watchdog Contract 
    heartbeat_interval_s: float = Field(default=1.0, gt=0.0)
    ack_timeout_s: float = Field(default=3.0, gt=0.0)

    # Storage & Static Frontend Paths
    data_dir: Path = BACKEND_DIR / "data"
    sqlite_db_path: Path = BACKEND_DIR / "data" / "mecanum.db"
    exports_dir: Path = BACKEND_DIR / "data" / "exports"
    frontend_dist_dir: Path = PROJECT_ROOT / "frontend" / "dist"

    def ensure_directories(self) -> None:
        """create local data/export directories explicitly on app startup."""
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.exports_dir.mkdir(parents=True, exist_ok=True)
        self.sqlite_db_path.parent.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    """return cached Settings instance so .env is parsed only once."""
    return Settings()