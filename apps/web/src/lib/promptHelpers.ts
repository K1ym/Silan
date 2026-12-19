export type TokenMatch = {
  kind: "at" | "slash";
  query: string;
  start: number;
  end: number;
};

/**
 * Matches all credential families recognized by packages/secrets/src/scanner.ts
 * regardless of surrounding punctuation or Markdown emphasis (`_sk-..._`, `` `AIza...` ``).
 */
const PEM_PATTERN_GLOBAL = new RegExp(
  [
    "-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\\s\\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----",
    "-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----(?:\\r?\\n[A-Za-z0-9+/=\\s]{16,})*",
  ].join("|"),
  "g",
);

const TOKEN_PATTERN_GLOBAL = new RegExp(
  [
    "(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{12,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])sk-ant-(?:api\\d+-|admin\\d+-)?[A-Za-z0-9_-]{12,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])sk-(?:proj|svcacct|None)-[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{12,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])(?:sk|rk)_live_[0-9A-Za-z]{20,255}(?![A-Za-z0-9])",
    "(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])",
    "(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])xox[baprs]-[0-9A-Za-z-]{10,255}(?![A-Za-z0-9])",
    "\\b(?:https?|ftp|postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis|rediss|amqp|amqps|ssh):\\/\\/[^\\/\\s:@]{1,128}:[^\\/\\s@]{1,256}@[^\\s\\/]{1,256}",
  ].join("|"),
  "g",
);

export function parseTokenAtCaret(value: string, caret: number): TokenMatch | null {
  const before = value.slice(0, caret);
  const match = /(^|\s)([@/])([\w\u4e00-\u9fa5-]*)$/.exec(before);
  if (!match) return null;
  return {
    kind: match[2] === "@" ? "at" : "slash",
    query: match[3].toLowerCase(),
    start: match.index + match[1].length,
    end: caret,
  };
}

/**
 * Removes every matching credential while preserving multiline structure,
 * indentation, blank lines, and surrounding spacing.
 */
export function redactAllSecrets(input: string): { cleaned: string; redactedCount: number } {
  const pemMatches = input.match(PEM_PATTERN_GLOBAL);
  const afterPem = pemMatches ? input.replace(PEM_PATTERN_GLOBAL, "") : input;
  const tokenMatches = afterPem.match(TOKEN_PATTERN_GLOBAL);
  const cleaned = tokenMatches ? afterPem.replace(TOKEN_PATTERN_GLOBAL, "") : afterPem;
  const redactedCount = (pemMatches?.length ?? 0) + (tokenMatches?.length ?? 0);
  return { cleaned, redactedCount };
}

const SAFE_MASK_PREFIXES = ["sk-", "ghp_", "gho_", "xoxb-", "xoxp-", "AIza", "tok_"] as const;

export function maskSecretSafely(raw: string): string {
  const v = raw.trim();
  const matched = SAFE_MASK_PREFIXES.find((p) => v.startsWith(p));
  if (matched && v.length >= matched.length + 8) {
    return `${matched}••••${v.slice(-4)}`;
  }
  if (v.length >= 12) {
    return `••••${v.slice(-4)}`;
  }
  return "••••••••";
}
