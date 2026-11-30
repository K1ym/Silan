// @effect-diagnostics nodeBuiltinImport:off -- Run the native Node loader outside the test runner.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { expect, it } from "vite-plus/test";

it("loads every pure Notes export and runs the model in a native Node process", () => {
  const fixture = NodeURL.fileURLToPath(new URL("../test/pure-model.mjs", import.meta.url));
  const output = NodeChildProcess.execFileSync(process.execPath, [fixture], { encoding: "utf8" });
  expect(output).toContain("Purity verified");
});
