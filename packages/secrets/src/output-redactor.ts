import crypto from "node:crypto";

interface RedactionPattern {
  name: string;
  lengthHint: number;
  literal?: string;
  regex?: RegExp;
}

interface StoredRedactionEntry {
  id: string;
  name: string;
  value: string;
}

const MIN_SECRET_LENGTH = 4;

function deriveEntryId(name: string, value: string, explicitId?: string): string {
  if (explicitId) return explicitId;
  const hash = crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);
  return `${name}#${hash}`;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Builds a regex that matches literal characters case-sensitively while matching %XX hex escapes case-insensitively.
 */
function buildCaseInsensitivePercentRegex(encoded: string): RegExp {
  let pattern = "";
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === "%" && i + 2 < encoded.length && /^[0-9A-Fa-f]{2}$/.test(encoded.slice(i + 1, i + 3))) {
      const h1 = encoded[i + 1];
      const h2 = encoded[i + 2];
      const c1 = /[A-Fa-f]/.test(h1) ? `[${h1.toUpperCase()}${h1.toLowerCase()}]` : h1;
      const c2 = /[A-Fa-f]/.test(h2) ? `[${h2.toUpperCase()}${h2.toLowerCase()}]` : h2;
      pattern += `%${c1}${c2}`;
      i += 2;
    } else {
      pattern += escapeRegex(encoded[i]);
    }
  }
  return new RegExp(pattern, "g");
}

function collectBase64Variants(secretBytes: Buffer): string[] {
  const out = new Set<string>();
  const addB64 = (buf: Buffer) => {
    const std = buf.toString("base64");
    const noPad = std.replace(/=+$/, "");
    const url = buf.toString("base64url");
    if (std.length >= MIN_SECRET_LENGTH) out.add(std);
    if (noPad.length >= MIN_SECRET_LENGTH) out.add(noPad);
    if (url.length >= MIN_SECRET_LENGTH) out.add(url);
  };

  // Exact Base64, unpadded Base64, Base64URL
  addB64(secretBytes);

  // Shifted Base64 alignment protection (catches base64("prefix:" + secret) for secrets >= 12 bytes)
  if (secretBytes.byteLength >= 12) {
    const len0 = secretBytes.byteLength - (secretBytes.byteLength % 3);
    if (len0 >= 9) addB64(secretBytes.subarray(0, len0));

    const rem1 = secretBytes.byteLength - 2;
    const len1 = rem1 - (rem1 % 3);
    if (len1 >= 9) addB64(secretBytes.subarray(2, 2 + len1));

    const rem2 = secretBytes.byteLength - 1;
    const len2 = rem2 - (rem2 % 3);
    if (len2 >= 9) addB64(secretBytes.subarray(1, 1 + len2));
  }
  return [...out];
}

