import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Circle,
  Radio,
  RotateCcw,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { api, FriendlyApiError } from "../services/api";
import type { LiveTelemetryStore, TelemetryListener } from "../hooks/useLiveSocket";
import type { UsePhoneGpsResult } from "../hooks/usePhoneGps";
import type {
  LocalWaypoint,
  PathRecordMode,
  PathRecordResult,
  RawTrailPoint,
  RobotStatus,
  StaticCaptureResult,
} from "../types/telemetry";
import { RouteMapGridEditor } from "./RouteMapGridEditor";

interface RecordPathModalProps {
  open: boolean;
  robotStatus: RobotStatus;
  phoneGps: UsePhoneGpsResult;
  sendWsManual: (vx: number, vy: number, wz: number) => boolean;
  storeRef: React.MutableRefObject<LiveTelemetryStore>;
  subscribeTelemetry: (listener: TelemetryListener) => () => void;
  onClose: () => void;
  onApplyRecordedPath: (
    waypoints: LocalWaypoint[],
    rawTrail: RawTrailPoint[],
    suggestedName: string
  ) => void;
}

type DriveVector = { vx: number; vy: number; wz: number };

function qualityBadge(q: StaticCaptureResult["quality"]): { label: string; cls: string } {
  if (q === "good") return { label: "Steady", cls: "bg-[#DBFF33] text-[#111318]" };
  if (q === "warn") return { label: "Moderate", cls: "bg-[#93B6FF] text-[#111318]" };
  return { label: "Noisy", cls: "bg-[#FFF1F2] text-[#BE123C]" };
}

