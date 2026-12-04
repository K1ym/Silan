import type { SilanConversationId, SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { SilanAgendaItem, SilanMemoryTimeStatus } from "@t3tools/contracts/silan/temporal";
import { T, useGT, useLocale } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { formatShortSilanMonthDay } from "../../../components/silan/SilanConversation.logic";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { resolveAgendaItemDateKey, type SnoozePreset } from "./silanInProgress.logic";
import {
  formatDayHeading,
  formatRecurrenceLabel,
  formatShortTimestamp,
} from "./silanInProgressFormat";
import { SilanInProgressRow } from "./SilanInProgressRow";

export interface SilanInProgressDetailPanelProps {
  readonly mode: "item" | "day";
  readonly selectedItem: SilanAgendaItem | null;
  readonly selectedDayKey: string;
  readonly selectedDayItems: ReadonlyArray<SilanAgendaItem>;
  readonly now: Date;
  readonly globalLabel: string;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly hideSpaceLabel: boolean;
  readonly inlineDateEditId: SilanMemoryId | null;
  readonly canMutate: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSelectItem: (memoryId: SilanMemoryId) => void;
  readonly onComplete: (item: SilanAgendaItem) => void;
  readonly onReopen: (item: SilanAgendaItem) => void;
  readonly onSnooze: (item: SilanAgendaItem, preset: SnoozePreset) => void;
  readonly onUnsnooze: (item: SilanAgendaItem) => void;
  readonly onCancel: (item: SilanAgendaItem) => void;
  readonly onMuteReminder: (item: SilanAgendaItem) => void;
  readonly onEnableReminder: (item: SilanAgendaItem) => void;
  readonly onUpdateStatus: (item: SilanAgendaItem, status: SilanMemoryTimeStatus) => void;
  readonly onUpdateDate: (item: SilanAgendaItem, dateKey: string | null) => void;
  readonly onUpdateNextStep: (item: SilanAgendaItem, nextStep: string | null) => void;
  readonly onOpenInlineDate: (memoryId: SilanMemoryId) => void;
  readonly onCloseInlineDate: () => void;
  readonly onSaveInlineDate: (item: SilanAgendaItem, dateKey: string, nextStep: string) => void;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
}

export function SilanInProgressDetailPanel(props: SilanInProgressDetailPanelProps) {
  const {
    mode,
    selectedItem,
    selectedDayKey,
    selectedDayItems,
    now,
    globalLabel,
    conversationTitles,
    hideSpaceLabel,
    inlineDateEditId,
    canMutate,
    busy,
    onClose,
    onSelectItem,
    onComplete,
    onReopen,
    onSnooze,
    onUnsnooze,
    onCancel,
    onMuteReminder,
    onEnableReminder,
    onUpdateStatus,
    onUpdateDate,
    onUpdateNextStep,
    onOpenInlineDate,
    onCloseInlineDate,
    onSaveInlineDate,
    onOpenTopic,
  } = props;
  const gt = useGT();
  const locale = useLocale();

  if (mode === "day") {
    return (
      <aside
        data-silan-her-detail-paper=""
        className="hidden lg:flex"
        aria-label={gt("Day schedule", { $context: "silan calendar day panel" })}
      >
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 ps-4.5 pe-3.5">
          <span className="text-sm font-medium text-foreground tabular-nums">
            {gt("{date} schedule", {
              date: formatDayHeading(selectedDayKey, locale),
              $context: "silan calendar selected day heading",
            })}
          </span>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-4.5 pt-1 pb-7">
            {selectedDayItems.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {selectedDayItems.map((item) => (
                  <SilanInProgressRow
                    key={item.entry.id}
                    item={item}
                    now={now}
                    hideSpaceLabel={hideSpaceLabel}
                    selected={false}
                    inlineDateOpen={inlineDateEditId === item.entry.id}
                    canMutate={canMutate}
                    busy={busy}
                    onSelect={onSelectItem}
                    onComplete={onComplete}
                    onReopen={onReopen}
                    onSnooze={onSnooze}
                    onUnsnooze={onUnsnooze}
                    onCancel={onCancel}
                    onMuteReminder={onMuteReminder}
                    onOpenInlineDate={onOpenInlineDate}
                    onCloseInlineDate={onCloseInlineDate}
                    onSaveInlineDate={onSaveInlineDate}
                  />
                ))}
              </div>
            ) : (
              <p className="pt-3 text-xs text-muted-foreground">
                <T context="silan calendar day empty">Nothing scheduled for this day.</T>
              </p>
            )}
          </div>
        </ScrollArea>
      </aside>
    );
  }

  if (selectedItem === null) return null;

  return (
    <SilanInProgressItemDetail
      key={selectedItem.entry.id}
      item={selectedItem}
      now={now}
      globalLabel={globalLabel}
      conversationTitles={conversationTitles}
      canMutate={canMutate}
      busy={busy}
      onClose={onClose}
      onComplete={onComplete}
      onReopen={onReopen}
      onUnsnooze={onUnsnooze}
      onCancel={onCancel}
      onMuteReminder={onMuteReminder}
      onEnableReminder={onEnableReminder}
      onUpdateStatus={onUpdateStatus}
      onUpdateDate={onUpdateDate}
      onUpdateNextStep={onUpdateNextStep}
      onOpenTopic={onOpenTopic}
    />
  );
}

