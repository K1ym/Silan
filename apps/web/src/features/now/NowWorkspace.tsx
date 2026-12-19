import { useEffect, useState } from "react";
import { Check, CheckCircle, Compass, Scales, ShieldWarning, Warning, X } from "@/ui/icons";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { Button } from "@/ui/Button";
import type {
  ActionOutcome,
  MemoryConflict,
  SpaceCommitment,
  SpaceDeliberation,
  SpaceItem,
} from "@/types/domain";
import { cn } from "@/lib/cn";

/**
 * Real Triage Inbox (`此刻` — 100% Real Web-Live Data, Zero Mock Cards):
 * - Pending Ring-0 External Effect Approvals (`GET /api/effects`, Proposed/Prepared)
 * - Flipped Deliberations across Spaces (real `status === "flipped"`)
 * - Pending Memory Conflicts (`GET /api/memory/conflicts`)
 * - Bidirectional Commitments Ledger (`GET /api/commitments`, supports `fulfilled -> accepted` reopen)
 */
export function NowWorkspace({
  spaces,
  commitments,
  conflicts,
  effects = [],
  delibsBySpace,
  commitJump = null,
  onToggleCommitment,
  onResolveConflict,
  onDecideEffect,
  onOpenSpace,
  onNotify,
}: {
  spaces: SpaceItem[];
  commitments: SpaceCommitment[];
  conflicts: MemoryConflict[];
  effects?: DaemonEffectSummary[];
  delibsBySpace: Record<string, SpaceDeliberation[]>;
  commitJump?: { id: string; nonce: number } | null;
  onToggleCommitment: (id: string) => Promise<ActionOutcome>;
  onResolveConflict: (cf: MemoryConflict, action: "adopt" | "ignore") => Promise<ActionOutcome>;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onOpenSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void;
}) {
  const [showCompleted, setShowCompleted] = useState(false);
  const [busyEffectId, setBusyEffectId] = useState<string | null>(null);

  const spaceNames = Object.fromEntries(spaces.map((s) => [s.id, s.name]));
  const pendingEffects = effects.filter((e) => e.state === "Proposed" || e.state === "Prepared");
  const flippedDelibs = Object.values(delibsBySpace)
    .flat()
    .filter((d) => d.status === "flipped");

  const openCommits = commitments.filter((c) => !c.done);
  const doneCommits = commitments.filter((c) => c.done);
  const visibleCommits = showCompleted ? commitments : openCommits;
  const mineCommits = visibleCommits.filter((c) => c.direction === "owed_by_me");
  const owedCommits = visibleCommits.filter((c) => c.direction === "owed_to_me");

  useEffect(() => {
    if (!commitJump) return;
    const hit = commitments.find((c) => c.id === commitJump.id);
    if (hit?.done) setShowCompleted(true);
  }, [commitJump, commitments]);

  const isEmpty =
    pendingEffects.length === 0 &&
    conflicts.length === 0 &&
    flippedDelibs.length === 0 &&
    openCommits.length === 0;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-page">
      <div className="anim-fade-up mx-auto w-full max-w-[740px] px-5 pt-7 pb-20 md:px-8 md:pt-10">
        <div className="mb-7 flex items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-display font-title tracking-display leading-display text-ink md:text-display-lg">
              此刻
            </h1>
            <p className="mt-1 text-ui text-ink-3">
              只呈现需要你知情、审批、裁决或履约的真实事项。
            </p>
          </div>
          {doneCommits.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCompleted((v) => !v)}
              className="text-meta text-ink-3 transition-colors hover:text-ink"
            >
              {showCompleted ? "隐藏已完成" : `查看已完成 (${doneCommits.length})`}
            </button>
          )}
        </div>

        {isEmpty && !showCompleted ? (
          <div className="mat-card rounded-chin px-6 py-12 text-center">
            <Compass size={24} className="mx-auto text-ink-4" />
            <p className="mt-3 text-read font-medium text-ink">此刻清净，无待审批、裁决或未完承诺</p>
            <p className="mt-1 text-ui text-ink-3">
              当外部写入待审批、承诺待履约、产生记忆冲突或裁决前提被推翻时，它们会在这里自然浮现。
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-8">
            {/* 0. Pending Ring-0 External Effect Approvals */}
            {pendingEffects.length > 0 && onDecideEffect && (
              <section>
                <div className="mb-3 flex items-center gap-1.5 text-meta font-medium text-amber">
                  <ShieldWarning size={13.5} />
                  <span>待审批外部动作 ({pendingEffects.length})</span>
                </div>
                <div className="flex flex-col gap-3">
                  {pendingEffects.map((eff) => {
                    const busy = busyEffectId === eff.effectId;
                    return (
                      <div key={eff.effectId} className="mat-card rounded-drawer p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-badge bg-amber-tint px-1.5 py-0.5 font-mono text-micro text-amber">
                                {eff.state}
                              </span>
                              <span className="font-mono text-ui text-ink">{eff.effectId}</span>
                            </div>
                            <div className="mt-1 text-meta text-ink-3">
                              {eff.spaceId ? `${spaceNames[eff.spaceId] ?? eff.spaceId} · ` : ""}
                              端口 {eff.portId} → {eff.sinkId}（{eff.effectiveClass}）
                            </div>
                            {eff.targetPath && (
                              <div className="mt-1 truncate font-mono text-micro text-ink-2">
                                {eff.targetPath}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                setBusyEffectId(eff.effectId);
                                void onDecideEffect(eff.effectId, "cancel").then((r) => {
                                  setBusyEffectId(null);
                                  onNotify(r.message);
                                });
                              }}
                            >
                              <X size={13} />
                              <span>撤销</span>
                            </Button>
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                setBusyEffectId(eff.effectId);
                                void onDecideEffect(eff.effectId, "authorize").then((r) => {
                                  setBusyEffectId(null);
                                  onNotify(r.message);
                                });
                              }}
                            >
                              <Check size={13} weight="bold" />
                              <span>批准授权</span>
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 1. Flipped Deliberations */}
            {flippedDelibs.length > 0 && (
              <section>
                <div className="mb-3 flex items-center gap-1.5 text-meta font-medium text-amber">
                  <Scales size={13.5} />
                  <span>前提已翻案的裁决 ({flippedDelibs.length})</span>
                </div>
                <div className="flex flex-col gap-3">
                  {flippedDelibs.map((d) => (
                    <div key={d.id} className="mat-card rounded-drawer p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="text-ui font-medium text-ink">{d.chosen}</div>
                        <button
                          type="button"
                          onClick={() => onOpenSpace(d.spaceId)}
                          className="shrink-0 text-meta text-accent-ink hover:underline"
                        >
                          进入 {spaceNames[d.spaceId] ?? d.spaceId}
                        </button>
                      </div>
                      <p className="mt-1.5 text-meta text-ink-2">触发条件：{d.flipCondition}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 2. Real Memory Conflicts */}
            {conflicts.length > 0 && (
              <section>
                <div className="mb-3 flex items-center gap-1.5 text-meta font-medium text-amber">
                  <Warning size={13.5} />
                  <span>记忆冲突待裁决 ({conflicts.length})</span>
                </div>
                <div className="flex flex-col gap-3">
                  {conflicts.map((cf) => (
                    <div key={cf.id} className="mat-card rounded-drawer p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-ui font-medium text-ink">{cf.topic}</div>
                        {cf.reason && <span className="text-meta text-ink-3">{cf.reason}</span>}
                      </div>
                      <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                        <div className="rounded-popover bg-page p-3 text-meta shadow-hairline">
                          <div className="text-ink-3">条目 A · {cf.existing.space}</div>
                          <p className="mt-1 text-ink-2">{cf.existing.text}</p>
                        </div>
                        <div className="rounded-popover bg-page p-3 text-meta shadow-hairline">
                          <div className="text-ink-3">条目 B · {cf.incoming.space}</div>
                          <p className="mt-1 text-ink">{cf.incoming.text}</p>
                        </div>
                      </div>
                      <div className="mt-3 flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void onResolveConflict(cf, "ignore").then((r) => onNotify(r.message))}
                        >
                          忽略
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => void onResolveConflict(cf, "adopt").then((r) => onNotify(r.message))}
                        >
                          标记已裁决
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 3. Real Bidirectional Commitments Ledger */}
            {visibleCommits.length > 0 && (
              <section className="grid gap-6 sm:grid-cols-2">
                <div>
                  <div className="mb-2.5 text-meta font-medium text-ink-3">
                    我承诺推进 ({mineCommits.length})
                  </div>
                  <div className="mat-card divide-y divide-line-soft rounded-drawer px-3.5">
                    {mineCommits.length === 0 ? (
                      <div className="py-4 text-meta text-ink-3">暂无条目</div>
                    ) : (
                      mineCommits.map((c) => (
                        <CommitmentRow
                          key={c.id}
                          item={c}
                          spaceName={spaceNames[c.spaceId] ?? c.spaceId}
                          highlighted={commitJump?.id === c.id}
                          onToggle={() =>
                            void onToggleCommitment(c.id).then((r) => {
                              if (!r.ok) onNotify(r.message);
                            })
                          }
                          onOpenSpace={() => onOpenSpace(c.spaceId)}
                        />
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <div className="mb-2.5 text-meta font-medium text-ink-3">
                    对方承诺待跟进 ({owedCommits.length})
                  </div>
                  <div className="mat-card divide-y divide-line-soft rounded-drawer px-3.5">
                    {owedCommits.length === 0 ? (
                      <div className="py-4 text-meta text-ink-3">暂无条目</div>
                    ) : (
                      owedCommits.map((c) => (
                        <CommitmentRow
                          key={c.id}
                          item={c}
                          spaceName={spaceNames[c.spaceId] ?? c.spaceId}
                          highlighted={commitJump?.id === c.id}
                          onToggle={() =>
                            void onToggleCommitment(c.id).then((r) => {
                              if (!r.ok) onNotify(r.message);
                            })
                          }
                          onOpenSpace={() => onOpenSpace(c.spaceId)}
                        />
                      ))
                    )}
                  </div>
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function CommitmentRow({
  item,
  spaceName,
  highlighted,
  onToggle,
  onOpenSpace,
}: {
  item: SpaceCommitment;
  spaceName: string;
  highlighted: boolean;
  onToggle: () => void;
  onOpenSpace: () => void;
}) {
  const isTerminal = item.status === "released" || item.status === "cancelled";
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 py-3",
        highlighted && "-mx-2 rounded-row bg-accent-tint px-2",
      )}
    >
      <button
        type="button"
        disabled={isTerminal}
        aria-label={item.done ? `重新打开承诺 ${item.title}` : `完成承诺 ${item.title}`}
        onClick={onToggle}
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-badge transition-colors disabled:opacity-40",
          item.done ? "bg-ink text-surface" : "border border-line-strong hover:border-ink",
        )}
      >
        {item.done && <Check size={11} weight="bold" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className={cn("text-ui", item.done ? "line-through text-ink-3" : "text-ink")}>
          {item.title}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-meta text-ink-3">
          <button type="button" onClick={onOpenSpace} className="hover:text-ink hover:underline">
            {spaceName}
          </button>
          {item.counterparty && <span>· {item.counterparty}</span>}
          {item.done && (
            <span className="inline-flex items-center gap-0.5 text-green">
              <CheckCircle size={12} weight="duotone" />
              {item.status === "fulfilled" ? "已完成" : item.status === "released" ? "已免除" : "已取消"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
