import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCredentialSummary,
  SilanListCredentialsResult,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanListSpacesResult } from "@t3tools/contracts/silan/spaces";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";

import { silan } from "../../../state/silan";
import { SilanCredentialRefChip } from "./SilanCredentialRefChip";
import { resolveWorkCredentialBindings } from "./silanChatCredentials.logic";

const emptyCredentialsList: ReadonlyArray<SilanCredentialSummary> = [];
const noCredentialPermissionAtom = Atom.make(false);
const emptyCredentialsResultAtom = Atom.make(AsyncResult.initial<SilanListCredentialsResult>());
const emptySpacesResultAtom = Atom.make(AsyncResult.initial<SilanListSpacesResult>());

export function hasWorkCredentialBindings(
  work: Pick<SilanWork, "credentialBindings" | "approval">,
): boolean {
  return (
    (work.credentialBindings?.length ?? 0) > 0 ||
    (work.approval?.credentialDisclosures?.length ?? 0) > 0
  );
}

export function SilanWorkCredentialBindings({
  environmentId,
  work,
  actorName,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly actorName?: string | undefined;
}) {
  const gt = useGT();
  const hasBindings = hasWorkCredentialBindings(work);
  const canListCredentials = useAtomValue(
    hasBindings && typeof silan.listCredentials?.permissionAtom === "function"
      ? silan.listCredentials.permissionAtom(environmentId)
      : noCredentialPermissionAtom,
  );
  const credentialsResult = useAtomValue(
    hasBindings && canListCredentials && typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsResultAtom,
  );
  const spacesSupported = useAtomValue(
    hasBindings && typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : noCredentialPermissionAtom,
  );
  const spacesResult = useAtomValue(
    hasBindings && spacesSupported && typeof silan.spacesAtom === "function"
      ? silan.spacesAtom(environmentId)
      : emptySpacesResultAtom,
  );
  const spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }> = AsyncResult.isSuccess(
    spacesResult,
  )
    ? new Map(spacesResult.value.entries.map((entry) => [entry.id, { title: entry.title }]))
    : new Map();
  const resolvedCredentials = AsyncResult.isSuccess(credentialsResult)
    ? credentialsResult.value.credentials
    : emptyCredentialsList;
  const bindings = resolveWorkCredentialBindings(work, resolvedCredentials);

  if (bindings.length === 0) return null;

  return (
    <div
      data-silan-work-credential-bindings=""
      className="mt-2.5 flex flex-col gap-1.5 rounded-lg bg-silan-mist px-3.25 py-2.75 text-xs"
    >
      <div className="text-muted-foreground">
        {actorName
          ? gt("This task will inject environment variables into “{actor}”:", {
              actor: actorName,
            })
          : gt("This task will inject environment variables:")}
      </div>
      <div className="flex flex-col gap-1">
        {bindings.map((binding) => (
          <div
            key={`${binding.envVar}:${binding.credentialId}`}
            className="flex flex-wrap items-baseline gap-2"
          >
            <span data-silan-mono="" className="text-foreground">
              {binding.envVar}
            </span>
            <span aria-hidden="true" className="text-muted-foreground">
              ←
            </span>
            <SilanCredentialRefChip
              credentialId={binding.credentialId}
              credential={binding.credential}
              slug={binding.slug}
              fallbackName={binding.name}
              fallbackDigest={binding.digest}
              fallbackEnvVar={binding.envVar}
              spacesById={spacesById}
            />
          </div>
        ))}
      </div>
      <p className="leading-4.5 text-muted-foreground">
        <T>
          Injected via an in-memory lease only, never written to task logs or prompts, and released
          when the task ends. Because the Bot has terminal access, scripts can read this variable
          while running; outputs are redacted before returning.
        </T>
      </p>
    </div>
  );
}
