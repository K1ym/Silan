import type { SilanBotRosterEntry, SilanBotThreadAssignment } from "@t3tools/contracts/silan/bots";
import type {
  SilanCredentialId,
  SilanCredentialServiceKind,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanConfigureMcpResult } from "@t3tools/contracts/silan/mcp";

export type CredentialScopeFilter = "all" | "global" | SilanSpaceId;

export interface CredentialSpaceOption {
  readonly id: SilanSpaceId;
  readonly title: string;
}

interface CredentialServiceTemplate {
  readonly kind: SilanCredentialServiceKind;
  readonly vendor: string;
  readonly defaultName: string;
  readonly defaultEnvVar: string;
  readonly tokenPattern: string;
  readonly url: string | null;
  readonly urlHost: string | null;
}

export const CREDENTIAL_SERVICE_TEMPLATES: ReadonlyArray<CredentialServiceTemplate> = [
  {
    kind: "github",
    vendor: "GitHub",
    defaultName: "GitHub Personal Token",
    defaultEnvVar: "GITHUB_TOKEN",
    tokenPattern: "ghp_… / github_pat_…",
    url: "https://github.com/settings/tokens",
    urlHost: "GitHub Tokens",
  },
  {
    kind: "cloudflare",
    vendor: "Cloudflare",
    defaultName: "Cloudflare API Token",
    defaultEnvVar: "CLOUDFLARE_API_TOKEN",
    tokenPattern: "cfut_…",
    url: "https://dash.cloudflare.com/profile/api-tokens",
    urlHost: "Cloudflare API Tokens",
  },
  {
    kind: "aws",
    vendor: "AWS",
    defaultName: "AWS Access Key",
    defaultEnvVar: "AWS_SECRET_ACCESS_KEY",
    tokenPattern: "AKIA…",
    url: "https://console.aws.amazon.com/iam/home#/security_credentials",
    urlHost: "AWS IAM",
  },
  {
    kind: "openai",
    vendor: "OpenAI",
    defaultName: "OpenAI API Key",
    defaultEnvVar: "OPENAI_API_KEY",
    tokenPattern: "sk-proj-…",
    url: "https://platform.openai.com/api-keys",
    urlHost: "OpenAI API Keys",
  },
  {
    kind: "anthropic",
    vendor: "Anthropic",
    defaultName: "Anthropic API Key",
    defaultEnvVar: "ANTHROPIC_API_KEY",
    tokenPattern: "sk-ant-…",
    url: "https://console.anthropic.com/settings/keys",
    urlHost: "Anthropic Console",
  },
  {
    kind: "npm",
    vendor: "npm",
    defaultName: "npm Token",
    defaultEnvVar: "NPM_TOKEN",
    tokenPattern: "npm_…",
    url: "https://www.npmjs.com/settings/~/tokens",
    urlHost: "npm Access Tokens",
  },
  {
    kind: "generic",
    vendor: "",
    defaultName: "",
    defaultEnvVar: "",
    tokenPattern: "",
    url: null,
    urlHost: null,
  },
];

export function credentialServiceLabel(kind: SilanCredentialServiceKind): string {
  const found = CREDENTIAL_SERVICE_TEMPLATES.find((template) => template.kind === kind);
  return found && found.vendor.length > 0 ? found.vendor : kind;
}

interface CredentialScopeCounts {
  readonly total: number;
  readonly global: number;
  readonly bySpaceId: ReadonlyMap<SilanSpaceId, number>;
  readonly activeTotal: number;
  readonly revokedTotal: number;
}

export function countCredentialsByScope(
  credentials: ReadonlyArray<SilanCredentialSummary>,
  options: { readonly showRevoked: boolean },
): CredentialScopeCounts {
  let activeTotal = 0;
  let revokedTotal = 0;
  let total = 0;
  let global = 0;
  const bySpaceId = new Map<SilanSpaceId, number>();

  for (const cred of credentials) {
    const isRevoked = cred.revokedAt !== null;
    if (isRevoked) revokedTotal += 1;
    else activeTotal += 1;

    if (isRevoked && !options.showRevoked) continue;
    total += 1;
    if (cred.spaceId === null) {
      global += 1;
    } else {
      bySpaceId.set(cred.spaceId, (bySpaceId.get(cred.spaceId) ?? 0) + 1);
    }
  }

  return { total, global, bySpaceId, activeTotal, revokedTotal };
}

