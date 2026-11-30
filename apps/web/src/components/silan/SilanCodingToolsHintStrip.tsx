import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowRightIcon, XIcon } from "lucide-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { listSilanReadyProviders } from "../../silan/onboarding/silanOnboarding.logic";
import { serverEnvironment } from "../../state/server";
import { AntigravityIcon, ClaudeAI, OpenAI } from "../Icons";

const CODING_TOOLS_HINT_DISMISSED_KEY = "silan:dismissed-coding-tools-hint:v1";

/**
 * Quiet, dismissible hint strip shown below the empty-home composer ONLY when her chat model
 * is configured and zero coding providers are ready on this environment.
 */
export function SilanCodingToolsHintStrip({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const [dismissed, setDismissed] = useLocalStorage(
    CODING_TOOLS_HINT_DISMISSED_KEY,
    false,
    Schema.Boolean,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);

  if (dismissed || !providers) return null;
  const readyProviders = listSilanReadyProviders({ providers, settings });
  if (readyProviders.length > 0) return null;

  return (
    <div
      role="status"
      data-silan-coding-tools-hint=""
      className="mt-3.5 flex w-full flex-wrap items-center justify-between gap-3 rounded-xl bg-(--silan-side-panel) px-3.5 py-2.5 ring-1 ring-inset ring-border"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="inline-flex shrink-0 items-center" aria-hidden="true">
          <span className="grid size-6 place-items-center rounded-md bg-(--silan-paper) ring-1 ring-inset ring-border">
            <ClaudeAI className="size-3.5" />
          </span>
          <span className="-ms-1.25 grid size-6 place-items-center rounded-md bg-(--silan-paper) text-foreground ring-1 ring-inset ring-border">
            <OpenAI className="size-3.5" />
          </span>
          <span className="-ms-1.25 grid size-6 place-items-center rounded-md bg-(--silan-paper) ring-1 ring-inset ring-border">
            <AntigravityIcon className="size-3.5" />
          </span>
        </div>
        <div className="min-w-0">
          <div className="text-sm leading-5 font-medium text-foreground">
            <T>No coding tool set up yet</T>
          </div>
          <div className="text-xs leading-4.5 text-muted-foreground">
            <T>Install Claude Code or Codex so Silan can edit code and run commands.</T>
          </div>
        </div>
      </div>

      <div className="inline-flex shrink-0 items-center gap-2">
        <Link
          to="/settings/providers"
          search={{ environmentId }}
          className="inline-flex h-7 items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span>
            <T context="coding tools light hint">Set up</T>
          </span>
          <ArrowRightIcon className="size-3 shrink-0" aria-hidden="true" />
        </Link>
        <button
          type="button"
          aria-label={gt("Dismiss coding tools hint")}
          onClick={() => setDismissed(true)}
          className="grid size-6.5 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <XIcon className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
