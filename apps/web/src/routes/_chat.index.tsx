import { createFileRoute } from "@tanstack/react-router";
import { AliceConversation } from "../components/alice/AliceConversation";
import { validateAliceSearch } from "../components/alice/AliceConversation.logic";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const search = Route.useSearch();
  const { environments, isReady } = useEnvironments();

  if (
    authGateState.status === "hosted-static" &&
    search.environmentId === undefined &&
    isReady &&
    environments.length === 0
  ) {
    return <HostedEmptyState />;
  }
  return <AliceConversation search={search} />;
}

export const Route = createFileRoute("/_chat/")({
  validateSearch: validateAliceSearch,
  component: ChatIndexRouteView,
});
