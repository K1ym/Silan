import type { SilanCredentialServiceKind } from "@t3tools/contracts/silan/credentials";

export type DetectedSecretKind =
  | "github"
  | "openai"
  | "anthropic"
  | "aws"
  | "slack"
  | "stripe"
  | "google"
  | "npm"
  | "pypi"
  | "cloudflare"
  | "privateKey"
  | "generic";

/**
 * Location and safe metadata for a detected high-confidence secret in a draft.
 * Intentionally omits the raw secret substring so match objects are safe to hold in UI state.
 */
export interface DetectedSecretMatch {
  readonly kind: DetectedSecretKind;
  readonly serviceKind: SilanCredentialServiceKind;
  readonly label: string;
  readonly suggestedEnvVar: string | null;
  readonly start: number;
  readonly end: number;
  readonly previewHint: string;
}

const KNOWN_PREVIEW_PREFIXES = [
  "github_pat_",
  "sk-ant-api03-",
  "sk-ant-",
  "sk-svcacct-",
  "sk-proj-",
  "sk-admin-",
  "sk_live_",
  "rk_live_",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "xoxb-",
  "xoxp-",
  "xoxa-",
  "xoxr-",
  "xoxs-",
  "cfut_",
  "cfat_",
  "npm_",
  "pypi-",
] as const;

const KNOWN_DOCUMENTATION_EXAMPLES = new Set([
  "AKIAIOSFODNN7EXAMPLE",
  "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
]);

const PLACEHOLDER_FRAGMENT =
  /(?:example|sample|placeholder|dummy|fake|redacted|changeme|replace[_-]?me|your[_-]?(?:api|secret|access|auth|github|openai|anthropic|slack|stripe|aws|npm|cloudflare)?[_-]?(?:key|token|secret)|test[_-]?(?:key|token|secret)|not[_-]?real|todo|insert[_-]?here)/iu;

const REPEATED_CHAR_RUN = /(.)\1{5,}/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const LOWER_HEX_ONLY = /^[0-9a-f]{32,64}$/u;
const SEQUENTIAL_RUN = /(?:01234567|12345678|abcdefghi|abcdefgh)/iu;

function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function characterClassCount(value: string): number {
  let classes = 0;
  if (/[a-z]/u.test(value)) classes += 1;
  if (/[A-Z]/u.test(value)) classes += 1;
  if (/[0-9]/u.test(value)) classes += 1;
  if (/[^A-Za-z0-9]/u.test(value)) classes += 1;
  return classes;
}

function isLikelyPlaceholder(value: string, minEntropy: number, minClasses: number): boolean {
  if (KNOWN_DOCUMENTATION_EXAMPLES.has(value)) return true;
  if (PLACEHOLDER_FRAGMENT.test(value)) return true;
  if (REPEATED_CHAR_RUN.test(value)) return true;
  if (SEQUENTIAL_RUN.test(value)) return true;
  if (UUID_PATTERN.test(value)) return true;
  if (characterClassCount(value) < minClasses) return true;
  if (shannonEntropy(value) < minEntropy) return true;
  return false;
}

function maskDetectedSecretPreview(value: string): string {
  if (value.length < 16 || /\s/u.test(value)) return "••••";
  const suffix = value.slice(-4);
  for (const prefix of KNOWN_PREVIEW_PREFIXES) {
    if (value.startsWith(prefix) && value.length >= prefix.length + 8) {
      return `${prefix}••••${suffix}`;
    }
  }
  return `••••${suffix}`;
}

interface SecretRule {
  readonly kind: DetectedSecretKind;
  readonly serviceKind: SilanCredentialServiceKind;
  readonly label: string;
  readonly suggestedEnvVar: string | null;
  readonly pattern: RegExp;
  readonly valueGroup?: number;
  readonly envVarGroup?: number;
  readonly bodySliceOffset?: number;
  readonly minEntropy: number;
  readonly minClasses: number;
  readonly rejectLowerHex?: boolean;
  readonly validate?: (value: string) => boolean;
}

const PEM_PRIVATE_KEY_RULE: SecretRule = {
  kind: "privateKey",
  serviceKind: "generic",
  label: "Private Key",
  suggestedEnvVar: null,
  pattern:
    /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\r\n]+([A-Za-z0-9+/=\s]{40,}?)[\r\n]+-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/gu,
  minEntropy: 3.5,
  minClasses: 2,
  validate: (fullBlock) => {
    const lines = fullBlock
      .split(/\r?\n/u)
      .slice(1, -1)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.includes(":"));
    const body = lines.join("");
    if (body.length < 40) return false;
    return !isLikelyPlaceholder(body, 3.5, 2);
  },
};

