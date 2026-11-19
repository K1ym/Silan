// @effect-diagnostics nodeBuiltinImport:off - Bounded directory iteration and no-follow reads need Node file handles.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { AliceWorkError, type AliceWorkResult } from "@t3tools/contracts/alice/work";
import * as Effect from "effect/Effect";

const maxFiles = 64;
const maxEntries = 512;
const maxDepth = 8;
const maxHashBytes = 64 * 1024 * 1024;

export const collectWorkFiles = Effect.fn("AliceDelegationService.collectWorkFiles")(
  (root: string) =>
    Effect.tryPromise({
      try: async (signal) => {
        const files: Array<AliceWorkResult["files"][number]> = [];
        let entries = 0;
        let hashBytes = 0;
        let filesTruncated = false;

        async function visit(directory: string, relative: string, depth: number) {
          if ((await NodeFSP.realpath(directory)) !== directory) {
            filesTruncated = true;
            return;
          }
          const dir = await NodeFSP.opendir(directory);
          for await (const entry of dir) {
            signal.throwIfAborted();
            if (++entries > maxEntries || files.length >= maxFiles) {
              filesTruncated = true;
              return;
            }
            if (entry.name === ".git") continue;
            const path = relative + entry.name;
            const fullPath = NodePath.join(directory, entry.name);
            if (entry.isDirectory()) {
              if (depth < maxDepth) await visit(fullPath, path + "/", depth + 1);
              else filesTruncated = true;
            } else if (entry.isFile()) {
              const handle = await NodeFSP.open(
                fullPath,
                NodeFS.constants.O_RDONLY |
                  NodeFS.constants.O_NOFOLLOW |
                  NodeFS.constants.O_NONBLOCK,
              );
              try {
                const stat = await handle.stat();
                if (!stat.isFile() || stat.size > maxHashBytes - hashBytes) {
                  filesTruncated = true;
                  continue;
                }
                const hash = NodeCrypto.createHash("sha256");
                let sizeBytes = 0;
                if (stat.size > 0) {
                  for await (const chunk of handle.createReadStream({
                    autoClose: false,
                    end: stat.size - 1,
                    signal,
                  })) {
                    hash.update(chunk);
                    sizeBytes += chunk.length;
                  }
                }
                hashBytes += sizeBytes;
                const after = await handle.stat();
                if (
                  sizeBytes !== stat.size ||
                  after.size !== stat.size ||
                  after.mtimeMs !== stat.mtimeMs
                ) {
                  filesTruncated = true;
                  continue;
                }
                files.push({ path, sizeBytes, sha256: hash.digest("hex") });
              } finally {
                await handle.close();
              }
            }
          }
        }

        await visit(root, "", 0);
        return { files: files.toSorted((a, b) => a.path.localeCompare(b.path)), filesTruncated };
      },
      catch: () => new AliceWorkError({ reason: "failed" }),
    }),
);
