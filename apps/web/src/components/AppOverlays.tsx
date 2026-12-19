import { AllSpacesModal } from "@/components/AllSpacesModal";
import { CommandPalette } from "@/components/CommandPalette";
import type { CommandJumpTarget } from "@/hooks/useSilanSession";
import type {
  ActionOutcome,
  BotRecord,
  Persona,
  SpaceCommitment,
  SpaceDeliberation,
  SpaceItem,
  SpaceNote,
  WhiteBoxMemory,
} from "@/types/domain";

export function AppOverlays({
  commandOpen,
  allSpacesOpen,
  activeSpaceId,
  spaces,
  bots,
  pinnedSpaceIds,
  memories,
  notesBySpace,
  delibsBySpace,
  commitments,
  dark,
  onCloseCommand,
  onCloseAllSpaces,
  onSelectSpace,
  onCreateSpace,
  onTogglePinSpace,
  onArchiveOrWakeSpace,
  onSelectPersona,
  onJumpEntity,
  onNewChat,
  onToggleDark,
  onNotify,
}: {
  commandOpen: boolean;
  allSpacesOpen: boolean;
  activeSpaceId: string | null;
  spaces: SpaceItem[];
  bots: BotRecord[];
  pinnedSpaceIds: Record<string, boolean>;
  memories: WhiteBoxMemory[];
  notesBySpace: Record<string, SpaceNote[]>;
  delibsBySpace: Record<string, SpaceDeliberation[]>;
  commitments: SpaceCommitment[];
  dark: boolean;
  onCloseCommand: () => void;
  onCloseAllSpaces: () => void;
  onSelectSpace: (id: string | null) => void;
  onCreateSpace: (input: {
    name: string;
    description?: string;
    mountedFolder?: string;
  }) => Promise<ActionOutcome<SpaceItem>>;
  onTogglePinSpace: (id: string) => void;
  onArchiveOrWakeSpace: (id: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onSelectPersona: (p: Persona) => void;
  onJumpEntity: (t: CommandJumpTarget) => void;
  onNewChat: () => void;
  onToggleDark: () => void;
  onNotify: (msg: string) => void;
}) {
  return (
    <>
      <CommandPalette
        open={commandOpen}
        spaces={spaces}
        bots={bots}
        memories={memories}
        notesBySpace={notesBySpace}
        delibsBySpace={delibsBySpace}
        commitments={commitments}
        dark={dark}
        onSelectSpace={onSelectSpace}
        onSelectPersona={onSelectPersona}
        onJumpEntity={onJumpEntity}
        onNewChat={onNewChat}
        onToggleDark={onToggleDark}
        onClose={onCloseCommand}
      />

      <AllSpacesModal
        open={allSpacesOpen}
        activeSpaceId={activeSpaceId}
        spaces={spaces}
        pinnedSpaceIds={pinnedSpaceIds}
        onSelectSpace={(id) => onSelectSpace(id)}
        onCreateSpace={onCreateSpace}
        onTogglePin={onTogglePinSpace}
        onArchiveOrWakeSpace={onArchiveOrWakeSpace}
        onNotify={onNotify}
        onClose={onCloseAllSpaces}
      />
    </>
  );
}
