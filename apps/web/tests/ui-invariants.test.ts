import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  maskSecretSafely,
  parseTokenAtCaret,
  redactAllSecrets,
} from "../src/lib/promptHelpers.ts";

test("P0-A: redactAllSecrets catches Markdown-wrapped, mixed-family, multi-credential inputs & preserves multiline formatting", () => {
  const mdInput = "ghp_ABCDEFGHIJKL, _sk-abcdefghijkl_";
  const r1 = redactAllSecrets(mdInput);
  assert.equal(r1.redactedCount, 2);
  assert.doesNotMatch(r1.cleaned, /ghp_|sk-/);

  const multiline = [
    "  line1 with `xoxp-123456789012` keep indent",
    "",
    '    line3 "xoxb-abcdefghijkl"   extra spaces',
  ].join("\n");
  const r2 = redactAllSecrets(multiline);
  assert.equal(r2.redactedCount, 2);
  assert.doesNotMatch(r2.cleaned, /xoxp-|xoxb-/);
  assert.equal(r2.cleaned.split("\n").length, 3, "must preserve blank line and newlines");
  assert.ok(r2.cleaned.startsWith("  line1"), "must preserve leading indentation");
  assert.ok(r2.cleaned.includes("   extra spaces"), "must preserve repeated spaces");

  const syntheticFamilies = [
    ["AIza", "SyA1234567890abcdefghijkLMNOPQRSTUV"].join(""),
    ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
    ["sk", "live", "51234567890abcdefghijklmno"].join("_"),
    "https://alice:supersecret@db.example.com/app",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890ABCDEF\n9876543210ZYXWVUTSRQPONMLKJIHGFE\n-----END RSA PRIVATE KEY-----",
    `sk-proj-${"A".repeat(251)}`,
    `sk-svcacct-${"B".repeat(240)}`,
  ].join("\n");
  const r3 = redactAllSecrets(syntheticFamilies);
  assert.equal(r3.redactedCount, 7);
  assert.doesNotMatch(
    r3.cleaned,
    /AIza|AKIA|sk_live_|sk-proj-|sk-svcacct-|supersecret|PRIVATE KEY|MIIEpAIBAAKCAQEA|ZYXWVU/,
  );
});

test("Safe allowlist secret masking & token caret parsing", () => {
  assert.equal(maskSecretSafely("sensitive123-1234"), "••••1234");
  assert.equal(maskSecretSafely("short-key"), "••••••••");
  assert.equal(maskSecretSafely("sk-abcdefghijkl1234"), "sk-••••1234");
  assert.equal(maskSecretSafely("ghp_abcdefghijkl9876"), "ghp_••••9876");

  const val = "请结合 @深 看看后半句";
  assert.deepEqual(parseTokenAtCaret(val, 6), { kind: "at", query: "深", start: 4, end: 6 });
});

test("Zero-Mock & Local-First Production Hygiene Gate across all apps/web/src and index.html", () => {
  const webRoot = path.resolve(import.meta.dirname, "..");
  const srcRoot = path.join(webRoot, "src");

  // 1. No remote Google Fonts in index.html (true Local-First) & proper viewport-fit=cover
  const html = fs.readFileSync(path.join(webRoot, "index.html"), "utf8");
  assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/, "must use self-hosted brand fonts");
  assert.match(html, /viewport-fit=cover/, "must enable safe-area viewport-fit=cover for tablets");

  // 2. No src/data/*Fixtures* directory or runtime fixture imports anywhere in apps/web/src
  assert.equal(fs.existsSync(path.join(srcRoot, "data")), false, "mock data directory must not exist");

  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) return walk(full);
      return /\.(ts|tsx|css)$/.test(ent.name) ? [full] : [];
    });

  for (const file of walk(srcRoot)) {
    const content = fs.readFileSync(file, "utf8");
    const withoutComments = content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const rel = path.relative(srcRoot, file);
    assert.doesNotMatch(withoutComments, /Fixtures/, `Mock fixture reference in ${rel}`);
    assert.doesNotMatch(withoutComments, /PREVIEW|预览态|模拟配对|演练设备|FALLBACK_LOGS/, `Preview/mock theater in ${rel}`);
    assert.doesNotMatch(withoutComments, /张总|陈总|渠道返点|梳理竞品交互切片|localhost:3001/, `Hardcoded demo entity in ${rel}`);
    assert.doesNotMatch(withoutComments, /\b\d+(?:d|s|l)?vh\b/, `Disallowed vh unit in ${rel}`);
    assert.doesNotMatch(withoutComments, /F-01\.09|F-08\.06|409 StaleRunBasis|VACUUM INTO/, `Internal jargon in ${rel}`);
  }
});