function compilePatternsForSecret(name: string, value: string): RedactionPattern[] {
  if (value.length < MIN_SECRET_LENGTH) return [];
  const patterns: RedactionPattern[] = [];
  const seenKeys = new Set<string>();

  const addLiteral = (lit: string) => {
    if (lit.length < MIN_SECRET_LENGTH) return;
    const key = `L:${lit}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    patterns.push({ name, lengthHint: lit.length, literal: lit });
  };

  const addPercentEncoded = (enc: string) => {
    if (enc.length < MIN_SECRET_LENGTH || !enc.includes("%")) return;
    const key = `P:${enc.toUpperCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    patterns.push({ name, lengthHint: enc.length, regex: buildCaseInsensitivePercentRegex(enc) });
  };

  // 1. Raw secret
  addLiteral(value);

  // 2. JSON-escaped representation (e.g. quotes, backslashes, newlines inside JSON logs)
  const jsonEscaped = JSON.stringify(value).slice(1, -1);
  if (jsonEscaped !== value) addLiteral(jsonEscaped);

  // 3. URL-encoded variants (standard, RFC-3986, form '+' spaces, double-encoded)
  const url1 = encodeURIComponent(value);
  const urlRfc = rfc3986Encode(value);
  const urlForm = url1.replace(/%20/g, "+");
  const urlDouble = encodeURIComponent(url1);
  addPercentEncoded(url1);
  addPercentEncoded(urlRfc);
  addPercentEncoded(urlForm);
  if (urlForm !== value && !urlForm.includes("%")) addLiteral(urlForm);
  addPercentEncoded(urlDouble);

  // 4. Base64 / Base64URL / shifted Base64 variants
  const bytes = Buffer.from(value, "utf8");
  for (const b64 of collectBase64Variants(bytes)) {
    addLiteral(b64);
    if (b64.includes("+") || b64.includes("/") || b64.includes("=")) {
      addPercentEncoded(encodeURIComponent(b64));
    }
  }

  return patterns;
}

/**
 * Masks active credential plaintexts and their URL-encoded / Base64 / JSON-escaped variants
 * with `[REDACTED:<name>]`. Entries are keyed by unique id/value so same-named secrets
 * across different spaces never overwrite each other.
 */
export class OutputRedactor {
  private readonly secrets = new Map<string, StoredRedactionEntry>();
  private compiled: RedactionPattern[] = [];

  register(name: string, value: string, id?: string): void {
    if (!name || value.length < MIN_SECRET_LENGTH) return;
    const key = deriveEntryId(name, value, id);
    this.secrets.set(key, { id: key, name, value });
    this.rebuild();
  }

  unregister(idOrName: string): void {
    let changed = false;
    if (this.secrets.delete(idOrName)) {
      changed = true;
    } else {
      for (const [k, entry] of this.secrets.entries()) {
        if (entry.name === idOrName) {
          this.secrets.delete(k);
          changed = true;
        }
      }
    }
    if (changed) this.rebuild();
  }

  replaceAll(entries: ReadonlyArray<{ id?: string; name: string; value: string }>): void {
    this.secrets.clear();
    for (const e of entries) {
      if (e.name && e.value.length >= MIN_SECRET_LENGTH) {
        const key = deriveEntryId(e.name, e.value, e.id);
        this.secrets.set(key, { id: key, name: e.name, value: e.value });
      }
    }
    this.rebuild();
  }

  clear(): void {
    this.secrets.clear();
    this.compiled = [];
  }

  size(): number {
    return this.secrets.size;
  }

  maxPatternLength(): number {
    return this.compiled.length > 0 ? this.compiled[0].lengthHint : 0;
  }

  private rebuild(): void {
    const all: RedactionPattern[] = [];
    for (const entry of this.secrets.values()) {
      all.push(...compilePatternsForSecret(entry.name, entry.value));
    }
    // Longest patterns first so full secrets match before shorter substrings or shifted sub-blocks.
    all.sort((a, b) => b.lengthHint - a.lengthHint);
    this.compiled = all;
  }

  redactText(text: string): string {
    if (!text || this.compiled.length === 0) return text;
    let out = text;
    for (const p of this.compiled) {
      const token = `[REDACTED:${p.name}]`;
      if (p.literal !== undefined) {
        if (out.includes(p.literal)) {
          out = out.split(p.literal).join(token);
        }
      } else if (p.regex) {
        p.regex.lastIndex = 0;
        if (p.regex.test(out)) {
          p.regex.lastIndex = 0;
          out = out.replace(p.regex, token);
        }
      }
    }
    return out;
  }

  /**
   * Streaming-safe redaction: only emits and matches characters starting strictly before
   * `buf.length - maxPatternLength()`, preventing shorter prefix secrets from prematurely
   * firing before a longer overlapping secret finishes arriving in subsequent chunks.
   */
  redactSafeStreamingPrefix(buf: string): { emitted: string; remainder: string } {
    const maxLen = this.maxPatternLength();
    if (!buf || maxLen === 0) return { emitted: buf, remainder: "" };
    if (buf.length <= maxLen) return { emitted: "", remainder: buf };

    let cur = buf;
    let emitted = "";

    while (cur.length > maxLen) {
      const safeEnd = cur.length - maxLen;
      let bestStart = -1;
      let bestLen = 0;
      let bestName = "";

      for (const p of this.compiled) {
        let start = -1;
        let len = 0;
        if (p.literal !== undefined) {
          start = cur.indexOf(p.literal);
          len = p.literal.length;
        } else if (p.regex) {
          p.regex.lastIndex = 0;
          const m = p.regex.exec(cur);
          if (m) {
            start = m.index;
            len = m[0].length;
          }
        }
        if (start === -1 || start >= safeEnd) continue;
        if (bestStart === -1 || start < bestStart || (start === bestStart && len > bestLen)) {
          bestStart = start;
          bestLen = len;
          bestName = p.name;
        }
      }

      if (bestStart === -1) {
        emitted += cur.slice(0, safeEnd);
        cur = cur.slice(safeEnd);
        break;
      }

      emitted += cur.slice(0, bestStart) + `[REDACTED:${bestName}]`;
      cur = cur.slice(bestStart + bestLen);
    }

    return { emitted, remainder: cur };
  }

  redactUnknown<T>(input: T, seen = new WeakSet<object>()): T {
    if (typeof input === "string") {
      return this.redactText(input) as unknown as T;
    }
    if (input === null || typeof input !== "object") {
      return input;
    }
    if (input instanceof Error) {
      const cloned = new Error(this.redactText(input.message));
      cloned.name = input.name;
      if (input.stack) cloned.stack = this.redactText(input.stack);
      return cloned as unknown as T;
    }
    if (seen.has(input as object)) {
      return "[Circular]" as unknown as T;
    }
    seen.add(input as object);
    if (Array.isArray(input)) {
      return input.map((item) => this.redactUnknown(item, seen)) as unknown as T;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = this.redactUnknown(v, seen);
    }
    return out as T;
  }
}
