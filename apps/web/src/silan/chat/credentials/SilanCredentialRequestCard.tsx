import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon, ClockIcon, ExternalLinkIcon, LockIcon, MinusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Button, InlineButton } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { useDeadlinePassed } from "../../../hooks/useDeadline";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  formatCredentialDigest,
  isValidLocalSecretValue,
} from "../../settings/silanCredentials.logic";
import { formatTemporaryCredentialCountdownText } from "./SilanCredentialRefChip";
import {
  parseCredentialRequestSafeUrl,
  resolveCredentialRequestDisplayStatus,
  resolveDefaultRequestSaveOption,
  resolveRequestSavePayload,
  selectEligibleCredentialsForRequest,
  type CredentialRequestSaveOption,
} from "./silanChatCredentials.logic";
import "./silanChatCredentials.css";

const SECRET_INPUT_SECURITY_PROPS = {
  type: "password" as const,
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "off",
  spellCheck: false,
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
};

function clearDomSecretInput(input: HTMLInputElement | null): void {
  if (!input) return;
  input.value = "";
}

function formatCredentialRequestFailure(
  failure: unknown,
  gt: ReturnType<typeof useGT>,
  mode: "answer" | "reissue" = "answer",
): string {
  if (failure && typeof failure === "object" && "_tag" in failure) {
    if (failure._tag === "SilanAccessDeniedError") {
      return mode === "reissue"
        ? gt("This connection does not have permission to request credentials again.")
        : gt("This connection does not have permission to answer credential requests.");
    }
    if (failure._tag === "SilanCredentialError" && "reason" in failure) {
      switch (failure.reason) {
        case "requestRateLimited":
          return gt("Declined twice within 10 minutes. Wait a moment before requesting again.");
        case "requestNotFound":
          return gt("This credential request was not found.");
        case "requestExpired":
          return gt("This credential request has expired.");
        case "requestAlreadyResolved":
          return gt("This credential request has already been answered.");
        case "invalidScope":
          return gt("The selected credential is not available in this space.");
        case "revoked":
          return gt("The selected credential has been revoked.");
        case "invalidInput":
          return gt("Check the credential name and secret value, then try again.");
        default:
          break;
      }
    }
  }
  return mode === "reissue"
    ? gt("Could not request this credential again. Try again.")
    : gt("Could not save the credential. Try again.");
}

export function SilanCredentialRequestCard({
  environmentId,
  request,
  credentials,
  spacesById,
  botName,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: SilanCredentialRequestRecord;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly botName?: string | null | undefined;
}) {
  const gt = useGT();
  const nowMs = useNowSecond();
  const expiresMs =
    request.status === "pending" && request.expiresAt !== null
      ? Date.parse(request.expiresAt)
      : null;
  const deadlinePassed = useDeadlinePassed(
    expiresMs !== null && Number.isFinite(expiresMs) ? expiresMs : null,
  );
  const displayStatus = deadlinePassed
    ? "expired"
    : resolveCredentialRequestDisplayStatus(request, nowMs);

  const [answeredCredential, setAnsweredCredential] = useState<SilanCredentialSummary | null>(null);

  const resolvedCredential =
    (request.credentialId
      ? credentials.find((cred) => cred.id === request.credentialId)
      : undefined) ?? answeredCredential;

  if (displayStatus === "filled") {
    const digest = resolvedCredential ? formatCredentialDigest(resolvedCredential) : null;
    const countdown = resolvedCredential?.expiresAt
      ? formatTemporaryCredentialCountdownText(gt, resolvedCredential.expiresAt, nowMs)
      : null;
    const spaceTitle = resolvedCredential?.spaceId
      ? spacesById.get(resolvedCredential.spaceId)?.title
      : request.spaceId
        ? spacesById.get(request.spaceId)?.title
        : null;
    const savedSummary = countdown
      ? countdown
      : request.saveMode === "oneTime"
        ? gt("Saved temporarily (auto-clears in 24h)")
        : spaceTitle && resolvedCredential?.spaceId
          ? gt("Saved to “{space}” vault", { space: spaceTitle })
          : gt("Saved to Credentials");

    return (
      <div
        data-silan-credential-request-card="filled"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-silan-mist px-3 py-2.25 text-xs leading-5 text-foreground"
      >
        <div className="inline-flex min-w-0 flex-wrap items-center gap-1.75">
          <CheckIcon
            aria-hidden="true"
            className="size-3.75 shrink-0 text-silan-ok-foreground"
            strokeWidth={1.8}
          />
          <span className="font-medium">{request.label}</span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span className="text-muted-foreground">{savedSummary}</span>
          {digest ? (
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              ({digest})
            </span>
          ) : null}
        </div>
        <InlineButton tone="default" render={<Link to="/settings/secrets" />}>
          <T>Manage in Settings</T>
        </InlineButton>
      </div>
    );
  }

  if (displayStatus === "declined") {
    return <DeclinedCredentialRequestCard environmentId={environmentId} request={request} />;
  }

  if (displayStatus === "expired") {
    return (
      <div
        data-silan-credential-request-card="expired"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-silan-mist px-3 py-2.25 text-xs leading-5 text-foreground"
      >
        <div className="inline-flex min-w-0 flex-wrap items-center gap-1.75">
          <ClockIcon
            aria-hidden="true"
            className="size-3.75 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
          />
          <span className="font-medium">{request.label}</span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span className="text-muted-foreground">
            <T>Request expired after 24 hours</T>
          </span>
        </div>
      </div>
    );
  }

  return (
    <PendingCredentialRequestForm
      environmentId={environmentId}
      request={request}
      credentials={credentials}
      spacesById={spacesById}
      botName={botName}
      onAnsweredCredential={setAnsweredCredential}
    />
  );
}

