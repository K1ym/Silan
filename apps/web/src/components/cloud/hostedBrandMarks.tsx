import { SILAN_FLOWER_PATH } from "@t3tools/client-runtime/state/silan";
import { SILAN_REPOSITORY_URL } from "@t3tools/shared/silanBrand";
import { useId } from "react";

export const SILAN_CONNECT_HELP_URL = `${SILAN_REPOSITORY_URL}/blob/main/docs/user/silan-connect.md`;

const QUARTER_FLOWER_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97L0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0L-0.9623 0C-0.9717 -0.0305 -0.9776 -0.0634 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864Z";

export function SilanCornerMarkSvg({
  size,
  animated = false,
}: {
  readonly size: number;
  readonly animated?: boolean;
}) {
  const id = useId();
  const tileClipId = `${id}-tile`;
  const quadrantClipId = `${id}-quad`;

  return (
    <svg
      data-silan-hosted-mark-live={animated ? "" : undefined}
      className="shrink-0"
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      aria-hidden="true"
    >
      <defs>
        <clipPath id={tileClipId}>
          <rect width="1024" height="1024" rx="225.28" />
        </clipPath>
        <clipPath id={quadrantClipId}>
          <rect width="880.64" height="880.64" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${tileClipId})`}>
        <rect width="1024" height="1024" fill="var(--silan-cobalt)" />
        <g clipPath={`url(#${quadrantClipId})`}>
          <g transform="translate(880.64 880.64) scale(409.6)">
            <g data-silan-plate="colour">
              <path d={SILAN_FLOWER_PATH} fill="var(--silan-ochre-400)" />
            </g>
            <g data-silan-plate="white">
              <path
                d={SILAN_FLOWER_PATH}
                fill="var(--silan-white)"
                stroke="var(--silan-white)"
                strokeWidth="0.004"
              />
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}

export function SilanCornerWatermark({ className }: { readonly className?: string }) {
  return (
    <svg
      data-silan-hosted-bg-flower=""
      className={className ?? "size-65"}
      viewBox="-1.08 -1.08 1.08 1.08"
      aria-hidden="true"
    >
      <path d={QUARTER_FLOWER_PATH} data-silan-hosted-bg-flower-wash="" />
      <path
        d={QUARTER_FLOWER_PATH}
        transform="translate(-0.032 -0.032)"
        data-silan-hosted-bg-flower-outline=""
      />
    </svg>
  );
}
