// @effect-diagnostics globalDate:off -- Inbox relative day/time labels follow the user's device calendar.
import type { EnvironmentId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, Code2Icon, FileTextIcon } from "lucide-react";

import { SilanWorkGitHandoffPanel } from "../../components/silan/SilanWorkGitHandoffPanel";
import { formatDayAwareTimestamp, parseTimestampDate } from "../../timestampFormat";
import { SilanBotAvatar, SilanMonogramAvatar } from "../bots/SilanBotAvatar";
import { SilanCredentialRequestCard } from "../chat/credentials/SilanCredentialRequestCard";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import {
  resolveSilanInboxCardShortcutButtons,
  type SilanInboxActionMutation,
  type SilanInboxCard,
  type SilanInboxSourceLink,
} from "./silanInbox.logic";
import { formatInboxActionButtonLabel, formatInboxKindLabel } from "./silanInboxLabels";

function formatInboxCardTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return "";
  const nowDate = new Date(nowMs);
  const sameDay =
    date.getFullYear() === nowDate.getFullYear() &&
    date.getMonth() === nowDate.getMonth() &&
    date.getDate() === nowDate.getDate();
  if (sameDay) {
    const time = formatDayAwareTimestamp(isoDate, timestampFormat, nowMs);
    return nowMs - date.getTime() >= 15 * 60_000 ? gt("today at {time}", { time }) : time;
  }
  return formatDayAwareTimestamp(isoDate, timestampFormat, nowMs);
}

function InboxSourceLinkButton({
  sourceLink,
  onOpenSourceLink,
}: {
  readonly sourceLink: SilanInboxSourceLink;
  readonly onOpenSourceLink: (sourceLink: SilanInboxSourceLink) => void;
}) {
  const gt = useGT();
  if (sourceLink.kind === "workDiff") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn=""
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span>{gt("View diff in panel")}</span>
      </button>
    );
  }
  if (sourceLink.kind === "note") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn={sourceLink.style === "compareNote" ? "muted" : ""}
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span>
          {sourceLink.style === "compareNote"
            ? gt("View comparison note")
            : gt("Open in Notes", { $context: "silan inbox" })}
        </span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  if (sourceLink.kind === "conversation") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn="muted"
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span className="max-w-72 truncate">
          {sourceLink.relation === "fromTopic"
            ? gt("From “{topic}”", { topic: sourceLink.title })
            : gt("In “{topic}”", { topic: sourceLink.title })}
        </span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  if (sourceLink.kind === "group") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn="muted"
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span className="max-w-72 truncate">
          {gt("In group “{group}”", { group: sourceLink.title })}
        </span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  if (sourceLink.kind === "bot") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn="muted"
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span className="max-w-72 truncate">{gt("Open {bot}", { bot: sourceLink.title })}</span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      type="button"
      data-silan-inb-txt-btn="muted"
      className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
      onClick={() => onOpenSourceLink(sourceLink)}
    >
      <span className="max-w-72 truncate">{gt("In “{space}”", { space: sourceLink.title })}</span>
      <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
    </button>
  );
}

