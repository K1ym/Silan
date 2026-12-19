import { useState } from "react";
import { CaretDown, Folder, GitBranch, Lock, ShieldCheck, WarningCircle } from "@/ui/icons";
import type {
  DaemonWorkstream,
  ProviderProbeOverview,
  SpendSummaryResponse,
} from "@/api/silanTypes";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import type {
  BotRecord,
  ConversationTurn,
  Persona,
  SpaceItem,
  WhiteBoxMemory,
} from "@/types/domain";

function shortFolder(folder: string): string {
  const parts = folder.split("/").filter(Boolean);
  return parts.length <= 2 ? folder : parts.slice(-2).join("/");
}

/**
 * Flat macOS/Linear-Grade Context Inspector (Zero Card-in-Card Soup):
 * - Outer `.mat-sheet` is the sole architectural container; internal sections divide cleanly
 *   via quiet full-bleed hairlines (`divide-y divide-line-soft`) and generous spacing.
 * - RT-3: Mirrors `packages/memory/src/disclosure.ts:135` compartment isolation strictly.
 * - RT-6: Surfaces per-section daemon read failures honestly.
 */
export function ContextSurface({
  space,
  persona,
  bots,
  activeTurn,
  memories,
  workstreams,
  spendSummary,
  providerOverview,
  sectionErrors,
  onOpenSettings,
}: {
  space: SpaceItem | null;
  persona: Persona;
  bots: BotRecord[];
  activeTurn: Extract<ConversationTurn, { role: "agent" }> | null;
  memories: WhiteBoxMemory[];
  workstreams: DaemonWorkstream[];
  spendSummary: SpendSummaryResponse | null;
  providerOverview: ProviderProbeOverview | null;
  sectionErrors: DaemonSectionErrors;
  onOpenSettings: () => void;
}) {
  const [expandedCiteId, setExpandedCiteId] = useState<string | null>(null);

  const matchedBot = persona.isRole
    ? bots.find((b) => b.id === persona.botId || b.id === persona.id)
    : null;
  const botShareMap = new Map(bots.map((b) => [b.id, b.discloseToBrain]));

  const scopedMemories = memories.filter((m) => {
    if (m.status === "archived") return false;
    if (matchedBot) {
      if (!space) return m.group === "bot" && m.botId === matchedBot.id;
      if (m.group === "botInSpace") return m.botId === matchedBot.id && m.spaceId === space.id;
      if (m.group === "bot") return m.botId === matchedBot.id && matchedBot.shareOwnPrivateInSpaces === true;
      if (m.group === "space") return m.spaceId === space.id && !matchedBot.blindReview;
      if (m.group === "global") return !matchedBot.blindReview && matchedBot.crossSpaceFacts === true;
      return false;
    }

    const brainAllowed = !m.botId || botShareMap.get(m.botId) !== false;
    if (!brainAllowed) return false;
    if (!space) return m.group === "global" || m.group === "bot";
    return (
      m.group === "global" ||
      m.group === "bot" ||
      (m.group === "space" && m.spaceId === space.id) ||
      (m.group === "botInSpace" && m.spaceId === space.id)
    );
  });

  const activeWorkstreams = space
    ? workstreams.filter((w) => w.lifecycleState !== "archived")
    : [];
  const citations = activeTurn?.citations ?? [];
  const dailySpent = spendSummary?.dailySpentUsd;
  const dailyLimit = spendSummary?.budget?.dailyLimitUsd;
  const spendPct =
    dailySpent !== undefined && dailyLimit && dailyLimit > 0
      ? Math.min(100, Math.round((dailySpent / dailyLimit) * 100))
      : 0;
  const configuredCount = providerOverview?.configuredProviders?.length ?? 0;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line-soft">
      {/* Band 1: Identity & Compartment Boundary */}
      <section className="px-4 py-4">
        <div className="mb-2 text-meta font-medium text-ink-3">对话边界</div>
        <div className="flex items-center justify-between gap-2 text-ui">
          <span className="font-medium text-ink">{persona.name}</span>
          <span className="rounded-full bg-inset px-2 py-0.5 text-meta text-ink-2">
            {space ? space.name : persona.isRole ? "Bot 1v1 私有舱" : "无归属单次提问"}
          </span>
        </div>
        <p className="mt-1.5 text-meta leading-relaxed text-ink-3">
          {matchedBot
            ? matchedBot.disclosureLabel
            : space
              ? "Silan 主脑全知视角（遵守 Bot 隐私退出开关与当前空间隔离）"
              : "不挂载任何空间文件，仅执行单次快速问答"}
        </p>
        {space && (
          <div
            className="mt-2.5 flex items-center gap-1.5 font-mono text-micro text-ink-3"
            title={space.mountedFolders.join(" · ") || undefined}
          >
            <Folder size={12.5} className="shrink-0 text-accent-ink" />
            <span className="truncate">
              {space.mountedFolders.length > 0
                ? space.mountedFolders.map(shortFolder).join(" · ")
                : "未挂载本地目录"}
            </span>
          </div>
        )}
      </section>

      {/* Band 2: Exact Citations Used in Active Turn */}
      <section className="px-4 py-4">
        <div className="mb-2 flex items-center justify-between text-meta font-medium text-ink-3 tabular-nums">
          <span>记忆引用 · {citations.length}</span>
          {activeTurn && <span className="font-normal">服务端真源</span>}
        </div>

        {!activeTurn ? (
          <p className="text-meta text-ink-3">发送消息后，此处会显示该轮真实命中的记忆证据。</p>
        ) : citations.length === 0 ? (
          <p className="text-meta text-ink-3">本轮未引用历史记忆（0 条命中）。</p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {citations.map((cite) => {
              const expanded = expandedCiteId === cite.id;
              return (
                <div key={cite.id}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedCiteId((cur) => (cur === cite.id ? null : cite.id))}
                    className="-mx-2 flex h-8 w-[calc(100%+16px)] items-center gap-2 rounded-row px-2 text-left transition-colors hover:bg-hover"
                  >
                    <span className="size-1.5 shrink-0 rounded-full bg-accent" />
                    <span className="min-w-0 flex-1 truncate text-ui text-ink">{cite.title}</span>
                    <span className="shrink-0 rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-3">
                      {cite.scope}
                    </span>
                    <CaretDown
                      size={12}
                      className={`shrink-0 text-ink-4 transition-transform duration-fast ${expanded ? "rotate-180" : ""}`}
                    />
                  </button>
                  {expanded && (
                    <div className="mb-1.5 ml-3 border-l-2 border-line-strong py-1 pl-3 text-meta leading-composer text-ink-2">
                      {cite.evidenceQuote || "该条记忆命中于 L0 核心语境"}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Band 3: Scoped Active Memories & Workstream Bindings */}
      <section className="px-4 py-4">
        <div className="mb-2 text-meta font-medium text-ink-3 tabular-nums">
          作用域内活跃记忆{!sectionErrors.memories && ` · ${scopedMemories.length}`}
        </div>

        {sectionErrors.memories ? (
          <div className="flex items-start gap-2 rounded-row border border-line-danger bg-red-tint px-3 py-2 text-meta text-ink">
            <WarningCircle size={14} className="mt-0.5 shrink-0 text-red" />
            <span>记忆窗口读取失败（{sectionErrors.memories}），当前无法确认活跃记忆列表。</span>
          </div>
        ) : scopedMemories.length === 0 ? (
          <p className="text-meta text-ink-3">当前隔舱暂无活跃记忆。</p>
        ) : (
          <div className="divide-y divide-line-soft">
            {scopedMemories.slice(0, 6).map((m) => (
              <div key={m.id} className="py-2.5 first:pt-0.5 last:pb-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-ui font-medium text-ink">{m.title}</span>
                  <span className="shrink-0 text-micro text-ink-3">{m.scopeLabel}</span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-meta leading-relaxed text-ink-3">
                  {m.statement}
                </p>
              </div>
            ))}
          </div>
        )}

        {activeWorkstreams.length > 0 && (
          <div className="mt-4 border-t border-line-soft pt-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-meta font-medium text-ink-3">
              <GitBranch size={12.5} />
              <span>工作流绑定 · {activeWorkstreams.length}</span>
            </div>
            <div className="flex flex-col gap-1">
              {activeWorkstreams.map((ws) => (
                <div key={ws.id} className="flex items-center justify-between py-1 text-meta">
                  <span className="truncate text-ink">{ws.label}</span>
                  <span className="font-mono text-micro text-ink-3">gen {ws.generation}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Band 4: Honest Sovereign Budget & Provider Status */}
      <section className="px-4 py-4">
        <div className="mb-2.5 flex items-center gap-1.5 text-meta font-medium text-ink-3">
          <Lock size={12.5} />
          <span>预算与通道主权</span>
        </div>

        <div className="flex flex-col gap-2.5 text-meta">
          <div>
            <div className="flex items-center justify-between">
              <span className="text-ink-3">UTC 今日花费 / 上限</span>
              <span className="font-mono text-ink tabular-nums">
                {sectionErrors.spend && !spendSummary
                  ? "读取失败"
                  : dailySpent !== undefined && dailyLimit !== undefined
                    ? `$${dailySpent.toFixed(2)} / $${dailyLimit.toFixed(2)}`
                    : "暂无记录"}
              </span>
            </div>
            {dailySpent !== undefined && dailyLimit !== undefined && (
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-inset">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-slow"
                  style={{ width: `${spendPct}%` }}
                />
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-3">云端模型通道</span>
            {sectionErrors.providers ? (
              <span className="inline-flex items-center gap-1 text-red">
                <WarningCircle size={12.5} />
                探测失败
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-ink-2">
                <ShieldCheck size={12.5} className="text-ink-3" />
                {configuredCount > 0 ? `已就绪 ${configuredCount} 条` : "未配置（仅本地语境）"}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            className="mt-0.5 self-start text-meta font-medium text-accent-ink hover:underline"
          >
            前往设置管理凭据与审计 →
          </button>
        </div>
      </section>
    </div>
  );
}
