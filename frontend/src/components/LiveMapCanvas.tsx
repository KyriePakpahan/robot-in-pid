import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import type { LiveTelemetryStore, TelemetryListener } from "../hooks/useLiveSocket";
import {
  isLocalWaypoint,
  speedFromVector,
  type LocalWaypoint,
  type MapMode,
  type RobotStatus,
  type RouteRecord,
} from "../types/telemetry";

interface LiveMapCanvasProps {
  activeRoute: RouteRecord | null;
  robotStatus: RobotStatus;
  storeRef: React.MutableRefObject<LiveTelemetryStore>;
  subscribeTelemetry: (listener: TelemetryListener) => () => void;
  compact?: boolean;
  speedBadgeMps?: number;
  driftM?: number;
  batteryLabel?: string;
}

const R_EARTH = 6378137.0;

function routeToLocalPoints(
  route: RouteRecord | null,
  originLat: number | null,
  originLon: number | null
): LocalWaypoint[] {
  if (!route) return [];
  const pts: LocalWaypoint[] = [];
  for (const wp of route.waypoints) {
    if (isLocalWaypoint(wp)) {
      pts.push(wp);
    } else if (originLat !== null && originLon !== null) {
      const dLat = ((wp.lat - originLat) * Math.PI) / 180;
      const dLon = ((wp.lon - originLon) * Math.PI) / 180;
      const latRad = (originLat * Math.PI) / 180;
      pts.push({
        wp_id: wp.wp_id,
        east_m: dLon * R_EARTH * Math.cos(latRad),
        north_m: dLat * R_EARTH,
        target_speed_mps: wp.target_speed_mps,
        target_heading_deg: wp.target_heading_deg,
      });
    }
  }
  return pts;
}

