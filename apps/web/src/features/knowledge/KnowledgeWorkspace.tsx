import { useEffect, useMemo, useState } from "react";
import {
  ArrowSquareOut,
  Columns,
  FileText,
  MagnifyingGlass,
  SidebarSimple,
  Sparkle,
  X,
} from "@/ui/icons";
import type { UpdateMemoryPayload } from "@/api/silanTypes";
import { MemoryGovernancePane } from "@/features/knowledge/MemoryGovernancePane";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import type {
  ActionOutcome,
  CompareDocInput,
  MemoryConflict,
  SpaceItem,
  SpaceNote,
  WhiteBoxMemory,
} from "@/types/domain";
import { cn } from "@/lib/cn";

export type KnowledgeJump =
  | { kind: "doc"; docId: string; nonce: number }
  | { kind: "memory"; memoryId: string; nonce: number }
  | null;

type KnowledgeDocRow = {
  id: string;
  spaceId: string;
  spaceName: string;
  title: string;
  summary: string;
  bodyText: string;
  revision: number;
  updatedAt: string;
  wordCount: string;
};

export function KnowledgeWorkspace({
  spaces,
  notesBySpace,
  memories,
  conflicts,
  memoriesError,
  jumpTarget = null,
  onSetMemoryStatus,
  onUpdateMemory,
  onDeleteMemory,
  onResolveConflict,
  onOpenSpace,
  onOpenWorkbenchNote,
  onAskCompare,
  onNotify,
}: {
  spaces: SpaceItem[];
  notesBySpace: Record<string, SpaceNote[]>;
  memories: WhiteBoxMemory[];
  conflicts: MemoryConflict[];
  memoriesError?: string;
  jumpTarget?: KnowledgeJump;
  onSetMemoryStatus: (id: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onUpdateMemory?: (id: string, patch: UpdateMemoryPayload) => Promise<ActionOutcome>;
  onDeleteMemory?: (id: string) => Promise<ActionOutcome>;
  onResolveConflict: (cf: MemoryConflict, action: "adopt" | "ignore") => Promise<ActionOutcome>;
  onOpenSpace: (spaceId: string) => void;
  onOpenWorkbenchNote: (spaceId: string, noteId: string) => void;
  onAskCompare: (docs: [CompareDocInput, CompareDocInput]) => void;
  onNotify: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"docs" | "memory">("docs");
  const [query, setQuery] = useState("");
  const [spaceFilter, setSpaceFilter] = useState<string | null>(null);
  const [primaryId, setPrimaryId] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);

  const allDocs = useMemo<KnowledgeDocRow[]>(() => {
    const out: KnowledgeDocRow[] = [];
    for (const sp of spaces) {
      for (const n of notesBySpace[sp.id] ?? []) {
        out.push({
          id: n.id,
          spaceId: sp.id,
          spaceName: sp.name,
          title: n.title,
          summary: n.summary,
          bodyText: n.blocks.map((b) => (b.heading ? `${b.heading}\n${b.body}` : b.body)).join("\n\n"),
          revision: n.revision,
          updatedAt: n.updatedAt,
          wordCount: n.wordCount,
        });
      }
    }
    return out;
  }, [spaces, notesBySpace]);

  useEffect(() => {
    if (!jumpTarget) return;
    setQuery("");
    setSpaceFilter(null);
    if (jumpTarget.kind === "doc") {
      setTab("docs");
      setPrimaryId(jumpTarget.docId);
    } else {
      setTab("memory");
    }
  }, [jumpTarget]);

  const filteredDocs = allDocs.filter((d) => {
    if (spaceFilter && d.spaceId !== spaceFilter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      d.title.toLowerCase().includes(q) ||
      d.summary.toLowerCase().includes(q) ||
      d.spaceName.toLowerCase().includes(q)
    );
  });

  const primaryDoc =
    (primaryId ? allDocs.find((d) => d.id === primaryId) : null) ?? filteredDocs[0] ?? null;
  const compareDoc = compareId ? allDocs.find((d) => d.id === compareId) ?? null : null;

  const startCrossCompare = () => {
    if (!primaryDoc) return;
    if (compareDoc) {
      setCompareId(null);
      return;
    }
    const candidate =
      allDocs.find((d) => d.id !== primaryDoc.id && d.spaceId !== primaryDoc.spaceId) ??
      allDocs.find((d) => d.id !== primaryDoc.id);
    if (!candidate) {
      onNotify("至少需要两篇动态笔记才可开启并置对照");
      return;
    }
    setCompareId(candidate.id);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      {/* Unified Quiet Top Control Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line-soft px-5 py-3 md:px-8">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab("docs")}
            className={cn(
              "h-8 rounded-control px-3 text-ui transition-colors",
              tab === "docs" ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
            )}
          >
            跨空间文档 ({allDocs.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("memory")}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-ui transition-colors",
              tab === "memory" ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
            )}
          >
            <span>白盒记忆 ({memories.filter((m) => m.status === "active").length})</span>
            {conflicts.length > 0 && <span className="size-1.5 rounded-full bg-amber" />}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <MagnifyingGlass size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <Input
              uiSize="sm"
              tone="surface"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="检索标题、正文或空间…"
              aria-label="检索知识与记忆"
              className="w-48 pl-8 sm:w-56"
            />
          </div>

          <select
            aria-label="按空间筛选"
            value={spaceFilter ?? ""}
            onChange={(e) => setSpaceFilter(e.target.value || null)}
            className="h-8 rounded-control border border-line bg-surface px-2 text-meta text-ink-2 outline-none focus:border-line-strong"
          >
            <option value="">全部空间</option>
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {tab === "memory" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <MemoryGovernancePane
            memories={memories}
            conflicts={conflicts}
            memoriesError={memoriesError}
            highlightedJump={jumpTarget?.kind === "memory" ? { id: jumpTarget.memoryId, nonce: jumpTarget.nonce } : null}
            searchQuery={query}
            spaceFilter={spaceFilter}
            onSetStatus={onSetMemoryStatus}
            onUpdateMemory={onUpdateMemory}
            onDeleteMemory={onDeleteMemory}
            onResolveConflict={onResolveConflict}
            onNotify={onNotify}
          />
        </div>
      ) : allDocs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
          <FileText size={24} className="text-ink-4" />
          <p className="mt-3 text-read font-medium text-ink">知识库暂无动态笔记</p>
          <p className="mt-1 text-ui text-ink-3">在任意空间中创建动态笔记后，这里会自动汇总并支持跨空间并置阅读。</p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Doc Index */}
          <div className="w-[248px] shrink-0 overflow-y-auto border-r border-line-soft bg-canvas p-3 max-md:w-[196px]">
            <div className="flex flex-col gap-1">
              {filteredDocs.map((doc) => {
                const isPrimary = primaryDoc?.id === doc.id;
                const isCompare = compareDoc?.id === doc.id;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => {
                      if (compareDoc && doc.id === compareDoc.id) return;
                      setPrimaryId(doc.id);
                    }}
                    className={cn(
                      "rounded-popover px-3 py-2.5 text-left transition-colors",
                      isPrimary ? "bg-surface shadow-card" : "hover:bg-hover",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-ui font-medium text-ink">{doc.title}</span>
                      {isCompare && (
                        <span className="shrink-0 rounded-badge bg-accent-tint px-1 py-0.5 text-micro text-accent-ink">
                          对照
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between text-meta text-ink-3">
                      <span className="truncate">{doc.spaceName}</span>
                      <span className="font-mono">v{doc.revision}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Split Reader */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {primaryDoc && (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-3">
                  <div>
                    <div className="text-meta text-ink-3">
                      {primaryDoc.spaceName} · v{primaryDoc.revision} · {primaryDoc.wordCount}
                    </div>
                    <h2 className="mt-0.5 text-title font-medium text-ink">{primaryDoc.title}</h2>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button variant="ghost" size="sm" onClick={() => onOpenWorkbenchNote(primaryDoc.spaceId, primaryDoc.id)}>
                      <SidebarSimple size={13.5} className="scale-x-[-1]" />
                      <span>工作台编辑</span>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => onOpenSpace(primaryDoc.spaceId)}>
                      <ArrowSquareOut size={13.5} />
                      <span>进空间</span>
                    </Button>
                    <Button variant="secondary" size="sm" onClick={startCrossCompare}>
                      <Columns size={13.5} />
                      <span>{compareDoc ? "关闭对照" : "跨空间并置"}</span>
                    </Button>
                  </div>
                </div>
                <div className="whitespace-pre-wrap text-read leading-read text-ink-2">
                  {primaryDoc.bodyText}
                </div>
              </div>
            )}

            {primaryDoc && compareDoc && (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-l border-line bg-canvas px-6 py-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-3">
                  <div className="min-w-0">
                    <div className="text-meta text-ink-3">
                      对照文档 · {compareDoc.spaceName} · v{compareDoc.revision}
                    </div>
                    <select
                      aria-label="选择对照文档"
                      value={compareDoc.id}
                      onChange={(e) => setCompareId(e.target.value)}
                      className="mt-0.5 max-w-full rounded-control border border-line bg-surface px-2 py-1 text-ui font-medium text-ink outline-none"
                    >
                      {allDocs
                        .filter((d) => d.id !== primaryDoc.id)
                        .map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.title}（{d.spaceName}）
                          </option>
                        ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        onAskCompare([
                          {
                            id: primaryDoc.id,
                            title: primaryDoc.title,
                            spaceId: primaryDoc.spaceId,
                            spaceName: primaryDoc.spaceName,
                            excerpt: primaryDoc.bodyText.slice(0, 260),
                          },
                          {
                            id: compareDoc.id,
                            title: compareDoc.title,
                            spaceId: compareDoc.spaceId,
                            spaceName: compareDoc.spaceName,
                            excerpt: compareDoc.bodyText.slice(0, 260),
                          },
                        ])
                      }
                    >
                      <Sparkle size={13} />
                      <span>基于两篇发问</span>
                    </Button>
                    <button
                      type="button"
                      aria-label="关闭对照窗格"
                      onClick={() => setCompareId(null)}
                      className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
                <div className="whitespace-pre-wrap text-read leading-read text-ink-2">
                  {compareDoc.bodyText}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
