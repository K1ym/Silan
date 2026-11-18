import { createFileRoute } from "@tanstack/react-router";
import { AliceConversation } from "../components/alice/AliceConversation";
import { validateAliceSearch } from "../components/alice/AliceConversation.logic";

export const Route = createFileRoute("/_chat/alice")({
  validateSearch: validateAliceSearch,
  component: () => <AliceConversation search={Route.useSearch()} />,
});