test("Design System Single-Source Material, Icon, Radius, Type & Overlay Gate across apps/web/src", () => {
  const webRoot = path.resolve(import.meta.dirname, "..");
  const srcRoot = path.join(webRoot, "src");
  const pkgJson = JSON.parse(fs.readFileSync(path.join(webRoot, "package.json"), "utf8"));
  assert.equal(pkgJson.dependencies?.["lucide-react"], undefined, "lucide-react must stay uninstalled");
  assert.ok(pkgJson.dependencies?.["@phosphor-icons/react"], "@phosphor-icons/react must be installed");

  const foundationCss = fs.readFileSync(path.join(srcRoot, "styles/foundation.css"), "utf8");
  const uiIconsCss = fs.readFileSync(path.join(srcRoot, "styles/silan-ui-icons.css"), "utf8");
  assert.match(foundationCss, /font-weight:\s*100 900;/, "Outfit variable font must stay unlocked 100..900");
  for (const dial of [
    "--radius-scale:",
    "--border-hairline:",
    "--glass-blur-scale:",
    "--motion-scale:",
    "--weight-body:",
    "--weight-ui:",
    "--weight-heading:",
    "--weight-display:",
    "--icon-stroke:",
    ".theme-switching",
  ]) {
    assert.ok(foundationCss.includes(dial), `foundation.css must expose master dial ${dial}`);
  }
  assert.doesNotMatch(foundationCss, /rgba\(47,\s*95,\s*168|rgba\(149,\s*185,\s*241|#dcdce4/i, "foundation.css must derive cobalt/border colors via CSS tokens");
  assert.doesNotMatch(uiIconsCss, /#76b4fa/i, "silan-ui-icons.css must derive active color from --icon-active-color / --accent");

  const materialsCss = fs.readFileSync(path.join(srcRoot, "styles/materials.css"), "utf8");
  for (const cls of [
    ".mat-sheet",
    ".mat-sheet-header",
    ".mat-card",
    ".mat-card-subtle",
    ".mat-card-inset",
    ".mat-card-dashed",
    ".mat-segmented",
    ".mat-glass-chrome",
    ".mat-glass-rail",
    ".mat-glass-rim",
    ".mat-scrim",
  ]) {
    assert.ok(materialsCss.includes(cls), `materials.css must define ${cls}`);
  }

  const walkTs = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) return walkTs(full);
      return /\.(ts|tsx)$/.test(ent.name) ? [full] : [];
    });

  const allowRgba = new Set(["ui/SilanLogo.tsx", "ui/AgentTotem.tsx"]);
  const allowStrokeWidth = new Set(["ui/SilanUiIcon.tsx", "ui/SilanLogo.tsx", "ui/AgentTotem.tsx"]);
  const allowFixedEdge = new Set(["ui/OverlayModal.tsx", "ui/OverlaySheet.tsx"]);

  for (const file of walkTs(srcRoot)) {
    const rel = path.relative(srcRoot, file).replace(/\\/g, "/");
    const content = fs.readFileSync(file, "utf8");
    const code = content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    assert.doesNotMatch(code, /lucide-react/, `Disallowed lucide-react import in ${rel}`);
    assert.doesNotMatch(
      code,
      /from\s+["']@phosphor-icons\/react["']/,
      `Direct barrel import from @phosphor-icons/react in ${rel}; import curated CSR icons via @/ui/icons`,
    );
    assert.doesNotMatch(code, /\bbackdrop-blur\b/, `Hand-rolled backdrop-blur in ${rel}; use materials.css`);
    assert.doesNotMatch(
      code,
      /\b(?:text|bg|border|ring|fill|stroke)-(?:white|black)\b/,
      `Hardcoded white/black utility in ${rel}; use semantic surface/on-danger tokens`,
    );
    assert.doesNotMatch(
      code,
      /\b(?:bg|text|border|ring|outline|fill|stroke)-[a-z0-9-]+\/\d+\b/,
      `Hardcoded color opacity modifier (/NN) in ${rel}; define semantic token in foundation.css`,
    );
    assert.doesNotMatch(code, /\bdark:[a-z]/, `Hardcoded dark: variant in ${rel}; resolve theme policy in foundation.css`);
    assert.doesNotMatch(code, /\bshadow-\[/, `Arbitrary shadow-[...] in ${rel}; define named token in foundation.css`);
    assert.doesNotMatch(code, /\brounded(?:-[trblxy]{1,2})?-\[\d/, `Arbitrary rounded-[...px] in ${rel}; use semantic radius tokens`);
    assert.doesNotMatch(code, /\brounded-(?:xs|sm|md|lg|xl|2xl|3xl)\b/, `Default unscaled Tailwind radius in ${rel}; use semantic radius scale`);
    assert.doesNotMatch(code, /\btext-\[\d/, `Arbitrary text-[...px] in ${rel}; use semantic type scale`);
    assert.doesNotMatch(code, /font-\[var\(|leading-\[|tracking-\[/, `Arbitrary typography class in ${rel}; use semantic font-display/leading/tracking tokens`);
    assert.doesNotMatch(code, /cubic-bezier\(|\bduration-\d+\b|ease-\[var\(/, `Hardcoded motion curve or ms duration in ${rel}; use CSS motion tokens`);
    assert.doesNotMatch(code, /animation:\s*["'`]/, `Inline style animation in ${rel}; use .anim-* utility`);
    assert.doesNotMatch(
      code,
      /font-mono[^"\n]*font-medium|font-medium[^"\n]*font-mono/,
      `Conflicting font-mono + font-medium in ${rel}; IBM Plex Mono stays weight 400`,
    );
    assert.doesNotMatch(
      code,
      /(?<![-\w])(?:glass-chrome|glass-rail|glass-composer-rim|workbench-shell|workbench-segmented)(?![-\w])/,
      `Legacy pre-unification material class in ${rel}; use .mat-*`,
    );
    if (!allowRgba.has(rel)) {
      assert.doesNotMatch(code, /rgba\(/, `Raw rgba(...) in ${rel}; define token in foundation.css`);
    }
    if (!allowStrokeWidth.has(rel)) {
      assert.doesNotMatch(code, /\bstrokeWidth=\{/, `Manual strokeWidth in ${rel}; use @/ui/icons weight or CSS --icon-stroke`);
    }
    if (!allowFixedEdge.has(rel)) {
      assert.doesNotMatch(code, /\bfixed\s+inset-(?:0|x-0|y-0)\b/, `Duplicated overlay portal/drawer in ${rel}; use OverlayModal or OverlaySheet`);
    }
  }
});
