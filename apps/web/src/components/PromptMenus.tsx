import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check } from "@/ui/icons";
import { AgentTotem } from "@/ui/AgentTotem";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type { Persona, SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

export type RealMentionItem = {
  id: string;
  label: string;
  hint: string;
  group: "Bot" | "动态笔记";
  insertText?: string;
  persona?: Persona;
  noteId?: string;
};

export type PromptTemplateItem = {
  id: string;
  cmd: string;
  hint: string;
  insert: string;
};

export const PROMPT_TEMPLATES: PromptTemplateItem[] = [
  { id: "tpl-summary", cmd: "/梳理", hint: "提炼当前空间重点与下一步", insert: "梳理当前空间的关键结论、待决问题与下一步行动：" },
  { id: "tpl-review", cmd: "/核查", hint: "检查逻辑缺口与前提假设", insert: "逐项核查以下内容的核心前提、潜在漏洞与反证条件：" },
  { id: "tpl-ruling", cmd: "/裁决", hint: "起草可落盘的空间裁决草案", insert: "帮我整理一条结构化裁决（结论 / 备选方案 / 翻案前提）：" },
];

function useRovingMenu(count: number, onClose: () => void) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => refs.current[0]?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    const items = refs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const cur = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(cur + 1 + items.length) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(cur - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      onClose();
    }
  };

  return { refs, handleKeyDown, count };
}

export function TokenPopover({
  id = "silan-token-listbox",
  placement,
  kind,
  mentions,
  commands,
  activeIdx,
  onHoverIdx,
  onPickMention,
  onPickSlash,
}: {
  id?: string;
  placement: "below" | "above";
  kind: "at" | "slash";
  mentions: RealMentionItem[];
  commands: PromptTemplateItem[];
  activeIdx: number;
  onHoverIdx: (idx: number) => void;
  onPickMention: (item: RealMentionItem) => void;
  onPickSlash: (insert: string) => void;
}) {
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  const count = kind === "at" ? mentions.length : commands.length;

  useLayoutEffect(() => {
    const el = rowRefs.current[activeIdx];
    setBox(el ? { top: el.offsetTop, height: el.offsetHeight } : null);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, count, kind]);

  return (
    <div
      id={id}
      role="listbox"
      aria-label={kind === "at" ? "召唤 Bot 或引用动态笔记" : "选择快捷流程"}
      className={cn(
        "mat-glass-chrome anim-pop-in absolute inset-x-0 z-30 max-h-60 overflow-y-auto rounded-popover p-1",
        placement === "below" ? "top-full mt-2 origin-top" : "bottom-full mb-2 origin-bottom",
      )}
    >
      <div className="relative">
        <span
          aria-hidden
          className="glide-indicator pointer-events-none absolute inset-x-0 rounded-row bg-hover"
          style={{
            top: box?.top ?? 0,
            height: box?.height ?? 0,
            opacity: box && count > 0 ? 1 : 0,
          }}
        />
        {kind === "at" &&
          mentions.map((item, idx) => (
            <button
              key={item.id}
              id={`${id}-opt-${idx}`}
              role="option"
              aria-selected={idx === activeIdx}
              ref={(el) => {
                rowRefs.current[idx] = el;
              }}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHoverIdx(idx)}
              onClick={() => onPickMention(item)}
              className="relative z-10 flex h-8 w-full items-center gap-2.5 rounded-row px-2.5 text-left"
            >
              <span className="flex size-4.5 shrink-0 items-center justify-center text-ink-3">
                {item.persona ? (
                  <AgentTotem seed={item.persona.botId ?? item.persona.id} size={17} />
                ) : (
                  <SilanUiIcon name="dynamic-note" size={14} />
                )}
              </span>
              <span className="shrink-0 text-ui font-medium text-ink">{item.label}</span>
              <span className="min-w-0 flex-1 truncate text-meta text-ink-3">{item.hint}</span>
              <span className="shrink-0 text-meta text-ink-3">{item.group}</span>
            </button>
          ))}

        {kind === "slash" &&
          commands.map((item, idx) => (
            <button
              key={item.id}
              id={`${id}-opt-${idx}`}
              role="option"
              aria-selected={idx === activeIdx}
              ref={(el) => {
                rowRefs.current[idx] = el;
              }}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHoverIdx(idx)}
              onClick={() => onPickSlash(item.insert)}
              className="relative z-10 flex h-8 w-full items-center gap-2.5 rounded-row px-2.5 text-left"
            >
              <span className="font-mono text-ui text-ink">{item.cmd}</span>
              <span className="min-w-0 flex-1 truncate text-ui text-ink-3">{item.hint}</span>
            </button>
          ))}

        {count === 0 && (
          <div className="flex h-8 items-center px-2.5 text-ui text-ink-3">没有匹配项</div>
        )}
      </div>
    </div>
  );
}

