import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { Atom } from "effect/reactivity";
import { lazy, Suspense } from "react";

import type { SilanSearch } from "../../components/silan/SilanConversation.logic";
import { silanEnvironmentSelectionAtom } from "../../components/silan/SilanConversation";
import { Empty, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { silan } from "../../state/silan";

const SilanNotesPanel = lazy(() => import("../../components/silan/SilanNotesPanel"));
const noCapability = Atom.make(false);

/** Notes as a whole page, until the notes sidebar (direction §8) is settled. */
export function SilanNotesPage({ search }: { readonly search: SilanSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const notesSupported = useAtomValue(
    environmentId === null ? noCapability : silan.notesCapability(environmentId),
  );
  const available = selection.status === "ready" || selection.status === "offline";
  const message =
    selection.status === "select-environment"
      ? gt("Choose an environment for Silan.")
      : selection.status === "loading" || environmentId === null
        ? gt("Connecting to Silan…")
        : !available || !notesSupported
          ? gt("Notes are not available on this environment.")
          : null;

  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="min-w-0 truncate text-sm font-semibold">{gt("Notes")}</h1>
      </WorkspacePageHeader>
      {message === null && environmentId !== null ? (
        <Suspense fallback={null}>
          <SilanNotesPanel
            key={environmentId}
            environmentId={environmentId}
            online={selection.status === "ready"}
          />
        </Suspense>
      ) : (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{message}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </SidebarInset>
  );
}
