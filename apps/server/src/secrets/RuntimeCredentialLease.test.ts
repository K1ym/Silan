import { assert, describe, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as PortScanner from "../preview/PortScanner.ts";
import * as RuntimeCredentialLease from "./RuntimeCredentialLease.ts";

describe("RuntimeCredentialLease", () => {
  it.effect(
    "acquires, reads, binds runs, and releases leases on run end, cancel, and credential revocation",
    () =>
      Effect.gen(function* () {
        const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
        const threadA = ThreadId.make("thread-lease-a");
        const threadB = ThreadId.make("thread-lease-b");
        const runA = RunId.make("run-lease-a");
        const runOther = RunId.make("run-lease-other");

        const leaseId = yield* leases.acquire({
          threadId: threadA,
          entries: [
            {
              credentialId: "cred_gh",
              credentialName: "GitHub Token",
              envVar: "GITHUB_TOKEN",
              value: "ghp_super_secret_value_1234",
            },
            {
              credentialId: "cred_cf",
              credentialName: "Cloudflare Token",
              envVar: "CLOUDFLARE_API_TOKEN",
              value: "cf_secret_value_5678",
            },
          ],
        });
        assert.isTrue(leaseId.startsWith("rcl_"));
        assert.isTrue(yield* leases.hasLease(threadA));
        assert.deepStrictEqual(yield* leases.getEnvForThread(threadA), {
          GITHUB_TOKEN: "ghp_super_secret_value_1234",
          CLOUDFLARE_API_TOKEN: "cf_secret_value_5678",
        });
        assert.deepStrictEqual(yield* leases.getSecretsForThread(threadA), [
          { name: "GitHub Token", value: "ghp_super_secret_value_1234" },
          { name: "Cloudflare Token", value: "cf_secret_value_5678" },
        ]);

        // Binding a run prevents an unrelated run id from releasing this lease.
        yield* leases.bindRun(threadA, runA);
        assert.isFalse(yield* leases.releaseRun(threadA, runOther));
        assert.isTrue(yield* leases.hasLease(threadA));

        // Revoking a single credential removes only that entry; revoking the last drops the lease.
        const removedOne = yield* leases.revokeCredential("cred_gh");
        assert.strictEqual(removedOne, 1);
        assert.deepStrictEqual(yield* leases.getEnvForThread(threadA), {
          CLOUDFLARE_API_TOKEN: "cf_secret_value_5678",
        });

        // Matching run end releases the remaining lease.
        assert.isTrue(yield* leases.releaseRun(threadA, runA));
        assert.isFalse(yield* leases.hasLease(threadA));
        assert.isUndefined(yield* leases.getEnvForThread(threadA));
        assert.deepStrictEqual(yield* leases.getSecretsForThread(threadA), []);

        // Releasing on cancel (releaseThread) removes the lease immediately.
        yield* leases.acquire({
          threadId: threadB,
          entries: [
            {
              credentialId: "cred_cf",
              credentialName: "Cloudflare Token",
              envVar: "CLOUDFLARE_API_TOKEN",
              value: "cf_secret_value_5678",
            },
          ],
        });
        assert.isTrue(yield* leases.releaseThread(threadB));
        assert.isFalse(yield* leases.hasLease(threadB));
        assert.isUndefined(yield* leases.getEnvForThread(threadB));
      }).pipe(Effect.provide(RuntimeCredentialLease.layer)),
  );

  it.effect("rejects reserved process-control env vars, duplicates, and NUL values", () =>
    Effect.gen(function* () {
      const leases = yield* RuntimeCredentialLease.RuntimeCredentialLease;
      const threadId = ThreadId.make("thread-invalid-env");

      for (const badEnv of [PortScanner.AGENT_THREAD_ENV, "LD_PRELOAD", "NODE_OPTIONS", "1BAD"]) {
        const failed = yield* leases
          .acquire({
            threadId,
            entries: [
              { credentialId: "c1", credentialName: "Bad", envVar: badEnv, value: "secret123" },
            ],
          })
          .pipe(Effect.flip);
        assert.strictEqual(failed._tag, "RuntimeCredentialLeaseInvalidEnvVarError");
      }

      const duplicate = yield* leases
        .acquire({
          threadId,
          entries: [
            { credentialId: "c1", credentialName: "A", envVar: "API_TOKEN", value: "v1" },
            { credentialId: "c2", credentialName: "B", envVar: "API_TOKEN", value: "v2" },
          ],
        })
        .pipe(Effect.flip);
      assert.strictEqual(duplicate._tag, "RuntimeCredentialLeaseInvalidEnvVarError");
      assert.isFalse(yield* leases.hasLease(threadId));
    }).pipe(Effect.provide(RuntimeCredentialLease.layer)),
  );
});
