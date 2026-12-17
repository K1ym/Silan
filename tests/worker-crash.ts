import fs from "node:fs";
import type { CapToken } from "../packages/kernel/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";

const [, , dbDir, targetPath, effectId, mode] = process.argv;
if (!dbDir || !targetPath || !effectId || !mode) {
  console.error("Usage: worker-crash.ts <dbDir> <targetPath> <effectId> <mode>");
  process.exit(2);
}

const kernel = new Microkernel({ dir: dbDir });
kernel.registerPort({
  id: "fs-port",
  kind: "deterministic",
  trusted: true,
  externalEgress: false,
  physicalCeiling: "reversible",
  allowedProvenance: ["verified"],
});

const cap: CapToken = {
  id: "cap-crash",
  issuer: "human",
  subject: "worker",
  compartment: "main",
  allowedActions: [{ right: "Commit", target: targetPath, purpose: "file_write", worldScope: "real" }],
  issuedEpoch: kernel.getAuthorityEpoch(),
  execExpiresBootMs: kernel.clock.bootNowMs() + 60_000,
  kekExpiresBootMs: kernel.clock.bootNowMs() + 60_000,
  worldScope: "real",
  maxDisclosureBits: 0,
};

const newContent = Buffer.from(`UPDATED_CONTENT_FOR_${effectId}\n`, "utf8");
const prep = kernel.prepareFileEffect({
  effectId,
  portId: "fs-port",
  declaredClass: "reversible",
  targetPath,
  newContent,
  mutexTuple: `file:${targetPath}`,
  cap,
});

if (mode === "after_prepared") {
  process.kill(process.pid, "SIGKILL");
}
if (mode === "after_tmp_fsync") {
  kernel.dispatchFileEffect(prep.effectId, newContent, {
    afterTmpFsync: () => process.kill(process.pid, "SIGKILL"),
  });
}
if (mode === "after_rename") {
  kernel.dispatchFileEffect(prep.effectId, newContent, {
    afterRename: () => process.kill(process.pid, "SIGKILL"),
  });
}
if (mode === "external_dirty_before_rename") {
  kernel.dispatchFileEffect(prep.effectId, newContent, {
    afterTmpFsync: () => {
      fs.writeFileSync(targetPath, "EXTERNAL_USER_EDIT_DURING_WINDOW\n", "utf8");
      process.kill(process.pid, "SIGKILL");
    },
  });
}
