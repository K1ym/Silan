import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBlindReview,
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { AsyncResult } from "effect/reactivity";
import { useLocale } from "gt-react";
import {
  CheckCircle2Icon,
  CheckIcon,
  GitCommitHorizontalIcon,
  LockIcon,
  ScaleIcon,
  ShieldAlertIcon,
  UnlockIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "../../../components/ChatMarkdown";
import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import { randomUUID } from "../../../lib/utils";
import { useAtomCommand } from "../../../state/use-atom-command";
import { silanBots } from "../botOperations";
import { SilanBotAvatar, SilanMonogramAvatar } from "../SilanBotAvatar";

const BLIND_REVIEW_COPY = {
  startError: {
    zh: "无法发起双轮盲评，请确认 Silan 模型已配置且群内至少有 2 位活跃席位。",
    en: "Could not start blind review. Check that Silan model is configured and at least 2 active seats are selected.",
  },
  dialogTitle: { zh: "发起双轮密封盲评", en: "Start 2-round blind review" },
  dialogDescription: {
    zh: "第 1 轮各席位密封独立初评（彼此不可见），齐交后原子解封进入第 2 轮交叉指瑕，最后由主持人一次性收口裁决。",
    en: "Round 1 runs sealed independent evaluations in isolation, then atomically unseals for Round 2 cross-critique and a single moderator verdict.",
  },
  subjectLabel: { zh: "待审标的 / 方案摘要", en: "Subject / proposal summary" },
  subjectPlaceholder: {
    zh: "描述要盲评的架构方案、PR 改动或关键权衡点…",
    en: "Describe the design, diff summary, or trade-off to evaluate…",
  },
  commitLabel: { zh: "关联 Commit（可选）", en: "Head commit (optional)" },
  commitPlaceholder: { zh: "如 4176507b", en: "e.g. 4176507b" },
  seatsLabel: { zh: "参评席位（选择 2–5 位）", en: "Reviewer seats (choose 2–5)" },
  notEnoughSeats: {
    zh: "当前群内活跃成员不足 2 位，请先添加成员后再发起盲评。",
    en: "At least 2 active group members are required to start a blind review.",
  },
  moderatorLabel: { zh: "收口主持人", en: "Moderator" },
  moderatorSilan: { zh: "Silan", en: "Silan" },
  moderatorFallbackLead: { zh: "群主理 Bot", en: "Group lead" },
  cancel: { zh: "取消", en: "Cancel" },
  starting: { zh: "正在启动盲评…", en: "Starting review…" },
  startRound1: { zh: "开始第 1 轮密封盲评", en: "Start Round 1 (Sealed)" },
  statusRound1: { zh: "第 1 轮 · 密封独立初评中", en: "Round 1 · Sealed independent review" },
  statusRound2: { zh: "第 2 轮 · 交叉指瑕中", en: "Round 2 · Cross-critique" },
  statusSynthesizing: { zh: "主持人收口裁决中", en: "Moderator synthesizing verdict" },
  statusConcluded: { zh: "双轮盲评已收口", en: "Blind review concluded" },
  statusCancelled: { zh: "已取消", en: "Cancelled" },
  cancelReview: { zh: "取消盲评", en: "Cancel" },
  cancelError: { zh: "取消盲评失败，请重试。", en: "Could not cancel blind review." },
  decideError: { zh: "提交拍板决策失败，请重试。", en: "Could not record owner decision." },
  round1Heading: { zh: "第 1 轮 · 密封独立初评", en: "Round 1 · Sealed independent review" },
  unsealedBadge: { zh: "已原子解封", en: "Unsealed" },
  sealedBadge: { zh: "密封保密中", en: "Sealed" },
  r1SubmittedSealed: { zh: "已密封提交", en: "Sealed" },
  r1SubmittedUnsealed: { zh: "已解封", en: "Unsealed" },
  abstained: { zh: "已弃权", en: "Abstained" },
  r1Evaluating: { zh: "独立审阅中…", en: "Evaluating…" },
  r1SealedHint: {
    zh: "初评已密封锁定，等待全部席位提交后同时解封。",
    en: "Opinion sealed until all seats submit.",
  },
  r1IsolatingHint: {
    zh: "正在隔离上下文中独立评审，无法看到他人观点…",
    en: "Reviewing independently in isolation…",
  },
  round2Heading: { zh: "第 2 轮 · 交叉指瑕（终轮）", en: "Round 2 · Cross-critique (final)" },
  r2Submitted: { zh: "已提交指瑕", en: "Critiqued" },
  r2Critiquing: { zh: "交叉核验中…", en: "Critiquing…" },
  r2PendingHint: {
    zh: "正在对照全部解封初评查找事实差错与遗漏边界…",
    en: "Cross-checking all unsealed Round 1 evaluations…",
  },
  verdictSuffix: { zh: " · 主持人收口裁决", en: " · Moderator verdict" },
  consensusHeading: { zh: "共识定案", en: "Consensus" },
  resolvedHeading: { zh: "已排除伪风险", en: "Resolved false risks" },
  ownerDecisionHeading: {
    zh: "真实路线分歧 · 待主理人拍板",
    en: "Strategic trade-off · Owner decision",
  },
  ownerDecidedBadge: { zh: "已拍板", en: "Decided" },
  chosenBtn: { zh: "已采纳", en: "Chosen" },
  chooseBtn: { zh: "一键拍板采纳", en: "Choose this option" },
  abstainPrefix: { zh: "本席弃权", en: "Abstained" },
  r1CountPrefix: { zh: "第 1 轮 ", en: "R1 " },
  r2CountPrefix: { zh: " · 第 2 轮 ", en: " · R2 " },
} as const;

type CopyKey = keyof typeof BLIND_REVIEW_COPY;
type BlindReviewCopy = { readonly [K in CopyKey]: string };

function useBlindReviewCopy(): { readonly isZh: boolean; readonly copy: BlindReviewCopy } {
  const isZh = useLocale()?.toLowerCase().startsWith("zh") ?? false;
  const copy = Object.fromEntries(
    (Object.keys(BLIND_REVIEW_COPY) as Array<CopyKey>).map((key) => [
      key,
      isZh ? BLIND_REVIEW_COPY[key].zh : BLIND_REVIEW_COPY[key].en,
    ]),
  ) as BlindReviewCopy;
  return { isZh, copy };
}

function formatAbstainText(
  copy: BlindReviewCopy,
  isZh: boolean,
  reason: string | undefined,
): string {
  if (!reason) return copy.abstainPrefix;
  return isZh ? `${copy.abstainPrefix}：${reason}` : `${copy.abstainPrefix}: ${reason}`;
}

function formatStatusLabel(status: SilanBlindReview["status"], copy: BlindReviewCopy): string {
  switch (status) {
    case "round1_sealed":
      return copy.statusRound1;
    case "round2_critique":
      return copy.statusRound2;
    case "synthesizing":
      return copy.statusSynthesizing;
    case "concluded":
      return copy.statusConcluded;
    case "cancelled":
      return copy.statusCancelled;
  }
}

export function StartBlindReviewDialog({
  open,
  onOpenChange,
  environmentId,
  group,
  botsById,
  initialSubject,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly initialSubject?: string | undefined;
}) {
  const { copy } = useBlindReviewCopy();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });

  const candidateBots: ReadonlyArray<SilanBotRosterEntry> = (() => {
    const ids = new Set<SilanBotId>(group.members.map((m) => m.botId));
    if (group.lead.kind === "bot") ids.add(group.lead.botId);
    const list: Array<SilanBotRosterEntry> = [];
    for (const id of ids) {
      const bot = botsById.get(id);
      if (bot && bot.lifecycle === "active" && bot.holds.length === 0) {
        list.push(bot);
      }
    }
    return list;
  })();

  const [subjectSummary, setSubjectSummary] = useState(
    () => initialSubject?.trim() || group.goal?.trim() || "",
  );
  const [headCommit, setHeadCommit] = useState("");
  const [selectedSeats, setSelectedSeats] = useState<ReadonlyArray<SilanBotId>>(() =>
    candidateBots.slice(0, 5).map((b) => b.id),
  );
  const [moderatorMode, setModeratorMode] = useState<"silan" | "lead">("silan");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const toggleSeat = (botId: SilanBotId) => {
    setSelectedSeats((prev) => {
      if (prev.includes(botId)) {
        return prev.filter((id) => id !== botId);
      }
      if (prev.length >= 5) return prev;
      return [...prev, botId];
    });
  };

  const canStart =
    !submitting &&
    subjectSummary.trim().length > 0 &&
    selectedSeats.length >= 2 &&
    selectedSeats.length <= 5;

  const handleSubmit = async () => {
    if (!canStart) return;
    setSubmitting(true);
    setErrorMessage(null);
    const moderator: SilanProjectLead = moderatorMode === "lead" ? group.lead : { kind: "silan" };
    const trimmedCommit = headCommit.trim();
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "startBlindReview",
          groupId: group.id,
          expectedRevision: group.revision,
          subject: {
            summary: subjectSummary.trim(),
            ...(trimmedCommit.length > 0 ? { headCommit: trimmedCommit } : {}),
          },
          seatBotIds: selectedSeats,
          moderator,
        },
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(res)) {
      setErrorMessage(copy.startError);
      return;
    }
    onOpenChange(false);
  };

  const leadBotName =
    group.lead.kind === "bot"
      ? (botsById.get(group.lead.botId)?.name ?? copy.moderatorFallbackLead)
      : copy.moderatorSilan;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-135">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{copy.dialogTitle}</span>
          </DialogTitle>
          <DialogDescription>{copy.dialogDescription}</DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{copy.subjectLabel}</span>
              <textarea
                value={subjectSummary}
                onChange={(e) => setSubjectSummary(e.target.value)}
                rows={4}
                maxLength={4000}
                placeholder={copy.subjectPlaceholder}
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{copy.commitLabel}</span>
              <Input
                value={headCommit}
                onChange={(e) => setHeadCommit(e.target.value)}
                maxLength={128}
                placeholder={copy.commitPlaceholder}
              />
            </label>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">{copy.seatsLabel}</span>
                <span className="text-muted-foreground">
                  {selectedSeats.length} / {Math.min(5, candidateBots.length)}
                </span>
              </div>
              {candidateBots.length < 2 ? (
                <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {copy.notEnoughSeats}
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {candidateBots.map((bot) => {
                    const checked = selectedSeats.includes(bot.id);
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => toggleSeat(bot.id)}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                          checked
                            ? "border-primary bg-primary/10 font-medium text-foreground"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <SilanBotAvatar seed={bot.avatar.seed} state="idle" size={16} />
                        <span>{bot.name}</span>
                        {checked ? <CheckIcon className="size-3 text-primary" /> : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {group.lead.kind === "bot" ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium text-foreground">{copy.moderatorLabel}</span>
                <button
                  type="button"
                  onClick={() => setModeratorMode("silan")}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 ${
                    moderatorMode === "silan"
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {copy.moderatorSilan}
                </button>
                <button
                  type="button"
                  onClick={() => setModeratorMode("lead")}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 ${
                    moderatorMode === "lead"
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {leadBotName}
                </button>
              </div>
            ) : null}

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>
            {copy.cancel}
          </Button>
          <Button variant="default" disabled={!canStart} onClick={() => void handleSubmit()}>
            <LockIcon className="size-3.5" />
            {submitting ? copy.starting : copy.startRound1}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function GroupBlindReviewCard({
  environmentId,
  group,
  botsById,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly cwd: string | undefined;
}) {
  const { isZh, copy } = useBlindReviewCopy();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedRound1, setExpandedRound1] = useState(true);
  const [expandedRound2, setExpandedRound2] = useState(true);

  const review = group.activeBlindReview ?? group.blindReviews?.[0] ?? null;
  if (!review) return null;

  const inFlight =
    review.status === "round1_sealed" ||
    review.status === "round2_critique" ||
    review.status === "synthesizing";
  const round1SubmittedCount = review.round1.filter(
    (entry) => entry.status === "submitted" || entry.status === "abstained",
  ).length;
  const round2SubmittedCount = review.round2.filter(
    (entry) => entry.status === "submitted" || entry.status === "abstained",
  ).length;

  const moderatorName =
    review.moderator.kind === "silan"
      ? copy.moderatorSilan
      : (botsById.get(review.moderator.botId)?.name ?? String(review.moderator.botId));

  const progressText =
    `${copy.r1CountPrefix}${round1SubmittedCount}/${review.seatBotIds.length}` +
    (review.round2.length > 0
      ? `${copy.r2CountPrefix}${round2SubmittedCount}/${review.seatBotIds.length}`
      : "");

  const handleCancel = async () => {
    if (busyAction !== null) return;
    setBusyAction("cancel");
    setErrorMsg(null);
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "cancelBlindReview",
          groupId: group.id,
          expectedRevision: group.revision,
          reviewId: review.id,
        },
      },
    });
    setBusyAction(null);
    if (!AsyncResult.isSuccess(res)) {
      setErrorMsg(copy.cancelError);
    }
  };

  const handleChooseOwnerOption = async (optionId: string) => {
    if (busyAction !== null) return;
    setBusyAction(`decide:${optionId}`);
    setErrorMsg(null);
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "decideBlindReviewOwnerChoice",
          groupId: group.id,
          expectedRevision: group.revision,
          reviewId: review.id,
          optionId,
        },
      },
    });
    setBusyAction(null);
    if (!AsyncResult.isSuccess(res)) {
      setErrorMsg(copy.decideError);
    }
  };

  const consensusItems = review.synthesis ? [...new Set(review.synthesis.consensusItems)] : [];
  const resolvedItems = review.synthesis ? [...new Set(review.synthesis.resolvedItems)] : [];

  return (
    <section
      data-testid="group-blind-review-card"
      data-status={review.status}
      className="flex flex-col gap-3 rounded-2xl border border-border bg-card/60 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 font-medium text-primary">
              {review.status === "round1_sealed" ? (
                <LockIcon className="size-3" />
              ) : review.status === "concluded" ? (
                <CheckCircle2Icon className="size-3" />
              ) : (
                <ScaleIcon className="size-3" />
              )}
              <span>{formatStatusLabel(review.status, copy)}</span>
            </span>
            <span className="text-muted-foreground">{progressText}</span>
            {review.subject.headCommit ? (
              <span
                data-silan-mono=""
                className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground"
              >
                <GitCommitHorizontalIcon className="size-3" />
                {review.subject.headCommit.slice(0, 12)}
              </span>
            ) : null}
          </div>
          <p className="text-sm font-medium text-foreground">{review.subject.summary}</p>
        </div>

        {inFlight ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busyAction !== null}
            onClick={() => void handleCancel()}
          >
            <XIcon className="size-3.5" />
            {copy.cancelReview}
          </Button>
        ) : null}
      </div>

      {errorMsg ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMsg}
        </p>
      ) : null}

      <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background/70 p-3">
        <button
          type="button"
          onClick={() => setExpandedRound1((v) => !v)}
          className="flex cursor-pointer items-center justify-between text-xs font-medium text-foreground"
        >
          <span className="inline-flex items-center gap-1.5">
            {review.unsealedAt ? (
              <UnlockIcon className="size-3.5 text-muted-foreground" />
            ) : (
              <LockIcon className="size-3.5 text-primary" />
            )}
            <span>{copy.round1Heading}</span>
          </span>
          <span className="text-muted-foreground">
            {review.unsealedAt ? copy.unsealedBadge : copy.sealedBadge}
          </span>
        </button>

        {expandedRound1 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {review.round1.map((entry) => {
              const bot = botsById.get(entry.botId);
              const name = bot?.name ?? String(entry.botId);
              const seatStatusLabel =
                entry.status === "submitted"
                  ? entry.sealed
                    ? copy.r1SubmittedSealed
                    : copy.r1SubmittedUnsealed
                  : entry.status === "abstained"
                    ? copy.abstained
                    : copy.r1Evaluating;
              const sealedMessage =
                entry.status === "submitted"
                  ? copy.r1SealedHint
                  : entry.status === "abstained"
                    ? formatAbstainText(copy, isZh, entry.abstainReason)
                    : copy.r1IsolatingHint;
              return (
                <div
                  key={entry.botId}
                  data-testid={`blind-review-r1-${entry.botId}`}
                  className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card/40 p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <SilanBotAvatar seed={bot?.avatar.seed ?? "eng"} state="idle" size={18} />
                      <span>{name}</span>
                    </span>
                    <span className="text-2xs text-muted-foreground">{seatStatusLabel}</span>
                  </div>

                  {entry.sealed ? (
                    <p className="inline-flex items-center gap-1.5 text-muted-foreground">
                      <LockIcon className="size-3 shrink-0" />
                      <span>{sealedMessage}</span>
                    </p>
                  ) : entry.status === "abstained" ? (
                    <p className="text-muted-foreground">
                      {formatAbstainText(copy, isZh, entry.abstainReason)}
                    </p>
                  ) : (
                    <div className="text-foreground">
                      <ChatMarkdown text={entry.content ?? ""} cwd={cwd} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      {review.round2.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background/70 p-3">
          <button
            type="button"
            onClick={() => setExpandedRound2((v) => !v)}
            className="flex cursor-pointer items-center justify-between text-xs font-medium text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldAlertIcon className="size-3.5 text-muted-foreground" />
              <span>{copy.round2Heading}</span>
            </span>
            <span className="text-muted-foreground">
              {round2SubmittedCount}/{review.seatBotIds.length}
            </span>
          </button>

          {expandedRound2 ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {review.round2.map((entry) => {
                const bot = botsById.get(entry.botId);
                const name = bot?.name ?? String(entry.botId);
                const r2StatusLabel =
                  entry.status === "submitted"
                    ? copy.r2Submitted
                    : entry.status === "abstained"
                      ? copy.abstained
                      : copy.r2Critiquing;
                return (
                  <div
                    key={entry.botId}
                    data-testid={`blind-review-r2-${entry.botId}`}
                    className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card/40 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        <SilanBotAvatar seed={bot?.avatar.seed ?? "eng"} state="idle" size={18} />
                        <span>{name}</span>
                      </span>
                      <span className="text-2xs text-muted-foreground">{r2StatusLabel}</span>
                    </div>
                    {entry.status === "submitted" ? (
                      <div className="text-foreground">
                        <ChatMarkdown text={entry.critique ?? ""} cwd={cwd} />
                      </div>
                    ) : entry.status === "abstained" ? (
                      <p className="text-muted-foreground">
                        {formatAbstainText(copy, isZh, entry.abstainReason)}
                      </p>
                    ) : (
                      <p className="text-muted-foreground">{copy.r2PendingHint}</p>
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {review.synthesis ? (
        <div
          data-testid="blind-review-synthesis"
          className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3.5"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-foreground">
            {review.moderator.kind === "silan" ? (
              <SilanMonogramAvatar size={20} label={copy.moderatorSilan} />
            ) : (
              <SilanBotAvatar
                seed={botsById.get(review.moderator.botId)?.avatar.seed ?? "eng"}
                state="idle"
                size={20}
              />
            )}
            <ScaleIcon className="size-3.5 text-primary" />
            <span>{`${moderatorName}${copy.verdictSuffix}`}</span>
          </div>

          <div className="text-sm text-foreground">
            <ChatMarkdown text={review.synthesis.summary} cwd={cwd} />
          </div>

          {consensusItems.length > 0 ? (
            <div className="flex flex-col gap-1">
              <div className="text-xs font-medium text-foreground">{copy.consensusHeading}</div>
              <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                {consensusItems.map((item) => (
                  <li key={item} className="flex items-start gap-1.5">
                    <CheckIcon className="mt-0.5 size-3 shrink-0 text-primary" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {resolvedItems.length > 0 ? (
            <div className="flex flex-col gap-1">
              <div className="text-xs font-medium text-foreground">{copy.resolvedHeading}</div>
              <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                {resolvedItems.map((item) => (
                  <li key={item} className="flex items-start gap-1.5">
                    <span aria-hidden="true">·</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {review.synthesis.needsOwnerDecision ? (
            <div
              data-testid="blind-review-owner-decision"
              className="flex flex-col gap-2 rounded-lg border border-primary/40 bg-background p-3"
            >
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-primary">
                <span>{copy.ownerDecisionHeading}</span>
                {review.synthesis.needsOwnerDecision.chosenOptionId ? (
                  <span className="rounded bg-primary/10 px-1.5 py-0.5 text-2xs text-primary">
                    {copy.ownerDecidedBadge}
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-foreground">
                {review.synthesis.needsOwnerDecision.summary}
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {review.synthesis.needsOwnerDecision.options.map((opt) => {
                  const chosen = review.synthesis?.needsOwnerDecision?.chosenOptionId === opt.id;
                  return (
                    <div
                      key={opt.id}
                      className={`flex flex-col justify-between gap-2 rounded-lg border p-2.5 ${
                        chosen ? "border-primary bg-primary/5" : "border-border bg-card/40"
                      }`}
                    >
                      <div className="flex flex-col gap-0.5">
                        <div className="text-xs font-medium text-foreground">{opt.label}</div>
                        {opt.rationale ? (
                          <p className="text-2xs text-muted-foreground">{opt.rationale}</p>
                        ) : null}
                      </div>
                      <Button
                        size="xs"
                        variant={chosen ? "default" : "outline"}
                        disabled={busyAction !== null || chosen}
                        onClick={() => void handleChooseOwnerOption(opt.id)}
                      >
                        {chosen ? copy.chosenBtn : copy.chooseBtn}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
