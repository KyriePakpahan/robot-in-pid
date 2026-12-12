import csv
import math
from pathlib import Path
import time
from typing import Optional, Any, IO

import pandas as pd

from app.metrics import compute_metrics
from app.schemas import RobotTelemetry

EARTH_RADIUS_M = 6_371_000.0

CSV_COLUMNS = [
    "server_ts_unix_ms",
    "ts_ms",
    "seq",
    "mission_state",
    "waypoint_id",
    "lat",
    "lon",
    "fix_type",
    "sats",
    "hdop",
    "east_m",
    "north_m",
    "raw_gps_east_m",
    "raw_gps_north_m",
    "heading_deg",
    "yaw_rate_dps",
    "target_vx",
    "target_vy",
    "target_wz",
    "meas_vx",
    "meas_vy",
    "meas_wz",
    "target_rpm_fl",
    "target_rpm_fr",
    "target_rpm_rl",
    "target_rpm_rr",
    "meas_rpm_fl",
    "meas_rpm_fr",
    "meas_rpm_rl",
    "meas_rpm_rr",
    "cross_track_error_m",
    "battery_v",
    "motor_current_a",
]

# convert raw gps (latitude, longitude) to local east-north coordinates relative to origin
def latlon_to_local_en(
                        lat: Optional[float],
                        lon: Optional[float],
                        origin_lat: Optional[float],
                        origin_lon: Optional[float],
                    ) -> tuple[Optional[float], Optional[float]]:
    if lat is None or lon is None or origin_lat is None or origin_lon is None:
        return None, None

    d_lat = math.radians(lat - origin_lat)
    d_lon = math.radians(lon - origin_lon)
    north_m = d_lat * EARTH_RADIUS_M
    east_m = d_lon * EARTH_RADIUS_M * math.cos(math.radians(origin_lat))
    return round(east_m, 4), round(north_m, 4)


# convert nested RobotTelemetry object to a flat dict for CSV export
def flatten_telemetry( 
                    telemetry: RobotTelemetry,
                    origin_lat: Optional[float] = None,
                    origin_lon: Optional[float] = None,
                    server_ts_unix_ms: Optional[int] = None,
                ) -> dict[str, Any]:   
 
    ts_now = server_ts_unix_ms if server_ts_unix_ms is not None else int(time.time() * 1000)
    raw_e, raw_n = latlon_to_local_en(telemetry.lat, telemetry.lon, origin_lat, origin_lon)

    t_rpm = telemetry.target_rpm if telemetry.target_rpm is not None else [None, None, None, None]
    m_rpm = telemetry.meas_rpm if telemetry.meas_rpm is not None else [None, None, None, None]

    return {
        "server_ts_unix_ms": ts_now,
        "ts_ms": telemetry.ts_ms,
        "seq": telemetry.seq,
        "mission_state": telemetry.mission_state.value,
        "waypoint_id": telemetry.waypoint_id,
        "lat": telemetry.lat,
        "lon": telemetry.lon,
        "fix_type": telemetry.fix_type,
        "sats": telemetry.sats,
        "hdop": telemetry.hdop,
        "east_m": telemetry.east_m,
        "north_m": telemetry.north_m,
        "raw_gps_east_m": raw_e,
        "raw_gps_north_m": raw_n,
        "heading_deg": telemetry.heading_deg,
        "yaw_rate_dps": telemetry.yaw_rate_dps,
        "target_vx": telemetry.target_vx,
        "target_vy": telemetry.target_vy,
        "target_wz": telemetry.target_wz,
        "meas_vx": telemetry.meas_vx,
        "meas_vy": telemetry.meas_vy,
        "meas_wz": telemetry.meas_wz,
        "target_rpm_fl": t_rpm[0],
        "target_rpm_fr": t_rpm[1],
        "target_rpm_rl": t_rpm[2],
        "target_rpm_rr": t_rpm[3],
        "meas_rpm_fl": m_rpm[0],
        "meas_rpm_fr": m_rpm[1],
        "meas_rpm_rl": m_rpm[2],
        "meas_rpm_rr": m_rpm[3],
        "cross_track_error_m": telemetry.cross_track_error_m,
        "battery_v": telemetry.battery_v,
        "motor_current_a": getattr(telemetry, "motor_current_a", None),
    }

# manage one active experiment recording session 
class TelemetryRecorder:
    def __init__(self, exports_dir: Path):
        self.exports_dir = exports_dir
        self.active_exp_id: Optional[str] = None
        self.csv_path: Optional[Path] = None
        self.parquet_path: Optional[Path] = None
        self._csv_file: Optional[IO[str]] = None
        self._csv_writer: Optional[csv.DictWriter] = None
        self._rows: list[dict[str, Any]] = []

    @property
    def is_recording(self) -> bool:
        return self.active_exp_id is not None

    def start(self, experiment_id: str) -> tuple[Path, Path]:
        """Open a new CSV file and start buffering rows for Parquet + metrics."""
        if self.is_recording:
            self.stop()

        self.exports_dir.mkdir(parents=True, exist_ok=True)
        self.active_exp_id = experiment_id
        self.csv_path = self.exports_dir / f"{experiment_id}.csv"
        self.parquet_path = self.exports_dir / f"{experiment_id}.parquet"
        self._rows = []

        self._csv_file = self.csv_path.open("w", newline="", encoding="utf-8")
        self._csv_writer = csv.DictWriter(self._csv_file, fieldnames=CSV_COLUMNS)
        self._csv_writer.writeheader()
        self._csv_file.flush()
        return self.csv_path, self.parquet_path

    def record(
        self,
        telemetry: RobotTelemetry,
        origin_lat: Optional[float] = None,
        origin_lon: Optional[float] = None,
        server_ts_unix_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        """Append one telemetry sample if a recording session is active."""
        if not self.is_recording or self._csv_writer is None or self._csv_file is None:
            return None

        row = flatten_telemetry(telemetry, origin_lat, origin_lon, server_ts_unix_ms)
        self._csv_writer.writerow(row)
        self._csv_file.flush()
        self._rows.append(row)
        return row

    def stop(self) -> dict[str, Any]:
        """Close CSV, export Parquet, compute metrics, and reset state."""
        exp_id = self.active_exp_id
        parquet_path = self.parquet_path
        rows = self._rows

        if self._csv_file is not None:
            self._csv_file.close()

        self.active_exp_id = None
        self._csv_file = None
        self._csv_writer = None
        self._rows = []

        df = pd.DataFrame(rows, columns=CSV_COLUMNS)
        if parquet_path is not None:
            df.to_parquet(parquet_path, index=False)

        metrics = compute_metrics(df)
        return {
            "experiment_id": exp_id,
            "sample_count": len(rows),
            "metrics": metrics,
        }

