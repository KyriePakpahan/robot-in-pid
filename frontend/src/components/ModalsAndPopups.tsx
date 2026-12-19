import React, { useEffect, useRef, useState } from "react";
import { Pause, Play, Undo2, Upload, X } from "lucide-react";
import {
  formatDuration,
  formatRunTimestamp,
  type ExperimentRecord,
  type MissionAction,
  type RobotStatus,
  type RouteRecord,
  type TelemetrySampleRow,
  type ToastItem,
} from "../types/telemetry";
import { api, FriendlyApiError } from "../services/api";
import type { UsePhoneGpsResult } from "../hooks/usePhoneGps";

/* =========================================================================
   Shared Modal / Mobile Bottom-Sheet Shell (Escape-closable, Backdrop-closable)
   ========================================================================= */
interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  maxWidthClass?: string;
  children: React.ReactNode;
}

const ModalShell: React.FC<ModalShellProps> = ({
  open,
  onClose,
  title,
  subtitle,
  icon,
  maxWidthClass = "max-w-[540px]",
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-[#111318]/25 backdrop-blur-[2px] md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className={`w-full ${maxWidthClass} rounded-t-[32px] md:rounded-[32px] bg-white p-6 shadow-modal max-h-[90dvh] overflow-y-auto thin-scroll`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile drag handle */}
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-[#CFD5DC] md:hidden" aria-hidden="true" />

        <div className="mb-5 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {icon}
            <div className="min-w-0">
              <h2 className="text-[19px] font-bold tracking-tight text-[#111318] truncate">
                {title}
              </h2>
              {subtitle && (
                <p className="mt-0.5 text-[12px] font-medium text-[#59626E] truncate">
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="sourcio-press h-10 w-10 shrink-0 rounded-full bg-[#F5F6F8] text-[#111318] flex items-center justify-center hover:bg-[#E2E6EA]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {children}
      </div>
    </div>
  );
};

/* =========================================================================
   Popup 1: Import Route Modal
   ========================================================================= */
interface ImportRouteModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (route: RouteRecord) => void;
}

export const ImportRouteModal: React.FC<ImportRouteModalProps> = ({
  open,
  onClose,
  onImported,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [routeName, setRouteName] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedFile(null);
      setRouteName("");
      setErrorMsg(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleFile = (file: File | null) => {
    if (!file) return;
    setSelectedFile(file);
    setErrorMsg(null);
    if (!routeName) {
      setRouteName(file.name.replace(/\.[^.]+$/, ""));
    }
  };

  const handleImport = async () => {
    if (!selectedFile) {
      setErrorMsg("Choose a CSV, JSON, or GeoJSON file first");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const created = await api.importRoute(selectedFile, routeName);
      onImported(created);
      onClose();
    } catch (err) {
      if (err instanceof FriendlyApiError) {
        setErrorMsg(err.userMessage);
      } else {
        setErrorMsg("Invalid file | Check route columns");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} title="Import Route" subtitle="Upload a route file">
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          handleFile(e.dataTransfer.files?.[0] ?? null);
        }}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        className="sourcio-press rounded-[24px] bg-[#F5F6F8] p-7 flex flex-col items-center justify-center text-center hover:bg-[#ECEFF3]"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.json,.geojson"
          className="hidden"
          onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
        />
        <span className="h-12 w-12 rounded-full bg-[#DBFF33] text-[#111318] flex items-center justify-center mb-3">
          <Upload className="h-5 w-5" />
        </span>
        <p className="text-[14px] font-bold text-[#111318]">
          {selectedFile ? selectedFile.name : "Drop route file or Browse"}
        </p>
        <p className="mt-1 text-[12px] font-medium text-[#59626E]">
          Supports CSV | JSON | GeoJSON
        </p>
      </div>

      <div className="mt-4">
        <label htmlFor="import-route-name" className="block text-[12px] font-bold text-[#111318] mb-1.5">
          Route Name (Optional)
        </label>
        <input
          id="import-route-name"
          type="text"
          value={routeName}
          onChange={(e) => setRouteName(e.target.value)}
          placeholder="Field Track Loop 10m"
          className="w-full h-[46px] rounded-full bg-[#F5F6F8] px-5 text-[14px] font-medium text-[#111318] placeholder:text-[#59626E]"
        />
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3.5 rounded-full bg-[#FFF1F2] px-5 py-3 text-[12px] font-semibold text-[#BE123C]"
        >
          {errorMsg}
        </div>
      )}

      <div className="mt-6 flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={onClose}
          className="sourcio-press h-12 rounded-full bg-[#F5F6F8] px-6 text-[14px] font-bold text-[#111318]"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleImport()}
          className="sourcio-press h-12 rounded-full bg-[#111318] px-7 text-[14px] font-bold text-white disabled:opacity-50"
        >
          {submitting ? "Importing..." : "Import"}
        </button>
      </div>
    </ModalShell>
  );
};

/* =========================================================================
   Popup 2: Select & Upload Route Modal (+ Mobile 05A Quick Return/Set Back)
   ========================================================================= */
interface RoutePickerModalProps {
  open: boolean;
  onClose: () => void;
  routes: RouteRecord[];
  activeRouteId: string | null;
  originSet: boolean;
  isRobotRunning: boolean;
  onUploadRoute: (route: RouteRecord) => Promise<void>;
  onMissionAction: (action: MissionAction) => void;
}

export const RoutePickerModal: React.FC<RoutePickerModalProps> = ({
  open,
  onClose,
  routes,
  activeRouteId,
  originSet,
  isRobotRunning,
  onUploadRoute,
  onMissionAction,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(activeRouteId);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedId(activeRouteId ?? routes[0]?.id ?? null);
      setUploading(false);
      setErrorMsg(null);
    }
  }, [open, activeRouteId, routes]);

  const selectedRoute = routes.find((r) => r.id === selectedId) ?? null;
  const needsOriginGuard =
    selectedRoute?.coord_frame === "GEO_LATLON" && !originSet;

  const handleUpload = async () => {
    if (!selectedRoute) return;
    if (needsOriginGuard) {
      setErrorMsg("Set home point before using a GPS path");
      return;
    }
    setUploading(true);
    setErrorMsg(null);
    try {
      await onUploadRoute(selectedRoute);
      onClose();
    } catch (err) {
      if (err instanceof FriendlyApiError) {
        setErrorMsg(err.userMessage);
      } else {
        setErrorMsg("Could not send route | Try again");
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="Select & Upload Route"
      subtitle="Choose a route to send"
    >
      {routes.length === 0 ? (
        <div className="rounded-[24px] bg-[#F5F6F8] p-6 text-center">
          <p className="text-[14px] font-bold text-[#111318]">No Routes Yet</p>
          <p className="mt-1 text-[12px] font-medium text-[#59626E]">
            Create a path in Routes or import a file first
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 max-h-[240px] overflow-y-auto thin-scroll pr-1">
          {routes.map((route) => {
            const isSelected = route.id === selectedId;
            const isActive = route.id === activeRouteId;
            const isGeo = route.coord_frame === "GEO_LATLON";
            return (
              <button
                key={route.id}
                type="button"
                onClick={() => {
                  setSelectedId(route.id);
                  setErrorMsg(null);
                }}
                className={`sourcio-press w-full rounded-[24px] px-5 py-3.5 flex items-center justify-between gap-3 text-left ${
                  isSelected ? "bg-[#93B6FF]" : "bg-[#F5F6F8] hover:bg-[#ECEFF3]"
                }`}
              >
                <div className="min-w-0">
                  <p className="text-[14px] font-bold text-[#111318] truncate">
                    {route.name}
                  </p>
                  <p
                    className={`text-[12px] font-medium truncate ${
                      isSelected ? "text-[#111318]/80" : "text-[#59626E]"
                    }`}
                  >
                    {route.waypoints.length} points | {isGeo ? "GPS path" : "Local"}
                    {isActive ? " | Active" : ""}
                  </p>
                </div>
                {isActive && (
                  <span className="shrink-0 rounded-full bg-white px-3.5 py-1 text-[12px] font-bold text-[#111318]">
                    Active
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {uploading && (
        <div className="mt-3.5 rounded-[20px] bg-[#F5F6F8] p-4">
          <p className="text-[12px] font-bold text-[#111318]">Sending route to robot...</p>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E6EA]">
            <div className="h-full w-1/2 animate-pulse rounded-full bg-[#3B52D4]" />
          </div>
        </div>
      )}

      {(needsOriginGuard || errorMsg) && (
        <div
          role="alert"
          className="mt-3.5 rounded-full bg-[#FFF1F2] px-5 py-3 text-[12px] font-semibold text-[#BE123C]"
        >
          {errorMsg ?? "Set home point before using a GPS path"}
        </div>
      )}

      <div className="mt-5 flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={onClose}
          className="sourcio-press h-12 rounded-full bg-[#F5F6F8] px-6 text-[14px] font-bold text-[#111318]"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={uploading || isRobotRunning || !selectedRoute}
          onClick={() => void handleUpload()}
          className="sourcio-press h-12 rounded-full bg-[#111318] px-7 text-[14px] font-bold text-white disabled:opacity-45"
        >
          Upload
        </button>
      </div>

      {/* Mobile 05A Quick Set Home | Reset Section */}
      <div className="mt-6 pt-5 border-t border-[#E2E6EA] md:hidden">
        <p className="text-[16px] font-bold text-[#111318]">Set Home | Reset</p>
        <p className="mt-0.5 text-[12px] font-medium text-[#59626E]">
          Set Home saves origin | Reset returns to idle
        </p>
        <div className="mt-3.5 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => {
              onMissionAction("SET_HOME");
              onClose();
            }}
            className="sourcio-press h-12 rounded-full bg-[#DBFF33] text-[13px] font-bold text-[#111318]"
          >
            SET HOME
          </button>
          <button
            type="button"
            onClick={() => {
              onMissionAction("RESET");
              onClose();
            }}
            className="sourcio-press h-12 rounded-full bg-[#111318] text-[13px] font-bold text-white"
          >
            RESET
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

/* =========================================================================
   Popup 3: Run Replay Modal
   ========================================================================= */
interface RunReplayModalProps {
  experiment: ExperimentRecord | null;
  routeName?: string;
  onClose: () => void;
}

export const RunReplayModal: React.FC<RunReplayModalProps> = ({
  experiment,
  routeName,
  onClose,
}) => {
  const [samples, setSamples] = useState<TelemetrySampleRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!experiment) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    setPlaying(false);
    setFrameIdx(0);

    api
      .getExperimentTelemetry(experiment.id)
      .then((res) => {
        if (cancelled) return;
        setSamples(res.samples);
        setFrameIdx(Math.max(0, res.samples.length - 1));
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(
          err instanceof FriendlyApiError ? err.userMessage : "Could not load run data"
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [experiment]);

  // Playback timer @ 10 Hz
  useEffect(() => {
    if (!playing || samples.length <= 1) return;
    const timer = window.setInterval(() => {
      setFrameIdx((prev) => {
        if (prev + 1 >= samples.length) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing, samples.length]);

  // Draw 2D replay canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !experiment) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;
    ctx.fillStyle = "#F5F6F8";
    ctx.fillRect(0, 0, w, h);

    // Grid
    ctx.strokeStyle = "#E2E6EA";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo((w / 4) * i, 0);
      ctx.lineTo((w / 4) * i, h);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, (h / 4) * i);
      ctx.lineTo(w, (h / 4) * i);
      ctx.stroke();
    }

    const valid = samples.filter(
      (s) => typeof s.east_m === "number" && typeof s.north_m === "number"
    );
    if (valid.length === 0) return;

    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const s of valid) {
      const e = s.east_m as number;
      const n = s.north_m as number;
      minE = Math.min(minE, e);
      maxE = Math.max(maxE, e);
      minN = Math.min(minN, n);
      maxN = Math.max(maxN, n);
    }
    const spanE = Math.max(4, maxE - minE);
    const spanN = Math.max(4, maxN - minN);
    const pad = 28;
    const scale = Math.min((w - pad * 2) / spanE, (h - pad * 2) / spanN);
    const ox = (w - spanE * scale) / 2;
    const oy = (h - spanN * scale) / 2;

    const toX = (e: number) => ox + (e - minE) * scale;
    const toY = (n: number) => h - (oy + (n - minN) * scale);

    // Full path reference in Royal Indigo
    ctx.beginPath();
    valid.forEach((s, i) => {
      const x = toX(s.east_m as number);
      const y = toY(s.north_m as number);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = "#3B52D4";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Active progress trail in Charcoal Ink
    const clampedIdx = Math.min(frameIdx, valid.length - 1);
    ctx.beginPath();
    for (let i = 0; i <= clampedIdx; i++) {
      const x = toX(valid[i].east_m as number);
      const y = toY(valid[i].north_m as number);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#111318";
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // Marker at current scrubber point
    const cur = valid[clampedIdx];
    const cx = toX(cur.east_m as number);
    const cy = toY(cur.north_m as number);
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = "#DBFF33";
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = "#111318";
    ctx.stroke();
  }, [experiment, samples, frameIdx]);

  if (!experiment) return null;

  const totalSec = experiment.duration_s ?? samples.length / 10;
  const currentSec =
    samples.length > 1 ? (frameIdx / (samples.length - 1)) * totalSec : 0;

  return (
    <ModalShell
      open={Boolean(experiment)}
      onClose={onClose}
      title="Run Replay"
      subtitle={`${routeName || "Manual Run"} | ${formatRunTimestamp(experiment.started_at)}`}
      maxWidthClass="max-w-[612px]"
    >
      <div className="relative h-[220px] w-full overflow-hidden rounded-[24px] bg-[#F5F6F8]">
        {loading ? (
          <div className="h-full flex items-center justify-center text-[13px] font-semibold text-[#59626E]">
            Loading run path...
          </div>
        ) : errorMsg ? (
          <div className="h-full flex items-center justify-center text-[13px] font-semibold text-[#BE123C]">
            {errorMsg}
          </div>
        ) : samples.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[13px] font-semibold text-[#59626E]">
            No samples recorded in this run
          </div>
        ) : (
          <canvas ref={canvasRef} className="h-full w-full block" />
        )}
      </div>

      {/* Scrubber Bar */}
      <div className="mt-4 rounded-full bg-[#F5F6F8] px-3 py-2 flex items-center gap-3">
        <button
          type="button"
          disabled={samples.length <= 1}
          onClick={() => {
            if (frameIdx >= samples.length - 1) setFrameIdx(0);
            setPlaying((p) => !p);
          }}
          aria-label={playing ? "Pause replay" : "Play replay"}
          className="sourcio-press h-10 w-10 shrink-0 rounded-full bg-[#111318] text-white flex items-center justify-center disabled:opacity-40"
        >
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
        </button>

        <input
          type="range"
          min={0}
          max={Math.max(0, samples.length - 1)}
          value={frameIdx}
          onChange={(e) => {
            setPlaying(false);
            setFrameIdx(Number(e.target.value));
          }}
          aria-label="Replay timeline"
          className="flex-1 accent-[#3B52D4]"
        />

        <span className="shrink-0 pr-2 text-[12px] font-bold text-[#111318] tabular-nums">
          {formatDuration(currentSec)} | {formatDuration(totalSec)}
        </span>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] font-medium text-[#59626E] tabular-nums">
          Avg drift {(experiment.rmse_cte_m ?? 0).toFixed(2)} m | Max{" "}
          {(experiment.max_cte_m ?? 0).toFixed(2)} m |{" "}
          {(experiment.mean_speed_mps ?? 0).toFixed(2)} m/s
        </p>
        <button
          type="button"
          onClick={onClose}
          className="sourcio-press h-11 rounded-full bg-[#F5F6F8] px-6 text-[13px] font-bold text-[#111318]"
        >
          Close
        </button>
      </div>
    </ModalShell>
  );
};

/* =========================================================================
   Popup 4: Set Home | Reset Modal
   ========================================================================= */
interface ConfirmHomeActionModalProps {
  open: boolean;
  onClose: () => void;
  onConfirmAction: (action: "SET_HOME" | "RESET") => void;
}

export const ConfirmHomeActionModal: React.FC<ConfirmHomeActionModalProps> = ({
  open,
  onClose,
  onConfirmAction,
}) => (
  <ModalShell
    open={open}
    onClose={onClose}
    title="Set Home | Reset"
    subtitle="Choose robot home action"
    icon={
      <span className="h-11 w-11 shrink-0 rounded-full bg-[#DBFF33] text-[#111318] flex items-center justify-center">
        <Undo2 className="h-5 w-5" />
      </span>
    }
  >
    <p className="text-[14px] font-medium text-[#111318]">
      Set Home saves current GPS point | Reset clears stop or route
    </p>
    <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5">
      <button
        type="button"
        onClick={onClose}
        className="sourcio-press h-12 rounded-full bg-[#F5F6F8] px-5 text-[13px] font-bold text-[#111318]"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={() => {
          onConfirmAction("SET_HOME");
          onClose();
        }}
        className="sourcio-press h-12 rounded-full bg-[#93B6FF] px-6 text-[13px] font-bold text-[#111318]"
      >
        SET HOME
      </button>
      <button
        type="button"
        onClick={() => {
          onConfirmAction("RESET");
          onClose();
        }}
        className="sourcio-press h-12 rounded-full bg-[#111318] px-6 text-[13px] font-bold text-white"
      >
        RESET
      </button>
    </div>
  </ModalShell>
);

/* =========================================================================
   Popup 5: Delete Confirmation Modal
   ========================================================================= */
interface ConfirmDeleteModalProps {
  target: { kind: "route" | "experiment"; id: string; title: string; subtitle: string } | null;
  onClose: () => void;
  onConfirmDelete: () => Promise<void>;
}

export const ConfirmDeleteModal: React.FC<ConfirmDeleteModalProps> = ({
  target,
  onClose,
  onConfirmDelete,
}) => {
  const [deleting, setDeleting] = useState(false);

  if (!target) return null;

  const handleConfirm = async () => {
    setDeleting(true);
    try {
      await onConfirmDelete();
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <ModalShell
      open={Boolean(target)}
      onClose={onClose}
      title={target.kind === "route" ? "Delete Route" : "Delete Run"}
      subtitle={`${target.title} | ${target.subtitle}`}
    >
      <p className="text-[14px] font-medium text-[#111318]">
        Saved route and data files will be removed permanently
      </p>
      <div className="mt-6 flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={onClose}
          className="sourcio-press h-12 rounded-full bg-[#F5F6F8] px-6 text-[14px] font-bold text-[#111318]"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={deleting}
          onClick={() => void handleConfirm()}
          className="sourcio-press h-12 rounded-full bg-[#BE123C] px-7 text-[14px] font-bold text-white disabled:opacity-50"
        >
          {deleting ? "Deleting..." : "Delete"}
        </button>
      </div>
    </ModalShell>
  );
};

/* =========================================================================
   Popup 6: Robot Status Popover (⋮ menu)
   ========================================================================= */
interface RobotStatusPopoverProps {
  open: boolean;
  onClose: () => void;
  wsConnected: boolean;
  brokerConnected: boolean;
  wsClients: number;
  robotStatus: RobotStatus;
  phoneGps: UsePhoneGpsResult;
  onReconnect: () => void;
}

export const RobotStatusPopover: React.FC<RobotStatusPopoverProps> = ({
  open,
  onClose,
  wsConnected,
  brokerConnected,
  wsClients,
  robotStatus,
  phoneGps,
  onReconnect,
}) => {
  const linkReady = brokerConnected && robotStatus.conn_state === "ONLINE";
  const homeSaved = Boolean(robotStatus.origin_set);
  const isPhoneGps = robotStatus.gps_mode === "PHONE_GPS";
  const gpsLabel = isPhoneGps
    ? `Phone GPS${robotStatus.gps_hdop != null ? ` | HDOP ${robotStatus.gps_hdop.toFixed(1)}` : ""}`
    : (robotStatus.gps_fix_type ?? 0) >= 2
      ? `Onboard | ${robotStatus.gps_sats ?? 0} sats`
      : "Waiting for Phone GPS";
  const wifiText =
    robotStatus.wifi_rssi != null && robotStatus.wifi_rssi !== 0
      ? ` | Wi-Fi ${robotStatus.wifi_rssi} dBm`
      : "";

  return (
    <ModalShell open={open} onClose={onClose} title="Robot Status" maxWidthClass="max-w-[460px]">
      <div className="flex flex-col gap-3">
        <div className="rounded-full bg-[#F5F6F8] px-5 py-3.5 text-[13px] font-bold text-[#111318] tabular-nums">
          Robot link | {linkReady ? "Connected" : "Disconnected"}{wifiText}
        </div>

        <div className="rounded-full bg-[#F5F6F8] px-5 py-3.5 text-[13px] font-bold text-[#111318] tabular-nums">
          GPS source | {gpsLabel}
        </div>

        <div className="rounded-full bg-[#F5F6F8] px-5 py-3.5 text-[13px] font-bold text-[#111318] tabular-nums">
          Live updates | {wsConnected ? `Active | ${wsClients} ${wsClients === 1 ? "device" : "devices"}` : "Reconnecting"}
        </div>

        {/* Phone GPS Stream Toggle (use only on phone mounted on robot) */}
        <div className="rounded-[24px] bg-[#F5F6F8] p-4 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[13px] font-bold text-[#111318]">This device GPS</p>
              <p className="text-[11px] font-medium text-[#59626E] tabular-nums truncate">
                {phoneGps.active
                  ? phoneGps.accuracyM !== null
                    ? `Streaming | ±${phoneGps.accuracyM.toFixed(1)} m | ${phoneGps.fixesSent} sent`
                    : "Waiting for GPS lock..."
                  : "Enable only on the phone mounted on robot"}
              </p>
            </div>
            <button
              type="button"
              onClick={phoneGps.toggle}
              className={`sourcio-press shrink-0 h-10 rounded-full px-4 text-[12px] font-bold ${
                phoneGps.active
                  ? "bg-[#DBFF33] text-[#111318]"
                  : "bg-[#111318] text-white"
              }`}
            >
              {phoneGps.active ? "Stop GPS" : "Start GPS"}
            </button>
          </div>
          {phoneGps.errorMsg && (
            <p className="text-[11px] font-semibold text-[#BE123C]">{phoneGps.errorMsg}</p>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <div className="flex-1 rounded-full bg-[#F5F6F8] px-5 py-3.5 text-[13px] font-medium text-[#59626E]">
            Home point | {homeSaved ? "Saved" : "Not set"}
          </div>
          <button
            type="button"
            onClick={() => {
              onReconnect();
              onClose();
            }}
            className="sourcio-press shrink-0 h-[46px] rounded-full bg-[#111318] px-6 text-[13px] font-bold text-white"
          >
            Reconnect
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

/* =========================================================================
   Notifications & Alerts: Toast Stack + Desktop Offline Alert
   ========================================================================= */
interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastStack: React.FC<ToastStackProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  const toneClass = (tone: ToastItem["tone"]) => {
    if (tone === "lime") return "bg-[#DBFF33] text-[#111318]";
    if (tone === "rose") return "bg-[#FFF1F2] text-[#BE123C]";
    return "bg-[#93B6FF] text-[#111318]";
  };

  return (
    <div
      className="fixed top-4 right-4 left-4 md:left-auto md:w-[380px] z-[60] flex flex-col gap-2.5 pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto rounded-full px-5 py-3.5 shadow-pill flex items-center justify-between gap-3 text-[13px] font-bold ${toneClass(
            t.tone
          )}`}
        >
          <span className="truncate">{t.message}</span>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss notification"
            className="shrink-0 opacity-75 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
};

interface DesktopOfflineAlertProps {
  visible: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

export const DesktopOfflineAlert: React.FC<DesktopOfflineAlertProps> = ({
  visible,
  onRetry,
  onDismiss,
}) => {
  if (!visible) return null;
  return (
    <div className="hidden lg:block fixed bottom-6 left-9 z-40 w-[380px] rounded-[28px] bg-white p-5 shadow-modal">
      <span className="inline-flex rounded-full bg-[#BE123C] px-3.5 py-1 text-[12px] font-bold text-white">
        Offline
      </span>
      <h3 className="mt-3 text-[17px] font-bold text-[#111318]">Robot Disconnected</h3>
      <p className="mt-1 text-[12px] font-medium text-[#59626E]">
        Connection lost | Motors stopped safely
      </p>
      <div className="mt-4 flex items-center gap-2.5">
        <button
          type="button"
          onClick={onRetry}
          className="sourcio-press h-10 rounded-full bg-[#111318] px-5 text-[13px] font-bold text-white"
        >
          Retry
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="sourcio-press h-10 rounded-full bg-[#F5F6F8] px-5 text-[13px] font-bold text-[#111318]"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
};
