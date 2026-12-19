export type SecretFindingKind =
  | "github_pat_classic"
  | "github_pat_fine_grained"
  | "openai_api_key"
  | "anthropic_api_key"
  | "aws_access_key_id"
  | "google_api_key"
  | "slack_token"
  | "stripe_live_key"
  | "pem_private_key"
  | "credentialed_url"
  | "known_vault_secret";

export interface SecretScanFinding {
  kind: SecretFindingKind;
  start: number;
  end: number;
  /** Safe masked preview that never exposes the secret body. */
  maskedPreview: string;
  secretName?: string;
}

export interface SecretScanResult {
  clean: boolean;
  findings: SecretScanFinding[];
}

interface DetectorRule {
  kind: Exclude<SecretFindingKind, "known_vault_secret">;
  pattern: RegExp;
  preview: (match: string) => string;
}

function maskPrefix(match: string, keepPrefixLen: number): string {
  const prefix = match.slice(0, Math.min(keepPrefixLen, match.length));
  return `${prefix}***`;
}

const DETECTOR_RULES: readonly DetectorRule[] = [
  {
    kind: "pem_private_key",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
    preview: (m) => m,
  },
  {
    kind: "github_pat_fine_grained",
    pattern: /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{20,255}(?![A-Za-z0-9_])/g,
    preview: (m) => maskPrefix(m, 11),
  },
  {
    kind: "github_pat_classic",
    pattern: /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{20,255}(?![A-Za-z0-9_])/g,
    preview: (m) => maskPrefix(m, 4),
  },
  {
    kind: "anthropic_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-ant-(?:api\d+-|admin\d+-)?[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 7),
  },
  {
    kind: "openai_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-(?:proj|svcacct|None)-[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 8),
  },
  {
    kind: "openai_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9]{32,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 3),
  },
  {
    kind: "aws_access_key_id",
    pattern: /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/g,
    preview: (m) => maskPrefix(m, 4),
  },
  {
    kind: "google_api_key",
    pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 4),
  },
  {
    kind: "slack_token",
    pattern: /(?<![A-Za-z0-9_-])xox[baprs]-[0-9A-Za-z-]{10,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 5),
  },
  {
    kind: "stripe_live_key",
    pattern: /(?<![A-Za-z0-9_-])(?:sk|rk)_live_[0-9A-Za-z]{20,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 8),
  },
  {
    kind: "credentialed_url",
    pattern:
      /\b(?:https?|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|ssh):\/\/[^\/\s:@]{1,128}:[^\/\s@]{1,256}@[^\s\/]{1,256}/g,
    preview: (m) => {
      const schemeEnd = m.indexOf("://");
      return `${m.slice(0, schemeEnd + 3)}***:***@***`;
    },
  },
];

/**
 * Deterministic high-confidence pre-send secret detector.
 * Zero network calls, bounded regexes (ReDoS-safe), never echoes full plaintext secrets.
 */
export class PreSendSecretScanner {
  private readonly knownSecrets: Array<{ name: string; value: string }> = [];

  setKnownSecrets(entries: ReadonlyArray<{ name: string; value: string }>): void {
    this.knownSecrets.length = 0;
    for (const e of entries) {
      if (e.name && e.value.length >= 4) {
        this.knownSecrets.push({ name: e.name, value: e.value });
      }
    }
  }

  scan(text: string): SecretScanResult {
    if (!text) return { clean: true, findings: [] };
    const findings: SecretScanFinding[] = [];
    const seenSpans = new Set<string>();

    for (const rule of DETECTOR_RULES) {
      rule.pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.pattern.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        const spanKey = `${start}:${end}`;
        if (seenSpans.has(spanKey)) continue;
        seenSpans.add(spanKey);
        findings.push({
          kind: rule.kind,
          start,
          end,
          maskedPreview: rule.preview(match[0]),
        });
      }
    }

    for (const secret of this.knownSecrets) {
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const idx = text.indexOf(secret.value, searchFrom);
        if (idx === -1) break;
        const end = idx + secret.value.length;
        const spanKey = `${idx}:${end}`;
        if (!seenSpans.has(spanKey)) {
          seenSpans.add(spanKey);
          findings.push({
            kind: "known_vault_secret",
            start: idx,
            end,
            maskedPreview: `[VAULT:${secret.name}]`,
            secretName: secret.name,
          });
        }
        searchFrom = end;
      }
    }

    findings.sort((a, b) => a.start - b.start || a.end - b.end);
    return { clean: findings.length === 0, findings };
  }
}

const SHARED_PATTERN_ONLY_SCANNER = new PreSendSecretScanner();

/** Returns a shared pattern-only scanner (zero vault secret values) for non-unrestricted callers and error scrubbing. */
export function getPatternOnlySecretScanner(): PreSendSecretScanner {
  return SHARED_PATTERN_ONLY_SCANNER;
}

/**
 * Replaces every detected secret span in `text` with `[REDACTED:<kind>]` (or `[REDACTED:<secretName>]`
 * when `preferSecretName` is true), merging overlapping spans before right-to-left substitution.
 */
export function scrubSecretPatterns(
  text: string,
  scanner: PreSendSecretScanner = SHARED_PATTERN_ONLY_SCANNER,
  opts?: { preferSecretName?: boolean },
): string {
  if (!text) return text;
  const scan = scanner.scan(text);
  if (scan.clean) return text;
  const sortedAsc = [...scan.findings].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: SecretScanFinding[] = [];
  for (const f of sortedAsc) {
    const prev = merged[merged.length - 1];
    if (prev && f.start < prev.end) {
      if (f.end > prev.end) {
        merged[merged.length - 1] = { ...prev, end: f.end };
      }
      continue;
    }
    merged.push(f);
  }
  let out = text;
  for (let i = merged.length - 1; i >= 0; i--) {
    const f = merged[i];
    const label = opts?.preferSecretName && f.secretName ? f.secretName : f.kind;
    out = `${out.slice(0, f.start)}[REDACTED:${label}]${out.slice(f.end)}`;
  }
  return out;
}
