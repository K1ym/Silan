import { useEffect, useState } from "react";
import { Check, GitBranch, Plus, Robot, X } from "@/ui/icons";
import type { DaemonSpaceBot, DaemonWorkstream } from "@/api/silanTypes";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ActionOutcome, SpaceCommitment, SpaceDeliberation } from "@/types/domain";
import { cn } from "@/lib/cn";

export function SpaceMandatePanel({
  deliberations,
  commitments,
  spaceBots = [],
  workstreams = [],
  rulingJump = null,
  onAddDeliberation,
  onToggleCommitment,
  onNotify,
  onClose,
}: {
  deliberations: SpaceDeliberation[];
  commitments: SpaceCommitment[];
  spaceBots?: DaemonSpaceBot[];
  workstreams?: DaemonWorkstream[];
  rulingJump?: { id: string; nonce: number } | null;
  onAddDeliberation: (chosen: string, flipCondition: string) => Promise<ActionOutcome> | void;
  onToggleCommitment: (id: string) => void;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState("");
  const [flip, setFlip] = useState("");
  const [saving, setSaving] = useState(false);
  const [subTab, setSubTab] = useState<"rulings" | "commitments" | "team">("rulings");

  useEffect(() => {
    if (rulingJump && rulingJump.nonce > 0) {
      setSubTab("rulings");
    }
  }, [rulingJump]);

  const activeWorkstreams = workstreams.filter((w) => w.lifecycleState !== "archived");

  const submit = async () => {
    if (saving) return;
    const c = chosen.trim();
    const f = flip.trim();
    if (!c || !f) return;
    if (redactAllSecrets(`${c}\n${f}`).redactedCount > 0) {
      setChosen("");
      setFlip("");
      onNotify?.("检测到疑似明文凭据，已阻止写入空间裁决");
      return;
    }
    setSaving(true);
    const res = await onAddDeliberation(c, f);
    setSaving(false);
    if (res && !res.ok) {
      return;
    }
    setChosen("");
    setFlip("");
    setAdding(false);
  };

  return (
    <div className="mat-card anim-fade-up mb-7 overflow-hidden rounded-drawer">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5">
        <div className="flex items-center gap-1 text-meta">
          {(
            [
              { id: "rulings", label: `生效裁决 (${deliberations.length})` },
              { id: "commitments", label: `承诺 (${commitments.filter((c) => !c.done).length})` },
              { id: "team", label: `挂载 Bot (${spaceBots.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={cn(
                "rounded-control px-2 py-1 transition-colors",
                subTab === t.id
                  ? "bg-hover-2 font-medium text-ink"
                  : "text-ink-3 hover:bg-hover hover:text-ink",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          {subTab === "rulings" && (
            <button
              type="button"
              onClick={() => setAdding((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta text-ink-2 hover:bg-hover hover:text-ink"
            >
              <Plus size={13} />
              <span>记录裁决</span>
            </button>
          )}
          <button
            type="button"
            aria-label="收起裁决与约定"
            onClick={onClose}
            className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {subTab === "rulings" && (
        <div className="divide-y divide-line-soft px-4">
          {adding && (
            <div className="flex flex-col gap-2 py-3.5">
              <Input
                uiSize="sm"
                tone="page"
                value={chosen}
                onChange={(e) => setChosen(e.target.value)}
                placeholder="裁决结论（例如：所有新接口严格校验 Zod 契约）"
                aria-label="裁决结论"
              />
              <Input
                uiSize="sm"
                tone="page"
                value={flip}
                onChange={(e) => setFlip(e.target.value)}
                placeholder="翻案前提（什么新证据出现时应当推翻重议？）"
                aria-label="翻案前提"
              />
              <div className="flex justify-end gap-1.5">
                <Button variant="ghost" size="sm" onClick={() => setAdding(false)}>
                  取消
                </Button>
                <Button variant="primary" size="sm" disabled={saving || !chosen.trim() || !flip.trim()} onClick={() => void submit()}>
                  落盘裁决
                </Button>
              </div>
            </div>
          )}

          {deliberations.length === 0 && !adding ? (
            <div className="py-5 text-ui text-ink-3">当前空间尚未记录显式裁决。</div>
          ) : (
            deliberations.map((d) => {
              const highlighted = rulingJump?.id === d.id;
              return (
                <div
                  key={d.id}
                  className={cn(
                    "py-3.5",
                    highlighted && "-mx-2 rounded-row bg-accent-tint px-2",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-ui font-medium text-ink">{d.chosen}</div>
                    <span className="shrink-0 text-meta text-ink-3">{d.dateLabel}</span>
                  </div>
                  {d.rejected && (
                    <div className="mt-1 text-meta text-ink-3">舍弃 / 依据：{d.rejected}</div>
                  )}
                  <div className="mt-1.5 border-l-2 border-line-strong pl-2 text-meta text-ink-2">
                    翻案前提：{d.flipCondition}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {subTab === "commitments" && (
        <div className="divide-y divide-line-soft px-4">
          {commitments.length === 0 ? (
            <div className="py-5 text-ui text-ink-3">当前空间暂无关联承诺。</div>
          ) : (
            commitments.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onToggleCommitment(c.id)}
                className="flex w-full items-center gap-2.5 py-3 text-left transition-colors hover:bg-hover"
              >
                <span
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-badge transition-colors",
                    c.done ? "bg-ink text-surface" : "border border-line-strong",
                  )}
                >
                  {c.done && <Check size={11} weight="bold" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className={cn("text-ui", c.done ? "line-through text-ink-3" : "text-ink")}>
                    {c.title}
                  </div>
                  <div className="text-meta text-ink-3">
                    {c.direction === "owed_by_me" ? "我欠对方" : "对方欠我"}
                    {c.counterparty ? ` · ${c.counterparty}` : ""}
                  </div>
                </div>
                <span className="shrink-0 font-mono text-meta text-ink-3">{c.status}</span>
              </button>
            ))
          )}
        </div>
      )}

      {subTab === "team" && (
        <div className="flex flex-col gap-4 px-4 py-3.5">
          <div>
            <div className="mb-2 flex items-center gap-1.5 text-meta font-medium text-ink-3">
              <Robot size={13} />
              <span>已挂载到此空间的 Bot</span>
            </div>
            {spaceBots.length === 0 ? (
              <p className="text-ui text-ink-3">
                尚未挂载专职 Bot，在对话中直接 @Bot 即可零门槛自动挂载。
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {spaceBots.map((sb) => (
                  <span
                    key={sb.botId}
                    className="inline-flex items-center gap-1.5 rounded-full border border-line bg-page px-2.5 py-1 text-meta text-ink"
                  >
                    <span className="font-medium">{sb.bot?.name ?? sb.botId}</span>
                    {sb.bot?.handle && <span className="font-mono text-ink-3">@{sb.bot.handle}</span>}
                    {sb.autoAttached && <span className="text-micro text-accent-ink">自动挂载</span>}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-line-soft pt-3">
            <div className="mb-2 flex items-center gap-1.5 text-meta font-medium text-ink-3">
              <GitBranch size={13} />
              <span>工作流绑定（{activeWorkstreams.length}）</span>
            </div>
            {activeWorkstreams.length === 0 ? (
              <p className="text-ui text-ink-3">当前空间暂无工作流绑定。</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {activeWorkstreams.map((ws) => (
                  <div
                    key={ws.id}
                    className="flex items-center justify-between rounded-row bg-page px-3 py-2 text-meta shadow-hairline"
                  >
                    <span className="font-medium text-ink">{ws.label}</span>
                    <span className="font-mono text-ink-3">gen {ws.generation}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
