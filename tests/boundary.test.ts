import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === "node_modules" || name === "dist") continue;
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) walkTsFiles(full, out);
    else if (st.isFile() && (full.endsWith(".ts") || full.endsWith(".tsx"))) out.push(full);
  }
  return out;
}

function collectSourceFiles(): string[] {
  const pkgFiles = walkTsFiles(path.join(ROOT, "packages")).filter((f) => f.includes(`${path.sep}src${path.sep}`));
  const appFiles = walkTsFiles(path.join(ROOT, "apps")).filter((f) => f.includes(`${path.sep}src${path.sep}`));
  return [...pkgFiles, ...appFiles];
}

function extractModuleSpecifiers(src: string): string[] {
  const specs: string[] = [];
  const staticRx = /(?:^|[;\n])\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const m of src.matchAll(staticRx)) {
    if (m[1]) specs.push(m[1]);
  }
  const dynamicRx = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of src.matchAll(dynamicRx)) {
    if (m[1]) specs.push(m[1]);
  }
  return specs;
}

const LAYER_RANK: Readonly<Record<string, number>> = {
  "packages/kernel": 0,
  "packages/vm": 1,
  "packages/contracts": 2,
  "packages/secrets": 3,
  "packages/memory": 4,
  "packages/notes": 5,
  "packages/cognition": 6,
  "packages/ports": 7,
  "packages/sandbox": 7,
  "apps/daemon": 8,
  "apps/cli": 9,
  "apps/web": 9,
  "apps/desktop": 9,
};

function detectLayer(absPath: string): string | null {
  const rel = path.relative(ROOT, absPath).split(path.sep).join("/");
  const parts = rel.split("/");
  if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps")) {
    return `${parts[0]}/${parts[1]}`;
  }
  return null;
}

test("BOUNDARY-1: Every source file under packages/*/src and apps/*/src (.ts/.tsx) stays <= 600 LOC", () => {
  const files = collectSourceFiles();
  assert.ok(files.length >= 12, `Expected full Wave 1 source files, found ${files.length}`);
  const offenders: string[] = [];
  for (const f of files) {
    const lineCount = fs.readFileSync(f, "utf8").split("\n").length;
    if (lineCount > 600) {
      offenders.push(`${path.relative(ROOT, f)}: ${lineCount} lines (> 600)`);
    }
  }
  assert.deepStrictEqual(offenders, [], `Source file ratchet violated:\n${offenders.join("\n")}`);
});

test("BOUNDARY-2: Ring-0 (packages/kernel/src) contains ZERO business-domain vocabulary and workspace has ZERO legacy/prohibited deps", () => {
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

  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const allDeps = [
    ...Object.keys(rootPkg.dependencies ?? {}),
    ...Object.keys(rootPkg.devDependencies ?? {}),
  ];
  for (const dep of allDeps) {
    assert.equal(dep.startsWith("@t3tools/"), false, `Forbidden legacy dependency: ${dep}`);
    assert.notEqual(dep, "@anthropic-ai/claude-agent-sdk", "Forbidden commercial-locked SDK in core deps");
  }
});

test("BOUNDARY-3: Strict one-way DAG (kernel -> vm -> contracts -> secrets -> memory -> notes -> cognition -> ports -> apps/daemon) & Ring-0/1 zero npm deps", () => {
  const files = collectSourceFiles();
  const violations: string[] = [];

  for (const f of files) {
    const sourceLayer = detectLayer(f);
    if (!sourceLayer || !(sourceLayer in LAYER_RANK)) continue;
    const sourceRank = LAYER_RANK[sourceLayer];
    const relFile = path.relative(ROOT, f);
    const src = fs.readFileSync(f, "utf8");
    const specs = extractModuleSpecifiers(src);

    for (const spec of specs) {
      if (spec.startsWith("@t3tools/") || spec === "@anthropic-ai/claude-agent-sdk") {
        violations.push(`${relFile} imported forbidden package '${spec}'`);
        continue;
      }

      if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(f), spec);
        const targetLayer = detectLayer(resolved);
        if (!targetLayer) {
          violations.push(
            `${relFile} (${sourceLayer}) used relative import resolving outside packages/apps: '${spec}'`,
          );
          continue;
        }
        if (!(targetLayer in LAYER_RANK)) {
          violations.push(`${relFile} imported unknown layer '${targetLayer}' via '${spec}'`);
          continue;
        }
        const targetRank = LAYER_RANK[targetLayer];
        if (targetLayer !== sourceLayer && targetRank >= sourceRank) {
          violations.push(
            `${relFile} (${sourceLayer}, rank ${sourceRank}) violated one-way DAG by importing ${targetLayer} (rank ${targetRank}) via '${spec}'`,
          );
        }
        if (sourceLayer === "packages/vm" && targetLayer !== "packages/vm" && targetLayer !== "packages/kernel") {
          violations.push(`${relFile} (packages/vm) may only depend on packages/kernel, found '${spec}'`);
        }
        if (sourceLayer === "packages/contracts" && targetLayer !== "packages/contracts") {
          violations.push(`${relFile} (packages/contracts) must remain standalone (no internal ring import '${spec}')`);
        }
        continue;
      }

      // Bare specifiers (node:* built-ins or external npm packages)
      if (sourceLayer === "packages/kernel" || sourceLayer === "packages/vm") {
        if (!spec.startsWith("node:")) {
          violations.push(`${relFile} (${sourceLayer}) has forbidden external npm dependency '${spec}'`);
        }
      }

      if (sourceLayer === "packages/contracts") {
        if (spec !== "zod" && !spec.startsWith("zod/")) {
          violations.push(`${relFile} (packages/contracts) may only import 'zod', found '${spec}'`);
        }
      }

      if (sourceLayer === "packages/cognition" || sourceLayer === "packages/memory") {
        if (/^node:(fs|http|https|net|dgram|child_process)(\/|$)/.test(spec)) {
          violations.push(`${relFile} (${sourceLayer}) bypassed Ring-0 E with direct import '${spec}'`);
        }
      }

      if (sourceLayer === "apps/web") {
        if (spec.startsWith("node:")) {
          violations.push(`${relFile} (apps/web) must remain a browser-pure Ring-2 client (found '${spec}')`);
        }
      }
    }
  }

  assert.deepStrictEqual(violations, [], `Architecture boundary violations detected:\n${violations.join("\n")}`);
});

test("BOUNDARY-4: Core contracts (packages/contracts/src) stay domain-neutral (no hardcoded build-tool shell commands)", () => {
  const contractFiles = walkTsFiles(path.join(ROOT, "packages", "contracts", "src"));
  assert.ok(contractFiles.length > 0);
  const hardcodedBuildCmds = [
    /["'`]\s*npx\s+tsc\b/i,
    /["'`]\s*npm\s+(?:test|run\s)/i,
    /["'`]\s*cargo\s+test\b/i,
    /["'`]\s*pytest\b/i,
    /["'`]\s*go\s+test\b/i,
    /["'`]\s*(?:mvn|gradle)\s+test\b/i,
  ];
  const hits: string[] = [];
  for (const f of contractFiles) {
    const stripped = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/\/\/[^\n]*/g, "");
    const lines = stripped.split("\n");
    lines.forEach((line, idx) => {
      for (const rx of hardcodedBuildCmds) {
        if (rx.test(line)) {
          hits.push(`${path.relative(ROOT, f)}:${idx + 1} matched ${rx}`);
        }
      }
    });
  }
  assert.deepStrictEqual(
    hits,
    [],
    `Core contracts must stay domain-neutral (no hardcoded build-tool commands):\n${hits.join("\n")}`,
  );
});