export function PersonaMenu({
  placement,
  personas,
  currentId,
  onSelect,
  onClose,
}: {
  placement: "below" | "above";
  personas: Persona[];
  currentId: string;
  onSelect: (p: Persona) => void;
  onClose: () => void;
}) {
  const { refs, handleKeyDown } = useRovingMenu(personas.length, onClose);

  return (
    <div
      role="menu"
      aria-label="选择对话对象"
      onKeyDown={handleKeyDown}
      className={cn(
        "mat-glass-chrome anim-pop-in absolute left-0 z-30 w-64 rounded-popover p-1",
        placement === "below" ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
      )}
    >
      {personas.map((p, idx) => (
        <button
          key={p.id}
          ref={(el) => {
            refs.current[idx] = el;
          }}
          role="menuitemradio"
          aria-checked={p.id === currentId}
          type="button"
          onClick={() => onSelect(p)}
          className="flex w-full items-center gap-2 rounded-row px-2.5 py-1.5 text-left transition-colors hover:bg-hover focus-visible:bg-hover"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
              <span className="truncate">{p.name}</span>
              {p.handle && (
                <span className="font-mono text-micro font-normal text-ink-3">{p.handle}</span>
              )}
            </div>
            <div className="truncate text-meta text-ink-3">{p.roleLabel}</div>
          </div>
          {p.id === currentId && <Check size={14} weight="bold" className="shrink-0 text-accent-ink" />}
        </button>
      ))}
    </div>
  );
}

export function SpaceMenu({
  placement,
  spaces,
  activeSpaceId,
  onSelect,
  onClose,
}: {
  placement: "below" | "above";
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  onSelect: (id: string | null) => void;
  onClose: () => void;
}) {
  const { refs, handleKeyDown } = useRovingMenu(spaces.length + 1, onClose);

  return (
    <div
      role="menu"
      aria-label="切换归属空间"
      onKeyDown={handleKeyDown}
      className={cn(
        "mat-glass-chrome anim-pop-in absolute left-0 z-30 w-56 rounded-popover p-1",
        placement === "below" ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
      )}
    >
      <button
        ref={(el) => {
          refs.current[0] = el;
        }}
        role="menuitemradio"
        aria-checked={activeSpaceId === null}
        type="button"
        onClick={() => onSelect(null)}
        className="flex h-8 w-full items-center justify-between rounded-row px-2.5 text-left text-ui text-ink transition-colors hover:bg-hover focus-visible:bg-hover"
      >
        <span>无归属 · 单次提问</span>
        {activeSpaceId === null && <Check size={13.5} weight="bold" className="text-accent-ink" />}
      </button>
      {spaces.length > 0 && <div className="my-1 h-px bg-line" />}
      {spaces.map((s, idx) => (
        <button
          key={s.id}
          ref={(el) => {
            refs.current[idx + 1] = el;
          }}
          role="menuitemradio"
          aria-checked={activeSpaceId === s.id}
          type="button"
          onClick={() => onSelect(s.id)}
          className="flex h-8 w-full items-center justify-between rounded-row px-2.5 text-left text-ui text-ink transition-colors hover:bg-hover focus-visible:bg-hover"
        >
          <span className="truncate">{s.name}</span>
          {activeSpaceId === s.id && <Check size={13.5} weight="bold" className="text-accent-ink" />}
        </button>
      ))}
    </div>
  );
}
