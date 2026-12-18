import vm from "node:vm";

export interface RegexTimeBudget {
  remainingMs: number;
  exhausted?: boolean;
}

export interface CompiledPatternSpec {
  body: string;
  flags: string;
  linear: boolean;
  nativeRe?: RegExp;
}

export const DEFAULT_BEAT_REGEX_BUDGET_MS = 40;
const PER_CALL_REGEX_CAP_MS = 10;
const MAX_PATTERN_LEN = 200;
const MAX_GROUP_DEPTH = 7;
const MAX_CHOICE_PRODUCT = 64;
const MAX_BOUNDED_REPEAT = 1000;

const PATTERN_SPEC_CACHE = new Map<string, CompiledPatternSpec | null>();
const REGEX_EXEC_CLAUSES_SCRIPT = new vm.Script(
  "(() => { const k = pat + '\\u0000' + flags; let re = cache[k]; if (!re) { if (cacheSize >= 256) { cache = Object.create(null); cacheSize = 0; } re = new RegExp(pat, flags); cache[k] = re; cacheSize++; } const out = new Array(txts.length); for (let i = 0; i < txts.length; i++) { re.lastIndex = 0; const m = re.exec(txts[i]); out[i] = m ? [m.index, m.index + m[0].length] : null; } return out; })()",
);
const SHARED_REGEX_VM_CTX = vm.createContext(
  Object.assign(Object.create(null), { cache: Object.create(null), cacheSize: 0, pat: "", flags: "", txts: [] }),
);

function isQuantifierChar(ch: string | undefined): boolean {
  return ch === "+" || ch === "*" || ch === "{" || ch === "?";
}

interface GroupFrame {
  hasQuantifier: boolean;
  hasAlternation: boolean;
  hasSubgroup: boolean;
  branchProduct: number;
  altSum: number;
}

/**
 * Static safety validator defeating BOTH runtime ReDoS and V8 C++ Irregexp compile-time
 * `ChoiceNode` explosion (which runs uninterruptibly outside JS VM timeout checks):
 * - Unconditionally rejects `/u` and `/v` Unicode regex modes (plus `\p`/`\P`) because V8's `/u`
 *   compiler splits astral-capable wildcards/classes into 2-way BMP+surrogate ChoiceNodes and
 *   expands multi-thousand-range Unicode property tables uninterruptibly in C++. Standard non-`/u`
 *   JS RegExp natively matches all BMP CJK/Latin/metric patterns with <8ms worst-case compile time.
 * - Rejects backreferences (`\1`-`\9`, `\k`), lookarounds/named groups, nested quantifiers,
 *   quantified alternations/subgroups, >6 quantifiers, >8 alternations, >1000 brace repeat bounds,
 *   and exact multiplicative choice fan-out > 64 across concatenated & nested alternations/quantifiers.
 */
