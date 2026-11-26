// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const prepareServerCompileCache: (context: MacAfterPackContext) => Promise<void> =
  NodeModule.createRequire(import.meta.url)("./prepare-server-compile-cache.cjs");

export interface MacAfterPackContext {
  readonly appOutDir: string;
  readonly electronPlatformName: string;
  readonly arch: number;
  readonly packager: {
    readonly appInfo: {
      readonly productFilename: string;
    };
  };
}

export type CommandRunner = (
  command: string,
  args: ReadonlyArray<string>,
) => {
  readonly status: number | null;
  readonly error?: Error | undefined;
  readonly stderr?: string;
};

const defaultCommandRunner: CommandRunner = (command, args) =>
  NodeChildProcess.spawnSync(command, args, { encoding: "utf8" });

/**
 * Ad-hoc sign an unsigned macOS app bundle so Apple Silicon does not reject it as "damaged"
 * after electron-builder modifies Info.plist, icons, and bundled resources.
 */
export function adHocSignMacApp(
  appPath: string,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly runCommand?: CommandRunner;
  } = {},
): boolean {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- electron-builder afterPack hook runs outside an Effect runtime.
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    return false;
  }
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const signArgs = ["--force", "--deep", "--sign", "-", appPath];
  const signed = runCommand("codesign", signArgs);
  if (signed.status !== 0) {
    throw new Error(
      `Ad-hoc codesign failed for ${appPath}: ${signed.error?.message || signed.stderr?.trim() || `exit ${signed.status}`}`,
    );
  }
  const verifyArgs = ["--verify", "--deep", "--strict", appPath];
  const verified = runCommand("codesign", verifyArgs);
  if (verified.status !== 0) {
    throw new Error(
      `Ad-hoc codesign verification failed for ${appPath}: ${verified.error?.message || verified.stderr?.trim() || `exit ${verified.status}`}`,
    );
  }
  return true;
}

export default async function afterPack(context: MacAfterPackContext): Promise<void> {
  await prepareServerCompileCache(context);
  if (context.electronPlatformName !== "darwin") {
    return;
  }
  const appPath = NodePath.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
  );
  adHocSignMacApp(appPath);
}
