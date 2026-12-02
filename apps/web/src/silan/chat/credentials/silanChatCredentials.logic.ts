import type {
  SilanCredentialId,
  SilanCredentialRequestRecord,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialServiceKind,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanMessageId, SilanRunId } from "@t3tools/contracts/silan/domain";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import {
  detectHighConfidenceSecrets,
  substituteDetectedSecret,
  type DetectedSecretMatch,
} from "@t3tools/shared/secretDetector";

import {
  CREDENTIAL_SERVICE_TEMPLATES,
  formatCredentialDigest,
} from "../../settings/silanCredentials.logic";

type CredentialRequestDisplayStatus = "pending" | "filled" | "declined" | "expired";

export type CredentialRequestSaveOption = "space" | "global" | "oneTime";

export const CREDENTIAL_REF_TOKEN_PATTERN = /\[cred:([a-z0-9][a-z0-9_-]{0,63})\]/gu;

function ascendingTimestamp(left: string, right: string): number {
  return left.localeCompare(right);
}

export function resolveCredentialRequestDisplayStatus(
  request: Pick<SilanCredentialRequestRecord, "status" | "expiresAt">,
  nowMs: number,
): CredentialRequestDisplayStatus {
  switch (request.status) {
    case "saved":
      return "filled";
    case "cancelled":
      return "declined";
    case "expired":
      return "expired";
    case "pending": {
      if (request.expiresAt !== null) {
        const expiresMs = Date.parse(request.expiresAt);
        if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
          return "expired";
        }
      }
      return "pending";
    }
  }
}

export function partitionConversationCredentialRequests(
  requests: ReadonlyArray<SilanCredentialRequestRecord>,
  runsByMessageId: ReadonlyMap<SilanMessageId, Pick<SilanRunSummary, "id" | "activity">>,
): {
  readonly byMessageId: ReadonlyMap<SilanMessageId, ReadonlyArray<SilanCredentialRequestRecord>>;
  readonly trailing: ReadonlyArray<SilanCredentialRequestRecord>;
} {
  if (requests.length === 0) {
    return { byMessageId: new Map(), trailing: [] };
  }

  const messageIdByRunId = new Map<SilanRunId, SilanMessageId>();
  const messageIdByRequestId = new Map<string, SilanMessageId>();

  for (const [messageId, run] of runsByMessageId) {
    messageIdByRunId.set(run.id, messageId);
    for (const entry of run.activity ?? []) {
      if (entry.kind === "credentialRequest") {
        messageIdByRequestId.set(entry.requestId, messageId);
      }
    }
  }

  const byMessage = new Map<SilanMessageId, Array<SilanCredentialRequestRecord>>();
  const trailing: Array<SilanCredentialRequestRecord> = [];

  for (const request of requests) {
    const anchoredMessageId =
      messageIdByRequestId.get(request.id) ??
      (request.runId !== null ? messageIdByRunId.get(request.runId) : undefined);
    if (anchoredMessageId !== undefined) {
      const bucket = byMessage.get(anchoredMessageId);
      if (bucket) bucket.push(request);
      else byMessage.set(anchoredMessageId, [request]);
    } else {
      trailing.push(request);
    }
  }

  const sortOrder = (
    left: SilanCredentialRequestRecord,
    right: SilanCredentialRequestRecord,
  ): number =>
    ascendingTimestamp(left.createdAt, right.createdAt) || left.id.localeCompare(right.id);

  for (const bucket of byMessage.values()) {
    bucket.sort(sortOrder);
  }
  trailing.sort(sortOrder);

  return { byMessageId: byMessage, trailing };
}

export function selectEligibleCredentialsForRequest(
  credentials: ReadonlyArray<SilanCredentialSummary>,
  request: Pick<SilanCredentialRequestRecord, "spaceId" | "serviceKind">,
  nowMs: number,
): ReadonlyArray<SilanCredentialSummary> {
  const eligible = credentials.filter((cred) => {
    if (cred.revokedAt !== null) return false;
    if (cred.expiresAt) {
      const expiresMs = Date.parse(cred.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) return false;
    }
    if (cred.spaceId === null) return true;
    return request.spaceId !== null && cred.spaceId === request.spaceId;
  });

  return eligible.toSorted((left, right) => {
    const leftService =
      request.serviceKind !== null && left.serviceKind === request.serviceKind ? 0 : 1;
    const rightService =
      request.serviceKind !== null && right.serviceKind === request.serviceKind ? 0 : 1;
    if (leftService !== rightService) return leftService - rightService;
    const leftSpace = left.spaceId !== null ? 0 : 1;
    const rightSpace = right.spaceId !== null ? 0 : 1;
    if (leftSpace !== rightSpace) return leftSpace - rightSpace;
    return left.name.localeCompare(right.name);
  });
}

export function resolveDefaultRequestSaveOption(
  request: Pick<SilanCredentialRequestRecord, "spaceId" | "suggestedScope" | "saveMode">,
): CredentialRequestSaveOption {
  if (request.saveMode === "oneTime") return "oneTime";
  if (request.suggestedScope === "space" && request.spaceId !== null) return "space";
  return "global";
}

export function resolveRequestSavePayload(
  option: CredentialRequestSaveOption,
  request: Pick<SilanCredentialRequestRecord, "spaceId" | "suggestedScope">,
): {
  readonly scope: SilanCredentialRequestScope;
  readonly saveMode: SilanCredentialRequestSaveMode;
} {
  if (option === "oneTime") {
    return {
      scope: request.spaceId !== null && request.suggestedScope === "space" ? "space" : "global",
      saveMode: "oneTime",
    };
  }
  if (option === "space" && request.spaceId !== null) {
    return { scope: "space", saveMode: "vault" };
  }
  return { scope: "global", saveMode: "vault" };
}

