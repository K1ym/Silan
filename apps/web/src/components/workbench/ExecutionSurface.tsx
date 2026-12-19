import { useMemo, useState } from "react";
import { ArrowSquareOut, CaretDown, Check, Globe, ShieldWarning, X } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { Input } from "@/ui/Input";
import { SilanLogo } from "@/ui/SilanLogo";
import type { ActionOutcome, ConversationTurn, Persona } from "@/types/domain";
import { cn } from "@/lib/cn";

const SAFE_URL_RE = /https?:\/\/[^\s)）\]】"'<>]+/g;
const SAFE_EFFECT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function extractSafeLinks(text: string): string[] {
  const raw = text.match(SAFE_URL_RE) ?? [];
  const out: string[] = [];
  for (const candidate of raw) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        if (!out.includes(parsed.toString())) out.push(parsed.toString());
      }
    } catch {
      /* skip malformed */
    }
  }
  return out.slice(0, 6);
}

/**
 * Flat Hairline Execution, Approvals & Browser Surface (Zero card-in-card clutter):
 * - Band 1: Live execution lifecycle & real `modelResult.usage` + L0/L1 telemetry.
 * - Band 2: Real Ring-0 Effects Approvals Feed (`GET /api/effects`) with 1-click Authorize / Cancel.
 * - Band 3: Honest Browser / Computer-Use viewport frame + real extracted links.
 */
