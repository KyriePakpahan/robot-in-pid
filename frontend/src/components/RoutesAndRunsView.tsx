import React, { useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Plus, Trash2 } from "lucide-react";
import {
  formatRunTimestamp,
  type AppView,
  type ExperimentRecord,
  type LocalWaypoint,
  type RouteRecord,
} from "../types/telemetry";
import { api } from "../services/api";

interface RoutesAndRunsViewProps {
  routes: RouteRecord[];
  experiments: ExperimentRecord[];
  activeRouteId: string | null;
  isRobotRunning: boolean;
  isRecording: boolean;
  onSwitchView: (view: AppView) => void;
  onOpenImportModal: () => void;
  onSaveNewRoute: (name: string, waypoints: LocalWaypoint[], autoUpload: boolean) => Promise<void>;
  onUploadRoute: (route: RouteRecord) => Promise<void>;
  onRequestDeleteRoute: (route: RouteRecord) => void;
  onRequestDeleteExperiment: (exp: ExperimentRecord) => void;
  onOpenReplay: (exp: ExperimentRecord) => void;
  onToggleRecording: () => void;
}

type PresetId = "straight" | "lshape" | "square" | "custom";

const PRESETS: Record<Exclude<PresetId, "custom">, { name: string; points: LocalWaypoint[] }> = {
  straight: {
    name: "Straight 20m Calibration",
    points: [
      { wp_id: 1, east_m: 0, north_m: 0, target_speed_mps: 0.8 },
      { wp_id: 2, east_m: 10, north_m: 0, target_speed_mps: 1.0 },
      { wp_id: 3, east_m: 20, north_m: 0, target_speed_mps: 0.8 },
    ],
  },
  lshape: {
    name: "L-Shape 10m Path",
    points: [
      { wp_id: 1, east_m: 0, north_m: 0, target_speed_mps: 0.8 },
      { wp_id: 2, east_m: 10, north_m: 0, target_speed_mps: 1.0 },
      { wp_id: 3, east_m: 10, north_m: 10, target_speed_mps: 0.9 },
    ],
  },
  square: {
    name: "Square 10m Outdoor Test",
    points: [
      { wp_id: 1, east_m: 0, north_m: 0, target_speed_mps: 0.8 },
      { wp_id: 2, east_m: 10, north_m: 0, target_speed_mps: 1.1 },
      { wp_id: 3, east_m: 10, north_m: 10, target_speed_mps: 1.1 },
      { wp_id: 4, east_m: 0, north_m: 10, target_speed_mps: 0.8 },
    ],
  },
};

function runStatusBadge(finalState: string | null): { label: string; className: string } {
  if (finalState === "COMPLETED") {
    return { label: "Done", className: "bg-[#DBFF33] text-[#111318]" };
  }
  if (finalState === "STOPPED" || finalState === "FAULT") {
    return { label: "Stopped", className: "bg-[#93B6FF] text-[#111318]" };
  }
  if (finalState === "MANUAL_STOP") {
    return { label: "Manual", className: "bg-[#F5F6F8] text-[#59626E]" };
  }
  return { label: "Active", className: "bg-[#93B6FF] text-[#111318]" };
}

