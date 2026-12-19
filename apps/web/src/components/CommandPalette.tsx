import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MagnifyingGlass, Moon, NotePencil, Sun } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { DaemonSearchHit } from "@/api/silanTypes";
import type { CommandJumpTarget } from "@/hooks/useSilanSession";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import { OverlayModal } from "@/ui/OverlayModal";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { AgentTotem } from "@/ui/AgentTotem";
import { SilanLogo } from "@/ui/SilanLogo";
import type {
  BotRecord,
  Persona,
  SpaceCommitment,
  SpaceDeliberation,
  SpaceItem,
  SpaceNote,
  WhiteBoxMemory,
} from "@/types/domain";
import { cn } from "@/lib/cn";

type PaletteRow = {
  id: string;
  group: "空间" | "动态笔记" | "记忆" | "裁决与承诺" | "Bot" | "操作";
  label: string;
  hint: string;
  icon: ReactNode;
  run: () => void;
};

export function CommandPalette({
  open,
  spaces,
  bots,
  memories,
  notesBySpace,
  delibsBySpace,
  commitments,
  dark,
  onSelectSpace,
  onSelectPersona,
  onJumpEntity,
  onNewChat,
  onToggleDark,
  onClose,
}: {
  open: boolean;
  spaces: SpaceItem[];
  bots: BotRecord[];
  memories: WhiteBoxMemory[];
  notesBySpace: Record<string, SpaceNote[]>;
  delibsBySpace: Record<string, SpaceDeliberation[]>;
  commitments: SpaceCommitment[];
  dark: boolean;
  onSelectSpace: (spaceId: string | null) => void;
  onSelectPersona: (persona: Persona) => void;
  onJumpEntity: (target: CommandJumpTarget) => void;
  onNewChat: () => void;
  onToggleDark: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const [serverHits, setServerHits] = useState<DaemonSearchHit[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setServerHits([]);
    setIdx(0);
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  // Debounced full-text SQLite FTS5 trigram search via GET /api/search (`allowCrossSpace=true&discloseCrossSpace=true`)
  useEffect(() => {
    const trimmed = query.trim();
    if (!open || trimmed.length < 2) {
      setServerHits([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void silanClient
        .globalSearch(trimmed, { allowCrossSpace: true, discloseCrossSpace: true })
        .then((res) => {
          if (!cancelled) setServerHits(res.hits.filter((h) => !h.redacted));
        })
        .catch(() => {
          if (!cancelled) setServerHits([]);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const rows = useMemo<PaletteRow[]>(() => {
    const nonce = Date.now();
    const spaceMap = Object.fromEntries(spaces.map((s) => [s.id, s.name]));
    const out: PaletteRow[] = [];

    out.push(
      {
        id: "act-new",
        group: "操作",
        label: "开启新对话",
        hint: "保留当前空间开始干净会话",
        icon: <NotePencil size={14.5} className="shrink-0 text-ink-3" />,
        run: onNewChat,
      },
      {
        id: "act-theme",
        group: "操作",
        label: dark ? "切换浅色瓷白模式" : "切换深色黑曜模式",
        hint: "即时切换明暗主题",
        icon: dark ? (
          <Sun size={14.5} className="shrink-0 text-ink-3" />
        ) : (
          <Moon size={14.5} className="shrink-0 text-ink-3" />
        ),
        run: onToggleDark,
      },
    );

    for (const sp of spaces.filter((s) => s.lifecycleState !== "archived")) {
      out.push({
        id: `sp-${sp.id}`,
        group: "空间",
        label: sp.name,
        hint: sp.mountedFolders[0] ?? sp.description ?? "进入空间工作区",
        icon: <SilanUiIcon name="space" size={14.5} className="text-ink-3" />,
        run: () => onSelectSpace(sp.id),
      });
    }

    for (const b of bots.filter((x) => x.lifecycleState !== "archived")) {
      out.push({
        id: `bot-${b.id}`,
        group: "Bot",
        label: `${b.name} (${b.handle})`,
        hint: b.disclosureLabel,
        icon: b.isMainBrain ? (
          <SilanLogo size={15} variant="cobalt" />
        ) : (
          <AgentTotem seed={b.id} size={16} />
        ),
        run: () => onSelectPersona(botRecordToPersona(b)),
      });
    }

    for (const [spId, notes] of Object.entries(notesBySpace)) {
      for (const n of notes) {
        out.push({
          id: `doc-${n.id}`,
          group: "动态笔记",
          label: n.title,
          hint: `${spaceMap[spId] ?? spId} · v${n.revision}`,
          icon: <SilanUiIcon name="dynamic-note" size={14.5} className="text-ink-3" />,
          run: () => onJumpEntity({ kind: "doc", docId: n.id, spaceId: spId, nonce }),
        });
      }
    }

    for (const m of memories) {
      out.push({
        id: `mem-${m.id}`,
        group: "记忆",
        label: m.title,
        hint: `${m.scopeLabel}${m.status === "archived" ? " · 已归档" : ""}`,
        icon: <SilanUiIcon name="memory" size={14.5} className="text-ink-3" />,
        run: () => onJumpEntity({ kind: "memory", memoryId: m.id, nonce }),
      });
    }

    for (const [spId, list] of Object.entries(delibsBySpace)) {
      for (const d of list) {
        out.push({
          id: `dl-${d.id}`,
          group: "裁决与承诺",
          label: d.chosen,
          hint: `空间裁决 · ${spaceMap[spId] ?? spId}`,
          icon: <SilanUiIcon name="deliberate" size={14.5} className="text-ink-3" />,
          run: () => onJumpEntity({ kind: "ruling", spaceId: spId, rulingId: d.id, nonce }),
        });
      }
    }

    for (const c of commitments.filter((x) => !x.done)) {
      out.push({
        id: `cm-${c.id}`,
        group: "裁决与承诺",
        label: c.title,
        hint: `${spaceMap[c.spaceId] ?? c.spaceId} · ${c.direction === "owed_by_me" ? "我承诺" : "待跟进"}`,
        icon: <SilanUiIcon name="commitment" size={14.5} className="text-ink-3" />,
        run: () => onJumpEntity({ kind: "commitment", commitmentId: c.id, nonce }),
      });
    }

    return out;
  }, [
    spaces,
    bots,
    notesBySpace,
    memories,
    delibsBySpace,
    commitments,
    dark,
    onNewChat,
    onToggleDark,
    onSelectSpace,
    onSelectPersona,
    onJumpEntity,
  ]);

  const filtered = useMemo<PaletteRow[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows.slice(0, 14);
    const localHits = rows.filter(
      (r) =>
        r.label.toLowerCase().includes(q) ||
        r.hint.toLowerCase().includes(q) ||
        r.group.toLowerCase().includes(q),
    );
    const seen = new Set(localHits.map((r) => r.id));
    const nonce = Date.now();
    const spaceMap = Object.fromEntries(spaces.map((s) => [s.id, s.name]));
    const extra: PaletteRow[] = [];

    for (const hit of serverHits) {
      const cleanSnippet = hit.snippet.replace(/\[\[|\]\]/g, "");
      const spLabel = hit.spaceId ? (spaceMap[hit.spaceId] ?? hit.spaceId) : "全局";
      if (hit.entityKind === "note" && hit.spaceId) {
        const id = `doc-${hit.entityId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        extra.push({
          id,
          group: "动态笔记",
          label: hit.title,
          hint: `${spLabel} · ${cleanSnippet.slice(0, 36)}`,
          icon: <SilanUiIcon name="dynamic-note" size={14.5} className="text-ink-3" />,
          run: () => onJumpEntity({ kind: "doc", docId: hit.entityId, spaceId: hit.spaceId!, nonce }),
        });
      } else if (hit.entityKind === "memory") {
        const id = `mem-${hit.entityId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        extra.push({
          id,
          group: "记忆",
          label: hit.title,
          hint: `${spLabel} · ${cleanSnippet.slice(0, 36)}`,
          icon: <SilanUiIcon name="memory" size={14.5} className="text-ink-3" />,
          run: () => onJumpEntity({ kind: "memory", memoryId: hit.entityId, nonce }),
        });
      } else if (hit.entityKind === "deliberation" && hit.spaceId) {
        const id = `dl-${hit.entityId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        extra.push({
          id,
          group: "裁决与承诺",
          label: hit.title,
          hint: `空间裁决 · ${spLabel}`,
          icon: <SilanUiIcon name="deliberate" size={14.5} className="text-ink-3" />,
          run: () => onJumpEntity({ kind: "ruling", spaceId: hit.spaceId!, rulingId: hit.entityId, nonce }),
        });
      } else if (hit.entityKind === "commitment") {
        const id = `cm-${hit.entityId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        extra.push({
          id,
          group: "裁决与承诺",
          label: hit.title,
          hint: `${spLabel} · 承诺`,
          icon: <SilanUiIcon name="commitment" size={14.5} className="text-ink-3" />,
          run: () => onJumpEntity({ kind: "commitment", commitmentId: hit.entityId, nonce }),
        });
      }
    }
    return [...localHits, ...extra].slice(0, 18);
  }, [rows, query, serverHits, spaces, onJumpEntity]);

  useEffect(() => {
    setIdx(0);
  }, [query]);

  return (
    <OverlayModal
      open={open}
      label="全局命令与搜索"
      align="top"
      maxWidthClass="max-w-[560px]"
      onClose={onClose}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "ArrowDown" && filtered.length > 0) {
          e.preventDefault();
          setIdx((i) => (i + 1) % filtered.length);
        } else if (e.key === "ArrowUp" && filtered.length > 0) {
          e.preventDefault();
          setIdx((i) => (i - 1 + filtered.length) % filtered.length);
        } else if (e.key === "Enter" && filtered[idx]) {
          e.preventDefault();
          filtered[idx].run();
          onClose();
        }
      }}
    >
      <div className="flex h-12 items-center gap-2.5 border-b border-line-soft px-4">
        <MagnifyingGlass size={15.5} className="shrink-0 text-ink-3" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索空间、动态笔记正文、记忆、裁决、承诺或 Bot…"
          aria-label="搜索命令或实体"
          className="palette-input min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-ink-3"
        />
        <kbd className="rounded-badge bg-page px-1.5 py-0.5 font-mono text-micro text-ink-3 shadow-keycap">
          ESC
        </kbd>
      </div>

      <div className="max-h-[340px] overflow-y-auto bg-surface p-1.5">
        {filtered.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-ui text-ink-3">
            <SilanUiIcon name="memory" size={15} />
            <span>未找到匹配内容</span>
          </div>
        ) : (
          filtered.map((item, i) => (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => setIdx(i)}
              onClick={() => {
                item.run();
                onClose();
              }}
              className={cn(
                "flex h-9 w-full items-center gap-2.5 rounded-row px-2.5 text-left transition-colors",
                i === idx ? "bg-hover-2 text-ink" : "text-ink-2 hover:bg-hover",
              )}
            >
              {item.icon}
              <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">
                {item.label}
              </span>
              <span className="max-w-[180px] truncate text-meta text-ink-3">{item.hint}</span>
              <span className="shrink-0 rounded-badge bg-inset px-1.5 py-0.5 text-micro text-ink-3">
                {item.group}
              </span>
            </button>
          ))
        )}
      </div>
    </OverlayModal>
  );
}
