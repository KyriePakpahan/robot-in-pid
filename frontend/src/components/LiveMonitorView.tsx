import React from "react";
import {
  Activity,
  ArrowUpRight,
  Battery,
  ChevronRight,
  Compass,
  Disc,
  MoreVertical,
  Pause,
  Play,
  Plus,
  Power,
  Undo2,
} from "lucide-react";
import type { LiveTelemetryStore, TelemetryListener } from "../hooks/useLiveSocket";
import {
  formatDuration,
  speedFromVector,
  type AppView,
  type ChartTab,
  type MissionAction,
  type RobotStatus,
  type RobotTelemetry,
  type RouteRecord,
} from "../types/telemetry";
import { RobotEmblem } from "./RobotEmblem";
import { LiveMapCanvas } from "./LiveMapCanvas";
import { ActivityChart } from "./ActivityChart";
import { RadialSpeedGauge } from "./RadialSpeedGauge";

interface LiveMonitorViewProps {
  robotStatus: RobotStatus;
  displayTelemetry: RobotTelemetry | null;
  wsConnected: boolean;
  brokerConnected: boolean;
  isRecording: boolean;
  elapsedSec: number;
  activeRoute: RouteRecord | null;
  chartTab: ChartTab;
  onChartTabChange: (tab: ChartTab) => void;
  onSwitchView: (view: AppView) => void;
  onMissionAction: (action: MissionAction) => void;
  onOpenReturnModal: () => void;
  onOpenRoutePicker: () => void;
  onOpenStatusPopover: () => void;
  onToggleRecording: () => void;
  onReconnect: () => void;
  storeRef: React.MutableRefObject<LiveTelemetryStore>;
  subscribeTelemetry: (listener: TelemetryListener) => () => void;
  busyAction: string | null;
}

function getHeroSubtitle(status: RobotStatus, wsConnected: boolean): string {
  if (!wsConnected || status.conn_state === "OFFLINE") {
    return "Offline | Disconnected";
  }
  if (status.gps_mode === "PHONE_GPS" && (status.gps_fix_type ?? 0) >= 2) {
    return "Online | Phone GPS";
  }
  const gpsReady = (status.gps_fix_type ?? 0) >= 2 || (status.gps_sats ?? 0) >= 4;
  return gpsReady ? "Online | GPS ready" : "Online | Waiting for GPS";
}

function getMotionWord(missionState: string | null, speed: number): string {
  if (missionState === "RUNNING" || speed > 0.05) return "Moving";
  if (missionState === "PAUSED" || missionState === "PAUSED_COMMS_LOSS") return "Paused";
  if (missionState === "ESTOP") return "Emergency stop";
  if (missionState === "FAULT") return "Safety fault";
  if (missionState === "COMPLETED") return "Done";
  return "Standing by";
}

