import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { ArrowUp, CaretDown, Plus } from "@/ui/icons";
import { AttachedChipRow } from "@/components/AttachedChipRow";
import { ComposerChin } from "@/components/ComposerChin";
import {
  PersonaMenu,
  PROMPT_TEMPLATES,
  TokenPopover,
  type RealMentionItem,
} from "@/components/PromptMenus";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import { parseTokenAtCaret, redactAllSecrets } from "@/lib/promptHelpers";
import {
  MAIN_BRAIN_PERSONA,
  type AttachedChip,
  type BotRecord,
  type Persona,
  type SpaceItem,
  type SpaceNote,
} from "@/types/domain";
import { cn } from "@/lib/cn";

export type { AttachedChip };

type OverlayKind = "at" | "slash" | "persona" | "space" | null;

export function PromptBar({
  mode,
  persona,
  spaces,
  activeSpaceId,
  activeSpaceNotes,
  bots,
  busy = false,
  focusTrigger,
  dismissOverlaySignal,
  draftRestore = null,
  onSelectPersona,
  onSelectSpace,
  onOpenDocuments,
  onOverlayChange,
  onNotify,
  onSubmit,
}: {
  mode: "hero" | "docked";
  persona: Persona;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  activeSpaceNotes: SpaceNote[];
  bots: BotRecord[];
  busy?: boolean;
  focusTrigger?: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenDocuments: () => void;
  onOverlayChange?: (open: boolean) => void;
  onNotify?: (message: string) => void;
  onSubmit: (payload: { text: string; chips: AttachedChip[] }) => Promise<boolean> | boolean | void;
}) {
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [chips, setChips] = useState<AttachedChip[]>([]);
  const [overlay, setOverlay] = useState<OverlayKind>(null);
  const [tokenDismissed, setTokenDismissed] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [secretHintCount, setSecretHintCount] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const personaBtnRef = useRef<HTMLButtonElement>(null);
  const spaceBtnRef = useRef<HTMLButtonElement>(null);

  const activeSpace = spaces.find((s) => s.id === activeSpaceId) ?? null;
  const activePersonas = useMemo<Persona[]>(() => {
    const peerBots = bots
      .filter((b) => !b.isMainBrain && b.lifecycleState !== "archived")
      .map(botRecordToPersona);
    return [MAIN_BRAIN_PERSONA, ...peerBots];
  }, [bots]);

  const mentionPool = useMemo<RealMentionItem[]>(() => {
    const botItems: RealMentionItem[] = bots
      .filter((b) => !b.isMainBrain && b.lifecycleState !== "archived")
      .map((b) => ({
        id: `bot-${b.id}`,
        label: b.handle,
        hint: `${b.name} · ${b.disclosureLabel}`,
        group: "Bot",
        insertText: `${b.handle} `,
        persona: botRecordToPersona(b),
      }));
    const noteItems: RealMentionItem[] = activeSpaceNotes.map((n) => ({
      id: `note-${n.id}`,
      label: n.title,
      hint: `v${n.revision} · ${n.wordCount}`,
      group: "动态笔记",
      noteId: n.id,
    }));
    return [...botItems, ...noteItems];
  }, [bots, activeSpaceNotes]);

  const placement: "below" | "above" = mode === "hero" ? "below" : "above";
  const token = overlay === null && !tokenDismissed ? parseTokenAtCaret(draft, caret) : null;
  const tokenKind: "at" | "slash" | null =
    overlay === "at" || overlay === "slash" ? overlay : token?.kind ?? null;
  const tokenQuery = overlay === "at" || overlay === "slash" ? "" : token?.query ?? "";

  const mentionRows =
    tokenKind === "at"
      ? mentionPool.filter(
          (m) =>
            !tokenQuery ||
            m.label.toLowerCase().includes(tokenQuery.toLowerCase()) ||
            m.hint.toLowerCase().includes(tokenQuery.toLowerCase()),
        )
      : [];
  const slashRows =
    tokenKind === "slash"
      ? PROMPT_TEMPLATES.filter(
          (c) =>
            !tokenQuery ||
            c.cmd.toLowerCase().includes(tokenQuery.toLowerCase()) ||
            c.hint.toLowerCase().includes(tokenQuery.toLowerCase()),
        )
      : [];
  const tokenCount = tokenKind === "at" ? mentionRows.length : slashRows.length;
  const hasOverlay = overlay !== null || tokenKind !== null;

  useEffect(() => {
    onOverlayChange?.(hasOverlay);
  }, [hasOverlay, onOverlayChange]);

  useEffect(() => {
    if (dismissOverlaySignal && dismissOverlaySignal > 0) {
      setOverlay(null);
      setTokenDismissed(true);
    }
  }, [dismissOverlaySignal]);

  useEffect(() => {
    setActiveIdx(0);
  }, [tokenKind, tokenQuery]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [draft, mode]);

  useEffect(() => {
    if (focusTrigger && focusTrigger > 0) textareaRef.current?.focus();
  }, [focusTrigger]);

  const dismissOverlay = useCallback(
    (restoreTo?: "persona" | "space" | "textarea") => {
      setOverlay(null);
      if (token) setTokenDismissed(true);
      if (restoreTo === "persona") personaBtnRef.current?.focus();
      else if (restoreTo === "space") spaceBtnRef.current?.focus();
      else if (restoreTo === "textarea") textareaRef.current?.focus();
    },
    [token],
  );

  useEffect(() => {
    if (!hasOverlay) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        dismissOverlay();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissOverlay("textarea");
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [hasOverlay, dismissOverlay]);

  const spliceToken = (replacement: string) => {
    if (token) {
      const next = `${draft.slice(0, token.start)}${replacement}${draft.slice(token.end)}`;
      const nextCaret = token.start + replacement.length;
      setDraft(next);
      setCaret(nextCaret);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
      });
    } else {
      const next = replacement ? `${draft}${draft && !draft.endsWith(" ") ? " " : ""}${replacement}` : draft;
      setDraft(next);
      setCaret(next.length);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
    setOverlay(null);
    setTokenDismissed(false);
  };

  const handlePickMention = (item: RealMentionItem) => {
    if (item.insertText && activeSpaceId) {
      spliceToken(item.insertText);
      return;
    }
    if (item.persona) {
      onSelectPersona(item.persona);
      spliceToken("");
      return;
    }
    setChips((cur) =>
      cur.some((c) => c.id === item.id) ? cur : [...cur, { id: item.id, label: item.label, noteId: item.noteId }],
    );
    spliceToken("");
  };

  const applySecretGuard = (nextText: string): { text: string; redacted: number } => {
    const { cleaned, redactedCount } = redactAllSecrets(nextText);
    if (redactedCount > 0) {
      setSecretHintCount((c) => c + redactedCount);
      setChips((cur) =>
        cur.some((c) => c.secret)
          ? cur
          : [...cur, { id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", secret: true }],
      );
      onNotify?.("已自动拦截明文凭据并替换为占位符");
      return { text: cleaned, redacted: redactedCount };
    }
    return { text: nextText, redacted: 0 };
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const text = e.clipboardData.getData("text/plain");
    const { cleaned, redactedCount } = redactAllSecrets(text);
    if (redactedCount > 0) {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart ?? draft.length;
      const end = el.selectionEnd ?? draft.length;
      const next = `${draft.slice(0, start)}${cleaned}${draft.slice(end)}`;
      setDraft(next);
      setCaret(start + cleaned.length);
      setTokenDismissed(false);
      setSecretHintCount((c) => c + redactedCount);
      setChips((cur) =>
        cur.some((c) => c.secret)
          ? cur
          : [...cur, { id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", secret: true }],
      );
      onNotify?.("已于粘贴边界拦截明文凭据并替换为占位符");
    }
  };

  const handleChange = (val: string, nextCaret: number) => {
    setTokenDismissed(false);
    const { text, redacted } = applySecretGuard(val);
    setDraft(text);
    setCaret(redacted > 0 ? text.length : nextCaret);
  };

  const lastRestoreNonceRef = useRef(0);
  useEffect(() => {
    if (!draftRestore || draftRestore.nonce <= lastRestoreNonceRef.current) return;
    lastRestoreNonceRef.current = draftRestore.nonce;
    setDraft(draftRestore.text);
    setCaret(draftRestore.text.length);
    setChips(draftRestore.chips);
  }, [draftRestore]);

  const noteChips = chips.filter((c) => !c.secret);
  const canSend = (draft.trim().length > 0 || noteChips.length > 0) && !busy;

  const submitNow = async () => {
    if (!canSend) return;
    const { text: guardedText, redacted } = applySecretGuard(draft);
    if (redacted > 0) {
      setDraft(guardedText);
      setCaret(guardedText.length);
      return;
    }
    if (!guardedText.trim() && noteChips.length === 0) return;
    const accepted = await onSubmit({ text: guardedText, chips });
    if (accepted === false) return;
    setDraft("");
    setCaret(0);
    setChips([]);
    setSecretHintCount(0);
    setOverlay(null);
    setTokenDismissed(false);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (tokenKind) {
      if (e.key === "ArrowDown" && tokenCount > 0) {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % tokenCount);
        return;
      }
      if (e.key === "ArrowUp" && tokenCount > 0) {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + tokenCount) % tokenCount);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && tokenCount > 0) {
        e.preventDefault();
        if (tokenKind === "at") handlePickMention(mentionRows[activeIdx]);
        else spliceToken(slashRows[activeIdx].insert);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissOverlay("textarea");
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitNow();
    }
  };

  const compact = mode === "docked";

  return (
    <div ref={rootRef} className="relative w-full">
      {/* Subtle 1.5px Liquid Glass Refraction Rim wrapping pure opaque solid composer core */}
      <div className="mat-glass-rim relative z-10 shadow-composer focus-within:shadow-composer-focus">
        <div
          className={cn(
            "relative flex flex-col rounded-composer-inner bg-composer",
            compact ? "px-3.5 pt-3 pb-2.5" : "px-4 pt-3.5 pb-2.5",
          )}
        >
          <AttachedChipRow
            chips={chips}
            secretHintCount={secretHintCount}
            onRemoveChip={(chip) => {
              setChips((cur) => cur.filter((x) => x.id !== chip.id));
              if (chip.secret) setSecretHintCount(0);
            }}
          />

          <textarea
            ref={textareaRef}
            rows={compact ? 1 : 2}
            value={draft}
            onPaste={handlePaste}
            onChange={(e) => handleChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
            onClick={(e) => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyDown={handleKeyDown}
            role="combobox"
            aria-expanded={tokenKind !== null}
            aria-controls={tokenKind ? "silan-token-listbox" : undefined}
            aria-activedescendant={tokenKind && tokenCount > 0 ? `silan-token-listbox-opt-${activeIdx}` : undefined}
            aria-autocomplete="list"
            placeholder={
              persona.isRole
                ? `直接向 ${persona.name} 提问…`
                : activeSpace
                  ? `在「${activeSpace.name}」里发问，输入 @ 召唤 Bot，/ 调用指令…`
                  : "直接提问，或输入 @ 选择专属 Bot…"
            }
            aria-label="输入给 Silan 的消息"
            className={cn(
              "composer-textarea w-full resize-none bg-transparent text-base leading-composer text-ink placeholder:text-ink-3 max-sm:text-subhead",
              compact ? "min-h-[26px]" : "min-h-[54px]",
            )}
          />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="-ml-1.5 flex items-center gap-0.5">
              <button
                type="button"
                aria-label="引用 Bot 或动态笔记"
                aria-expanded={overlay === "at"}
                onClick={() => setOverlay((cur) => (cur === "at" ? null : "at"))}
                className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:size-9"
              >
                <Plus size={16} />
              </button>

              <div className="relative">
                <button
                  ref={personaBtnRef}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={overlay === "persona"}
                  onClick={() => setOverlay((cur) => (cur === "persona" ? null : "persona"))}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-ui font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink max-sm:h-9"
                >
                  {persona.blindReview && <span className="size-1.5 rounded-full bg-amber" />}
                  <span>{persona.name}</span>
                  <CaretDown size={11.5} className="text-ink-3" />
                </button>

                {overlay === "persona" && (
                  <PersonaMenu
                    placement={placement}
                    personas={activePersonas}
                    currentId={persona.id}
                    onSelect={(p) => {
                      onSelectPersona(p);
                      dismissOverlay("persona");
                    }}
                    onClose={() => dismissOverlay("persona")}
                  />
                )}
              </div>
            </div>

            <button
              type="button"
              aria-label="发送"
              disabled={!canSend}
              onClick={submitNow}
              className={cn(
                "flex size-8 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast enabled:active:scale-[0.94] max-sm:size-9",
                canSend ? "bg-ink text-surface shadow-send" : "bg-inset text-ink-3",
              )}
            >
              <ArrowUp size={15} weight="bold" />
            </button>
          </div>

          {tokenKind && (
            <TokenPopover
              placement={placement}
              kind={tokenKind}
              mentions={mentionRows}
              commands={slashRows}
              activeIdx={activeIdx}
              onHoverIdx={setActiveIdx}
              onPickMention={handlePickMention}
              onPickSlash={(ins) => spliceToken(ins)}
            />
          )}
        </div>
      </div>

      {/* Sculpted Lower Chin: Active Space + Real Notes/Folders Counter */}
      <ComposerChin
        compact={compact}
        placement={placement}
        persona={persona}
        spaces={spaces}
        activeSpace={activeSpace}
        activeSpaceId={activeSpaceId}
        noteCount={activeSpaceNotes.length}
        mountedFolderCount={activeSpace?.mountedFolders.length ?? 0}
        spaceMenuOpen={overlay === "space"}
        spaceBtnRef={spaceBtnRef}
        onSelectPersona={onSelectPersona}
        onToggleSpaceMenu={() => setOverlay((cur) => (cur === "space" ? null : "space"))}
        onSelectSpace={(id) => {
          onSelectSpace(id);
          dismissOverlay("space");
        }}
        onCloseSpaceMenu={() => dismissOverlay("space")}
        onOpenDocuments={onOpenDocuments}
      />
    </div>
  );
}
