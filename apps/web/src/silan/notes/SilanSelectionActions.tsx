import type {
  DocumentSelectionToolbarActions,
  FormatState,
} from "@t3tools/notes/editor/DocumentEditor";
import { inlinePlainText, sliceInlineContent } from "@t3tools/notes/core/inline-content";
import type { NotePage } from "@t3tools/notes/core/types";
import { CommandId, type EnvironmentId, type SilanNoteBlockChanges } from "@t3tools/contracts";
import { SilanNoteBlockId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanRewriteNoteSelectionInput } from "@t3tools/contracts/silan/notes";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { BoldIcon, CodeIcon, ItalicIcon, Link2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button, InlineButton } from "../../components/ui/button";
import { observeResize } from "../../lib/observeResize";
import { randomUUID } from "../../lib/utils";
import { cn } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  computeSelectionReplaceBlockChanges,
  type SilanSelectionRewritePreset,
} from "./silanNotes.logic";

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

type RewriteErrorKind = "unconfigured" | "readOnly" | "conflict" | "denied" | "failed";

function silanRewriteErrorKind(error: unknown): RewriteErrorKind {
  const tagged =
    typeof error === "object" && error !== null && "_tag" in error
      ? (error as { _tag: string; reason?: string })
      : null;
  if (tagged?._tag === "SilanModelError") {
    return tagged.reason === "unconfigured" ? "unconfigured" : "failed";
  }
  switch (tagged?._tag) {
    case "SilanNoteError":
      return tagged.reason === "readOnly" ? "readOnly" : "failed";
    case "SilanRevisionConflictError":
    case "SilanCommandConflictError":
      return "conflict";
    case "SilanAccessDeniedError":
      return "denied";
    default:
      return "failed";
  }
}

interface RewriteMorph {
  readonly selectionKey: string;
  readonly preset: SilanSelectionRewritePreset;
  readonly instruction: string;
  readonly appliedInstruction: string;
  readonly status: "loading" | "ready" | "applying" | "error";
  readonly preview: string;
  readonly errorKind: RewriteErrorKind | null;
}

