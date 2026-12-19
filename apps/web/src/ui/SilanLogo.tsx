import { useId } from "react";

export type SilanMotionState = "idle" | "wind" | "thinking" | "working" | "done";

const SIDE_PETAL_D =
  "M303.9 896A169.92 169.92 0 0 1 347.96 768.09A115.2 115.2 0 0 0 377.44 677.35A169.92 169.92 0 0 1 690.23 567.93L823.75 780.81A135.98 135.98 0 0 0 760.02 896Z";
const TOP_PETAL_D =
  "M896 345.6A115.2 115.2 0 0 1 848.29 335.26A169.92 169.92 0 0 0 647.57 598.92L808.77 791.69A135.98 135.98 0 0 1 896 760.02Z";
const CANON_PETAL_LOCAL =
  "M0 -550.4A115.2 115.2 0 0 1 -47.71 -560.74A169.92 169.92 0 0 0 -248.43 -297.08L-87.23 -104.31A135.98 135.98 0 0 1 87.23 -104.31L248.43 -297.08A169.92 169.92 0 0 0 47.71 -560.74A115.2 115.2 0 0 1 0 -550.4Z";
const CANON_RIM_LOCAL =
  "M-87.23 -104.31L-248.43 -297.08A169.92 169.92 0 0 1 -47.71 -560.74A115.2 115.2 0 0 0 0 -550.4A115.2 115.2 0 0 0 47.71 -560.74A169.92 169.92 0 0 1 248.43 -297.08L87.23 -104.31";

/**
 * Official Silan Brand Mark — Canon C-B Quarter Forget-Me-Not (Liquid Glass).
 * Preserves exact Ring-0 brand geometry from `docs/brand/generator/generate-brand-svgs.mjs`:
 * - `cobalt`: boxed Cobalt Liquid Glass tile (20–40px UI LOD for rail & sidebar)
 * - `quarter-glass`: frameless naked Liquid Glass petals (Hero & ambient brand accent, auto dark/light)
 * - `mono`: monochrome currentColor mark
 */
