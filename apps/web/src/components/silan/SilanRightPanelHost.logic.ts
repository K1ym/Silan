export function shouldCloseSilanRightPaperOnEscape(input: {
  readonly isOpen: boolean;
  readonly isPortrait: boolean;
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly editableFocus: boolean;
  readonly terminalFocus: boolean;
  readonly insideOverlay: boolean;
}): boolean {
  if (!input.isOpen || input.isPortrait) return false;
  if (input.key !== "Escape") return false;
  if (
    input.defaultPrevented ||
    input.repeat ||
    input.isComposing ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey ||
    input.shiftKey
  ) {
    return false;
  }
  if (input.editableFocus || input.terminalFocus || input.insideOverlay) {
    return false;
  }
  return true;
}
