import { createFileRoute } from "@tanstack/react-router";

import { validateSilanNotesSearch } from "../components/silan/SilanConversation.logic";
import { SilanNotesPage } from "../silan/notes/SilanNotesPage";

function NotesRouteView() {
  return <SilanNotesPage search={Route.useSearch()} />;
}

export const Route = createFileRoute("/_chat/notes")({
  validateSearch: validateSilanNotesSearch,
  component: NotesRouteView,
});
