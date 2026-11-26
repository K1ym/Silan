import type { ChatAttachment, EnvironmentId, SilanReasoningEffort } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  ImageIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ModelVendorIcon } from "./ModelVendorIcon";
import {
  extractFileExtensionBadge,
  formatComposerFileSize,
  type SilanComposerAttachmentItem,
  type SilanComposerEffortValue,
  type SilanComposerModelChoice,
  type SilanComposerOverrideScope,
} from "./silanComposerPill.logic";

export type SilanComposerPopoverKind = "model" | "effort" | null;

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
  expanded,
  choices,
  activeModelId,
  activeModelLabel,
  modelIsOnce,
  supportedEfforts,
  activeEffort,
  effortIsOnce,
  defaultEffort,
  openPopover,
  onOpenPopoverChange,
  onSelectModel,
  onSelectEffort,
}: {
  readonly expanded: boolean;
  readonly choices: ReadonlyArray<SilanComposerModelChoice>;
  readonly activeModelId: string;
  readonly activeModelLabel: string;
  readonly modelIsOnce: boolean;
  readonly supportedEfforts: ReadonlyArray<SilanReasoningEffort>;
  readonly activeEffort: SilanComposerEffortValue;
  readonly effortIsOnce: boolean;
  readonly defaultEffort: SilanReasoningEffort | null;
  readonly openPopover: SilanComposerPopoverKind;
  readonly onOpenPopoverChange: (next: SilanComposerPopoverKind) => void;
  readonly onSelectModel: (modelId: string, scope: SilanComposerOverrideScope) => void;
  readonly onSelectEffort: (
    effort: SilanComposerEffortValue,
    scope: SilanComposerOverrideScope,
  ) => void;
}) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement>(null);
  const [modelScope, setModelScope] = useState<SilanComposerOverrideScope>("topic");
  const [effortScope, setEffortScope] = useState<SilanComposerOverrideScope>("topic");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window pointer/Escape events while popover is open
  useEffect(() => {
    if (openPopover === null) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        onOpenPopoverChange(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenPopoverChange(null);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openPopover, onOpenPopoverChange]);

  const effortShortLabels: Record<SilanReasoningEffort, string> = {
    none: gt("Off", { $context: "silan thinking effort" }),
    minimal: gt("Minimal", { $context: "silan thinking effort" }),
    low: gt("Low", { $context: "silan thinking effort" }),
    medium: gt("Medium", { $context: "silan thinking effort" }),
    high: gt("High", { $context: "silan thinking effort" }),
    xhigh: gt("Max", { $context: "silan thinking effort" }),
  };

  const effortDescriptions: Record<SilanReasoningEffort, string> = {
    none: gt("Direct reply"),
    minimal: gt("Brief check"),
    low: gt("Quick reasoning"),
    medium: gt("Balanced depth and speed"),
    high: gt("Deep reasoning"),
    xhigh: gt("Maximum reasoning"),
  };

  const effectiveDefaultEffortLabel = defaultEffort ? effortShortLabels[defaultEffort] : null;
  const displayedEffortShort =
    activeEffort === "default"
      ? (effectiveDefaultEffortLabel ?? gt("Default", { $context: "silan thinking effort" }))
      : effortShortLabels[activeEffort];
  const effortPillText = expanded
    ? gt("Thinking: {level}", { level: displayedEffortShort })
    : displayedEffortShort;

  if (!activeModelLabel && choices.length === 0) return null;

  return (
    <div ref={containerRef} className="relative inline-flex items-center gap-1.5">
      {/* Model pill (⌘⇧M) */}
      <button
        type="button"
        data-silan-pill-chip=""
        data-variant="model"
        data-open={openPopover === "model" ? "true" : undefined}
        aria-haspopup="menu"
        aria-expanded={openPopover === "model"}
        aria-label={gt("Her chat model")}
        onClick={() => onOpenPopoverChange(openPopover === "model" ? null : "model")}
      >
        <ModelVendorIcon modelId={activeModelId} className="size-3.5" />
        <span className="max-w-36 truncate">{activeModelLabel}</span>
        {modelIsOnce ? <span data-silan-once-tag="">{gt("Once")}</span> : null}
        <ChevronDownIcon aria-hidden="true" className="size-3 opacity-75" strokeWidth={1.75} />
      </button>

      {/* Effort pill (⌘⇧E) — completely hidden when active model lacks thinking capability */}
      {supportedEfforts.length > 0 ? (
        <button
          type="button"
          data-silan-pill-chip=""
          data-open={openPopover === "effort" ? "true" : undefined}
          aria-haspopup="menu"
          aria-expanded={openPopover === "effort"}
          aria-label={gt("Thinking effort")}
          onClick={() => onOpenPopoverChange(openPopover === "effort" ? null : "effort")}
        >
          <span>{effortPillText}</span>
          {effortIsOnce ? <span data-silan-once-tag="">{gt("Once")}</span> : null}
          <ChevronDownIcon aria-hidden="true" className="size-3 opacity-75" strokeWidth={1.75} />
        </button>
      ) : null}

      {/* Model Popover */}
      {openPopover === "model" ? (
        <div role="menu" aria-label={gt("Her chat model")} data-silan-pill-popover="">
          <div data-silan-pop-hd="">
            <span>{gt("Her chat model")}</span>
            <span data-silan-mono="">⌘⇧M</span>
          </div>
          <div data-silan-pop-list="">
            {choices.map((choice) => {
              const selected = choice.id === activeModelId;
              return (
                <button
                  key={choice.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-silan-pop-item=""
                  data-selected={selected ? "true" : undefined}
                  onClick={() => {
                    onSelectModel(choice.id, modelScope);
                    onOpenPopoverChange(null);
                  }}
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <ModelVendorIcon modelId={choice.id} className="size-3.5" />
                    <span className="min-w-0 truncate">{choice.label}</span>
                  </span>
                  <span data-silan-pop-meta="">
                    {choice.capabilities.vision ? (
                      <EyeIcon aria-label={gt("Vision")} className="size-3" strokeWidth={1.6} />
                    ) : null}
                    {choice.capabilities.thinking ? (
                      <SunIcon aria-label={gt("Thinking")} className="size-3" strokeWidth={1.6} />
                    ) : null}
                    {!choice.capabilities.vision && !choice.capabilities.thinking ? (
                      <span>{gt("Text only")}</span>
                    ) : !choice.capabilities.thinking ? (
                      <span>{gt("No thinking")}</span>
                    ) : null}
                    {selected ? (
                      <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={2} />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          <div data-silan-pop-sep="" />
          <div data-silan-scope-row="">
            <span>{gt("Applies to")}</span>
            <span data-silan-scope-opts="">
              <button
                type="button"
                data-silan-scope-btn=""
                data-active={modelScope === "topic" ? "true" : undefined}
                onClick={() => setModelScope("topic")}
              >
                {gt("For this topic")}
              </button>
              <button
                type="button"
                data-silan-scope-btn=""
                data-active={modelScope === "once" ? "true" : undefined}
                onClick={() => setModelScope("once")}
              >
                {gt("Just this message")}
              </button>
            </span>
          </div>
          <div data-silan-pop-sep="" />
          <Link
            to="/settings/silan-model"
            data-silan-pop-item=""
            data-tone="link"
            onClick={() => onOpenPopoverChange(null)}
          >
            <span>{gt("Manage models in Settings…")}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
          </Link>
        </div>
      ) : null}

      {/* Effort Popover */}
      {openPopover === "effort" && supportedEfforts.length > 0 ? (
        <div role="menu" aria-label={gt("Thinking effort")} data-silan-pill-popover="">
          <div data-silan-pop-hd="">
            <span className="truncate">
              {gt("Thinking · {model}", { model: activeModelLabel })}
            </span>
            <span data-silan-mono="">⌘⇧E</span>
          </div>
          <div data-silan-pop-list="">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={activeEffort === "default"}
              data-silan-pop-item=""
              data-selected={activeEffort === "default" ? "true" : undefined}
              onClick={() => {
                onSelectEffort("default", effortScope);
                onOpenPopoverChange(null);
              }}
            >
              <span>
                {effectiveDefaultEffortLabel
                  ? gt("Follow default ({level})", { level: effectiveDefaultEffortLabel })
                  : gt("Follow default")}
              </span>
              <span data-silan-pop-meta="">
                <span>{gt("From settings")}</span>
                {activeEffort === "default" ? (
                  <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={2} />
                ) : null}
              </span>
            </button>
            {supportedEfforts.map((level) => {
              const selected = activeEffort === level;
              return (
                <button
                  key={level}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-silan-pop-item=""
                  data-selected={selected ? "true" : undefined}
                  onClick={() => {
                    onSelectEffort(level, effortScope);
                    onOpenPopoverChange(null);
                  }}
                >
                  <span>{effortShortLabels[level]}</span>
                  <span data-silan-pop-meta="">
                    <span>{effortDescriptions[level]}</span>
                    {selected ? (
                      <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={2} />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          <div data-silan-pop-sep="" />
          <div data-silan-scope-row="">
            <span>{gt("Applies to")}</span>
            <span data-silan-scope-opts="">
              <button
                type="button"
                data-silan-scope-btn=""
                data-active={effortScope === "topic" ? "true" : undefined}
                onClick={() => setEffortScope("topic")}
              >
                {gt("For this topic")}
              </button>
              <button
                type="button"
                data-silan-scope-btn=""
                data-active={effortScope === "once" ? "true" : undefined}
                onClick={() => setEffortScope("once")}
              >
                {gt("Just this message")}
              </button>
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
