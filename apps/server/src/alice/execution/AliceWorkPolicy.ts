import type { AliceMcpOperation } from "@t3tools/contracts/alice/mcp";
import type { AliceModelToolCall } from "@t3tools/contracts/alice/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import type { CommandId } from "@t3tools/contracts";
import {
  AliceRevision,
  type AlicePinnedNoteReference,
  type AliceRunId,
} from "@t3tools/contracts/alice/domain";
import {
  ALICE_MATERIAL_MAX_BYTES,
  type AliceAccessDeniedError,
} from "@t3tools/contracts/alice/protocol";
import {
  AliceWork,
  AliceWorkError,
  AliceWorkGrant,
  AliceWorkId,
  AliceWorkParameters,
  AliceWorkProposal,
  type AliceDecideWorkInput,
  type AliceListWorkInput,
  type AliceWorkCategory,
} from "@t3tools/contracts/alice/work";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../../config.ts";
import { AliceRunStore, type AliceMaterial } from "../foundation/AliceRunStore.ts";
import { AliceStore, type AliceOwner } from "../foundation/AliceStore.ts";
import { AliceMatters } from "../memory/AliceMatters.ts";
import { AliceNotes } from "../workspace/AliceNotes.ts";
import { canonicalWorkPath } from "./AliceWorkFiles.ts";

const workJson = Schema.fromJsonString(AliceWork);
const encodeWork = Schema.encodeSync(workJson);
const decodeWork = Schema.decodeSync(workJson);
const decodeProposal = Schema.decodeUnknownEffect(AliceWorkProposal, { onExcessProperty: "error" });
const decodeGrant = Schema.decodeUnknownEffect(AliceWorkGrant, { onExcessProperty: "error" });
const encodeParameters = Schema.encodeUnknownEffect(Schema.fromJsonString(AliceWorkParameters), {
  onExcessProperty: "error",
});
const encoder = new TextEncoder();
const listLimit = 32;
const sandboxLocation = "alice/work";

type Authorize = Effect.Effect<AliceOwner, AliceAccessDeniedError>;
type WorkRow = {
  readonly json: string;
  readonly sourceRunId: AliceRunId;
  readonly approvedHash: string | null;
  readonly sandboxIdentity: string | null;
  readonly budgetUsed: number;
};

type WorkAction = {
  readonly workId: AliceWorkId;
  readonly category: AliceWorkCategory;
  readonly directory: string;
  readonly parameters: AliceWorkParameters;
  readonly budget: number;
};

const fail = (reason: AliceWorkError["reason"]) => new AliceWorkError({ reason });
const sandboxError = () => fail("sandboxUnavailable");
const scopeError = () => fail("invalidScope");
const sqlError = () => Effect.fail(fail("failed"));
const nextRevision = (work: AliceWork) => AliceRevision.make(work.revision + 1);

export function workParameters({
  title,
  goal,
  inputs,
  acceptance,
  mcpOperation,
}: AliceWork): AliceWorkParameters {
  return {
    title,
    goal,
    inputs,
    ...(acceptance === undefined ? {} : { acceptance }),
    ...(mcpOperation === undefined ? {} : { mcpOperation }),
  };
}

function visibleWork(work: AliceWork, now: number): AliceWork {
  return (work.status === "proposed" || work.status === "approved") &&
    Date.parse(work.expiresAt) <= now
    ? { ...work, status: "expired" }
    : work;
}

function lookupInput(materials: ReadonlyArray<AliceMaterial>, id: string) {
  return materials.find(
    (material) =>
      material.materialId === id &&
      encoder.encode(material.text).length <= ALICE_MATERIAL_MAX_BYTES,
  );
}

