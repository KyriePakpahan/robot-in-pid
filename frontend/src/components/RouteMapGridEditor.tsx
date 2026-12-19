import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { LocateFixed, Minus, Plus } from "lucide-react";
import type { LiveTelemetryStore, TelemetryListener } from "../hooks/useLiveSocket";
import type { LocalWaypoint, RawTrailPoint, RobotStatus } from "../types/telemetry";

const R_EARTH = 6378137.0;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export const HOME_WP: LocalWaypoint = {
  wp_id: 1,
  east_m: 0,
  north_m: 0,
  target_speed_mps: 0.8,
};

interface RouteMapGridEditorProps {
  waypoints: LocalWaypoint[];
  rawTrail?: RawTrailPoint[];
  robotStatus: RobotStatus;
  storeRef: React.MutableRefObject<LiveTelemetryStore>;
  subscribeTelemetry: (listener: TelemetryListener) => () => void;
  viewCenter: { e: number; n: number };
  halfSpanE: number;
  onViewChange: (center: { e: number; n: number }, halfSpanE: number) => void;
  onAddWaypoint: (east: number, north: number) => void;
  onMoveWaypoint: (idx: number, east: number, north: number) => void;
  readOnly?: boolean;
  heightClass?: string;
}

function localEnToLatLon(
  originLat: number,
  originLon: number,
  eastM: number,
  northM: number
): [number, number] {
  const lat = originLat + (northM / R_EARTH) * RAD2DEG;
  const lon = originLon + (eastM / (R_EARTH * Math.cos(originLat * DEG2RAD))) * RAD2DEG;
  return [lat, lon];
}

