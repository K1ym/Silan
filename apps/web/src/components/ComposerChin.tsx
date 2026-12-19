import type { RefObject } from "react";
import { CaretDown, Folder, Lock } from "@/ui/icons";
import { SpaceMenu } from "@/components/PromptMenus";
import { MAIN_BRAIN_PERSONA, type Persona, type SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

export function ComposerChin({
  compact,
  placement,
  persona,
  spaces,
  activeSpace,
  activeSpaceId,
  noteCount,
  mountedFolderCount,
  spaceMenuOpen,
  spaceBtnRef,
  onSelectPersona,
  onToggleSpaceMenu,
  onSelectSpace,
  onCloseSpaceMenu,
  onOpenDocuments,
}: {
  compact: boolean;
  placement: "below" | "above";
  persona: Persona;
  spaces: SpaceItem[];
  activeSpace: SpaceItem | null;
  activeSpaceId: string | null;
  noteCount: number;
  mountedFolderCount: number;
  spaceMenuOpen: boolean;
  spaceBtnRef: RefObject<HTMLButtonElement | null>;
  onSelectPersona: (persona: Persona) => void;
  onToggleSpaceMenu: () => void;
  onSelectSpace: (spaceId: string | null) => void;
  onCloseSpaceMenu: () => void;
  onOpenDocuments: () => void;
}) {
  const totalMaterials = noteCount + mountedFolderCount;
  const fanSheets = Math.min(3, Math.max(1, totalMaterials));

  return (
    <div
      className={cn(
        "relative mx-4 flex items-center justify-between gap-3 border border-t-0 border-line bg-inset text-ui shadow-chin",
        compact
          ? "-mt-2.5 rounded-b-drawer px-3.5 pt-3.5 pb-1.5"
          : "-mt-3 rounded-b-chin px-4 pt-4.5 pb-2",
      )}
    >
      {persona.blindReview ? (
        <>
          <span className="inline-flex min-w-0 items-center gap-1.5 text-ink-2">
            <Lock size={12} className="shrink-0 text-ink-3" />
            <span className="truncate">独立盲审舱 · 遵循隔离披露策略</span>
          </span>
          <button
            type="button"
            onClick={() => onSelectPersona(MAIN_BRAIN_PERSONA)}
            className="-my-1 inline-flex min-h-6 shrink-0 items-center rounded-control px-1.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
          >
            切回 Silan
          </button>
        </>
      ) : (
        <>
          <div className="relative inline-flex min-w-0">
            <button
              ref={spaceBtnRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={spaceMenuOpen}
              onClick={onToggleSpaceMenu}
              className="-my-1 inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-control px-1.5 text-ink-2 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
            >
              <Folder size={13} className="shrink-0 text-ink-3" />
              <span className="truncate font-medium text-ink">
                {activeSpace ? activeSpace.name : "无归属"}
              </span>
              <CaretDown size={11.5} className="shrink-0 text-ink-3" />
            </button>

            {spaceMenuOpen && (
              <SpaceMenu
                placement={placement}
                spaces={spaces}
                activeSpaceId={activeSpaceId}
                onSelect={onSelectSpace}
                onClose={onCloseSpaceMenu}
              />
            )}
          </div>

          {activeSpace ? (
            <button
              type="button"
              onClick={onOpenDocuments}
              className="group/fan -my-1 inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-control px-1.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-9"
            >
              <span className="material-fan" aria-hidden>
                {Array.from({ length: fanSheets }, (_, idx) => (
                  <span key={idx} className="material-fan-sheet" />
                ))}
              </span>
              <span className="tabular-nums">
                {noteCount} 文档{mountedFolderCount > 0 ? ` · ${mountedFolderCount} 目录` : ""}
              </span>
            </button>
          ) : (
            <span className="text-meta text-ink-3">单次提问 · 不挂载空间</span>
          )}
        </>
      )}
    </div>
  );
}
