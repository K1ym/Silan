import { useEffect, useState } from "react";
import {
  Archive,
  ArrowCounterClockwise,
  ChatText,
  Check,
  Lock,
  MagnifyingGlass,
  Plus,
  SlidersHorizontal,
  X,
} from "@/ui/icons";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import type { ActionOutcome, BotRecord, Persona, SpaceItem } from "@/types/domain";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { SilanLogo } from "@/ui/SilanLogo";
import { AgentTotem } from "@/ui/AgentTotem";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { OverlaySheet } from "@/ui/OverlaySheet";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

export function BotStudioWorkspace({
  bots,
  spaces,
  onCreateBot,
  onUpdateBotPolicy,
  onToggleSpaceMount,
  onArchiveOrWakeBot,
  onStartChatWithPersona,
  onNotify,
}: {
  bots: BotRecord[];
  spaces: SpaceItem[];
  onCreateBot: (input: { name: string; specialty: string }) => Promise<ActionOutcome<BotRecord>>;
  onUpdateBotPolicy: (
    botId: string,
    patch: { shareWithBrain?: boolean; shareOwnPrivateInSpaces?: boolean; allowCrossSpaceRecall?: boolean },
  ) => Promise<ActionOutcome>;
  onToggleSpaceMount: (botId: string, spaceId: string, currentlyMounted: boolean) => Promise<ActionOutcome>;
  onArchiveOrWakeBot: (botId: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onStartChatWithPersona: (persona: Persona, preferredSpaceId?: string | null) => void;
  onNotify: (msg: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSpecialty, setNewSpecialty] = useState("");

  useEffect(() => {
    if (!editingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setEditingId(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editingId]);

  const archivedCount = bots.filter((b) => b.lifecycleState === "archived").length;
  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");

  const visibleBots = bots.filter((b) => {
    if (!showArchived && b.lifecycleState === "archived") return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      b.name.toLowerCase().includes(q) ||
      b.handle.toLowerCase().includes(q) ||
      b.specialty.toLowerCase().includes(q)
    );
  });

  const editingBot = bots.find((b) => b.id === editingId) ?? null;

  const renderConfigPanel = (bot: BotRecord, isSheet: boolean) => (
    <aside
      aria-label={`配置 ${bot.name}`}
      className={cn(
        "flex h-full flex-col",
        isSheet
          ? "mat-sheet overflow-hidden rounded-sheet"
          : "w-[360px] shrink-0 border-l border-line bg-canvas",
      )}
    >
      <div
        className={cn(
          "flex h-12 shrink-0 items-center justify-between px-4",
          isSheet ? "mat-sheet-header" : "border-b border-line-soft",
        )}
      >
        <span className="text-ui font-medium text-ink">配置 · {bot.name}</span>
        <button
          type="button"
          aria-label="关闭配置"
          onClick={() => setEditingId(null)}
          className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-4">
        <div>
          <div className="mb-2 text-meta font-medium text-ink-3">记忆与披露边界</div>
          <div className="divide-y divide-line-soft rounded-popover border border-line bg-surface">
            <div className="flex items-center justify-between gap-3 px-3.5 py-3">
              <div>
                <div className="text-ui font-medium text-ink">向 Silan 主脑披露</div>
                <div className="text-meta text-ink-3">主脑可汇总其承诺与跨空间洞察</div>
              </div>
              <Switch
                checked={bot.discloseToBrain}
                disabled={bot.isMainBrain}
                onChange={(v) =>
                  void onUpdateBotPolicy(bot.id, { shareWithBrain: v }).then((res) => {
                    if (!res.ok) onNotify(res.message);
                  })
                }
                label="切换向主脑披露"
              />
            </div>
            <div className="flex items-center justify-between gap-3 px-3.5 py-3">
              <div>
                <div className="text-ui font-medium text-ink">在空间内带入私有经验</div>
                <div className="text-meta text-ink-3">被 @ 召唤入场时携带自身工作法</div>
              </div>
              <Switch
                checked={bot.shareOwnPrivateInSpaces ?? true}
                disabled={bot.isMainBrain || bot.blindReview}
                onChange={(v) =>
                  void onUpdateBotPolicy(bot.id, { shareOwnPrivateInSpaces: v }).then((res) => {
                    if (!res.ok) onNotify(res.message);
                  })
                }
                label="切换带入私有经验"
              />
            </div>
            <div className="flex items-center justify-between gap-3 px-3.5 py-3">
              <div>
                <div className="text-ui font-medium text-ink">跨空间自动带入项目事实</div>
                <div className="text-meta text-ink-3">默认关闭，防止空间 A 细节串进空间 B</div>
              </div>
              <Switch
                checked={bot.crossSpaceFacts}
                disabled={bot.blindReview || bot.isMainBrain}
                onChange={(v) =>
                  void onUpdateBotPolicy(bot.id, { allowCrossSpaceRecall: v }).then((res) => {
                    if (!res.ok) onNotify(res.message);
                  })
                }
                label="切换跨空间带入"
              />
            </div>
          </div>
        </div>

        {bot.capPreset && (
          <div>
            <div className="mb-2 text-meta font-medium text-ink-3">能力上限（自动衰减）</div>
            <div className="rounded-popover border border-line bg-surface px-3.5 py-2.5 text-meta text-ink-2">
              <div className="flex items-center justify-between py-1">
                <span className="text-ink-3">执行通道</span>
                <span className="font-mono text-ink">{bot.defaultHarness ?? "model"}</span>
              </div>
              <div className="flex items-center justify-between border-t border-line-soft py-1">
                <span className="text-ink-3">本地文件写入</span>
                <span>{bot.capPreset.allowFileWrite ? "允许（可撤回）" : "只读"}</span>
              </div>
              <div className="flex items-center justify-between border-t border-line-soft py-1">
                <span className="text-ink-3">单轮预算上限</span>
                <span className="font-mono tabular-nums">${bot.capPreset.maxSpendUsdPerTurn}</span>
              </div>
            </div>
          </div>
        )}

        <div>
          <div className="mb-2 text-meta font-medium text-ink-3">已挂载的空间</div>
          <div className="flex flex-wrap gap-1.5">
            {activeSpaces.map((sp) => {
              const active = bot.activeSpaceIds.includes(sp.id);
              return (
                <button
                  key={sp.id}
                  type="button"
                  disabled={bot.isMainBrain || bot.lifecycleState === "archived"}
                  aria-pressed={active}
                  onClick={() =>
                    void onToggleSpaceMount(bot.id, sp.id, active).then((res) => {
                      if (!res.ok) onNotify(res.message);
                    })
                  }
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-meta transition-colors disabled:opacity-45",
                    active
                      ? "border-line-selected bg-hover-2 font-medium text-ink"
                      : "border-line text-ink-3 hover:text-ink",
                  )}
                >
                  {active && <Check size={11.5} weight="bold" />}
                  <span>{sp.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        {!bot.isMainBrain && (
          <div className="mt-auto border-t border-line-soft pt-4">
            {bot.lifecycleState === "archived" ? (
              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                onClick={() => {
                  void onArchiveOrWakeBot(bot.id, "active").then((res) => onNotify(res.message));
                }}
              >
                <ArrowCounterClockwise size={13} />
                <span>唤醒此 Bot 及关联记忆</span>
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-ink-2 hover:text-ink"
                onClick={() => {
                  void onArchiveOrWakeBot(bot.id, "archived").then((res) => {
                    onNotify(res.message);
                    setEditingId(null);
                  });
                }}
              >
                <Archive size={13.5} />
                <span>归档降权（退出活跃上下文，可随时唤醒）</span>
              </Button>
            )}
          </div>
        )}
      </div>
    </aside>
  );

  const handleCreateBot = async () => {
    const cleanName = newName.trim();
    const cleanSpec = newSpecialty.trim();
    if (!cleanName) {
      onNotify("请填写 Bot 名称");
      return;
    }
    if (
      redactAllSecrets(cleanName).redactedCount > 0 ||
      redactAllSecrets(cleanSpec).redactedCount > 0
    ) {
      setNewName("");
      setNewSpecialty("");
      onNotify("检测到疑似凭据密钥，请勿粘贴进 Bot 名称或说明");
      return;
    }
    const res = await onCreateBot({ name: cleanName, specialty: cleanSpec });
    onNotify(res.message);
    if (!res.ok) return;
    setNewName("");
    setNewSpecialty("");
    setCreating(false);
  };

  const copyHandle = (handle: string) => {
    if (!navigator.clipboard?.writeText) {
      onNotify("当前浏览器环境不支持自动复制，请手动输入 " + handle);
      return;
    }
    void navigator.clipboard
      .writeText(handle)
      .then(() => onNotify(`已复制 ${handle}，在任意空间输入即可自动挂载并对话`))
      .catch(() => onNotify("剪贴板写入被浏览器拒绝，请手动输入 " + handle));
  };

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-page">
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-8 md:px-10 md:py-10">
        <div className="anim-fade-up mx-auto w-full max-w-[820px]">
          <div className="mb-7 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display text-display font-title tracking-display leading-display text-ink md:text-display-lg">
                  Bot
                </h1>
                <p className="mt-1 text-ui text-ink-3">
                  与空间并列的专职协作者：无需新建空间即可 1v1 直接对话，或在任意空间内 <code className="font-mono text-ink-2">@</code> 随时呼出，Silan 主脑统一守住隐私与权限边界。
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex h-8 w-52 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-meta focus-within:border-line-strong">
                  <MagnifyingGlass size={13.5} className="shrink-0 text-ink-3" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索 Bot…"
                    aria-label="搜索 Bot"
                    className="palette-input min-w-0 flex-1 bg-transparent text-ui text-ink placeholder:text-ink-3"
                  />
                </div>
                {archivedCount > 0 && (
                  <button
                    type="button"
                    aria-pressed={showArchived}
                    onClick={() => setShowArchived((v) => !v)}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-control border px-2.5 text-meta transition-colors",
                      showArchived
                        ? "border-line-strong bg-hover-2 font-medium text-ink"
                        : "border-line text-ink-3 hover:bg-hover hover:text-ink",
                    )}
                  >
                    <Archive size={12.5} />
                    <span>{showArchived ? `隐藏已归档 (${archivedCount})` : `查看已归档 (${archivedCount})`}</span>
                  </button>
                )}
              </div>

              <Button variant="primary" size="sm" onClick={() => setCreating((v) => !v)}>
                {creating ? <X size={13.5} /> : <Plus size={13.5} />}
                <span>{creating ? "收起表单" : "新建 Bot"}</span>
              </Button>
            </div>
          </div>

          {creating && (
            <div className="mat-card mb-6 rounded-drawer p-4">
              <div className="flex items-start gap-3.5">
                <div className="flex size-11 shrink-0 items-center justify-center rounded-card bg-canvas">
                  <AgentTotem seed={newName.trim() || "new-silan-bot"} size={38} state="idle" />
                </div>
                <div className="grid flex-1 gap-3 sm:grid-cols-2">
                  <Input
                    uiSize="sm"
                    tone="field"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                      if (e.key === "Enter") void handleCreateBot();
                    }}
                    placeholder="协作者名称（例：写作编辑、财务复算）"
                  />
                  <Input
                    uiSize="sm"
                    tone="field"
                    value={newSpecialty}
                    onChange={(e) => setNewSpecialty(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                      if (e.key === "Enter") void handleCreateBot();
                    }}
                    placeholder="一句话专长与工作方法…"
                  />
                </div>
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>
                  取消
                </Button>
                <Button variant="primary" size="sm" onClick={() => void handleCreateBot()}>
                  创建并启用
                </Button>
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {visibleBots.map((bot) => {
              const targetPersona = botRecordToPersona(bot);
              const isSelected = editingId === bot.id;
              const isArchived = bot.lifecycleState === "archived";
              return (
                <div
                  key={bot.id}
                  className={cn(
                    "flex flex-col justify-between rounded-drawer border p-4.5 transition-[border-color,background-color,box-shadow] duration-fast",
                    isSelected
                      ? "border-line-selected bg-surface ring-1 ring-ring-selected shadow-card"
                      : isArchived
                        ? "border-line-soft bg-canvas hover:border-line"
                        : "mat-card-subtle hover:border-line-strong hover:bg-surface",
                  )}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        {bot.isMainBrain ? (
                          <SilanLogo size={38} variant="cobalt" />
                        ) : (
                          <AgentTotem seed={bot.id} size={40} state="idle" />
                        )}
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-read font-medium text-ink">{bot.name}</span>
                            {isArchived && (
                              <span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro text-ink-3">
                                已归档
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-meta text-ink-3">{bot.handle}</div>
                        </div>
                      </div>

                      <button
                        type="button"
                        aria-label={`配置 ${bot.name}`}
                        aria-pressed={isSelected}
                        onClick={() => setEditingId((cur) => (cur === bot.id ? null : bot.id))}
                        className={cn(
                          "flex size-7 items-center justify-center rounded-control transition-colors",
                          isSelected
                            ? "bg-hover-2 text-ink"
                            : "text-ink-3 hover:bg-hover hover:text-ink",
                        )}
                      >
                        <SlidersHorizontal size={14} weight={isSelected ? "duotone" : "regular"} />
                      </button>
                    </div>

                    <p className="mt-3 line-clamp-2 text-ui leading-composer text-ink-2">
                      {bot.specialty}
                    </p>

                    <div className="mt-3 flex flex-wrap items-center gap-2 text-meta text-ink-3">
                      <span className="inline-flex items-center gap-1 rounded-badge bg-inset px-2 py-0.5">
                        {bot.blindReview ? (
                          <span className="size-1.5 rounded-full bg-amber" />
                        ) : (
                          <Lock size={11} className="text-ink-3" />
                        )}
                        <span>{bot.disclosureLabel}</span>
                      </span>
                      <span>活跃于 {bot.activeSpaceIds.length} 个空间</span>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center gap-2 border-t border-line-soft pt-3">
                    {isArchived ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          void onArchiveOrWakeBot(bot.id, "active").then((res) => onNotify(res.message));
                        }}
                      >
                        <ArrowCounterClockwise size={13} />
                        <span>一键唤醒</span>
                      </Button>
                    ) : (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            onStartChatWithPersona(targetPersona, bot.isMainBrain ? undefined : null)
                          }
                        >
                          <ChatText size={13} />
                          <span>{bot.isMainBrain ? "直接和它聊" : "1v1 直接聊"}</span>
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => copyHandle(bot.handle)}>
                          {bot.handle} 召唤
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {editingBot && (
        <>
          <div className="lg:hidden">
            <OverlaySheet
              open
              side="right"
              label={`配置 ${editingBot.name}`}
              className="w-[340px] max-w-[90vw]"
              onClose={() => setEditingId(null)}
            >
              {renderConfigPanel(editingBot, true)}
            </OverlaySheet>
          </div>
          <div className="hidden lg:block">{renderConfigPanel(editingBot, false)}</div>
        </>
      )}
    </div>
  );
}
