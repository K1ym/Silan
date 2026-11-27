import { useAtomValue } from "@effect/atom-react";
import { resolveSilanSurfaceGate } from "@t3tools/client-runtime/state/silan";
import { useGT } from "gt-react";
import { Atom } from "effect/reactivity";
import { lazy, Suspense } from "react";

import type { SilanSearch } from "../../components/silan/SilanConversation.logic";
import { silanEnvironmentSelectionAtom } from "../../components/silan/SilanConversation";
import { SilanPaper, SilanPaperCallout } from "../../components/silan/SilanPaper";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { silanNotesPanelRef, useRightPanelStore } from "../../rightPanelStore";
import { silan } from "../../state/silan";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";

const SilanNotesPanel = lazy(() => import("../../components/silan/SilanNotesPanel"));
const noCapability = Atom.make(false);

export function SilanNotesPage({ search }: { readonly search: SilanSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const notesSupported = useAtomValue(
    environmentId === null ? noCapability : silan.notesCapability(environmentId),
  );
  const gate = resolveSilanSurfaceGate(selection, notesSupported);
  const message =
    gate === "select-environment"
      ? gt("Choose a computer for Silan.", { $context: "silan notes select computer" })
      : gate === "connecting"
        ? gt("Connecting to Silan…")
        : gate === "no-computer"
          ? gt("No computer connected", { $context: "silan unconnected capsule" })
          : gate === "unavailable"
            ? gt("Notes are not available on this computer.", {
                $context: "silan notes computer unavailable",
              })
            : null;

  const notesPanelRef = environmentId !== null ? silanNotesPanelRef(environmentId) : null;

  return (
    <>
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        {message === null && environmentId !== null ? (
          <Suspense fallback={null}>
            <SilanNotesPanel
              key={environmentId}
              environmentId={environmentId}
              online={selection.status === "ready"}
            />
          </Suspense>
        ) : (
          <>
            <WorkspacePageHeader electron={isElectron}>
              <h1 className="min-w-0 truncate text-sm font-medium">{gt("Notes")}</h1>
            </WorkspacePageHeader>
            <div className="flex flex-1 items-center justify-center overflow-auto scrollbar-gutter-both">
              <SilanPaper width="note" className="flex flex-col items-center gap-4 text-center">
                <SilanEmptyIllustration
                  id={selection.status === "offline" ? "offline" : "no-notes"}
                  maxWidthPx={180}
                />
                <SilanPaperCallout className="justify-center text-center text-muted-foreground">
                  {message}
                </SilanPaperCallout>
              </SilanPaper>
            </div>
          </>
        )}
      </SidebarInset>

      {message === null && environmentId !== null && notesPanelRef !== null ? (
        <SilanRightPanelHost
          hostRef={notesPanelRef}
          environmentId={environmentId}
          project={null}
          backLabel={gt("Back to note", { $context: "silan notes mobile side chat back" })}
          silanChatAvailable={selection.status === "ready"}
          onAddSilanChat={() => {
            const currentPageId =
              useRightPanelStore.getState().silanNotesByEnvironment[environmentId]?.pageId ??
              undefined;
            useRightPanelStore
              .getState()
              .openSilanChat(notesPanelRef, currentPageId ? { notePageId: currentPageId } : {});
          }}
        />
      ) : null}
    </>
  );
}
