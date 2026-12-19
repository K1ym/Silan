import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowsClockwise,
  Check,
  Copy,
  FileCode,
  FileText,
  Folder,
  FolderPlus,
  Plus,
} from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { DaemonDirEntry, SpaceFileReadResponse, SpaceMountEntry } from "@/api/silanTypes";
import { CodeFilePreview, MarkdownPreview } from "@/components/workbench/MarkdownPreview";
import { NoteArtifactStage } from "@/components/workbench/NoteArtifactStage";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { Input } from "@/ui/Input";
import type {
  ActionOutcome,
  NoteBlock,
  SpaceItem,
  SpaceNote,
  WorkbenchTarget,
} from "@/types/domain";
import { cn } from "@/lib/cn";

type DocSubMode = "notes" | "files";

function shortFolderLabel(fullPath: string): string {
  const parts = fullPath.split("/").filter(Boolean);
  return parts.length <= 2 ? fullPath : parts.slice(-2).join("/");
}

function parentDirectory(fullPath: string, roots: readonly string[]): string | null {
  if (roots.some((r) => r.replace(/\/+$/, "") === fullPath.replace(/\/+$/, ""))) {
    return null;
  }
  const idx = fullPath.lastIndexOf("/");
  if (idx <= 0) return null;
  return fullPath.slice(0, idx);
}

function fileBadge(name: string): { label: string; tone: string } {
  const lower = name.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return { label: "MD", tone: "bg-accent-tint text-accent-ink" };
  }
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) {
    return { label: "TS", tone: "bg-inset text-ink-2" };
  }
  if (lower.endsWith(".json") || lower.endsWith(".yaml") || lower.endsWith(".yml")) {
    return { label: "CFG", tone: "bg-green-tint text-green" };
  }
  return { label: "TXT", tone: "bg-inset text-ink-3" };
}

/**
 * Unified A + B + C Document & Multi-Mount Local File Surface:
 * - Index State (Inspector Gear): flat, borderless list of Living Notes & Multi-Mount Local Folders.
 * - Artifact Stage State (Wide Gear): Living Note editor (`NoteArtifactStage`) or read-only Markdown/Code viewer.
 */
