"""Route file importer (CSV, standard JSON, GeoJSON RFC 7946) & LOCAL_EN converter."""

import csv
import io
import json
from pathlib import Path
from typing import Any, Optional

from app.recorder import latlon_to_local_en
from app.schemas import GeoWaypoint, RouteCreateRequest, Waypoint

DEFAULT_SPEED_MPS = 0.6


def _parse_optional_float(val: Any) -> Optional[float]:
    if val is None or str(val).strip() == "":
        return None
    return float(val)


def _extract_geojson_coords(data: dict[str, Any]) -> tuple[list[list[float]], Optional[str]]:
    """Extract [lon, lat] coordinates from GeoJSON FeatureCollection, Feature, or LineString."""
    gtype = data.get("type")
    name: Optional[str] = None

    if gtype == "FeatureCollection":
        features = data.get("features") or []
        for feat in features:
            geom = feat.get("geometry") or {}
            if geom.get("type") == "LineString":
                name = (feat.get("properties") or {}).get("name")
                return geom.get("coordinates") or [], name
        raise ValueError("GeoJSON FeatureCollection must contain a LineString geometry.")

    if gtype == "Feature":
        geom = data.get("geometry") or {}
        if geom.get("type") != "LineString":
            raise ValueError("GeoJSON Feature geometry must be a LineString.")
        name = (data.get("properties") or {}).get("name")
        return geom.get("coordinates") or [], name

    if gtype == "LineString":
        return data.get("coordinates") or [], None

    raise ValueError(f"Unsupported GeoJSON type: {gtype}")


def _parse_json_route(raw_text: str, default_name: str) -> RouteCreateRequest:
    try:
        data = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON file: {exc}") from exc

    # geojson RFC 7946: {"type": "FeatureCollection", "features": [...]}, {"type": "Feature", ...}, or {"type": "LineString", ...}
    if isinstance(data, dict) and data.get("type") in {"FeatureCollection", "Feature", "LineString"}:
        coords, geo_name = _extract_geojson_coords(data)
        if not coords:
            raise ValueError("GeoJSON LineString has no coordinates.")
        # RFC 7946: urutan koordinat GeoJSON adalah [longitude, latitude]
        waypoints = [
            GeoWaypoint(
                wp_id=idx,
                lat=float(pt[1]),
                lon=float(pt[0]),
                target_speed_mps=DEFAULT_SPEED_MPS,
            )
            for idx, pt in enumerate(coords, start=1)
        ]
        return RouteCreateRequest(
            name=geo_name or default_name,
            coord_frame="GEO_LATLON",
            waypoints=waypoints,
        )

    # standar JSON format
    if isinstance(data, dict) and "waypoints" in data:
        name = str(data.get("name") or default_name)
        raw_wps = data["waypoints"]
        coord_frame = data.get("coord_frame")
    elif isinstance(data, list):
        name = default_name
        raw_wps = data
        coord_frame = None
    else:
        raise ValueError("JSON must be a GeoJSON LineString, a route object with 'waypoints', or a list.")

    if not raw_wps:
        raise ValueError("Waypoints list cannot be empty.")

    first = raw_wps[0]
    if coord_frame is None:
        coord_frame = "GEO_LATLON" if ("lat" in first and "lon" in first) else "LOCAL_EN"

    if coord_frame == "GEO_LATLON":
        wps = [
            GeoWaypoint(
                wp_id=int(wp.get("wp_id", idx)),
                lat=float(wp["lat"]),
                lon=float(wp["lon"]),
                target_speed_mps=float(wp.get("target_speed_mps", DEFAULT_SPEED_MPS)),
                target_heading_deg=_parse_optional_float(wp.get("target_heading_deg")),
            )
            for idx, wp in enumerate(raw_wps, start=1)
        ]
    else:
        wps = [
            Waypoint(
                wp_id=int(wp.get("wp_id", idx)),
                east_m=float(wp["east_m"]),
                north_m=float(wp["north_m"]),
                target_speed_mps=float(wp.get("target_speed_mps", DEFAULT_SPEED_MPS)),
                target_heading_deg=_parse_optional_float(wp.get("target_heading_deg")),
            )
            for idx, wp in enumerate(raw_wps, start=1)
        ]

    return RouteCreateRequest(name=name, coord_frame=coord_frame, waypoints=wps)


