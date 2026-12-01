import type { ChatAttachment, EnvironmentId, SilanReasoningEffort } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ImageIcon,
  RotateCcwIcon,
  SearchIcon,
  StarIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useAssetUrls } from "../../assets/assetUrls";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ModelVendorIcon } from "./ModelVendorIcon";
import {
  composerVisibleModelLimit,
  extractFileExtensionBadge,
  formatComposerFileSize,
  orderSilanComposerModels,
  resolveEffortRailIndex,
  resolveEffortRailRatio,
  resolveModelPickerActiveIndex,
  resolveSilanModelThinking,
  snapRatioToEffortLevel,
  stepEffortRailByKey,
  stepModelPickerIndex,
  type SilanComposerAttachmentItem,
  type SilanComposerEffortValue,
  type SilanComposerModelChoice,
  type SilanComposerOverrideScope,
  type SilanModelThinkingSpec,
} from "./silanComposerPill.logic";

export type SilanComposerPopoverKind = "model" | "effort" | null;

const NARROW_DRAWER_MEDIA_QUERY = "(max-width: 639px)";

function readViewportMetrics(): { readonly isNarrow: boolean; readonly height: number } {
  if (typeof window === "undefined") return { isNarrow: false, height: 900 };
  return {
    isNarrow: window.matchMedia(NARROW_DRAWER_MEDIA_QUERY).matches,
    height: window.innerHeight,
  };
}

function renderHighlightedModelName(label: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed) return label;
  const lowerLabel = label.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const idx = lowerLabel.indexOf(lowerQuery);
  if (idx < 0) return label;
  const end = idx + trimmed.length;
  return (
    <>
      {label.slice(0, idx)}
      <span data-silan-pop-hl="">{label.slice(idx, end)}</span>
      {label.slice(end)}
    </>
  );
}

function CapsuleMicroRail({
  ratio,
  isDefault,
  isOff,
}: {
  readonly ratio: number | null;
  readonly isDefault: boolean;
  readonly isOff: boolean;
}) {
  if (isDefault || ratio === null) {
    return (
      <svg
        width="22"
        height="10"
        viewBox="0 0 22 10"
        className="block shrink-0"
        aria-hidden="true"
        data-silan-micro-rail="default"
      >
        <rect
          x="1"
          y="3.5"
          width="20"
          height="3"
          rx="1.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          opacity="0.52"
        />
      </svg>
    );
  }
  if (isOff) {
    return (
      <svg
        width="22"
        height="10"
        viewBox="0 0 22 10"
        className="block shrink-0"
        aria-hidden="true"
        data-silan-micro-rail="off"
      >
        <rect x="1" y="3.5" width="20" height="3" rx="1.5" fill="var(--silan-micro-track)" />
        <circle cx="3.5" cy="5" r="2.2" fill="var(--muted-foreground)" opacity="0.78" />
      </svg>
    );
  }
  const fillWidth = Math.max(4, Math.round(20 * ratio));
  const cx = Math.min(19.5, Math.max(3.5, 1 + fillWidth));
  return (
    <svg
      width="22"
      height="10"
      viewBox="0 0 22 10"
      className="block shrink-0"
      aria-hidden="true"
      data-silan-micro-rail="active"
    >
      <rect x="1" y="3.5" width="20" height="3" rx="1.5" fill="var(--silan-micro-track)" />
      <rect x="1" y="3.5" width={fillWidth} height="3" rx="1.5" fill="var(--silan-cobalt)" />
      <circle cx={cx} cy="5" r="2.6" fill="var(--silan-cobalt)" />
    </svg>
  );
}

