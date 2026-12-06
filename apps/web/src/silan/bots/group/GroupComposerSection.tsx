import { type EnvironmentId } from "@t3tools/contracts";
import type { SilanReasoningEffort } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpIcon, SquareIcon } from "lucide-react";

import { SILAN_COMPOSER_TEXTAREA_CLASS } from "../../../components/silan/SilanComposerBox";
import {
  SilanComposerModelEffortPills,
  type SilanComposerPopoverKind,
} from "../../../components/silan/SilanComposerPillControls";
import {
  shouldSubmitSilanComposerKeyDown,
  type SilanComposerEffortValue,
  type SilanComposerModelChoice,
  type SilanComposerOverrideScope,
  type SilanModelThinkingSpec,
} from "../../../components/silan/silanComposerPill.logic";
import { SilanQueueCloud } from "../../../components/silan/SilanQueueCloud";
import {
  type SilanQueueCloudState,
  type SilanQueuedMessage,
} from "../../../components/silan/silanQueueCloud.logic";
import { useSilanQueueStore } from "../../../components/silan/silanQueueStore";
import { InlineButton } from "../../../components/ui/button";
import { SilanBotAvatar, SilanMonogramAvatar } from "../SilanBotAvatar";
import { type GroupAtOption } from "./useGroupComposerQueue";

