export interface RedactableSecret {
  readonly name: string;
  readonly value: string;
}

export function redactCredentialValues<T>(input: T, secrets: ReadonlyArray<RedactableSecret>): T {
  const replacements: Array<{ readonly needle: string; readonly label: string }> = [];
  const seen = new Set<string>();
  for (const secret of secrets) {
    if (!secret.value) continue;
    const label = `[REDACTED:${secret.name}]`;
    const candidates = [secret.value];
    if (secret.value.length >= 4) {
      const urlEncoded = encodeURIComponent(secret.value);
      if (urlEncoded !== secret.value) candidates.push(urlEncoded);
    }
    if (secret.value.length >= 6) {
      const base64 = Buffer.from(secret.value, "utf8").toString("base64");
      candidates.push(base64);
      const base64Url = base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
      if (base64Url !== base64) candidates.push(base64Url);
    }
    for (const needle of candidates) {
      if (!needle || seen.has(needle)) continue;
      seen.add(needle);
      replacements.push({ needle, label });
    }
  }
  if (replacements.length === 0) return input;
  replacements.sort((a, b) => b.needle.length - a.needle.length);

  const redactString = (text: string): string => {
    let out = text;
    for (const { needle, label } of replacements) {
      if (out.includes(needle)) {
        out = out.replaceAll(needle, label);
      }
    }
    return out;
  };

  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return redactString(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object") {
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return value;
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        out[key] = walk(entry);
      }
      return out;
    }
    return value;
  };

  return walk(input) as T;
}
