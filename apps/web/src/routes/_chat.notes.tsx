import { createFileRoute } from "@tanstack/react-router";

import { validateSilanSearch } from "../components/silan/SilanConversation.logic";
import { SilanNotesPage } from "../silan/notes/SilanNotesPage";

function NotesRouteView() {
  return <SilanNotesPage search={Route.useSearch()} />;
}

export const Route = createFileRoute("/_chat/notes")({
  validateSearch: validateSilanSearch,
  component: NotesRouteView,
});