export function GroupComposerSection({
  environmentId,
  composerOverlayRef,
  composerRef,
  composerFormRef,
  actionError,
  activeAtTrigger,
  atTriggerKey,
  filteredAtOptions,
  clampedAtIndex,
  onSetActiveAtIndex,
  onSelectAtOption,
  onSetDismissedAtKey,
  groupQueueScopeKey,
  displayGroupQueueItems,
  groupQueueState,
  groupReplying,
  silanReplying,
  stoppingGroup,
  sending,
  composerExpanded,
  composerText,
  composerPlaceholder,
  sendShortcut,
  knownMentionNames,
  modelChoices,
  resolvedComposerModel,
  effectiveFavorites,
  recentModelIds,
  canToggleFavorite,
  openPillPopover,
  onOpenPillPopoverChange,
  onChangeComposerText,
  onChangeCaretOffset,
  onSelectModel,
  onSelectEffort,
  onToggleFavoriteModel,
  onStopGroupActive,
  onSendGroupMessage,
  onSendGroupQueuedNow,
  onSaveGroupQueuedEdit,
  onWithdrawGroupQueued,
  onReorderGroupQueued,
  onMergeGroupQueued,
  onUndoMergeGroupQueued,
}: {
  readonly environmentId: EnvironmentId;
  readonly composerOverlayRef: (node: HTMLDivElement | null) => void;
  readonly composerRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly composerFormRef: React.RefObject<HTMLFormElement | null>;
  readonly actionError: string | null;
  readonly activeAtTrigger: { readonly startIndex: number; readonly query: string } | null;
  readonly atTriggerKey: string | null;
  readonly filteredAtOptions: ReadonlyArray<GroupAtOption>;
  readonly clampedAtIndex: number;
  readonly onSetActiveAtIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly onSelectAtOption: (option: GroupAtOption) => void;
  readonly onSetDismissedAtKey: (key: string | null) => void;
  readonly groupQueueScopeKey: string | null;
  readonly displayGroupQueueItems: ReadonlyArray<SilanQueuedMessage>;
  readonly groupQueueState: SilanQueueCloudState;
  readonly groupReplying: boolean;
  readonly silanReplying: boolean;
  readonly stoppingGroup: boolean;
  readonly sending: boolean;
  readonly composerExpanded: boolean;
  readonly composerText: string;
  readonly composerPlaceholder: string;
  readonly sendShortcut: Parameters<typeof shouldSubmitSilanComposerKeyDown>[0]["sendShortcut"];
  readonly knownMentionNames: ReadonlyArray<string>;
  readonly modelChoices: ReadonlyArray<SilanComposerModelChoice>;
  readonly resolvedComposerModel: {
    readonly activeModelId: string;
    readonly activeModelLabel: string;
    readonly modelIsOnce: boolean;
    readonly supportedEfforts: ReadonlyArray<SilanReasoningEffort>;
    readonly thinking: SilanModelThinkingSpec;
    readonly activeEffort: SilanComposerEffortValue;
    readonly effortIsOnce: boolean;
    readonly defaultEffort: SilanReasoningEffort | null;
  };
  readonly effectiveFavorites: ReadonlyArray<string>;
  readonly recentModelIds: ReadonlyArray<string>;
  readonly canToggleFavorite: boolean;
  readonly openPillPopover: SilanComposerPopoverKind;
  readonly onOpenPillPopoverChange: (next: SilanComposerPopoverKind) => void;
  readonly onChangeComposerText: (value: string, selectionStart: number) => void;
  readonly onChangeCaretOffset: (offset: number) => void;
  readonly onSelectModel: (modelId: string, scope: SilanComposerOverrideScope) => void;
  readonly onSelectEffort: (
    effort: SilanComposerEffortValue,
    scope: SilanComposerOverrideScope,
  ) => void;
  readonly onToggleFavoriteModel: (modelId: string) => void;
  readonly onStopGroupActive: () => void;
  readonly onSendGroupMessage: () => void;
  readonly onSendGroupQueuedNow: (id: string) => void;
  readonly onSaveGroupQueuedEdit: () => void;
  readonly onWithdrawGroupQueued: (id: string) => void;
  readonly onReorderGroupQueued: (id: string, direction: "up" | "down") => void;
  readonly onMergeGroupQueued: () => void;
  readonly onUndoMergeGroupQueued: () => void;
}) {
  const gt = useGT();
  void environmentId;

  return (
    <div
      ref={composerOverlayRef}
      style={{
        paddingInlineStart: "var(--chat-lane-inset-start, 0px)",
        paddingInlineEnd: "var(--chat-lane-inset-end, 0px)",
      }}
      className="shrink-0 pb-4 pt-2 sm:pb-6"
    >
      <div data-silan-grp-lane="" className="relative flex flex-col gap-2">
        {actionError ? (
          <p role="alert" className="px-2 text-xs text-destructive">
            {actionError}
          </p>
        ) : null}

        {activeAtTrigger && filteredAtOptions.length > 0 ? (
          <div
            role="listbox"
            aria-label={gt("@ Choose group member")}
            data-silan-grp-at-pop=""
            data-testid="group-at-popover"
          >
            <div data-silan-grp-at-hd="">
              <span>{gt("@ a group member (only they respond)")}</span>
              <span data-silan-mono="">↑↓ ⏎</span>
            </div>
            {filteredAtOptions.map((option, index) => {
              const active = index === clampedAtIndex;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-silan-grp-at-item=""
                  data-active={active ? "true" : undefined}
                  onMouseEnter={() => onSetActiveAtIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onSelectAtOption(option);
                  }}
                >
                  {option.kind === "bot" ? (
                    <SilanBotAvatar
                      seed={option.avatarSeed}
                      state={option.ringState ?? "idle"}
                      size={22}
                    />
                  ) : (
                    <SilanMonogramAvatar size={22} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{option.name}</div>
                    <div className="truncate text-2xs font-normal text-muted-foreground">
                      {option.subtitle}
                    </div>
                  </div>
                  {option.statusLabel ? (
                    <span data-silan-grp-status={option.statusTone === "wait" ? "wait" : ""}>
                      {option.statusLabel}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        <div data-silan-composer-root="">
          {groupQueueScopeKey && displayGroupQueueItems.length > 0 ? (
            <SilanQueueCloud
              mode="group"
              items={displayGroupQueueItems}
              expanded={groupQueueState.expanded}
              selectedId={groupQueueState.selectedId}
              editingId={groupQueueState.editingId}
              editDraft={groupQueueState.editDraft}
              replying={groupReplying}
              canUndoMerge={groupQueueState.mergedUndoSnapshot !== null}
              knownMentionNames={knownMentionNames}
              renderTargetAvatar={(target) =>
                target.kind === "bot" ? (
                  <SilanBotAvatar seed={target.avatarSeed ?? "eng"} state="idle" size={16} />
                ) : (
                  <SilanMonogramAvatar size={16} />
                )
              }
              onToggleExpanded={(next) =>
                useSilanQueueStore.getState().toggleExpanded(groupQueueScopeKey, next)
              }
              onSelectItem={(id) =>
                useSilanQueueStore.getState().selectItem(groupQueueScopeKey, id)
              }
              onSendNow={onSendGroupQueuedNow}
              onBeginEdit={(id) => {
                const targetItem = displayGroupQueueItems.find((item) => item.id === id);
                if (!targetItem) return;
                useSilanQueueStore.getState().beginEdit(groupQueueScopeKey, id);
                useSilanQueueStore
                  .getState()
                  .updateEditDraft(groupQueueScopeKey, targetItem.content);
              }}
              onChangeEditDraft={(nextDraft) =>
                useSilanQueueStore.getState().updateEditDraft(groupQueueScopeKey, nextDraft)
              }
              onCancelEdit={() => useSilanQueueStore.getState().cancelEdit(groupQueueScopeKey)}
              onSaveEdit={onSaveGroupQueuedEdit}
              onWithdraw={onWithdrawGroupQueued}
              onReorder={onReorderGroupQueued}
              onMergeAll={onMergeGroupQueued}
              onUndoMerge={onUndoMergeGroupQueued}
            />
          ) : null}
          <form
            ref={composerFormRef}
            data-silan-composer=""
            data-pill-layout={composerExpanded ? "expanded" : "idle"}
            data-popover-open={openPillPopover !== null ? "true" : undefined}
            data-steering={silanReplying ? "" : undefined}
            onSubmit={(event) => {
              event.preventDefault();
              onSendGroupMessage();
            }}
          >
            <div data-silan-pill-top="" />

            <div data-silan-composer-input-wrap="">
              <textarea
                ref={composerRef}
                data-silan-composer-input=""
                aria-label={composerPlaceholder}
                placeholder={composerPlaceholder}
                value={composerText}
                disabled={sending}
                maxLength={32000}
                rows={1}
                spellCheck={false}
                className={SILAN_COMPOSER_TEXTAREA_CLASS}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  onChangeComposerText(nextValue, event.target.selectionStart ?? nextValue.length);
                }}
                onSelect={(event) => {
                  onChangeCaretOffset(event.currentTarget.selectionStart ?? 0);
                }}
                onKeyDown={(event) => {
                  if (
                    activeAtTrigger &&
                    filteredAtOptions.length > 0 &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      onSetActiveAtIndex((prev) => (prev + 1) % filteredAtOptions.length);
                      return;
                    }
                    if (event.key === "ArrowUp") {
                      event.preventDefault();
                      onSetActiveAtIndex((prev) =>
                        prev <= 0 ? filteredAtOptions.length - 1 : prev - 1,
                      );
                      return;
                    }
                    if (event.key === "Enter" || event.key === "Tab") {
                      event.preventDefault();
                      const chosen = filteredAtOptions[clampedAtIndex];
                      if (chosen) onSelectAtOption(chosen);
                      return;
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      onSetDismissedAtKey(atTriggerKey);
                      return;
                    }
                  }
                  if (
                    shouldSubmitSilanComposerKeyDown({
                      key: event.key,
                      shiftKey: event.shiftKey,
                      metaKey: event.metaKey,
                      ctrlKey: event.ctrlKey,
                      altKey: event.altKey,
                      isComposing: event.nativeEvent.isComposing,
                      keyCode: event.keyCode,
                      sendShortcut,
                      text: composerText,
                      platform: typeof navigator === "undefined" ? "" : navigator.platform,
                    })
                  ) {
                    event.preventDefault();
                    composerFormRef.current?.requestSubmit();
                  }
                }}
              />
            </div>

            <div data-silan-composer-toolbar="">
              <div data-silan-composer-toolbar-left="" />

              <div data-silan-pill-trailing="">
                <SilanComposerModelEffortPills
                  expanded={composerExpanded}
                  choices={modelChoices}
                  activeModelId={resolvedComposerModel.activeModelId}
                  activeModelLabel={resolvedComposerModel.activeModelLabel}
                  modelIsOnce={resolvedComposerModel.modelIsOnce}
                  supportedEfforts={resolvedComposerModel.supportedEfforts}
                  thinking={resolvedComposerModel.thinking}
                  activeEffort={resolvedComposerModel.activeEffort}
                  effortIsOnce={resolvedComposerModel.effortIsOnce}
                  defaultEffort={resolvedComposerModel.defaultEffort}
                  favoriteModelIds={effectiveFavorites}
                  recentModelIds={recentModelIds}
                  canToggleFavorite={canToggleFavorite}
                  openPopover={openPillPopover}
                  onOpenPopoverChange={onOpenPillPopoverChange}
                  onSelectModel={onSelectModel}
                  onSelectEffort={onSelectEffort}
                  onToggleFavorite={onToggleFavoriteModel}
                />
                {groupReplying && composerText.trim().length > 0 ? (
                  <span className="me-1 text-xs">
                    <InlineButton tone="muted" disabled={stoppingGroup} onClick={onStopGroupActive}>
                      {gt("Stop")}
                    </InlineButton>
                  </span>
                ) : null}
                {groupReplying && composerText.trim().length === 0 ? (
                  <button
                    type="button"
                    data-silan-pill-send=""
                    data-state="stop"
                    aria-label={gt("Stop")}
                    disabled={stoppingGroup}
                    onClick={onStopGroupActive}
                  >
                    <SquareIcon aria-hidden="true" className="size-3 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    data-silan-pill-send=""
                    data-state={sending || composerText.trim().length === 0 ? "disabled" : "ready"}
                    aria-label={groupReplying ? gt("Add to queue") : gt("Send Group message")}
                    aria-busy={sending}
                    disabled={sending || composerText.trim().length === 0}
                  >
                    <ArrowUpIcon aria-hidden="true" className="size-4" strokeWidth={2} />
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
