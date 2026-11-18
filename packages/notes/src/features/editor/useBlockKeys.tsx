import type { KeyboardEvent } from "react";
import { createId } from "../../core/ids.ts";
import { imeComposing } from "../../core/keyboard.ts";
import { isFrame, orderedBlocks } from "../../core/block-tree.ts";
import {
  inlineFromText,
  inlinePlainText,
  mountedLink,
  rangeHasMark,
  replaceRange,
  splitInlineContent,
  type ToggleableMark,
} from "../../core/inline-content.ts";
import type { Block } from "../../core/types.ts";
import { blockDefinition } from "./block-registry.tsx";
import { codeIndent, codeNewline } from "./code-editing.ts";
import {
  applyEditorTransaction,
  checkLines,
  continueItemAbove,
  convertBlock,
  deleteBlock,
  duplicateBlocks,
  indentBlocks,
  insertBlockAfter,
  isLastInPage,
  leavePage,
  deleteEmptyLine,
  mergeBlockBackward,
  lineBefore,
  outdentBlocks,
  shiftBlocks,
  splitBlock,
  updateBlockContent,
} from "./editor-commands.ts";
import { linkAddressBefore } from "../../core/autolink.ts";
import {
  caretOffset,
  caretOnFirstLine,
  caretOnLastLine,
  focusAtEnd,
  focusRange,
  selectedBlockRanges,
  selectionOffsets,
} from "./selection.ts";
import { CARET_KEYS, type Editor } from "./editor-state.ts";
import type { BlockTyping } from "./useBlockTyping.tsx";
import { markForKey } from "./marks.ts";