export const RouteMapGridEditor: React.FC<RouteMapGridEditorProps> = ({
  waypoints,
  rawTrail = [],
  robotStatus,
  storeRef,
  subscribeTelemetry,
  viewCenter,
  halfSpanE,
  onViewChange,
  onAddWaypoint,
  onMoveWaypoint,
  readOnly = false,
  heightClass = "h-[280px] lg:h-[360px]",
}) => {
  const [layerMode, setLayerMode] = useState<"grid" | "map">("grid");
  const [tileError, setTileError] = useState(false);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [hoverPos, setHoverPos] = useState<{ east: number; north: number } | null>(null);
  const [liveRobot, setLiveRobot] = useState<{
    east: number;
    north: number;
    heading: number | null;
    lat: number | null;
    lon: number | null;
  } | null>(null);

  const vbW = 680;
  const vbH = 340;
  const halfSpanN = halfSpanE * (vbH / vbW);
  const minE = viewCenter.e - halfSpanE;
  const maxE = viewCenter.e + halfSpanE;
  const minN = viewCenter.n - halfSpanN;
  const maxN = viewCenter.n + halfSpanN;

  const gridBoxRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const leafletDivRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);

  const viewportRef = useRef({ centerE: viewCenter.e, centerN: viewCenter.n, halfSpanE });
  viewportRef.current = { centerE: viewCenter.e, centerN: viewCenter.n, halfSpanE };

  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origE: number;
    origN: number;
    moved: boolean;
  } | null>(null);

  // Subscribe to live robot pose (throttled ~5 Hz for smooth SVG updates without React overload)
  useEffect(() => {
    let lastUpdate = 0;
    const syncFromStore = () => {
      const latest = storeRef.current.latest;
      if (!latest) return;
      const now = performance.now();
      if (now - lastUpdate < 180) return;
      lastUpdate = now;
      if (latest.east_m !== null && latest.north_m !== null) {
        setLiveRobot({
          east: latest.east_m,
          north: latest.north_m,
          heading: latest.heading_deg,
          lat: latest.lat,
          lon: latest.lon,
        });
      } else if (latest.lat !== null && latest.lon !== null) {
        setLiveRobot({
          east: 0,
          north: 0,
          heading: latest.heading_deg,
          lat: latest.lat,
          lon: latest.lon,
        });
      }
    };
    syncFromStore();
    return subscribeTelemetry(syncFromStore);
  }, [storeRef, subscribeTelemetry]);

  // Anchor coordinates for Map + Grid overlay: prefer SET HOME origin, else live GPS
  const anchorLat = robotStatus.origin_lat ?? liveRobot?.lat ?? null;
  const anchorLon = robotStatus.origin_lon ?? liveRobot?.lon ?? null;
  const hasMapAnchor = anchorLat !== null && anchorLon !== null;
  const showingMap = layerMode === "map" && hasMapAnchor && !tileError;

  // Initialize / teardown Leaflet satellite underlay when in Map + Grid mode
  useEffect(() => {
    if (layerMode !== "map" || !hasMapAnchor) {
      if (leafletMapRef.current) {
        leafletMapRef.current.remove();
        leafletMapRef.current = null;
      }
      return;
    }

    const container = leafletDivRef.current;
    if (!container) return;

    setTileError(false);
    const map = L.map(container, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      touchZoom: false,
      zoomSnap: 0,
      fadeAnimation: false,
      zoomAnimation: false,
    });

    const tiles = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      { maxNativeZoom: 19, maxZoom: 22 }
    );
    tiles.on("tileerror", () => setTileError(true));
    tiles.addTo(map);

    leafletMapRef.current = map;
    return () => {
      map.remove();
      leafletMapRef.current = null;
    };
  }, [layerMode, hasMapAnchor]);

  // Synchronize Leaflet camera 1:1 in meters with the 4-quadrant SVG viewport
  useEffect(() => {
    const map = leafletMapRef.current;
    const box = gridBoxRef.current;
    if (!map || !box || !hasMapAnchor || anchorLat === null || anchorLon === null) return;

    const syncMap = () => {
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0) return;
      map.invalidateSize(false);
      const [cLat, cLon] = localEnToLatLon(anchorLat, anchorLon, viewCenter.e, viewCenter.n);
      const metersPerPx = (2 * halfSpanE) / rect.width;
      const worldMetersPerPxAtZ0 = 156543.03392 * Math.cos(cLat * DEG2RAD);
      const exactZoom = Math.max(12, Math.min(22, Math.log2(worldMetersPerPxAtZ0 / metersPerPx)));
      map.setView([cLat, cLon], exactZoom, { animate: false });
    };

    syncMap();
    const ro = new ResizeObserver(syncMap);
    ro.observe(box);
    return () => ro.disconnect();
  }, [layerMode, hasMapAnchor, anchorLat, anchorLon, viewCenter.e, viewCenter.n, halfSpanE]);

  const toSvgX = (e: number) => ((e - minE) / (maxE - minE)) * vbW;
  const toSvgY = (n: number) => vbH - ((n - minN) / (maxN - minN)) * vbH;

  const snapStep = halfSpanE <= 25 ? 0.5 : 1.0;
  const snapMeters = (val: number) => Math.round(val / snapStep) * snapStep;

  const clientToMeters = (clientX: number, clientY: number): { east: number; north: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const sx = ((clientX - rect.left) / rect.width) * vbW;
    const sy = ((clientY - rect.top) / rect.height) * vbH;
    const east = minE + (sx / vbW) * (maxE - minE);
    const north = minN + ((vbH - sy) / vbH) * (maxN - minN);
    return {
      east: snapMeters(east),
      north: snapMeters(north),
    };
  };

  // Non-passive wheel listener: scroll pans 4 quadrants, Ctrl/Meta + scroll zooms
  useEffect(() => {
    const el = gridBoxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const { centerE, centerN, halfSpanE: curHalfE } = viewportRef.current;
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY > 0 ? 1.16 : 0.86;
        const nextSpan = Math.max(6, Math.min(80, Math.round(curHalfE * factor * 10) / 10));
        onViewChange({ e: centerE, n: centerN }, nextSpan);
        return;
      }

      const curHalfN = curHalfE * (vbH / vbW);
      let dx = e.deltaX;
      let dy = e.deltaY;
      if (e.shiftKey && dx === 0) {
        dx = dy;
        dy = 0;
      }
      const dE = (dx / rect.width) * (2 * curHalfE);
      const dN = -(dy / rect.height) * (2 * curHalfN);
      onViewChange(
        {
          e: Math.max(-150, Math.min(150, centerE + dE)),
          n: Math.max(-150, Math.min(150, centerN + dN)),
        },
        curHalfE
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onViewChange]);

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).dataset.wpNode === "true") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origE: viewCenter.e,
      origN: viewCenter.n,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const pos = clientToMeters(e.clientX, e.clientY);
    if (pos) setHoverPos(pos);

    if (!readOnly && draggingIdx !== null && draggingIdx > 0) {
      if (!pos) return;
      onMoveWaypoint(draggingIdx, pos.east, pos.north);
      return;
    }

    const pan = panRef.current;
    if (!pan) return;
    const dxPx = e.clientX - pan.startX;
    const dyPx = e.clientY - pan.startY;
    if (!pan.moved && Math.hypot(dxPx, dyPx) > 5) {
      pan.moved = true;
      setIsPanning(true);
    }
    if (pan.moved) {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || rect.height === 0) return;
      const dE = -(dxPx / rect.width) * (2 * halfSpanE);
      const dN = (dyPx / rect.height) * (2 * halfSpanN);
      onViewChange(
        {
          e: Math.max(-150, Math.min(150, pan.origE + dE)),
          n: Math.max(-150, Math.min(150, pan.origN + dN)),
        },
        halfSpanE
      );
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingIdx !== null) {
      setDraggingIdx(null);
    }
    const pan = panRef.current;
    if (pan) {
      if (e.currentTarget.hasPointerCapture(pan.pointerId)) {
        e.currentTarget.releasePointerCapture(pan.pointerId);
      }
      if (!pan.moved && !readOnly) {
        const pos = clientToMeters(e.clientX, e.clientY);
        if (pos) onAddWaypoint(pos.east, pos.north);
      }
      panRef.current = null;
      setIsPanning(false);
    }
  };

  // Dynamic 4-quadrant grid lines
  const gridStep = halfSpanE <= 10 ? 2 : halfSpanE <= 25 ? 5 : halfSpanE <= 50 ? 10 : 20;
  const eastLines: number[] = [];
  for (let e = Math.ceil(minE / gridStep) * gridStep; e <= maxE; e += gridStep) {
    eastLines.push(e);
  }
  const northLines: number[] = [];
  for (let n = Math.ceil(minN / gridStep) * gridStep; n <= maxN; n += gridStep) {
    northLines.push(n);
  }

  const polyPoints = waypoints.map((wp) => `${toSvgX(wp.east_m)},${toSvgY(wp.north_m)}`).join(" ");
  const rawTrailPoints = rawTrail.map((p) => `${toSvgX(p.east_m)},${toSvgY(p.north_m)}`).join(" ");
  const originX = toSvgX(0);
  const originY = toSvgY(0);

  const gridLineColor = showingMap ? "rgba(255, 255, 255, 0.30)" : "#E2E6EA";
  const axisLineColor = showingMap ? "rgba(219, 255, 51, 0.80)" : "#BFC7D1";
  const tickColor = showingMap ? "#FFFFFF" : "#7A8494";
  const compassColor = showingMap ? "#FFFFFF" : "#59626E";

  return (
    <div
      ref={gridBoxRef}
      className="relative overflow-hidden rounded-[24px] bg-[#F5F6F8] select-none"
    >
      {/* Underlying 1:1 Meter-Synced Leaflet Satellite Map */}
      {layerMode === "map" && hasMapAnchor && (
        <div
          ref={leafletDivRef}
          className={`absolute inset-0 z-0 pointer-events-none ${tileError ? "opacity-0" : "opacity-100"}`}
        />
      )}

      {/* Top-Left Layer Switcher: Grid | Map + Grid */}
      <div className="absolute top-2.5 left-2.5 z-20 flex items-center gap-0.5 rounded-full bg-white/95 p-1 shadow-pill">
        <button
          type="button"
          onClick={() => setLayerMode("grid")}
          className={`sourcio-press h-7 sm:h-8 rounded-full px-2.5 sm:px-3 text-[11px] font-bold ${
            layerMode === "grid"
              ? "bg-[#111318] text-white"
              : "bg-transparent text-[#59626E] hover:text-[#111318]"
          }`}
        >
          Grid
        </button>
        <button
          type="button"
          onClick={() => setLayerMode("map")}
          className={`sourcio-press h-7 sm:h-8 rounded-full px-2.5 sm:px-3 text-[11px] font-bold ${
            layerMode === "map"
              ? "bg-[#111318] text-white"
              : "bg-transparent text-[#59626E] hover:text-[#111318]"
          }`}
        >
          Map + Grid
        </button>
      </div>

      {/* Offline / No GPS fallback pill when Map + Grid is selected without tiles or GPS */}
      {layerMode === "map" && (!hasMapAnchor || tileError) && (
        <div className="pointer-events-none absolute top-13 left-2.5 z-20 rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#59626E] shadow-pill">
          {!hasMapAnchor ? "Waiting for GPS | Grid active" : "Offline | Grid active"}
        </div>
      )}

      {/* Top-Right Zoom & Center Pill Controls */}
      <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1 rounded-full bg-white/95 p-1 shadow-pill">
        <button
          type="button"
          onClick={() =>
            onViewChange(viewCenter, Math.min(80, Math.round(halfSpanE * 1.25)))
          }
          aria-label="Zoom out grid"
          className="sourcio-press h-7 w-7 sm:h-8 sm:w-8 rounded-full bg-[#F5F6F8] text-[#111318] hover:bg-[#E2E6EA] flex items-center justify-center"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() =>
            onViewChange(viewCenter, Math.max(6, Math.round(halfSpanE * 0.8)))
          }
          aria-label="Zoom in grid"
          className="sourcio-press h-7 w-7 sm:h-8 sm:w-8 rounded-full bg-[#F5F6F8] text-[#111318] hover:bg-[#E2E6EA] flex items-center justify-center"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onViewChange({ e: 0, n: 0 }, 20)}
          aria-label="Center grid on Home"
          className="sourcio-press h-7 w-7 sm:h-8 sm:w-auto rounded-full bg-[#111318] sm:px-3 text-[11px] font-bold text-white hover:bg-[#111318]/90 flex items-center justify-center gap-1"
        >
          <LocateFixed className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Center</span>
        </button>
      </div>

      {/* Top Interactive 4-Quadrant Metric SVG Overlay */}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${vbW} ${vbH}`}
        className={`relative z-10 w-full ${heightClass} block touch-none ${
          isPanning ? "cursor-grabbing" : readOnly ? "cursor-grab" : "cursor-crosshair"
        }`}
        onPointerDown={handleSvgPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          setHoverPos(null);
          if (draggingIdx !== null) setDraggingIdx(null);
        }}
        role="application"
        aria-label="Interactive 4-quadrant route map and grid canvas"
      >
        {/* Dynamic vertical East grid lines */}
        {eastLines.map((e) => {
          const x = toSvgX(e);
          const isAxis = e === 0;
          return (
            <g key={`gx-${e}`}>
              <line
                x1={x}
                y1={0}
                x2={x}
                y2={vbH}
                stroke={isAxis ? axisLineColor : gridLineColor}
                strokeWidth={isAxis ? 1.7 : 1}
              />
              {!isAxis && x > 58 && x < vbW - 58 && (
                <text
                  x={x}
                  y={Math.min(vbH - 34, Math.max(54, originY + 14))}
                  textAnchor="middle"
                  fill={tickColor}
                  fontSize="10"
                  fontWeight="600"
                  fontFamily="Plus Jakarta Sans, sans-serif"
                >
                  {e > 0 ? `+${e}` : e}
                </text>
              )}
            </g>
          );
        })}

        {/* Dynamic horizontal North grid lines */}
        {northLines.map((n) => {
          const y = toSvgY(n);
          const isAxis = n === 0;
          return (
            <g key={`gy-${n}`}>
              <line
                x1={0}
                y1={y}
                x2={vbW}
                y2={y}
                stroke={isAxis ? axisLineColor : gridLineColor}
                strokeWidth={isAxis ? 1.7 : 1}
              />
              {!isAxis && y > 18 && y < vbH - 28 && (
                <text
                  x={Math.min(vbW - 24, Math.max(24, originX + 18))}
                  y={y + 3.5}
                  textAnchor="middle"
                  fill={tickColor}
                  fontSize="10"
                  fontWeight="600"
                  fontFamily="Plus Jakarta Sans, sans-serif"
                >
                  {n > 0 ? `+${n}` : n}
                </text>
              )}
            </g>
          );
        })}

        {/* Compass edge labels (offset cleanly clear of top pills and axis ticks) */}
        <text
          x={vbW / 2}
          y={54}
          textAnchor="middle"
          fill={compassColor}
          fontSize="11"
          fontWeight="700"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          N (+N)
        </text>
        <text
          x={vbW / 2}
          y={vbH - 28}
          textAnchor="middle"
          fill={compassColor}
          fontSize="11"
          fontWeight="700"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          S (-N)
        </text>
        <text
          x={12}
          y={vbH / 2 - 14}
          textAnchor="start"
          fill={compassColor}
          fontSize="11"
          fontWeight="700"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          W (-E)
        </text>
        <text
          x={vbW - 12}
          y={vbH / 2 - 14}
          textAnchor="end"
          fill={compassColor}
          fontSize="11"
          fontWeight="700"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          E (+E)
        </text>

        {/* Optional recorded raw trail (muted dashed overlay for raw vs simplified comparison) */}
        {rawTrail.length >= 2 && (
          <polyline
            points={rawTrailPoints}
            fill="none"
            stroke={showingMap ? "rgba(255,255,255,0.65)" : "#93B6FF"}
            strokeWidth={2}
            strokeDasharray="5 4"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}

        {/* Filled translucent polygon when >= 3 waypoints */}
        {waypoints.length >= 3 && (
          <polygon
            points={polyPoints}
            fill={showingMap ? "rgba(219, 255, 51, 0.14)" : "rgba(59, 82, 212, 0.06)"}
          />
        )}

        {/* Target simplified path polyline */}
        {waypoints.length >= 2 && (
          <polyline
            points={polyPoints}
            fill="none"
            stroke={showingMap ? "#DBFF33" : "#3B52D4"}
            strokeWidth={2.6}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}

        {/* Live robot position + CMPS12 heading arrow */}
        {liveRobot && (
          <g
            transform={`translate(${toSvgX(liveRobot.east)}, ${toSvgY(liveRobot.north)})`}
            className="pointer-events-none"
          >
            <circle r={11} fill="#93B6FF" fillOpacity={0.35} />
            <g transform={`rotate(${liveRobot.heading ?? 0})`}>
              <polygon
                points="0,-9 6,6 0,3 -6,6"
                fill="#3B52D4"
                stroke="#FFFFFF"
                strokeWidth={1.5}
              />
            </g>
          </g>
        )}

        {/* Waypoint nodes (WP1 locked at Home 0,0; WP2+ draggable) */}
        {waypoints.map((wp, idx) => {
          const isHome = idx === 0;
          const cx = toSvgX(wp.east_m);
          const cy = toSvgY(wp.north_m);
          return (
            <g
              key={wp.wp_id}
              data-wp-node="true"
              onPointerDown={(e) => {
                e.stopPropagation();
                if (!readOnly && !isHome) setDraggingIdx(idx);
              }}
              className={
                readOnly || isHome ? "cursor-default" : "cursor-grab active:cursor-grabbing"
              }
            >
              {isHome && (
                <circle
                  data-wp-node="true"
                  cx={cx}
                  cy={cy}
                  r={18}
                  fill="#DBFF33"
                  fillOpacity={0.9}
                />
              )}
              <circle
                data-wp-node="true"
                cx={cx}
                cy={cy}
                r={13}
                fill="#111318"
                stroke={showingMap ? "#FFFFFF" : "none"}
                strokeWidth={showingMap ? 1.5 : 0}
              />
              <text
                data-wp-node="true"
                x={cx}
                y={cy + 4}
                textAnchor="middle"
                fill="#DBFF33"
                fontSize="12"
                fontWeight="700"
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                {wp.wp_id}
              </text>
              {isHome && (
                <text
                  data-wp-node="true"
                  x={cx}
                  y={cy - 22}
                  textAnchor="middle"
                  fill={showingMap ? "#FFFFFF" : "#111318"}
                  fontSize="10"
                  fontWeight="700"
                  fontFamily="Plus Jakarta Sans, sans-serif"
                >
                  Home (0,0)
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* Bottom Status Strip */}
      <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 z-20 flex items-center justify-between gap-2 text-[11px] font-medium">
        <span
          className={`rounded-full px-2.5 py-0.5 ${
            showingMap
              ? "bg-[#111318]/75 text-white"
              : "bg-transparent text-[#59626E]"
          }`}
        >
          {readOnly ? "Scroll or drag to pan" : "Scroll or drag to pan | Tap to add point"}
        </span>
        <span
          className={`rounded-full px-2.5 py-0.5 tabular-nums font-semibold ${
            showingMap
              ? "bg-[#111318]/75 text-[#DBFF33]"
              : "bg-transparent text-[#111318]"
          }`}
        >
          {hoverPos
            ? `${hoverPos.east >= 0 ? "+" : ""}${hoverPos.east}m E | ${hoverPos.north >= 0 ? "+" : ""}${hoverPos.north}m N`
            : `Scale ±${Math.round(halfSpanE)}m`}
        </span>
      </div>
    </div>
  );
};
