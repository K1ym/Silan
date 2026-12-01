import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { SilanSpacePage, validateSpaceRouteSearch } from "../silan/spaces";
import { useEnvironments } from "../state/environments";

function SpaceDetailRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { spaceId } = Route.useParams();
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
  return <SilanSpacePage key={spaceId} spaceId={spaceId} search={search} />;
}

export const Route = createFileRoute("/_chat/spaces/$spaceId")({
  validateSearch: validateSpaceRouteSearch,
  component: SpaceDetailRouteView,
});
