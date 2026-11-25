import { createFileRoute } from "@tanstack/react-router";

import { SilanInboxPage } from "../silan/inbox/SilanInboxPage";
import { validateSilanInboxSearch } from "../silan/inbox/silanInbox.logic";

function InboxRouteView() {
  return <SilanInboxPage search={Route.useSearch()} />;
}

export const Route = createFileRoute("/_chat/inbox")({
  validateSearch: validateSilanInboxSearch,
  component: InboxRouteView,
});
