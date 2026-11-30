import { useGT } from "gt-react";
import { BookOpenIcon, CornerDownLeftIcon, FileTextIcon, SlashIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { detectSilanComposerTrigger } from "../../../components/silan/SilanConversation.logic";
import { SilanCompanionAvatar } from "../../silanAvatars";
import type { ComposerMenuOption } from "../types";

type ComposerActiveTrigger = NonNullable<ReturnType<typeof detectSilanComposerTrigger>>;

export function ComposerMentionPopover({
  activeTrigger,
  menuOptions,
  clampedOptionIndex,
  onHighlight,
  onChoose,
}: {
  readonly activeTrigger: ComposerActiveTrigger;
  readonly menuOptions: ReadonlyArray<ComposerMenuOption>;
  readonly clampedOptionIndex: number;
  readonly onHighlight: (index: number) => void;
  readonly onChoose: (option: ComposerMenuOption) => void;
}) {
  const gt = useGT();
  return (
    <div
      role="listbox"
      aria-label={activeTrigger.mode === "mention" ? gt("Mention") : gt("Actions")}
      className="absolute inset-x-0 bottom-full z-30 mb-2 w-64 rounded-xl bg-popover p-1.5 text-popover-foreground shadow-silan-overlay"
    >
      <div className="relative">
        <span
          aria-hidden="true"
          data-silan-glide-highlight=""
          style={{
            top: `${clampedOptionIndex * 32}px`,
            height: "30px",
          }}
          className="pointer-events-none absolute inset-x-0 rounded-md bg-silan-row"
        />
        {menuOptions.map((option, index) => (
          <button
            key={option.id}
            type="button"
            role="option"
            aria-selected={index === clampedOptionIndex}
            onMouseEnter={() => onHighlight(index)}
            onMouseDown={(event) => {
              event.preventDefault();
              onChoose(option);
            }}
            className={cn(
              "relative z-10 flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-start text-xs text-foreground outline-none",
              index === clampedOptionIndex && "font-medium",
            )}
          >
            {option.kind === "bot" ? (
              <SilanCompanionAvatar avatar={option.avatar} state="idle" diameterPx={16} />
            ) : option.kind === "note" ? (
              <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            ) : option.kind === "memory" ? (
              <BookOpenIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            ) : (
              <SlashIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            )}
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            <span className="ms-auto shrink-0 text-xs text-muted-foreground">
              {option.kindLabel}
            </span>
          </button>
        ))}
      </div>
      <div
        data-silan-mono=""
        className="mt-1 flex items-center justify-between border-t border-border/70 px-2 pt-1.5 pb-0.5 text-xs text-muted-foreground"
      >
        <span>{gt("↑↓ Navigate")}</span>
        <span className="inline-flex items-center gap-1">
          <CornerDownLeftIcon aria-hidden="true" className="size-3" />
          <span>{gt("Insert")}</span>
        </span>
      </div>
    </div>
  );
}