const make = Effect.gen(function* () {
  const store = yield* AliceStore;
  const runs = yield* AliceRunStore;
  const notes = yield* AliceNotes;
  const matters = yield* AliceMatters;
  const sql = yield* SqlClient.SqlClient;
  const hash = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
  const issuedGrants = new WeakSet<AliceWorkGrant>();
  const issue = (grant: AliceWorkGrant) => {
    Object.freeze(grant.resource);
    Object.freeze(grant);
    issuedGrants.add(grant);
    return grant;
  };

  const exportPinnedNote = Effect.fn("AliceWorkPolicy.exportPinnedNote")(function* (
    owner: AliceOwner,
    reference: AlicePinnedNoteReference,
  ) {
    const result = yield* notes
      .exportMarkdown(Effect.succeed(owner), {
        objectId: reference.objectId,
        ...(reference.blockIds ? { blockIds: reference.blockIds } : {}),
        expectedRevision: reference.revision,
        limitBytes: 8192,
      })
      .pipe(Effect.mapError(() => fail("invalidInputs")));
    if (result.nextCursor) return yield* fail("invalidInputs");
    return {
      name: result.title,
      text: result.markdown,
      digest: yield* hash.digestHex(Digest.sha256, encoder.encode(result.markdown)),
    };
  });

  const hashParameters = Effect.fn("AliceWorkPolicy.hashParameters")(function* (
    parameters: AliceWorkParameters,
  ) {
    const encoded = yield* encodeParameters(parameters).pipe(
      Effect.mapError(() => fail("parametersChanged")),
    );
    return yield* hash.digestHex(Digest.sha256, encoder.encode(encoded));
  });

  const readOwned = Effect.fn("AliceWorkPolicy.readOwned")(function* (
    owner: AliceOwner,
    id: AliceWorkId,
  ) {
    const [row] = yield* sql<WorkRow>`
      SELECT work_json AS json, source_run_id AS sourceRunId,
        approved_parameter_hash AS approvedHash, sandbox_identity AS sandboxIdentity,
        budget_used AS budgetUsed
      FROM alice_work
      WHERE id = ${id} AND environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope} AND principal_id = ${owner.principalId}
    `;
    if (!row) return yield* fail("notFound");
    return { ...row, work: decodeWork(row.json) };
  });

  const list = Effect.fn("AliceWorkPolicy.list")(
    function* (authorize: Authorize, { conversationId }: AliceListWorkInput) {
      const owner = yield* authorize;
      yield* store.readConversation(owner, conversationId);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const rows = yield* sql<{ readonly json: string }>`
      SELECT work_json AS json FROM alice_work
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND principal_id = ${owner.principalId} AND conversation_id = ${conversationId}
      ORDER BY (status IN ('proposed', 'approved') AND expires_at_ms > ${now}) DESC, rowid DESC
      LIMIT ${listLimit}
    `;
      return { works: rows.map(({ json }) => visibleWork(decodeWork(json), now)) };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const get = Effect.fn("AliceWorkPolicy.get")(
    function* (authorize: Authorize, input: AliceListWorkInput & { readonly workId: AliceWorkId }) {
      const owner = yield* authorize;
      const row = yield* readOwned(owner, input.workId);
      if (row.work.conversationId !== input.conversationId) return yield* fail("notFound");
      return { ...row, work: visibleWork(row.work, DateTime.toEpochMillis(yield* DateTime.now)) };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const propose = Effect.fn("AliceWorkPolicy.propose")(function* (
    authorize: Authorize,
    source: AliceListWorkInput & { readonly id: AliceRunId },
    commandId: CommandId,
    params: AliceWorkProposal,
  ) {
    const decoded = yield* decodeProposal(params).pipe(Effect.mapError(scopeError));
    if (
      decoded.mcpOperation &&
      (decoded.budget !== 1 ||
        decoded.categories.length !== 1 ||
        decoded.categories[0] !== "write" ||
        decoded.acceptance ||
        decoded.materialIds?.length ||
        decoded.includePinnedNote ||
        decoded.matterId)
    )
      return yield* scopeError();
    const acceptance: Array<NonNullable<AliceWorkProposal["acceptance"]>[number]> = [];
    for (const criterion of decoded.acceptance ?? []) {
      if (!criterion.check) {
        acceptance.push(criterion);
        continue;
      }
      const path = canonicalWorkPath(criterion.check.path);
      if (!path) return yield* scopeError();
      acceptance.push({ ...criterion, check: { ...criterion.check, path } });
    }
    if (decoded.acceptance && !decoded.categories.includes("read")) return yield* scopeError();
    const proposal = decoded.acceptance ? { ...decoded, acceptance } : decoded;
    return yield* store.commitWork(
      authorize,
      "proposeWork",
      commandId,
      [source.id, source.conversationId, proposal],
      Effect.fn("AliceWorkPolicy.insertProposal")(function* (owner, now) {
        const conversation = yield* store.readConversation(owner, source.conversationId);
        if (conversation.lifecycle !== "active") return yield* fail("denied");
        if (proposal.matterId && !(yield* matters.isActive(owner, proposal.matterId))) {
          return yield* fail("invalidScope");
        }
        const [count] = yield* sql<{ readonly active: number }>`
          SELECT COUNT(*) AS active FROM alice_work
          WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            AND principal_id = ${owner.principalId} AND conversation_id = ${source.conversationId}
            AND status IN ('proposed', 'approved') AND expires_at_ms > ${Date.parse(now)}
        `;
        if (count && count.active >= listLimit) return yield* fail("proposalLimit");

        const sourceRun = yield* runs.get(source.id);
        if (
          !sourceRun ||
          sourceRun.environmentId !== owner.environmentId ||
          sourceRun.ownerScope !== owner.ownerScope ||
          sourceRun.conversationId !== source.conversationId
        )
          return yield* fail("denied");
        const materialIds = proposal.materialIds ?? [];
        const materials =
          materialIds.length === 0
            ? []
            : yield* runs
                .materials(source.id, true)
                .pipe(Effect.mapError(() => fail("invalidInputs")));
        const inputs: Array<AliceWork["inputs"][number]> = [];
        for (const materialId of materialIds) {
          const material = lookupInput(materials, materialId);
          if (!material) return yield* fail("invalidInputs");
          inputs.push({
            source: {
              kind: "material",
              materialId,
              revision: AliceRevision.make(material.revision),
            },
            name: material.name,
            digest: material.digest,
            file: `inputs/${inputs.length + 1}.txt`,
          });
        }
        if (proposal.includePinnedNote) {
          const steering = yield* runs.steering(sourceRun.id, "completed");
          const messages = [
            ...steering.toReversed().map(({ inputMessageId }) => inputMessageId),
            sourceRun.inputMessageId,
          ];
          const references = yield* Effect.forEach(messages, (id) =>
            store.readRunInput(sourceRun, id),
          );
          const reference = references.find((turn) => turn?.noteReference)?.noteReference;
          if (!reference) return yield* fail("invalidInputs");
          const note = yield* exportPinnedNote(owner, reference);
          inputs.push({
            source: reference,
            name: note.name,
            digest: note.digest,
            file: `inputs/${inputs.length + 1}.md`,
          });
        }
        const id = AliceWorkId.make((yield* random.uuidV4()).replaceAll("-", ""));
        const expiresAt = Date.parse(now) + proposal.expiresInMinutes * 60_000;
        const work: AliceWork = {
          ...owner,
          id,
          conversationId: conversation.id,
          ...(proposal.matterId === undefined ? {} : { matterId: proposal.matterId }),
          title: proposal.title,
          goal: proposal.goal,
          categories: proposal.categories,
          budget: proposal.budget,
          inputs,
          ...(proposal.acceptance === undefined ? {} : { acceptance: proposal.acceptance }),
          executor: { kind: proposal.mcpOperation ? "aliceMcp" : "t3Provider" },
          ...(proposal.mcpOperation ? { mcpOperation: proposal.mcpOperation } : {}),
          resource: { kind: "sandboxDirectory", directory: sandboxLocation },
          expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)),
          status: "proposed",
          revision: AliceRevision.make(1),
        };
        yield* sql`
          INSERT INTO alice_work
            (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
            expires_at_ms, status, work_json)
          VALUES (${work.id}, ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId},
            ${work.conversationId}, ${source.id}, ${expiresAt}, ${work.status}, ${encodeWork(work)})
        `;
        return { work };
      }),
    );
  });

  const sandboxBase = Effect.fn("AliceWorkPolicy.sandboxBase")(function* (create: boolean) {
    if (!config || !fs || !path) return yield* sandboxError();
    let directory = yield* fs.realPath(config.baseDir);
    for (const segment of sandboxLocation.split("/")) {
      directory = path.join(directory, segment);
      if (create) yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      const stat = yield* fs.lstat(directory);
      if (stat.type !== "Directory" || (yield* fs.realPath(directory)) !== directory) {
        return yield* sandboxError();
      }
    }
    return { fs, path, directory };
  }, Effect.mapError(sandboxError));

  const identity = (info: FileSystem.File.Info) =>
    Option.map(info.ino, (ino) => `${info.dev}:${ino}`);

  const decide = Effect.fn("AliceWorkPolicy.decide")(function* (
    authorize: Authorize,
    input: AliceDecideWorkInput,
    approve: boolean,
  ) {
    let provisioned: string | undefined;
    return yield* store
      .commitWork(
        authorize,
        approve ? "approveWork" : "revokeWork",
        input.commandId,
        [input.conversationId, input.workId, input.expectedRevision],
        Effect.fn("AliceWorkPolicy.applyDecision")(function* (owner, now) {
          const { work, sourceRunId } = yield* readOwned(owner, input.workId);
          if (work.conversationId !== input.conversationId) return yield* fail("notFound");
          if (work.revision !== input.expectedRevision) return yield* fail("revisionConflict");
          const conversation = yield* store.readConversation(owner, input.conversationId);
          const status = visibleWork(work, Date.parse(now)).status;
          if (status === "expired") return yield* fail("expired");

          let next: AliceWork = { ...work, status: "revoked", revision: nextRevision(work) };
          let approvedHash = null;
          let rootIdentity = null;
          if (approve) {
            if (status !== "proposed" || conversation.lifecycle !== "active")
              return yield* fail("denied");
            const materials = !work.inputs.some(({ source }) => source.kind === "material")
              ? []
              : yield* runs
                  .materials(sourceRunId, true)
                  .pipe(Effect.mapError(() => fail("invalidInputs")));
            const root = yield* sandboxBase(true);
            const directory = yield* root.fs
              .makeTempDirectory({
                directory: root.directory,
                prefix: work.id + "-",
              })
              .pipe(Effect.mapError(sandboxError));
            provisioned = directory;
            rootIdentity = Option.getOrUndefined(
              identity(yield* root.fs.lstat(directory).pipe(Effect.mapError(sandboxError))),
            );
            if (!rootIdentity) return yield* sandboxError();
            if (work.inputs.length > 0) {
              yield* Effect.gen(function* () {
                const inputsDir = root.path.join(directory, "inputs");
                yield* root.fs.makeDirectory(inputsDir, { mode: 0o700 });
                for (const input of work.inputs) {
                  const { source } = input;
                  const snapshot =
                    source.kind === "note"
                      ? yield* exportPinnedNote(owner, source)
                      : lookupInput(materials, source.materialId);
                  if (
                    !snapshot ||
                    input.digest !== snapshot.digest ||
                    ("revision" in snapshot && source.revision !== snapshot.revision)
                  )
                    return yield* fail("invalidInputs");
                  yield* root.fs.writeFileString(
                    root.path.join(directory, input.file),
                    snapshot.text,
                    {
                      flag: "wx",
                      mode: 0o400,
                    },
                  );
                }
              }).pipe(Effect.catchTags({ PlatformError: () => Effect.fail(sandboxError()) }));
            }
            approvedHash = yield* hashParameters(workParameters(work));
            if (Date.parse(work.expiresAt) <= DateTime.toEpochMillis(yield* DateTime.now)) {
              return yield* fail("expired");
            }
            next = { ...next, status: "approved", resource: { ...work.resource, directory } };
          } else if (status !== "proposed" && status !== "approved") {
            return yield* fail("denied");
          }
          yield* sql`
          UPDATE alice_work SET status = ${next.status}, work_json = ${encodeWork(next)},
            approved_parameter_hash = ${approvedHash}, sandbox_identity = ${rootIdentity}
          WHERE id = ${next.id}
        `;
          if (!approve) yield* sql`DELETE FROM alice_work_claims WHERE work_id = ${next.id}`;
          return { work: next };
        }),
      )
      .pipe(
        Effect.onError(() =>
          fs && provisioned
            ? fs.remove(provisioned, { recursive: true, force: true }).pipe(Effect.ignore)
            : Effect.void,
        ),
        Effect.uninterruptible,
      );
  });

  const canonicalDirectory = Effect.fn("AliceWorkPolicy.canonicalDirectory")(function* (
    directory: string,
    parent: string,
  ) {
    if (!fs || !path || !path.isAbsolute(directory) || directory.split(/[/\\]/u).includes(".."))
      return yield* scopeError();
    const relative = path.relative(parent, directory);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      return yield* scopeError();
    }
    const canonical = yield* fs.realPath(directory).pipe(Effect.mapError(scopeError));
    if (canonical !== path.normalize(directory)) return yield* scopeError();
    const stat = yield* fs.lstat(canonical).pipe(Effect.mapError(scopeError));
    if (stat.type !== "Directory") return yield* scopeError();
    return { directory: canonical, identity: Option.getOrUndefined(identity(stat)) };
  });

  const readApproval = Effect.fn("AliceWorkPolicy.readApproval")(function* (
    owner: AliceOwner,
    workId: AliceWorkId,
    allowExpired = false,
  ) {
    const row = yield* readOwned(owner, workId);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const { work } = row;
    const status = allowExpired ? work.status : visibleWork(work, now).status;
    if (status === "expired") return yield* fail("expired");
    if (status !== "approved" || !row.approvedHash || !row.sandboxIdentity) {
      return yield* fail("notApproved");
    }
    const conversation = yield* store.readConversation(owner, work.conversationId);
    if (conversation.lifecycle !== "active") return yield* fail("denied");
    return { ...row, approvedHash: row.approvedHash, now };
  });

  const assertLive = Effect.fn("AliceWorkPolicy.assertLive")(function* (
    owner: AliceOwner,
    workId: AliceWorkId,
    allowExpired = false,
  ) {
    const row = yield* readApproval(owner, workId, allowExpired);
    const base = yield* sandboxBase(false);
    const root = yield* canonicalDirectory(row.work.resource.directory, base.directory);
    if (
      base.path.dirname(root.directory) !== base.directory ||
      root.identity !== row.sandboxIdentity
    )
      return yield* scopeError();
    return row;
  });

  const grant = Effect.fn("AliceWorkPolicy.grant")(
    function* (authorize: Authorize, workId: AliceWorkId, category: AliceWorkCategory) {
      const owner = yield* authorize;
      const { work, approvedHash } = yield* assertLive(owner, workId);
      if (!work.categories.includes(category)) return yield* scopeError();
      return issue({
        environmentId: owner.environmentId,
        principalId: owner.principalId,
        workId,
        category,
        resource: work.resource,
        budget: work.budget,
        expiresAt: work.expiresAt,
        approvedParameterHash: approvedHash,
        revision: work.revision,
      });
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const checkNarrowing = Effect.fn("AliceWorkPolicy.checkNarrowing")(function* (
    parent: AliceWorkGrant,
    child: Pick<AliceWorkGrant, "category" | "resource" | "budget" | "expiresAt">,
  ) {
    const next = yield* decodeGrant({
      ...parent,
      category: child.category,
      resource: child.resource,
      budget: child.budget,
      expiresAt: child.expiresAt,
    }).pipe(Effect.mapError(scopeError));
    if (
      next.category !== parent.category ||
      next.budget > parent.budget ||
      Date.parse(next.expiresAt) > Date.parse(parent.expiresAt)
    )
      return yield* scopeError();
    const resource = yield* canonicalDirectory(next.resource.directory, parent.resource.directory);
    return { ...next, resource: { ...next.resource, directory: resource.directory } };
  });

  const narrow = Effect.fn("AliceWorkPolicy.narrow")(function* (
    parent: AliceWorkGrant,
    child: Pick<AliceWorkGrant, "category" | "resource" | "budget" | "expiresAt">,
  ) {
    if (!issuedGrants.has(parent)) return yield* fail("denied");
    return issue(yield* checkNarrowing(parent, child));
  });

  const check = Effect.fn("AliceWorkPolicy.check")(
    function* (authorize: Authorize, approval: AliceWorkGrant, action: WorkAction) {
      const owner = yield* authorize;
      const { work, approvedHash, budgetUsed } = yield* assertLive(owner, action.workId);
      if (
        !issuedGrants.has(approval) ||
        approval.environmentId !== owner.environmentId ||
        approval.principalId !== owner.principalId ||
        approval.workId !== action.workId ||
        approval.category !== action.category ||
        !work.categories.includes(action.category)
      )
        return yield* fail("denied");
      if (approval.revision !== work.revision) return yield* fail("revisionConflict");
      if (
        approval.approvedParameterHash !== approvedHash ||
        (yield* hashParameters(action.parameters)) !== approvedHash
      )
        return yield* fail("parametersChanged");

      const bounded = yield* checkNarrowing(
        {
          ...approval,
          resource: work.resource,
          budget: work.budget,
          expiresAt: work.expiresAt,
        },
        approval,
      );
      const { directory } = yield* canonicalDirectory(action.directory, bounded.resource.directory);
      const expiresAt = Date.parse(bounded.expiresAt);
      if (expiresAt <= DateTime.toEpochMillis(yield* DateTime.now)) return yield* fail("expired");
      if (
        !Number.isSafeInteger(action.budget) ||
        action.budget <= 0 ||
        budgetUsed + action.budget > bounded.budget
      )
        return yield* fail("budgetExhausted");
      return { work, directory, expiresAt };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const claim = Effect.fn("AliceWorkPolicy.claim")(
    (authorize: Authorize, approval: AliceWorkGrant, action: WorkAction) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const checked = yield* check(authorize, approval, action);
          const id = yield* random.uuidV4();
          yield* sql`
      UPDATE alice_work SET budget_used = budget_used + ${action.budget} WHERE id = ${action.workId}
    `;
          yield* sql`
      INSERT INTO alice_work_claims (id, work_id, revision, expires_at_ms, directory)
      VALUES (${id}, ${action.workId}, ${checked.work.revision}, ${checked.expiresAt}, ${checked.directory})
    `;
          return {
            id,
            directory: checked.directory,
            expiresAt: checked.expiresAt,
            parameters: workParameters(checked.work),
          };
        }),
      ),
    Effect.catchTags({ SqlError: sqlError }),
  );

  const readClaim = Effect.fn("AliceWorkPolicy.readClaim")(function* (
    work: AliceWork,
    claimId: string,
  ) {
    const [claim] = yield* sql<{
      readonly directory: string;
      readonly expiresAt: number;
      readonly revision: number;
    }>`
      SELECT directory, expires_at_ms AS expiresAt, revision FROM alice_work_claims
      WHERE id = ${claimId} AND work_id = ${work.id}
    `;
    if (!claim || claim.revision !== work.revision) return yield* fail("denied");
    const now = yield* DateTime.now;
    if (claim.expiresAt <= DateTime.toEpochMillis(now)) return yield* fail("expired");
    return { ...claim, now };
  });

  const withClaim = Effect.fn("AliceWorkPolicy.withClaim")(function* <A, E, R>(
    authorize: Authorize,
    workId: AliceWorkId,
    claimId: string,
    persist: (work: AliceWork, now: DateTime.Utc, owner: AliceOwner) => Effect.Effect<A, E, R>,
  ) {
    const owner = yield* authorize;
    const approved = yield* assertLive(owner, workId);
    const claim = yield* readClaim(approved.work, claimId);
    yield* canonicalDirectory(claim.directory, approved.work.resource.directory);

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const owner = yield* authorize;
        const current = yield* readApproval(owner, workId);
        const live = yield* readClaim(current.work, claimId);
        if (
          current.work.revision !== approved.work.revision ||
          current.sandboxIdentity !== approved.sandboxIdentity ||
          live.directory !== claim.directory
        ) {
          return yield* fail("denied");
        }
        return yield* persist(current.work, live.now, owner);
      }),
    );
  });

  const releaseClaim = Effect.fn("AliceWorkPolicy.releaseClaim")(
    (workId: AliceWorkId, claimId: string) =>
      sql`DELETE FROM alice_work_claims WHERE work_id = ${workId} AND id = ${claimId}`,
  );

  const resultDirectory = Effect.fn("AliceWorkPolicy.resultDirectory")(function* (
    owner: AliceOwner,
    workId: AliceWorkId,
    directory: string,
    userAcceptance = false,
  ) {
    const { work, approvedHash } = yield* assertLive(owner, workId, userAcceptance);
    if (!work.categories.includes("read")) return yield* scopeError();
    if ((yield* hashParameters(workParameters(work))) !== approvedHash)
      return yield* fail("parametersChanged");
    const canonical = yield* canonicalDirectory(directory, work.resource.directory);
    if (path?.dirname(canonical.directory) !== work.resource.directory) return yield* scopeError();
    return canonical.directory;
  });

  const advanceResult = Effect.fn("AliceWorkPolicy.advanceResult")(function* (
    work: AliceWork,
    status: "approved" | "completed",
  ) {
    const next = { ...work, status, revision: nextRevision(work) };
    yield* sql`
      UPDATE alice_work SET status = ${next.status}, work_json = ${encodeWork(next)}
      WHERE id = ${work.id}
    `;
    return next;
  });

  const commitResult = Effect.fn("AliceWorkPolicy.commitResult")(
    <A, E, R>(
      authorize: Authorize,
      workId: AliceWorkId,
      claimId: string,
      persist: Effect.Effect<A, E, R>,
    ) =>
      withClaim(
        authorize,
        workId,
        claimId,
        Effect.fn("AliceWorkPolicy.finishClaim")(function* (work, now, owner) {
          const result = yield* persist;
          const completed = yield* advanceResult(work, work.acceptance ? "approved" : "completed");
          yield* sql`DELETE FROM alice_work_claims WHERE work_id = ${workId}`;
          const sequence = yield* store.nextScopeEventSequence(owner, DateTime.formatIso(now));
          return { result, work: completed, sequence };
        }),
      ),
  );

  const approvedMcp = Effect.fn("AliceWorkPolicy.approvedMcp")(function* (
    authorize: Authorize,
    input: AliceListWorkInput,
  ) {
    const owner = yield* authorize;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const rows = yield* sql<{ json: string }>`
      SELECT work_json AS json FROM alice_work
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND principal_id = ${owner.principalId} AND conversation_id = ${input.conversationId}
        AND status = 'approved' AND expires_at_ms > ${now} AND budget_used = 0
        AND json_extract(work_json, '$.executor.kind') = 'aliceMcp'
      ORDER BY rowid
    `.pipe(Effect.catchTags({ SqlError: sqlError }));
    return rows.flatMap(({ json }) => {
      const work = decodeWork(json);
      return work.mcpOperation ? [{ work, operation: work.mcpOperation }] : [];
    });
  });

  const claimMcp = Effect.fn("AliceWorkPolicy.claimMcp")(function* (
    authorize: Authorize,
    input: AliceListWorkInput,
    call: Pick<AliceModelToolCall, "toolName" | "arguments">,
  ) {
    const matches = ({ operation }: { operation: AliceMcpOperation }) =>
      operation.tool === call.toolName &&
      stableStringify(operation.arguments) === stableStringify(call.arguments);
    const approval = (yield* approvedMcp(authorize, input)).find(matches);
    if (!approval) return yield* fail("notApproved");
    const { work } = approval;
    const grantForWrite = yield* grant(authorize, work.id, "write");
    const claimed = yield* claim(authorize, grantForWrite, {
      workId: work.id,
      category: "write",
      directory: work.resource.directory,
      parameters: workParameters(work),
      budget: 1,
    });
    return { workId: work.id, claimId: claimed.id };
  });

  return {
    list,
    get,
    approvedMcp,
    claimMcp,
    propose,
    decide,
    grant,
    narrow,
    check,
    claim,
    withClaim,
    releaseClaim,
    commitResult,
    resultDirectory,
    readApproval,
    advanceResult,
  };
});

export class AliceWorkPolicy extends Context.Service<
  AliceWorkPolicy,
  Effect.Success<typeof make>
>()("t3/alice/execution/AliceWorkPolicy") {}

export const layer = Layer.effect(AliceWorkPolicy, make);