export function SilanSelectionActions({
  page,
  state,
  actions,
  environmentId,
  objectId,
  onAskSilan,
}: {
  readonly page: NotePage;
  readonly state: FormatState;
  readonly actions: DocumentSelectionToolbarActions;
  readonly environmentId: EnvironmentId;
  readonly objectId: SilanWorkObjectId;
  readonly onAskSilan: (blockIds: readonly string[], selectedText: string) => void;
}) {
  const gt = useGT();
  const rewriteSelection = useAtomCommand(silan.notes.rewriteSelection, {
    reportFailure: false,
  });
  const applyRewrite = useAtomCommand(silan.notes.applyRewrite, { reportFailure: false });
  const observed = useAtomValue(silan.notes.pageAtom(environmentId, objectId));
  const [morphState, setMorphState] = useState<RewriteMorph | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [barHeight, setBarHeight] = useState(36);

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

  const errorMessage = (kind: RewriteErrorKind) =>
    kind === "unconfigured"
      ? gt("No model is configured. Pick one in Silan settings and try again.", {
          $context: "silan notes selection rewrite error",
        })
      : kind === "readOnly"
        ? gt("This note is read only.", { $context: "silan notes selection rewrite error" })
        : kind === "conflict"
          ? gt("This note changed while rewriting. Try again.", {
              $context: "silan notes selection rewrite error",
            })
          : kind === "denied"
            ? gt("You cannot edit this note.", {
                $context: "silan notes selection rewrite error",
              })
            : gt("The rewrite did not complete. Try again.", {
                $context: "silan notes selection rewrite error",
              });

  const dismiss = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setMorphState(null);
    actions.restoreSelection();
  };

  const requestRewrite = async (preset: SilanSelectionRewritePreset, instruction: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const result = await rewriteSelection(
      {
        environmentId,
        input: {
          objectId,
          ...(blockIds.length
            ? {
                blockIds: [
                  SilanNoteBlockId.make(blockIds[0]!),
                  ...blockIds.slice(1).map((id) => SilanNoteBlockId.make(id)),
                ] as NonNullable<SilanRewriteNoteSelectionInput["blockIds"]>,
              }
            : {}),
          selection: selectedText,
          preset,
          ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
        },
      },
      { signal: controller.signal },
    );
    if (abortRef.current !== controller) return;
    abortRef.current = null;
    if (result._tag === "Success") {
      setMorphState((prev) =>
        prev && prev.selectionKey === selectionKey
          ? { ...prev, status: "ready", preview: result.value.text, errorKind: null }
          : prev,
      );
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setMorphState((prev) =>
      prev && prev.selectionKey === selectionKey
        ? {
            ...prev,
            status: "error",
            errorKind: silanRewriteErrorKind(squashAtomCommandFailure(result)),
          }
        : prev,
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the floating bar on Escape even while focus stays inside the contenteditable editor.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (activeMorph) {
          dismiss();
        } else {
          actions.close();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  // Re-anchor on every size change so a long preview never covers the selection.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track the floating bar height for clamped positioning.
  useEffect(() => {
    const node = barRef.current;
    if (!node) return;
    return observeResize(node, () => setBarHeight(node.offsetHeight));
  }, []);

  const openPreset = (preset: SilanSelectionRewritePreset) => {
    const instruction = preset === "tighten" ? defaultTightenPrompt : defaultTonePrompt;
    setMorphState({
      selectionKey,
      preset,
      instruction,
      appliedInstruction: instruction,
      status: "loading",
      preview: "",
      errorKind: null,
    });
    queueMicrotask(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    void requestRewrite(preset, instruction);
  };

  const regeneratePreview = () => {
    if (!activeMorph) return;
    const nextInstruction = activeMorph.instruction.trim() || activeMorph.appliedInstruction;
    setMorphState({
      ...activeMorph,
      instruction: nextInstruction,
      appliedInstruction: nextInstruction,
      status: "loading",
      errorKind: null,
    });
    void requestRewrite(activeMorph.preset, nextInstruction);
  };

  const commitReplacement = async () => {
    if (!activeMorph || activeMorph.status !== "ready") return;
    const blocks = computeSelectionReplaceBlockChanges({
      page,
      ranges: state.ranges,
      replacementText: activeMorph.preview,
    });
    if (!blocks || blocks.length === 0) {
      setMorphState({ ...activeMorph, status: "error", errorKind: "failed" });
      return;
    }
    const expectedRevision = observed.page?.revision;
    if (expectedRevision === undefined) {
      setMorphState({ ...activeMorph, status: "error", errorKind: "conflict" });
      return;
    }
    setMorphState({ ...activeMorph, status: "applying" });
    const result = await applyRewrite({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        objectId,
        expectedRevision,
        blocks: blocks as [SilanNoteBlockChanges[number], ...SilanNoteBlockChanges],
      },
    });
    if (result._tag === "Success") {
      abortRef.current = null;
      setMorphState(null);
      actions.close();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setMorphState((prev) =>
      prev
        ? {
            ...prev,
            status: "error",
            errorKind: silanRewriteErrorKind(squashAtomCommandFailure(result)),
          }
        : prev,
    );
  };

  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight;
  const barWidth = activeMorph ? Math.min(428, viewportWidth - 24) : 396;
  const estimatedHeight = activeMorph ? barHeight : 36;
  const placeBelow = state.anchor.top < estimatedHeight + 16;
  const clampedLeft = Math.max(12, Math.min(state.anchor.left, viewportWidth - barWidth - 12));
  const clampedTop = placeBelow
    ? Math.min(viewportHeight - estimatedHeight - 12, state.anchor.bottom + 8)
    : Math.max(12, state.anchor.top - (activeMorph ? 8 : estimatedHeight + 8));

  const snippet =
    selectedText.length > 52 ? `${selectedText.slice(0, 52).trimEnd()}…` : selectedText;
  const instructionDirty =
    activeMorph !== null && activeMorph.instruction.trim() !== activeMorph.appliedInstruction;
  const busy = activeMorph?.status === "loading" || activeMorph?.status === "applying";

  const node = (
    <div
      ref={barRef}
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
              disabled={activeMorph.status === "applying"}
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
                  if (instructionDirty || activeMorph.status === "error") {
                    regeneratePreview();
                  } else if (activeMorph.status === "ready") {
                    void commitReplacement();
                  }
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  dismiss();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden placeholder:text-muted-foreground"
            />
            <span className="shrink-0 text-xs text-primary">
              {activeMorph.status === "loading"
                ? gt("Rewriting", { $context: "silan notes selection rewrite status" })
                : activeMorph.status === "applying"
                  ? gt("Applying", { $context: "silan notes selection rewrite status" })
                  : instructionDirty
                    ? gt("Press ⏎", { $context: "silan notes selection rewrite hint" })
                    : gt("Ready", { $context: "silan notes selection rewrite status" })}
            </span>
          </div>

          <div
            data-testid="silan-selection-preview"
            className="rounded-lg bg-muted px-2.5 py-2 leading-5 text-foreground"
          >
            {activeMorph.status === "error" && activeMorph.errorKind ? (
              <div className="text-xs text-muted-foreground">
                {errorMessage(activeMorph.errorKind)}
              </div>
            ) : (
              <>
                {snippet ? (
                  <div className="truncate text-xs text-muted-foreground line-through">
                    {snippet}
                  </div>
                ) : null}
                {activeMorph.status === "loading" ? (
                  <div
                    data-testid="silan-selection-rewrite-loading"
                    className="mt-1 h-4 animate-pulse rounded-sm bg-silan-row"
                  />
                ) : (
                  <div className="mt-1 whitespace-pre-wrap text-foreground">
                    {activeMorph.preview}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <Button
              size="xs"
              variant="default"
              disabled={activeMorph.status !== "ready"}
              onClick={() => void commitReplacement()}
            >
              {gt("Replace ⏎", { $context: "silan notes selection bar" })}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (instructionDirty || activeMorph.status === "error") {
                  regeneratePreview();
                } else {
                  inputRef.current?.focus();
                  inputRef.current?.select();
                }
              }}
            >
              {gt("Refine", { $context: "silan notes selection bar" })}
            </Button>
            <InlineButton tone="muted" onClick={dismiss}>
              {gt("Discard Esc", { $context: "silan notes selection bar" })}
            </InlineButton>
            <InlineButton
              tone="default"
              className="ms-auto"
              onClick={() => {
                const promptText = `${activeMorph.instruction}\n\n${selectedText}`;
                abortRef.current?.abort();
                abortRef.current = null;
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
