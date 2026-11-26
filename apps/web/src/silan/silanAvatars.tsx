import type {
  SilanCompanionAvatarInput,
  SilanGroupAvatarSlot,
} from "@t3tools/client-runtime/state/silan";
import type { CSSProperties } from "react";

import { cn } from "../lib/utils";
import {
  resolveSilanAvatarPortrait,
  resolveSilanAvatarRing,
  type SilanAvatarRingState,
  type SilanAvatarSize,
} from "./silanAvatars.logic";

export type { SilanAvatarRingState, SilanAvatarSize } from "./silanAvatars.logic";

const AVATAR_ASSET_GLOB = import.meta.glob<string>("../../../../assets/silan/avatars/**/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

const COMPOSER_ASSET_GLOB = import.meta.glob<string>(
  "../../../../assets/silan/avatar-composer/**/*.webp",
  {
    eager: true,
    query: "?url",
    import: "default",
  },
);

function buildRelativeAssetMap(
  rawGlob: Readonly<Record<string, string>>,
  anchorSegment: string,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const [key, url] of Object.entries(rawGlob)) {
    const idx = key.indexOf(anchorSegment);
    if (idx >= 0) {
      map.set(key.slice(idx + anchorSegment.length), url);
    }
  }
  return map;
}

const STATIC_AVATAR_URL_BY_REL_PATH = buildRelativeAssetMap(
  AVATAR_ASSET_GLOB,
  "/assets/silan/avatars/",
);

const COMPOSER_SPRITE_URL_BY_REL_PATH = buildRelativeAssetMap(
  COMPOSER_ASSET_GLOB,
  "/assets/silan/avatar-composer/",
);

export function SilanCompanionAvatar({
  avatar,
  seed,
  size = "sm",
  diameterPx,
  state = "idle",
  surface = "default",
  className,
}: {
  readonly avatar?: SilanCompanionAvatarInput | undefined;
  readonly seed?: string | null | undefined;
  readonly size?: SilanAvatarSize;
  readonly diameterPx?: number;
  readonly state?: SilanAvatarRingState;
  readonly surface?: "default" | "cobalt";
  readonly className?: string;
}) {
  const portrait = resolveSilanAvatarPortrait(avatar ?? { seed }, size);
  const ring = resolveSilanAvatarRing(state, size, diameterPx);
  const center = ring.diameter / 2;

  const wrapperStyle: CSSProperties = {
    width: `${ring.diameter}px`,
    height: `${ring.diameter}px`,
    ...ring.cssVariables,
  };

  return (
    <span
      aria-hidden="true"
      data-silan-avatar={state}
      data-silan-avatar-kind={portrait.kind}
      data-silan-avatar-id={portrait.kind === "static" ? portrait.avatarId : portrait.seed}
      data-silan-avatar-surface={surface === "cobalt" ? "cobalt" : undefined}
      style={wrapperStyle}
      className={cn("relative inline-grid shrink-0 place-items-center select-none", className)}
    >
      <span
        className="size-full overflow-hidden rounded-full"
        style={{ background: portrait.background }}
      >
        {portrait.kind === "static" ? (
          <img
            alt=""
            src={STATIC_AVATAR_URL_BY_REL_PATH.get(portrait.relativePath)}
            draggable={false}
            className="size-full object-cover select-none"
          />
        ) : (
          <svg
            aria-hidden="true"
            viewBox={`${portrait.viewBox.x} ${portrait.viewBox.y} ${portrait.viewBox.side} ${portrait.viewBox.side}`}
            className="size-full"
          >
            <rect
              x={portrait.viewBox.x}
              y={portrait.viewBox.y}
              width={portrait.viewBox.side}
              height={portrait.viewBox.side}
              fill={portrait.background}
            />
            {portrait.layerRelativePaths.map((relPath) => {
              const href = COMPOSER_SPRITE_URL_BY_REL_PATH.get(relPath);
              return href ? (
                <image
                  key={relPath}
                  href={href}
                  x={0}
                  y={0}
                  width={portrait.canvasWidth}
                  height={portrait.canvasHeight}
                />
              ) : null;
            })}
          </svg>
        )}
      </span>
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${ring.diameter} ${ring.diameter}`}
        className="pointer-events-none absolute inset-0 size-full overflow-visible"
      >
        {ring.hasActiveRing ? (
          <>
            {ring.hasOffsetRing ? (
              <circle
                cx={center + ring.offsetPx}
                cy={center + ring.offsetPx}
                r={ring.ringRadius}
                fill="none"
                stroke="var(--silan-av-offset)"
                strokeWidth={ring.strokeWidth}
              />
            ) : null}
            <circle
              cx={center}
              cy={center}
              r={ring.ringRadius}
              fill="none"
              stroke="var(--silan-av-main)"
              strokeWidth={ring.strokeWidth}
            />
          </>
        ) : (
          <circle
            cx={center}
            cy={center}
            r={ring.hairlineRadius}
            fill="none"
            stroke="var(--silan-av-hairline)"
            strokeWidth={1}
          />
        )}
      </svg>
    </span>
  );
}

function GroupSlotBadge({
  slot,
  state = "idle",
  cutout = false,
  className,
}: {
  readonly slot: SilanGroupAvatarSlot;
  readonly state?: SilanAvatarRingState;
  readonly cutout?: boolean;
  readonly className?: string;
}) {
  if (slot.kind === "silan") {
    return (
      <span
        data-silan-group-s=""
        data-silan-cutout={cutout ? "" : undefined}
        className={cn(
          "inline-grid size-4.5 place-items-center rounded-full text-3xs leading-none font-medium select-none",
          className,
        )}
      >
        {"S"}
      </span>
    );
  }
  return (
    <span
      data-silan-cutout={cutout ? "" : undefined}
      className={cn("inline-flex rounded-full", className)}
    >
      <SilanCompanionAvatar avatar={slot.avatar} diameterPx={18} state={state} />
    </span>
  );
}

/** Stacked horizontal dual-avatar for Bot groups (ui-group-nested `.grp-av-stack`); the group lead sits in front on the left. */
export function SilanGroupAvatar({
  front,
  back,
  state = "idle",
  className,
}: {
  readonly front: SilanGroupAvatarSlot;
  readonly back: SilanGroupAvatarSlot;
  readonly state?: SilanAvatarRingState;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-silan-group-avatar={state}
      className={cn("relative inline-block h-5 w-7 shrink-0 select-none", className)}
    >
      <GroupSlotBadge slot={back} className="absolute top-px left-2.5 z-1" />
      <GroupSlotBadge slot={front} state={state} cutout className="absolute top-px left-0 z-10" />
    </span>
  );
}
