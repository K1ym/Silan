import { useEffect, useState } from "react";
import { Archive, ArrowCounterClockwise, PencilSimple, Trash } from "@/ui/icons";
import type { UpdateMemoryPayload } from "@/api/silanTypes";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import type { ActionOutcome, MemoryConflict, WhiteBoxMemory } from "@/types/domain";
import { cn } from "@/lib/cn";

type MemFilter = "active" | "conflicts" | "archived";

const SCOPE_BADGE_LABEL: Record<WhiteBoxMemory["group"], string> = {
  global: "全局",
  space: "空间",
  conversation: "会话",
  bot: "Bot 私有舱",
  botInSpace: "Bot 空间舱",
};

export function MemoryGovernancePane({
  memories,
  conflicts,
  memoriesError,
  highlightedJump = null,
  searchQuery,
  spaceFilter,
  onSetStatus,
  onUpdateMemory,
  onDeleteMemory,
  onResolveConflict,
  onNotify,
}: {
  memories: WhiteBoxMemory[];
  conflicts: MemoryConflict[];
  memoriesError?: string;
  highlightedJump?: { id: string; nonce: number } | null;
  searchQuery: string;
  spaceFilter: string | null;
  onSetStatus: (id: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onUpdateMemory?: (id: string, patch: UpdateMemoryPayload) => Promise<ActionOutcome>;
  onDeleteMemory?: (id: string) => Promise<ActionOutcome>;
  onResolveConflict: (cf: MemoryConflict, action: "adopt" | "ignore") => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<MemFilter>("active");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editLayer, setEditLayer] = useState<"L0" | "L1" | "L2">("L0");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!highlightedJump) return;
    const hit = memories.find((m) => m.id === highlightedJump.id);
    if (hit) setSubTab(hit.status === "archived" ? "archived" : "active");
  }, [highlightedJump, memories]);

  const q = searchQuery.trim().toLowerCase();
  const matches = (m: WhiteBoxMemory) => {
    if (spaceFilter && (m.group === "space" || m.group === "botInSpace")) {
      if (m.spaceId !== spaceFilter && !m.scopeLabel.includes(spaceFilter)) return false;
    }
    if (!q) return true;
    return (
      m.title.toLowerCase().includes(q) ||
      m.statement.toLowerCase().includes(q) ||
      m.scopeLabel.toLowerCase().includes(q)
    );
  };

  const activeList = memories.filter((m) => m.status === "active" && matches(m));
  const archivedList = memories.filter((m) => m.status === "archived" && matches(m));
  const shownList = subTab === "active" ? activeList : archivedList;

  const startEdit = (m: WhiteBoxMemory) => {
    setEditingId(m.id);
    setEditTitle(m.title);
    setEditContent(m.statement);
    setEditLayer(m.layer);
    setConfirmDeleteId(null);
  };

  const commitEdit = async (m: WhiteBoxMemory) => {
    if (!onUpdateMemory || savingEdit) return;
    const title = editTitle.trim();
    const content = editContent.trim();
    if (!title || !content) {
      onNotify("标题与正文不可为空");
      return;
    }
    setSavingEdit(true);
    const res = await onUpdateMemory(m.id, { title, content, layer: editLayer });
    setSavingEdit(false);
    onNotify(res.message);
    if (res.ok) setEditingId(null);
  };

  return (
    <div className="mx-auto w-full max-w-[880px] px-5 py-6 md:px-8">
      {memoriesError && (
        <div className="mb-4 rounded-card border border-line-danger bg-red-tint px-4 py-3 text-ui text-ink">
          记忆列表读取失败（{memoriesError}），当前视图不完整，请刷新或检查宿主授权。
        </div>
      )}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-meta">
          {(
            [
              { id: "active", label: `活跃 ${activeList.length}` },
              { id: "conflicts", label: `冲突待裁决 ${conflicts.length}`, dot: conflicts.length > 0 },
              { id: "archived", label: `已归档 · 可唤醒 ${archivedList.length}` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-full px-3 tabular-nums transition-colors",
                subTab === t.id
                  ? "bg-hover-2 font-medium text-ink"
                  : "text-ink-3 hover:bg-hover hover:text-ink",
              )}
            >
              {"dot" in t && t.dot && <span className="size-1.5 rounded-full bg-amber" />}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <span className="text-meta text-ink-3">
          L0/L1/L2 全层白盒记忆 · 日常归档可随时唤醒 · 涉密碎钥位于「设置 → 隐私与权限」
        </span>
      </div>

      {subTab === "conflicts" ? (
        conflicts.length === 0 ? (
          <div className="py-16 text-center text-ui text-ink-3">当前无待裁决记忆冲突</div>
        ) : (
          <div className="flex flex-col gap-3">
            {conflicts.map((cf) => (
              <div key={cf.id} className="mat-card rounded-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-ui font-medium text-ink">{cf.topic}</div>
                  {cf.reason && <span className="text-meta text-ink-3">{cf.reason}</span>}
                </div>
                <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                  <div className="rounded-row bg-page p-3 text-meta shadow-hairline">
                    <div className="text-ink-3">条目 A · {cf.existing.space}</div>
                    <p className="mt-1 text-ink-2">{cf.existing.text}</p>
                  </div>
                  <div className="rounded-row bg-page p-3 text-meta shadow-hairline">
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
        )
      ) : shownList.length === 0 ? (
        <div className="py-16 text-center text-ui text-ink-3">
          {subTab === "active" ? "当前范围内暂无活跃记忆" : "暂无已归档记忆"}
        </div>
      ) : (
        <div className="mat-card divide-y divide-line-soft rounded-drawer px-4">
          {shownList.map((m) => {
            const highlighted = highlightedJump?.id === m.id;
            const isEditing = editingId === m.id;
            const confirmingDelete = confirmDeleteId === m.id;
            return (
              <div
                key={m.id}
                className={cn(
                  "flex flex-col gap-2 py-4 sm:flex-row sm:items-start sm:justify-between",
                  highlighted && "-mx-2 rounded-row bg-accent-tint px-2",
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-2">
                      {m.layer}
                    </span>
                    <span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro font-medium text-ink-2">
                      {SCOPE_BADGE_LABEL[m.group]}
                    </span>
                    <span className="text-meta text-ink-3">{m.scopeLabel}</span>
                    {m.revision !== undefined && (
                      <span className="font-mono text-micro text-ink-4">v{m.revision}</span>
                    )}
                    <span className="text-meta text-ink-4">· {m.updatedAt}</span>
                  </div>

                  {isEditing ? (
                    <div className="mt-2.5 flex flex-col gap-2">
                      <div className="flex items-center gap-2">
                        <Input
                          uiSize="sm"
                          tone="page"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          aria-label="编辑记忆标题"
                          className="min-w-0 flex-1"
                        />
                        <select
                          aria-label="选择记忆层级"
                          value={editLayer}
                          onChange={(e) => setEditLayer(e.target.value as "L0" | "L1" | "L2")}
                          className="h-8 rounded-control border border-line bg-page px-2 font-mono text-meta text-ink outline-none"
                        >
                          <option value="L0">L0</option>
                          <option value="L1">L1</option>
                          <option value="L2">L2</option>
                        </select>
                      </div>
                      <textarea
                        rows={3}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        aria-label="编辑记忆内容"
                        className="w-full resize-none rounded-popover border border-line bg-page px-3 py-2 text-ui leading-relaxed text-ink outline-none focus:border-line-strong"
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                          取消
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={savingEdit}
                          onClick={() => void commitEdit(m)}
                        >
                          {savingEdit ? "保存中…" : "保存新版本"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div
                        className={cn(
                          "mt-1.5 text-read font-medium",
                          m.status === "archived" ? "text-ink-3" : "text-ink",
                        )}
                      >
                        {m.title}
                      </div>
                      <p className="mt-1 text-ui leading-relaxed text-ink-2">{m.statement}</p>
                      {m.evidence && (
                        <div className="mt-1.5 border-l-2 border-line-strong pl-2.5 text-meta text-ink-3">
                          原句出处：{m.evidence}
                        </div>
                      )}
                    </>
                  )}
                </div>

                {!isEditing && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {m.status === "active" && onUpdateMemory && (
                      <Button variant="ghost" size="sm" onClick={() => startEdit(m)}>
                        <PencilSimple size={13} />
                        <span>编辑</span>
                      </Button>
                    )}
                    {m.status === "active" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void onSetStatus(m.id, "archived").then((r) => onNotify(r.message))}
                      >
                        <Archive size={13} />
                        <span>归档降权</span>
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void onSetStatus(m.id, "active").then((r) => onNotify(r.message))}
                      >
                        <ArrowCounterClockwise size={13} />
                        <span>唤醒</span>
                      </Button>
                    )}
                    {onDeleteMemory &&
                      (confirmingDelete ? (
                        <div className="flex items-center gap-1">
                          <Button variant="ghost" size="sm" onClick={() => setConfirmDeleteId(null)}>
                            取消
                          </Button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void onDeleteMemory(m.id).then((r) => onNotify(r.message));
                            }}
                            className="inline-flex h-7.5 items-center rounded-control bg-red-solid px-2.5 text-meta font-medium text-on-danger"
                          >
                            确认删除
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-label={`删除记忆 ${m.title}`}
                          title="永久删除此记忆谱系"
                          onClick={() => setConfirmDeleteId(m.id)}
                          className="flex size-7.5 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-red"
                        >
                          <Trash size={13.5} />
                        </button>
                      ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
