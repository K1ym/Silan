/** Safari can send the keydown that commits composition after compositionend. Its keyCode is still 229. */
export function imeComposing(event: {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}): boolean {
  const native = event.nativeEvent ?? event;
  return Boolean(native.isComposing) || native.keyCode === 229;
}

/** One press of an arrow key on a seam: the step the OS moves a window by. */
const SEAM_STEP = 16;

export function seamKey(
  event: {
    key: string;
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
  },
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