export function SilanAttachmentTray({
  items,
  onRemove,
  onRetry,
}: {
  readonly items: ReadonlyArray<SilanComposerAttachmentItem>;
  readonly onRemove: (id: string) => void;
  readonly onRetry: (id: string) => void;
}) {
  const gt = useGT();
  const [lightboxItem, setLightboxItem] = useState<SilanComposerAttachmentItem | null>(null);

  if (items.length === 0) return null;

  return (
    <>
      <div data-silan-att-tray="" role="list" aria-label={gt("Attachments")}>
        {items.map((item) => {
          if (item.kind === "image" && item.status !== "oversize" && item.status !== "failed") {
            return (
              <div key={item.id} role="listitem" data-silan-att-thumb="">
                {item.previewUrl ? (
                  <button
                    type="button"
                    data-silan-att-thumb-btn=""
                    aria-label={gt("Preview {name}", { name: item.name })}
                    onClick={() => setLightboxItem(item)}
                  >
                    <img src={item.previewUrl} alt={item.name} />
                  </button>
                ) : null}
                {item.status === "uploading" ? (
                  <div data-silan-att-scrim="">
                    <span data-silan-att-spin="" aria-hidden="true" />
                    <span data-silan-mono="">
                      {item.progressPercent !== undefined ? `${item.progressPercent}%` : "…"}
                    </span>
                  </div>
                ) : null}
                <button
                  type="button"
                  data-silan-att-thumb-rm=""
                  aria-label={
                    item.status === "uploading"
                      ? gt("Cancel upload for {name}", { name: item.name })
                      : gt("Remove {name}", { name: item.name })
                  }
                  onClick={() => onRemove(item.id)}
                >
                  <XIcon aria-hidden="true" className="size-2.5" strokeWidth={2.2} />
                </button>
              </div>
            );
          }

          const tone =
            item.status === "failed" ? "error" : item.status === "oversize" ? "warn" : undefined;

          const subtitle =
            item.status === "uploading"
              ? gt("Uploading {percent}% · {size}", {
                  percent: item.progressPercent ?? 0,
                  size: formatComposerFileSize(item.sizeBytes),
                })
              : item.status === "failed"
                ? item.errorReason === "totalImageLimit"
                  ? gt("Total images exceed 12 MB limit")
                  : item.errorReason === "imageCountLimit"
                    ? gt("Up to 8 images per message")
                    : item.errorReason === "unsupportedImageType"
                      ? gt("Unsupported image format")
                      : item.errorReason === "offline"
                        ? gt("This computer is offline")
                        : gt("Upload failed")
                : item.status === "oversize"
                  ? gt("{size} · Over {max} limit", {
                      size: formatComposerFileSize(item.sizeBytes),
                      max: formatComposerFileSize(item.maxBytes ?? 0),
                    })
                  : `${formatComposerFileSize(item.sizeBytes)} · ${item.extension}`;

          return (
            <div key={item.id} role="listitem" data-silan-att-doc="" data-tone={tone}>
              {item.status === "uploading" ? (
                <span data-silan-att-spin="" data-inline="true" aria-hidden="true" />
              ) : (
                <span data-silan-att-ext="" data-silan-mono="">
                  {item.status === "failed" ? (
                    <AlertCircleIcon aria-hidden="true" className="size-3.5" />
                  ) : item.status === "oversize" ? (
                    <AlertTriangleIcon aria-hidden="true" className="size-3.5" />
                  ) : (
                    item.extension
                  )}
                </span>
              )}
              <div className="min-w-0">
                <div className="max-w-44 truncate text-xs font-medium">{item.name}</div>
                <div
                  data-silan-mono={
                    item.status === "ready" || item.status === "uploading" ? "" : undefined
                  }
                  className={tone ? "text-2xs" : "text-2xs text-muted-foreground"}
                >
                  {subtitle}
                </div>
              </div>
              {item.status === "failed" && item.file ? (
                <button type="button" data-silan-txt-act="" onClick={() => onRetry(item.id)}>
                  {gt("Retry")}
                </button>
              ) : null}
              <button
                type="button"
                data-silan-att-rm=""
                aria-label={
                  item.status === "uploading"
                    ? gt("Cancel upload for {name}", { name: item.name })
                    : gt("Remove {name}", { name: item.name })
                }
                onClick={() => onRemove(item.id)}
              >
                <XIcon aria-hidden="true" className="size-3" strokeWidth={2} />
              </button>
            </div>
          );
        })}
      </div>

      <Dialog open={lightboxItem !== null} onOpenChange={(open) => !open && setLightboxItem(null)}>
        <DialogPopup className="max-w-2xl">
          <DialogTitle className="sr-only">{lightboxItem?.name ?? gt("Image preview")}</DialogTitle>
          {lightboxItem?.previewUrl ? (
            <div className="flex flex-col gap-2 p-3">
              <img
                src={lightboxItem.previewUrl}
                alt={lightboxItem.name}
                className="max-h-96 w-full rounded-lg object-contain"
              />
              <div className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                <span className="truncate">{lightboxItem.name}</span>
                <span data-silan-mono="">{formatComposerFileSize(lightboxItem.sizeBytes)}</span>
              </div>
            </div>
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function SilanMessageAttachments({
  environmentId,
  attachments,
}: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}) {
  const gt = useGT();
  const [lightbox, setLightbox] = useState<{
    readonly url: string;
    readonly name: string;
    readonly sizeBytes: number;
  } | null>(null);
  const imageAttachments = attachments.filter((item) => item.type === "image");
  const imageUrls = useAssetUrls(
    environmentId,
    imageAttachments.map((item) => ({ _tag: "attachment" as const, attachmentId: item.id })),
  );
  const urlById = new Map<string, string>();
  imageAttachments.forEach((item, index) => {
    const url = imageUrls[index];
    if (url) urlById.set(item.id, url);
  });

  if (attachments.length === 0) return null;

  return (
    <>
      <div
        className="flex flex-wrap justify-end gap-1.5"
        role="list"
        aria-label={gt("Attachments")}
      >
        {attachments.map((attachment) => {
          if (attachment.type === "image") {
            const url = urlById.get(attachment.id);
            if (url) {
              return (
                <button
                  key={attachment.id}
                  type="button"
                  role="listitem"
                  aria-label={gt("Preview {name}", { name: attachment.name })}
                  onClick={() =>
                    setLightbox({
                      url,
                      name: attachment.name,
                      sizeBytes: attachment.sizeBytes,
                    })
                  }
                  className="size-18 cursor-pointer overflow-hidden rounded-xl bg-silan-mist ring-1 ring-border ring-inset transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <img
                    src={url}
                    alt={attachment.name}
                    className="size-full object-cover"
                    loading="lazy"
                  />
                </button>
              );
            }
            return (
              <div
                key={attachment.id}
                role="listitem"
                className="inline-flex h-10 max-w-52 items-center gap-2 rounded-xl bg-silan-mist px-2.5 text-xs text-muted-foreground ring-1 ring-border ring-inset"
              >
                <ImageIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{attachment.name}</span>
              </div>
            );
          }

          const ext = extractFileExtensionBadge(attachment.name);
          return (
            <div
              key={attachment.id}
              role="listitem"
              className="inline-flex h-12 max-w-60 items-center gap-2 rounded-xl bg-silan-mist px-2.5 text-xs text-foreground ring-1 ring-border ring-inset"
            >
              <span
                data-silan-mono=""
                className="inline-grid h-7 min-w-7 shrink-0 place-items-center rounded-md bg-background px-1 text-3xs font-medium text-muted-foreground ring-1 ring-border ring-inset"
              >
                {ext}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium">{attachment.name}</span>
                <span data-silan-mono="" className="block text-2xs text-muted-foreground">
                  {formatComposerFileSize(attachment.sizeBytes)} · {ext}
                </span>
              </span>
            </div>
          );
        })}
      </div>

      <Dialog open={lightbox !== null} onOpenChange={(open) => !open && setLightbox(null)}>
        <DialogPopup className="max-w-2xl">
          <DialogTitle className="sr-only">{lightbox?.name ?? gt("Image preview")}</DialogTitle>
          {lightbox ? (
            <div className="flex flex-col gap-2 p-3">
              <img
                src={lightbox.url}
                alt={lightbox.name}
                className="max-h-96 w-full rounded-lg object-contain"
              />
              <div className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                <span className="truncate">{lightbox.name}</span>
                <span data-silan-mono="">{formatComposerFileSize(lightbox.sizeBytes)}</span>
              </div>
            </div>
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function SilanNonVisionGuardBar({
  modelLabel,
  imageCount,
  fallbackVisionModel,
  onSwitchModel,
  onRemoveImages,
}: {
  readonly modelLabel: string;
  readonly imageCount: number;
  readonly fallbackVisionModel: SilanComposerModelChoice | null;
  readonly onSwitchModel: (modelId: string) => void;
  readonly onRemoveImages: () => void;
}) {
  const gt = useGT();
  if (imageCount <= 0) return null;

  return (
    <div data-silan-guard-bar="" role="status">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <AlertTriangleIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span>
          {gt(
            "{model} doesn't support images, so {count, plural, one {# image} other {# images}} will be skipped.",
            { model: modelLabel, count: imageCount },
          )}
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-2.5">
        {fallbackVisionModel ? (
          <button
            type="button"
            data-silan-txt-act=""
            onClick={() => onSwitchModel(fallbackVisionModel.id)}
          >
            {gt("Switch to {model}", { model: fallbackVisionModel.label })}
          </button>
        ) : null}
        <button type="button" data-silan-txt-act="" data-tone="muted" onClick={onRemoveImages}>
          {gt("Remove images")}
        </button>
      </span>
    </div>
  );
}

export function SilanComposerModelEffortPills({
  choices,
  activeModelId,
  activeModelLabel,
  supportedEfforts,
  thinking,
  activeEffort,
  favoriteModelIds = [],
  recentModelIds = [],
  canToggleFavorite = false,
  openPopover,
  onOpenPopoverChange,
  onSelectModel,
  onSelectEffort,
  onToggleFavorite,
}: {
  readonly expanded?: boolean;
  readonly choices: ReadonlyArray<SilanComposerModelChoice>;
  readonly activeModelId: string;
  readonly activeModelLabel: string;
  readonly modelIsOnce?: boolean;
  readonly supportedEfforts: ReadonlyArray<SilanReasoningEffort>;
  readonly thinking?: SilanModelThinkingSpec;
  readonly activeEffort: SilanComposerEffortValue;
  readonly effortIsOnce?: boolean;
  readonly defaultEffort?: SilanReasoningEffort | null;
  readonly favoriteModelIds?: ReadonlyArray<string>;
  readonly recentModelIds?: ReadonlyArray<string>;
  readonly canToggleFavorite?: boolean;
  readonly openPopover: SilanComposerPopoverKind;
  readonly onOpenPopoverChange: (next: SilanComposerPopoverKind) => void;
  readonly onSelectModel: (modelId: string, scope: SilanComposerOverrideScope) => void;
  readonly onSelectEffort: (
    effort: SilanComposerEffortValue,
    scope: SilanComposerOverrideScope,
  ) => void;
  readonly onToggleFavorite?: (modelId: string) => void;
}) {
  const gt = useGT();
  const listboxId = useId();
  const [scope, setScope] = useState<SilanComposerOverrideScope>("topic");
  const [query, setQuery] = useState("");
  const [highlightedModelId, setHighlightedModelId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [viewport, setViewport] = useState(readViewportMetrics);

  const capsuleRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const railHitRef = useRef<HTMLDivElement | null>(null);
  const railTrackRef = useRef<HTMLDivElement | null>(null);

  const isOpen = openPopover !== null;
  const resolvedThinking = thinking ?? resolveSilanModelThinking(activeModelId);
  const levels = supportedEfforts;
  const hasThinking = levels.length > 0;
  const isBinary = hasThinking && (resolvedThinking.kind === "binary" || levels.length === 2);

  const effortLabel = (effort: SilanReasoningEffort): string => {
    switch (effort) {
      case "none":
        return isBinary ? gt("Off", { $context: "composer binary thinking" }) : gt("None");
      case "minimal":
        return gt("Minimal");
      case "low":
        return gt("Low");
      case "medium":
        return gt("Medium");
      case "high":
        return isBinary ? gt("On", { $context: "composer binary thinking" }) : gt("High");
      case "xhigh":
        return gt("Extra high");
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to window resize for 390 drawer & 780px row cap
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewport(readViewportMetrics());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismiss popover on outside pointer or Escape key
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || capsuleRef.current?.contains(target)) {
        return;
      }
      onOpenPopoverChange(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenPopoverChange(null);
        capsuleRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen, onOpenPopoverChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- move DOM focus into search or rail when popover opens
  useEffect(() => {
    if (!isOpen) return;
    if (openPopover === "effort" && railHitRef.current) {
      railHitRef.current.focus();
      return;
    }
    if (!viewport.isNarrow && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [isOpen, openPopover, viewport.isNarrow]);

  const handleOpenToggle = () => {
    if (isOpen) {
      onOpenPopoverChange(null);
    } else {
      setQuery("");
      setHighlightedModelId(null);
      onOpenPopoverChange("model");
    }
  };

  const favoriteSet = new Set(favoriteModelIds);
  const maxVisible = composerVisibleModelLimit(viewport.height);
  const orderedModels = orderSilanComposerModels({
    choices,
    favoriteIds: favoriteModelIds,
    recentIds: recentModelIds,
    activeModelId,
    query,
    maxVisible,
  });
  const activeRowIndex = resolveModelPickerActiveIndex({
    items: orderedModels.items,
    activeId: highlightedModelId,
    selectedModelId: activeModelId,
    isSearching: orderedModels.isSearching,
  });
  const activeOptionId = activeRowIndex >= 0 ? `${listboxId}-opt-${activeRowIndex}` : undefined;

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const stepped = stepModelPickerIndex(activeRowIndex, orderedModels.items.length, event.key);
    if (stepped !== null) {
      event.preventDefault();
      const targetChoice = orderedModels.items[stepped];
      if (!targetChoice) return;
      setHighlightedModelId(targetChoice.id);
      rowRefs.current.get(targetChoice.id)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      const targetChoice = activeRowIndex >= 0 ? orderedModels.items[activeRowIndex] : undefined;
      if (!targetChoice) return;
      event.preventDefault();
      onSelectModel(targetChoice.id, scope);
      onOpenPopoverChange(null);
    }
  };

  const railIndex = resolveEffortRailIndex(levels, activeEffort);
  const railRatio = resolveEffortRailRatio(levels, activeEffort);
  const isDefaultEffort = activeEffort === "default" || railIndex < 0;
  const isOffEffort = !isDefaultEffort && activeEffort === "none";
  const pct = isDefaultEffort || railRatio === null ? 0 : railRatio * 100;
  const activeDepthWord = isDefaultEffort
    ? gt("Model default")
    : effortLabel(activeEffort as SilanReasoningEffort);

  const selectEffortAtClientX = (clientX: number) => {
    const track = railTrackRef.current;
    if (!track || levels.length === 0) return;
    const rect = track.getBoundingClientRect();
    const ratio = (clientX - rect.left) / Math.max(1, rect.width);
    const snapped = snapRatioToEffortLevel(levels, ratio);
    if (snapped && snapped !== activeEffort) {
      onSelectEffort(snapped, scope);
    }
  };

  const handleRailPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not carry a capturable pointerId.
    }
    selectEffortAtClientX(event.clientX);
  };

  const handleRailPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    selectEffortAtClientX(event.clientX);
  };

  const handleRailPointerEnd = () => {
    setDragging(false);
  };

  const handleRailKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const next = stepEffortRailByKey(levels, activeEffort, event.key);
    if (next === null) return;
    event.preventDefault();
    if (next !== activeEffort) {
      onSelectEffort(next, scope);
    }
  };

  if (!activeModelLabel) return null;

  const isDarkDocument =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark");

  const popoverBody = (
    <div
      ref={popoverRef}
      data-silan-model-popover=""
      data-surface={viewport.isNarrow ? "drawer" : "popover"}
      role="dialog"
      aria-label={gt("Model and thinking depth")}
    >
      {viewport.isNarrow ? <div data-silan-drawer-handle="" aria-hidden="true" /> : null}

      {/* 0. Apply scope at top so users choose "This topic" vs "This turn" before picking a model */}
      <div data-silan-pop-scope-bar="">
        <span data-silan-pop-scope-label="">{gt("Apply to")}</span>
        <div data-silan-scope-seg="" role="group" aria-label={gt("Apply scope")}>
          <button
            type="button"
            data-silan-scope-btn=""
            data-active={scope === "topic" ? "true" : undefined}
            aria-pressed={scope === "topic"}
            onClick={() => setScope("topic")}
          >
            {gt("This topic")}
          </button>
          <button
            type="button"
            data-silan-scope-btn=""
            data-active={scope === "once" ? "true" : undefined}
            aria-pressed={scope === "once"}
            onClick={() => setScope("once")}
          >
            {gt("This turn")}
          </button>
        </div>
      </div>

      {/* 1. Lightweight borderless search across all configured models */}
      <div data-silan-pop-search="">
        <SearchIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <input
          ref={searchInputRef}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          data-silan-pop-search-input=""
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlightedModelId(null);
          }}
          onKeyDown={handleSearchKeyDown}
          placeholder={gt("Search models")}
          aria-label={gt("Search models")}
          autoComplete="off"
          spellCheck={false}
        />
        {query.length > 0 ? (
          <button
            type="button"
            data-silan-pop-search-clear=""
            aria-label={gt("Clear search")}
            onClick={() => {
              setQuery("");
              setHighlightedModelId(null);
              searchInputRef.current?.focus();
            }}
          >
            <XIcon aria-hidden="true" className="size-3" />
          </button>
        ) : null}
      </div>

      {/* 2. Favorites first, then MRU */}
      <div id={listboxId} data-silan-pop-list="" role="listbox" aria-label={gt("Models")}>
        {orderedModels.items.length === 0 ? (
          <div data-silan-pop-empty="">{gt("No matching models")}</div>
        ) : (
          orderedModels.items.map((choice, index) => {
            const selected = choice.id === activeModelId;
            const active = index === activeRowIndex;
            const starred = favoriteSet.has(choice.id);
            return (
              <div
                key={choice.id}
                ref={(node) => {
                  if (node) {
                    rowRefs.current.set(choice.id, node);
                  } else {
                    rowRefs.current.delete(choice.id);
                  }
                }}
                data-silan-pop-row=""
                data-selected={selected ? "true" : undefined}
                data-active={active ? "true" : undefined}
                onMouseEnter={() => setHighlightedModelId(choice.id)}
              >
                <button
                  id={`${listboxId}-opt-${index}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-silan-pop-row-btn=""
                  onClick={() => {
                    onSelectModel(choice.id, scope);
                    onOpenPopoverChange(null);
                  }}
                >
                  <ModelVendorIcon modelId={choice.id} className="size-3.5 shrink-0" />
                  <span data-silan-pop-row-name="" data-silan-mono="">
                    {renderHighlightedModelName(choice.label, query)}
                  </span>
                </button>
                {canToggleFavorite && onToggleFavorite ? (
                  <button
                    type="button"
                    data-silan-pop-star=""
                    data-starred={starred ? "true" : undefined}
                    aria-label={
                      starred
                        ? gt("Unfavorite {model}", { model: choice.label })
                        : gt("Favorite {model}", { model: choice.label })
                    }
                    aria-pressed={starred}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleFavorite(choice.id);
                    }}
                  >
                    <StarIcon
                      aria-hidden="true"
                      className="size-3.5"
                      fill={starred ? "currentColor" : "none"}
                    />
                  </button>
                ) : null}
                <span data-silan-pop-chk="" aria-hidden="true">
                  {selected ? <CheckIcon className="size-3.5" strokeWidth={2} /> : null}
                </span>
              </div>
            );
          })
        )}
      </div>

      {/* 3. ② Label-less Precision Rail / Binary Switch / Hidden for non-thinking */}
      {hasThinking ? (
        isBinary ? (
          <div data-silan-rail-sec="" data-kind="binary">
            <span data-silan-rail-lbl="">
              {gt("Thinking", { $context: "composer binary thinking" })}
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                data-silan-rail-reset=""
                aria-pressed={isDefaultEffort}
                onClick={() => onSelectEffort("default", scope)}
              >
                <RotateCcwIcon aria-hidden="true" className="size-2.5" strokeWidth={2} />
                <span>{gt("Default")}</span>
              </button>
              <div
                data-silan-binary-switch=""
                role="group"
                aria-label={gt("Thinking", { $context: "composer binary thinking" })}
              >
                <button
                  type="button"
                  data-silan-binary-btn=""
                  data-active={activeEffort === "none" ? "true" : undefined}
                  aria-pressed={activeEffort === "none"}
                  onClick={() => onSelectEffort("none", scope)}
                >
                  {gt("Off", { $context: "composer binary thinking" })}
                </button>
                <button
                  type="button"
                  data-silan-binary-btn=""
                  data-active={
                    activeEffort !== "none" && activeEffort !== "default" ? "true" : undefined
                  }
                  aria-pressed={activeEffort !== "none" && activeEffort !== "default"}
                  onClick={() => onSelectEffort(levels[levels.length - 1] ?? "high", scope)}
                >
                  {gt("On", { $context: "composer binary thinking" })}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div data-silan-rail-sec="" data-kind="rail">
            <div data-silan-rail-hd="">
              <div data-silan-rail-hd-left="">
                <span data-silan-rail-lbl="">{gt("Thinking depth")}</span>
                <span
                  data-silan-rail-word=""
                  data-state={isDefaultEffort ? "default" : isOffEffort ? "off" : "active"}
                >
                  {activeDepthWord}
                </span>
              </div>
              <button
                type="button"
                data-silan-rail-reset=""
                aria-pressed={isDefaultEffort}
                onClick={() => onSelectEffort("default", scope)}
              >
                <RotateCcwIcon aria-hidden="true" className="size-2.5" strokeWidth={2} />
                <span>{gt("Default")}</span>
              </button>
            </div>
            <div
              ref={railHitRef}
              data-silan-rail-hit=""
              data-dragging={dragging ? "true" : undefined}
              role="slider"
              tabIndex={0}
              aria-label={gt("Thinking depth")}
              aria-valuemin={0}
              aria-valuemax={Math.max(0, levels.length - 1)}
              aria-valuenow={railIndex}
              aria-valuetext={activeDepthWord}
              onPointerDown={handleRailPointerDown}
              onPointerMove={handleRailPointerMove}
              onPointerUp={handleRailPointerEnd}
              onPointerCancel={handleRailPointerEnd}
              onLostPointerCapture={handleRailPointerEnd}
              onKeyDown={handleRailKeyDown}
            >
              <div ref={railTrackRef} data-silan-rail-track="">
                <div
                  data-silan-rail-fill=""
                  style={{ width: `${isDefaultEffort || isOffEffort ? 0 : pct}%` }}
                />
                <div data-silan-rail-notches="">
                  {levels.map((level, index) => (
                    <span
                      key={level}
                      data-silan-rail-notch=""
                      data-active={
                        !isDefaultEffort && !isOffEffort && index <= railIndex ? "true" : undefined
                      }
                    />
                  ))}
                </div>
                <div
                  data-silan-rail-knob=""
                  data-state={isDefaultEffort ? "default" : isOffEffort ? "off" : "active"}
                  style={{ left: `${pct}%` }}
                >
                  {dragging && !isDefaultEffort ? (
                    <span data-silan-rail-bubble="">{activeDepthWord}</span>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        )
      ) : null}

      {/* 4. Slim Footer: Manage models */}
      <div data-silan-pop-foot="">
        <Link
          to="/settings/silan-model"
          data-silan-pop-manage=""
          onClick={() => onOpenPopoverChange(null)}
        >
          <span>{gt("Manage models")}</span>
          <ArrowUpRightIcon aria-hidden="true" className="size-3" />
        </Link>
      </div>
    </div>
  );

  return (
    <>
      <button
        ref={capsuleRef}
        type="button"
        data-silan-model-capsule=""
        data-open={isOpen ? "true" : undefined}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={
          hasThinking
            ? gt("Model {model}, thinking depth {depth}", {
                model: activeModelLabel,
                depth: activeDepthWord,
              })
            : gt("Model {model}", { model: activeModelLabel })
        }
        onClick={handleOpenToggle}
      >
        <ModelVendorIcon modelId={activeModelId} className="size-3.5 shrink-0" />
        <span data-silan-model-capsule-name="">{activeModelLabel}</span>
        {hasThinking ? (
          <>
            <span data-silan-model-capsule-sep="" aria-hidden="true" />
            <CapsuleMicroRail ratio={railRatio} isDefault={isDefaultEffort} isOff={isOffEffort} />
            {!isDefaultEffort ? (
              <span data-silan-model-capsule-word="" data-tone={isOffEffort ? "muted" : undefined}>
                {activeDepthWord}
              </span>
            ) : null}
          </>
        ) : null}
      </button>

      {isOpen
        ? viewport.isNarrow && typeof document !== "undefined"
          ? createPortal(
              <div
                data-silan-composer-drawer-root=""
                className={isDarkDocument ? "dark" : undefined}
              >
                <div
                  data-silan-drawer-scrim=""
                  aria-hidden="true"
                  onClick={() => onOpenPopoverChange(null)}
                />
                {popoverBody}
              </div>,
              document.body,
            )
          : popoverBody
        : null}
    </>
  );
}
