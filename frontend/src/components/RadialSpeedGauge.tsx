import React from "react";

interface RadialSpeedGaugeProps {
  currentSpeed: number;
  targetSpeed: number;
  maxSpeed?: number;
  isAuto?: boolean;
}

const TOTAL_TICKS = 37;

export const RadialSpeedGauge: React.FC<RadialSpeedGaugeProps> = ({
  currentSpeed,
  targetSpeed,
  maxSpeed = 1.5,
  isAuto = true,
}) => {
  const safeCurrent = Math.max(0, Math.min(maxSpeed, Number.isFinite(currentSpeed) ? currentSpeed : 0));
  const safeTarget = Math.max(0, Math.min(maxSpeed, Number.isFinite(targetSpeed) ? targetSpeed : 0));

  const cx = 160;
  const cy = 152;
  const outerR = 112;
  const innerR = 90;
  const dotR = 76;

  // 180 deg sweep: from 180 deg (left) to 0 deg (right)
  const activeRatio = safeCurrent / maxSpeed;
  const targetRatio = safeTarget / maxSpeed;
  const activeTickCount = Math.round(activeRatio * (TOTAL_TICKS - 1));

  // Needle angle points to target speed (or current speed if target is 0)
  const needleRatio = safeTarget > 0.02 ? targetRatio : activeRatio;
  const needleDeg = 180 - needleRatio * 180;
  const needleRad = (needleDeg * Math.PI) / 180;
  const needleStartX = cx + Math.cos(needleRad) * (innerR - 4);
  const needleStartY = cy - Math.sin(needleRad) * (innerR - 4);
  const needleEndX = cx + Math.cos(needleRad) * (outerR + 20);
  const needleEndY = cy - Math.sin(needleRad) * (outerR + 20);
  const labelX = needleEndX + (needleDeg < 90 ? 12 : -42);
  const labelY = needleEndY + 4;

  const ticks = [];
  for (let i = 0; i < TOTAL_TICKS; i++) {
    const frac = i / (TOTAL_TICKS - 1);
    const deg = 180 - frac * 180;
    const rad = (deg * Math.PI) / 180;
    const x1 = cx + Math.cos(rad) * innerR;
    const y1 = cy - Math.sin(rad) * innerR;
    const x2 = cx + Math.cos(rad) * outerR;
    const y2 = cy - Math.sin(rad) * outerR;
    const active = i <= activeTickCount && safeCurrent > 0.005;
    ticks.push(
      <line
        key={i}
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={active ? "#3B52D4" : "#CFD5DC"}
        strokeWidth={2.4}
        strokeLinecap="round"
      />
    );
  }

  return (
    <div className="relative flex flex-col items-center justify-center select-none">
      <svg
        viewBox="0 0 320 184"
        className="w-full max-w-[308px] h-auto overflow-visible"
        role="img"
        aria-label={`Robot speed ${safeCurrent.toFixed(2)} meters per second`}
      >
        {/* 37 radial ticks */}
        {ticks}

        {/* Inner dotted reference arc */}
        <path
          d={`M ${cx - dotR} ${cy} A ${dotR} ${dotR} 0 0 1 ${cx + dotR} ${cy}`}
          fill="none"
          stroke="#93B6FF"
          strokeWidth={1.6}
          strokeDasharray="1.5 7.5"
          strokeLinecap="round"
        />

        {/* Extended Auto target needle */}
        <line
          x1={needleStartX}
          y1={needleStartY}
          x2={needleEndX}
          y2={needleEndY}
          stroke="#3B52D4"
          strokeWidth={2.4}
          strokeLinecap="round"
        />
        <circle
          cx={needleEndX}
          cy={needleEndY}
          r={4.5}
          fill="#FFFFFF"
          stroke="#3B52D4"
          strokeWidth={2.4}
        />
        <text
          x={Math.max(18, Math.min(272, labelX))}
          y={Math.max(14, labelY)}
          fill="#59626E"
          fontSize="12"
          fontWeight="600"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          {isAuto ? "Auto" : "Manual"}
        </text>

        {/* Scale min / max bounds */}
        <text
          x={cx - dotR + 8}
          y={cy + 2}
          fill="#59626E"
          fontSize="12"
          fontWeight="600"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          0.0
        </text>
        <text
          x={cx + dotR - 8}
          y={cy + 2}
          fill="#59626E"
          fontSize="12"
          fontWeight="600"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          {maxSpeed.toFixed(1)}
        </text>

        {/* Target speed small readout */}
        <text
          x={cx}
          y={cy - 48}
          fill="#111318"
          fontSize="13"
          fontWeight="600"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          {safeTarget.toFixed(2)}
        </text>

        {/* Main 44px Speed readout */}
        <text
          x={cx}
          y={cy - 4}
          fill="#111318"
          fontSize="44"
          fontWeight="700"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, sans-serif"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          {safeCurrent.toFixed(2)}
        </text>

        {/* Speed label */}
        <text
          x={cx}
          y={cy + 18}
          fill="#59626E"
          fontSize="12"
          fontWeight="500"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          Speed
        </text>
      </svg>
    </div>
  );
};
