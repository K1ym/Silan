import { useCallback, useEffect, useState } from "react";
import type {
  ConversationTurn,
  SpaceItem,
  SpaceNote,
  WorkbenchTab,
  WorkbenchTarget,
} from "@/types/domain";

/**
 * Adaptive A + B + C Right Workbench State Hook:
 * - Two-gear width (`360px` Inspector <-> `580px` Artifact Stage) with manual override lock.
 * - Cleans stale note/space targets automatically on delete/archive/shred.
 */
export function useWorkbenchState(params: {
  effectiveSpaceId: string | null;
  activeSpaces: SpaceItem[];
  notesBySpace: Record<string, SpaceNote[]>;
  turns: ConversationTurn[];
  hasActiveInFlight: boolean;
  pendingEffectsCount: number;
  onBeforeOpen: () => void;
}) {
  const {
    effectiveSpaceId,
    activeSpaces,
    notesBySpace,
    turns,
    hasActiveInFlight,
    pendingEffectsCount,
    onBeforeOpen,
  } = params;

  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchTarget, setWorkbenchTarget] = useState<WorkbenchTarget>({ kind: "context" });
  const [workbenchManualWidth, setWorkbenchManualWidth] = useState<number | null>(null);
  const [workbenchManualWide, setWorkbenchManualWide] = useState<boolean | null>(null);

  const isArtifactStage =
    workbenchTarget.kind === "note" ||
    (workbenchTarget.kind === "file" && Boolean(workbenchTarget.path));
  const workbenchWide = workbenchManualWide ?? isArtifactStage;
  const workbenchWidth = workbenchManualWidth ?? (workbenchWide ? 580 : 360);

  useEffect(() => {
    if (workbenchTarget.kind === "note") {
      const spNotes = notesBySpace[workbenchTarget.spaceId] ?? [];
      if (!spNotes.some((n) => n.id === workbenchTarget.noteId)) {
        setWorkbenchTarget({ kind: "document-index", spaceId: workbenchTarget.spaceId, subMode: "notes" });
      }
    } else if (workbenchTarget.kind === "file" || workbenchTarget.kind === "document-index") {
      if (workbenchTarget.spaceId && !activeSpaces.some((s) => s.id === workbenchTarget.spaceId)) {
        setWorkbenchTarget({ kind: "context" });
      }
    }
  }, [activeSpaces, notesBySpace, workbenchTarget]);

  const openWorkbench = useCallback((target: WorkbenchTarget) => {
    setWorkbenchTarget(target);
    setWorkbenchOpen(true);
  }, []);

  const setWorkbenchWidth = useCallback((next: number) => {
    setWorkbenchManualWidth(next);
    setWorkbenchManualWide(next >= 480);
  }, []);

  const toggleWorkbenchWide = useCallback(() => {
    const nextWide = !workbenchWide;
    setWorkbenchManualWide(nextWide);
    setWorkbenchManualWidth(nextWide ? 580 : 360);
  }, [workbenchWide]);

  const toggleWorkbench = useCallback(() => {
    setWorkbenchOpen((open) => {
      if (!open) {
        onBeforeOpen();
        if (hasActiveInFlight || pendingEffectsCount > 0) {
          setWorkbenchTarget({ kind: "execution" });
        } else {
          const spId = effectiveSpaceId;
          const sp = spId ? activeSpaces.find((s) => s.id === spId) : null;
          const hasDocs = sp && ((notesBySpace[sp.id]?.length ?? 0) > 0 || sp.mountedFolders.length > 0);
          setWorkbenchTarget(hasDocs ? { kind: "document-index", spaceId: sp.id } : { kind: "context" });
        }
      }
      return !open;
    });
  }, [
    activeSpaces,
    effectiveSpaceId,
    hasActiveInFlight,
    notesBySpace,
    onBeforeOpen,
    pendingEffectsCount,
  ]);

  const switchWorkbenchTab = useCallback(
    (tab: WorkbenchTab) => {
      if (tab === "context") {
        setWorkbenchTarget({ kind: "context" });
      } else if (tab === "execution") {
        const lastAgent = [...turns].reverse().find((t) => t.role === "agent");
        setWorkbenchTarget({ kind: "execution", turnId: lastAgent?.id });
      } else {
        const spId = effectiveSpaceId ?? activeSpaces[0]?.id;
        setWorkbenchTarget({ kind: "document-index", spaceId: spId, subMode: "notes" });
      }
      setWorkbenchOpen(true);
    },
    [activeSpaces, effectiveSpaceId, turns],
  );

  return {
    workbenchOpen,
    setWorkbenchOpen,
    workbenchTarget,
    setWorkbenchTarget,
    workbenchWidth,
    workbenchWide,
    setWorkbenchWidth,
    toggleWorkbenchWide,
    openWorkbench,
    toggleWorkbench,
    switchWorkbenchTab,
  };
}