const DETERMINISTIC_RULES: ReadonlyArray<SecretRule> = [
  PEM_PRIVATE_KEY_RULE,
  {
    kind: "github",
    serviceKind: "github",
    label: "GitHub Token",
    suggestedEnvVar: "GITHUB_TOKEN",
    pattern: /\bgithub_pat_[A-Za-z0-9]{16,}_[A-Za-z0-9]{24,}\b/gu,
    bodySliceOffset: "github_pat_".length,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "github",
    serviceKind: "github",
    label: "GitHub Token",
    suggestedEnvVar: "GITHUB_TOKEN",
    pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/gu,
    bodySliceOffset: 4,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "anthropic",
    serviceKind: "anthropic",
    label: "Anthropic API Key",
    suggestedEnvVar: "ANTHROPIC_API_KEY",
    pattern: /\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{24,}\b/gu,
    bodySliceOffset: "sk-ant-".length,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "openai",
    serviceKind: "openai",
    label: "OpenAI API Key",
    suggestedEnvVar: "OPENAI_API_KEY",
    pattern: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{24,}\b/gu,
    bodySliceOffset: "sk-proj-".length,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "openai",
    serviceKind: "openai",
    label: "OpenAI API Key",
    suggestedEnvVar: "OPENAI_API_KEY",
    pattern: /\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/gu,
    bodySliceOffset: 3,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "stripe",
    serviceKind: "generic",
    label: "Stripe Secret Key",
    suggestedEnvVar: "STRIPE_SECRET_KEY",
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{24,}\b/gu,
    bodySliceOffset: "sk_live_".length,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "aws",
    serviceKind: "aws",
    label: "AWS Access Key",
    suggestedEnvVar: "AWS_ACCESS_KEY_ID",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
    bodySliceOffset: 4,
    minEntropy: 2.8,
    minClasses: 2,
  },
  {
    kind: "slack",
    serviceKind: "generic",
    label: "Slack Token",
    suggestedEnvVar: "SLACK_TOKEN",
    pattern: /\bxox[baprs]-[0-9]{10,13}-[0-9A-Za-z-]{16,}\b/gu,
    bodySliceOffset: 5,
    minEntropy: 2.8,
    minClasses: 2,
  },
  {
    kind: "google",
    serviceKind: "generic",
    label: "Google API Key",
    suggestedEnvVar: "GOOGLE_API_KEY",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/gu,
    bodySliceOffset: 4,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "npm",
    serviceKind: "npm",
    label: "npm Token",
    suggestedEnvVar: "NPM_TOKEN",
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/gu,
    bodySliceOffset: 4,
    minEntropy: 3.0,
    minClasses: 2,
  },
  {
    kind: "pypi",
    serviceKind: "generic",
    label: "PyPI API Token",
    suggestedEnvVar: "PYPI_API_TOKEN",
    pattern: /\bpypi-AgEI[A-Za-z0-9_-]{40,}\b/gu,
    bodySliceOffset: "pypi-AgEI".length,
    minEntropy: 3.2,
    minClasses: 2,
  },
  {
    kind: "cloudflare",
    serviceKind: "cloudflare",
    label: "Cloudflare API Token",
    suggestedEnvVar: "CLOUDFLARE_API_TOKEN",
    pattern: /\bcf[ua]t_[A-Za-z0-9_-]{32,}\b/gu,
    bodySliceOffset: 5,
    minEntropy: 3.0,
    minClasses: 2,
  },
];

const CONTEXTUAL_RULES: ReadonlyArray<SecretRule> = [
  {
    kind: "cloudflare",
    serviceKind: "cloudflare",
    label: "Cloudflare API Token",
    suggestedEnvVar: "CLOUDFLARE_API_TOKEN",
    pattern:
      /\b(?:CLOUDFLARE_API_TOKEN|CF_API_TOKEN)\s*[:=]\s*["']?([A-Za-z0-9_-]{40})["']?(?=$|[\s"'`,;)\]}])/gu,
    valueGroup: 1,
    minEntropy: 3.4,
    minClasses: 2,
    rejectLowerHex: true,
  },
  {
    kind: "generic",
    serviceKind: "generic",
    label: "API Credential",
    suggestedEnvVar: null,
    pattern:
      /\b([A-Z][A-Z0-9_]{2,40}_(?:TOKEN|API_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN))\s*=\s*["']?([A-Za-z0-9_./+=-]{24,160})["']?(?=$|[\s"'`,;)\]}])/gu,
    valueGroup: 2,
    envVarGroup: 1,
    minEntropy: 3.5,
    minClasses: 3,
    rejectLowerHex: true,
    validate: (value) =>
      !value.startsWith("http://") &&
      !value.startsWith("https://") &&
      !value.startsWith("/") &&
      !value.startsWith("./") &&
      !value.startsWith("[cred:"),
  },
];

