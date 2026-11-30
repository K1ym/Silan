import { mentionFromAttributes, type DescribeMention } from "../../core/inline-content.ts";

function setData(
  element: HTMLElement,
  key: "label" | "icon" | "glyph" | "state",
  value: string | undefined,
): void {
  if (value) {
    if (element.dataset[key] !== value) element.dataset[key] = value;
  } else if (key in element.dataset) {
    delete element.dataset[key];
  }
}

/** Brings every mention under `root` up to date — a page renamed, given an
 *  icon, trashed; a day gone by. Only attributes change, so a caret in the
 *  text, or an input method mid-word, is never disturbed. */
export function repaintMentions(root: HTMLElement, describe: DescribeMention): void {
  for (const token of root.querySelectorAll<HTMLElement>(".mention[data-mention]")) {
    const mention = mentionFromAttributes(
      (name) => token.getAttribute(`data-${name}`) ?? undefined,
    );
    if (!mention) continue;
    const view = describe(mention);
    setData(token, "label", view.label);
    setData(token, "icon", view.icon);
    setData(token, "glyph", view.glyph);
    setData(token, "state", view.state);
  }
}
