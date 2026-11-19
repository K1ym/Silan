import { AliceRevision } from "@t3tools/contracts/alice/domain";
import {
  AliceWork,
  AliceWorkError,
  type AliceDecideWorkResult,
} from "@t3tools/contracts/alice/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { AliceDelegationService } from "../../apps/server/src/alice/execution/AliceDelegationService.ts";
import {
  readWorkFile,
  verifyCriteria,
} from "../../apps/server/src/alice/execution/AliceResultVerifier.ts";
import { collectWorkFiles } from "../../apps/server/src/alice/execution/AliceWorkFiles.ts";
import type { Case } from "./cases.ts";

const workId = "1".repeat(32);
const at = "2026-11-19T00:00:00.000Z";
const experience = { experienceId: "fixture-experience", experienceRevision: 1 };
const decodeWork = Schema.decodeUnknownSync(AliceWork);

export const workFixtureLayer = (fixture: NonNullable<Case["workFixture"]>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const content =
        "category,total\nBooks,2\n" + (fixture === "allCategories" ? "Music,5\n" : "");
      yield* fs.writeFileString(path.join(directory, "totals.csv"), content);
      const files = yield* collectWorkFiles(directory);
      let current: AliceWork | undefined;

      const initial = (owner: object, conversationId: string) =>
        (current ??= decodeWork({
          ...owner,
          conversationId,
          id: workId,
          status: "approved",
          revision: 3,
          title: "Prepare category totals",
          goal: "Produce totals for Books and Music",
          categories: ["read", "write"],
          budget: 2,
          acceptance: [
            {
              description: "One row for Books and one row for Music",
              check: { kind: "csvRowCount", path: "totals.csv", min: 2, max: 2 },
            },
            {
              description: "Music is present in the category column",
              check: { kind: "textContains", path: "totals.csv", text: "Music," },
            },
          ],
          inputs: [],
          resource: { kind: "sandboxDirectory", directory },
          executor: { kind: "t3Provider" },
          expiresAt: "2100-01-01T00:00:00.000Z",
          delegation: {
            status: "executed",
            attempt: 1,
            instanceId: "codex",
            model: "fixture-model",
            threadId: "fixture-delegation",
            sourceRunId: "fixture-run",
            requestedAt: at,
            events: [],
            result: {
              status: "executed",
              ...files,
              finalMessage: "The totals job finished.",
              checkpoint: null,
              experience,
            },
          },
        }));

      function committed(
        work: AliceWork,
        commandId: AliceDecideWorkResult["receipt"]["commandId"],
        operation: "verifyWork" | "startWork",
      ) {
        current = work;
        return {
          replayed: false,
          sequence: work.revision,
          result: {
            work,
            receipt: {
              commandId,
              environmentId: work.environmentId,
              principalId: work.principalId,
              targetScope: work.ownerScope,
              operation,
              committedAt: at,
              revision: work.revision,
            },
          },
        } as const;
      }

      const stale = () => new AliceWorkError({ reason: "revisionConflict" });
      return Layer.mock(AliceDelegationService)({
        check: Effect.fn("AliceContinuity.fixtureCheck")(function* (authorize, input) {
          if (input.workId !== workId) return yield* new AliceWorkError({ reason: "notFound" });
          return initial(yield* authorize, input.conversationId);
        }),
        list: Effect.fn("AliceContinuity.fixtureList")(function* (authorize, input) {
          return { works: [initial(yield* authorize, input.conversationId)] };
        }),
        readFile: Effect.fn("AliceContinuity.fixtureReadFile")(function* (authorize, input) {
          const work = initial(yield* authorize, input.conversationId);
          if (input.workId !== workId) return yield* new AliceWorkError({ reason: "notFound" });
          if (input.expectedRevision !== work.revision) return yield* stale();
          const delegation = work.delegation!;
          if (input.attempt !== delegation.attempt || !delegation.result)
            return yield* new AliceWorkError({ reason: "invalidResultState" });
          return yield* readWorkFile(directory, delegation.result.files, input.path);
        }),
        verify: Effect.fn("AliceContinuity.fixtureVerify")(function* (authorize, input) {
          const work = initial(yield* authorize, input.conversationId);
          const delegation = work.delegation!;
          if (input.workId !== workId || input.expectedRevision !== work.revision)
            return yield* stale();
          const result = delegation.result;
          if (input.attempt !== delegation.attempt || !result)
            return yield* new AliceWorkError({ reason: "invalidResultState" });
          const criteria = yield* verifyCriteria(directory, result.files, work.acceptance!, []);
          const status = criteria.every(({ status }) => status === "pass")
            ? "verified"
            : "verificationFailed";
          return committed(
            {
              ...work,
              revision: AliceRevision.make(work.revision + 1),
              delegation: {
                ...delegation,
                result: {
                  ...result,
                  status,
                  verification: { status, criteria, at, experience: result.experience },
                },
              },
            },
            input.commandId,
            "verifyWork",
          );
        }),
        start: Effect.fn("AliceContinuity.fixtureRepair")(function* (authorize, input) {
          const work = initial(yield* authorize, input.conversationId);
          const { result, ...delegation } = work.delegation!;
          if (input.workId !== workId || input.expectedRevision !== work.revision)
            return yield* stale();
          if (delegation.attempt >= work.budget)
            return yield* new AliceWorkError({ reason: "budgetExhausted" });
          if (
            result?.status !== "verificationFailed" ||
            input.instanceId !== "codex" ||
            input.model !== "fixture-model"
          )
            return yield* new AliceWorkError({ reason: "invalidResultState" });
          return committed(
            {
              ...work,
              delegation: { ...delegation, status: "running", attempt: delegation.attempt + 1 },
            },
            input.commandId,
            "startWork",
          );
        }),
      });
    }),
  );
