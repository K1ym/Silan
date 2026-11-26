import type {
  DocumentSelectionToolbarActions,
  FormatState,
} from "@t3tools/notes/editor/DocumentEditor";
import { inlinePlainText, sliceInlineContent } from "@t3tools/notes/core/inline-content";
import type { NotePage } from "@t3tools/notes/core/types";
import { useGT } from "gt-react";
import { BoldIcon, CodeIcon, ItalicIcon, Link2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button, InlineButton } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { rewriteNoteSelectionText, type SilanSelectionRewritePreset } from "./silanNotes.logic";

function isImeComposing(event: {
  readonly nativeEvent: KeyboardEvent;
  readonly keyCode?: number;
}): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

function extractSelectedText(page: NotePage, state: FormatState): string {
  if (state.text !== undefined) return state.text;
  return state.ranges
    .map((range) => {
      const block = page.block_tree.by_id[range.blockId];
      if (!block) return "";
      return inlinePlainText(sliceInlineContent(block.content, range.start, range.end));
    })
    .filter(Boolean)
    .join("\n");
}

export function SilanSelectionActions({
  page,
  state,
  actions,
  onAskSilan,
}: {
  readonly page: NotePage;
  readonly state: FormatState;
  readonly actions: DocumentSelectionToolbarActions;
  readonly onAskSilan: (blockIds: readonly string[], selectedText: string) => void;
}) {
  const gt = useGT();
  const [morphState, setMorphState] = useState<{
    readonly selectionKey: string;
    readonly preset: SilanSelectionRewritePreset;
    readonly instruction: string;
    readonly appliedInstruction: string;
    readonly preview: string;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectionKey = state.ranges
    .map((range) => `${range.blockId}:${range.start}-${range.end}`)
    .join("|");
  const activeMorph = morphState?.selectionKey === selectionKey ? morphState : null;
  const selectedText = extractSelectedText(page, state);
  const blockIds = [...new Set(state.ranges.map((range) => range.blockId))];

  const defaultTightenPrompt = gt("Tighten into one concise conclusion, keeping key order", {
    $context: "silan notes selection rewrite default prompt",
  });
  const defaultTonePrompt = gt("Rewrite in a calm, factual tone without filler", {
    $context: "silan notes selection rewrite default prompt",
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the floating bar on Escape even while focus stays inside the contenteditable editor.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (activeMorph) {
          setMorphState(null);
          actions.restoreSelection();
        } else {
          actions.close();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [actions, activeMorph]);

  const openPreset = (preset: SilanSelectionRewritePreset) => {
    const instruction = preset === "tighten" ? defaultTightenPrompt : defaultTonePrompt;
    const preview = rewriteNoteSelectionText({
      original: selectedText,
      preset,
      instruction,
    });
    setMorphState({
      selectionKey,
      preset,
      instruction,
      appliedInstruction: instruction,
      preview,
    });
    queueMicrotask(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const regeneratePreview = () => {
    if (!activeMorph) return;
    const nextInstruction = activeMorph.instruction.trim() || activeMorph.appliedInstruction;
    const nextPreview = rewriteNoteSelectionText({
      original: selectedText,
      preset: activeMorph.preset,
      instruction: nextInstruction,
    });
    setMorphState({
      ...activeMorph,
      instruction: nextInstruction,
      appliedInstruction: nextInstruction,
      preview: nextPreview,
    });
  };

  const commitReplacement = () => {
    if (!activeMorph) return;
    const finalPreview =
      activeMorph.instruction.trim() !== activeMorph.appliedInstruction
        ? rewriteNoteSelectionText({
            original: selectedText,
            preset: activeMorph.preset,
            instruction: activeMorph.instruction,
          })
        : activeMorph.preview;
    setMorphState(null);
    actions.replaceSelection(finalPreview);
  };

  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight;
  const barWidth = activeMorph ? Math.min(428, viewportWidth - 24) : 396;
  const estimatedHeight = activeMorph ? 168 : 36;
  const placeBelow = state.anchor.top < estimatedHeight + 16;
  const clampedLeft = Math.max(12, Math.min(state.anchor.left, viewportWidth - barWidth - 12));
  const clampedTop = placeBelow
    ? Math.min(viewportHeight - estimatedHeight - 12, state.anchor.bottom + 8)
    : Math.max(12, state.anchor.top - (activeMorph ? 8 : estimatedHeight + 8));

  const snippet =
    selectedText.length > 52 ? `${selectedText.slice(0, 52).trimEnd()}…` : selectedText;
  const instructionDirty =
    activeMorph !== null && activeMorph.instruction.trim() !== activeMorph.appliedInstruction;

  const node = (
    <div
      role="toolbar"
      aria-label={gt("Selection actions", { $context: "silan notes selection toolbar" })}
      data-testid="silan-selection-actions"
      data-pop-group="format"
      data-morphed={activeMorph ? "true" : undefined}
      style={{
        position: "fixed",
        left: `${clampedLeft}px`,
        top: `${clampedTop}px`,
        width: activeMorph ? `${barWidth}px` : undefined,
        zIndex: 60,
      }}
      className={cn(
        "bg-popover text-popover-foreground shadow-silan-overlay transition-[width,padding,border-radius] duration-150 ease-out motion-reduce:transition-none",
        activeMorph
          ? "rounded-xl p-3 text-xs"
          : "inline-flex h-8 items-center gap-1 rounded-lg px-1.5 text-xs",
      )}
      onPointerDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) {
          event.preventDefault();
        }
      }}
    >
      {!activeMorph ? (
        <>
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 font-medium text-primary hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              actions.close();
              onAskSilan(blockIds, selectedText);
            }}
          >
            {gt("Ask Silan", { $context: "silan notes selection bar" })}
          </button>
          <span aria-hidden="true" className="h-3.5 w-px bg-border" />
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openPreset("tighten")}
          >
            {gt("Tighten", { $context: "silan notes selection bar" })}
          </button>
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openPreset("tone")}
          >
            {gt("Adjust tone", { $context: "silan notes selection bar" })}
          </button>
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              actions.turnInto("todo");
              actions.close();
            }}
          >
            {gt("Turn into to-do", { $context: "silan notes selection bar" })}
          </button>
          <span aria-hidden="true" className="h-3.5 w-px bg-border" />
          <button
            type="button"
            aria-label={gt("Bold")}
            aria-pressed={state.marks.bold}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.marks.bold && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.applyMark("bold", !state.marks.bold)}
          >
            <BoldIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={gt("Italic")}
            aria-pressed={state.marks.italic}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.marks.italic && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.applyMark("italic", !state.marks.italic)}
          >
            <ItalicIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={gt("Inline code")}
            aria-pressed={state.marks.code}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.marks.code && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.applyMark("code", !state.marks.code)}
          >
            <CodeIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={gt("Link")}
            aria-pressed={Boolean(state.link)}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.link && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.openLink()}
          >
            <Link2Icon className="size-3.5" />
          </button>
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <div
            data-silan-notes-rename=""
            className="flex h-8 items-center gap-2 rounded-lg bg-muted px-2.5"
          >
            <input
              ref={inputRef}
              type="text"
              value={activeMorph.instruction}
              aria-label={gt("Rewrite instruction", {
                $context: "silan notes selection rewrite input",
              })}
              placeholder={gt("Rewrite instruction", {
                $context: "silan notes selection rewrite input",
              })}
              onChange={(event) =>
                setMorphState((prev) =>
                  prev ? { ...prev, instruction: event.target.value } : null,
                )
              }
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (instructionDirty) {
                    regeneratePreview();
                  } else {
                    commitReplacement();
                  }
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setMorphState(null);
                  actions.restoreSelection();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden placeholder:text-muted-foreground"
            />
            <span className="shrink-0 text-xs text-primary">
              {instructionDirty
                ? gt("Press ⏎", { $context: "silan notes selection rewrite hint" })
                : gt("Ready", { $context: "silan notes selection rewrite status" })}
            </span>
          </div>

          <div
            data-testid="silan-selection-preview"
            className="rounded-lg bg-muted px-2.5 py-2 leading-5 text-foreground"
          >
            {snippet ? (
              <div className="truncate text-xs text-muted-foreground line-through">{snippet}</div>
            ) : null}
            <div className="mt-1 whitespace-pre-wrap text-foreground">{activeMorph.preview}</div>
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <Button size="xs" variant="default" onClick={commitReplacement}>
              {gt("Replace ⏎", { $context: "silan notes selection bar" })}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                if (instructionDirty) {
                  regeneratePreview();
                } else {
                  inputRef.current?.focus();
                  inputRef.current?.select();
                }
              }}
            >
              {gt("Refine", { $context: "silan notes selection bar" })}
            </Button>
            <InlineButton
              tone="muted"
              onClick={() => {
                setMorphState(null);
                actions.restoreSelection();
              }}
            >
              {gt("Discard Esc", { $context: "silan notes selection bar" })}
            </InlineButton>
            <InlineButton
              tone="default"
              className="ms-auto"
              onClick={() => {
                const promptText = `${activeMorph.instruction}\n\n${selectedText}`;
                setMorphState(null);
                actions.close();
                onAskSilan(blockIds, promptText);
              }}
            >
              {gt("Ask Silan", { $context: "silan notes selection bar" })}
            </InlineButton>
          </div>
        </div>
      )}
    </div>
  );

  return typeof document === "undefined" ? node : createPortal(node, document.body);
}
