import { useId, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export type TotemShapeId = "pebble" | "pillow" | "arch" | "capsule" | "bell" | "cloud" | "drop" | "crest";
export type TotemGlazeId = "glacier" | "obsidian" | "celadon" | "limestone" | "mist" | "bone" | "slate" | "clay";
export type TotemEyeId = "calm" | "focused" | "serene" | "observant" | "curious" | "gentle";
export type TotemGazeId = "center" | "left" | "right";
export type TotemState = "idle" | "thinking" | "working" | "waiting";

export type TotemSpec = {
  shape: TotemShapeId;
  glaze: TotemGlazeId;
  eyes: TotemEyeId;
  gaze: TotemGazeId;
};

const SHAPES: Record<TotemShapeId, { zh: string; yOff: number }> = {
  pebble: { zh: "卵石", yOff: 0 },
  pillow: { zh: "方枕", yOff: 0 },
  arch: { zh: "拱门", yOff: 1.5 },
  capsule: { zh: "横囊", yOff: 0 },
  bell: { zh: "瓷铃", yOff: 2.5 },
  cloud: { zh: "云瓣", yOff: 0 },
  drop: { zh: "露石", yOff: 4.5 },
  crest: { zh: "柔盾", yOff: -1.0 },
};

const GLAZES: Record<
  TotemGlazeId,
  { zh: string; hi: string; mid: string; sh: string; eye: string; catch: string; rim: string }
> = {
  glacier: { zh: "冰瓷", hi: "#E8EFF9", mid: "#C6D5EA", sh: "#8CA4C4", eye: "#14243D", catch: "#FFFFFF", rim: "rgba(255,255,255,0.86)" },
  obsidian: { zh: "曜石", hi: "#525663", mid: "#2E313A", sh: "#17181E", eye: "#F4F7FC", catch: "#9CC9FF", rim: "rgba(255,255,255,0.40)" },
  celadon: { zh: "青瓷", hi: "#E5EAE6", mid: "#C4CFC7", sh: "#8E9E93", eye: "#18241D", catch: "#FFFFFF", rim: "rgba(255,255,255,0.82)" },
  limestone: { zh: "石灰", hi: "#EFE5D5", mid: "#D4C1A1", sh: "#9E8763", eye: "#2A2012", catch: "#FFFFFF", rim: "rgba(255,255,255,0.84)" },
  mist: { zh: "雾紫", hi: "#E6E4EC", mid: "#C5C0D2", sh: "#8E87A1", eye: "#1E1B2B", catch: "#FFFFFF", rim: "rgba(255,255,255,0.82)" },
  bone: { zh: "骨白", hi: "#F6F6F8", mid: "#DCDCE2", sh: "#A7A8B4", eye: "#141418", catch: "#FFFFFF", rim: "rgba(255,255,255,0.92)" },
  slate: { zh: "青灰", hi: "#E3EDF2", mid: "#BDD0DA", sh: "#839EAC", eye: "#15252E", catch: "#FFFFFF", rim: "rgba(255,255,255,0.84)" },
  clay: { zh: "陶土", hi: "#EFE7E4", mid: "#D4C2BC", sh: "#9D857D", eye: "#291D1A", catch: "#FFFFFF", rim: "rgba(255,255,255,0.84)" },
};

const GAZES: Record<TotemGazeId, { dx: number; dy: number }> = {
  center: { dx: 0, dy: 0 },
  left: { dx: -2.0, dy: -0.5 },
  right: { dx: 2.0, dy: -0.5 },
};

const SHAPE_IDS = Object.keys(SHAPES) as TotemShapeId[];
const GLAZE_IDS = Object.keys(GLAZES) as TotemGlazeId[];
const EYE_IDS: TotemEyeId[] = ["calm", "focused", "serene", "observant", "curious", "gentle"];

function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function resolveTotemSpec(seed: string, partial?: Partial<TotemSpec>): TotemSpec {
  const h = hashSeed(seed || "silan-agent");
  return {
    shape: partial?.shape ?? SHAPE_IDS[h % SHAPE_IDS.length],
    glaze: partial?.glaze ?? GLAZE_IDS[(h >>> 4) % GLAZE_IDS.length],
    eyes: partial?.eyes ?? EYE_IDS[(h >>> 8) % EYE_IDS.length],
    gaze: partial?.gaze ?? "center",
  };
}

function renderShapePrimitive(shape: TotemShapeId): ReactNode {
  switch (shape) {
    case "pebble":
      return <circle cx="32" cy="32" r="24" />;
    case "pillow":
      return <rect x="9" y="9" width="46" height="46" rx="15" />;
    case "arch":
      return <path d="M12 31C12 17.5 20.5 9 32 9C43.5 9 52 17.5 52 31V44C52 50.6 46.6 55 40 55H24C17.4 55 12 50.6 12 44V31Z" />;
    case "capsule":
      return <rect x="6" y="13" width="52" height="38" rx="19" />;
    case "bell":
      return <path d="M32 9C42.2 9 47.4 16.5 50.0 27.2C52.5 37.2 54.4 45.8 49.4 51.2C45.6 55.2 39.2 56 32 56C24.8 56 18.4 55.2 14.6 51.2C9.6 45.8 11.5 37.2 14.0 27.2C16.6 16.5 21.8 9 32 9Z" />;
    case "cloud":
      return <path d="M32 8C39.2 8 44.6 12.6 46 18.6C51.8 20.1 56 25.4 56 32C56 38.6 51.8 43.9 46 45.4C44.6 51.4 39.2 56 32 56C24.8 56 19.4 51.4 18 45.4C12.2 43.9 8 38.6 8 32C8 25.4 12.2 20.1 18 18.6C19.4 12.6 24.8 8 32 8Z" />;
    case "drop":
      return <path d="M32 8.5C36.5 8.5 41.8 14.2 46.2 21.2C50.8 28.5 53 33.8 53 39.5C53 49.4 43.8 56 32 56C20.2 56 11 49.4 11 39.5C11 33.8 13.2 28.5 17.8 21.2C22.2 14.2 27.5 8.5 32 8.5Z" />;
    case "crest":
      return <path d="M12 22C12 13.8 18.5 9.5 32 9.5C45.5 9.5 52 13.8 52 22V32C52 45.2 42.5 55.5 32 55.5C21.5 55.5 12 45.2 12 32V22Z" />;
  }
}

function renderEyes(eyes: TotemEyeId, cy: number, fill: string, catchFill: string): ReactNode {
  switch (eyes) {
    case "focused":
      return (
        <>
          <rect x="21.5" y={cy - 3.0} width="6.8" height="6.0" rx="3.0" fill={fill} />
          <rect x="35.7" y={cy - 3.0} width="6.8" height="6.0" rx="3.0" fill={fill} />
          <circle cx="23.6" cy={cy - 1.1} r="1.1" fill={catchFill} opacity="0.9" />
          <circle cx="37.8" cy={cy - 1.1} r="1.1" fill={catchFill} opacity="0.9" />
        </>
      );
    case "serene":
      return (
        <>
          <rect x="23.5" y={cy - 5.2} width="4.0" height="10.2" rx="2.0" fill={fill} />
          <rect x="36.5" y={cy - 5.2} width="4.0" height="10.2" rx="2.0" fill={fill} />
          <circle cx="24.8" cy={cy - 2.7} r="1.05" fill={catchFill} opacity="0.9" />
          <circle cx="37.8" cy={cy - 2.7} r="1.05" fill={catchFill} opacity="0.9" />
        </>
      );
    case "observant":
      return (
        <>
          <circle cx="25.0" cy={cy} r="3.4" fill={fill} />
          <circle cx="39.0" cy={cy} r="3.4" fill={fill} />
          <circle cx="23.9" cy={cy - 1.2} r="1.1" fill={catchFill} opacity="0.92" />
          <circle cx="37.9" cy={cy - 1.2} r="1.1" fill={catchFill} opacity="0.92" />
        </>
      );
    case "curious":
      return (
        <>
          <rect x="23.2" y={cy - 4.6} width="4.4" height="9.0" rx="2.2" fill={fill} />
          <rect x="36.4" y={cy - 3.5} width="4.4" height="6.8" rx="2.2" fill={fill} />
          <circle cx="24.6" cy={cy - 2.3} r="1.1" fill={catchFill} opacity="0.92" />
          <circle cx="37.8" cy={cy - 1.4} r="1.05" fill={catchFill} opacity="0.92" />
        </>
      );
    case "gentle":
      return (
        <>
          <rect x="22.8" y={cy - 4.0} width="4.6" height="8.0" rx="2.3" fill={fill} />
          <rect x="36.6" y={cy - 4.0} width="4.6" height="8.0" rx="2.3" fill={fill} />
          <circle cx="24.2" cy={cy - 1.7} r="1.15" fill={catchFill} opacity="0.92" />
          <circle cx="38.0" cy={cy - 1.7} r="1.15" fill={catchFill} opacity="0.92" />
        </>
      );
    case "calm":
    default:
      return (
        <>
          <rect x="23.0" y={cy - 4.8} width="4.4" height="9.6" rx="2.2" fill={fill} />
          <rect x="36.6" y={cy - 4.8} width="4.4" height="9.6" rx="2.2" fill={fill} />
          <circle cx="24.4" cy={cy - 2.3} r="1.15" fill={catchFill} opacity="0.92" />
          <circle cx="38.0" cy={cy - 2.3} r="1.15" fill={catchFill} opacity="0.92" />
        </>
      );
  }
}

/**
 * Pure-React Silan Porcelain Agent Totem (`8 shapes x 8 ceramic glazes x 6 eyes x 3 gazes`).
 * Reserved for non-brain Agents/Bots so Forget-Me-Not Cobalt stays exclusive to Master Silan.
 */
export function AgentTotem({
  seed,
  spec: overrideSpec,
  size = 28,
  state = "idle",
  className,
}: {
  seed: string;
  spec?: Partial<TotemSpec>;
  size?: number;
  state?: TotemState;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const spec = resolveTotemSpec(seed, overrideSpec);
  const shapeMeta = SHAPES[spec.shape];
  const glaze = GLAZES[spec.glaze];
  const gaze = GAZES[spec.gaze];
  const cy = 32 + shapeMeta.yOff;
  const shapeNode = renderShapePrimitive(spec.shape);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      data-agent-state={state}
      data-shape={spec.shape}
      data-glaze={spec.glaze}
      className={cn("silan-agent-totem shrink-0", className)}
    >
      <defs>
        <clipPath id={`${uid}-clip`}>{shapeNode}</clipPath>
        <radialGradient id={`${uid}-body`} cx="0.34" cy="0.26" r="0.78">
          <stop offset="0%" stopColor={glaze.hi} />
          <stop offset="56%" stopColor={glaze.mid} />
          <stop offset="100%" stopColor={glaze.sh} />
        </radialGradient>
        <linearGradient id={`${uid}-rim`} x1="0.15" y1="0.05" x2="0.85" y2="0.95">
          <stop offset="0%" stopColor={glaze.rim} />
          <stop offset="55%" stopColor="rgba(255,255,255,0.08)" />
          <stop offset="100%" stopColor="rgba(0,0,0,0.16)" />
        </linearGradient>
      </defs>
      <g className="silan-totem-body">
        <g clipPath={`url(#${uid}-clip)`}>
          <rect width="64" height="64" fill={`url(#${uid}-body)`} />
          <g fill="none" stroke={`url(#${uid}-rim)`} strokeWidth="2.6">
            {shapeNode}
          </g>
          <g
            className="silan-totem-gaze"
            transform={gaze.dx || gaze.dy ? `translate(${gaze.dx} ${gaze.dy})` : undefined}
          >
            <g className="silan-totem-blink">{renderEyes(spec.eyes, cy, glaze.eye, glaze.catch)}</g>
          </g>
        </g>
      </g>
    </svg>
  );
}
