import { createFileRoute } from "@tanstack/react-router";

import { SilanHerPage } from "../silan/her/SilanHerPage";
import { validateSilanHerSearch } from "../silan/her/silanHer.logic";

function HerRouteView() {
  return <SilanHerPage search={Route.useSearch()} />;
}

export const Route = createFileRoute("/_chat/her")({
  validateSearch: validateSilanHerSearch,
  component: HerRouteView,
});