export function SilanLogo({
  size = 24,
  variant = "cobalt",
  state = "idle",
  className,
}: {
  size?: number;
  variant?: "cobalt" | "quarter-glass" | "mono";
  state?: SilanMotionState;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");

  if (variant === "mono") {
    return (
      <svg width={size} height={size} viewBox="296 324 608 580" className={className} aria-hidden>
        <path d={SIDE_PETAL_D} fill="currentColor" fillOpacity="0.62" />
        <path d={TOP_PETAL_D} fill="currentColor" />
      </svg>
    );
  }

  if (variant === "quarter-glass") {
    const q = `smf-${uid}`;
    return (
      <svg
        width={size}
        height={size}
        viewBox="220 220 710 710"
        data-silan-state={state}
        className={`silan-mark silan-mark-frameless ${className ?? ""}`}
        aria-hidden
      >
        <defs>
          <clipPath id={`${q}-quad`}>
            <rect width="896" height="896" />
          </clipPath>
          <clipPath id={`${q}-cp`}>
            <path d={CANON_PETAL_LOCAL} />
          </clipPath>
          <linearGradient id={`${q}-gs`} x1="0.15" y1="0" x2="0.85" y2="1">
            <stop offset="0%" stopColor="var(--silan-petal-side-top, #5B98EE)" stopOpacity="0.80" />
            <stop offset="52%" stopColor="var(--silan-petal-side-mid, #2F5FA8)" stopOpacity="0.88" />
            <stop offset="100%" stopColor="var(--silan-petal-side-deep, #1D4487)" stopOpacity="0.84" />
          </linearGradient>
          <linearGradient id={`${q}-gt`} x1="0.10" y1="0" x2="0.90" y2="1">
            <stop offset="0%" stopColor="var(--silan-petal-top-top, #76B4FA)" stopOpacity="0.82" />
            <stop offset="52%" stopColor="var(--silan-petal-top-mid, #366FC4)" stopOpacity="0.88" />
            <stop offset="100%" stopColor="var(--silan-petal-top-deep, #224D94)" stopOpacity="0.84" />
          </linearGradient>
          <linearGradient id={`${q}-spec-s`} x1="0.15" y1="0" x2="0.85" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
            <stop offset="50%" stopColor="var(--silan-petal-rim-mid, #D4ECFF)" stopOpacity="0.62" />
            <stop offset="100%" stopColor="var(--silan-petal-rim-end, #234F96)" stopOpacity="0.65" />
          </linearGradient>
          <linearGradient id={`${q}-spec-t`} x1="0.15" y1="0" x2="0.85" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
            <stop offset="50%" stopColor="var(--silan-petal-rim-mid, #D4ECFF)" stopOpacity="0.68" />
            <stop offset="100%" stopColor="var(--silan-petal-rim-end, #234F96)" stopOpacity="0.72" />
          </linearGradient>
          <linearGradient id={`${q}-eye`} x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#A0E4FF" stopOpacity="0.64" />
            <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.98" />
            <stop offset="100%" stopColor="#A0E4FF" stopOpacity="0.64" />
          </linearGradient>
          <radialGradient id={`${q}-dew`} cx="0.68" cy="0.72" r="0.68">
            <stop offset="0%" stopColor="#E6F8FF" stopOpacity="0.96" />
            <stop offset="44%" stopColor="#84CCFF" stopOpacity="0.38" />
            <stop offset="84%" stopColor="#1E468A" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.86" />
          </radialGradient>
          <filter id={`${q}-bv`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="14" />
          </filter>
          <filter id={`${q}-dsh`} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="9" />
          </filter>
        </defs>
        <g clipPath={`url(#${q}-quad)`}>
          <g transform="translate(896 896)">
            <circle className="silan-dew-ripple silan-dew-ripple-1" cx="0" cy="0" r="145" fill="none" stroke="#5EA8FA" strokeWidth="9" />
            <circle className="silan-dew-ripple silan-dew-ripple-2" cx="0" cy="0" r="145" fill="none" stroke="#9AD6FF" strokeWidth="5" />
            <g className="silan-layer-pair">
              <g className="silan-petal-side-wrap">
                <g transform="rotate(-72)">
                  <g className="silan-petal-side-cup">
                    <g clipPath={`url(#${q}-cp)`}>
                      <path d={CANON_PETAL_LOCAL} fill={`url(#${q}-gs)`} />
                      <path d={CANON_RIM_LOCAL} fill="none" stroke={`url(#${q}-spec-s)`} strokeWidth="36" filter={`url(#${q}-bv)`} opacity="0.62" />
                      <path d={CANON_RIM_LOCAL} fill="none" stroke={`url(#${q}-spec-s)`} strokeWidth="10" />
                      <path d="M-87.23 -104.31A135.98 135.98 0 0 1 87.23 -104.31" fill="none" stroke={`url(#${q}-eye)`} strokeWidth="11" />
                    </g>
                  </g>
                </g>
              </g>
              <g className="silan-petal-top-wrap">
                <g className="silan-petal-top-cup">
                  <g clipPath={`url(#${q}-cp)`}>
                    <path d={CANON_PETAL_LOCAL} fill={`url(#${q}-gt)`} />
                    <path d={CANON_RIM_LOCAL} fill="none" stroke={`url(#${q}-spec-t)`} strokeWidth="40" filter={`url(#${q}-bv)`} opacity="0.62" />
                    <path d={CANON_RIM_LOCAL} fill="none" stroke={`url(#${q}-spec-t)`} strokeWidth="11" />
                    <path d="M-87.23 -104.31A135.98 135.98 0 0 1 87.23 -104.31" fill="none" stroke={`url(#${q}-eye)`} strokeWidth="11" />
                  </g>
                  <g className="silan-dewdrop">
                    <ellipse cx="7" cy="13" rx="40" ry="35" fill="#102754" opacity="0.42" filter={`url(#${q}-dsh)`} />
                    <circle cx="0" cy="0" r="40" fill={`url(#${q}-dew)`} stroke="rgba(255,255,255,0.88)" strokeWidth="4" />
                    <ellipse cx="-13" cy="-14" rx="11.5" ry="7.5" transform="rotate(-32 -13 -14)" fill="#FFFFFF" opacity="0.98" />
                    <circle cx="15" cy="16" r="6" fill="#C4EEFF" opacity="0.78" />
                  </g>
                </g>
              </g>
            </g>
            <g className="silan-layer-water">
              <g className="silan-water-buoy">
                <g className="silan-water-rotor">
                  {[0, -72, -144, -216, -288].map((deg) => (
                    <g key={deg} transform={`rotate(${deg})`}>
                      <g clipPath={`url(#${q}-cp)`}>
                        <path d={CANON_PETAL_LOCAL} fill={`url(#${q}-gt)`} />
                        <path d={CANON_RIM_LOCAL} fill="none" stroke={`url(#${q}-spec-t)`} strokeWidth="10.5" />
                        <path d="M-87.23 -104.31A135.98 135.98 0 0 1 87.23 -104.31" fill="none" stroke={`url(#${q}-eye)`} strokeWidth="11" />
                      </g>
                    </g>
                  ))}
                </g>
              </g>
            </g>
          </g>
        </g>
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" className={className} aria-hidden>
      <defs>
        <clipPath id={`sl-sq-${uid}`}>
          <rect width="1024" height="1024" rx="225.28" />
        </clipPath>
        <linearGradient id={`sl-bg-${uid}`} x1="0.10" y1="0" x2="0.88" y2="1">
          <stop offset="0%" stopColor="var(--brand-tile-top, #366DC2)" />
          <stop offset="52%" stopColor="var(--brand-tile-mid, #2F5FA8)" />
          <stop offset="100%" stopColor="var(--brand-tile-deep, #1B3E7A)" />
        </linearGradient>
        <radialGradient id={`sl-caustic-${uid}`} cx="0.68" cy="0.68" r="0.50">
          <stop offset="0%" stopColor="#88CAFF" stopOpacity="0.36" />
          <stop offset="100%" stopColor="#1B3E7A" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g clipPath={`url(#sl-sq-${uid})`}>
        <rect width="1024" height="1024" fill={`url(#sl-bg-${uid})`} />
        <rect width="1024" height="1024" fill={`url(#sl-caustic-${uid})`} />
        <path d={SIDE_PETAL_D} fill="#D6EBFF" fillOpacity="0.60" />
        <path d={TOP_PETAL_D} fill="#FFFFFF" fillOpacity="0.94" />
        <path
          d="M303.9 896A169.92 169.92 0 0 1 347.96 768.09A115.2 115.2 0 0 0 377.44 677.35A169.92 169.92 0 0 1 690.23 567.93L823.75 780.81"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="16"
          strokeOpacity="0.72"
        />
        <path
          d="M896 345.6A115.2 115.2 0 0 1 848.29 335.26A169.92 169.92 0 0 0 647.57 598.92L808.77 791.69"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="16"
          strokeOpacity="0.95"
        />
        <rect x="10" y="10" width="1004" height="1004" rx="216" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="14" />
      </g>
    </svg>
  );
}