export function SilanInboxCardItem({
  environmentId,
  card,
  busy,
  isSelected,
  nowMs,
  timestampFormat,
  credentials,
  spacesById,
  onRegisterNode,
  onSelect,
  onOpenSourceLink,
  onExecuteMutation,
  onWorkUpdated,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: SilanInboxCard;
  readonly busy: boolean;
  readonly isSelected: boolean;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly onRegisterNode: (node: HTMLElement | null) => void;
  readonly onSelect: () => void;
  readonly onOpenSourceLink: (sourceLink: SilanInboxSourceLink) => void;
  readonly onExecuteMutation: (cardKey: string, mutation: SilanInboxActionMutation) => void;
  readonly onWorkUpdated: (updated: SilanWork) => void;
}) {
  const gt = useGT();
  const cardShortcuts = resolveSilanInboxCardShortcutButtons(card);
  const gitHandoffWork =
    card.category === "accept" && card.work?.delegation?.result?.gitHandoff ? card.work : null;
  const acceptAction = card.actions.find(
    (btn) => btn.mutation.kind === "workDecision" && btn.mutation.action === "accept",
  );
  const rejectAction = card.actions.find(
    (btn) => btn.mutation.kind === "workDecision" && btn.mutation.action === "reject",
  );

  const renderProposalDescription = () => {
    const meta = card.proposalMeta;
    if (!meta) return card.description;
    const roleClause =
      meta.role === "reviewer" || meta.access === "readOnly"
        ? gt("strictly read-only review, no file edits")
        : meta.role === "lead"
          ? gt("space lead")
          : gt("isolated worktree read & write");
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span>{gt("Default runner")}</span>
        <span className="inline-flex items-center gap-1 text-foreground">
          <Code2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span data-silan-mono="">
            {meta.runnerLabel} · {meta.model}
          </span>
        </span>
        {meta.targetSpaceTitle ? (
          <span>
            ·{" "}
            {gt("Suggested for space “{space}” ({role}).", {
              space: meta.targetSpaceTitle,
              role: roleClause,
            })}
          </span>
        ) : null}
      </span>
    );
  };

  const renderCardDescription = () => {
    if (card.proposalMeta) {
      return <div data-silan-inb-card-desc="">{renderProposalDescription()}</div>;
    }
    if (!card.description && !card.branchChip) return null;
    if (gitHandoffWork) {
      return card.description ? <div data-silan-inb-card-desc="">{card.description}</div> : null;
    }
    return (
      <div data-silan-inb-card-desc="">
        {card.branchChip ? (
          <>
            <span>{gt("Branch")} </span>
            <span data-silan-mono="" className="text-foreground">
              {card.branchChip}
            </span>
            {card.description ? <span> · {card.description}</span> : null}
          </>
        ) : (
          card.description
        )}
      </div>
    );
  };

  const showFooterActions = !card.credentialRequest && !gitHandoffWork && card.actions.length > 0;
  const showFooter = Boolean(card.sourceLink) || showFooterActions;

  return (
    <article
      ref={onRegisterNode}
      tabIndex={-1}
      data-silan-inb-card={card.urgent ? "urgent" : ""}
      data-silan-inb-category={card.category}
      data-selected={isSelected ? "" : undefined}
      onClick={onSelect}
    >
      {/* 1. Card Top Bar */}
      <div data-silan-inb-card-top="">
        <span data-silan-inb-kind={card.category}>{formatInboxKindLabel(card.category, gt)}</span>

        {card.actor.kind === "bot" ? (
          <>
            <SilanBotAvatar seed={card.actor.avatarSeed} state={card.actor.ringState} size={18} />
            <span className="truncate font-medium text-foreground">
              {card.actor.isDraftProposal
                ? gt("{name} (draft)", { name: card.actor.name })
                : card.actor.name}
            </span>
          </>
        ) : (
          <>
            <SilanMonogramAvatar size={18} />
            <span className="font-medium text-foreground">Silan</span>
          </>
        )}

        {card.space ? (
          <>
            <span aria-hidden="true">·</span>
            <span data-silan-inb-space-pill="">
              <SilanSpaceSeal
                space={{ id: card.space.spaceId, title: card.space.title }}
                state={card.space.sealState}
                size="2xs"
              />
              <span className="truncate">{card.space.title}</span>
            </span>
          </>
        ) : null}

        {card.headerRightMeta.kind === "testSummary" ? (
          <span data-silan-mono="" className="ms-auto shrink-0 text-2xs text-silan-ok">
            {card.headerRightMeta.diffSummary
              ? gt("{passed}/{total} passed · {diff}", {
                  passed: card.headerRightMeta.passed,
                  total: card.headerRightMeta.total,
                  diff: card.headerRightMeta.diffSummary,
                })
              : gt("{passed}/{total} passed", {
                  passed: card.headerRightMeta.passed,
                  total: card.headerRightMeta.total,
                })}
          </span>
        ) : (
          <span data-silan-mono="" className="ms-auto shrink-0 text-2xs text-muted-foreground">
            {formatInboxCardTimestamp(card.headerRightMeta.iso, timestampFormat, nowMs, gt)}
          </span>
        )}
      </div>

      {/* 2. Card Body */}
      <div data-silan-inb-card-body="">
        {card.credentialRequest ? (
          <SilanCredentialRequestCard
            environmentId={environmentId}
            request={card.credentialRequest}
            credentials={credentials}
            spacesById={spacesById}
            botName={card.actor.kind === "bot" ? card.actor.name : null}
          />
        ) : (
          <>
            <div data-silan-inb-card-title="">{card.title}</div>
            {renderCardDescription()}
            {card.fileChips.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {card.fileChips.map((filePath) => (
                  <span key={filePath} data-silan-inb-fchip="">
                    <FileTextIcon className="size-3 shrink-0" aria-hidden="true" />
                    <span>{filePath}</span>
                  </span>
                ))}
              </div>
            ) : null}
            {gitHandoffWork ? (
              <SilanWorkGitHandoffPanel
                environmentId={environmentId}
                work={gitHandoffWork}
                compact
                onWorkUpdated={onWorkUpdated}
                canAcceptWithoutMerge={Boolean(acceptAction)}
                onAcceptWithoutMerge={
                  acceptAction
                    ? () => onExecuteMutation(card.key, acceptAction.mutation)
                    : undefined
                }
                canReturnForChanges={Boolean(rejectAction)}
                onReturnForChanges={
                  rejectAction
                    ? () => onExecuteMutation(card.key, rejectAction.mutation)
                    : undefined
                }
                externalBusy={busy}
              />
            ) : null}
          </>
        )}
      </div>

      {/* 3. Card Footer */}
      {showFooter ? (
        <div data-silan-inb-card-foot="">
          {card.sourceLink ? (
            <InboxSourceLinkButton
              sourceLink={card.sourceLink}
              onOpenSourceLink={onOpenSourceLink}
            />
          ) : null}
          <span className="flex-1" />
          {showFooterActions
            ? card.actions.map((actionBtn) => {
                const label = formatInboxActionButtonLabel(actionBtn, gt);
                const shortcutKeycap = !isSelected
                  ? null
                  : cardShortcuts.primary?.id === actionBtn.id
                    ? "⏎"
                    : cardShortcuts.reject?.id === actionBtn.id
                      ? "D"
                      : null;
                if (actionBtn.tone === "mutedText") {
                  return (
                    <button
                      key={actionBtn.id}
                      type="button"
                      disabled={busy}
                      data-silan-inb-txt-btn="muted"
                      className="me-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                      onClick={() => onExecuteMutation(card.key, actionBtn.mutation)}
                    >
                      <span>{label}</span>
                      {shortcutKeycap ? (
                        <span data-silan-mono="" className="ms-0.5 text-2xs opacity-80">
                          {shortcutKeycap}
                        </span>
                      ) : null}
                    </button>
                  );
                }
                return (
                  <button
                    key={actionBtn.id}
                    type="button"
                    disabled={busy}
                    data-silan-inb-btn={actionBtn.tone}
                    className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                    onClick={() => onExecuteMutation(card.key, actionBtn.mutation)}
                  >
                    <span>{label}</span>
                    {shortcutKeycap ? (
                      <span data-silan-mono="" className="ms-0.5 text-2xs opacity-80">
                        {shortcutKeycap}
                      </span>
                    ) : null}
                  </button>
                );
              })
            : null}
        </div>
      ) : null}
    </article>
  );
}
