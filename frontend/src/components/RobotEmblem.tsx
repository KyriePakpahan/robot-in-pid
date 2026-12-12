import React from "react";

interface RobotEmblemProps {
  offline?: boolean;
  size?: "desktop" | "mobile";
}

export const RobotEmblem: React.FC<RobotEmblemProps> = ({
  offline = false,
  size = "desktop",
}) => {
  const dim = size === "desktop" ? "h-[84px] w-[84px]" : "h-[68px] w-[68px]";
  const svgSize = size === "desktop" ? 38 : 30;

  return (
    <div
      className={`${dim} shrink-0 rounded-full bg-white shadow-pill flex items-center justify-center select-none`}
      aria-hidden="true"
    >
      {offline ? (
        <svg width={svgSize} height={svgSize} viewBox="0 0 38 38" fill="none">
          <rect x="12" y="7" width="14" height="24" rx="7" fill="#59626E" />
        </svg>
      ) : (
        <svg width={svgSize} height={svgSize} viewBox="0 0 38 38" fill="none">
          {/* Four mecanum wheels */}
          <rect x="4" y="6" width="6" height="10" rx="3" fill="#111318" />
          <rect x="28" y="6" width="6" height="10" rx="3" fill="#111318" />
          <rect x="4" y="22" width="6" height="10" rx="3" fill="#111318" />
          <rect x="28" y="22" width="6" height="10" rx="3" fill="#111318" />
          {/* Axles */}
          <rect x="9" y="10" width="20" height="2.4" rx="1.2" fill="#111318" />
          <rect x="9" y="25.6" width="20" height="2.4" rx="1.2" fill="#111318" />
          {/* Royal Indigo chassis */}
          <rect x="11" y="6" width="16" height="26" rx="8" fill="#3B52D4" />
        </svg>
      )}
    </div>
  );
};
