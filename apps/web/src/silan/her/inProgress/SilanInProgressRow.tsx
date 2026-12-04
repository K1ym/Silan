import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import { T, useGT, useLocale } from "gt-react";
import { CheckIcon, EllipsisIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../../components/ui/menu";
import { cn } from "../../../lib/utils";
import {
  computeSnoozePresets,
  isAgendaItemOverdue,
  resolveAgendaItemDateKey,
  toLocalDateKey,
  type SnoozePreset,
} from "./silanInProgress.logic";
import {
  formatRecurrenceLabel,
  formatShortTimestamp,
  formatSnoozePresetLabel,
  formatSnoozePresetSub,
  formatTemporalWhenLabel,
} from "./silanInProgressFormat";

export interface SilanInProgressRowProps {
  readonly item: SilanAgendaItem;
  readonly now: Date;
  readonly hideSpaceLabel: boolean;
  readonly selected: boolean;
  readonly inlineDateOpen: boolean;
  readonly canMutate: boolean;
  readonly busy: boolean;
  readonly onSelect: (memoryId: SilanMemoryId) => void;
  readonly onComplete: (item: SilanAgendaItem) => void;
  readonly onReopen: (item: SilanAgendaItem) => void;
  readonly onSnooze: (item: SilanAgendaItem, preset: SnoozePreset) => void;
  readonly onUnsnooze: (item: SilanAgendaItem) => void;
  readonly onCancel: (item: SilanAgendaItem) => void;
  readonly onMuteReminder: (item: SilanAgendaItem) => void;
  readonly onOpenInlineDate: (memoryId: SilanMemoryId) => void;
  readonly onCloseInlineDate: () => void;
  readonly onSaveInlineDate: (item: SilanAgendaItem, dateKey: string, nextStep: string) => void;
}

export function SilanInProgressRow({
  item,
  now,
  hideSpaceLabel,
  selected,
  inlineDateOpen,
  canMutate,
  busy,
  onSelect,
  onComplete,
  onReopen,
  onSnooze,
  onUnsnooze,
  onCancel,
  onMuteReminder,
  onOpenInlineDate,
  onCloseInlineDate,
  onSaveInlineDate,
}: SilanInProgressRowProps) {
  const gt = useGT();
  const locale = useLocale();
  const { entry, temporal, spaceTitle } = item;

  const isDone = temporal.timeStatus === "done";
  const isCancelled = temporal.timeStatus === "cancelled";
  const isFinished = isDone || isCancelled;
  const overdue = isAgendaItemOverdue(temporal, now);
  const dateKey = resolveAgendaItemDateKey(temporal);
  const todayKey = toLocalDateKey(now);
  const isToday = dateKey === todayKey && !overdue && !isFinished;
  const isUndatedActive = dateKey === null && !isFinished;
  const whenLabel = formatTemporalWhenLabel(temporal, now, locale, gt);

  const [draftDate, setDraftDate] = useState(() => dateKey ?? todayKey);
  const [draftNextStep, setDraftNextStep] = useState(() => temporal.nextStep ?? "");

  const snoozePresets = computeSnoozePresets(now);

  const openInlineEditor = () => {
    setDraftDate(dateKey ?? todayKey);
    setDraftNextStep(temporal.nextStep ?? "");
    onOpenInlineDate(entry.id);
  };

  const metaParts: Array<{
    readonly key: string;
    readonly text: string;
    readonly tone?: "ochre" | "cobalt" | "moss" | "ink";
  }> = [];
  if (!hideSpaceLabel && spaceTitle) {
    metaParts.push({ key: "space", text: spaceTitle });
  }
  if (whenLabel) {
    metaParts.push({
      key: "when",
      text: overdue
        ? gt("Overdue · {when}", { when: whenLabel, $context: "silan temporal overdue label" })
        : whenLabel,
      ...(overdue ? { tone: "ochre" as const } : isToday ? { tone: "cobalt" as const } : {}),
    });
  }
  if (temporal.recurrence) {
    metaParts.push({
      key: "recurrence",
      text: formatRecurrenceLabel(temporal.recurrence, gt),
    });
  }
  if (temporal.reminderState === "snoozed" && temporal.snoozedUntil) {
    metaParts.push({
      key: "snoozed",
      text: gt("Snoozed until {time}", {
        time: formatShortTimestamp(temporal.snoozedUntil, now, locale, gt),
        $context: "silan temporal snoozed meta",
      }),
      tone: "ochre",
    });
  } else if (temporal.reminderState === "fired") {
    metaParts.push({
      key: "fired",
      text: gt("Reminder due", { $context: "silan temporal fired meta" }),
      tone: "ochre",
    });
  } else if (temporal.remindAt && !isFinished) {
    metaParts.push({
      key: "remind",
      text: gt("Remind {time}", {
        time: formatShortTimestamp(temporal.remindAt, now, locale, gt),
        $context: "silan temporal armed reminder meta",
      }),
    });
  }
  if (isDone) {
    metaParts.push({
      key: "done",
      text: temporal.completedAt
        ? gt("Done · {time}", {
            time: formatShortTimestamp(temporal.completedAt, now, locale, gt),
            $context: "silan temporal done meta",
          })
        : gt("Done", { $context: "silan temporal status" }),
      tone: "moss",
    });
  } else if (isCancelled) {
    metaParts.push({
      key: "cancelled",
      text: gt("Cancelled", { $context: "silan temporal status" }),
    });
  }
  if (temporal.nextStep && !isFinished) {
    metaParts.push({
      key: "next",
      text: gt("Next: {step}", { step: temporal.nextStep, $context: "silan temporal next step" }),
      tone: "ink",
    });
  }

  return (
    <div
      data-silan-her-row=""
      data-silan-agenda-row={entry.id}
      data-focused={selected ? "true" : undefined}
      onClick={() => onSelect(entry.id)}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <button
          type="button"
          data-silan-agenda-check=""
          data-overdue={overdue && !isFinished ? "true" : undefined}
          data-done={isFinished ? "true" : undefined}
          disabled={!canMutate || busy}
          aria-label={
            isFinished
              ? gt("Reopen {summary}", { summary: entry.summary, $context: "silan temporal check" })
              : gt("Complete {summary}", {
                  summary: entry.summary,
                  $context: "silan temporal check",
                })
          }
          onClick={(event) => {
            event.stopPropagation();
            if (isFinished) onReopen(item);
            else onComplete(item);
          }}
        >
          <CheckIcon aria-hidden="true" className="size-2.75" strokeWidth={2.5} />
        </button>

        <div className="min-w-0 flex-1">
          <div
            className={cn(
              "text-sm leading-5.5 break-words text-foreground",
              isFinished && "text-muted-foreground line-through decoration-border",
            )}
          >
            {entry.pinned ? (
              <span className="me-1 text-xs font-medium text-primary">
                <T context="silan her pinned prefix">Always-on ·</T>
              </span>
            ) : null}
            {entry.summary}
          </div>

          {metaParts.length > 0 ? (
            <div className="mt-0.75 flex flex-wrap items-center gap-x-1.25 gap-y-0.5 text-xs leading-4.5 text-muted-foreground tabular-nums">
              {metaParts.map((part, index) => (
                <span key={part.key} className="inline-flex items-center gap-1.25">
                  {index > 0 ? <span aria-hidden="true">·</span> : null}
                  <span
                    className={cn(
                      part.tone === "ochre" && "font-medium text-silan-ochre-foreground",
                      part.tone === "cobalt" && "font-medium text-primary",
                      part.tone === "moss" && "text-silan-ok-foreground",
                      part.tone === "ink" && "text-foreground/75",
                    )}
                  >
                    {part.text}
                  </span>
                </span>
              ))}
            </div>
          ) : null}

          {inlineDateOpen ? (
            <div data-silan-agenda-inline-date="" onClick={(event) => event.stopPropagation()}>
              <input
                type="date"
                data-silan-agenda-input=""
                className="tabular-nums"
                aria-label={gt("Due date", { $context: "silan temporal add date input" })}
                value={draftDate}
                onChange={(event) => setDraftDate(event.target.value)}
              />
              <input
                type="text"
                data-silan-agenda-input=""
                className="min-w-36 flex-1"
                aria-label={gt("Next step", { $context: "silan temporal next step input" })}
                placeholder={gt("Next step (optional)", {
                  $context: "silan temporal next step placeholder",
                })}
                value={draftNextStep}
                maxLength={160}
                onChange={(event) => setDraftNextStep(event.target.value)}
              />
              <Button
                type="button"
                variant="default"
                size="compact"
                disabled={!canMutate || busy || draftDate.trim().length === 0}
                onClick={() => onSaveInlineDate(item, draftDate, draftNextStep.trim())}
              >
                <T context="silan temporal inline date action">Save date</T>
              </Button>
              <Button
                type="button"
                variant="ghost-muted"
                size="compact"
                disabled={busy}
                onClick={onCloseInlineDate}
              >
                <T context="silan temporal inline date action">Cancel</T>
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      <div data-silan-her-row-actions="" onClick={(event) => event.stopPropagation()}>
        {canMutate && temporal.reminderState === "snoozed" ? (
          <Button
            type="button"
            variant="primary-text"
            size="compact"
            disabled={busy}
            onClick={() => onUnsnooze(item)}
          >
            <T context="silan temporal action">Unsnooze</T>
          </Button>
        ) : null}
        {canMutate && isUndatedActive && !inlineDateOpen ? (
          <Button
            type="button"
            variant="primary-text"
            size="compact"
            disabled={busy}
            onClick={openInlineEditor}
          >
            <T context="silan temporal action">Add date</T>
          </Button>
        ) : null}
        {canMutate && isFinished ? (
          <Button
            type="button"
            variant="primary-text"
            size="compact"
            disabled={busy}
            onClick={() => onReopen(item)}
          >
            <T context="silan temporal action">Reopen</T>
          </Button>
        ) : null}

        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                disabled={busy}
                aria-label={gt("More actions", { $context: "silan temporal row menu" })}
              />
            }
          >
            <EllipsisIcon aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onSelect(entry.id)}>
              <T context="silan temporal menu item">View details</T>
            </MenuItem>
            {canMutate && !isFinished ? (
              <>
                <MenuItem onClick={() => onComplete(item)}>
                  <T context="silan temporal menu item">Mark done</T>
                </MenuItem>
                {isUndatedActive ? (
                  <MenuItem onClick={openInlineEditor}>
                    <T context="silan temporal menu item">Add date</T>
                  </MenuItem>
                ) : null}
                <MenuSeparator />
                {snoozePresets.map((preset) => (
                  <MenuItem key={preset.kind} onClick={() => onSnooze(item, preset)}>
                    <span className="flex w-full items-center justify-between gap-3">
                      <span>{formatSnoozePresetLabel(preset, gt)}</span>
                      <span className="text-2xs text-muted-foreground tabular-nums">
                        {formatSnoozePresetSub(preset, locale)}
                      </span>
                    </span>
                  </MenuItem>
                ))}
                {temporal.reminderState === "snoozed" ? (
                  <MenuItem onClick={() => onUnsnooze(item)}>
                    <T context="silan temporal menu item">Unsnooze</T>
                  </MenuItem>
                ) : null}
                <MenuSeparator />
                {temporal.remindAt !== null || temporal.reminderState !== "none" ? (
                  <MenuItem onClick={() => onMuteReminder(item)}>
                    <T context="silan temporal menu item">Mute reminder</T>
                  </MenuItem>
                ) : null}
                <MenuItem onClick={() => onCancel(item)}>
                  <T context="silan temporal menu item">Cancel item</T>
                </MenuItem>
              </>
            ) : canMutate ? (
              <MenuItem onClick={() => onReopen(item)}>
                <T context="silan temporal menu item">Reopen</T>
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}