function SilanInProgressItemDetail({
  item,
  now,
  globalLabel,
  conversationTitles,
  canMutate,
  busy,
  onClose,
  onComplete,
  onReopen,
  onUnsnooze,
  onCancel,
  onMuteReminder,
  onEnableReminder,
  onUpdateStatus,
  onUpdateDate,
  onUpdateNextStep,
  onOpenTopic,
}: {
  readonly item: SilanAgendaItem;
  readonly now: Date;
  readonly globalLabel: string;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly canMutate: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onComplete: (item: SilanAgendaItem) => void;
  readonly onReopen: (item: SilanAgendaItem) => void;
  readonly onUnsnooze: (item: SilanAgendaItem) => void;
  readonly onCancel: (item: SilanAgendaItem) => void;
  readonly onMuteReminder: (item: SilanAgendaItem) => void;
  readonly onEnableReminder: (item: SilanAgendaItem) => void;
  readonly onUpdateStatus: (item: SilanAgendaItem, status: SilanMemoryTimeStatus) => void;
  readonly onUpdateDate: (item: SilanAgendaItem, dateKey: string | null) => void;
  readonly onUpdateNextStep: (item: SilanAgendaItem, nextStep: string | null) => void;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { entry, temporal, spaceTitle } = item;
  const currentDateKey = resolveAgendaItemDateKey(temporal) ?? "";
  const [nextStepDraft, setNextStepDraft] = useState(temporal.nextStep ?? "");
  const isFinished = temporal.timeStatus === "done" || temporal.timeStatus === "cancelled";
  const sourceTopicTitle = entry.conversationId
    ? (conversationTitles.get(entry.conversationId) ?? null)
    : null;

  const reminderReadout =
    temporal.reminderState === "snoozed" && temporal.snoozedUntil
      ? gt("Snoozed until {time}", {
          time: formatShortTimestamp(temporal.snoozedUntil, now, locale, gt),
          $context: "silan temporal detail reminder",
        })
      : temporal.remindAt
        ? formatShortTimestamp(temporal.remindAt, now, locale, gt)
        : gt("Off", { $context: "silan temporal reminder off" });

  const commitNextStep = () => {
    const trimmed = nextStepDraft.trim();
    const normalized = trimmed.length > 0 ? trimmed : null;
    if (normalized === temporal.nextStep) return;
    onUpdateNextStep(item, normalized);
  };

  return (
    <aside
      data-silan-her-detail-paper=""
      aria-label={gt("Schedule details", { $context: "silan temporal detail panel" })}
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 ps-4.5 pe-3.5">
        <span className="text-sm font-medium text-foreground">
          <T context="silan her detail panel">Details &amp; provenance</T>
        </span>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt("Close details", { $context: "silan her detail panel" })}
          onClick={onClose}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-5 px-4.5 pt-2 pb-7">
          <div>
            <div className="mb-1.5 text-xs text-muted-foreground">{spaceTitle ?? globalLabel}</div>
            <p className="text-sm leading-5.5 break-words text-foreground">{entry.body}</p>
          </div>

          <div className="flex flex-col gap-2.5 rounded-xl bg-silan-mist p-3">
            <div className="text-xs font-medium text-muted-foreground">
              <T context="silan temporal detail section">Schedule &amp; reminder</T>
            </div>

            <div className="grid grid-cols-[4.5rem_1fr] items-center gap-x-2.5 gap-y-2 text-xs">
              <span className="text-muted-foreground">
                <T context="silan temporal detail field">Status</T>
              </span>
              <select
                data-silan-agenda-input=""
                className="w-full"
                aria-label={gt("Status", { $context: "silan temporal detail field" })}
                value={temporal.timeStatus}
                disabled={!canMutate || busy}
                onChange={(event) =>
                  onUpdateStatus(item, event.target.value as SilanMemoryTimeStatus)
                }
              >
                <option value="todo">{gt("To do", { $context: "silan temporal status" })}</option>
                <option value="in_progress">
                  {gt("In progress", { $context: "silan temporal status" })}
                </option>
                <option value="done">{gt("Done", { $context: "silan temporal status" })}</option>
                <option value="cancelled">
                  {gt("Cancelled", { $context: "silan temporal status" })}
                </option>
              </select>

              <span className="text-muted-foreground">
                {temporal.startAt !== null ? (
                  <T context="silan temporal detail field">Event date</T>
                ) : (
                  <T context="silan temporal detail field">Due date</T>
                )}
              </span>
              <input
                type="date"
                data-silan-agenda-input=""
                className="w-full tabular-nums"
                aria-label={gt("Due date", { $context: "silan temporal detail field" })}
                value={currentDateKey}
                disabled={!canMutate || busy}
                onChange={(event) => {
                  const val = event.target.value.trim();
                  onUpdateDate(item, val.length > 0 ? val : null);
                }}
              />

              <span className="text-muted-foreground">
                <T context="silan temporal detail field">Next step</T>
              </span>
              <input
                type="text"
                data-silan-agenda-input=""
                className="w-full"
                aria-label={gt("Next step", { $context: "silan temporal detail field" })}
                placeholder={gt("One-line next step (optional)", {
                  $context: "silan temporal detail next step placeholder",
                })}
                value={nextStepDraft}
                maxLength={160}
                disabled={!canMutate || busy}
                onChange={(event) => setNextStepDraft(event.target.value)}
                onBlur={commitNextStep}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />

              <span className="text-muted-foreground">
                <T context="silan temporal detail field">Reminder</T>
              </span>
              <div className="flex min-w-0 items-center justify-between gap-2 tabular-nums">
                <span className="truncate text-foreground">{reminderReadout}</span>
                {canMutate && !isFinished ? (
                  temporal.reminderState === "snoozed" ? (
                    <Button
                      type="button"
                      variant="primary-text"
                      size="compact"
                      disabled={busy}
                      onClick={() => onUnsnooze(item)}
                    >
                      <T context="silan temporal action">Unsnooze</T>
                    </Button>
                  ) : temporal.remindAt !== null ? (
                    <Button
                      type="button"
                      variant="primary-text"
                      size="compact"
                      disabled={busy}
                      onClick={() => onMuteReminder(item)}
                    >
                      <T context="silan temporal action">Turn off</T>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="primary-text"
                      size="compact"
                      disabled={busy}
                      onClick={() => onEnableReminder(item)}
                    >
                      <T context="silan temporal action">Turn on</T>
                    </Button>
                  )
                ) : null}
              </div>

              {temporal.recurrence ? (
                <>
                  <span className="text-muted-foreground">
                    <T context="silan temporal detail field">Repeats</T>
                  </span>
                  <span className="text-foreground">
                    {formatRecurrenceLabel(temporal.recurrence, gt)}
                  </span>
                </>
              ) : null}
            </div>

            {canMutate ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Button
                  type="button"
                  variant="default"
                  size="compact"
                  disabled={busy}
                  onClick={() => (isFinished ? onReopen(item) : onComplete(item))}
                >
                  {isFinished ? (
                    <T context="silan temporal action">Reopen</T>
                  ) : (
                    <T context="silan temporal action">Mark done</T>
                  )}
                </Button>
                {!isFinished ? (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="compact"
                    disabled={busy}
                    onClick={() => onCancel(item)}
                  >
                    <T context="silan temporal action">Cancel item</T>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>

          <div>
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">
              <T context="silan her detail section">Source quote</T>
            </div>
            {entry.evidenceQuote ? (
              <blockquote data-silan-her-quote="">{`“${entry.evidenceQuote}”`}</blockquote>
            ) : (
              <p className="text-xs text-muted-foreground">
                <T context="silan her detail empty quote">No direct quote recorded.</T>
              </p>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground tabular-nums">
              {entry.conversationId ? (
                <>
                  <button
                    type="button"
                    onClick={() => onOpenTopic(entry.conversationId!)}
                    className="cursor-pointer text-start text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
                  >
                    {sourceTopicTitle
                      ? gt("From “{topic}”", {
                          topic: sourceTopicTitle,
                          $context: "silan entity hover card source topic",
                        })
                      : gt("Open source topic", { $context: "silan her detail source" })}
                  </button>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <span>{formatShortSilanMonthDay(entry.updatedAt)}</span>
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">
              <T context="silan temporal privacy section">Privacy &amp; calendar export</T>
            </div>
            <p className="text-xs leading-4.75 text-muted-foreground">
              {entry.sensitivity === "commemorative" || entry.sensitivity === "sensitive" ? (
                <T context="silan temporal privacy sensitive">
                  Kept on this computer only. Private and commemorative entries are skipped by
                  default when exporting .ics.
                </T>
              ) : (
                <T context="silan temporal privacy standard">
                  Stored locally on this computer. Calendar export only runs when you trigger it.
                </T>
              )}
            </p>
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}