export function filterCredentials(input: {
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly scopeFilter: CredentialScopeFilter;
  readonly search: string;
  readonly showRevoked: boolean;
  readonly spacesById: ReadonlyMap<SilanSpaceId, CredentialSpaceOption>;
}): ReadonlyArray<SilanCredentialSummary> {
  const query = input.search.trim().toLowerCase();
  return input.credentials.filter((cred) => {
    if (!input.showRevoked && cred.revokedAt !== null) return false;
    if (input.scopeFilter === "global" && cred.spaceId !== null) return false;
    if (
      input.scopeFilter !== "all" &&
      input.scopeFilter !== "global" &&
      cred.spaceId !== input.scopeFilter
    ) {
      return false;
    }
    if (query.length > 0) {
      const spaceTitle = cred.spaceId ? (input.spacesById.get(cred.spaceId)?.title ?? "") : "";
      const haystack = [
        cred.name,
        cred.envVarName ?? "",
        cred.slug,
        cred.serviceKind,
        credentialServiceLabel(cred.serviceKind),
        spaceTitle,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

type CredentialScopeGroup =
  | {
      readonly kind: "global";
      readonly spaceId: null;
      readonly spaceTitle: null;
      readonly credentials: ReadonlyArray<SilanCredentialSummary>;
    }
  | {
      readonly kind: "space";
      readonly spaceId: SilanSpaceId;
      readonly spaceTitle: string | null;
      readonly credentials: ReadonlyArray<SilanCredentialSummary>;
    };

export function groupCredentialsByScope(
  credentials: ReadonlyArray<SilanCredentialSummary>,
  spaces: ReadonlyArray<CredentialSpaceOption>,
): ReadonlyArray<CredentialScopeGroup> {
  const globalRows: SilanCredentialSummary[] = [];
  const bySpace = new Map<SilanSpaceId, SilanCredentialSummary[]>();

  for (const cred of credentials) {
    if (cred.spaceId === null) {
      globalRows.push(cred);
    } else {
      const bucket = bySpace.get(cred.spaceId);
      if (bucket) bucket.push(cred);
      else bySpace.set(cred.spaceId, [cred]);
    }
  }

  const groups: CredentialScopeGroup[] = [];
  if (globalRows.length > 0) {
    groups.push({
      kind: "global",
      spaceId: null,
      spaceTitle: null,
      credentials: globalRows,
    });
  }

  const visited = new Set<SilanSpaceId>();
  for (const space of spaces) {
    const rows = bySpace.get(space.id);
    if (!rows || rows.length === 0) continue;
    visited.add(space.id);
    groups.push({
      kind: "space",
      spaceId: space.id,
      spaceTitle: space.title,
      credentials: rows,
    });
  }

  const remainingSpaceIds = [...bySpace.keys()]
    .filter((id) => !visited.has(id))
    .toSorted((left, right) => left.localeCompare(right));
  for (const spaceId of remainingSpaceIds) {
    const rows = bySpace.get(spaceId);
    if (!rows || rows.length === 0) continue;
    groups.push({
      kind: "space",
      spaceId,
      spaceTitle: null,
      credentials: rows,
    });
  }

  return groups;
}

/**
 * Formats the server-provided preview hint for display.
 * Secret values are never sent to or processed on the client.
 */
export function formatCredentialDigest(
  credential: Pick<SilanCredentialSummary, "storageKind" | "previewHint" | "externalReference">,
): string {
  if (credential.storageKind === "external_ref" && credential.externalReference) {
    return credential.externalReference;
  }
  const trimmed = credential.previewHint.trim();
  return trimmed.length > 0 ? trimmed : "••••";
}

type TemporaryCredentialCountdown =
  | {
      readonly status: "active";
      readonly remainingMs: number;
      readonly hours: number;
      readonly minutes: number;
      readonly underOneMinute: boolean;
    }
  | {
      readonly status: "expiring";
      readonly remainingMs: 0;
      readonly hours: 0;
      readonly minutes: 0;
      readonly underOneMinute: false;
    };

export function describeTemporaryCredentialCountdown(
  expiresAt: string | null | undefined,
  nowMs: number,
): TemporaryCredentialCountdown | null {
  if (!expiresAt) return null;
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return {
      status: "expiring",
      remainingMs: 0,
      hours: 0,
      minutes: 0,
      underOneMinute: false,
    };
  }
  if (remainingMs < 60_000) {
    return {
      status: "active",
      remainingMs,
      hours: 0,
      minutes: 1,
      underOneMinute: true,
    };
  }
  const totalMinutes = Math.floor(remainingMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return {
    status: "active",
    remainingMs,
    hours,
    minutes,
    underOneMinute: false,
  };
}

export type CredentialUsageRef =
  | {
      readonly kind: "mcp";
      readonly id: string;
      readonly name: string;
      readonly bindingLabel: string;
    }
  | {
      readonly kind: "bot";
      readonly id: string;
      readonly name: string;
      readonly envVar: string;
      readonly headline: string | null;
    };

export function collectCredentialUsages(input: {
  readonly mcpServers: ReadonlyArray<SilanConfigureMcpResult["servers"][number]>;
  readonly bots: ReadonlyArray<Pick<SilanBotRosterEntry, "id" | "name">>;
  readonly threadAssignments: ReadonlyArray<
    Pick<SilanBotThreadAssignment, "threadId" | "botId" | "headline" | "credentialBindings">
  >;
}): ReadonlyMap<SilanCredentialId, ReadonlyArray<CredentialUsageRef>> {
  const map = new Map<SilanCredentialId, CredentialUsageRef[]>();
  const seen = new Map<SilanCredentialId, Set<string>>();

  const push = (credentialId: SilanCredentialId, dedupeKey: string, ref: CredentialUsageRef) => {
    let keys = seen.get(credentialId);
    if (!keys) {
      keys = new Set();
      seen.set(credentialId, keys);
    }
    if (keys.has(dedupeKey)) return;
    keys.add(dedupeKey);
    const list = map.get(credentialId);
    if (list) list.push(ref);
    else map.set(credentialId, [ref]);
  };

  for (const server of input.mcpServers) {
    const bindings = server.credentialBindings ?? [];
    for (const binding of bindings) {
      const bindingLabel = binding.kind === "env" ? binding.envVar : binding.header;
      push(binding.credentialId, `mcp:${server.id}:${bindingLabel}`, {
        kind: "mcp",
        id: server.id,
        name: server.name,
        bindingLabel,
      });
    }
  }

  const botNameById = new Map<string, string>();
  for (const bot of input.bots) {
    botNameById.set(bot.id, bot.name);
  }

  for (const assignment of input.threadAssignments) {
    const bindings = assignment.credentialBindings ?? [];
    const botName = botNameById.get(assignment.botId) ?? String(assignment.botId);
    for (const binding of bindings) {
      push(
        binding.credentialId,
        `bot:${assignment.botId}:${assignment.threadId}:${binding.envVar}`,
        {
          kind: "bot",
          id: `${assignment.botId}:${assignment.threadId}`,
          name: botName,
          envVar: binding.envVar,
          headline: assignment.headline,
        },
      );
    }
  }

  return map;
}

type RelativeTimeDescriptor =
  | { readonly kind: "justNow" }
  | { readonly kind: "minutes"; readonly count: number }
  | { readonly kind: "hours"; readonly count: number }
  | { readonly kind: "days"; readonly count: number }
  | { readonly kind: "date"; readonly iso: string };

export function describeRelativeTime(
  iso: string | null | undefined,
  nowMs: number,
): RelativeTimeDescriptor | null {
  if (!iso) return null;
  const atMs = Date.parse(iso);
  if (!Number.isFinite(atMs)) return null;
  const diffMs = nowMs - atMs;
  if (diffMs < 60_000) return { kind: "justNow" };
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return { kind: "minutes", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { kind: "hours", count: hours };
  const days = Math.floor(hours / 24);
  if (days < 7) return { kind: "days", count: days };
  return { kind: "date", iso };
}

const ENV_VAR_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

export function normalizeOptionalEnvVarName(
  raw: string,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if (!ENV_VAR_PATTERN.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

export function isValidLocalSecretValue(raw: string): boolean {
  return raw.length > 0 && raw.length <= 16_384 && !raw.includes("\0");
}
