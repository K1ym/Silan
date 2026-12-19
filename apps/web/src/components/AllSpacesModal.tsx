import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowCounterClockwise,
  Code,
  FolderPlus,
  MagnifyingGlass,
  PushPin,
  X,
} from "@/ui/icons";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ActionOutcome, SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

export function AllSpacesModal({
  open,
  activeSpaceId,
  spaces,
  pinnedSpaceIds,
  onSelectSpace,
  onCreateSpace,
  onTogglePin,
  onArchiveOrWakeSpace,
  onNotify,
  onClose,
}: {
  open: boolean;
  activeSpaceId: string | null;
  spaces: SpaceItem[];
  pinnedSpaceIds: Record<string, boolean>;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace: (input: {
    name: string;
    description?: string;
    mountedFolder?: string;
  }) => Promise<ActionOutcome<SpaceItem>>;
  onTogglePin: (spaceId: string) => void;
  onArchiveOrWakeSpace: (spaceId: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"active" | "archived">("active");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newFolder, setNewFolder] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const activeCount = spaces.filter((s) => s.lifecycleState !== "archived").length;
  const archivedCount = spaces.filter((s) => s.lifecycleState === "archived").length;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCreating(false);
    setNewName("");
    setNewFolder("");
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const q = query.trim().toLowerCase();
  const visible = spaces.filter((s) => {
    const isArch = s.lifecycleState === "archived";
    if (filter === "active" && isArch) return false;
    if (filter === "archived" && !isArch) return false;
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      (s.description ?? "").toLowerCase().includes(q) ||
      s.mountedFolders.some((f) => f.toLowerCase().includes(q))
    );
  });

  const handleCreate = async () => {
    const clean = newName.trim();
    const folder = newFolder.trim();
    if (!clean) return;
    if (redactAllSecrets(`${clean}\n${folder}`).redactedCount > 0) {
      setNewName("");
      setNewFolder("");
      onNotify("检测到疑似凭据密钥，请勿粘贴进空间名称或路径");
      return;
    }
    const res = await onCreateSpace({ name: clean, mountedFolder: folder || undefined });
    onNotify(res.message);
    if (!res.ok) return;
    setNewName("");
    setNewFolder("");
    setCreating(false);
    if (res.data) {
      onSelectSpace(res.data.id);
      onClose();
    }
  };

  return (
    <OverlayModal
      open={open}
      label="全部空间与归档目录"
      align="center"
      maxWidthClass="max-w-[660px]"
      panelClassName="flex max-h-[82%] flex-col"
      onClose={onClose}
    >
      <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
        <div>
          <h2 className="text-subhead font-medium text-ink">空间目录</h2>
          <p className="text-meta text-ink-3">
            活跃空间 {activeCount} 个 · 已归档降权 {archivedCount} 个（均可随时唤醒）
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="secondary" size="sm" onClick={() => setCreating((v) => !v)}>
            <FolderPlus size={14} />
            <span>{creating ? "收起" : "新建空间"}</span>
          </Button>
          <IconButton shape="control" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </IconButton>
        </div>
      </div>

      {creating && (
        <div className="border-b border-line-soft bg-surface px-5 py-3.5">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <Input
              tone="page"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="空间名称（例：2026 研究笔记）"
              aria-label="新空间名称"
            />
            <Input
              tone="page"
              mono
              value={newFolder}
              onChange={(e) => setNewFolder(e.target.value)}
              placeholder="可选：挂载本机绝对路径（/path/to/dir）"
              aria-label="挂载本机路径"
            />
          </div>
          <div className="mt-2.5 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>
              取消
            </Button>
            <Button variant="primary" size="sm" disabled={!newName.trim()} onClick={() => void handleCreate()}>
              创建并进入
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-surface px-5 py-2.5">
        <div className="relative min-w-[180px] flex-1">
          <MagnifyingGlass
            size={14}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3"
          />
          <Input
            ref={inputRef}
            uiSize="sm"
            tone="page"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索空间名称或挂载路径…"
            aria-label="搜索空间"
            className="pl-8"
          />
        </div>
        <div className="flex items-center gap-1 text-meta">
          <button
            type="button"
            onClick={() => setFilter("active")}
            className={cn(
              "rounded-full px-3 py-1 transition-colors",
              filter === "active" ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:text-ink",
            )}
          >
            活跃 ({activeCount})
          </button>
          <button
            type="button"
            onClick={() => setFilter("archived")}
            className={cn(
              "rounded-full px-3 py-1 transition-colors",
              filter === "archived" ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:text-ink",
            )}
          >
            已归档 ({archivedCount})
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-surface p-3">
        {visible.length === 0 ? (
          <div className="py-12 text-center text-ui text-ink-3">
            {filter === "active" ? "暂无匹配的活跃空间" : "暂无已归档空间"}
          </div>
        ) : (
          <div className="divide-y divide-line-soft">
            {visible.map((sp) => {
              const isArch = sp.lifecycleState === "archived";
              const pinned = pinnedSpaceIds[sp.id] !== false;
              return (
                <div
                  key={sp.id}
                  className="flex items-center justify-between gap-3 rounded-row px-3 py-3 transition-colors hover:bg-hover"
                >
                  <button
                    type="button"
                    disabled={isArch}
                    onClick={() => {
                      onSelectSpace(sp.id);
                      onClose();
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-row text-ui font-medium",
                        activeSpaceId === sp.id ? "bg-ink text-surface" : "bg-inset text-ink-2 shadow-hairline",
                      )}
                    >
                      {sp.isCode ? <Code size={14} /> : sp.monogram}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-ui font-medium text-ink">{sp.name}</div>
                      <div className="mt-0.5 truncate font-mono text-meta text-ink-3">
                        {sp.mountedFolders[0] ?? sp.description ?? sp.id}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {!isArch && (
                      <button
                        type="button"
                        aria-label={pinned ? `取消置顶 ${sp.name}` : `置顶 ${sp.name}`}
                        title={pinned ? "取消侧栏置顶" : "置顶到侧栏"}
                        onClick={() => onTogglePin(sp.id)}
                        className={cn(
                          "flex size-7 items-center justify-center rounded-control transition-colors",
                          pinned ? "text-accent-ink hover:bg-hover" : "text-ink-4 hover:bg-hover hover:text-ink",
                        )}
                      >
                        <PushPin size={13.5} weight={pinned ? "duotone" : "regular"} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void onArchiveOrWakeSpace(sp.id, isArch ? "active" : "archived").then((r) =>
                          onNotify(r.message),
                        )
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                    >
                      {isArch ? <ArrowCounterClockwise size={12.5} /> : <Archive size={12.5} />}
                      <span>{isArch ? "唤醒" : "归档"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </OverlayModal>
  );
}