export function isSafeRegexPattern(pattern: string, flags = ""): boolean {
  if (flags.includes("u") || flags.includes("v")) return false;
  if (pattern.length === 0 || pattern.length > MAX_PATTERN_LEN) return false;

  const stack: GroupFrame[] = [
    { hasQuantifier: false, hasAlternation: false, hasSubgroup: false, branchProduct: 1, altSum: 0 },
  ];
  let inCharClass = false;
  let totalQuantifiers = 0;
  let totalAlternations = 0;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (!inCharClass && next !== undefined && ((next >= "1" && next <= "9") || next === "k")) {
        return false;
      }
      if (next === "p" || next === "P") return false;
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      continue;
    }
    if (ch === "(") {
      if (stack.length > MAX_GROUP_DEPTH) return false;
      if (stack.length > 1) stack[stack.length - 1].hasSubgroup = true;
      stack.push({ hasQuantifier: false, hasAlternation: false, hasSubgroup: false, branchProduct: 1, altSum: 0 });
      if (pattern[i + 1] === "?" && pattern[i + 2] === ":") {
        i += 2;
      } else if (pattern[i + 1] === "?") {
        return false;
      }
      continue;
    }
    if (ch === ")") {
      if (stack.length <= 1) return false;
      const frame = stack.pop()!;
      const next = pattern[i + 1];
      const isQuantified = isQuantifierChar(next);
      if (isQuantified && (frame.hasQuantifier || frame.hasAlternation || frame.hasSubgroup)) {
        return false;
      }
      const frameChoices = frame.altSum + frame.branchProduct;
      const parent = stack[stack.length - 1];
      parent.branchProduct *= frameChoices;
      if (parent.altSum + parent.branchProduct > MAX_CHOICE_PRODUCT) return false;
      if (stack.length > 1) {
        if (isQuantified || frame.hasQuantifier) parent.hasQuantifier = true;
        if (frame.hasAlternation) parent.hasAlternation = true;
      }
      continue;
    }
    if (ch === "|") {
      totalAlternations += 1;
      if (totalAlternations > 8) return false;
      const top = stack[stack.length - 1];
      top.altSum += top.branchProduct;
      top.branchProduct = 1;
      if (top.altSum + top.branchProduct > MAX_CHOICE_PRODUCT) return false;
      if (stack.length > 1) top.hasAlternation = true;
      continue;
    }
    if (ch === "{") {
      const m = /^\{(\d+)(,)?(\d*)\}/.exec(pattern.slice(i));
      if (m) {
        const minRep = Number(m[1]);
        const maxRep = m[3] !== "" ? Number(m[3]) : minRep;
        if (
          !Number.isFinite(minRep) ||
          !Number.isFinite(maxRep) ||
          minRep > MAX_BOUNDED_REPEAT ||
          maxRep > MAX_BOUNDED_REPEAT ||
          (m[3] !== "" && maxRep < minRep)
        ) {
          return false;
        }
        totalQuantifiers += 1;
        if (totalQuantifiers > 6) return false;
        const top = stack[stack.length - 1];
        top.branchProduct *= 2;
        if (top.altSum + top.branchProduct > MAX_CHOICE_PRODUCT) return false;
        if (stack.length > 1) top.hasQuantifier = true;
        i += m[0].length - 1;
        if (pattern[i + 1] === "?") i += 1;
      }
      continue;
    }
    if (ch === "+" || ch === "*" || ch === "?") {
      totalQuantifiers += 1;
      if (totalQuantifiers > 6) return false;
      const top = stack[stack.length - 1];
      top.branchProduct *= 2;
      if (top.altSum + top.branchProduct > MAX_CHOICE_PRODUCT) return false;
      if (stack.length > 1) top.hasQuantifier = true;
      if ((ch === "+" || ch === "*") && pattern[i + 1] === "?") i += 1;
    }
  }
  if (stack.length !== 1 || inCharClass) return false;
  return stack[0].altSum + stack[0].branchProduct <= MAX_CHOICE_PRODUCT;
}

/**
 * True ONLY for strictly linear O(N) regexes (<5ms on 8KB): <=120 chars, no `u`/`v`/\p/\P,
 * no `*`/`+`/`{m,}`, <=1 single-atom bounded quantifier (`<=24` or `?`, never after `)`), <=1 `|`.
 */
function isProvablyLinearRegex(pattern: string, flags: string): boolean {
  if (flags.includes("u") || flags.includes("v") || pattern.length > 120) return false;
  let inCharClass = false;
  let quantifiers = 0;
  let alternations = 0;
  let prevWasCloseParen = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (next === "p" || next === "P") return false;
      prevWasCloseParen = false;
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      prevWasCloseParen = false;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      prevWasCloseParen = false;
      continue;
    }
    if (ch === "(" && pattern[i + 1] === "?" && pattern[i + 2] === ":") {
      prevWasCloseParen = false;
      i += 2;
      continue;
    }
    if (ch === ")") {
      prevWasCloseParen = true;
      continue;
    }
    if (ch === "|") {
      alternations += 1;
      if (alternations > 1) return false;
      prevWasCloseParen = false;
      continue;
    }
    if (ch === "*" || ch === "+") return false;
    if (ch === "?") {
      if (prevWasCloseParen) return false;
      quantifiers += 1;
      if (quantifiers > 1) return false;
      prevWasCloseParen = false;
      continue;
    }
    if (ch === "{") {
      const m = /^\{(\d+)(,)?(\d*)\}/.exec(pattern.slice(i));
      if (m) {
        if (prevWasCloseParen) return false;
        if (m[2] === "," && m[3] === "") return false;
        const maxRep = m[3] !== "" ? Number(m[3]) : Number(m[1]);
        if (!Number.isFinite(maxRep) || maxRep > 24) return false;
        quantifiers += 1;
        if (quantifiers > 1) return false;
        i += m[0].length - 1;
        if (pattern[i + 1] === "?") i += 1;
      }
      prevWasCloseParen = false;
      continue;
    }
    prevWasCloseParen = false;
  }
  return true;
}

