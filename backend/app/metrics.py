from typing import Optional

import numpy as np
import pandas as pd

# convert numpy float to native python float, returning none if NaN/Inf.
def _safe_float(value: float) -> Optional[float]:
    if value is None or not np.isfinite(value):
        return None
    return round(float(value), 6)

# wrap angles differences into [-180, 180]
def _wrap_angle_deg(diff_deg: np.ndarray) -> np.ndarray:
    return (diff_deg + 180) % 360 - 180

# compute summray navigation and PID tracking metrics from recorded telemetry
def compute_metrics(df: pd.DataFrame) -> dict[str, Optional[float]]:
    if df.empty:
        return {
            "rmse_cte_m": None,
            "max_cte_m": None,
            "mean_heading_err_deg": None,
            "mean_speed_mps": None,
            "duration_s": 0.0,
            "rmse_vx_mps": None,
            "rmse_vy_mps": None,
            "rmse_rpm": None,
        }

    # cross track error (CTE)
    cte = df["cross_track_error_m"].to_numpy(dtype=float)
    rmse_cte_m = _safe_float(np.sqrt(np.mean(cte**2)))
    max_cte_m = _safe_float(np.max(np.abs(cte)))

    # actual speed sqrt(meas_vx^2 + meas_vy^2)
    meas_vx = df["meas_vx"].to_numpy(dtype=float)
    meas_vy = df["meas_vy"].to_numpy(dtype=float)
    speed = np.hypot(meas_vx, meas_vy)
    mean_speed_mps = _safe_float(np.mean(speed))


    # duration time for one mission from timestamp
    ts_ms = df["ts_ms"].to_numpy(dtype=float)
    duration_s = _safe_float(max(0.0, (ts_ms[-1] - ts_ms[0]) / 1000.0))

    # target versus measured speed
    target_vx = df["target_vx"].to_numpy(dtype=float)
    target_vy = df["target_vy"].to_numpy(dtype=float)
    rmse_vx_mps = _safe_float(np.sqrt(np.mean((target_vx - meas_vx) ** 2)))
    rmse_vy_mps = _safe_float(np.sqrt(np.mean((target_vy - meas_vy) ** 2)))

    # average heading error
    mean_heading_err_deg: Optional[float] = None

    if len(df) >= 2:
        de = np.diff(df["east_m"].to_numpy(dtype=float))
        dn = np.diff(df["north_m"].to_numpy(dtype=float))
        moving = np.hypot(de, dn) > 1e-3  # abaikan titik saat robot diam

        if np.any(moving):
            track_deg = np.degrees(np.arctan2(de[moving], dn[moving])) % 360
            heading_deg = df["heading_deg"].to_numpy(dtype=float)[1:][moving]
            err_deg = np.abs(_wrap_angle_deg(track_deg - heading_deg))
            mean_heading_err_deg = _safe_float(np.mean(err_deg))

    rmse_rpm: Optional[float] = None
    wheels = ("fl", "fr", "rl", "rr")

    if all(f"target_rpm_{w}" in df.columns and f"meas_rpm_{w}" in df.columns for w in wheels):
        sq_errors = [
            (df[f"target_rpm_{w}"].to_numpy(dtype=float) - df[f"meas_rpm_{w}"].to_numpy(dtype=float)) ** 2
            for w in wheels
        ]

        rmse_rpm = _safe_float(np.sqrt(np.mean(np.concatenate(sq_errors))))

        return {
            "rmse_cte_m": rmse_cte_m,
            "max_cte_m": max_cte_m,
            "mean_heading_err_deg": mean_heading_err_deg,
            "mean_speed_mps": mean_speed_mps,
            "duration_s": duration_s,
            "rmse_vx_mps": rmse_vx_mps,
            "rmse_vy_mps": rmse_vy_mps,
            "rmse_rpm": rmse_rpm,
        }


