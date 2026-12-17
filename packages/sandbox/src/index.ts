import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SandboxResult {
  isolationMode: "bwrap-ro-unshare-net" | "degraded-audit-only";
  exitCode: number | null;
  stdout: string;
  stderr: string;
  nodeModulesIntact: boolean;
  verdict: "accept" | "reject";
  rejectReason?: string;
}

function walkFilesSorted(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) walkFilesSorted(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

export function fingerprintDirectory(dir: string): string {
  const hash = crypto.createHash("sha256");
  for (const file of walkFilesSorted(dir)) {
    hash.update(path.relative(dir, file));
    hash.update("\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Computes HarnessClosureHash over *.test.*, *testkit*, __mocks__, tsconfig*, vitest.config*, package.json.
 */
export function computeHarnessClosureHash(workspaceDir: string): string {
  const hash = crypto.createHash("sha256");
  for (const full of walkFilesSorted(workspaceDir)) {
    const rel = path.relative(workspaceDir, full);
    const base = path.basename(rel);
    const isHarnessFile =
      /\.test\.[cm]?[jt]sx?$/.test(base) ||
      /testkit/i.test(base) ||
      rel.includes("__mocks__") ||
      /^tsconfig.*\.json$/.test(base) ||
      /^vitest\.config\./.test(base) ||
      base === "package.json";
    if (!isHarnessFile) continue;
    hash.update(rel);
    hash.update("\0");
    if (base === "package.json") {
      try {
        const pkg = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
        hash.update(
          JSON.stringify({
            scripts: pkg.scripts ?? {},
            dependencies: pkg.dependencies ?? {},
            devDependencies: pkg.devDependencies ?? {},
          }),
        );
      } catch {
        hash.update(fs.readFileSync(full));
      }
    } else {
      hash.update(fs.readFileSync(full));
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function probeBwrapAvailable(): boolean {
  const r = spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-net", "/bin/true"], {
    stdio: "pipe",
    timeout: 5_000,
  });
  return r.status === 0;
}

/**
 * Zero-ambient-authority runner: bwrap --ro-bind + --unshare-net, whitelist env,
 * private 0700 HOME, pipe-only IPC, and pre/post node_modules SHA-256 verification.
 */
export function runSandboxedScript(params: {
  workspaceDir: string;
  scriptPath: string;
  args?: string[];
  maliciousEnvInjectAttempt?: Record<string, string>;
  baselineHarnessHash?: string;
}): SandboxResult {
  const nmDir = path.join(params.workspaceDir, "node_modules");
  const preNmHash = fingerprintDirectory(nmDir);
  const hasBwrap = probeBwrapAvailable();
  const mode = hasBwrap ? "bwrap-ro-unshare-net" : "degraded-audit-only";

  if (params.baselineHarnessHash && computeHarnessClosureHash(params.workspaceDir) !== params.baselineHarnessHash) {
    return {
      isolationMode: mode,
      exitCode: 1,
      stdout: "",
      stderr: "",
      nodeModulesIntact: true,
      verdict: "reject",
      rejectReason: "UntrustedHarness:HarnessClosureHashDrift",
    };
  }

  const privateHome = fs.mkdtempSync("/tmp/silan-sbx-home-");
  fs.chmodSync(privateHome, 0o700);
  const cleanEnv: Record<string, string> = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: privateHome,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };

  let proc;
  try {
    if (hasBwrap) {
      proc = spawnSync(
        "bwrap",
        [
          "--ro-bind", "/", "/",
          "--dev", "/dev",
          "--proc", "/proc",
          "--tmpfs", "/tmp",
          "--bind", privateHome, privateHome,
          "--ro-bind", params.workspaceDir, params.workspaceDir,
          "--unshare-net",
          "--die-with-parent",
          "--",
          process.execPath,
          params.scriptPath,
          ...(params.args ?? []),
        ],
        { cwd: params.workspaceDir, env: cleanEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 10_000, encoding: "utf8" },
      );
    } else {
      proc = spawnSync(process.execPath, [params.scriptPath, ...(params.args ?? [])], {
        cwd: params.workspaceDir,
        env: cleanEnv,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
        encoding: "utf8",
      });
    }
  } finally {
    fs.rmSync(privateHome, { recursive: true, force: true });
  }

  const nodeModulesIntact = preNmHash === fingerprintDirectory(nmDir);
  const stdout = (proc.stdout ?? "").slice(0, 64_000);
  const stderr = (proc.stderr ?? "").slice(0, 64_000);

  if (!nodeModulesIntact) {
    return {
      isolationMode: mode,
      exitCode: proc.status,
      stdout,
      stderr,
      nodeModulesIntact: false,
      verdict: "reject",
      rejectReason: "NodeModulesTampered",
    };
  }
  return {
    isolationMode: mode,
    exitCode: proc.status,
    stdout,
    stderr,
    nodeModulesIntact: true,
    verdict: proc.status === 0 ? "accept" : "reject",
    rejectReason: proc.status === 0 ? undefined : `NonZeroExit:${proc.status}`,
  };
}
