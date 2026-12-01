import { describe, expect, it } from "vite-plus/test";

import { shouldCloseSilanRightPaperOnEscape } from "./SilanRightPanelHost.logic";

const baseEvent = {
  isOpen: true,
  isPortrait: false,
  key: "Escape",
  defaultPrevented: false,
  repeat: false,
  isComposing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  editableFocus: false,
  terminalFocus: false,
  insideOverlay: false,
} as const;

describe("SilanRightPanelHost.logic", () => {
  it("closes the wide-screen right paper on plain Escape when focus is not in an editor, terminal, or overlay", () => {
    expect(shouldCloseSilanRightPaperOnEscape(baseEvent)).toBe(true);
  });

  it("ignores Escape when closed, in portrait SidePeek, modified, repeating, composing, or claimed by editor/terminal/overlay", () => {
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, isOpen: false })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, isPortrait: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, key: "Enter" })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, defaultPrevented: true })).toBe(
      false,
    );
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, repeat: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, isComposing: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, metaKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, ctrlKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, altKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, shiftKey: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, editableFocus: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, terminalFocus: true })).toBe(false);
    expect(shouldCloseSilanRightPaperOnEscape({ ...baseEvent, insideOverlay: true })).toBe(false);
  });
});
