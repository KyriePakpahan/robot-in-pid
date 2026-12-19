"""Teach-and-Repeat Path Recorder with GPS statistical denoising and RDP simplification."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import math
from typing import Any, Literal, Optional

import numpy as np

from app.recorder import latlon_to_local_en
from app.schemas import RobotTelemetry

MAX_ROUTE_WAYPOINTS = 64


@dataclass
class PathSample:
    ts_ms: int
    east_m: float
    north_m: float
    lat: Optional[float] = None
    lon: Optional[float] = None
    hdop: Optional[float] = None
    fix_type: int = 0
    sats: int = 0


def _classify_stdev(stdev_m: float) -> Literal["good", "warn", "poor"]:
    if stdev_m <= 1.5:
        return "good"
    if stdev_m <= 3.0:
        return "warn"
    return "poor"


def _dedupe_identical_fixes(
    samples: list[PathSample],
    eps_m: float = 0.005,
) -> list[PathSample]:
    """Collapse consecutive duplicate telemetry rows from the same 1 Hz GPS fix."""
    if len(samples) <= 1:
        return list(samples)
    unique: list[PathSample] = [samples[0]]
    for s in samples[1:]:
        prev = unique[-1]
        if math.hypot(s.east_m - prev.east_m, s.north_m - prev.north_m) > eps_m:
            unique.append(s)
    return unique


def sigma_clip_points(
    samples: list[PathSample],
    sigma_thresh: float = 2.0,
) -> dict[str, Any]:
    """Compute outlier-rejected (sigma-clipped) mean and stdev from unique static GPS/fused fixes."""
    if not samples:
        raise ValueError("No position samples available during capture window.")

    raw_total = len(samples)
    deduped = _dedupe_identical_fixes(samples)
    work = deduped if len(deduped) >= 2 else samples

    e_arr = np.array([s.east_m for s in work], dtype=float)
    n_arr = np.array([s.north_m for s in work], dtype=float)

    e0 = float(np.median(e_arr))
    n0 = float(np.median(n_arr))
    dists = np.hypot(e_arr - e0, n_arr - n0)
    stdev0 = float(np.sqrt(np.mean(dists**2)))

    if len(work) >= 3:
        limit = max(sigma_thresh * stdev0, 0.25)
        mask = dists <= limit
        if int(np.sum(mask)) < 2:
            # Keep the 2 samples closest to the median if clipping was too aggressive
            closest = np.argsort(dists)[:2]
            mask = np.zeros(len(work), dtype=bool)
            mask[closest] = True
    else:
        mask = np.ones(len(work), dtype=bool)

    kept_e = e_arr[mask]
    kept_n = n_arr[mask]
    mean_e = float(np.mean(kept_e))
    mean_n = float(np.mean(kept_n))

    stdev_e = float(np.std(kept_e, ddof=0))
    stdev_n = float(np.std(kept_n, ddof=0))
    stdev_radial = float(math.hypot(stdev_e, stdev_n))

    kept_samples = [s for s, k in zip(work, mask) if k]
    lats = [s.lat for s in kept_samples if s.lat is not None and math.isfinite(s.lat)]
    lons = [s.lon for s in kept_samples if s.lon is not None and math.isfinite(s.lon)]
    hdops = [s.hdop for s in kept_samples if s.hdop is not None and math.isfinite(s.hdop)]

    return {
        "east_m": round(mean_e, 3),
        "north_m": round(mean_n, 3),
        "lat": round(float(np.mean(lats)), 7) if lats else None,
        "lon": round(float(np.mean(lons)), 7) if lons else None,
        "raw_sample_count": raw_total,
        "sample_count": len(work),
        "kept_count": len(kept_samples),
        "rejected_count": len(work) - len(kept_samples),
        "stdev_m": round(stdev_radial, 3),
        "stdev_east_m": round(stdev_e, 3),
        "stdev_north_m": round(stdev_n, 3),
        "hdop_mean": round(float(np.mean(hdops)), 2) if hdops else None,
        "quality": _classify_stdev(stdev_radial),
    }


def _point_segment_distance(
    px: float,
    py: float,
    ax: float,
    ay: float,
    bx: float,
    by: float,
) -> float:
    dx = bx - ax
    dy = by - ay
    seg_len_sq = dx * dx + dy * dy
    if seg_len_sq <= 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg_len_sq))
    proj_x = ax + t * dx
    proj_y = ay + t * dy
    return math.hypot(px - proj_x, py - proj_y)


def rdp_simplify(points: list[tuple[float, float]], epsilon_m: float) -> list[tuple[float, float]]:
    """Ramer-Douglas-Peucker polyline simplification preserving corners."""
    if len(points) <= 2 or epsilon_m <= 0.0:
        return list(points)

    # Iterative stack implementation to avoid recursion limits on long trails
    keep = [False] * len(points)
    keep[0] = True
    keep[-1] = True
    stack: list[tuple[int, int]] = [(0, len(points) - 1)]

    while stack:
        start_idx, end_idx = stack.pop()
        if end_idx <= start_idx + 1:
            continue
        ax, ay = points[start_idx]
        bx, by = points[end_idx]

        max_dist = -1.0
        max_idx = -1
        for i in range(start_idx + 1, end_idx):
            px, py = points[i]
            d = _point_segment_distance(px, py, ax, ay, bx, by)
            if d > max_dist:
                max_dist = d
                max_idx = i

        if max_dist > epsilon_m and max_idx != -1:
            keep[max_idx] = True
            stack.append((start_idx, max_idx))
            stack.append((max_idx, end_idx))

    return [pt for pt, k in zip(points, keep) if k]


def denoise_and_simplify_trail(
    samples: list[PathSample],
    epsilon_m: float = 1.2,
    min_step_m: float = 0.4,
    max_jump_mps: float = 2.2,
    target_speed_mps: float = 0.8,
) -> dict[str, Any]:
    """3-stage denoising pipeline: dedupe + outlier/stationary filter -> 5-pt moving median -> RDP."""
    if not samples:
        return {
            "raw_trail": [],
            "waypoints": [],
            "stats": {
                "raw_count": 0,
                "filtered_count": 0,
                "rejected_outliers": 0,
                "simplified_count": 0,
                "total_length_m": 0.0,
                "mean_hdop": None,
                "epsilon_m": epsilon_m,
            },
        }

    # Stage 0: Deduplicate consecutive identical 10 Hz rows from the same 1 Hz GPS fix
    unique_samples = _dedupe_identical_fixes(samples)

    # Stage 1: Reject wild single-sample GPS jumps and merge stationary clusters
    filtered: list[PathSample] = [unique_samples[0]]
    rejected_outliers = 0
    consecutive_rejects = 0

    for s in unique_samples[1:]:
        last = filtered[-1]
        dt = max(0.05, (s.ts_ms - last.ts_ms) / 1000.0)
        dist = math.hypot(s.east_m - last.east_m, s.north_m - last.north_m)
        if dist > max_jump_mps * dt + 2.0:
            consecutive_rejects += 1
            if consecutive_rejects < 5:
                rejected_outliers += 1
                continue
            # Reacquire after 5 consecutive jumps
            consecutive_rejects = 0
            filtered.append(s)
            continue

        consecutive_rejects = 0
        if dist >= min_step_m:
            filtered.append(s)

    if len(unique_samples) > 1:
        tail = unique_samples[-1]
        if math.hypot(tail.east_m - filtered[-1].east_m, tail.north_m - filtered[-1].north_m) >= 0.2:
            filtered.append(tail)

    # Stage 2: 5-point moving median smoothing (preserves sharp 90 deg corners)
    pts: list[tuple[float, float]] = [(s.east_m, s.north_m) for s in filtered]
    smoothed: list[tuple[float, float]] = list(pts)
    if len(pts) >= 5:
        for i in range(1, len(pts) - 1):
            lo = max(0, i - 2)
            hi = min(len(pts), i + 3)
            win = pts[lo:hi]
            me = float(np.median([p[0] for p in win]))
            mn = float(np.median([p[1] for p in win]))
            smoothed[i] = (me, mn)

    # Stage 3: Ramer-Douglas-Peucker simplification (auto-increase epsilon if > MAX_ROUTE_WAYPOINTS)
    eff_eps = max(0.05, float(epsilon_m))
    simplified = rdp_simplify(smoothed, eff_eps)
    while len(simplified) > MAX_ROUTE_WAYPOINTS:
        eff_eps *= 1.35
        simplified = rdp_simplify(smoothed, eff_eps)

    # Shift relative to WP1 so WP1 is exact (0.0, 0.0) Home
    origin_e, origin_n = simplified[0]
    waypoints = []
    total_length = 0.0
    for idx, (e, n) in enumerate(simplified):
        re = round(e - origin_e, 2)
        rn = round(n - origin_n, 2)
        if idx == 0:
            re, rn = 0.0, 0.0
        else:
            prev = waypoints[-1]
            total_length += math.hypot(re - prev["east_m"], rn - prev["north_m"])
        waypoints.append(
            {
                "wp_id": idx + 1,
                "east_m": re,
                "north_m": rn,
                "target_speed_mps": round(float(target_speed_mps), 2),
            }
        )

    # Downsample raw trail slightly for UI overlay (max 300 pts)
    stride = max(1, len(samples) // 300)
    raw_trail = [
        {
            "east_m": round(s.east_m - origin_e, 2),
            "north_m": round(s.north_m - origin_n, 2),
        }
        for s in samples[::stride]
    ]

    hdops = [s.hdop for s in samples if s.hdop is not None and math.isfinite(s.hdop)]
    return {
        "raw_trail": raw_trail,
        "waypoints": waypoints,
        "stats": {
            "raw_count": len(samples),
            "filtered_count": len(filtered),
            "rejected_outliers": rejected_outliers,
            "simplified_count": len(waypoints),
            "total_length_m": round(total_length, 2),
            "mean_hdop": round(float(np.mean(hdops)), 2) if hdops else None,
            "epsilon_m": round(eff_eps, 2),
        },
    }


class PathRecorderManager:
    """Manages active static/continuous Teach-and-Repeat recording sessions from live telemetry."""

    def __init__(self) -> None:
        self.active: bool = False
        self.mode: Literal["static", "continuous"] = "static"
        self._capturing_static: bool = False
        self._static_buffer: list[PathSample] = []
        self._pending_static: Optional[dict[str, Any]] = None
        self._accepted_static_points: list[dict[str, Any]] = []
        self._continuous_samples: list[PathSample] = []
        self._last_continuous_samples: list[PathSample] = []
        self._fallback_origin_lat: Optional[float] = None
        self._fallback_origin_lon: Optional[float] = None
        self._latest_sample: Optional[PathSample] = None

    def start(self, mode: Literal["static", "continuous"]) -> dict[str, Any]:
        self.active = True
        self.mode = mode
        self._capturing_static = False
        self._static_buffer = []
        self._pending_static = None
        self._accepted_static_points = []
        self._continuous_samples = []
        self._fallback_origin_lat = None
        self._fallback_origin_lon = None
        return self.status()

    def _extract_sample(
        self,
        telemetry: RobotTelemetry,
        origin_lat: Optional[float],
        origin_lon: Optional[float],
    ) -> Optional[PathSample]:
        east: Optional[float] = telemetry.east_m
        north: Optional[float] = telemetry.north_m

        if east is None or north is None:
            if telemetry.lat is not None and telemetry.lon is not None:
                o_lat = origin_lat if origin_lat is not None else self._fallback_origin_lat
                o_lon = origin_lon if origin_lon is not None else self._fallback_origin_lon
                if o_lat is None or o_lon is None:
                    self._fallback_origin_lat = telemetry.lat
                    self._fallback_origin_lon = telemetry.lon
                    o_lat, o_lon = telemetry.lat, telemetry.lon
                east, north = latlon_to_local_en(telemetry.lat, telemetry.lon, o_lat, o_lon)

        if east is None or north is None:
            return None

        return PathSample(
            ts_ms=telemetry.ts_ms,
            east_m=float(east),
            north_m=float(north),
            lat=telemetry.lat,
            lon=telemetry.lon,
            hdop=telemetry.hdop,
            fix_type=telemetry.fix_type,
            sats=telemetry.sats,
        )

    def on_telemetry(
        self,
        telemetry: RobotTelemetry,
        origin_lat: Optional[float],
        origin_lon: Optional[float],
    ) -> None:
        sample = self._extract_sample(telemetry, origin_lat, origin_lon)
        if sample is None:
            return
        self._latest_sample = sample
        if not self.active:
            return

        if self.mode == "continuous":
            self._continuous_samples.append(sample)
        elif self.mode == "static" and self._capturing_static:
            self._static_buffer.append(sample)

    async def capture_static_point(
        self,
        duration_s: float = 4.0,
        target_speed_mps: float = 0.8,
    ) -> dict[str, Any]:
        if not self.active or self.mode != "static":
            raise ValueError("Static recording session is not active.")
        if self._capturing_static:
            raise ValueError("A static point capture is already in progress.")

        self._static_buffer = []
        self._capturing_static = True
        try:
            await asyncio.sleep(max(0.2, min(15.0, duration_s)))
        finally:
            self._capturing_static = False

        buf = list(self._static_buffer)
        if not buf and self._latest_sample is not None:
            buf = [self._latest_sample]
        if not buf:
            raise ValueError("No GPS or local pose telemetry received during capture window.")

        stats = sigma_clip_points(buf)
        if self._accepted_static_points:
            anchor_e = self._accepted_static_points[0]["raw_east_m"]
            anchor_n = self._accepted_static_points[0]["raw_north_m"]
            rel_e = round(stats["east_m"] - anchor_e, 2)
            rel_n = round(stats["north_m"] - anchor_n, 2)
        else:
            rel_e = 0.0
            rel_n = 0.0

        preview = {
            **stats,
            "raw_east_m": stats["east_m"],
            "raw_north_m": stats["north_m"],
            "east_m": rel_e,
            "north_m": rel_n,
            "wp_id": len(self._accepted_static_points) + 1,
            "target_speed_mps": round(float(target_speed_mps), 2),
        }
        self._pending_static = preview
        return preview

    def accept_static_point(self) -> dict[str, Any]:
        if not self.active or self.mode != "static":
            raise ValueError("Static recording session is not active.")
        if self._pending_static is None:
            raise ValueError("No pending captured point to accept.")

        pt = dict(self._pending_static)
        pt["wp_id"] = len(self._accepted_static_points) + 1
        self._accepted_static_points.append(pt)
        self._pending_static = None
        return {
            "accepted": pt,
            "waypoints": self._build_static_waypoints(),
            "point_count": len(self._accepted_static_points),
        }

    def _build_static_waypoints(self) -> list[dict[str, Any]]:
        return [
            {
                "wp_id": idx + 1,
                "east_m": 0.0 if idx == 0 else p["east_m"],
                "north_m": 0.0 if idx == 0 else p["north_m"],
                "target_speed_mps": p["target_speed_mps"],
            }
            for idx, p in enumerate(self._accepted_static_points)
        ]

    def stop(self, epsilon_m: float = 1.0, target_speed_mps: float = 0.8) -> dict[str, Any]:
        mode = self.mode
        self.active = False
        self._capturing_static = False

        if mode == "static":
            wps = self._build_static_waypoints()
            total_len = 0.0
            for i in range(1, len(wps)):
                total_len += math.hypot(
                    wps[i]["east_m"] - wps[i - 1]["east_m"],
                    wps[i]["north_m"] - wps[i - 1]["north_m"],
                )
            stdevs = [p["stdev_m"] for p in self._accepted_static_points]
            hdops = [p["hdop_mean"] for p in self._accepted_static_points if p.get("hdop_mean") is not None]
            return {
                "mode": "static",
                "raw_trail": [{"east_m": w["east_m"], "north_m": w["north_m"]} for w in wps],
                "waypoints": wps,
                "captured_points": list(self._accepted_static_points),
                "stats": {
                    "raw_count": sum(p["sample_count"] for p in self._accepted_static_points),
                    "filtered_count": sum(p["kept_count"] for p in self._accepted_static_points),
                    "rejected_outliers": sum(p["rejected_count"] for p in self._accepted_static_points),
                    "simplified_count": len(wps),
                    "total_length_m": round(total_len, 2),
                    "mean_stdev_m": round(float(np.mean(stdevs)), 3) if stdevs else None,
                    "mean_hdop": round(float(np.mean(hdops)), 2) if hdops else None,
                    "epsilon_m": None,
                },
            }

        self._last_continuous_samples = list(self._continuous_samples)
        result = denoise_and_simplify_trail(
            self._last_continuous_samples,
            epsilon_m=epsilon_m,
            target_speed_mps=target_speed_mps,
        )
        return {"mode": "continuous", **result}

    def simplify(self, epsilon_m: float = 1.0, target_speed_mps: float = 0.8) -> dict[str, Any]:
        samples = self._continuous_samples if self.active and self.mode == "continuous" else self._last_continuous_samples
        if not samples:
            raise ValueError("No continuous trail available to simplify.")
        result = denoise_and_simplify_trail(
            samples,
            epsilon_m=epsilon_m,
            target_speed_mps=target_speed_mps,
        )
        return {"mode": "continuous", **result}

    def status(self) -> dict[str, Any]:
        return {
            "active": self.active,
            "mode": self.mode,
            "capturing_point": self._capturing_static,
            "sample_count": (
                len(self._continuous_samples)
                if self.mode == "continuous"
                else len(self._static_buffer)
            ),
            "point_count": len(self._accepted_static_points),
            "pending_point": self._pending_static,
            "latest_pose": (
                {
                    "east_m": round(self._latest_sample.east_m, 2),
                    "north_m": round(self._latest_sample.north_m, 2),
                    "hdop": self._latest_sample.hdop,
                    "sats": self._latest_sample.sats,
                    "fix_type": self._latest_sample.fix_type,
                }
                if self._latest_sample
                else None
            ),
        }
