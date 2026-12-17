import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) walkTsFiles(full, out);
    else if (st.isFile() && full.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("BOUNDARY-1: Every source file under packages/*/src/**/*.ts stays <= 600 LOC", () => {
  const pkgsDir = path.join(ROOT, "packages");
  const files = walkTsFiles(pkgsDir).filter((f) => f.includes(`${path.sep}src${path.sep}`));
  assert.ok(files.length >= 6, "Expected kernel/vm/sandbox source files");
  const offenders: string[] = [];
  for (const f of files) {
    const lineCount = fs.readFileSync(f, "utf8").split("\n").length;
    if (lineCount > 600) {
      offenders.push(`${path.relative(ROOT, f)}: ${lineCount} lines (> 600)`);
    }
  }
  assert.deepStrictEqual(offenders, [], `Source file ratchet violated:\n${offenders.join("\n")}`);
});

test("BOUNDARY-2: Ring-0 (packages/kernel/src) contains ZERO business-domain vocabulary", () => {
  const kernelFiles = walkTsFiles(path.join(ROOT, "packages", "kernel", "src"));
  assert.ok(kernelFiles.length > 0);
  const forbiddenTerms = [
    /\bnote\b/i,
    /\binvoice\b/i,
    /\bemail\b/i,
    /\bbank\b/i,
    /\bchat\b/i,
    /\bslack\b/i,
    /\bmeeting\b/i,
    /\bcalendar\b/i,
    /\bt3tools\b/i,
    /\bsilanold\b/i,
  ];
  const hits: string[] = [];
  for (const f of kernelFiles) {
    const lines = fs.readFileSync(f, "utf8").split("\n");
    lines.forEach((line, idx) => {
      for (const rx of forbiddenTerms) {
        if (rx.test(line)) {
          hits.push(`${path.relative(ROOT, f)}:${idx + 1} matched ${rx}`);
        }
      }
    });
  }
  assert.deepStrictEqual(hits, [], `Ring-0 polluted with business/legacy vocabulary:\n${hits.join("\n")}`);
});

test("BOUNDARY-3: Strict one-way layer imports (kernel -> none; vm -> kernel only; cognition -> no raw fs/http/child_process)", () => {
  const importRx = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/g;

  // 1. packages/kernel cannot import vm, sandbox, cognition, ports, apps
  for (const f of walkTsFiles(path.join(ROOT, "packages", "kernel", "src"))) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(importRx)) {
      const spec = m[1];
      assert.equal(
        /(^|\/)(vm|sandbox|cognition|ports|apps)(\/|$)/.test(spec),
        false,
        `Kernel file ${path.relative(ROOT, f)} imported upper layer: ${spec}`,
      );
    }
  }

  // 2. packages/vm can only import kernel or node builtins (never sandbox/cognition/ports/apps)
  for (const f of walkTsFiles(path.join(ROOT, "packages", "vm", "src"))) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(importRx)) {
      const spec = m[1];
      assert.equal(
        /(^|\/)(sandbox|cognition|ports|apps)(\/|$)/.test(spec),
        false,
        `VM file ${path.relative(ROOT, f)} imported upper layer: ${spec}`,
      );
    }
  }

  // 3. packages/cognition (Phase 1+) may never bypass Ring-0 E via raw node:fs / node:http / node:child_process
  for (const f of walkTsFiles(path.join(ROOT, "packages", "cognition", "src"))) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(importRx)) {
      const spec = m[1];
      assert.equal(
        /^node:(fs|http|https|net|dgram|child_process)$/.test(spec),
        false,
        `Cognition file ${path.relative(ROOT, f)} bypassed Ring-0 E with direct import: ${spec}`,
      );
    }
  }
});