export const LiveMonitorView: React.FC<LiveMonitorViewProps> = ({
  robotStatus,
  displayTelemetry,
  wsConnected,
  brokerConnected,
  isRecording,
  elapsedSec,
  activeRoute,
  chartTab,
  onChartTabChange,
  onSwitchView,
  onMissionAction,
  onOpenReturnModal,
  onOpenRoutePicker,
  onOpenStatusPopover,
  onToggleRecording,
  onReconnect,
  storeRef,
  subscribeTelemetry,
  busyAction,
}) => {
  const isOffline = !wsConnected || !brokerConnected || robotStatus.conn_state === "OFFLINE";
  const missionState = robotStatus.mission_state;
  const isRunning = missionState === "RUNNING";
  const isPaused = missionState === "PAUSED" || missionState === "PAUSED_COMMS_LOSS";
  const stopAction: MissionAction = isRunning || isPaused ? "STOP" : "ESTOP";

  const currentSpeed = displayTelemetry
    ? speedFromVector(displayTelemetry.meas_vx, displayTelemetry.meas_vy)
    : 0;
  const targetSpeed = displayTelemetry
    ? speedFromVector(displayTelemetry.target_vx, displayTelemetry.target_vy)
    : activeRoute?.waypoints[0]?.target_speed_mps ?? 0;

  const avgRpm = displayTelemetry?.meas_rpm
    ? Math.round(
        displayTelemetry.meas_rpm.reduce((acc, v) => acc + Math.abs(v), 0) / 4
      )
    : 0;

  const driftM = Math.abs(displayTelemetry?.cross_track_error_m ?? 0);
  const totalWps = activeRoute?.waypoints.length ?? 0;
  const currentWp = displayTelemetry?.waypoint_id ?? 0;
  const routeTrackSub =
    totalWps > 0
      ? `${driftM.toFixed(2)} m off | Point ${Math.max(1, Math.min(totalWps, currentWp || 1))} of ${totalWps}`
      : `${driftM.toFixed(2)} m off | No route`;

  const batteryText =
    displayTelemetry?.battery_v != null
      ? `${displayTelemetry.battery_v.toFixed(1)} V | Normal`
      : "Not installed";

  const batteryInlineMobile =
    displayTelemetry?.battery_v != null
      ? `Battery ${displayTelemetry.battery_v.toFixed(1)} V`
      : "Battery not installed";

  const heroSubtitle = getHeroSubtitle(robotStatus, wsConnected && brokerConnected);

  // Primary Start/Pause/Resume tile behavior
  const primaryAction: MissionAction = isRunning
    ? "PAUSE"
    : isPaused
    ? "RESUME"
    : "START";
  const primaryTitle = isRunning ? "Pause" : isPaused ? "Resume" : "Start";
  const primarySub = isRunning
    ? "Active run"
    : isPaused
    ? "Mission paused"
    : "Begin route";

  const routeSubtitle = activeRoute
    ? `${activeRoute.waypoints.length} points | ${isRunning ? "Active" : "Ready"}`
    : "No route selected";

  return (
    <>
      {/* ============================================================
          DESKTOP SOURCIO BENTO (01B — 3 Asymmetric Columns, >= lg)
          ============================================================ */}
      <div className="hidden lg:grid lg:grid-cols-[380px_minmax(0,1fr)_416px] gap-6 items-stretch max-w-[1440px] mx-auto px-9 py-9 min-h-[100dvh]">
        {/* COLUMN 1: Hero Pill + Live Status Card */}
        <div className="flex flex-col gap-6 min-w-0">
          {/* Top-left Sourcio Avatar + Lime Hero Pill */}
          <div className="flex items-center gap-3">
            <RobotEmblem offline={isOffline} size="desktop" />
            <div
              className={`flex-1 min-w-0 h-[84px] rounded-full px-6 flex items-center justify-between shadow-pill transition-colors ${
                isOffline ? "bg-[#E2E6EA]" : "bg-[#DBFF33]"
              }`}
            >
              <div className="min-w-0">
                <h1 className="text-[19px] font-bold tracking-tight text-[#111318] truncate">
                  Smart Mecanum
                </h1>
                <p
                  className={`text-[12px] font-semibold truncate ${
                    isOffline ? "text-[#BE123C]" : "text-[#111318]/80"
                  }`}
                >
                  {heroSubtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenStatusPopover}
                aria-label="Robot connection details"
                className="sourcio-press h-10 w-10 rounded-full flex items-center justify-center text-[#111318] hover:bg-[#111318]/10"
              >
                <MoreVertical className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Live Status Card */}
          <section className="flex-1 flex flex-col justify-between rounded-[32px] bg-white p-6 shadow-card">
            <div>
              <div className="mb-5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Activity className="h-5 w-5 text-[#111318]" strokeWidth={2.2} />
                  <div>
                    <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">
                      Live Status
                    </h2>
                    <p className="text-[12px] font-medium text-[#59626E]">
                      Real-time overview
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onSwitchView("routes")}
                  aria-label="Open Routes and Runs"
                  className="sourcio-press h-12 w-12 rounded-full bg-[#111318] text-white flex items-center justify-center hover:bg-[#111318]/90"
                >
                  <ArrowUpRight className="h-5 w-5" />
                </button>
              </div>

              {/* 4 Soft Cloud Capsule Rows */}
              <div className="flex flex-col gap-3.5">
                <button
                  type="button"
                  onClick={() => onChartTabChange("speed")}
                  className="sourcio-press group w-full rounded-full bg-[#F5F6F8] p-3.5 pr-5 flex items-center gap-4 text-left hover:bg-[#ECEFF3]"
                >
                  <span className="h-[60px] w-[60px] shrink-0 rounded-full bg-white flex items-center justify-center shadow-pill">
                    <Activity className="h-5 w-5 text-[#111318]" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-bold text-[#111318]">Speed</span>
                    <span className="block text-[12px] font-medium text-[#59626E] tabular-nums truncate">
                      {currentSpeed.toFixed(2)} m/s | {getMotionWord(missionState, currentSpeed)}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-[#59626E] group-hover:translate-x-0.5 transition-transform" />
                </button>

                <button
                  type="button"
                  onClick={() => onChartTabChange("wheels")}
                  className="sourcio-press group w-full rounded-full bg-[#F5F6F8] p-3.5 pr-5 flex items-center gap-4 text-left hover:bg-[#ECEFF3]"
                >
                  <span className="h-[60px] w-[60px] shrink-0 rounded-full bg-white flex items-center justify-center shadow-pill">
                    <Disc className="h-5 w-5 text-[#111318]" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-bold text-[#111318]">Wheels</span>
                    <span className="block text-[12px] font-medium text-[#59626E] tabular-nums truncate">
                      4 motors | {avgRpm} RPM
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-[#59626E] group-hover:translate-x-0.5 transition-transform" />
                </button>

                <button
                  type="button"
                  onClick={() => onChartTabChange("drift")}
                  className="sourcio-press group w-full rounded-full bg-[#F5F6F8] p-3.5 pr-5 flex items-center gap-4 text-left hover:bg-[#ECEFF3]"
                >
                  <span className="h-[60px] w-[60px] shrink-0 rounded-full bg-white flex items-center justify-center shadow-pill">
                    <Compass className="h-5 w-5 text-[#3B52D4]" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-bold text-[#111318]">Route Track</span>
                    <span className="block text-[12px] font-medium text-[#59626E] tabular-nums truncate">
                      {routeTrackSub}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-[#59626E] group-hover:translate-x-0.5 transition-transform" />
                </button>

                <button
                  type="button"
                  onClick={onOpenStatusPopover}
                  className="sourcio-press group w-full rounded-full bg-[#F5F6F8] p-3.5 pr-5 flex items-center gap-4 text-left hover:bg-[#ECEFF3]"
                >
                  <span className="h-[60px] w-[60px] shrink-0 rounded-full bg-white flex items-center justify-center shadow-pill">
                    <Battery className="h-5 w-5 text-[#59626E]" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-bold text-[#111318]">Battery</span>
                    <span className="block text-[12px] font-medium text-[#59626E] tabular-nums truncate">
                      {batteryText}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-[#59626E] group-hover:translate-x-0.5 transition-transform" />
                </button>
              </div>
            </div>

            {/* Bottom Monitor | Routes Switcher */}
            <div
              className="mt-6 grid grid-cols-2 rounded-full bg-[#F5F6F8] p-1.5"
              role="tablist"
              aria-label="Workspace navigation"
            >
              <button
                type="button"
                role="tab"
                aria-selected={true}
                onClick={() => onSwitchView("monitor")}
                className="sourcio-press rounded-full bg-[#111318] py-3 text-[14px] font-semibold text-white"
              >
                Monitor
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={false}
                onClick={() => onSwitchView("routes")}
                className="sourcio-press rounded-full py-3 text-[14px] font-semibold text-[#59626E] hover:text-[#111318]"
              >
                Routes
              </button>
            </div>
          </section>
        </div>

        {/* COLUMN 2: Live Map + 10 Hz Activity Chart */}
        <div className="flex flex-col gap-6 min-w-0">
          <LiveMapCanvas
            activeRoute={activeRoute}
            robotStatus={robotStatus}
            storeRef={storeRef}
            subscribeTelemetry={subscribeTelemetry}
          />
          <ActivityChart
            activeTab={chartTab}
            onTabChange={onChartTabChange}
            storeRef={storeRef}
            subscribeTelemetry={subscribeTelemetry}
            displayTelemetry={displayTelemetry}
          />
        </div>

        {/* COLUMN 3: Drive Radial Speed Gauge + Frosted Mission Tray */}
        <div className="flex flex-col gap-6 min-w-0">
          {/* Drive Gauge Card */}
          <section className="rounded-[32px] bg-white p-6 shadow-card flex flex-col justify-between min-h-[376px]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="h-6 w-6 rounded-full border-2 border-[#111318] flex items-center justify-center">
                  <span className="h-2 w-2 rounded-full bg-[#111318]" />
                </span>
                <div>
                  <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">Drive</h2>
                  <p className="text-[12px] font-medium text-[#59626E]">
                    {isRunning ? "Auto mode" : isPaused ? "Paused" : "Ready"}
                  </p>
                </div>
              </div>

              {/* Sourcio On/Off Power Pill */}
              <button
                type="button"
                disabled={isOffline || busyAction !== null}
                onClick={() => onMissionAction(isRunning ? "PAUSE" : isPaused ? "RESUME" : "START")}
                aria-label={isRunning ? "Pause drive" : "Start drive"}
                className="sourcio-press inline-flex items-center gap-3 rounded-full bg-[#F5F6F8] pl-4 pr-1.5 py-1.5 disabled:opacity-50"
              >
                <span className="text-[14px] font-semibold text-[#111318]">
                  {isRunning ? "On" : "Off"}
                </span>
                <span className="h-9 w-9 rounded-full bg-[#111318] text-white flex items-center justify-center">
                  <Power className="h-4 w-4" />
                </span>
              </button>
            </div>

            {/* Periwinkle Recording Timer Pill */}
            <div className="mt-3">
              <button
                type="button"
                onClick={onToggleRecording}
                title={isRecording ? "Stop recording" : "Start recording"}
                className={`sourcio-press inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-bold tabular-nums ${
                  isRecording
                    ? "bg-[#93B6FF] text-[#111318]"
                    : "bg-[#F5F6F8] text-[#59626E] hover:text-[#111318]"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    isRecording ? "bg-[#111318]" : "bg-[#59626E]"
                  }`}
                />
                {formatDuration(elapsedSec)}
              </button>
            </div>

            <div className="mt-2">
              <RadialSpeedGauge
                currentSpeed={currentSpeed}
                targetSpeed={targetSpeed}
                maxSpeed={1.5}
                isAuto={isRunning || missionState === "PATH_LOADED" || missionState === "ROUTE_LOADED"}
              />
            </div>
          </section>

          {/* Frosted Mission Tray (#E2E6EA) */}
          <section className="flex-1 flex flex-col justify-between gap-4 rounded-[32px] bg-[#E2E6EA] p-4 shadow-tray">
            {/* Two Squircle Mode Tiles */}
            <div className="grid grid-cols-2 gap-3.5">
              {/* Primary Periwinkle Tile (Start / Pause / Resume) */}
              <button
                type="button"
                disabled={isOffline || busyAction !== null}
                onClick={() => onMissionAction(primaryAction)}
                className="sourcio-press h-[184px] rounded-[28px] bg-[#93B6FF] p-5 flex flex-col justify-between text-left disabled:opacity-50 hover:brightness-[0.98]"
              >
                <div className="flex items-start justify-between">
                  <span className="h-12 w-12 rounded-full bg-white text-[#111318] flex items-center justify-center shadow-pill">
                    {isRunning ? (
                      <Pause className="h-5 w-5 fill-[#111318]" />
                    ) : (
                      <Play className="h-5 w-5 fill-[#111318] ml-0.5" />
                    )}
                  </span>
                  <span className="flex gap-1 pt-2" aria-hidden="true">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                  </span>
                </div>
                <div>
                  <span className="block text-[16px] font-bold text-[#111318]">
                    {busyAction === primaryAction ? "Sending..." : primaryTitle}
                  </span>
                  <span className="block text-[12px] font-medium text-[#111318]/80">
                    {primarySub}
                  </span>
                </div>
              </button>

              {/* Secondary Pure White Tile + Lime Badge (Return | Set Back) */}
              <button
                type="button"
                disabled={isOffline || busyAction !== null}
                onClick={onOpenReturnModal}
                className="sourcio-press h-[184px] rounded-[28px] bg-white p-5 flex flex-col justify-between text-left shadow-pill disabled:opacity-50 hover:bg-[#FAFAFC]"
              >
                <div className="flex items-start justify-between">
                  <span className="h-12 w-12 rounded-full bg-[#DBFF33] text-[#111318] flex items-center justify-center">
                    <Undo2 className="h-5 w-5" />
                  </span>
                  <span className="flex gap-1 pt-2" aria-hidden="true">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                  </span>
                </div>
                <div>
                  <span className="block text-[16px] font-bold text-[#111318]">Home</span>
                  <span className="block text-[12px] font-medium text-[#59626E]">
                    Set home | Reset
                  </span>
                </div>
              </button>
            </div>

            {/* Active Route White Capsule Bar */}
            <div className="rounded-full bg-white p-2.5 pl-3 flex items-center justify-between gap-3 shadow-pill">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => onSwitchView("routes")}
                  aria-label="Create or edit routes"
                  className="sourcio-press h-12 w-12 shrink-0 rounded-full bg-[#F5F6F8] text-[#111318] flex items-center justify-center hover:bg-[#E2E6EA]"
                >
                  <Plus className="h-5 w-5" />
                </button>
                <div className="min-w-0">
                  <p className="text-[14px] font-bold text-[#111318] truncate">
                    {activeRoute?.name ?? "No Route"}
                  </p>
                  <p className="text-[12px] font-medium text-[#59626E] truncate">
                    {routeSubtitle}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenRoutePicker}
                className="sourcio-press shrink-0 rounded-full bg-[#111318] px-5 py-2.5 text-[13px] font-semibold text-white hover:bg-[#111318]/90"
              >
                See All
              </button>
            </div>

            {/* 1-Tap Safety Crimson STOP (NO confirmation dialog!) */}
            <button
              type="button"
              onClick={() => onMissionAction(stopAction)}
              className="sourcio-press w-full h-[64px] rounded-full bg-[#BE123C] text-white text-[16px] font-bold tracking-wide shadow-pill hover:bg-[#A60F34]"
            >
              STOP
            </button>
          </section>
        </div>
      </div>

      {/* ============================================================
          MOBILE OPERATOR VIEW (03B & 05B — Single Column, < lg)
          ============================================================ */}
      <div className="lg:hidden flex flex-col min-h-[100dvh] max-w-[480px] mx-auto px-4 pt-4 pb-6 gap-4">
        {/* Mobile Top Row: 68px Avatar + Hero Pill */}
        <header className="flex items-center gap-2.5">
          <RobotEmblem offline={isOffline} size="mobile" />
          <div
            className={`flex-1 min-w-0 h-[68px] rounded-full px-5 flex items-center justify-between shadow-pill ${
              isOffline ? "bg-[#E2E6EA]" : "bg-[#DBFF33]"
            }`}
          >
            <div className="min-w-0">
              <h1 className="text-[17px] font-bold tracking-tight text-[#111318] truncate">
                Smart Mecanum
              </h1>
              <p
                className={`text-[12px] font-semibold truncate ${
                  isOffline ? "text-[#BE123C]" : "text-[#111318]/80"
                }`}
              >
                {heroSubtitle}
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenStatusPopover}
              aria-label="Robot status"
              className="sourcio-press h-11 w-11 -mr-2 rounded-full flex items-center justify-center text-[#111318]"
            >
              <MoreVertical className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* Mobile Offline Alert Card (05B) OR Compact Live Map + Active Route (03B) */}
        {isOffline ? (
          <div className="flex-1 flex flex-col justify-between gap-4">
            <section className="rounded-[28px] bg-white p-6 shadow-card">
              <span className="inline-flex items-center rounded-full bg-[#BE123C] px-3.5 py-1 text-[12px] font-bold text-white">
                Offline
              </span>
              <h2 className="mt-4 text-[22px] font-bold tracking-tight text-[#111318]">
                Connection Lost
              </h2>
              <p className="mt-1.5 text-[14px] font-medium text-[#59626E]">
                Connection lost | Motors stopped safely
              </p>
              <p className="mt-1 text-[12px] font-medium text-[#59626E]">
                Trying to reconnect automatically...
              </p>
              <button
                type="button"
                onClick={onReconnect}
                className="sourcio-press mt-5 w-full h-[52px] rounded-full bg-[#111318] text-white text-[14px] font-bold"
              >
                Reconnect
              </button>
            </section>

            {/* Quick link to still browse/edit saved routes offline */}
            <button
              type="button"
              onClick={() => onSwitchView("routes")}
              className="sourcio-press w-full h-[54px] rounded-full bg-white px-5 flex items-center justify-between text-[14px] font-bold text-[#111318] shadow-pill"
            >
              <span>Browse Saved Routes</span>
              <ChevronRight className="h-5 w-5 text-[#59626E]" />
            </button>

            {/* Mobile Offline Footer Dock (05B) */}
            <div className="sticky bottom-3 mt-auto rounded-[32px] bg-[#E2E6EA] p-4 shadow-tray">
              <p className="mb-3 text-center text-[12px] font-medium text-[#59626E]">
                Controls paused while offline | STOP stays active
              </p>
              <button
                type="button"
                onClick={() => onMissionAction(stopAction)}
                className="sourcio-press w-full h-[62px] rounded-full bg-[#BE123C] text-white text-[16px] font-bold"
              >
                STOP
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Compact Live Map */}
            <LiveMapCanvas
              activeRoute={activeRoute}
              robotStatus={robotStatus}
              storeRef={storeRef}
              subscribeTelemetry={subscribeTelemetry}
              compact
              speedBadgeMps={currentSpeed}
              driftM={driftM}
              batteryLabel={batteryInlineMobile}
            />

            {/* Active Route Pill */}
            <div className="rounded-full bg-white p-2.5 pl-3 flex items-center justify-between gap-2.5 shadow-pill">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => onSwitchView("routes")}
                  aria-label="Open Routes and Runs"
                  className="sourcio-press h-12 w-12 shrink-0 rounded-full bg-[#F5F6F8] text-[#111318] flex items-center justify-center"
                >
                  <Plus className="h-5 w-5" />
                </button>
                <div className="min-w-0">
                  <p className="text-[14px] font-bold text-[#111318] truncate">
                    {activeRoute?.name ?? "No Route"}
                  </p>
                  <p className="text-[12px] font-medium text-[#59626E] truncate">
                    {routeSubtitle}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenRoutePicker}
                className="sourcio-press shrink-0 h-11 rounded-full bg-[#111318] px-5 text-[13px] font-bold text-white"
              >
                Upload
              </button>
            </div>

            {/* Mobile Sticky Frosted Action Dock (03B) */}
            <section className="sticky bottom-3 mt-auto rounded-[32px] bg-[#E2E6EA] p-3.5 shadow-tray flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => onMissionAction(primaryAction)}
                  className="sourcio-press h-[126px] rounded-[24px] bg-[#93B6FF] p-4 flex flex-col justify-between text-left"
                >
                  <div className="flex items-start justify-between">
                    <span className="h-11 w-11 rounded-full bg-white text-[#111318] flex items-center justify-center shadow-pill">
                      {isRunning ? (
                        <Pause className="h-4 w-4 fill-[#111318]" />
                      ) : (
                        <Play className="h-4 w-4 fill-[#111318] ml-0.5" />
                      )}
                    </span>
                    <span className="flex gap-1 pt-1.5" aria-hidden="true">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                    </span>
                  </div>
                  <div>
                    <span className="block text-[15px] font-bold text-[#111318]">
                      {primaryTitle}
                    </span>
                    <span className="block text-[12px] font-medium text-[#111318]/80">
                      {primarySub}
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={onOpenReturnModal}
                  className="sourcio-press h-[126px] rounded-[24px] bg-white p-4 flex flex-col justify-between text-left shadow-pill"
                >
                  <div className="flex items-start justify-between">
                    <span className="h-11 w-11 rounded-full bg-[#DBFF33] text-[#111318] flex items-center justify-center">
                      <Undo2 className="h-4 w-4" />
                    </span>
                    <span className="flex gap-1 pt-1.5" aria-hidden="true">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#111318]" />
                    </span>
                  </div>
                  <div>
                    <span className="block text-[15px] font-bold text-[#111318]">Home</span>
                    <span className="block text-[12px] font-medium text-[#59626E]">
                      Set home | Reset
                    </span>
                  </div>
                </button>
              </div>

              {/* Recording & Quick Action Pill */}
              <div className="rounded-full bg-white p-2 pl-4 flex items-center justify-between gap-2 shadow-pill">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      isRecording ? "bg-[#BE123C]" : "bg-[#59626E]"
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-[13px] font-bold text-[#111318] tabular-nums truncate">
                      {isRecording ? `Recording ${formatDuration(elapsedSec)}` : "Ready to record"}
                    </p>
                    <p className="text-[12px] font-medium text-[#59626E] truncate">
                      {isRecording ? "Saving live data" : "Tap button to save"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={isPaused ? () => onMissionAction("RESUME") : onToggleRecording}
                  className="sourcio-press shrink-0 h-11 rounded-full bg-[#111318] px-4 text-[12px] font-bold text-white"
                >
                  {isPaused ? "RESUME" : isRecording ? "STOP REC" : "REC"}
                </button>
              </div>

              {/* 1-Tap 62px Safety Crimson STOP */}
              <button
                type="button"
                onClick={() => onMissionAction(stopAction)}
                className="sourcio-press w-full h-[62px] rounded-full bg-[#BE123C] text-white text-[16px] font-bold tracking-wide"
              >
                STOP
              </button>
            </section>
          </>
        )}
      </div>
    </>
  );
};
