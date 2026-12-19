import React from "react";
import { ArrowUpRight, Compass, Radio, ShieldAlert, Smartphone, Sun } from "lucide-react";
import type { UsePhoneGpsResult } from "../hooks/usePhoneGps";

interface PhoneGpsViewProps {
  phoneGps: UsePhoneGpsResult;
  robotOnline: boolean;
  compassReady: boolean;
}

export const PhoneGpsView: React.FC<PhoneGpsViewProps> = ({
  phoneGps,
  robotOnline,
  compassReady,
}) => {
  const accText = phoneGps.accuracyM !== null ? `±${phoneGps.accuracyM.toFixed(1)} m` : "--";
  const speedText = phoneGps.speedMps !== null ? `${phoneGps.speedMps.toFixed(2)} m/s` : "0.00 m/s";
  const coordsText =
    phoneGps.lat !== null && phoneGps.lon !== null
      ? `${phoneGps.lat.toFixed(6)}, ${phoneGps.lon.toFixed(6)}`
      : "Waiting for signal";

  const statusTone = !phoneGps.active
    ? "bg-[#F5F6F8] text-[#59626E]"
    : phoneGps.accuracyM !== null && phoneGps.accuracyM <= 10
      ? "bg-[#DBFF33] text-[#111318]"
      : "bg-[#93B6FF] text-[#111318]";

  const statusLabel = !phoneGps.active
    ? "Idle | Ready to stream"
    : phoneGps.accuracyM === null
      ? "Waiting for GPS lock"
      : phoneGps.accuracyM > 25
        ? `Low accuracy (${accText}) | Move outdoors`
        : `Streaming | ${accText}`;

  return (
    <main className="min-h-[100dvh] w-full bg-[#CCD1D6] px-4 py-6 flex items-center justify-center text-[#111318]">
      <div className="w-full max-w-[440px] flex flex-col gap-4">
        {/* Top Brand Pill */}
        <header className="rounded-[28px] bg-[#DBFF33] px-5 py-4 flex items-center justify-between gap-2.5 shadow-card">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 shrink-0 rounded-full bg-white flex items-center justify-center">
              <Smartphone className="h-5 w-5 text-[#111318]" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[17px] font-bold tracking-tight text-[#111318] truncate">
                Phone GPS
              </h1>
              <p className="text-[12px] font-semibold text-[#111318]/80 truncate">
                {robotOnline ? "Online" : "Offline"} | Compass {compassReady ? "Ready" : "Off"}
              </p>
            </div>
          </div>

          <a
            href="/"
            className="sourcio-press shrink-0 h-10 rounded-full bg-[#111318] px-3.5 text-[12px] font-bold text-white flex items-center gap-1"
          >
            Controls <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </header>

        {/* Main Card */}
        <section className="rounded-[32px] bg-white p-6 shadow-card flex flex-col gap-5">
          {/* Live Status Pill */}
          <div
            className={`rounded-full px-5 py-3 text-[13px] font-bold flex items-center justify-between gap-2 tabular-nums ${statusTone}`}
          >
            <span className="flex items-center gap-2 truncate">
              <Radio className={`h-4 w-4 shrink-0 ${phoneGps.active ? "animate-pulse" : ""}`} />
              {statusLabel}
            </span>
            {phoneGps.active && (
              <span className="shrink-0 text-[11px] font-bold opacity-80">
                {phoneGps.fixesSent} sent
              </span>
            )}
          </div>

          {/* Primary Start / Stop CTA */}
          <button
            type="button"
            onClick={phoneGps.toggle}
            className={`sourcio-press h-16 w-full rounded-full text-[16px] font-bold flex items-center justify-center gap-2.5 ${
              phoneGps.active
                ? "bg-[#BE123C] text-white"
                : "bg-[#111318] text-white hover:bg-[#111318]/90"
            }`}
          >
            <Radio className="h-5 w-5" />
            {phoneGps.active ? "Stop GPS" : "Start GPS"}
          </button>

          {/* Key Live Metrics */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-[22px] bg-[#F5F6F8] p-4">
              <p className="text-[11px] font-semibold text-[#59626E]">Accuracy</p>
              <p className="mt-1 text-[20px] font-bold text-[#111318] tabular-nums">{accText}</p>
            </div>
            <div className="rounded-[22px] bg-[#F5F6F8] p-4">
              <p className="text-[11px] font-semibold text-[#59626E]">Ground Speed</p>
              <p className="mt-1 text-[20px] font-bold text-[#111318] tabular-nums">{speedText}</p>
            </div>
          </div>

          {/* Coordinates + Wake Lock Row */}
          <div className="rounded-[22px] bg-[#F5F6F8] px-4 py-3.5 flex flex-col gap-1.5 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#59626E]">Coordinates</span>
              <span className="font-bold text-[#111318] tabular-nums">{coordsText}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#59626E] flex items-center gap-1.5">
                <Sun className="h-3.5 w-3.5" /> Screen awake
              </span>
              <span className="font-bold text-[#111318]">
                {phoneGps.wakeLockActive ? "Active" : phoneGps.active ? "Keep screen on" : "Standby"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#59626E]">Relay to robot</span>
              <span className="font-bold text-[#111318]">
                {phoneGps.active ? (phoneGps.forwarded ? "Connected" : "Server only") : "Off"}
              </span>
            </div>
          </div>

          {phoneGps.errorMsg && (
            <div
              role="alert"
              className="rounded-full bg-[#FFF1F2] px-4 py-3 text-[12px] font-semibold text-[#BE123C] flex items-center gap-2"
            >
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{phoneGps.errorMsg}</span>
            </div>
          )}

          {/* Mounting Tip */}
          <div className="rounded-[20px] bg-[#F5F6F8] px-4 py-3 text-[12px] font-medium text-[#59626E] flex items-center gap-2.5">
            <Compass className="h-4 w-4 shrink-0 text-[#3B52D4]" />
            <span>Keep phone at least 15 cm away from compass | Keep this tab open</span>
          </div>
        </section>
      </div>
    </main>
  );
};