export const LiveMapCanvas: React.FC<LiveMapCanvasProps> = ({
  activeRoute,
  robotStatus,
  storeRef,
  subscribeTelemetry,
  compact = false,
  speedBadgeMps = 0,
  driftM = 0,
  batteryLabel = "Battery not installed",
}) => {
  const [mapMode, setMapMode] = useState<MapMode>("local");
  const [tileError, setTileError] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const leafletDivRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);
  const leafletRobotMarkerRef = useRef<L.CircleMarker | null>(null);
  const leafletTrailLineRef = useRef<L.Polyline | null>(null);
  const leafletRouteLineRef = useRef<L.Polyline | null>(null);

  const localRoutePts = routeToLocalPoints(
    activeRoute,
    robotStatus.origin_lat,
    robotStatus.origin_lon
  );
  const routePtsRef = useRef<LocalWaypoint[]>(localRoutePts);
  routePtsRef.current = localRoutePts;

  // Imperative 2D Local East-North Canvas renderer (60 FPS smooth, zero React re-renders per sample)
  useEffect(() => {
    if (mapMode !== "local") return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let rafId = 0;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);

      const w = rect.width;
      const h = rect.height;

      // Recessed #F5F6F8 canvas background
      ctx.fillStyle = "#F5F6F8";
      ctx.fillRect(0, 0, w, h);

      const store = storeRef.current;
      const routePts = routePtsRef.current;
      const latest = store.latest;

      // Compute auto-fit bounding box in meters (East, North)
      let minE = -2;
      let maxE = 12;
      let minN = -2;
      let maxN = 12;

      if (routePts.length > 0 || store.trail.length > 0) {
        let eLo = 0;
        let eHi = 0;
        let nLo = 0;
        let nHi = 0;

        for (const wp of routePts) {
          eLo = Math.min(eLo, wp.east_m);
          eHi = Math.max(eHi, wp.east_m);
          nLo = Math.min(nLo, wp.north_m);
          nHi = Math.max(nHi, wp.north_m);
        }
        for (let i = 0; i < store.trail.length; i += 2) {
          const p = store.trail[i];
          eLo = Math.min(eLo, p.east);
          eHi = Math.max(eHi, p.east);
          nLo = Math.min(nLo, p.north);
          nHi = Math.max(nHi, p.north);
        }
        const spanE = Math.max(8, eHi - eLo);
        const spanN = Math.max(8, nHi - nLo);
        const padE = Math.max(2.2, spanE * 0.24);
        const padN = Math.max(2.2, spanN * 0.24);
        minE = eLo - padE;
        maxE = eHi + padE;
        minN = nLo - padN;
        maxN = nHi + padN;
      }

      const worldW = maxE - minE;
      const worldH = maxN - minN;
      const padPx = compact ? 20 : 28;
      const scale = Math.min((w - padPx * 2) / worldW, (h - padPx * 2) / worldH);
      const offsetX = (w - worldW * scale) / 2;
      const offsetY = (h - worldH * scale) / 2;

      const toX = (east: number) => offsetX + (east - minE) * scale;
      const toY = (north: number) => h - (offsetY + (north - minN) * scale);

      // Subtle grid lines (#E2E6EA)
      const step = worldW > 30 ? 10 : 5;
      ctx.strokeStyle = "#E2E6EA";
      ctx.lineWidth = 1;
      ctx.beginPath();
      const startE = Math.floor(minE / step) * step;
      for (let e = startE; e <= maxE; e += step) {
        const x = toX(e);
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      const startN = Math.floor(minN / step) * step;
      for (let n = startN; n <= maxN; n += step) {
        const y = toY(n);
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      // Emphasize East=0 & North=0 axes for 4-quadrant clarity
      ctx.strokeStyle = "#CBD3DC";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      if (minE <= 0 && maxE >= 0) {
        const x0 = toX(0);
        ctx.moveTo(x0, 0);
        ctx.lineTo(x0, h);
      }
      if (minN <= 0 && maxN >= 0) {
        const y0 = toY(0);
        ctx.moveTo(0, y0);
        ctx.lineTo(w, y0);
      }
      ctx.stroke();

      // Axis labels (clean, non-compact, sign-safe across all 4 quadrants)
      if (!compact) {
        ctx.font = '500 12px "Plus Jakarta Sans", sans-serif';
        ctx.fillStyle = "#59626E";
        ctx.fillText("0,0 Home", Math.min(w - 64, Math.max(10, toX(0) - 54)), Math.min(h - 10, Math.max(22, toY(0) - 8)));
        const nTop = Math.round(maxN);
        const eRight = Math.round(maxE);
        ctx.fillText(`${nTop >= 0 ? "+" : ""}${nTop}m N`, 12, 24);
        ctx.fillText(`${eRight >= 0 ? "+" : ""}${eRight}m E`, w - 64, h - 12);
      }

      // Target Route Polyline (#3B52D4 + soft translucent fill if >= 3 pts)
      if (routePts.length > 0) {
        ctx.beginPath();
        routePts.forEach((wp, idx) => {
          const x = toX(wp.east_m);
          const y = toY(wp.north_m);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        if (routePts.length >= 3) {
          ctx.fillStyle = "rgba(59, 82, 212, 0.05)";
          ctx.fill();
        }
        ctx.strokeStyle = "#3B52D4";
        ctx.lineWidth = 2.2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke();

        // Waypoint markers
        routePts.forEach((wp) => {
          const x = toX(wp.east_m);
          const y = toY(wp.north_m);
          ctx.beginPath();
          ctx.arc(x, y, compact ? 3.5 : 4.5, 0, Math.PI * 2);
          ctx.fillStyle = "#3B52D4";
          ctx.fill();
          if (!compact) {
            ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
            ctx.fillStyle = "#3B52D4";
            ctx.fillText(`WP${wp.wp_id}`, x + 8, y + 4);
          }
        });
      }

      // Raw GPS scatter dots (#93B6FF)
      if (store.trail.length > 0) {
        ctx.fillStyle = "#93B6FF";
        const gpsStride = Math.max(1, Math.floor(store.trail.length / 80));
        for (let i = 0; i < store.trail.length; i += gpsStride) {
          const p = store.trail[i];
          if (p.rawEast !== null && p.rawNorth !== null) {
            ctx.beginPath();
            ctx.arc(toX(p.rawEast), toY(p.rawNorth), 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Fused robot trajectory (#111318)
        ctx.beginPath();
        store.trail.forEach((p, idx) => {
          const x = toX(p.east);
          const y = toY(p.north);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = "#111318";
        ctx.lineWidth = 2.6;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke();
      }

      // Live Robot Marker (Acid-Lime ringed marker + Charcoal core + white callout pill)
      const hasPos = latest != null && latest.east_m != null && latest.north_m != null;
      const rx = hasPos ? toX(latest.east_m as number) : toX(0);
      const ry = hasPos ? toY(latest.north_m as number) : toY(0);

      if (latest && latest.heading_deg != null) {
        // Heading pointer line
        const headingRad = ((90 - latest.heading_deg) * Math.PI) / 180;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + Math.cos(headingRad) * 18, ry - Math.sin(headingRad) * 18);
        ctx.strokeStyle = "#111318";
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(rx, ry, 10, 0, Math.PI * 2);
      ctx.fillStyle = "#DBFF33";
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = "#111318";
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(rx, ry, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = "#111318";
      ctx.fill();

      // Floating callout pill (e.g. "42.3° | 1.01 m/s")
      if (!compact && latest && latest.heading_deg != null) {
        const spd = speedFromVector(latest.meas_vx, latest.meas_vy);
        const label = `${latest.heading_deg.toFixed(1)}° | ${spd.toFixed(2)} m/s`;
        ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
        const tw = ctx.measureText(label).width;
        const pillW = tw + 22;
        const pillH = 28;
        let px = rx - pillW - 16;
        if (px < 10) px = rx + 16;
        const py = Math.max(10, Math.min(h - pillH - 10, ry - pillH / 2));

        ctx.save();
        ctx.shadowColor = "rgba(17, 19, 24, 0.10)";
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 4;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(px, py, pillW, pillH, 14);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = "#111318";
        ctx.fillText(label, px + 11, py + 18);
      }

      ctx.restore();
    };

    const scheduleDraw = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(draw);
    };

    draw();
    const unsub = subscribeTelemetry(scheduleDraw);
    const resizeObs = new ResizeObserver(scheduleDraw);
    resizeObs.observe(canvas);

    return () => {
      unsub();
      resizeObs.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [mapMode, compact, storeRef, subscribeTelemetry, activeRoute, robotStatus.origin_lat, robotStatus.origin_lon]);

  // Secondary Satellite Leaflet map
  useEffect(() => {
    if (mapMode !== "satellite" || !leafletDivRef.current) return;
    setTileError(false);

    const latest = storeRef.current.latest;
    const centerLat = latest?.lat || robotStatus.origin_lat || -6.8915;
    const centerLon = latest?.lon || robotStatus.origin_lon || 107.6107;

    const map = L.map(leafletDivRef.current, {
      center: [centerLat, centerLon],
      zoom: 19,
      zoomControl: true,
      attributionControl: false,
    });

    const tiles = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 20,
    });
    tiles.on("tileerror", () => setTileError(true));
    tiles.addTo(map);

    const trailLine = L.polyline([], { color: "#111318", weight: 3 }).addTo(map);
    const routeLine = L.polyline([], { color: "#3B52D4", weight: 2.5 }).addTo(map);
    const robotMarker = L.circleMarker([centerLat, centerLon], {
      radius: 8,
      color: "#111318",
      weight: 2.5,
      fillColor: "#DBFF33",
      fillOpacity: 1,
    }).addTo(map);

    if (activeRoute && activeRoute.coord_frame === "GEO_LATLON") {
      const coords = activeRoute.waypoints
        .filter((wp): wp is { wp_id: number; lat: number; lon: number; target_speed_mps: number } => "lat" in wp)
        .map((wp) => [wp.lat, wp.lon] as [number, number]);
      if (coords.length > 0) {
        routeLine.setLatLngs(coords);
        map.fitBounds(routeLine.getBounds(), { padding: [24, 24] });
      }
    }

    leafletMapRef.current = map;
    leafletRobotMarkerRef.current = robotMarker;
    leafletTrailLineRef.current = trailLine;
    leafletRouteLineRef.current = routeLine;

    const unsub = subscribeTelemetry((s) => {
      if (s.latest && s.latest.lat != null && s.latest.lon != null && s.latest.lat !== 0 && s.latest.lon !== 0) {
        robotMarker.setLatLng([s.latest.lat, s.latest.lon]);
      }
    });

    return () => {
      unsub();
      map.remove();
      leafletMapRef.current = null;
    };
  }, [mapMode, activeRoute, robotStatus.origin_lat, robotStatus.origin_lon, storeRef, subscribeTelemetry]);

  const latest = storeRef.current.latest;
  const posText =
    latest && latest.east_m != null && latest.north_m != null
      ? `${latest.east_m.toFixed(1)} m E | ${latest.north_m.toFixed(1)} m N`
      : "0.0 m E | 0.0 m N";

  if (compact) {
    return (
      <section className="rounded-[28px] bg-white p-4 shadow-card">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">Live Map</h2>
          <span className="inline-flex items-center rounded-full bg-[#93B6FF] px-3.5 py-1.5 text-[13px] font-bold text-[#111318] tabular-nums">
            {speedBadgeMps.toFixed(2)} m/s
          </span>
        </div>
        <div className="relative h-[196px] w-full overflow-hidden rounded-[20px] bg-[#F5F6F8]">
          <canvas ref={canvasRef} className="h-full w-full block" />
        </div>
        <p className="mt-3 text-[12px] font-medium text-[#59626E] tabular-nums">
          Drift {driftM.toFixed(2)} m | {batteryLabel}
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col rounded-[32px] bg-white p-6 shadow-card">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">Live Map</h2>
          <p className="mt-0.5 text-[12px] font-medium text-[#59626E]">
            {mapMode === "local" ? "Local view | Offline" : "Satellite view | Outdoor"}
          </p>
        </div>

        <div
          className="inline-flex rounded-full bg-[#F5F6F8] p-1"
          role="tablist"
          aria-label="Map view mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mapMode === "local"}
            onClick={() => setMapMode("local")}
            className={`sourcio-press rounded-full px-4 py-1.5 text-[12px] font-semibold ${
              mapMode === "local"
                ? "bg-[#111318] text-white"
                : "text-[#59626E] hover:text-[#111318]"
            }`}
          >
            Local
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mapMode === "satellite"}
            onClick={() => setMapMode("satellite")}
            className={`sourcio-press rounded-full px-4 py-1.5 text-[12px] font-semibold ${
              mapMode === "satellite"
                ? "bg-[#111318] text-white"
                : "text-[#59626E] hover:text-[#111318]"
            }`}
          >
            Satellite
          </button>
        </div>
      </div>

      <div className="relative h-[346px] w-full overflow-hidden rounded-[24px] bg-[#F5F6F8]">
        {mapMode === "local" ? (
          <canvas ref={canvasRef} className="h-full w-full block" />
        ) : (
          <div className="relative h-full w-full">
            <div ref={leafletDivRef} className="h-full w-full" />
            {tileError && (
              <div className="pointer-events-none absolute inset-x-4 bottom-3 z-[400] flex justify-center">
                <span className="rounded-full bg-white/95 px-4 py-1.5 text-[12px] font-semibold text-[#59626E] shadow-pill">
                  Map tiles need internet | Local view stays ready
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex items-center gap-4 text-[#59626E] font-medium">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#3B52D4]" />
            Route
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#111318]" />
            Robot
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#93B6FF]" />
            GPS
          </span>
        </div>
        <span className="font-semibold text-[#111318] tabular-nums">{posText}</span>
      </div>
    </section>
  );
};