export function blockKeys(
  editor: Editor &
    BlockTyping & {
      stepAcrossCode(event: KeyboardEvent<HTMLElement>): boolean;
      unfold(pageId: string, blockIds: readonly string[]): void;
    },
) {
  const {
    page,
    tree,
    rows,
    foldedLines,
    embed,
    blocksRef,
    slash,
    setSlash,
    slashIndex,
    setSlashIndex,
    slashDismissed,
    commands,
    mention,
    setMention,
    mentionIndex,
    setMentionIndex,
    mentionDismissed,
    mentionOptions,
    setFormat,
    resume,
    pendingTextSelection,
    checkpointHistory,
    execute,
    selectBlocks,
    runReplace,
    replaceSelection,
    nextEditable,
    moveCaret,
    applyBlockShortcut,
    runCommand,
    openMoveTo,
    closeMenus,
    chooseMention,
    applyMarkToBlocks,
    openLink,
    stepAcrossCode,
  } = editor;

  /** Words selected across blocks, or in this one: the mark on all of them,
   *  or off all of them when every one has it. False with none selected. */
  const toggleMark = (block: Block, element: HTMLElement, mark: ToggleableMark): boolean => {
    const selected = blocksRef.current ? selectedBlockRanges(blocksRef.current) : [];
    const range = selectionOffsets(element);
    const ranges =
      selected.length > 1
        ? selected
        : range && range.start !== range.end
          ? [{ blockId: block.id, ...range }]
          : [];
    if (!ranges.length) return false;
    // An empty line among them has no words to hold the mark.
    const enabled = ranges
      .filter((each) => each.end > each.start)
      .every((each) =>
        rangeHasMark(tree.by_id[each.blockId]?.content ?? [], each.start, each.end, mark),
      );
    applyMarkToBlocks(ranges, mark, !enabled);
    return true;
  };

  const onBlockKeyDown = (block: Block, event: KeyboardEvent<HTMLElement>) => {
    // Keys the input method owns are the input method's: the Enter that picks
    // a candidate must not split the block, nor its Backspace delete it.
    if (imeComposing(event)) return;
    if (CARET_KEYS.has(event.key)) resume.current = null;
    const element = event.currentTarget;
    const definition = blockDefinition(block.kind);
    const meta = event.metaKey || event.ctrlKey;
    if (stepAcrossCode(event)) return;

    // "`" over selected words makes them code, as ⌘E does — or words again
    // when they all are.
    if (
      event.key === "`" &&
      !meta &&
      !event.altKey &&
      block.kind !== "code" &&
      toggleMark(block, element, "code")
    ) {
      event.preventDefault();
      return;
    }

    /* A selection across blocks: Delete and Backspace take all of it, a typed
       character replaces all of it, Enter replaces it with a new line. Marks
       (⌘B and the rest) and plain arrow keys fall through as usual. */
    if (!meta && !event.altKey) {
      const printable = event.key.length === 1;
      if (
        event.key === "Backspace" ||
        event.key === "Delete" ||
        event.key === "Enter" ||
        printable
      ) {
        const across = replaceSelection(printable ? inlineFromText(event.key) : []);
        if (across?.focus) {
          event.preventDefault();
          if (event.key !== "Enter") {
            runReplace(across);
            return;
          }
          const merged = applyEditorTransaction(tree, across);
          const first = merged.by_id[across.focus.id];
          const split = first
            ? splitBlock(
                merged,
                first.id,
                across.focus.offset,
                createId("block"),
                blockDefinition(first.kind).continueAs,
                foldedLines,
              )
            : null;
          if (!split) {
            runReplace(across);
            return;
          }
          setFormat(null);
          execute({ mutations: [...across.mutations, ...split.mutations], focus: split.focus });
          return;
        }
      }
    }

    if (slash) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setSlashIndex((index) => (index + delta + commands.length) % Math.max(1, commands.length));
        return;
      }
      if (event.key === "Enter" && commands.length) {
        event.preventDefault();
        runCommand(block, commands[Math.min(slashIndex, commands.length - 1)]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        slashDismissed.current = { blockId: slash.blockId, from: slash.from };
        setSlash(null);
        return;
      }
    }

    /* A code block keeps Enter and Tab for itself, as an editor does: a new
       line at the same indent, and indenting the lines selected. ⌘Enter leaves
       it for a new line below. Marks mean nothing in code. */
    if (block.kind === "code" && !event.altKey) {
      const caret = caretOffset(element);
      const range = selectionOffsets(element) ?? { start: caret, end: caret };
      const code = inlinePlainText(block.content);
      const write = (edit: { text: string; start: number; end: number }) => {
        if (edit.text === code) return;
        execute(updateBlockContent(tree, block.id, inlineFromText(edit.text)), {
          id: block.id,
          start: edit.start,
          end: edit.end,
          force: true,
        });
      };
      if (event.key === "Enter") {
        event.preventDefault();
        if (meta) execute(insertBlockAfter(tree, block.id, createId("block")));
        else write(codeNewline(code, range.start, range.end));
        return;
      }
      if (event.key === "Tab" && !meta) {
        event.preventDefault();
        write(codeIndent(code, range.start, range.end, event.shiftKey));
        return;
      }
      const key = event.key.toLowerCase();
      if (meta && (event.shiftKey ? key === "s" : ["b", "i", "u", "e"].includes(key))) {
        event.preventDefault();
        return;
      }
    }

    /* An image or file block's text is its caption. Enter leaves it for a new
       line below; Backspace at its start selects the block, as Notion's media
       blocks do — one more Backspace deletes it, deliberately. */
    if (block.kind === "file" && !meta && !event.altKey && !mention) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        execute(insertBlockAfter(tree, block.id, createId("block")));
        return;
      }
      if (event.key === "Backspace" && caretOffset(element) === 0) {
        const range = selectionOffsets(element);
        if (!range || range.start === range.end) {
          event.preventDefault();
          selectBlocks(block.id);
          return;
        }
      }
    }

    if (mention) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setMentionIndex(
          (index) => (index + delta + mentionOptions.length) % Math.max(1, mentionOptions.length),
        );
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && mentionOptions.length) {
        event.preventDefault();
        chooseMention(block, mentionOptions[Math.min(mentionIndex, mentionOptions.length - 1)]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        mentionDismissed.current = { blockId: mention.blockId, from: mention.from };
        setMention(null);
        return;
      }
    }

    if (meta) {
      const shortcut = event.key.toLowerCase();
      // ⌘A selects the block's text; once it is all selected, every block.
      if (shortcut === "a" && !event.shiftKey) {
        const range = selectionOffsets(element);
        const length = element.textContent?.length ?? 0;
        if (!length || (range && range.start === 0 && range.end >= length)) {
          event.preventDefault();
          const last = rows.at(-1);
          if (last) selectBlocks(rows[0]!.block.id, last.block.id);
          return;
        }
      }
      // ⌘K on selected words links them, as in Notion: the toolbar's Link
      // box, the caret in it. With nothing selected it is Quick Find's.
      if (shortcut === "k" && !event.shiftKey) {
        const selected = blocksRef.current ? selectedBlockRanges(blocksRef.current) : [];
        if (
          selected.some((range) => range.start !== range.end) &&
          selected.every((range) => tree.by_id[range.blockId]?.kind !== "code")
        ) {
          event.preventDefault();
          openLink();
          return;
        }
      }
      // ⌘⇧P: Notion's "Move to", for the block with the caret.
      if (shortcut === "p" && event.shiftKey) {
        event.preventDefault();
        openMoveTo([block.id]);
        return;
      }
      const mark = markForKey(event);
      if (mark) {
        if (toggleMark(block, element, mark)) event.preventDefault();
        return;
      }
      if (shortcut === "d") {
        event.preventDefault();
        const duplicated = duplicateBlocks(tree, [block.id], () => createId("block"));
        if (duplicated)
          execute(duplicated.transaction, {
            id: duplicated.copies[0]!,
            start: inlinePlainText(block.content).length,
          });
        return;
      }
      if (event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        event.preventDefault();
        execute(shiftBlocks(tree, [block.id], event.key === "ArrowUp" ? -1 : 1), {
          id: block.id,
          start: caretOffset(element),
        });
        return;
      }
    }

    if (event.key === "Escape") {
      event.preventDefault();
      closeMenus();
      selectBlocks(block.id);
      return;
    }

    /* Shift+↑/↓ grows a text selection to the edge of its block, as usual; one
       more press, and the selection becomes blocks — this one and the next. */
    if (
      event.shiftKey &&
      !meta &&
      !event.altKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      const up = event.key === "ArrowUp";
      const range = selectionOffsets(element) ?? {
        start: caretOffset(element),
        end: caretOffset(element),
      };
      const length = element.textContent?.length ?? 0;
      if (up ? range.start === 0 : range.end >= length) {
        event.preventDefault();
        const position = rows.findIndex((row) => row.block.id === block.id);
        const neighbour = rows[position + (up ? -1 : 1)];
        selectBlocks(block.id, neighbour?.block.id ?? block.id);
        return;
      }
    }

    if (event.key === "Tab") {
      event.preventDefault();
      // Tabbed in under a folded item, a line opens it, never vanishing.
      if (!event.shiftKey) {
        const siblings = orderedBlocks(tree, block.parent_id);
        const above = siblings[siblings.findIndex((item) => item.id === block.id) - 1];
        if (above && foldedLines.has(above.id)) editor.unfold(editor.ownerOf(above.id), [above.id]);
      }
      execute(event.shiftKey ? outdentBlocks(tree, [block.id]) : indentBlocks(tree, [block.id]), {
        id: block.id,
        start: caretOffset(element),
      });
      return;
    }

    if (event.key === "Enter" && meta && !event.shiftKey && !event.altKey) {
      const reached = blocksRef.current ? selectedBlockRanges(blocksRef.current) : [];
      const several = reached.length > 1;
      const checked = checkLines(
        tree,
        several ? reached.map((range) => range.blockId) : [block.id],
      );
      if (checked) {
        event.preventDefault();
        if (several) {
          pendingTextSelection.current = {
            ranges: reached,
            forceIds: reached.map((range) => range.blockId),
          };
          execute(checked);
        } else {
          const range = selectionOffsets(element) ?? {
            start: caretOffset(element),
            end: caretOffset(element),
          };
          execute(checked, { id: block.id, start: range.start, end: range.end, force: true });
        }
        return;
      }
    }

    if (event.key === "Enter") {
      event.preventDefault();
      // A fence (```, ```python) or a rule (---, ___, ***) closed by Enter is
      // a code block or a divider, as in any Markdown editor — not a line
      // holding the characters.
      const fence = element.textContent ?? "";
      if (
        !event.shiftKey &&
        /^(?:```[^\s`]*|---|___|\*\*\*)$/.test(fence) &&
        caretOffset(element) === fence.length &&
        applyBlockShortcut(
          block,
          replaceRange(block.content, fence.length, fence.length, " "),
          `${fence} `,
          fence.length + 1,
          element,
        )
      )
        return;
      if (event.shiftKey) {
        const caret = caretOffset(element);
        execute(
          updateBlockContent(tree, block.id, replaceRange(block.content, caret, caret, "\n")),
          {
            id: block.id,
            start: caret + 1,
            force: true,
          },
        );
        return;
      }
      // An empty list item goes on under the item above, as a paragraph in
      // it; the first item of a list, or any other empty block, turns into
      // text where it is.
      if (!inlinePlainText(block.content) && block.kind !== "text") {
        execute(
          continueItemAbove(tree, block.id, foldedLines) ?? convertBlock(tree, block.id, "text"),
        );
        return;
      }
      // A quote holds together what is written in it, as a code block does:
      // Enter is a new line inside it, and Enter on the empty line that
      // leaves at its end — the second Enter — steps out into a paragraph.
      if (block.kind === "quote") {
        const text = inlinePlainText(block.content);
        const caret = caretOffset(element);
        if (caret === text.length && text.endsWith("\n")) {
          const trimmed = updateBlockContent(
            tree,
            block.id,
            replaceRange(block.content, text.length - 1, text.length, ""),
          );
          const after = trimmed
            ? insertBlockAfter(applyEditorTransaction(tree, trimmed), block.id, createId("block"))
            : null;
          if (trimmed && after)
            execute({ mutations: [...trimmed.mutations, ...after.mutations], focus: after.focus });
          return;
        }
        execute(
          updateBlockContent(tree, block.id, replaceRange(block.content, caret, caret, "\n")),
          { id: block.id, start: caret + 1, force: true },
        );
        return;
      }
      // A page shown in another by a link: its empty last line steps out into
      // THAT page — never below the page where it lives. It only goes when
      // the page keeps a line without it.
      if (
        !inlinePlainText(block.content) &&
        embed?.mount &&
        !block.parent_id &&
        orderedBlocks(tree).at(-1)?.id === block.id
      ) {
        if (orderedBlocks(tree).length > 1)
          execute({ ...deleteBlock(tree, block.id)!, focus: undefined });
        embed.mount.stepOut();
        return;
      }
      // An empty last line of a block steps out of it, as an empty item
      // leaves a list — and so does the empty last line of a list item (the
      // line an empty sub-item became): a level at a time, so a list is left
      // by Enter, Enter, Enter, as in Notion.
      if (!inlinePlainText(block.content) && isLastInPage(tree, block.id)) {
        execute(leavePage(tree, block.id));
        return;
      }
      const holder = block.parent_id ? tree.by_id[block.parent_id] : undefined;
      if (
        !inlinePlainText(block.content) &&
        holder &&
        !isFrame(holder.kind) &&
        orderedBlocks(tree, holder.id).at(-1)?.id === block.id
      ) {
        execute(outdentBlocks(tree, [block.id]), { id: block.id, start: 0 });
        return;
      }
      const caret = caretOffset(element);
      const newId = createId("block");
      const split = splitBlock(tree, block.id, caret, newId, definition.continueAs, foldedLines);
      // A web address the line ends in is linked as Enter finishes it, as a
      // space after it would — a step of its own, so ⌘Z gives back the words
      // and keeps the new line.
      const linked = split
        ? linkAddressBefore(splitInlineContent(block.content, caret)[0], caret)
        : null;
      if (!split || !linked) {
        execute(split);
        return;
      }
      // Only marks change on the line left behind: it is redrawn, with the
      // new one, before the caret goes to the new line.
      pendingTextSelection.current = {
        ranges: [{ blockId: newId, start: 0, end: 0 }],
        forceIds: [block.id, newId],
      };
      execute({ mutations: split.mutations });
      checkpointHistory({
        kind: "text",
        pageId: page.id,
        ranges: [{ blockId: newId, start: 0, end: 0 }],
      });
      execute(updateBlockContent(tree, block.id, linked));
      return;
    }

    /* Backspace after a mention takes the mention, whole. Left to Safari, the
       one at a line's end would take the empty picture after it first
       (editableHtml), and the press would seem to do nothing. */
    if (event.key === "Backspace" && !meta && !event.altKey) {
      const caret = caretOffset(element);
      const range = selectionOffsets(element);
      if (
        caret > 0 &&
        (!range || range.start === range.end) &&
        splitInlineContent(block.content, caret)[0].at(-1)?.mention
      ) {
        event.preventDefault();
        execute(
          updateBlockContent(tree, block.id, replaceRange(block.content, caret - 1, caret, "")),
          {
            id: block.id,
            start: caret - 1,
            force: true,
          },
        );
        return;
      }
    }

    if (event.key === "Backspace" && caretOffset(element) === 0) {
      const range = selectionOffsets(element);
      if (range && range.start !== range.end) return;
      event.preventDefault();
      // Code with anything in it stays code: its lines would make a strange
      // paragraph. An empty one turns back into text, like any block.
      if (block.kind === "code" && inlinePlainText(block.content)) return;
      if (block.kind !== "text") {
        execute(convertBlock(tree, block.id, "text"));
        return;
      }
      // Backspace stays within the current page or frame.
      if (!inlinePlainText(block.content)) {
        execute(
          deleteEmptyLine(
            tree,
            block.id,
            (line) => blockDefinition(line.kind).canHaveChildren,
            foldedLines,
          ),
        );
        return;
      }
      const holder = block.parent_id ? tree.by_id[block.parent_id] : undefined;
      if (holder && !isFrame(holder.kind)) {
        execute(outdentBlocks(tree, [block.id]), { id: block.id, start: 0 });
        return;
      }
      if (orderedBlocks(tree, block.parent_id)[0]?.id === block.id) return;
      // Right after a block shown here from another page, whose words are that
      // page's too — a table, whose words are its cells', or a divider, which
      // has none: the block is selected, as a picture would be, and one more
      // Backspace deletes it.
      const previous = lineBefore(tree, block.id, foldedLines);
      if (
        previous &&
        (mountedLink(previous.content) || previous.kind === "table" || previous.kind === "divider")
      ) {
        selectBlocks(previous.id);
        return;
      }
      execute(mergeBlockBackward(tree, block.id, foldedLines));
      return;
    }

    if (event.key === "ArrowUp" && !event.shiftKey && caretOnFirstLine(element)) {
      if (moveCaret(block, -1, element)) event.preventDefault();
      return;
    }
    if (event.key === "ArrowDown" && !event.shiftKey && caretOnLastLine(element)) {
      if (moveCaret(block, 1, element)) event.preventDefault();
      return;
    }
    if (event.key === "ArrowLeft" && !event.shiftKey && caretOffset(element) === 0) {
      const previous = nextEditable(block.id, -1);
      if (previous) {
        event.preventDefault();
        focusAtEnd(previous);
      }
      return;
    }
    if (
      event.key === "ArrowRight" &&
      !event.shiftKey &&
      caretOffset(element) === inlinePlainText(block.content).length
    ) {
      const next = nextEditable(block.id, 1);
      if (next) {
        event.preventDefault();
        focusRange(next, 0);
      }
    }
  };
  const onBlockBeforeInput = (block: Block, event: InputEvent) => {
    if (
      event.isComposing ||
      event.inputType !== "insertText" ||
      !BACKTICKS.has(event.data ?? "") ||
      block.kind === "code"
    )
      return;
    if (toggleMark(block, event.currentTarget as HTMLElement, "code")) event.preventDefault();
  };

  return { onBlockKeyDown, onBlockBeforeInput };
}

const BACKTICKS: ReadonlySet<string> = new Set(["`", "·", "｀"]);
