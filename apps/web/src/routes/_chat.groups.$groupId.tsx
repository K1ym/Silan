import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { SilanGroupPage, validateBotGroupSearch } from "../silan/bots";
import { useEnvironments } from "../state/environments";

function BotGroupRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { groupId } = Route.useParams();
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
  return <SilanGroupPage key={groupId} groupId={groupId} search={search} />;
}

export const Route = createFileRoute("/_chat/groups/$groupId")({
  validateSearch: validateBotGroupSearch,
  component: BotGroupRouteView,
});
