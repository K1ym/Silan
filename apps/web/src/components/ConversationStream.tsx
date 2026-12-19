import { useEffect, useRef, useState } from "react";
import { Check, DotsThree, GearSix } from "@/ui/icons";
import { Badge } from "@/ui/Badge";
import { Input } from "@/ui/Input";
import { SilanLogo } from "@/ui/SilanLogo";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { AgentTotem } from "@/ui/AgentTotem";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ConversationTurn, Persona, TurnSaveMeta } from "@/types/domain";
import { cn } from "@/lib/cn";

export type { ConversationTurn, TurnSaveMeta };

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

function AgentTurnView({
  turn,
  showSpeaker,
  onSaveToNote,
  onRecordRuling,
  onRecordMemory,
  onInspectCitations,
  onOpenSettings,
  onNotify,
}: {
  turn: Extract<ConversationTurn, { role: "agent" }>;
  showSpeaker: boolean;
  onSaveToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onInspectCitations: (turnId: string) => void;
  onOpenSettings: () => void;
  onNotify?: (msg: string) => void;
}) {
  const [saved, setSaved] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [rulingOpen, setRulingOpen] = useState(false);
  const [rulingDone, setRulingDone] = useState(false);
  const [rulingText, setRulingText] = useState("");
  const [flipText, setFlipText] = useState("");
  const [memDone, setMemDone] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const isLocalOnly = turn.content.kind === "local-context";
  const quoteSeed =
    turn.content.kind === "answer"
      ? turn.content.text
      : turn.citations.map((c) => `${c.title}：${c.evidenceQuote}`).join("；");

  const triggerSaveNote = async () => {
    if (savingNote || saved) return;
    setSavingNote(true);
    const ok = await onSaveToNote(turn);
    setSavingNote(false);
    if (ok) setSaved(true);
  };

  const triggerMemory = async () => {
    const meta: TurnSaveMeta = {
      spaceId: turn.turnSpaceId,
      botId: turn.speakerBotId,
      isRole: turn.isRole,
      speakerName: turn.speaker,
    };
    const ok = await onRecordMemory(quoteSeed.slice(0, 120), meta);
    if (ok) setMemDone(true);
    setMoreOpen(false);
  };

  return (
    <div
      className={cn(
        "anim-fade-up flex flex-col",
        turn.isRole && "border-l-2 border-line-strong pl-4",
      )}
    >
      {showSpeaker && (
        <div className="mb-1.5 flex flex-wrap items-center gap-2 text-ui">
          <span className="font-medium text-ink">{turn.speaker}</span>
          {turn.speakerHandle && (
            <span className="font-mono text-meta text-ink-3">{turn.speakerHandle}</span>
          )}
          {turn.autoAttachedBot && <Badge tone="accent">已自动挂载</Badge>}
        </div>
      )}

      {/* Structured Local-Context Card (ZERO raw English debug string leakage!) */}
      {isLocalOnly && turn.content.kind === "local-context" ? (
        <div className="mat-card rounded-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-ui font-medium text-ink">本轮仅整理了本地语境</div>
              <p className="mt-1 text-meta leading-relaxed text-ink-3">
                尚未配置云端模型 API Key，未发起云端推理。本地文档、记忆与检索均已就绪
                {turn.content.citationCount > 0
                  ? `，本次命中 ${turn.content.citationCount} 条真实记忆。`
                  : "。"}
              </p>
            </div>
            <SilanLogo size={24} variant="quarter-glass" state="idle" className="shrink-0" />
          </div>

          {turn.citations.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {turn.citations.slice(0, 4).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onInspectCitations(turn.id)}
                  className="inline-flex max-w-full items-center gap-1 rounded-badge bg-page px-2 py-1 text-meta text-ink-2 shadow-hairline transition-colors hover:bg-hover hover:text-ink"
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-accent" />
                  <span className="truncate">{c.title}</span>
                </button>
              ))}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line-soft pt-2.5">
            {turn.citations.length > 0 && (
              <button
                type="button"
                onClick={() => onInspectCitations(turn.id)}
                className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink"
              >
                <SilanUiIcon name="citation" size={13} />
                <span>记忆引用 ({turn.citations.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex h-7 items-center gap-1 rounded-control bg-accent-tint px-2.5 text-meta font-medium text-accent-ink transition-opacity hover:opacity-90"
            >
              <GearSix size={12.5} />
              <span>配置模型通道</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="whitespace-pre-wrap text-read leading-read text-ink">
          {turn.content.kind === "answer" ? turn.content.text : ""}
        </div>
      )}

      {/* Container-Query Single-Row Action Bar (zero awkward orphan wrap on tablet portrait!) */}
      {!isLocalOnly && (
        <div className="turn-actions-wrap relative mt-2.5">
          <div className="flex flex-nowrap items-center gap-1 text-meta text-ink-3">
            {turn.citations.length > 0 && (
              <button
                type="button"
                aria-label={`查看本轮 ${turn.citations.length} 条真实记忆引用`}
                onClick={() => onInspectCitations(turn.id)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                <SilanUiIcon name="citation" size={13} />
                <span className="tabular-nums">记忆引用 {turn.citations.length}</span>
              </button>
            )}

            {turn.turnSpaceId && (
              <button
                type="button"
                disabled={savingNote}
                onClick={() => void triggerSaveNote()}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
              >
                {saved ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="dynamic-note" size={13} />}
                <span>{saved ? "已存笔记" : "存为笔记"}</span>
              </button>
            )}

            {turn.turnSpaceId && (
              <button
                type="button"
                onClick={() => {
                  if (!rulingOpen && !rulingText) {
                    setRulingText(quoteSeed.split(/[。\n]/)[0]?.slice(0, 60) ?? "");
                  }
                  setRulingOpen((v) => !v);
                }}
                className="turn-action-secondary h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                {rulingDone ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="deliberate" size={13} />}
                <span>{rulingDone ? "已记裁决" : "记为裁决"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void triggerMemory()}
              className="turn-action-secondary h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              {memDone ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="memory" size={13} />}
              <span>{memDone ? "已记记忆" : "记入记忆"}</span>
            </button>

            <div className="turn-action-overflow relative">
              <button
                type="button"
                aria-label="更多操作"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((v) => !v)}
                className="inline-flex h-7 items-center justify-center rounded-control px-1.5 text-ink-3 hover:bg-hover hover:text-ink"
              >
                <DotsThree size={15} weight="bold" />
              </button>
              {moreOpen && (
                <div className="mat-glass-chrome anim-pop-in absolute top-full left-0 z-20 mt-1 flex w-32 flex-col rounded-popover p-1">
                  {turn.turnSpaceId && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        if (!rulingText) setRulingText(quoteSeed.split(/[。\n]/)[0]?.slice(0, 60) ?? "");
                        setRulingOpen(true);
                      }}
                      className="flex h-7.5 items-center gap-1.5 rounded-row px-2 text-left text-ui text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <SilanUiIcon name="deliberate" size={13} />
                      <span>记为裁决</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void triggerMemory()}
                    className="flex h-7.5 items-center gap-1.5 rounded-row px-2 text-left text-ui text-ink-2 hover:bg-hover hover:text-ink"
                  >
                    <SilanUiIcon name="memory" size={13} />
                    <span>记入记忆</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {rulingOpen && (
        <div
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setRulingOpen(false);
            }
          }}
          className="mt-2.5 flex flex-col gap-2 rounded-popover border border-line bg-surface p-3 shadow-hairline"
        >
          <Input
            uiSize="sm"
            tone="page"
            value={rulingText}
            onChange={(e) => setRulingText(e.target.value)}
            placeholder="本条裁决决定…"
            aria-label="裁决决定"
          />
          <Input
            uiSize="sm"
            tone="page"
            value={flipText}
            onChange={(e) => setFlipText(e.target.value)}
            placeholder="翻案前提（什么新证据出现时应重新推翻？）"
            aria-label="翻案前提"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRulingOpen(false)}
              className="h-7 rounded-control px-2 text-meta text-ink-3 hover:bg-hover hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!rulingText.trim()}
              onClick={() => {
                const c = rulingText.trim();
                const f = flipText.trim() || "若后续新证据推翻当前核心前提时复审";
                if (redactAllSecrets(`${c}\n${f}`).redactedCount > 0) {
                  setRulingText("");
                  setFlipText("");
                  onNotify?.("检测到疑似明文凭据，已拦截裁决落盘");
                  return;
                }
                void onRecordRuling(c, f, { spaceId: turn.turnSpaceId }).then((ok) => {
                  if (ok) {
                    setRulingDone(true);
                    setRulingOpen(false);
                  }
                });
              }}
              className="h-7 rounded-control bg-ink px-2.5 text-meta font-medium text-surface disabled:opacity-40"
            >
              落盘裁决
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ConversationStream({
  turns,
  inFlight,
  scrollContainerRef,
  onSaveToNote,
  onRecordRuling,
  onRecordMemory,
  onInspectCitations,
  onOpenSettings,
  onNotify,
}: {
  turns: ConversationTurn[];
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onSaveToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onInspectCitations: (turnId: string) => void;
  onOpenSettings: () => void;
  onNotify?: (msg: string) => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  const uniqueSpeakers = new Set(
    turns
      .filter((t): t is Extract<ConversationTurn, { role: "agent" }> => t.role === "agent")
      .map((t) => t.speaker),
  );
  const multiSpeaker = uniqueSpeakers.size > 1;

  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    const onScroll = () => {
      const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      pinnedRef.current = gap <= 80;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scrollContainerRef]);

  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller || !pinnedRef.current) return;
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, [turns.length, inFlight, scrollContainerRef]);

  return (
    <div ref={contentRef} className="mx-auto flex w-full max-w-[708px] flex-col gap-6 px-5 pt-3 pb-6 md:px-6">
      {turns.map((turn) =>
        turn.role === "user" ? (
          <div
            key={turn.id}
            className="anim-fade-up flex min-w-0 flex-col items-end gap-1.5 pl-12 max-sm:pl-4"
          >
            {turn.chips && turn.chips.length > 0 && (
              <div className="flex flex-wrap justify-end gap-1.5">
                {turn.chips.map((c) => (
                  <span
                    key={c.id}
                    className="inline-flex h-6 items-center rounded-badge bg-surface px-2 text-meta text-ink-2 shadow-hairline"
                  >
                    {c.label}
                  </span>
                ))}
              </div>
            )}
            {turn.text && (
              <div className="min-w-0 max-w-[88%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-drawer bg-bubble px-3.5 py-2.5 text-base leading-composer text-pretty text-ink">
                {turn.text}
              </div>
            )}
          </div>
        ) : (
          <AgentTurnView
            key={turn.id}
            turn={turn}
            showSpeaker={turn.isRole || multiSpeaker || Boolean(turn.speakerHandle)}
            onSaveToNote={onSaveToNote}
            onRecordRuling={onRecordRuling}
            onRecordMemory={onRecordMemory}
            onInspectCitations={onInspectCitations}
            onOpenSettings={onOpenSettings}
            onNotify={onNotify}
          />
        ),
      )}

      {/* Real In-Flight Natural Flower Dewdrop Motion (visible ONLY during actual live request) */}
      {inFlight && (
        <div
          role="status"
          aria-live="polite"
          className="anim-fade-in flex items-center gap-2.5 py-1 text-ui text-ink-3"
        >
          {inFlight.speaker.isRole ? (
            <AgentTotem seed={inFlight.speaker.botId ?? inFlight.speaker.id} size={26} state="thinking" />
          ) : (
            <SilanLogo size={26} variant="quarter-glass" state="thinking" className="shrink-0" />
          )}
          <span>{inFlight.speaker.name} 思考中</span>
        </div>
      )}
    </div>
  );
}