const DATA_URL_RANGE = /\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}/giu;
const CRED_REF_RANGE = /\[cred:[a-z0-9][a-z0-9_-]{0,63}\]/gu;

function overlapsAny(
  ranges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
  start: number,
  end: number,
): boolean {
  for (const range of ranges) {
    if (start < range.end && end > range.start) return true;
  }
  return false;
}

function collectIgnoredRanges(
  text: string,
): Array<{ readonly start: number; readonly end: number }> {
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];
  for (const pattern of [DATA_URL_RANGE, CRED_REF_RANGE]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      if (match.index === undefined) continue;
      ranges.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  return ranges;
}

function inferServiceFromEnvVar(envVar: string): {
  readonly serviceKind: SilanCredentialServiceKind;
  readonly label: string;
} {
  const upper = envVar.toUpperCase();
  if (upper.includes("GITHUB")) return { serviceKind: "github", label: "GitHub Token" };
  if (upper.includes("CLOUDFLARE") || upper.startsWith("CF_")) {
    return { serviceKind: "cloudflare", label: "Cloudflare API Token" };
  }
  if (upper.includes("AWS")) return { serviceKind: "aws", label: "AWS Credential" };
  if (upper.includes("OPENAI")) return { serviceKind: "openai", label: "OpenAI API Key" };
  if (upper.includes("ANTHROPIC")) return { serviceKind: "anthropic", label: "Anthropic API Key" };
  if (upper.includes("NPM")) return { serviceKind: "npm", label: "npm Token" };
  return { serviceKind: "generic", label: `${envVar} Credential` };
}

/**
 * Pure, synchronous high-confidence detector for known secret/token formats.
 * Returns non-overlapping matches sorted by offset, never copying plaintext into the results.
 */
export function detectHighConfidenceSecrets(text: string): ReadonlyArray<DetectedSecretMatch> {
  if (text.length < 16) return [];
  const ignored = collectIgnoredRanges(text);
  const accepted: Array<DetectedSecretMatch> = [];

  for (const rule of [...DETERMINISTIC_RULES, ...CONTEXTUAL_RULES]) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      if (match.index === undefined) continue;
      const fullMatch = match[0];
      const value = rule.valueGroup !== undefined ? match[rule.valueGroup] : fullMatch;
      if (!value) continue;

      const relativeOffset = rule.valueGroup !== undefined ? fullMatch.lastIndexOf(value) : 0;
      if (relativeOffset < 0) continue;

      const start = match.index + relativeOffset;
      const end = start + value.length;
      if (overlapsAny(ignored, start, end) || overlapsAny(accepted, start, end)) continue;

      if (rule.rejectLowerHex && LOWER_HEX_ONLY.test(value)) continue;
      if (rule.validate && !rule.validate(value)) continue;

      if (rule.kind !== "privateKey") {
        const body =
          rule.bodySliceOffset !== undefined && value.length > rule.bodySliceOffset
            ? value.slice(rule.bodySliceOffset)
            : value;
        if (
          KNOWN_DOCUMENTATION_EXAMPLES.has(value) ||
          isLikelyPlaceholder(body, rule.minEntropy, rule.minClasses)
        ) {
          continue;
        }
      }

      const envVar =
        rule.envVarGroup !== undefined ? (match[rule.envVarGroup] ?? null) : rule.suggestedEnvVar;
      const inferred =
        rule.envVarGroup !== undefined && envVar !== null
          ? inferServiceFromEnvVar(envVar)
          : { serviceKind: rule.serviceKind, label: rule.label };

      accepted.push({
        kind: rule.kind,
        serviceKind: inferred.serviceKind,
        label: inferred.label,
        suggestedEnvVar: envVar,
        start,
        end,
        previewHint: maskDetectedSecretPreview(value),
      });
    }
  }

  return accepted.toSorted((left, right) => left.start - right.start || left.end - right.end);
}

/**
 * Formats a compact, plaintext-free credential reference token suitable for draft substitution.
 */
export function formatCredentialReference(credential: { readonly slug: string }): string {
  return `[cred:${credential.slug}]`;
}

/**
 * Replaces the detected secret span in `draft` with `referenceText`.
 */
export function substituteDetectedSecret(
  draft: string,
  match: Pick<DetectedSecretMatch, "start" | "end">,
  referenceText: string,
): string {
  if (match.start < 0 || match.end < match.start || match.end > draft.length) {
    return draft;
  }
  return `${draft.slice(0, match.start)}${referenceText}${draft.slice(match.end)}`;
}