export const RoutesAndRunsView: React.FC<RoutesAndRunsViewProps> = ({
  routes,
  experiments,
  activeRouteId,
  isRobotRunning,
  isRecording,
  onSwitchView,
  onOpenImportModal,
  onSaveNewRoute,
  onUploadRoute,
  onRequestDeleteRoute,
  onRequestDeleteExperiment,
  onOpenReplay,
  onToggleRecording,
}) => {
  const [preset, setPreset] = useState<PresetId>("square");
  const [routeName, setRouteName] = useState(PRESETS.square.name);
  const [waypoints, setWaypoints] = useState<LocalWaypoint[]>(PRESETS.square.points);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const svgRef = useRef<SVGSVGElement | null>(null);

  // Coordinate space for interactive SVG editor: East [-4..24], North [-4..16]
  const minE = -4;
  const maxE = 24;
  const minN = -3;
  const maxN = 15;
  const vbW = 680;
  const vbH = 310;

  const toSvgX = (e: number) => ((e - minE) / (maxE - minE)) * vbW;
  const toSvgY = (n: number) => vbH - ((n - minN) / (maxN - minN)) * vbH;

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
      east: Math.round(Math.max(minE + 1, Math.min(maxE - 1, east)) * 2) / 2,
      north: Math.round(Math.max(minN + 1, Math.min(maxN - 1, north)) * 2) / 2,
    };
  };

  const applyPreset = (id: Exclude<PresetId, "custom">) => {
    setPreset(id);
    setRouteName(PRESETS[id].name);
    setWaypoints(PRESETS[id].points.map((p) => ({ ...p })));
  };

  const handleCanvasClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (draggingIdx !== null) return;
    if ((e.target as HTMLElement).dataset.wpNode === "true") return;
    const pos = clientToMeters(e.clientX, e.clientY);
    if (!pos) return;
    setPreset("custom");
    setWaypoints((prev) => [
      ...prev,
      {
        wp_id: prev.length + 1,
        east_m: pos.east,
        north_m: pos.north,
        target_speed_mps: 0.9,
      },
    ]);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingIdx === null) return;
    const pos = clientToMeters(e.clientX, e.clientY);
    if (!pos) return;
    setPreset("custom");
    setWaypoints((prev) =>
      prev.map((wp, idx) =>
        idx === draggingIdx ? { ...wp, east_m: pos.east, north_m: pos.north } : wp
      )
    );
  };

  const handleSpeedChange = (idx: number, speed: number) => {
    const safe = Number.isFinite(speed) ? Math.max(0.1, Math.min(2.0, speed)) : 0.8;
    setWaypoints((prev) =>
      prev.map((wp, i) => (i === idx ? { ...wp, target_speed_mps: safe } : wp))
    );
  };

  const removeWaypoint = (idx: number) => {
    setPreset("custom");
    setWaypoints((prev) =>
      prev
        .filter((_, i) => i !== idx)
        .map((wp, newIdx) => ({ ...wp, wp_id: newIdx + 1 }))
    );
  };

  const handleSave = async (autoUpload: boolean) => {
    if (waypoints.length === 0 || !routeName.trim()) return;
    setSaving(true);
    try {
      await onSaveNewRoute(routeName.trim(), waypoints, autoUpload);
    } finally {
      setSaving(false);
    }
  };

  const routeNameById = new Map(routes.map((r) => [r.id, r.name]));

  // Polyline string for SVG
  const polyPoints = waypoints.map((wp) => `${toSvgX(wp.east_m)},${toSvgY(wp.north_m)}`).join(" ");

  return (
    <div className="max-w-[1440px] mx-auto px-4 py-4 lg:px-9 lg:py-9 min-h-[100dvh]">
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,768fr)_minmax(0,576fr)] gap-6 items-start">
        {/* LEFT COLUMN: Back + Lime Header Pill + Route Editor */}
        <div className="flex flex-col gap-6 min-w-0">
          {/* Header Pill */}
          <header className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onSwitchView("monitor")}
              aria-label="Back to Live Monitor"
              className="sourcio-press h-[68px] w-[68px] lg:h-[84px] lg:w-[84px] shrink-0 rounded-full bg-white text-[#111318] flex items-center justify-center shadow-pill hover:bg-[#F5F6F8]"
            >
              <ArrowLeft className="h-6 w-6" />
            </button>

            <div className="flex-1 min-w-0 h-[68px] lg:h-[84px] rounded-full bg-[#DBFF33] px-5 lg:px-7 flex items-center justify-between gap-3 shadow-pill">
              <div className="min-w-0">
                <h1 className="text-[18px] lg:text-[22px] font-bold tracking-tight text-[#111318] truncate">
                  Routes &amp; Runs
                </h1>
                <p className="text-[12px] font-semibold text-[#111318]/80 tabular-nums truncate">
                  {routes.length} routes | {experiments.length} runs
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenImportModal}
                className="sourcio-press shrink-0 h-11 lg:h-12 rounded-full bg-[#111318] px-5 lg:px-6 text-[13px] lg:text-[14px] font-bold text-white hover:bg-[#111318]/90"
              >
                + Import
              </button>
            </div>
          </header>

          {/* Route Editor Card */}
          <section className="rounded-[32px] bg-white p-5 lg:p-6 shadow-card">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">
                Route Editor
              </h2>

              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: "straight", label: "Straight" },
                    { id: "lshape", label: "L-Shape" },
                    { id: "square", label: "Square 10m" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => applyPreset(item.id)}
                    className={`sourcio-press rounded-full px-4 py-1.5 text-[12px] font-semibold ${
                      preset === item.id
                        ? "bg-[#93B6FF] text-[#111318]"
                        : "bg-[#F5F6F8] text-[#59626E] hover:text-[#111318]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setPreset("custom");
                    setWaypoints([]);
                  }}
                  className="sourcio-press rounded-full bg-[#FFF1F2] px-4 py-1.5 text-[12px] font-semibold text-[#BE123C] hover:bg-[#FFE4E6]"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Interactive 2D Grid Canvas */}
            <div className="relative overflow-hidden rounded-[24px] bg-[#F5F6F8] select-none">
              <svg
                ref={svgRef}
                viewBox={`0 0 ${vbW} ${vbH}`}
                className="w-full h-[250px] lg:h-[310px] block touch-none cursor-crosshair"
                onClick={handleCanvasClick}
                onPointerMove={handlePointerMove}
                onPointerUp={() => setDraggingIdx(null)}
                onPointerLeave={() => setDraggingIdx(null)}
                role="application"
                aria-label="Interactive route waypoint canvas"
              >
                {/* Grid lines every 5m */}
                {[-5, 0, 5, 10, 15, 20].map((e) => (
                  <line
                    key={`gx-${e}`}
                    x1={toSvgX(e)}
                    y1={0}
                    x2={toSvgX(e)}
                    y2={vbH}
                    stroke="#E2E6EA"
                    strokeWidth={e === 0 ? 1.5 : 1}
                  />
                ))}
                {[0, 5, 10, 15].map((n) => (
                  <line
                    key={`gy-${n}`}
                    x1={0}
                    y1={toSvgY(n)}
                    x2={vbW}
                    y2={toSvgY(n)}
                    stroke="#E2E6EA"
                    strokeWidth={n === 0 ? 1.5 : 1}
                  />
                ))}

                {/* Filled translucent area when >= 3 points */}
                {waypoints.length >= 3 && (
                  <polygon points={polyPoints} fill="rgba(59, 82, 212, 0.06)" />
                )}

                {/* Connecting path */}
                {waypoints.length >= 2 && (
                  <polyline
                    points={polyPoints}
                    fill="none"
                    stroke="#3B52D4"
                    strokeWidth={2.4}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}

                {/* Draggable numbered waypoint nodes */}
                {waypoints.map((wp, idx) => {
                  const cx = toSvgX(wp.east_m);
                  const cy = toSvgY(wp.north_m);
                  return (
                    <g
                      key={wp.wp_id}
                      data-wp-node="true"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setDraggingIdx(idx);
                      }}
                      className="cursor-grab active:cursor-grabbing"
                    >
                      <circle
                        data-wp-node="true"
                        cx={cx}
                        cy={cy}
                        r={13}
                        fill="#111318"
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
                    </g>
                  );
                })}
              </svg>

              <span className="pointer-events-none absolute bottom-3 left-4 text-[12px] font-medium text-[#59626E]">
                Tap grid to add point | Drag to adjust
              </span>
            </div>

            {/* Waypoint Capsule List */}
            <div className="mt-4 flex flex-col gap-2 max-h-[212px] overflow-y-auto thin-scroll pr-1">
              {waypoints.length === 0 ? (
                <div className="rounded-full bg-[#F5F6F8] px-5 py-3 text-[13px] font-medium text-[#59626E]">
                  No waypoints yet | Tap grid or choose a preset above
                </div>
              ) : (
                waypoints.map((wp, idx) => (
                  <div
                    key={wp.wp_id}
                    className="rounded-full bg-[#F5F6F8] px-5 py-2.5 flex items-center justify-between gap-3 text-[13px] font-semibold text-[#111318] tabular-nums"
                  >
                    <span className="truncate">
                      #{wp.wp_id} | {wp.east_m} m, {wp.north_m} m | {wp.target_speed_mps.toFixed(1)} m/s
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <label className="sr-only" htmlFor={`wp-speed-${wp.wp_id}`}>
                        Speed for point {wp.wp_id}
                      </label>
                      <input
                        id={`wp-speed-${wp.wp_id}`}
                        type="number"
                        step="0.1"
                        min="0.1"
                        max="2.0"
                        value={wp.target_speed_mps}
                        onChange={(e) => handleSpeedChange(idx, parseFloat(e.target.value))}
                        className="w-16 rounded-full bg-white px-2.5 py-1 text-center text-[12px] font-semibold text-[#111318] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => removeWaypoint(idx)}
                        aria-label={`Remove point ${wp.wp_id}`}
                        className="sourcio-press h-8 w-8 rounded-full bg-white text-[#59626E] hover:text-[#BE123C] flex items-center justify-center"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Editor Save / Upload Footer */}
            <div className="mt-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <label className="sr-only" htmlFor="route-editor-name">
                Route name
              </label>
              <input
                id="route-editor-name"
                type="text"
                value={routeName}
                onChange={(e) => setRouteName(e.target.value)}
                placeholder="Route name"
                className="flex-1 h-[50px] rounded-full bg-[#F5F6F8] px-5 text-[14px] font-semibold text-[#111318] placeholder:text-[#59626E]"
              />
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={saving || waypoints.length === 0 || !routeName.trim()}
                  onClick={() => void handleSave(false)}
                  className="sourcio-press flex-1 sm:flex-none h-[50px] rounded-full bg-[#DBFF33] px-7 text-[14px] font-bold text-[#111318] disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  type="button"
                  disabled={saving || isRobotRunning || waypoints.length === 0 || !routeName.trim()}
                  onClick={() => void handleSave(true)}
                  className="sourcio-press flex-1 sm:flex-none h-[50px] rounded-full bg-[#111318] px-7 text-[14px] font-bold text-white disabled:opacity-50"
                >
                  Upload
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Saved Routes Card + Recent Runs Frosted Tray */}
        <div className="flex flex-col gap-6 min-w-0">
          {/* Saved Routes Card */}
          <section className="rounded-[32px] bg-white p-5 lg:p-6 shadow-card">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">
                  Saved Routes
                </h2>
                <p className="text-[12px] font-medium text-[#59626E]">Your saved paths</p>
              </div>
              <button
                type="button"
                onClick={onOpenImportModal}
                aria-label="Import route file"
                className="sourcio-press h-12 w-12 rounded-full bg-[#111318] text-white flex items-center justify-center hover:bg-[#111318]/90"
              >
                <ArrowUpRight className="h-5 w-5" />
              </button>
            </div>

            {routes.length === 0 ? (
              /* Empty State matching FigCraft 04 */
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <span className="h-12 w-12 rounded-full bg-[#F5F6F8] text-[#111318] flex items-center justify-center mb-3">
                  <Plus className="h-5 w-5" />
                </span>
                <p className="text-[16px] font-bold text-[#111318]">No Routes Yet</p>
                <p className="mt-1 text-[12px] font-medium text-[#59626E]">
                  Tap the map or import a file to start
                </p>
                <div className="mt-4 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => applyPreset("square")}
                    className="sourcio-press rounded-full bg-[#DBFF33] px-5 py-2.5 text-[13px] font-bold text-[#111318]"
                  >
                    Create
                  </button>
                  <button
                    type="button"
                    onClick={onOpenImportModal}
                    className="sourcio-press rounded-full bg-[#111318] px-5 py-2.5 text-[13px] font-bold text-white"
                  >
                    Import
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3 max-h-[256px] overflow-y-auto thin-scroll pr-1">
                {routes.map((route) => {
                  const isGeo = route.coord_frame === "GEO_LATLON";
                  const isActive = route.id === activeRouteId;
                  return (
                    <div
                      key={route.id}
                      className={`rounded-full p-2.5 pr-4 flex items-center justify-between gap-3 ${
                        isActive ? "bg-[#93B6FF]/30" : "bg-[#F5F6F8]"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`h-11 w-11 shrink-0 rounded-full flex items-center justify-center text-[12px] font-bold ${
                            isGeo
                              ? "bg-[#DBFF33] text-[#111318]"
                              : "bg-white text-[#3B52D4]"
                          }`}
                        >
                          {isGeo ? "GEO" : "EN"}
                        </span>
                        <div className="min-w-0">
                          <p className="text-[14px] font-bold text-[#111318] truncate">
                            {route.name}
                          </p>
                          <p
                            className={`text-[12px] font-medium truncate ${
                              isGeo ? "text-[#3B52D4]" : "text-[#59626E]"
                            }`}
                          >
                            {route.waypoints.length} points | {isGeo ? "GPS" : "Local"}
                            {isActive ? " | Active" : ""}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          disabled={isRobotRunning}
                          onClick={() => {
                            void onUploadRoute(route).catch(() => {
                              // Error toast already shown by parent handler
                            });
                          }}
                          className="sourcio-press rounded-full bg-[#111318] px-4 py-2 text-[12px] font-bold text-white disabled:opacity-45"
                        >
                          Upload
                        </button>
                        <button
                          type="button"
                          disabled={isRobotRunning}
                          onClick={() => onRequestDeleteRoute(route)}
                          className="sourcio-press text-[12px] font-semibold text-[#BE123C] hover:underline disabled:opacity-45"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recent Runs Frosted Tray (#E2E6EA) */}
          <section className="rounded-[32px] bg-[#E2E6EA] p-5 lg:p-6 shadow-tray flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">
                Recent Runs
              </h2>
              <button
                type="button"
                onClick={onToggleRecording}
                className={`sourcio-press rounded-full px-5 py-1.5 text-[12px] font-bold ${
                  isRecording
                    ? "bg-[#BE123C] text-white"
                    : "bg-[#93B6FF] text-[#111318]"
                }`}
              >
                {isRecording ? "STOP REC" : "REC"}
              </button>
            </div>

            {experiments.length === 0 ? (
              <div className="rounded-[24px] bg-white p-5 text-center shadow-pill">
                <p className="text-[14px] font-bold text-[#111318]">No Runs Recorded Yet</p>
                <p className="mt-1 text-[12px] font-medium text-[#59626E]">
                  Start a mission or tap REC to save live data
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-3 max-h-[348px] overflow-y-auto thin-scroll pr-1">
                {experiments.map((exp) => {
                  const badge = runStatusBadge(exp.final_state);
                  const routeLabel =
                    (exp.route_id && routeNameById.get(exp.route_id)) || "Manual Run";
                  const drift =
                    exp.rmse_cte_m != null ? `${exp.rmse_cte_m.toFixed(2)} m` : "0.00 m";
                  const avgSpeed =
                    exp.mean_speed_mps != null ? `${exp.mean_speed_mps.toFixed(2)} m/s` : "0.00 m/s";
                  const dur =
                    exp.duration_s != null ? `${Math.round(exp.duration_s)} s` : "0 s";

                  return (
                    <article
                      key={exp.id}
                      className="rounded-[24px] bg-white p-4 shadow-pill flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[14px] font-bold text-[#111318] truncate">
                          {routeLabel} | {formatRunTimestamp(exp.started_at)}
                        </h3>
                        <span
                          className={`shrink-0 rounded-full px-3 py-0.5 text-[12px] font-bold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </div>

                      <p className="text-[12px] font-medium text-[#59626E] tabular-nums">
                        Avg drift {drift} | {avgSpeed} | {dur}
                      </p>

                      <div className="mt-1 flex items-center justify-between gap-2 text-[12px] font-semibold">
                        <div className="flex items-center gap-2 text-[#3B52D4]">
                          <button
                            type="button"
                            onClick={() => onOpenReplay(exp)}
                            className="hover:underline"
                          >
                            Replay
                          </button>
                          <span className="text-[#59626E]">|</span>
                          <a
                            href={api.exportExperimentUrl(exp.id, "csv")}
                            download
                            className="hover:underline"
                          >
                            CSV
                          </a>
                          <span className="text-[#59626E]">|</span>
                          <a
                            href={api.exportExperimentUrl(exp.id, "parquet")}
                            download
                            className="hover:underline"
                          >
                            Parquet
                          </a>
                        </div>

                        <button
                          type="button"
                          disabled={isRobotRunning}
                          onClick={() => onRequestDeleteExperiment(exp)}
                          className="text-[#BE123C] hover:underline disabled:opacity-45"
                        >
                          Delete
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Status lock bar matching FigCraft 02B */}
            <div className="rounded-full bg-white px-5 py-3 text-[12px] font-medium text-[#59626E] shadow-pill">
              {isRobotRunning
                ? "Editing paused while robot is moving"
                : "Ready to edit routes and export runs"}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
