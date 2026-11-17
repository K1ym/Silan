/** A key the input method owns: the Enter that picks a Chinese or Japanese
 *  candidate, the Escape that cancels one, the Space that cycles them. Every
 *  handler that acts on Enter, Escape, Backspace, Tab, Space or an arrow asks
 *  this first. `isComposing` alone is not enough: Safari ends the composition
 *  before the keydown of the Enter that ended it, and only keyCode 229 on
 *  that keydown still says so. */
export function imeComposing(event: { isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } }): boolean {
  const native = event.nativeEvent ?? event;
  return Boolean(native.isComposing) || native.keyCode === 229;
}

/** One press of an arrow key on a seam: the step the OS moves a window by. */
const SEAM_STEP = 16;

/** Where a key moves a vertical seam between two panes to, or null for a key
 *  it leaves alone. `value` is the width of the pane the seam sizes, which
 *  lies to its left (`grows: "right"`) or its right (`grows: "left"`): the
 *  arrows move the seam the way they point, and Home and End take the pane
 *  to its narrowest and widest, as the WAI window splitter does. */
export function seamKey(
  event: { key: string; isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } },
  { value, min, max, grows }: { value: number; min: number; max: number; grows: "right" | "left" },
): number | null {
  if (imeComposing(event)) return null;
  const toward = grows === "right" ? 1 : -1;
  let next: number;
  if (event.key === "ArrowRight") next = value + SEAM_STEP * toward;
  else if (event.key === "ArrowLeft") next = value - SEAM_STEP * toward;
  else if (event.key === "Home") next = min;
  else if (event.key === "End") next = max;
  else return null;
  return Math.round(Math.min(max, Math.max(min, next)));
}