export function ExecutionSurface({
  inFlight,
  activeTurn,
  effects = [],
  effectsError,
  onDecideEffect,
  onOpenSettings,
  onNotify,
}: {
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  activeTurn: Extract<ConversationTurn, { role: "agent" }> | null;
  effects?: DaemonEffectSummary[];
  effectsError?: string;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
}) {
  const [manualOpen, setManualOpen] = useState(false);
  const [effectIdInput, setEffectIdInput] = useState("");
  const [effectBusyId, setEffectBusyId] = useState<string | null>(null);

  const pendingEffects = useMemo(
    () => effects.filter((e) => e.state === "Proposed" || e.state === "Prepared"),
    [effects],
  );
  const recentEffects = useMemo(
    () => effects.filter((e) => e.state !== "Proposed" && e.state !== "Prepared").slice(0, 5),
    [effects],
  );

  const links = useMemo(() => {
    if (!activeTurn || activeTurn.content.kind !== "answer") return [];
    return extractSafeLinks(activeTurn.content.text);
  }, [activeTurn]);

  const executeEffectDecision = async (id: string, action: "authorize" | "cancel") => {
    setEffectBusyId(id);
    try {
      if (onDecideEffect) {
        const res = await onDecideEffect(id, action);
        onNotify(res.message);
      } else if (action === "authorize") {
        const res = await silanClient.authorizeEffect(id);
        onNotify(`效果 ${id} 已授权（当前状态：${String(res.effect?.state ?? "Authorized")}）`);
      } else {
        const res = await silanClient.cancelEffect(id);
        onNotify(`效果 ${id} 已撤销（终态：${res.state}）`);
      }
    } catch (err) {
      onNotify(`效果处理失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setEffectBusyId(null);
    }
  };

  const handleManualEffectAction = async (action: "authorize" | "cancel") => {
    const id = effectIdInput.trim();
    if (!id) return;
    if (redactAllSecrets(id).redactedCount > 0 || !SAFE_EFFECT_ID_RE.test(id)) {
      setEffectIdInput("");
      onNotify("效果编号格式无效或包含疑似明文凭据，已拦截请求");
      return;
    }
    await executeEffectDecision(id, action);
    setEffectIdInput("");
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line-soft">
      {/* Band 1: Real Execution Lifecycle & Model Usage */}
      <section className="px-4 py-4">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-meta font-medium text-ink-3">执行状态</span>
          {activeTurn && !inFlight && (
            <span className="rounded-full bg-inset px-2 py-0.5 font-mono text-micro text-ink-3">
              {activeTurn.liveMode === "model" ? "模型回复" : "仅本地语境"}
            </span>
          )}
        </div>

        {inFlight ? (
          <div className="flex items-center gap-3 py-1">
            <SilanLogo size={34} variant="quarter-glass" state="thinking" className="shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-ui font-medium text-ink">{inFlight.speaker.name} 思考中</div>
              <p className="mt-0.5 truncate text-meta text-ink-3">{inFlight.prompt}</p>
            </div>
          </div>
        ) : activeTurn ? (
          <>
            <div className="text-ui font-medium text-ink">
              {activeTurn.speaker}
              {activeTurn.speakerHandle && (
                <span className="ml-1.5 font-mono text-meta font-normal text-ink-3">
                  {activeTurn.speakerHandle}
                </span>
              )}
            </div>

            <div className="mt-3 flex items-center divide-x divide-line-soft border-y border-line-soft py-2.5 text-meta tabular-nums">
              <div className="flex-1 pr-3">
                <div className="text-ink-3">L0 引用命中</div>
                <div className="mt-0.5 font-mono text-base text-ink">{activeTurn.citations.length} 条</div>
              </div>
              <div className="flex-1 px-3">
                <div className="text-ink-3">L1 记忆索引</div>
                <div className="mt-0.5 font-mono text-base text-ink">{activeTurn.l1Count} 条</div>
              </div>
              {activeTurn.cachedRatio !== null && activeTurn.cachedRatio !== undefined && (
                <div className="flex-1 pl-3">
                  <div className="text-ink-3">提示缓存</div>
                  <div className="mt-0.5 font-mono text-base text-ink">
                    {Math.round(activeTurn.cachedRatio * 100)}%
                  </div>
                </div>
              )}
            </div>

            {(activeTurn.inputTokens !== null && activeTurn.inputTokens !== undefined) && (
              <div className="mt-2 flex items-center justify-between font-mono text-micro text-ink-3 tabular-nums">
                <span>
                  输入 {activeTurn.inputTokens}t · 输出 {activeTurn.outputTokens ?? 0}t
                </span>
                {activeTurn.costUsd !== null && activeTurn.costUsd !== undefined && (
                  <span>${activeTurn.costUsd.toFixed(4)}</span>
                )}
              </div>
            )}

            {activeTurn.liveMode === "local_context_only" && (
              <div className="mt-3 flex items-center justify-between gap-2 text-meta">
                <span className="text-ink-3">未配置模型 API Key 或本地网关，仅装配本地语境</span>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="shrink-0 font-medium text-accent-ink hover:underline"
                >
                  配置模型 →
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="flex items-center gap-3 py-1">
            <SilanLogo size={30} variant="quarter-glass" state="idle" className="shrink-0 opacity-85" />
            <div className="min-w-0">
              <div className="text-ui font-medium text-ink">待命</div>
              <p className="text-meta text-ink-3">发出提问后，这里会实时呈现执行阶段与证据摘要。</p>
            </div>
          </div>
        )}
      </section>

      {/* Band 2: Real Ring-0 External Effect Approvals Center (`GET /api/effects`) */}
      <section className="px-4 py-4">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3">
            <ShieldWarning size={13.5} className={pendingEffects.length > 0 ? "text-amber" : "text-ink-3"} />
            <span>Ring-0 效果审批中心</span>
          </span>
          <span className="font-mono text-micro text-ink-4 tabular-nums">
            {pendingEffects.length > 0 ? `${pendingEffects.length} 项待批` : `${effects.length} 条记录`}
          </span>
        </div>

        {effectsError && (
          <p className="mb-2 text-meta text-red">效果账本读取失败（{effectsError}）。</p>
        )}

        {pendingEffects.length > 0 ? (
          <div className="flex flex-col divide-y divide-line-soft">
            {pendingEffects.map((eff) => {
              const busy = effectBusyId === eff.effectId;
              return (
                <div key={eff.effectId} className="py-2.5 first:pt-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-meta text-ink">{eff.effectId}</span>
                    <span className="shrink-0 rounded-badge bg-amber-tint px-1.5 py-0.5 font-mono text-micro text-amber">
                      {eff.state}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-meta text-ink-3">
                    {eff.portId} → {eff.sinkId}
                  </div>
                  {eff.targetPath && (
                    <div className="mt-0.5 truncate font-mono text-micro text-ink-2">{eff.targetPath}</div>
                  )}
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void executeEffectDecision(eff.effectId, "authorize")}
                      className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-control bg-ink text-meta font-medium text-surface disabled:opacity-40"
                    >
                      <Check size={12.5} weight="bold" />
                      <span>批准</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void executeEffectDecision(eff.effectId, "cancel")}
                      className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-control border border-line bg-page text-meta font-medium text-ink hover:bg-hover disabled:opacity-40"
                    >
                      <X size={12.5} />
                      <span>撤销</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-meta text-ink-3">当前无待审批的外部写入或高风险动作。</p>
        )}

        {recentEffects.length > 0 && (
          <div className="mt-3 border-t border-line-soft pt-2.5">
            <div className="mb-1 text-micro text-ink-4">近期已决效果</div>
            <div className="flex flex-col gap-1">
              {recentEffects.map((eff) => (
                <div key={eff.effectId} className="flex items-center justify-between gap-2 text-micro">
                  <span className="truncate font-mono text-ink-2">{eff.targetPath || eff.effectId}</span>
                  <span className="shrink-0 font-mono text-ink-4">{eff.state}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <button
          type="button"
          aria-expanded={manualOpen}
          onClick={() => setManualOpen((v) => !v)}
          className="-mx-2 mt-2.5 flex w-[calc(100%+16px)] items-center justify-between gap-2 rounded-row px-2 py-1 text-left text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink"
        >
          <span>按 effectId 手动审批</span>
          <CaretDown
            size={12.5}
            className={cn("transition-transform duration-fast", manualOpen && "rotate-180 text-ink")}
          />
        </button>

        {manualOpen && (
          <div className="pt-2">
            <Input
              uiSize="sm"
              tone="page"
              mono
              value={effectIdInput}
              onChange={(e) => setEffectIdInput(e.target.value)}
              placeholder="输入真实 effectId，例如 eff_01..."
              aria-label="待审批效果编号"
            />
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                disabled={!effectIdInput.trim() || effectBusyId !== null}
                onClick={() => void handleManualEffectAction("authorize")}
                className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-control bg-ink text-meta font-medium text-surface disabled:opacity-40"
              >
                <Check size={13} weight="bold" />
                <span>批准授权</span>
              </button>
              <button
                type="button"
                disabled={!effectIdInput.trim() || effectBusyId !== null}
                onClick={() => void handleManualEffectAction("cancel")}
                className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-control border border-line bg-page text-meta font-medium text-ink hover:bg-hover disabled:opacity-40"
              >
                <X size={13} />
                <span>撤销中止</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Band 3: Browser & Computer-Use Viewport Slot */}
      <section className="px-4 py-4">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-meta font-medium text-ink-3">浏览器与外部链接</span>
          <span className="font-mono text-micro text-ink-4">隔离只读</span>
        </div>

        <div className="mat-card-dashed rounded-card px-4 py-6 text-center">
          <Globe size={20} className="mx-auto text-ink-4" />
          <p className="mt-2 text-ui font-medium text-ink">当前无活跃浏览器会话</p>
          <p className="mt-1 text-meta leading-relaxed text-ink-3">
            当浏览器或电脑执行器启动后，这里会直接展开为实时画面与接管舞台；绝不后台静默打开网页。
          </p>
        </div>

        {links.length > 0 && (
          <div className="mt-3 flex flex-col gap-0.5">
            <div className="mb-1 text-meta text-ink-3">本轮提及的真实链接</div>
            {links.map((href) => (
              <a
                key={href}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="-mx-2 flex items-center justify-between gap-2 rounded-row px-2 py-1.5 text-meta text-accent-ink transition-colors hover:bg-hover"
              >
                <span className="truncate font-mono">{href}</span>
                <ArrowSquareOut size={12.5} className="shrink-0" />
              </a>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
