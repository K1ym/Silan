let pending: { pageId: string; blockId: string } | null = null;

/** Dispatched on the window when a landing is asked for on the page already
 *  open, so its editor takes it at once. */
export const LAND_EVENT = "notes:land-on-block";

export function requestLanding(pageId: string, blockId: string): void {
  pending = { pageId, blockId };
}

/** The block to land on in `pageId`, if a landing there was asked for — once,
 *  by an editor that `shows` it. */
export function takeLanding(
  pageId: string,
  shows: (blockId: string) => boolean = () => true,
): string | null {
  if (!pending || pending.pageId !== pageId || !shows(pending.blockId)) return null;
  const { blockId } = pending;
  pending = null;
  return blockId;
}
