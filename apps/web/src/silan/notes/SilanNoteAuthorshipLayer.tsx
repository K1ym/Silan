import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { InlineButton } from "../../components/ui/button";
import type { SilanNoteBlockAuthorship } from "./silanNotes.logic";

function formatAuthorshipTimestamp(iso: string | undefined, gt: ReturnType<typeof useGT>): string {
  if (!iso) return gt("Recently", { $context: "silan note authorship time" });
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const hh = String(parsed.getHours()).padStart(2, "0");
  const mm = String(parsed.getMinutes()).padStart(2, "0");
  const now = new Date();
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();
  if (sameDay) {
    return gt("Today {time}", {
      time: `${hh}:${mm}`,
      $context: "silan note authorship today time",
    });
  }
  return `${formatShortSilanMonthDay(iso)} ${hh}:${mm}`;
}

export function SilanNoteAuthorshipLayer({
  viewportRef,
  authorshipByBlockId,
  activeReviewBlockId,
  sourceTopicTitle,
  onClearActiveReviewBlock,
  onKeepBlock,
  onRevertBlock,
  onOpenSourceTopic,
}: {
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly authorshipByBlockId: ReadonlyMap<string, SilanNoteBlockAuthorship>;
  readonly activeReviewBlockId: string | null;
  readonly sourceTopicTitle?: string | null;
  readonly onClearActiveReviewBlock?: () => void;
  readonly onKeepBlock: (blockId: string, revision: number) => void;
  readonly onRevertBlock: (blockId: string) => void;
  readonly onOpenSourceTopic?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [cardAnchor, setCardAnchor] = useState<{
    readonly blockId: string;
    readonly top: number;
    readonly left: number;
  } | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Stamp `data-silan-author` and `data-silan-author-badge` onto rendered `.block[data-block-id]` nodes
  // without touching `BlockRow` memoization inside `@t3tools/notes`.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize authorship markers onto contenteditable DOM blocks.
  useLayoutEffect(() => {
    const root = viewportRef.current;
    if (!root) return;
    const nodes = root.querySelectorAll<HTMLElement>(".block[data-block-id]");
    for (const node of nodes) {
      const id = node.dataset.blockId;
      const info = id ? authorshipByBlockId.get(id) : undefined;
      const editable = node.querySelector<HTMLElement>(".block__editable");
      if (info?.kind === "silan" && info.unreviewed) {
        node.setAttribute("data-silan-author", "silan");
        node.removeAttribute("data-silan-author-badge");
        editable?.removeAttribute("data-silan-author-badge");
      } else if (info?.kind === "bot") {
        node.setAttribute("data-silan-author", "bot");
        const timeText = formatAuthorshipTimestamp(info.updatedAt, gt);
        const badgeText = info.botName
          ? gt("{bot} · {time}", {
              bot: info.botName,
              time: timeText,
              $context: "silan note bot authorship badge",
            })
          : timeText;
        node.setAttribute("data-silan-author-badge", badgeText);
        editable?.setAttribute("data-silan-author-badge", badgeText);
      } else {
        node.removeAttribute("data-silan-author");
        node.removeAttribute("data-silan-author-badge");
        editable?.removeAttribute("data-silan-author-badge");
      }
    }
  }, [authorshipByBlockId, gt, viewportRef]);

  const effectiveBlockId = hoveredBlockId ?? activeReviewBlockId;
  const activeInfo = effectiveBlockId ? authorshipByBlockId.get(effectiveBlockId) : undefined;
  const showPopover = Boolean(activeInfo && activeInfo.kind === "silan" && activeInfo.unreviewed);
  const cardRect =
    showPopover && effectiveBlockId && cardAnchor?.blockId === effectiveBlockId ? cardAnchor : null;

  // Track hovered `[data-silan-author="silan"]` blocks inside the note viewport.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Delegate hover events across dynamic block nodes.
  useEffect(() => {
    const root = viewportRef.current;
    if (!root) return;

    const handlePointerMove = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const silanBlock = target.closest<HTMLElement>('.block[data-silan-author="silan"]');
      if (silanBlock && root.contains(silanBlock)) {
        clearTimeout(hideTimerRef.current);
        const blockId = silanBlock.dataset.blockId ?? null;
        setHoveredBlockId(blockId);
      } else {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => {
          setHoveredBlockId(null);
        }, 160);
      }
    };

    const handlePointerLeave = () => {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = setTimeout(() => {
        setHoveredBlockId(null);
      }, 160);
    };

    root.addEventListener("pointermove", handlePointerMove);
    root.addEventListener("pointerleave", handlePointerLeave);
    return () => {
      clearTimeout(hideTimerRef.current);
      root.removeEventListener("pointermove", handlePointerMove);
      root.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, [viewportRef]);

  // Dismiss pinned review authorship card on outside pointerdown, Escape, or non-empty text selection.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss floating authorship card when user selects text or clicks elsewhere.
  useEffect(() => {
    if (!showPopover) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (
        target.closest('[data-testid="silan-note-authorship-card"]') ||
        target.closest('[data-testid="silan-notes-review-pill"]')
      ) {
        return;
      }
      setHoveredBlockId(null);
      onClearActiveReviewBlock?.();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHoveredBlockId(null);
        onClearActiveReviewBlock?.();
      }
    };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) {
        setHoveredBlockId(null);
        onClearActiveReviewBlock?.();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [onClearActiveReviewBlock, showPopover]);

  // Measure target block position for the floating authorship card.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reposition authorship popover on scroll/resize.
  useEffect(() => {
    if (!showPopover || !effectiveBlockId) return;
    const root = viewportRef.current;
    if (!root) return;

    let frame = 0;
    const updateRect = () => {
      frame = 0;
      const el = root.querySelector<HTMLElement>(
        `.block[data-block-id="${CSS.escape(effectiveBlockId)}"]`,
      );
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const cardWidth = 280;
      const preferredLeft = Math.min(vw - cardWidth - 16, Math.max(16, rect.right - cardWidth));
      const preferredTop =
        rect.bottom + 124 > vh ? Math.max(16, rect.top - 108) : Math.max(16, rect.bottom + 6);
      setCardAnchor({ blockId: effectiveBlockId, top: preferredTop, left: preferredLeft });
    };

    const scheduleRect = () => {
      if (!frame) frame = window.requestAnimationFrame(updateRect);
    };

    scheduleRect();
    root.addEventListener("scroll", scheduleRect, { passive: true });
    window.addEventListener("resize", scheduleRect);
    return () => {
      root.removeEventListener("scroll", scheduleRect);
      window.removeEventListener("resize", scheduleRect);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [effectiveBlockId, showPopover, viewportRef]);

  if (!showPopover || !activeInfo || !cardRect || typeof document === "undefined") {
    return null;
  }

  const timeLabel = formatAuthorshipTimestamp(activeInfo.updatedAt, gt);

  return createPortal(
    <div
      role="region"
      aria-label={gt("Silan section authorship", { $context: "silan note authorship card" })}
      data-testid="silan-note-authorship-card"
      style={{
        position: "fixed",
        top: `${cardRect.top}px`,
        left: `${cardRect.left}px`,
        width: "280px",
        zIndex: 55,
      }}
      onPointerEnter={() => clearTimeout(hideTimerRef.current)}
      onPointerLeave={() => {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => {
          setHoveredBlockId(null);
        }, 140);
      }}
      className="rounded-xl bg-popover px-3.5 py-2.5 text-xs leading-4.5 text-popover-foreground shadow-silan-overlay"
    >
      <div className="font-medium text-foreground">
        {gt("Written by Silan · {time}", {
          time: timeLabel,
          $context: "silan note authorship card header",
        })}
      </div>
      <div className="mt-1 text-muted-foreground">
        {sourceTopicTitle
          ? gt('From "{topic}". Editing this section clears the marker.', {
              topic: sourceTopicTitle,
              $context: "silan note authorship card body with topic",
            })
          : gt("Editing this section clears the marker.", {
              $context: "silan note authorship card body",
            })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <InlineButton
          tone="default"
          onClick={() => {
            onKeepBlock(activeInfo.blockId, activeInfo.revision);
            setHoveredBlockId(null);
            onClearActiveReviewBlock?.();
          }}
        >
          {gt("Keep", { $context: "silan note authorship keep" })}
        </InlineButton>
        <InlineButton
          tone="muted"
          onClick={() => {
            onRevertBlock(activeInfo.blockId);
            setHoveredBlockId(null);
            onClearActiveReviewBlock?.();
          }}
        >
          {gt("Revert section", { $context: "silan note authorship revert" })}
        </InlineButton>
        {onOpenSourceTopic ? (
          <InlineButton
            tone="muted"
            onClick={() => {
              setHoveredBlockId(null);
              onClearActiveReviewBlock?.();
              onOpenSourceTopic();
            }}
          >
            {gt("Open topic", { $context: "silan note authorship open topic" })}
          </InlineButton>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
