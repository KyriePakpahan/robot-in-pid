import React, { useState } from "react";
import { ArrowLeft, ArrowUpRight, Plus, Radio, Trash2 } from "lucide-react";
import type { LiveTelemetryStore, TelemetryListener } from "../hooks/useLiveSocket";
import type { UsePhoneGpsResult } from "../hooks/usePhoneGps";
import {
  formatRunTimestamp,
  type AppView,
  type ExperimentRecord,
  type LocalWaypoint,
  type RawTrailPoint,
  type RobotStatus,
  type RouteRecord,
} from "../types/telemetry";
import { api } from "../services/api";
import { HOME_WP, RouteMapGridEditor } from "./RouteMapGridEditor";
import { RecordPathModal } from "./RecordPathModal";

interface RoutesAndRunsViewProps {
  routes: RouteRecord[];
  experiments: ExperimentRecord[];
  activeRouteId: string | null;
  robotStatus: RobotStatus;
  phoneGps: UsePhoneGpsResult;
  sendWsManual: (vx: number, vy: number, wz: number) => boolean;
  storeRef: React.MutableRefObject<LiveTelemetryStore>;
  subscribeTelemetry: (listener: TelemetryListener) => () => void;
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
  robotStatus,
  phoneGps,
  sendWsManual,
  storeRef,
  subscribeTelemetry,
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
  const [rawTrail, setRawTrail] = useState<RawTrailPoint[]>([]);
  const [recordModalOpen, setRecordModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [viewCenter, setViewCenter] = useState({ e: 5, n: 5 });
  const [halfSpanE, setHalfSpanE] = useState(18);

  const recenterGrid = (e = 0, n = 0, span = 20) => {
    setViewCenter({ e, n });
    setHalfSpanE(span);
  };

  const applyPreset = (id: Exclude<PresetId, "custom">) => {
    setPreset(id);
    setRouteName(PRESETS[id].name);
    setRawTrail([]);
    const pts = PRESETS[id].points.map((p) => ({ ...p }));
    setWaypoints(pts);
    if (id === "straight") {
      recenterGrid(10, 0, 16);
    } else {
      recenterGrid(5, 5, 18);
    }
  };

  const handleAddWaypoint = (east: number, north: number) => {
    setPreset("custom");
    setWaypoints((prev) => {
      const base = prev.length === 0 ? [{ ...HOME_WP }] : prev;
      return [
        ...base,
        {
          wp_id: base.length + 1,
          east_m: east,
          north_m: north,
          target_speed_mps: 0.9,
        },
      ];
    });
  };

  const handleMoveWaypoint = (idx: number, east: number, north: number) => {
    if (idx === 0) return;
    setPreset("custom");
    setWaypoints((prev) =>
      prev.map((wp, i) => (i === idx ? { ...wp, east_m: east, north_m: north } : wp))
    );
  };

  const handleApplyRecordedPath = (
    recordedWps: LocalWaypoint[],
    recordedRaw: RawTrailPoint[],
    suggestedName: string
  ) => {
    setPreset("custom");
    setRouteName(suggestedName);
    setWaypoints(
      recordedWps.map((wp, idx) =>
        idx === 0 ? { ...wp, wp_id: 1, east_m: 0, north_m: 0 } : { ...wp, wp_id: idx + 1 }
      )
    );
    setRawTrail(recordedRaw);
    if (recordedWps.length > 0) {
      const es = recordedWps.map((w) => w.east_m);
      const ns = recordedWps.map((w) => w.north_m);
      const minE = Math.min(...es);
      const maxE = Math.max(...es);
      const minN = Math.min(...ns);
      const maxN = Math.max(...ns);
      recenterGrid(
        (minE + maxE) / 2,
        (minN + maxN) / 2,
        Math.max(10, Math.ceil(Math.max(maxE - minE, (maxN - minN) * 2) * 0.7))
      );
    }
  };

  const handleSpeedChange = (idx: number, speed: number) => {
    const safe = Number.isFinite(speed) ? Math.max(0.1, Math.min(2.0, speed)) : 0.8;
    setWaypoints((prev) =>
      prev.map((wp, i) => (i === idx ? { ...wp, target_speed_mps: safe } : wp))
    );
  };

  const removeWaypoint = (idx: number) => {
    if (idx === 0) return; // WP1 is always locked at Home (0, 0)
    setPreset("custom");
    setWaypoints((prev) =>
      prev
        .filter((_, i) => i !== idx)
        .map((wp, newIdx) =>
          newIdx === 0 ? { ...wp, wp_id: 1, east_m: 0, north_m: 0 } : { ...wp, wp_id: newIdx + 1 }
        )
    );
  };

  const handleSave = async (autoUpload: boolean) => {
    if (waypoints.length < 2 || !routeName.trim()) return;
    setSaving(true);
    try {
      const normalized = waypoints.map((wp, idx) =>
        idx === 0 ? { ...wp, wp_id: 1, east_m: 0, north_m: 0 } : { ...wp, wp_id: idx + 1 }
      );
      await onSaveNewRoute(routeName.trim(), normalized, autoUpload);
    } finally {
      setSaving(false);
    }
  };

  const routeNameById = new Map(routes.map((r) => [r.id, r.name]));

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
                  disabled={isRobotRunning}
                  onClick={() => setRecordModalOpen(true)}
                  className="sourcio-press rounded-full bg-[#DBFF33] px-4 py-1.5 text-[12px] font-bold text-[#111318] flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Radio className="h-3.5 w-3.5" />
                  Record
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreset("custom");
                    setRawTrail([]);
                    setWaypoints([{ ...HOME_WP }]);
                    recenterGrid(0, 0, 20);
                  }}
                  className="sourcio-press rounded-full bg-[#FFF1F2] px-4 py-1.5 text-[12px] font-semibold text-[#BE123C] hover:bg-[#FFE4E6]"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Merged Map + 4-Quadrant Metric Grid Editor */}
            <RouteMapGridEditor
              waypoints={waypoints}
              rawTrail={rawTrail}
              robotStatus={robotStatus}
              storeRef={storeRef}
              subscribeTelemetry={subscribeTelemetry}
              viewCenter={viewCenter}
              halfSpanE={halfSpanE}
              onViewChange={(c, s) => {
                setViewCenter(c);
                setHalfSpanE(s);
              }}
              onAddWaypoint={handleAddWaypoint}
              onMoveWaypoint={handleMoveWaypoint}
            />

            {/* Waypoint Capsule List */}
            <div className="mt-4 flex flex-col gap-2 max-h-[212px] overflow-y-auto thin-scroll pr-1">
              {waypoints.map((wp, idx) => {
                const isHome = idx === 0;
                return (
                  <div
                    key={wp.wp_id}
                    className="rounded-full bg-[#F5F6F8] px-5 py-2.5 flex items-center justify-between gap-3 text-[13px] font-semibold text-[#111318] tabular-nums"
                  >
                    <span className="truncate">
                      {isHome
                        ? `#1 | Home (0, 0) | ${wp.target_speed_mps.toFixed(1)} m/s`
                        : `#${wp.wp_id} | ${wp.east_m} m, ${wp.north_m} m | ${wp.target_speed_mps.toFixed(1)} m/s`}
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
                      {isHome ? (
                        <span className="rounded-full bg-[#DBFF33] px-3 py-1 text-[11px] font-bold text-[#111318]">
                          Home
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => removeWaypoint(idx)}
                          aria-label={`Remove point ${wp.wp_id}`}
                          className="sourcio-press h-8 w-8 rounded-full bg-white text-[#59626E] hover:text-[#BE123C] flex items-center justify-center"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {waypoints.length < 2 && (
                <div className="rounded-full bg-[#F5F6F8] px-5 py-2.5 text-[12px] font-medium text-[#59626E]">
                  Tap any quadrant on the grid to add point #2
                </div>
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
                  disabled={saving || waypoints.length < 2 || !routeName.trim()}
                  onClick={() => void handleSave(false)}
                  className="sourcio-press flex-1 sm:flex-none h-[50px] rounded-full bg-[#DBFF33] px-7 text-[14px] font-bold text-[#111318] disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  type="button"
                  disabled={saving || isRobotRunning || waypoints.length < 2 || !routeName.trim()}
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

      <RecordPathModal
        open={recordModalOpen}
        robotStatus={robotStatus}
        phoneGps={phoneGps}
        sendWsManual={sendWsManual}
        storeRef={storeRef}
        subscribeTelemetry={subscribeTelemetry}
        onClose={() => setRecordModalOpen(false)}
        onApplyRecordedPath={handleApplyRecordedPath}
      />
    </div>
  );
};