def _parse_csv_route(raw_text: str, default_name: str) -> RouteCreateRequest:
    reader = csv.DictReader(io.StringIO(raw_text))
    if not reader.fieldnames:
        raise ValueError("CSV file is missing a header row.")

    headers = {h.strip() for h in reader.fieldnames if h}
    rows = list(reader)
    if not rows:
        raise ValueError("CSV file contains no waypoint rows.")

    if {"east_m", "north_m"}.issubset(headers):
        coord_frame = "LOCAL_EN"
        wps: list[Waypoint] | list[GeoWaypoint] = [
            Waypoint(
                wp_id=int(row["wp_id"]) if row.get("wp_id") else idx,
                east_m=float(row["east_m"]),
                north_m=float(row["north_m"]),
                target_speed_mps=float(row.get("target_speed_mps") or DEFAULT_SPEED_MPS),
                target_heading_deg=_parse_optional_float(row.get("target_heading_deg")),
            )
            for idx, row in enumerate(rows, start=1)
        ]
    elif {"lat", "lon"}.issubset(headers):
        coord_frame = "GEO_LATLON"
        wps = [
            GeoWaypoint(
                wp_id=int(row["wp_id"]) if row.get("wp_id") else idx,
                lat=float(row["lat"]),
                lon=float(row["lon"]),
                target_speed_mps=float(row.get("target_speed_mps") or DEFAULT_SPEED_MPS),
                target_heading_deg=_parse_optional_float(row.get("target_heading_deg")),
            )
            for idx, row in enumerate(rows, start=1)
        ]
    else:
        raise ValueError("CSV must have either (east_m, north_m) or (lat, lon) columns.")

    return RouteCreateRequest(name=default_name, coord_frame=coord_frame, waypoints=wps)


def parse_route_file(
    filename: str,
    raw_bytes: bytes,
    route_name: Optional[str] = None,
) -> RouteCreateRequest:
    """Parse uploaded .csv, .json, or .geojson file into RouteCreateRequest."""
    ext = Path(filename).suffix.lower()
    default_name = (route_name or Path(filename).stem or "imported-route").strip()
    raw_text = raw_bytes.decode("utf-8-sig")

    if ext in {".json", ".geojson"}:
        return _parse_json_route(raw_text, default_name)
    if ext == ".csv":
        return _parse_csv_route(raw_text, default_name)

    raise ValueError(f"Unsupported file extension '{ext}'. Use .csv, .json, or .geojson.")


def resolve_waypoints_to_local_en(
    route: dict[str, Any],
    origin_lat: Optional[float],
    origin_lon: Optional[float],
) -> list[Waypoint]:
    """Ensure waypoints are in LOCAL_EN before publishing to ESP32."""
    if route["coord_frame"] == "LOCAL_EN":
        return [Waypoint(**wp) for wp in route["waypoints"]]

    if origin_lat is None or origin_lon is None:
        raise ValueError("Robot origin is not set yet. Send SET_BACK before uploading a GEO_LATLON route.")

    converted: list[Waypoint] = []
    for wp in route["waypoints"]:
        east_m, north_m = latlon_to_local_en(wp["lat"], wp["lon"], origin_lat, origin_lon)
        converted.append(
            Waypoint(
                wp_id=wp["wp_id"],
                east_m=east_m,
                north_m=north_m,
                target_speed_mps=wp["target_speed_mps"],
                target_heading_deg=wp.get("target_heading_deg"),
            )
        )
    return converted