function DeclinedCredentialRequestCard({
  environmentId,
  request,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: SilanCredentialRequestRecord;
}) {
  const gt = useGT();
  const inFlightRef = useRef(false);
  const canReissue = useAtomValue(silan.reissueCredentialRequest.permissionAtom(environmentId));
  const reissueRequest = useAtomCommand(silan.reissueCredentialRequest, {
    label: "silan-reissue-credential-request",
    reportFailure: false,
    reportDefect: false,
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const canTriggerReissue = request.conversationId !== null && request.runId !== null;

  const handleReissue = async () => {
    if (!canTriggerReissue || !canReissue || submitting || inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);
    const result = await reissueRequest({
      environmentId,
      input: { requestId: request.id },
    });
    inFlightRef.current = false;
    setSubmitting(false);
    if (result._tag === "Failure") {
      setErrorMessage(
        formatCredentialRequestFailure(squashAtomCommandFailure(result), gt, "reissue"),
      );
    }
  };

  return (
    <div
      data-silan-credential-request-card="declined"
      className="flex flex-col gap-1.5 rounded-lg bg-silan-mist px-3 py-2.25 text-xs leading-5 text-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex min-w-0 flex-wrap items-center gap-1.75">
          <MinusIcon
            aria-hidden="true"
            className="size-3.75 shrink-0 text-muted-foreground"
            strokeWidth={1.6}
          />
          <span className="font-medium">{request.label}</span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span className="text-muted-foreground">
            <T>You chose not to share this</T>
          </span>
        </div>
        {canTriggerReissue ? (
          <InlineButton
            tone="default"
            disabled={!canReissue || submitting}
            onClick={() => void handleReissue()}
          >
            {submitting
              ? gt("Requesting…", { $context: "silan credential request reissue" })
              : gt("Request again", { $context: "silan credential request reissue" })}
          </InlineButton>
        ) : null}
      </div>
      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}

function PendingCredentialRequestForm({
  environmentId,
  request,
  credentials,
  spacesById,
  botName,
  onAnsweredCredential,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: SilanCredentialRequestRecord;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly botName?: string | null | undefined;
  readonly onAnsweredCredential: (credential: SilanCredentialSummary) => void;
}) {
  const gt = useGT();
  const nowMs = useNowSecond();
  const baseId = useId();
  const secretInputRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);

  const canAnswer = useAtomValue(silan.answerCredentialRequest.permissionAtom(environmentId));
  const answerRequest = useAtomCommand(silan.answerCredentialRequest, {
    label: "silan-answer-credential-request",
    // Keep plaintext secrets out of error logs and diagnostic reporters.
    reportFailure: false,
    reportDefect: false,
  });

  const eligibleCredentials = selectEligibleCredentialsForRequest(credentials, request, nowMs);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [secretValue, setSecretValue] = useState("");
  const [name, setName] = useState(() => request.suggestedName ?? request.label);
  const [saveOption, setSaveOption] = useState<CredentialRequestSaveOption>(() =>
    resolveDefaultRequestSaveOption(request),
  );
  const [selectedCredentialId, setSelectedCredentialId] = useState<string>(
    () => eligibleCredentials[0]?.id ?? "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveSelectedCredentialId = eligibleCredentials.some(
    (cred) => cred.id === selectedCredentialId,
  )
    ? selectedCredentialId
    : (eligibleCredentials[0]?.id ?? "");

  const clearSecret = () => {
    setSecretValue("");
    clearDomSecretInput(secretInputRef.current);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the write-only DOM input value when the card unmounts
  useEffect(
    () => () => {
      clearDomSecretInput(secretInputRef.current);
    },
    [],
  );

  const spaceTitle = request.spaceId ? (spacesById.get(request.spaceId)?.title ?? null) : null;
  const safeLink = parseCredentialRequestSafeUrl(request.url);
  const isBridgedBot = request.origin?.kind === "botThread";
  const headerOriginText = isBridgedBot
    ? botName
      ? gt("{bot} requested a private credential · Not saved to chat", { bot: botName })
      : gt("Bot requested a private credential · Not saved to chat")
    : gt("Private credential request · Not saved to chat");

  const saveOptions: ReadonlyArray<{
    readonly value: CredentialRequestSaveOption;
    readonly label: string;
  }> = [
    ...(request.spaceId !== null
      ? [
          {
            value: "space" as const,
            label: spaceTitle
              ? gt("Save to “{space}” vault", { space: spaceTitle })
              : gt("Save to this space vault"),
          },
        ]
      : []),
    {
      value: "global",
      label: gt("Save to global vault"),
    },
    {
      value: "oneTime",
      label: gt("Temporary for this task (auto-clears in 24h)"),
    },
  ];

  const handleModeChange = (nextMode: "new" | "existing") => {
    if (nextMode === mode) return;
    if (mode === "new") clearSecret();
    setErrorMessage(null);
    setMode(nextMode);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAnswer || submitting || inFlightRef.current) return;

    if (mode === "new") {
      const trimmedName = name.trim();
      if (trimmedName.length === 0) {
        setErrorMessage(gt("Enter a name for this credential."));
        return;
      }
      if (!isValidLocalSecretValue(secretValue)) {
        setErrorMessage(gt("Enter a secret value before saving."));
        return;
      }
      const rawSecret = secretValue;
      const { scope, saveMode } = resolveRequestSavePayload(saveOption, request);
      inFlightRef.current = true;
      setSubmitting(true);
      setErrorMessage(null);

      const result = await answerRequest({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          requestId: request.id,
          reply: {
            action: "saveNew",
            secret: rawSecret,
            name: trimmedName,
            ...(request.serviceKind !== null ? { serviceKind: request.serviceKind } : {}),
            ...(request.suggestedEnvVar !== null ? { envVarName: request.suggestedEnvVar } : {}),
            scope,
            saveMode,
          },
        },
      }).finally(() => {
        inFlightRef.current = false;
        setSubmitting(false);
      });

      if (result._tag === "Success") {
        clearSecret();
        if (result.value.credential) {
          onAnsweredCredential(result.value.credential);
        }
        return;
      }
      setErrorMessage(formatCredentialRequestFailure(squashAtomCommandFailure(result), gt));
      return;
    }

    const chosen = eligibleCredentials.find((cred) => cred.id === effectiveSelectedCredentialId);
    if (!chosen) {
      setErrorMessage(gt("Select a saved credential to share."));
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);
    const result = await answerRequest({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        requestId: request.id,
        reply: {
          action: "useExisting",
          credentialId: chosen.id,
        },
      },
    }).finally(() => {
      inFlightRef.current = false;
      setSubmitting(false);
    });

    if (result._tag === "Success") {
      clearSecret();
      onAnsweredCredential(result.value.credential ?? chosen);
      return;
    }
    setErrorMessage(formatCredentialRequestFailure(squashAtomCommandFailure(result), gt));
  };

  const handleDecline = async () => {
    if (!canAnswer || submitting || inFlightRef.current) return;
    clearSecret();
    inFlightRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);
    const result = await answerRequest({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        requestId: request.id,
        reply: { action: "decline" },
      },
    }).finally(() => {
      inFlightRef.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Failure") {
      setErrorMessage(formatCredentialRequestFailure(squashAtomCommandFailure(result), gt));
    }
  };

  const secretInputId = `${baseId}-secret`;
  const nameInputId = `${baseId}-name`;
  const canSubmit =
    canAnswer &&
    !submitting &&
    (mode === "new"
      ? name.trim().length > 0 && isValidLocalSecretValue(secretValue)
      : effectiveSelectedCredentialId.length > 0);

  return (
    <form
      data-silan-credential-request-card="pending"
      aria-label={`${gt("Private credential request")} · ${request.label}`}
      autoComplete="off"
      onSubmit={(event) => void handleSubmit(event)}
      className="flex min-w-0 flex-col gap-3.5 p-4 sm:px-4.5 sm:py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{headerOriginText}</span>
        <span className="font-medium text-silan-ochre-foreground">
          <T>Needs approval</T>
        </span>
      </div>

      <div className="min-w-0 space-y-1">
        <h3 className="text-sm leading-5.5 font-medium text-foreground wrap-anywhere">
          {request.label}
        </h3>
        {request.reason.trim().length > 0 ? (
          <p className="text-xs leading-5 text-muted-foreground wrap-anywhere">{request.reason}</p>
        ) : null}
        {safeLink ? (
          <div className="pt-1">
            <a
              href={safeLink.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex flex-wrap items-center gap-1 text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span>{gt("Create token on {host}", { host: safeLink.host })}</span>
              <ExternalLinkIcon aria-hidden="true" className="size-3 shrink-0" />
              <span data-silan-mono="" className="ms-1 text-2xs font-normal text-muted-foreground">
                {safeLink.displayUrl}
              </span>
            </a>
          </div>
        ) : null}
      </div>

      {/* Q5: 1Password / externalRef tab stays hidden in this release. */}
      <div data-silan-cred-mode-tabs="" role="group" aria-label={gt("Credential source")}>
        <button
          type="button"
          data-silan-cred-mode-tab=""
          aria-pressed={mode === "new"}
          disabled={submitting}
          onClick={() => handleModeChange("new")}
        >
          <T>Enter new secret</T>
        </button>
        <button
          type="button"
          data-silan-cred-mode-tab=""
          aria-pressed={mode === "existing"}
          disabled={submitting}
          onClick={() => handleModeChange("existing")}
        >
          <T>Use existing credential</T>
        </button>
      </div>

      {mode === "new" ? (
        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="min-w-0">
            <label htmlFor={secretInputId} className="sr-only">
              {request.label}
            </label>
            <Input
              ref={secretInputRef}
              id={secretInputId}
              font="mono"
              nativeInput
              {...SECRET_INPUT_SECURITY_PROPS}
              placeholder={gt("Paste {label} (never written to chat)", { label: request.label })}
              value={secretValue}
              disabled={!canAnswer || submitting}
              onChange={(event) => {
                setSecretValue(event.currentTarget.value);
                if (errorMessage) setErrorMessage(null);
              }}
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={nameInputId} className="text-2xs text-muted-foreground">
                <T>Credential name</T>
              </label>
              <Input
                id={nameInputId}
                size="compact"
                value={name}
                maxLength={120}
                disabled={!canAnswer || submitting}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                  if (errorMessage) setErrorMessage(null);
                }}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-2xs text-muted-foreground">
                <T>Save mode and scope</T>
              </span>
              <Select
                items={saveOptions.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
                value={saveOption}
                disabled={!canAnswer || submitting}
                onValueChange={(next) => {
                  if (next === "space" || next === "global" || next === "oneTime") {
                    setSaveOption(next);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Save mode and scope")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {saveOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
        </div>
      ) : eligibleCredentials.length > 0 ? (
        <div
          role="radiogroup"
          aria-label={gt("Saved credentials")}
          className="flex flex-col gap-1.5"
        >
          {eligibleCredentials.map((cred) => {
            const digest = formatCredentialDigest(cred);
            const countdown = cred.expiresAt
              ? formatTemporaryCredentialCountdownText(gt, cred.expiresAt, nowMs)
              : null;
            const credSpaceTitle = cred.spaceId
              ? (spacesById.get(cred.spaceId)?.title ?? gt("Space"))
              : gt("Global");
            const checked = cred.id === effectiveSelectedCredentialId;
            return (
              <label
                key={cred.id}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg bg-silan-mist px-3 py-2.5 text-xs transition-colors hover:bg-silan-row"
              >
                <input
                  type="radio"
                  name={`${baseId}-existing`}
                  checked={checked}
                  disabled={!canAnswer || submitting}
                  onChange={() => {
                    setSelectedCredentialId(cred.id);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  className="accent-primary"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground">{cred.name}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-muted-foreground">
                    {cred.envVarName ? (
                      <>
                        <span data-silan-mono="" className="text-2xs">
                          {cred.envVarName}
                        </span>
                        <span aria-hidden="true">·</span>
                      </>
                    ) : null}
                    <span data-silan-mono="" className="text-2xs">
                      {digest}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{credSpaceTitle}</span>
                    {countdown ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-silan-ochre-foreground">{countdown}</span>
                      </>
                    ) : null}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <p className="rounded-lg bg-silan-mist px-3 py-2.5 text-xs text-muted-foreground">
          <T>No saved credentials available in this space yet. Enter a new secret above.</T>
        </p>
      )}

      {!canAnswer ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>This connection does not have permission to answer credential requests.</T>
        </p>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <LockIcon aria-hidden="true" className="size-3.25 shrink-0" strokeWidth={1.5} />
          <span>
            <T>Sent over a private channel to this computer. Never visible to the model.</T>
          </span>
        </span>
        <div className="ms-auto flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="compact"
            disabled={!canAnswer || submitting}
            onClick={() => void handleDecline()}
          >
            <T>Not now</T>
          </Button>
          <Button type="submit" variant="default" size="compact" disabled={!canSubmit}>
            {submitting ? <T>Saving…</T> : <T>Save securely and continue</T>}
          </Button>
        </div>
      </div>
    </form>
  );
}
