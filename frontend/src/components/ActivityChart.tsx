import React, { useEffect, useRef } from "react";
import uPlot from "uplot";
import type { LiveTelemetryStore, TelemetryListener } from "../hooks/useLiveSocket";
import type { ChartTab, RobotTelemetry } from "../types/telemetry";

interface ActivityChartProps {
  activeTab: ChartTab;
  onTabChange: (tab: ChartTab) => void;
  storeRef: React.MutableRefObject<LiveTelemetryStore>;
  subscribeTelemetry: (listener: TelemetryListener) => () => void;
  displayTelemetry: RobotTelemetry | null;
}

function buildOptions(tab: ChartTab, width: number, height: number): uPlot.Options {
  const baseAxes: uPlot.Axis[] = [
    {
      show: false,
    },
    {
      stroke: "#59626E",
      font: '500 12px "Plus Jakarta Sans", sans-serif',
      grid: { stroke: "#E2E6EA", width: 1 },
      ticks: { show: false },
      size: 40,
    },
  ];

  if (tab === "speed") {
    return {
      width,
      height,
      cursor: { show: false },
      select: { show: false, left: 0, top: 0, width: 0, height: 0 },
      legend: { show: false },
      padding: [12, 12, 8, 4],
      scales: {
        x: { time: false },
        y: { auto: true, range: (_u, min, max) => [Math.min(0, min), Math.max(1.5, max + 0.15)] },
      },
      axes: baseAxes,
      series: [
        {},
        { label: "Target", stroke: "#3B52D4", width: 2 },
        { label: "Actual", stroke: "#111318", width: 2.5 },
        { label: "Lateral", stroke: "#93B6FF", width: 1.8 },
      ],
    };
  }

  if (tab === "wheels") {
    return {
      width,
      height,
      cursor: { show: false },
      select: { show: false, left: 0, top: 0, width: 0, height: 0 },
      legend: { show: false },
      padding: [12, 12, 8, 4],
      scales: {
        x: { time: false },
        y: { auto: true, range: (_u, min, max) => [Math.min(0, min - 10), Math.max(200, max + 20)] },
      },
      axes: baseAxes,
      series: [
        {},
        { label: "FL", stroke: "#111318", width: 2.2 },
        { label: "FR", stroke: "#3B52D4", width: 2 },
        { label: "RL", stroke: "#93B6FF", width: 2 },
        { label: "RR", stroke: "#59626E", width: 1.8 },
      ],
    };
  }

  return {
    width,
    height,
    cursor: { show: false },
    select: { show: false, left: 0, top: 0, width: 0, height: 0 },
    legend: { show: false },
    padding: [12, 12, 8, 4],
    scales: {
      x: { time: false },
      y: { auto: true, range: (_u, min, max) => [Math.min(-0.3, min - 0.05), Math.max(0.3, max + 0.05)] },
    },
    axes: baseAxes,
    series: [
      {},
      { label: "Drift", stroke: "#3B52D4", width: 2.4 },
    ],
  };
}

function sliceData(tab: ChartTab, s: LiveTelemetryStore): uPlot.AlignedData {
  if (s.times.length === 0) {
    const xs = [0, 1, 2, 3, 4];
    const zeros = [0, 0, 0, 0, 0];
    if (tab === "speed") return [xs, zeros, zeros, zeros];
    if (tab === "wheels") return [xs, zeros, zeros, zeros, zeros];
    return [xs, zeros];
  }
  const t0 = s.times[0];
  const relT = s.times.map((t) => t - t0);
  if (tab === "speed") {
    return [relT, s.targetSpeed, s.measSpeed, s.measVy];
  }
  if (tab === "wheels") {
    return [relT, s.rpmFL, s.rpmFR, s.rpmRL, s.rpmRR];
  }
  return [relT, s.cte];
}

export const ActivityChart: React.FC<ActivityChartProps> = ({
  activeTab,
  onTabChange,
  storeRef,
  subscribeTelemetry,
  displayTelemetry,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<uPlot | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const width = Math.max(240, el.clientWidth);
    const height = 166;

    const opts = buildOptions(activeTab, width, height);
    const plot = new uPlot(opts, sliceData(activeTab, storeRef.current), el);
    plotRef.current = plot;

    let rafId = 0;
    const unsub = subscribeTelemetry((store) => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        plot.setData(sliceData(activeTab, store));
      });
    });

    const resizeObs = new ResizeObserver(() => {
      if (!el || !plotRef.current) return;
      const nextW = Math.max(220, el.clientWidth);
      plotRef.current.setSize({ width: nextW, height });
    });
    resizeObs.observe(el);

    return () => {
      unsub();
      resizeObs.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      plot.destroy();
      plotRef.current = null;
    };
  }, [activeTab, storeRef, subscribeTelemetry]);

  const rpm = displayTelemetry?.meas_rpm ?? [0, 0, 0, 0];
  const footerSummary =
    activeTab === "drift"
      ? `Cross-track drift ${(displayTelemetry?.cross_track_error_m ?? 0).toFixed(2)} m | Heading ${(displayTelemetry?.heading_deg ?? 0).toFixed(1)}°`
      : `FL ${Math.round(rpm[0])} | FR ${Math.round(rpm[1])} | RL ${Math.round(rpm[2])} | RR ${Math.round(rpm[3])} RPM`;

  const tabs: { id: ChartTab; label: string }[] = [
    { id: "speed", label: "Speed" },
    { id: "wheels", label: "Wheels" },
    { id: "drift", label: "Drift" },
  ];

  return (
    <section className="rounded-[32px] bg-white p-6 shadow-card">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[19px] font-bold tracking-tight text-[#111318]">Activity</h2>

        <div className="inline-flex rounded-full bg-[#F5F6F8] p-1" role="tablist" aria-label="Activity metric">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`sourcio-press rounded-full px-3.5 py-1.5 text-[12px] font-semibold ${
                activeTab === tab.id
                  ? "bg-[#111318] text-white"
                  : "text-[#59626E] hover:text-[#111318]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="w-full overflow-hidden rounded-[24px] bg-[#F5F6F8] px-2 py-2">
        <div ref={containerRef} className="w-full min-h-[166px]" />
      </div>

      <p className="mt-3 text-[12px] font-medium text-[#59626E] tabular-nums">
        {footerSummary}
      </p>
    </section>
  );
};
