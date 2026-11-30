import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { SilanBotsLandingPage, validateBotsIndexSearch } from "../silan/bots";
import { useEnvironments } from "../state/environments";

function BotsIndexRouteView() {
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
  return <SilanBotsLandingPage search={search} />;
}

export const Route = createFileRoute("/_chat/bots/")({
  validateSearch: validateBotsIndexSearch,
  component: BotsIndexRouteView,
});
