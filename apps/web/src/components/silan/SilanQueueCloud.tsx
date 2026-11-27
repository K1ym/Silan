import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import {
  splitLeadingMentionForCloud,
  type SilanQueueTargetMention,
  type SilanQueuedMessage,
} from "./silanQueueCloud.logic";

import "./silanQueueCloud.css";

export interface SilanQueueCloudProps {
  readonly mode: "conversation" | "group";
  readonly items: ReadonlyArray<SilanQueuedMessage>;
  readonly expanded: boolean;
  readonly selectedId: string | null;
  readonly editingId: string | null;
  readonly editDraft: string;
  readonly replying: boolean;
  readonly canUndoMerge: boolean;
  readonly knownMentionNames?: ReadonlyArray<string> | undefined;
  readonly renderTargetAvatar?: ((target: SilanQueueTargetMention) => ReactNode) | undefined;
  readonly onToggleExpanded: (next?: boolean) => void;
  readonly onSelectItem: (id: string | null) => void;
  readonly onSendNow: (id: string) => void;
  readonly onBeginEdit: (id: string) => void;
  readonly onChangeEditDraft: (draft: string) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveEdit: () => void;
  readonly onWithdraw: (id: string) => void;
  readonly onReorder: (id: string, direction: "up" | "down") => void;
  readonly onMergeAll: () => void;
  readonly onUndoMerge: () => void;
}

function CloudBubbleBody({
  item,
  mode,
  knownMentionNames,
  renderTargetAvatar,
}: {
  readonly item: SilanQueuedMessage;
  readonly mode: "conversation" | "group";
  readonly knownMentionNames?: ReadonlyArray<string> | undefined;
  readonly renderTargetAvatar?: ((target: SilanQueueTargetMention) => ReactNode) | undefined;
}) {
  if (mode !== "group") {
    return <>{item.content}</>;
  }
  const names =
    knownMentionNames && knownMentionNames.length > 0
      ? knownMentionNames
      : item.target
        ? [item.target.name]
        : [];
  const split = splitLeadingMentionForCloud(item.content, names);
  const effectiveTarget: SilanQueueTargetMention | undefined =
    item.target ??
    (split.mentionName
      ? {
          kind: split.mentionName === "Silan" ? "silan" : "bot",
          label: `@${split.mentionName}`,
          name: split.mentionName,
        }
      : undefined);

  if (!effectiveTarget) {
    return <>{item.content}</>;
  }
  const bodyText = split.mentionName ? split.body : item.content;
  return (
    <>
      <span data-silan-cloud-at="">
        {renderTargetAvatar?.(effectiveTarget)}
        <span>{effectiveTarget.label}</span>
      </span>
      {bodyText}
    </>
  );
}

function CloudInlineEditor({
  value,
  position,
  totalCount,
  onChange,
  onCancel,
  onSave,
}: {
  readonly value: string;
  readonly position: number;
  readonly totalCount: number;
  readonly onChange: (next: string) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const gt = useGT();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses inline cloud textarea and places caret at end when entering edit mode
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, []);

  const canSave = value.trim().length > 0;

  return (
    <>
      <div data-silan-cloud-bubble="" data-editing="true">
        <textarea
          ref={textareaRef}
          data-silan-cloud-editor=""
          aria-label={gt("Edit queued message")}
          value={value}
          maxLength={32000}
          rows={1}
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
              return;
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (canSave) onSave();
            }
          }}
        />
      </div>
      <div data-silan-cloud-edit-bar="">
        <span>
          {totalCount > 1
            ? gt("Editing in place · keeping #{position}", { position })
            : gt("Editing in place")}
        </span>
        <button type="button" data-silan-cloud-cancel-btn="" onClick={onCancel}>
          {gt("Cancel")}
        </button>
        <button type="button" data-silan-cloud-save-btn="" disabled={!canSave} onClick={onSave}>
          {gt("Save")}
        </button>
      </div>
    </>
  );
}

