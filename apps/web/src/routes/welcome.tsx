import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { NoProjectsHero } from "../components/NoProjectsHero";
import { SilanOnboardingPage } from "../silan/onboarding/SilanOnboardingPage";
import { sanitizeWelcomeReturnTo } from "../silan/onboarding/silanOnboarding.logic";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";

const decodeEnvironmentId = Schema.decodeOption(EnvironmentId);

function validateWelcomeSearch(search: Record<string, unknown>): {
  readonly returnTo?: string;
} {
  const returnTo = sanitizeWelcomeReturnTo(search.returnTo);
  return returnTo === null ? {} : { returnTo };
}

export const Route = createFileRoute("/welcome")({
  validateSearch: validateWelcomeSearch,
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
  const navigate = useNavigate();
  const { returnTo } = Route.useSearch();
  const hash = useLocation({ select: (location) => location.hash });
  // A ChatGPT sign-in returns here with the computer it set up.
  const resumeEnvironmentId = hash.startsWith("agents:")
    ? Option.getOrUndefined(decodeEnvironmentId(hash.slice("agents:".length)))
    : undefined;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments, isReady } = useEnvironments();
  // Trust the id only once the catalog has it; an unknown computer falls back to this one.
  const waitingForCatalog =
    !isReady && (resumeEnvironmentId !== undefined || primaryEnvironmentId === null);
  const resumeKnown =
    resumeEnvironmentId !== undefined &&
    environments.some((environment) => environment.environmentId === resumeEnvironmentId);
  const environmentId = (resumeKnown ? resumeEnvironmentId : undefined) ?? primaryEnvironmentId;
  // The root can remount this pending outlet after navigation; do not reopen setup.
  const isWelcomeRoute = useLocation({ select: (location) => location.pathname === "/welcome" });
  const [dismissed, setDismissed] = useState(false);
  if (waitingForCatalog) return null;
  if (environmentId === null || !isWelcomeRoute || dismissed) return <NoProjectsHero />;
  return (
    <SilanOnboardingPage
      key={environmentId}
      environmentId={environmentId}
      initialStep={resumeKnown ? "setup" : "cover"}
      returnTo={returnTo}
      onExit={async (href) => {
        setDismissed(true);
        await navigate({ href, replace: true });
      }}
      onDone={async () => {
        setDismissed(true);
        await navigate({ to: "/", replace: true });
      }}
    />
  );
}