export function parseCredentialRequestSafeUrl(rawUrl: string | null | undefined): {
  readonly href: string;
  readonly host: string;
  readonly displayUrl: string;
} | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return {
      href: parsed.toString(),
      host: parsed.host,
      displayUrl: `${parsed.host}${path}`,
    };
  } catch {
    return null;
  }
}

type ComposerSecretInterceptionDecision =
  | { readonly kind: "allow" }
  | {
      readonly kind: "intercept";
      readonly matches: ReadonlyArray<DetectedSecretMatch>;
      readonly primaryMatch: DetectedSecretMatch;
    };

export function evaluateComposerSecretInterception(input: {
  readonly text: string;
  readonly isComposing: boolean;
  readonly acknowledgedText: string | null;
}): ComposerSecretInterceptionDecision {
  if (input.isComposing) return { kind: "allow" };
  if (input.acknowledgedText !== null && input.acknowledgedText === input.text) {
    return { kind: "allow" };
  }
  const matches = detectHighConfidenceSecrets(input.text);
  const primaryMatch = matches[0];
  if (!primaryMatch) return { kind: "allow" };
  return {
    kind: "intercept",
    matches,
    primaryMatch,
  };
}

export function stripDetectedSecretsFromDraft(
  draft: string,
  matches: ReadonlyArray<Pick<DetectedSecretMatch, "start" | "end">>,
  replacement: string,
): string {
  if (matches.length === 0) return draft;
  const descending = matches.toSorted((left, right) => right.start - left.start);
  let next = draft;
  for (const match of descending) {
    next = substituteDetectedSecret(next, match, replacement);
  }
  return next;
}

type CredentialReferenceSegment =
  | { readonly kind: "text"; readonly start: number; readonly text: string }
  | {
      readonly kind: "credentialRef";
      readonly start: number;
      readonly slug: string;
      readonly raw: string;
    };

export function parseCredentialReferenceSegments(
  text: string,
): ReadonlyArray<CredentialReferenceSegment> {
  if (!text.includes("[cred:")) {
    return text.length > 0 ? [{ kind: "text", start: 0, text }] : [];
  }
  const segments: Array<CredentialReferenceSegment> = [];
  CREDENTIAL_REF_TOKEN_PATTERN.lastIndex = 0;
  let cursor = 0;
  for (const match of text.matchAll(CREDENTIAL_REF_TOKEN_PATTERN)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const slug = match[1];
    if (!slug) continue;
    if (start > cursor) {
      segments.push({ kind: "text", start: cursor, text: text.slice(cursor, start) });
    }
    segments.push({ kind: "credentialRef", start, slug, raw });
    cursor = start + raw.length;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", start: cursor, text: text.slice(cursor) });
  }
  return segments;
}

export function resolveCredentialForChip(input: {
  readonly slug?: string | null | undefined;
  readonly credentialId?: SilanCredentialId | null | undefined;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
}): SilanCredentialSummary | null {
  if (input.credentialId) {
    const byId = input.credentials.find((cred) => cred.id === input.credentialId);
    if (byId) return byId;
  }
  if (input.slug) {
    const activeBySlug = input.credentials.find(
      (cred) => cred.slug === input.slug && cred.revokedAt === null,
    );
    if (activeBySlug) return activeBySlug;
    return input.credentials.find((cred) => cred.slug === input.slug) ?? null;
  }
  return null;
}

interface ResolvedWorkCredentialBinding {
  readonly credentialId: SilanCredentialId;
  readonly envVar: string;
  readonly name: string;
  readonly digest: string;
  readonly slug: string | null;
  readonly credential: SilanCredentialSummary | null;
}

export function resolveWorkCredentialBindings(
  work: {
    readonly credentialBindings?: SilanWork["credentialBindings"];
    readonly approval?: {
      readonly credentialDisclosures?: NonNullable<SilanWork["approval"]>["credentialDisclosures"];
    };
  },
  credentials: ReadonlyArray<SilanCredentialSummary>,
): ReadonlyArray<ResolvedWorkCredentialBinding> {
  const disclosures = work.approval?.credentialDisclosures ?? [];
  const bindings = work.credentialBindings ?? [];
  if (disclosures.length === 0 && bindings.length === 0) return [];

  const rows: Array<ResolvedWorkCredentialBinding> = [];
  const seen = new Set<string>();

  const pushBinding = (credentialId: SilanCredentialId, envVar: string, disclosedName?: string) => {
    const key = `${envVar}:${credentialId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const credential = resolveCredentialForChip({ credentialId, credentials });
    rows.push({
      credentialId,
      envVar,
      name: credential?.name ?? disclosedName ?? String(credentialId),
      digest: credential ? formatCredentialDigest(credential) : "••••",
      slug: credential?.slug ?? null,
      credential,
    });
  };

  for (const disclosure of disclosures) {
    pushBinding(disclosure.credentialId, disclosure.envVar, disclosure.credentialName);
  }
  for (const binding of bindings) {
    pushBinding(binding.credentialId, binding.envVar);
  }

  return rows;
}

export function findCredentialServiceRotationLink(serviceKind: SilanCredentialServiceKind): {
  readonly vendor: string;
  readonly url: string;
} | null {
  const template = CREDENTIAL_SERVICE_TEMPLATES.find((item) => item.kind === serviceKind);
  if (!template || !template.url || !template.vendor) return null;
  return { vendor: template.vendor, url: template.url };
}
