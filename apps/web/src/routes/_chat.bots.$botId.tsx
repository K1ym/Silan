import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { SilanBotPage, validateBotDetailSearch } from "../silan/bots";
import { useEnvironments } from "../state/environments";

function BotDetailRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { botId } = Route.useParams();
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
  return <SilanBotPage key={botId} botId={botId} search={search} />;
}

export const Route = createFileRoute("/_chat/bots/$botId")({
  validateSearch: validateBotDetailSearch,
  component: BotDetailRouteView,
});