export function getCompiledRegexSpec(body: string, flags: string): CompiledPatternSpec | null {
  const cacheKey = `${body}\u0000${flags}`;
  const cached = PATTERN_SPEC_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;
  if (PATTERN_SPEC_CACHE.size >= 256) PATTERN_SPEC_CACHE.clear();
  if (!isSafeRegexPattern(body, flags)) {
    PATTERN_SPEC_CACHE.set(cacheKey, null);
    return null;
  }
  try {
    const nativeRe = new RegExp(body, flags);
    const linear = isProvablyLinearRegex(body, flags);
    const spec: CompiledPatternSpec = linear ? { body, flags, linear: true, nativeRe } : { body, flags, linear: false };
    PATTERN_SPEC_CACHE.set(cacheKey, spec);
    return spec;
  } catch {
    PATTERN_SPEC_CACHE.set(cacheKey, null);
    return null;
  }
}

export function runRegexExecOverClausesWithBudget(
  spec: CompiledPatternSpec,
  texts: readonly string[],
  budget: RegexTimeBudget,
): Array<[number, number] | null> | null {
  if (texts.length === 0) return [];
  if (budget.remainingMs <= 1) {
    budget.exhausted = true;
    return null;
  }
  if (spec.linear && spec.nativeRe) {
    const out: Array<[number, number] | null> = new Array(texts.length);
    for (let i = 0; i < texts.length; i++) {
      if (budget.remainingMs <= 1) {
        budget.exhausted = true;
        return null;
      }
      const clauseStart = performance.now();
      spec.nativeRe.lastIndex = 0;
      const m = spec.nativeRe.exec(texts[i]);
      out[i] = m ? [m.index, m.index + m[0].length] : null;
      budget.remainingMs = Math.max(0, budget.remainingMs - (performance.now() - clauseStart));
    }
    return out;
  }
  const callTimeout = Math.max(1, Math.min(PER_CALL_REGEX_CAP_MS, Math.ceil(budget.remainingMs)));
  const startMs = performance.now();
  let timedOut = false;
  try {
    SHARED_REGEX_VM_CTX.pat = spec.body;
    SHARED_REGEX_VM_CTX.flags = spec.flags;
    SHARED_REGEX_VM_CTX.txts = texts;
    const res = REGEX_EXEC_CLAUSES_SCRIPT.runInContext(SHARED_REGEX_VM_CTX, {
      timeout: callTimeout,
    }) as Array<[number, number] | null> | null;
    return Array.isArray(res) && res.length === texts.length ? res : null;
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    const msg = err instanceof Error ? err.message : "";
    if (code === "ERR_SCRIPT_EXECUTION_TIMEOUT" || msg.includes("timed out")) {
      timedOut = true;
    }
    return null;
  } finally {
    SHARED_REGEX_VM_CTX.pat = "";
    SHARED_REGEX_VM_CTX.flags = "";
    SHARED_REGEX_VM_CTX.txts = [];
    budget.remainingMs = Math.max(0, budget.remainingMs - (performance.now() - startMs));
    if (timedOut && callTimeout < PER_CALL_REGEX_CAP_MS) {
      budget.exhausted = true;
    }
  }
}