export function SilanQueueCloud({
  mode,
  items,
  expanded,
  selectedId,
  editingId,
  editDraft,
  replying,
  canUndoMerge,
  knownMentionNames,
  renderTargetAvatar,
  onToggleExpanded,
  onSelectItem,
  onSendNow,
  onBeginEdit,
  onChangeEditDraft,
  onCancelEdit,
  onSaveEdit,
  onWithdraw,
  onReorder,
  onMergeAll,
  onUndoMerge,
}: SilanQueueCloudProps) {
  const gt = useGT();

  if (items.length === 0) return null;

  const isAnySending = items.some((item) => item.status === "sending" || item.status === "leaving");
  const isSingle = items.length === 1;
  const isCollapsedMulti = items.length >= 2 && !expanded;
  const isExpandedMulti = items.length >= 2 && expanded;

  const waitCaption = replying
    ? mode === "group"
      ? gt("Sends when current reply finishes")
      : gt("Sends when she finishes")
    : gt("Paused · tap a cloud to send or edit");

  const renderActionPill = (
    item: SilanQueuedMessage,
    index: number,
    options: { readonly showReorder: boolean; readonly singleMode: boolean },
  ) => {
    const canMoveUp = index > 0 && items[index - 1]?.status === "queued";
    const canMoveDown = index < items.length - 1 && items[index + 1]?.status === "queued";
    return (
      <div data-silan-cloud-acts="" role="toolbar" aria-label={gt("Queued message actions")}>
        <button
          type="button"
          data-silan-cloud-act=""
          data-tone="primary"
          onClick={() => onSendNow(item.id)}
        >
          {options.singleMode && replying ? gt("Send now (interrupt)") : gt("Send now")}
        </button>
        <span data-silan-cloud-sep="" aria-hidden="true" />
        <button type="button" data-silan-cloud-act="" onClick={() => onBeginEdit(item.id)}>
          {gt("Edit")}
        </button>
        <button
          type="button"
          data-silan-cloud-act=""
          data-tone="danger"
          onClick={() => onWithdraw(item.id)}
        >
          {gt("Withdraw")}
        </button>
        {options.showReorder ? (
          <>
            <span data-silan-cloud-sep="" aria-hidden="true" />
            <button
              type="button"
              data-silan-cloud-ord=""
              disabled={!canMoveUp}
              aria-label={gt("Move up")}
              onClick={() => onReorder(item.id, "up")}
            >
              <ArrowUpIcon aria-hidden="true" className="size-3" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              data-silan-cloud-ord=""
              disabled={!canMoveDown}
              aria-label={gt("Move down")}
              onClick={() => onReorder(item.id, "down")}
            >
              <ArrowDownIcon aria-hidden="true" className="size-3" strokeWidth={1.75} />
            </button>
          </>
        ) : null}
      </div>
    );
  };

  if (isSingle) {
    const item = items[0]!;
    const isEditing = editingId === item.id;
    const isSelected = selectedId === item.id && !isEditing && item.status === "queued";
    return (
      <div data-silan-cloud-zone="" data-testid="silan-queue-cloud">
        <div data-silan-cloud-entry="">
          {isEditing ? (
            <CloudInlineEditor
              value={editDraft}
              position={1}
              totalCount={1}
              onChange={onChangeEditDraft}
              onCancel={onCancelEdit}
              onSave={onSaveEdit}
            />
          ) : (
            <>
              <button
                type="button"
                data-silan-cloud-bubble=""
                data-selected={isSelected ? "true" : undefined}
                data-status={item.status}
                aria-expanded={isSelected}
                onClick={() => {
                  if (item.status === "queued") onSelectItem(item.id);
                }}
              >
                <CloudBubbleBody
                  item={item}
                  mode={mode}
                  knownMentionNames={knownMentionNames}
                  renderTargetAvatar={renderTargetAvatar}
                />
              </button>
              {isSelected
                ? renderActionPill(item, 0, { showReorder: false, singleMode: true })
                : null}
            </>
          )}
        </div>
        {!isEditing ? (
          <div data-silan-cloud-foot="">
            {isAnySending ? (
              <span className="text-primary">{gt("Sending…")}</span>
            ) : canUndoMerge ? (
              <>
                <span>{gt("Merged into 1 cloud")}</span>
                <span data-silan-cloud-dot="" aria-hidden="true" />
                <button
                  type="button"
                  data-silan-cloud-foot-btn=""
                  data-tone="primary"
                  onClick={onUndoMerge}
                >
                  {gt("Undo merge")}
                </button>
              </>
            ) : (
              <>
                <span>{waitCaption}</span>
                {replying ? (
                  <span data-silan-cloud-trail="" aria-hidden="true">
                    <i data-silan-cloud-trail-dot="1" />
                    <i data-silan-cloud-trail-dot="2" />
                  </span>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
    );
  }

  if (isCollapsedMulti) {
    const head = items[0]!;
    const remainingCount = items.length - 1;
    return (
      <div data-silan-cloud-zone="" data-testid="silan-queue-cloud">
        <div data-silan-cloud-stack="">
          {items.length >= 3 ? <div data-silan-cloud-ghost="2" aria-hidden="true" /> : null}
          <div data-silan-cloud-ghost="1" aria-hidden="true" />
          <button
            type="button"
            data-silan-cloud-bubble=""
            data-status={head.status}
            aria-expanded={false}
            aria-label={gt("Expand {count} queued messages", { count: items.length })}
            onClick={() => onToggleExpanded(true)}
          >
            <CloudBubbleBody
              item={head}
              mode={mode}
              knownMentionNames={knownMentionNames}
              renderTargetAvatar={renderTargetAvatar}
            />
          </button>
        </div>
        <div data-silan-cloud-foot="">
          {isAnySending ? (
            <span className="text-primary">{gt("Sending…")}</span>
          ) : (
            <>
              <span>{waitCaption}</span>
              <span data-silan-cloud-dot="" aria-hidden="true" />
              <button
                type="button"
                data-silan-cloud-foot-btn=""
                data-tone="emphasis"
                onClick={() => onToggleExpanded(true)}
              >
                <span>{gt("{count} more", { count: remainingCount })}</span>
                <ChevronDownIcon aria-hidden="true" className="size-3" strokeWidth={1.75} />
              </button>
              {replying ? (
                <span data-silan-cloud-trail="" aria-hidden="true">
                  <i data-silan-cloud-trail-dot="1" />
                  <i data-silan-cloud-trail-dot="2" />
                </span>
              ) : null}
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div data-silan-cloud-zone="" data-testid="silan-queue-cloud">
      <div data-silan-cloud-column="">
        {items.map((item, index) => {
          const isEditing = editingId === item.id;
          const isSelected =
            selectedId === item.id && editingId === null && item.status === "queued";
          const isDimmed = editingId !== null && !isEditing;
          return (
            <div key={item.id} data-silan-cloud-entry="">
              {isEditing ? (
                <CloudInlineEditor
                  value={editDraft}
                  position={index + 1}
                  totalCount={items.length}
                  onChange={onChangeEditDraft}
                  onCancel={onCancelEdit}
                  onSave={onSaveEdit}
                />
              ) : (
                <>
                  <button
                    type="button"
                    data-silan-cloud-bubble=""
                    data-selected={isSelected ? "true" : undefined}
                    data-dimmed={isDimmed ? "true" : undefined}
                    data-status={item.status}
                    aria-expanded={isSelected}
                    onClick={() => {
                      if (item.status === "queued" && editingId === null) {
                        onSelectItem(item.id);
                      }
                    }}
                  >
                    <CloudBubbleBody
                      item={item}
                      mode={mode}
                      knownMentionNames={knownMentionNames}
                      renderTargetAvatar={renderTargetAvatar}
                    />
                  </button>
                  {isSelected
                    ? renderActionPill(item, index, { showReorder: true, singleMode: false })
                    : null}
                </>
              )}
            </div>
          );
        })}
      </div>

      {isExpandedMulti && editingId === null ? (
        <div data-silan-cloud-foot="" data-expanded="true">
          {isAnySending ? (
            <span className="text-primary">{gt("Sending…")}</span>
          ) : (
            <>
              <span>
                {mode === "group"
                  ? gt("Sends when current reply finishes · {count} total", { count: items.length })
                  : gt("Queued in order · {count} total", { count: items.length })}
              </span>
              <span data-silan-cloud-dot="" aria-hidden="true" />
              <button
                type="button"
                data-silan-cloud-foot-btn=""
                data-tone="primary"
                onClick={onMergeAll}
              >
                {mode === "group" ? gt("Merge into one (keep @)") : gt("Merge into one")}
              </button>
              <span data-silan-cloud-dot="" aria-hidden="true" />
              <button
                type="button"
                data-silan-cloud-foot-btn=""
                onClick={() => onToggleExpanded(false)}
              >
                <span>{gt("Collapse")}</span>
                <ChevronUpIcon aria-hidden="true" className="size-3" strokeWidth={1.75} />
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
