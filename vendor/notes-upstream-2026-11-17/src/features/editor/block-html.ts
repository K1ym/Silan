import { inlinePlainText, inlineToHtml, type DescribeMention } from "../../core/inline-content";
import type { Block } from "../../core/types";
import { blockDefinition } from "./block-registry";
import { codeHtml } from "./code-highlight";

/** What a block's `contenteditable` holds. Every writer of a block's DOM goes
 *  through here, so a code block is always drawn coloured, every block's line
 *  breaks are real newlines, and a block's text in the DOM is always its text
 *  in the model. */
export function editableHtml(block: Block, describe?: DescribeMention): string {
  if (!blockDefinition(block.kind).editable) return "";
  if (block.kind === "code") return codeHtml(inlinePlainText(block.content), block.language);
  // As in code: a final newline gets a `<br>` after it, which no text offset
  // sees and reading the block back drops, so the empty line it starts is
  // drawn and can take the caret.
  const html = inlineToHtml(block.content, describe, true);
  if (inlinePlainText(block.content).endsWith("\n")) return `${html}<br>`;
  // A line ending in a mention, which cannot be typed in, has nowhere after
  // it for Safari's caret: a click past it lands before it or inside it. An
  // empty picture and a `<br>` give it one, as ProseMirror's trailing hack
  // nodes do; neither is text, and reading the block back drops both.
  return block.content.at(-1)?.mention ? `${html}<img class="caret-stop" alt=""><br>` : html;
}
