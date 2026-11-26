/**
 * Orientation and responsive width rules for Silan's right panel:
 * - Portrait (`height > width`): overlay SidePeek sheet (full-screen on phone < 640px).
 * - Landscape (`width >= height`): always inline side-by-side, never auto-collapsing the left sidebar.
 */
export const SILAN_RIGHT_PANEL_PORTRAIT_MEDIA_QUERY = "(orientation: portrait)";

/** Minimum widths keep 1000px tablet landscape side-by-side (300 + 340 = 640 <= 672px main area). */
export const SILAN_RIGHT_PANEL_MIN_WIDTH_PX = 300;
export const SILAN_CHAT_COLUMN_MIN_WIDTH_PX = 340;
const SILAN_RIGHT_PANEL_MAX_WIDTH_FRACTION = 0.7;

export interface SilanRightPanelInlineBounds {
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
}

/** Estimates available main width (chat + right panel) from viewport width before DOM measurement. */
export function estimateInitialSilanAvailableMainWidth(viewportWidth: number): number {
  const safeWidth = Math.max(320, Math.floor(viewportWidth));
  if (safeWidth < 640) return safeWidth;
  if (safeWidth < 960) return Math.max(320, safeWidth - 18); // 6px pad * 2 + 6px gap
  if (safeWidth < 1200) return Math.max(320, safeWidth - 52 - 256 - 8 - 12); // rail + side + pad + 2*gap
  if (safeWidth < 1800) return Math.max(320, safeWidth - 58 - 284 - 10 - 16);
  if (safeWidth < 2300) return Math.max(320, safeWidth - 62 - 312 - 12 - 20);
  return Math.max(320, safeWidth - 66 - 340 - 14 - 24);
}

/** Computes default/min/max inline right-panel widths from measured main area (1920->490, 1440->410, 1000->~309). */
export function resolveSilanRightPanelInlineBounds(
  availableMainWidth: number,
): SilanRightPanelInlineBounds {
  const safeAvailable = Math.max(0, Math.floor(availableMainWidth));
  const combinedMinimum = SILAN_RIGHT_PANEL_MIN_WIDTH_PX + SILAN_CHAT_COLUMN_MIN_WIDTH_PX;
  const isTight = safeAvailable > 0 && safeAvailable < combinedMinimum;

  const minWidth = isTight
    ? Math.max(220, Math.floor(safeAvailable * 0.44))
    : SILAN_RIGHT_PANEL_MIN_WIDTH_PX;
  const siblingMin = isTight
    ? Math.max(260, safeAvailable - minWidth)
    : SILAN_CHAT_COLUMN_MIN_WIDTH_PX;

  const fractionCap = Math.floor(safeAvailable * SILAN_RIGHT_PANEL_MAX_WIDTH_FRACTION);
  const siblingCap = safeAvailable - siblingMin;
  const maxWidth = Math.max(minWidth, Math.min(fractionCap, siblingCap));

  let preferredDefault: number;
  if (safeAvailable >= 1400) {
    preferredDefault = 490;
  } else if (safeAvailable >= 980) {
    preferredDefault = 410;
  } else {
    preferredDefault = Math.round(safeAvailable * 0.46);
  }

  const defaultWidth = Math.min(maxWidth, Math.max(minWidth, preferredDefault));
  return { defaultWidth, minWidth, maxWidth };
}