export function DocumentSurface({
  space,
  notes,
  target,
  onSelectTarget,
  onCreateNote,
  onUpdateNoteBlocks,
  onDeleteNote,
  onUpdateMountedFolders,
  onNotify,
}: {
  space: SpaceItem | null;
  notes: SpaceNote[];
  target: WorkbenchTarget;
  onSelectTarget: (target: WorkbenchTarget) => void;
  onCreateNote: (spaceId: string) => Promise<ActionOutcome<SpaceNote>>;
  onUpdateNoteBlocks: (
    spaceId: string,
    noteId: string,
    blocks: NoteBlock[],
    expectedBaseRevision?: number,
  ) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onUpdateMountedFolders: (spaceId: string, folders: string[]) => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const derivedSubMode: DocSubMode =
    target.kind === "file" || (target.kind === "document-index" && target.subMode === "files")
      ? "files"
      : "notes";
  const [subMode, setSubMode] = useState<DocSubMode>(derivedSubMode);

  const [dirPath, setDirPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<DaemonDirEntry[]>([]);
  const [mounts, setMounts] = useState<SpaceMountEntry[]>([]);
  const [multiMountRoot, setMultiMountRoot] = useState(false);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<SpaceFileReadResponse | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [mountInput, setMountInput] = useState("");
  const [mountOpen, setMountOpen] = useState(false);

  const isNoteStage = target.kind === "note";
  const isFileStage = target.kind === "file" && Boolean(target.path);
  const activeNote = isNoteStage ? notes.find((n) => n.id === target.noteId) ?? null : null;

  useEffect(() => {
    setSubMode(derivedSubMode);
  }, [derivedSubMode, space?.id]);

  useEffect(() => {
    setDirPath(null);
    setEntries([]);
    setMounts([]);
    setMultiMountRoot(false);
    setDirError(null);
  }, [space?.id]);

  const loadDirectory = async (spaceId: string, nextDir?: string | null) => {
    setDirLoading(true);
    setDirError(null);
    try {
      const res = await silanClient.listSpaceFiles(spaceId, nextDir ?? undefined);
      setDirPath(res.dirPath);
      if (res.multiMount && Array.isArray(res.mounts)) {
        setMultiMountRoot(true);
        setMounts(res.mounts);
        setEntries([]);
      } else {
        setMultiMountRoot(false);
        setMounts([]);
        setEntries(res.entries);
      }
    } catch (err) {
      setEntries([]);
      setMounts([]);
      setMultiMountRoot(false);
      setDirError(err instanceof Error ? err.message : "读取目录失败");
    } finally {
      setDirLoading(false);
    }
  };

  const loadFilePreview = async (spaceId: string, filePath: string) => {
    setFileLoading(true);
    setDirError(null);
    try {
      const res = await silanClient.readSpaceFile(spaceId, filePath);
      setPreviewFile(res);
    } catch (err) {
      setPreviewFile(null);
      onNotify(`文件预览失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setFileLoading(false);
    }
  };

  useEffect(() => {
    if (!space) return;
    if (isFileStage && target.kind === "file" && target.path) {
      void loadFilePreview(space.id, target.path);
      return;
    }
    setPreviewFile(null);
    if (subMode !== "files") return;
    if (space.mountedFolders.length === 0) {
      setEntries([]);
      setMounts([]);
      setMultiMountRoot(false);
      setDirPath(null);
      setDirError(null);
      return;
    }
    void loadDirectory(space.id, dirPath);
  }, [
    space?.id,
    space?.mountedFolders.join("|"),
    subMode,
    isFileStage,
    target.kind === "file" ? target.path : "",
  ]);

  if (!space) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <FileText size={22} className="text-ink-4" />
        <p className="mt-3 text-ui font-medium text-ink">先选择一个空间</p>
        <p className="mt-1 text-meta leading-relaxed text-ink-3">
          进入任意空间后，可在此检视动态笔记与本地目录，点开任意文件自动展开为沉浸阅读舞台。
        </p>
      </div>
    );
  }

  const handleMountFolder = async () => {
    const clean = mountInput.trim();
    if (!clean) return;
    if (redactAllSecrets(clean).redactedCount > 0) {
      setMountInput("");
      onNotify("目录路径不得包含疑似密钥或凭据");
      return;
    }
    const next = [...new Set([...space.mountedFolders, clean])];
    const res = await onUpdateMountedFolders(space.id, next);
    onNotify(res.message);
    if (res.ok) {
      setMountInput("");
      setMountOpen(false);
      setDirPath(null);
    }
  };

  const renderEntryRow = (entry: DaemonDirEntry) => {
    const badge = entry.kind === "file" ? fileBadge(entry.name) : null;
    return (
      <button
        key={entry.path}
        type="button"
        onClick={() => {
          if (entry.kind === "directory") {
            void loadDirectory(space.id, entry.path);
          } else if (entry.kind === "file") {
            onSelectTarget({ kind: "file", spaceId: space.id, path: entry.path });
          }
        }}
        className="flex h-8.5 w-full items-center gap-2.5 rounded-row px-2.5 text-left text-ui transition-colors hover:bg-hover"
      >
        {entry.kind === "directory" ? (
          <Folder size={14.5} className="shrink-0 text-accent-ink" />
        ) : (
          <FileCode size={14.5} className="shrink-0 text-ink-3" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-ink">{entry.name}</span>
        {badge && (
          <span className={cn("rounded-badge px-1.5 py-0.5 font-mono text-micro", badge.tone)}>
            {badge.label}
          </span>
        )}
        {entry.sizeBytes !== null && (
          <span className="w-11 shrink-0 text-right font-mono text-micro text-ink-4 tabular-nums">
            {entry.sizeBytes > 1024 ? `${(entry.sizeBytes / 1024).toFixed(1)}K` : `${entry.sizeBytes}B`}
          </span>
        )}
      </button>
    );
  };

  // Artifact Stage 1: Living Note Editor
  if (isNoteStage && activeNote) {
    return (
      <NoteArtifactStage
        space={space}
        note={activeNote}
        onUpdateNoteBlocks={onUpdateNoteBlocks}
        onDeleteNote={
          onDeleteNote
            ? async (spId, nId) => {
                const res = await onDeleteNote(spId, nId);
                if (res.ok) {
                  onSelectTarget({ kind: "document-index", spaceId: spId, subMode: "notes" });
                }
                return res;
              }
            : undefined
        }
        onNotify={onNotify}
      />
    );
  }

  // Artifact Stage 2: Local File Preview (Markdown / Code)
  if (isFileStage) {
    const isMarkdownFile = previewFile ? /\.(md|markdown)$/i.test(previewFile.path) : false;
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-page">
        <div className="min-h-0 flex-1 overflow-y-auto">
          {fileLoading || !previewFile ? (
            <div className="px-6 py-12 text-center text-ui text-ink-3">
              {fileLoading ? "正在只读加载本地文件…" : "未读取到文件内容"}
            </div>
          ) : isMarkdownFile ? (
            <MarkdownPreview content={previewFile.content} />
          ) : (
            <CodeFilePreview content={previewFile.content} />
          )}
        </div>

        {previewFile && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line-soft bg-canvas px-4 py-2 font-mono text-micro text-ink-3">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
              <Check size={11.5} weight="bold" className="shrink-0 text-green" />
              <span className="truncate">本地只读预览 · 未披露给模型</span>
            </span>
            <div className="flex shrink-0 items-center gap-2 tabular-nums">
              <span>
                {previewFile.sizeBytes > 1024
                  ? `${(previewFile.sizeBytes / 1024).toFixed(1)} KB`
                  : `${previewFile.sizeBytes} B`}
              </span>
              <span>sha256:{previewFile.sha256.slice(0, 8)}</span>
              <button
                type="button"
                aria-label="复制文件路径"
                title="复制文件路径"
                onClick={() => {
                  void navigator.clipboard?.writeText(previewFile.path);
                  onNotify("已复制本地文件路径");
                }}
                className="flex size-6 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
              >
                <Copy size={12} />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const canGoUp = Boolean(
    dirPath &&
      (space.mountedFolders.length >= 2 ||
        parentDirectory(dirPath, space.mountedFolders) !== null),
  );

  // Inspector Index State: Flat, Borderless Notes & Multi-Mount Local Folders
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5">
        <div className="flex items-center gap-3 text-meta">
          <button
            type="button"
            onClick={() => {
              setSubMode("notes");
              onSelectTarget({ kind: "document-index", spaceId: space.id, subMode: "notes" });
            }}
            className={cn(
              "pb-0.5 transition-colors",
              subMode === "notes"
                ? "border-b-2 border-ink font-medium text-ink"
                : "text-ink-3 hover:text-ink",
            )}
          >
            动态笔记 · {notes.length}
          </button>
          <button
            type="button"
            onClick={() => {
              setSubMode("files");
              onSelectTarget({ kind: "document-index", spaceId: space.id, subMode: "files" });
            }}
            className={cn(
              "pb-0.5 transition-colors",
              subMode === "files"
                ? "border-b-2 border-ink font-medium text-ink"
                : "text-ink-3 hover:text-ink",
            )}
          >
            本地目录 · {space.mountedFolders.length}
          </button>
        </div>

        {subMode === "notes" ? (
          <button
            type="button"
            onClick={() => {
              void onCreateNote(space.id).then((res) => {
                if (!res.ok) onNotify(res.message);
                else if (res.data) onSelectTarget({ kind: "note", spaceId: space.id, noteId: res.data.id });
              });
            }}
            className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
          >
            <Plus size={12.5} />
            <span>新建</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setMountOpen((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
          >
            <FolderPlus size={12.5} />
            <span>挂载</span>
          </button>
        )}
      </div>

      {subMode === "notes" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {notes.length === 0 ? (
            <div className="px-4 py-12 text-center">
              <p className="text-ui font-medium text-ink">「{space.name}」暂无动态笔记</p>
              <p className="mt-1 text-meta text-ink-3">点击右上角「新建」，点开后将展开为专注阅读编辑画布。</p>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {notes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectTarget({ kind: "note", spaceId: space.id, noteId: n.id })}
                  className="flex w-full items-start gap-2.5 rounded-row px-2.5 py-2.5 text-left transition-colors hover:bg-hover"
                >
                  <FileText size={15} className="mt-0.5 shrink-0 text-ink-3" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-ui font-medium text-ink">{n.title}</span>
                      <span className="shrink-0 font-mono text-micro text-ink-4 tabular-nums">v{n.revision}</span>
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-meta text-ink-3">
                      {n.blocks[0]?.body || n.summary || "空白动态笔记"}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {mountOpen && (
            <div className="flex items-center gap-1.5 border-b border-line-soft px-4 py-2.5">
              <Input
                uiSize="xs"
                tone="page"
                mono
                value={mountInput}
                onChange={(e) => setMountInput(e.target.value)}
                placeholder="/home/ubuntu/notes"
                aria-label="要挂载的本地目录路径"
                className="min-w-0 flex-1"
              />
              <button
                type="button"
                onClick={() => void handleMountFolder()}
                className="h-7 shrink-0 rounded-control bg-ink px-2.5 text-meta font-medium text-surface"
              >
                挂载
              </button>
            </div>
          )}

          {space.mountedFolders.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <Folder size={22} className="text-ink-4" />
              <p className="mt-2.5 text-ui font-medium text-ink">尚未挂载本地目录</p>
              <p className="mt-1 text-meta leading-relaxed text-ink-3">
                挂载本机文件夹后，可在此浏览目录并点击文件展开只读预览，默认不发给模型。
              </p>
            </div>
          ) : (
            <>
              <div
                className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-4 py-2 font-mono text-micro text-ink-3"
                title={dirPath ?? space.mountedFolders.join(" | ")}
              >
                <div className="flex min-w-0 items-center gap-1.5 truncate">
                  {canGoUp && (
                    <button
                      type="button"
                      aria-label="返回上级目录"
                      onClick={() => {
                        const parent = dirPath ? parentDirectory(dirPath, space.mountedFolders) : null;
                        void loadDirectory(space.id, parent);
                      }}
                      className="flex size-5.5 shrink-0 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
                    >
                      <ArrowLeft size={12} />
                    </button>
                  )}
                  <Folder size={13} className="shrink-0 text-accent-ink" />
                  <span className="truncate">
                    {multiMountRoot
                      ? `全部挂载目录 (${mounts.length})`
                      : shortFolderLabel(dirPath ?? space.mountedFolders[0] ?? "")}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="刷新目录"
                  onClick={() => void loadDirectory(space.id, dirPath)}
                  className="rounded-full p-1 hover:bg-hover hover:text-ink"
                >
                  <ArrowsClockwise size={12.5} className={dirLoading ? "animate-spin" : ""} />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
                {dirError ? (
                  <p className="px-2.5 py-3 text-ui text-red">{dirError}</p>
                ) : multiMountRoot ? (
                  <div className="flex flex-col gap-3">
                    {mounts.map((m) => (
                      <div key={m.mountId}>
                        <button
                          type="button"
                          onClick={() => void loadDirectory(space.id, m.path)}
                          className="flex w-full items-center justify-between gap-2 rounded-row px-2.5 py-1.5 text-left transition-colors hover:bg-hover"
                        >
                          <span className="flex min-w-0 items-center gap-1.5 text-meta font-medium text-ink">
                            <Folder size={13.5} className="shrink-0 text-accent-ink" />
                            <span className="truncate">{m.name}</span>
                          </span>
                          <span className="shrink-0 font-mono text-micro text-ink-4">
                            {m.entries.length} 项{m.truncated ? "+" : ""}
                          </span>
                        </button>
                        <div className="mt-0.5 pl-2">
                          {m.entries.slice(0, 12).map(renderEntryRow)}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : entries.length === 0 && !dirLoading ? (
                  <p className="px-2.5 py-8 text-center text-ui text-ink-3">目录为空</p>
                ) : (
                  entries.map(renderEntryRow)
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