export const RecordPathModal: React.FC<RecordPathModalProps> = ({
  open,
  robotStatus,
  phoneGps,
  sendWsManual,
  storeRef,
  subscribeTelemetry,
  onClose,
  onApplyRecordedPath,
}) => {
  const [mode, setMode] = useState<PathRecordMode>("static");
  const [sessionActive, setSessionActive] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [captureSec, setCaptureSec] = useState(4);
  const [sampleCount, setSampleCount] = useState(0);
  const [pendingPoint, setPendingPoint] = useState<StaticCaptureResult | null>(null);
  const [acceptedWaypoints, setAcceptedWaypoints] = useState<LocalWaypoint[]>([]);
  const [result, setResult] = useState<PathRecordResult | null>(null);
  const [epsilonM, setEpsilonM] = useState(1.2);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Manual Drive Pad state (supports multi-key combos like W+D for diagonal strafe)
  const [driveSpeed, setDriveSpeed] = useState<number>(0.35);
  const [activeDriveKeys, setActiveDriveKeys] = useState<string[]>([]);
  const pressedKeysRef = useRef<Set<string>>(new Set());
  const driveVecRef = useRef<DriveVector | null>(null);
  const driveTimerRef = useRef<number | null>(null);
  const manualInFlightRef = useRef<boolean>(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Preview viewport state
  const [previewCenter, setPreviewCenter] = useState({ e: 0, n: 0 });
  const [previewHalfSpan, setPreviewHalfSpan] = useState(18);

  const dispatchManual = useCallback(
    (v: DriveVector, force: boolean) => {
      // Primary fast-lane: send over existing open WebSocket (<3ms, zero HTTP/TLS overhead)
      if (sendWsManual(v.vx, v.vy, v.wz)) {
        return;
      }
      // Fallback to HTTP POST if WebSocket is momentarily reconnecting
      if (!force && manualInFlightRef.current) return;
      manualInFlightRef.current = true;
      void api
        .sendManualCommand(v.vx, v.vy, v.wz)
        .catch(() => {})
        .finally(() => {
          manualInFlightRef.current = false;
        });
    },
    [sendWsManual]
  );

  const stopManualDrive = useCallback(() => {
    const wasDriving = driveVecRef.current !== null;
    pressedKeysRef.current.clear();
    driveVecRef.current = null;
    manualInFlightRef.current = false;
    setActiveDriveKeys([]);
    if (driveTimerRef.current !== null) {
      window.clearInterval(driveTimerRef.current);
      driveTimerRef.current = null;
    }
    if (wasDriving) {
      dispatchManual({ vx: 0, vy: 0, wz: 0 }, true);
    }
  }, [dispatchManual]);

  const applyDriveVector = useCallback(
    (keys: string[], vec: DriveVector) => {
      driveVecRef.current = vec;
      setActiveDriveKeys(keys);
      dispatchManual(vec, true);
      if (driveTimerRef.current === null) {
        driveTimerRef.current = window.setInterval(() => {
          const cur = driveVecRef.current;
          if (!cur) return;
          dispatchManual(cur, false);
        }, 120);
      }
    },
    [dispatchManual]
  );

  const startManualDrive = useCallback(
    (key: string, vec: DriveVector) => {
      applyDriveVector([key], vec);
    },
    [applyDriveVector]
  );

  // Stop drive on unmount, modal close, or window blur
  useEffect(() => {
    if (!open) {
      stopManualDrive();
      return;
    }
    const onBlur = () => stopManualDrive();
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      stopManualDrive();
    };
  }, [open, stopManualDrive]);

  // Keyboard shortcuts (WASD + Q/E + Arrows) with multi-key combo support (e.g. W+D diagonal)
  useEffect(() => {
    if (!open) return;
    const toKeyId = (k: string): string | null => {
      switch (k.toLowerCase()) {
        case "w":
        case "arrowup":
          return "fwd";
        case "s":
        case "arrowdown":
          return "rev";
        case "a":
        case "arrowleft":
          return "left";
        case "d":
        case "arrowright":
          return "right";
        case "q":
          return "ccw";
        case "e":
          return "cw";
        default:
          return null;
      }
    };

    const syncFromPressed = () => {
      const held = pressedKeysRef.current;
      if (held.size === 0) {
        stopManualDrive();
        return;
      }
      const s = driveSpeed;
      const rot = Math.min(0.45, driveSpeed);
      let vx = (held.has("fwd") ? s : 0) - (held.has("rev") ? s : 0);
      let vy = (held.has("left") ? s : 0) - (held.has("right") ? s : 0);
      const wz = (held.has("ccw") ? rot : 0) - (held.has("cw") ? rot : 0);
      // Normalize diagonal translation so W+D keeps consistent speed
      if (vx !== 0 && vy !== 0) {
        const invSqrt2 = Math.SQRT1_2;
        vx = Number((vx * invSqrt2).toFixed(3));
        vy = Number((vy * invSqrt2).toFixed(3));
      }
      if (vx === 0 && vy === 0 && wz === 0) {
        stopManualDrive();
        return;
      }
      applyDriveVector(Array.from(held), { vx, vy, wz });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        stopManualDrive();
        onCloseRef.current();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const id = toKeyId(e.key);
      if (!id) return;
      e.preventDefault();
      if (pressedKeysRef.current.has(id)) return;
      pressedKeysRef.current.add(id);
      syncFromPressed();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const id = toKeyId(e.key);
      if (!id) return;
      pressedKeysRef.current.delete(id);
      syncFromPressed();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [open, driveSpeed, applyDriveVector, stopManualDrive]);

  // Poll recorder status while active in continuous mode to show live sample count
  useEffect(() => {
    if (!open || !sessionActive || mode !== "continuous") return;
    const id = window.setInterval(() => {
      void api
        .getPathRecorderStatus()
        .then((st) => setSampleCount(st.sample_count))
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(id);
  }, [open, sessionActive, mode]);

  if (!open) return null;

  const isOnline = robotStatus.conn_state === "ONLINE";

  const handleStart = async () => {
    setErrorMsg(null);
    setPendingPoint(null);
    setAcceptedWaypoints([]);
    setResult(null);
    setSampleCount(0);
    try {
      await api.startPathRecorder(mode);
      setSessionActive(true);
    } catch (err) {
      setErrorMsg(err instanceof FriendlyApiError ? err.userMessage : "Cannot start recording");
    }
  };

  const handleCaptureStatic = async () => {
    stopManualDrive();
    setErrorMsg(null);
    setCapturing(true);
    try {
      const cap = await api.captureStaticPoint(captureSec, 0.8);
      setPendingPoint(cap);
    } catch (err) {
      setErrorMsg(
        err instanceof FriendlyApiError ? err.userMessage : "No GPS position received | Hold still"
      );
    } finally {
      setCapturing(false);
    }
  };

  const handleAcceptStatic = async () => {
    setErrorMsg(null);
    try {
      const res = await api.acceptStaticPoint();
      setAcceptedWaypoints(res.waypoints);
      setPendingPoint(null);
    } catch (err) {
      setErrorMsg(err instanceof FriendlyApiError ? err.userMessage : "Failed to save point");
    }
  };

  const handleFinish = async () => {
    stopManualDrive();
    setErrorMsg(null);
    try {
      const res = await api.stopPathRecorder(epsilonM, 0.8);
      setSessionActive(false);
      setPendingPoint(null);
      setResult(res);
      if (res.waypoints.length > 0) {
        const es = res.waypoints.map((w) => w.east_m);
        const ns = res.waypoints.map((w) => w.north_m);
        const minE = Math.min(...es);
        const maxE = Math.max(...es);
        const minN = Math.min(...ns);
        const maxN = Math.max(...ns);
        setPreviewCenter({ e: (minE + maxE) / 2, n: (minN + maxN) / 2 });
        setPreviewHalfSpan(Math.max(10, Math.ceil(Math.max(maxE - minE, (maxN - minN) * 2) * 0.7)));
      }
    } catch (err) {
      setErrorMsg(err instanceof FriendlyApiError ? err.userMessage : "Failed to finish recording");
    }
  };

  const handleEpsilonChange = async (nextEps: number) => {
    setEpsilonM(nextEps);
    if (!result || result.mode !== "continuous") return;
    try {
      const updated = await api.simplifyRecordedPath(nextEps, 0.8);
      setResult(updated);
    } catch {
      // Ignore transient slider error
    }
  };

  const handleUsePath = () => {
    if (!result || result.waypoints.length < 2) return;
    const nowLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    onApplyRecordedPath(
      result.waypoints,
      result.raw_trail,
      `Recorded ${result.mode === "static" ? "Points" : "Path"} ${nowLabel}`
    );
    onClose();
  };

  const handleModalClose = () => {
    stopManualDrive();
    if (sessionActive) {
      void api.stopPathRecorder(epsilonM, 0.8).catch(() => {});
      setSessionActive(false);
    }
    onClose();
  };

  const activePreviewWaypoints = result ? result.waypoints : acceptedWaypoints;
  const activePreviewRaw = result ? result.raw_trail : [];

  const driveButtonClass = (id: string) =>
    `sourcio-press h-11 rounded-full flex items-center justify-center gap-1.5 text-[12px] font-bold select-none touch-none ${
      activeDriveKeys.includes(id)
        ? "bg-[#DBFF33] text-[#111318]"
        : "bg-white text-[#111318] hover:bg-[#E2E6EA]"
    }`;

  return (
    <div
      className="fixed inset-0 z-40 flex items-end md:items-center justify-center bg-[#111318]/45 backdrop-blur-xs p-0 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Record Path"
      onClick={handleModalClose}
    >
      <div
        className="w-full max-w-[780px] max-h-[92dvh] overflow-y-auto thin-scroll rounded-t-[32px] md:rounded-[32px] bg-white p-6 md:p-7 shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[20px] font-bold tracking-tight text-[#111318]">Record Path</h2>
            <p className="mt-0.5 text-[13px] font-medium text-[#59626E] tabular-nums">
              {isOnline
                ? robotStatus.gps_mode === "PHONE_GPS"
                  ? `Phone GPS | HDOP ${robotStatus.gps_hdop?.toFixed(1) ?? "-"} | Compass ${robotStatus.cmps12_ready ? "Ready" : "Off"}`
                  : `GPS ${robotStatus.gps_sats ?? 0} sats | HDOP ${robotStatus.gps_hdop?.toFixed(1) ?? "-"} | Compass ${robotStatus.cmps12_ready ? "Ready" : "Off"}`
                : "Robot offline | Connect to record live path"}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={phoneGps.toggle}
              className={`sourcio-press h-10 rounded-full px-3.5 text-[12px] font-bold flex items-center gap-1.5 ${
                phoneGps.active
                  ? "bg-[#DBFF33] text-[#111318]"
                  : "bg-[#F5F6F8] text-[#111318] hover:bg-[#E2E6EA]"
              }`}
              title="Share this device's GPS to robot"
            >
              <Radio className={`h-3.5 w-3.5 ${phoneGps.active ? "animate-pulse" : ""}`} />
              <span>
                {phoneGps.active
                  ? phoneGps.accuracyM !== null
                    ? `Phone ±${phoneGps.accuracyM.toFixed(0)}m`
                    : "Phone GPS"
                  : "Phone GPS"}
              </span>
            </button>
            <button
              type="button"
              onClick={handleModalClose}
              aria-label="Close Record Path"
              className="sourcio-press h-10 w-10 shrink-0 rounded-full bg-[#F5F6F8] text-[#111318] flex items-center justify-center hover:bg-[#E2E6EA]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-full bg-[#F5F6F8] p-1">
            {(
              [
                { id: "static", label: "Static Points" },
                { id: "continuous", label: "Continuous" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                disabled={sessionActive}
                onClick={() => {
                  setMode(tab.id);
                  setResult(null);
                  setPendingPoint(null);
                  setErrorMsg(null);
                }}
                className={`sourcio-press rounded-full px-4 py-1.5 text-[12px] font-bold disabled:opacity-60 ${
                  mode === tab.id
                    ? "bg-[#111318] text-white"
                    : "bg-transparent text-[#59626E] hover:text-[#111318]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <span className="text-[12px] font-medium text-[#59626E]">
            {mode === "static"
              ? "Pause at each corner | Filtered mean & stdev"
              : "Drive or walk route | Auto smooth & simplify"}
          </span>
        </div>

        {/* Merged Map + Grid Live Preview */}
        <RouteMapGridEditor
          waypoints={
            activePreviewWaypoints.length > 0
              ? activePreviewWaypoints
              : [{ wp_id: 1, east_m: 0, north_m: 0, target_speed_mps: 0.8 }]
          }
          rawTrail={activePreviewRaw}
          robotStatus={robotStatus}
          storeRef={storeRef}
          subscribeTelemetry={subscribeTelemetry}
          viewCenter={previewCenter}
          halfSpanE={previewHalfSpan}
          onViewChange={(c, s) => {
            setPreviewCenter(c);
            setPreviewHalfSpan(s);
          }}
          onAddWaypoint={() => {}}
          onMoveWaypoint={() => {}}
          readOnly
          heightClass="h-[220px] md:h-[260px]"
        />

        {/* Recording Controls + Integrated Manual Drive Pad */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Left Panel: Capture / Session Controls */}
          <div className="rounded-[24px] bg-[#F5F6F8] p-4 flex flex-col justify-between gap-3">
            <div>
              <p className="text-[14px] font-bold text-[#111318]">
                {mode === "static" ? "Point Capture" : "Path Recording"}
              </p>
              <p className="mt-0.5 text-[12px] font-medium text-[#59626E]">
                {mode === "static"
                  ? `Saved ${acceptedWaypoints.length} points | First point becomes Home (0, 0)`
                  : sessionActive
                    ? `Recording active | ${sampleCount} samples collected`
                    : "Press Start, move robot along path, then Finish"}
              </p>
            </div>

            {mode === "static" && (
              <div className="flex items-center justify-between gap-2 text-[12px] font-semibold text-[#111318]">
                <span>Sample window</span>
                <div className="flex items-center gap-1.5">
                  {[3, 4, 6].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      disabled={capturing}
                      onClick={() => setCaptureSec(sec)}
                      className={`sourcio-press rounded-full px-3 py-1 text-[11px] font-bold ${
                        captureSec === sec
                          ? "bg-[#93B6FF] text-[#111318]"
                          : "bg-white text-[#59626E]"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Static Capture Pending Point Quality Card */}
            {pendingPoint && (
              <div className="rounded-[20px] bg-white p-3.5 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-[#111318] tabular-nums">
                    Point #{pendingPoint.wp_id} | {pendingPoint.east_m} m, {pendingPoint.north_m} m
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      qualityBadge(pendingPoint.quality).cls
                    }`}
                  >
                    {qualityBadge(pendingPoint.quality).label}
                  </span>
                </div>
                <p className="text-[12px] font-medium text-[#59626E] tabular-nums">
                  Spread ±{pendingPoint.stdev_m.toFixed(2)} m | {pendingPoint.kept_count}/
                  {pendingPoint.sample_count} samples kept
                  {pendingPoint.rejected_count > 0
                    ? ` | ${pendingPoint.rejected_count} outlier dropped`
                    : ""}
                </p>
                {pendingPoint.quality === "poor" && (
                  <p className="text-[11px] font-semibold text-[#BE123C]">
                    High GPS jitter | Hold robot still and retry, or keep anyway
                  </p>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleAcceptStatic()}
                    className="sourcio-press flex-1 h-10 rounded-full bg-[#DBFF33] text-[13px] font-bold text-[#111318]"
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    disabled={capturing}
                    onClick={() => void handleCaptureStatic()}
                    className="sourcio-press flex-1 h-10 rounded-full bg-[#F5F6F8] text-[13px] font-bold text-[#111318]"
                  >
                    Retry
                  </button>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {!sessionActive ? (
                <button
                  type="button"
                  onClick={() => void handleStart()}
                  className="sourcio-press flex-1 h-11 rounded-full bg-[#111318] px-5 text-[13px] font-bold text-white flex items-center justify-center gap-2"
                >
                  <Circle className="h-3.5 w-3.5 fill-[#DBFF33] text-[#DBFF33]" />
                  Start
                </button>
              ) : (
                <>
                  {mode === "static" && (
                    <button
                      type="button"
                      disabled={capturing}
                      onClick={() => void handleCaptureStatic()}
                      className="sourcio-press flex-1 h-11 rounded-full bg-[#DBFF33] px-4 text-[13px] font-bold text-[#111318] disabled:opacity-60"
                    >
                      {capturing ? `Sampling ${captureSec}s...` : "Capture"}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={capturing}
                    onClick={() => void handleFinish()}
                    className="sourcio-press flex-1 h-11 rounded-full bg-[#BE123C] px-4 text-[13px] font-bold text-white flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    <Square className="h-3.5 w-3.5 fill-white" />
                    Finish
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Right Panel: Integrated Manual Drive Pad */}
          <div className="rounded-[24px] bg-[#F5F6F8] p-4 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[14px] font-bold text-[#111318]">Manual Drive</p>
                <p className="text-[11px] font-medium text-[#59626E]">
                  WASD move | W+D diagonal | Q/E turn
                </p>
              </div>
              <div className="inline-flex rounded-full bg-white p-0.5">
                {[
                  { label: "Slow", val: 0.35 },
                  { label: "Norm", val: 0.55 },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setDriveSpeed(opt.val)}
                    className={`sourcio-press rounded-full px-2.5 py-1 text-[11px] font-bold ${
                      driveSpeed === opt.val
                        ? "bg-[#111318] text-white"
                        : "text-[#59626E]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                aria-label="Rotate left"
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  startManualDrive("ccw", { vx: 0, vy: 0, wz: Math.min(0.45, driveSpeed) });
                }}
                onPointerUp={stopManualDrive}
                onPointerCancel={stopManualDrive}
                className={driveButtonClass("ccw")}
              >
                <RotateCcw className="h-4 w-4" /> Q
              </button>
              <button
                type="button"
                aria-label="Drive forward"
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  startManualDrive("fwd", { vx: driveSpeed, vy: 0, wz: 0 });
                }}
                onPointerUp={stopManualDrive}
                onPointerCancel={stopManualDrive}
                className={driveButtonClass("fwd")}
              >
                <ArrowUp className="h-4 w-4" /> W
              </button>
              <button
                type="button"
                aria-label="Rotate right"
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  startManualDrive("cw", { vx: 0, vy: 0, wz: -Math.min(0.45, driveSpeed) });
                }}
                onPointerUp={stopManualDrive}
                onPointerCancel={stopManualDrive}
                className={driveButtonClass("cw")}
              >
                <RotateCw className="h-4 w-4" /> E
              </button>

              <button
                type="button"
                aria-label="Strafe left"
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  startManualDrive("left", { vx: 0, vy: driveSpeed, wz: 0 });
                }}
                onPointerUp={stopManualDrive}
                onPointerCancel={stopManualDrive}
                className={driveButtonClass("left")}
              >
                <ArrowLeft className="h-4 w-4" /> A
              </button>
              <button
                type="button"
                aria-label="Drive reverse"
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  startManualDrive("rev", { vx: -driveSpeed, vy: 0, wz: 0 });
                }}
                onPointerUp={stopManualDrive}
                onPointerCancel={stopManualDrive}
                className={driveButtonClass("rev")}
              >
                <ArrowDown className="h-4 w-4" /> S
              </button>
              <button
                type="button"
                aria-label="Strafe right"
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  startManualDrive("right", { vx: 0, vy: -driveSpeed, wz: 0 });
                }}
                onPointerUp={stopManualDrive}
                onPointerCancel={stopManualDrive}
                className={driveButtonClass("right")}
              >
                <ArrowRight className="h-4 w-4" /> D
              </button>
            </div>
          </div>
        </div>

        {/* Continuous Result & RDP Simplify Slider */}
        {result && (
          <div className="mt-4 rounded-[24px] bg-[#F5F6F8] p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-bold text-[#111318] tabular-nums">
                {result.waypoints.length} waypoints | {result.stats.total_length_m.toFixed(1)} m total
                {result.stats.rejected_outliers > 0
                  ? ` | ${result.stats.rejected_outliers} outliers filtered`
                  : ""}
              </span>
              {result.stats.mean_stdev_m !== undefined && result.stats.mean_stdev_m !== null && (
                <span className="rounded-full bg-white px-3 py-1 text-[11px] font-bold text-[#111318] tabular-nums">
                  Avg spread ±{result.stats.mean_stdev_m.toFixed(2)} m
                </span>
              )}
            </div>

            {result.mode === "continuous" && (
              <div className="flex items-center gap-3">
                <label
                  htmlFor="rdp-epsilon-slider"
                  className="text-[12px] font-semibold text-[#59626E] shrink-0"
                >
                  Simplify ({epsilonM.toFixed(1)} m)
                </label>
                <input
                  id="rdp-epsilon-slider"
                  type="range"
                  min={0.4}
                  max={3.0}
                  step={0.1}
                  value={epsilonM}
                  onChange={(e) => void handleEpsilonChange(parseFloat(e.target.value))}
                  className="flex-1 accent-[#111318]"
                />
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="mt-3.5 rounded-full bg-[#FFF1F2] px-5 py-2.5 text-[12px] font-semibold text-[#BE123C]"
          >
            {errorMsg}
          </div>
        )}

        {/* Footer */}
        <div className="mt-5 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={handleModalClose}
            className="sourcio-press h-12 rounded-full bg-[#F5F6F8] px-6 text-[14px] font-bold text-[#111318]"
          >
            Close
          </button>
          <button
            type="button"
            disabled={!result || result.waypoints.length < 2}
            onClick={handleUsePath}
            className="sourcio-press h-12 rounded-full bg-[#DBFF33] px-7 text-[14px] font-bold text-[#111318] disabled:opacity-45"
          >
            Load Path
          </button>
        </div>
      </div>
    </div>
  );
};
