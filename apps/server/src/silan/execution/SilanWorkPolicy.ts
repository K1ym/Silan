import type {
  SilanCredentialApprovalDisclosure,
  SilanCredentialBinding,
} from "@t3tools/contracts/silan/credentials";
import type { SilanMcpOperation } from "@t3tools/contracts/silan/mcp";
import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import {
  type CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  isBotExecutionProviderReady,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanPinnedNoteReference,
  type SilanRunId,
  type SilanSpaceId,
  type SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MATERIAL_MAX_BYTES,
  type SilanAccessDeniedError,
} from "@t3tools/contracts/silan/protocol";
import {
  SilanWork,
  SilanWorkError,
  SilanWorkGrant,
  SilanWorkId,
  SilanWorkParameters,
  SilanWorkProposal,
  type SilanDecideWorkInput,
  type SilanListWorkInput,
  type SilanWorkApproval,
  type SilanWorkCategory,
} from "@t3tools/contracts/silan/work";
import {
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  type SilanDelegationSettings,
} from "@t3tools/contracts/settings";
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
import { isAllowedRuntimeCredentialEnvVar } from "../../secrets/RuntimeCredentialLease.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { SilanBotService } from "./SilanBotService.ts";
import { evaluateSelfApproval, executorAllowed } from "./SilanDelegationScope.ts";
import { SilanCredentials } from "../foundation/SilanCredentials.ts";
import { SilanRunStore, type SilanMaterial } from "../foundation/SilanRunStore.ts";
import { SilanSpaces } from "../foundation/SilanSpaces.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import {
  SilanMemoryStore,
  type SilanGrantMemoriesToBotResult,
} from "../memory/SilanMemoryStore.ts";
import { SilanNotes } from "../workspace/SilanNotes.ts";
import { canonicalWorkPath } from "./SilanWorkFiles.ts";

const workJson = Schema.fromJsonString(SilanWork);
const encodeWork = Schema.encodeSync(workJson);
const decodeWork = Schema.decodeSync(workJson);
const decodeProposal = Schema.decodeUnknownEffect(SilanWorkProposal, { onExcessProperty: "error" });
const decodeGrant = Schema.decodeUnknownEffect(SilanWorkGrant, { onExcessProperty: "error" });
const encodeParameters = Schema.encodeUnknownEffect(Schema.fromJsonString(SilanWorkParameters), {
  onExcessProperty: "error",
});
const encoder = new TextEncoder();
const listLimit = 32;
const sandboxLocation = "silan/work";

type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
type ConversationWorkScope = { readonly conversationId: SilanConversationId };
type WorkRow = {
  readonly json: string;
  readonly sourceRunId: SilanRunId;
  readonly approvedHash: string | null;
  readonly sandboxIdentity: string | null;
  readonly budgetUsed: number;
};

type WorkAction = {
  readonly workId: SilanWorkId;
  readonly category: SilanWorkCategory;
  readonly directory: string;
  readonly parameters: SilanWorkParameters;
  readonly budget: number;
};

export const scopeSnapshot = (settings: SilanDelegationSettings): SilanWorkApproval["scope"] => ({
  approval: settings.approval,
  ...(settings.executors !== undefined && settings.executors.length > 0
    ? { executors: settings.executors }
    : {}),
  askBefore: settings.askBefore,
  maxAttempts: settings.maxAttempts,
  maxMinutes: settings.maxMinutes,
  maxConcurrent: settings.maxConcurrent,
});

const fail = (reason: SilanWorkError["reason"]) => new SilanWorkError({ reason });
const sandboxError = () => fail("sandboxUnavailable");
const scopeError = () => fail("invalidScope");
const sqlError = () => Effect.fail(fail("failed"));
const nextRevision = (work: SilanWork) => SilanRevision.make(work.revision + 1);

export function workParameters({
  title,
  goal,
  inputs,
  botId,
  spaceId,
  mountId,
  projectId,
  acceptance,
  mcpOperation,
  credentialBindings,
}: SilanWork): SilanWorkParameters {
  return {
    title,
    goal,
    inputs,
    ...(botId === undefined ? {} : { botId }),
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(mountId === undefined ? {} : { mountId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(acceptance === undefined ? {} : { acceptance }),
    ...(mcpOperation === undefined ? {} : { mcpOperation }),
    ...(credentialBindings === undefined || credentialBindings.length === 0
      ? {}
      : { credentialBindings }),
  };
}

function visibleWork(work: SilanWork, now: number): SilanWork {
  return (work.status === "proposed" || work.status === "approved") &&
    Date.parse(work.expiresAt) <= now
    ? { ...work, status: "expired" }
    : work;
}

function lookupInput(materials: ReadonlyArray<SilanMaterial>, id: string) {
  return materials.find(
    (material) =>
      material.materialId === id &&
      encoder.encode(material.text).length <= SILAN_MATERIAL_MAX_BYTES,
  );
}

const make = Effect.gen(function* () {
  const store = yield* SilanStore;
  const runs = yield* SilanRunStore;
  const notes = yield* SilanNotes;
  const sql = yield* SqlClient.SqlClient;
  const hash = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
  const settingsService = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const execution = Option.getOrUndefined(
    yield* Effect.serviceOption(SilanExecutionPort.SilanExecutionPort),
  );
  const bots = Option.getOrUndefined(yield* Effect.serviceOption(SilanBotService));
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SilanSpaces));
  const credentials = Option.getOrUndefined(yield* Effect.serviceOption(SilanCredentials));
  const unifiedMemory = Option.getOrUndefined(yield* Effect.serviceOption(SilanMemoryStore));

  const validateWorkCredentialBindings = Effect.fn("SilanWorkPolicy.validateCredentialBindings")(
    function* (
      owner: SilanOwner,
      input: {
        readonly spaceId: SilanSpaceId | null;
        readonly workId: SilanWorkId;
        readonly workTitle: string;
        readonly botId: SilanWork["botId"];
        readonly bindings: ReadonlyArray<SilanCredentialBinding> | undefined;
      },
    ): Effect.fn.Return<
      ReadonlyArray<SilanCredentialApprovalDisclosure> | undefined,
      SilanWorkError
    > {
      if (input.bindings === undefined || input.bindings.length === 0) return undefined;
      if (!credentials) return yield* fail("credentialDenied");
      let botName: string | undefined;
      if (input.botId !== undefined) {
        const [botRow] = yield* sql<{ readonly name: string }>`
          SELECT name FROM silan_bots
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND bot_id = ${input.botId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
        botName = botRow?.name;
      }
      const targetKind = input.botId !== undefined ? ("bot" as const) : ("work" as const);
      const targetId = input.botId !== undefined ? input.botId : input.workId;
      const targetLabel =
        input.botId !== undefined
          ? (botName ? `${botName} · ${input.workTitle}` : input.workTitle).slice(0, 256)
          : input.workTitle.slice(0, 256);
      const disclosures: Array<SilanCredentialApprovalDisclosure> = [];
      for (const binding of input.bindings) {
        if (!isAllowedRuntimeCredentialEnvVar(binding.envVar)) {
          return yield* fail("invalidScope");
        }
        const summary = yield* credentials
          .validateBinding(owner, {
            credentialId: binding.credentialId,
            spaceId: input.spaceId,
            target: "work",
          })
          .pipe(
            Effect.mapError((err) =>
              err.reason === "revoked" ? fail("credentialRevoked") : fail("credentialDenied"),
            ),
          );
        disclosures.push({
          credentialId: binding.credentialId,
          credentialName: summary.name,
          envVar: binding.envVar,
          targetKind,
          targetId,
          targetLabel,
        });
      }
      return disclosures;
    },
  );
  const issuedGrants = new WeakSet<SilanWorkGrant>();
  const issue = (grant: SilanWorkGrant) => {
    Object.freeze(grant.resource);
    Object.freeze(grant);
    issuedGrants.add(grant);
    return grant;
  };

  const exportPinnedNote = Effect.fn("SilanWorkPolicy.exportPinnedNote")(function* (
    owner: SilanOwner,
    reference: SilanPinnedNoteReference,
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

  const hashParameters = Effect.fn("SilanWorkPolicy.hashParameters")(function* (
    parameters: SilanWorkParameters,
  ) {
    const encoded = yield* encodeParameters(parameters).pipe(
      Effect.mapError(() => fail("parametersChanged")),
    );
    return yield* hash.digestHex(Digest.sha256, encoder.encode(encoded));
  });

  const delegationSettings = () =>
    settingsService
      ? settingsService.getSettings.pipe(
          Effect.map(({ silanDelegation }) => silanDelegation),
          Effect.mapError(() => fail("failed")),
        )
      : Effect.succeed(DEFAULT_SILAN_DELEGATION_SETTINGS);

  /** Enabled provider instances; `undefined` when the registry cannot answer. */
  const enabledExecutors = () =>
    execution
      ? execution
          .listProviderAdapterIds()
          .pipe(
            Effect.map((ids) =>
              ids === undefined ? undefined : ([...ids] as ReadonlyArray<string>),
            ),
          )
      : Effect.undefined;

  const resolveDefaultModel = (provider: ServerProvider): string | undefined => {
    const model =
      provider.models.find((candidate) => candidate.isDefault && !candidate.isCustom)?.slug ??
      provider.models.find((candidate) => candidate.isDefault)?.slug ??
      provider.models.find((candidate) => !candidate.isCustom)?.slug ??
      provider.models[0]?.slug ??
      DEFAULT_MODEL_BY_PROVIDER[provider.driver];
    const trimmed = model?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  };

  const listAvailableExecutors = Effect.fn("SilanWorkPolicy.listAvailableExecutors")(function* () {
    if (!execution) return [];
    const settings = yield* delegationSettings().pipe(
      Effect.orElseSucceed(() => DEFAULT_SILAN_DELEGATION_SETTINGS),
    );
    const registeredIds = (yield* execution.listProviderAdapterIds()) as
      | ReadonlyArray<ProviderInstanceId>
      | undefined;
    const registeredSet = registeredIds ? new Set<string>(registeredIds) : undefined;
    const rankDriver = (driver: string) => (driver === "codex" ? 0 : 1);

    if (execution.available.providerRegistry) {
      const providers = (yield* execution.listProviders()) ?? [];
      const allIds = registeredIds ?? providers.map((provider) => provider.instanceId);
      const ready = providers.filter(
        (provider) =>
          isBotExecutionProviderReady(provider) &&
          (!registeredSet || registeredSet.has(provider.instanceId)) &&
          executorAllowed(settings, provider.instanceId, allIds),
      );
      const ordered =
        settings.executors && settings.executors.length > 0
          ? settings.executors.flatMap((id) =>
              ready.filter((provider) => provider.instanceId === id),
            )
          : ready.toSorted((a, b) => rankDriver(a.driver) - rankDriver(b.driver));
      return ordered.flatMap((provider) => {
        const model = resolveDefaultModel(provider);
        return model === undefined
          ? []
          : [{ instanceId: provider.instanceId, driver: provider.driver, model }];
      });
    }

    if (execution.available.providerAdapters && registeredIds) {
      const candidateIds =
        settings.executors && settings.executors.length > 0
          ? settings.executors.filter((id) => registeredSet?.has(id))
          : registeredIds;
      const items: Array<{
        readonly instanceId: ProviderInstanceId;
        readonly driver: string;
        readonly model: string;
      }> = [];
      for (const instanceId of candidateIds) {
        if (!executorAllowed(settings, instanceId, registeredIds)) continue;
        const driver = yield* execution.getProviderDriver(instanceId).pipe(Effect.option);
        if (Option.isNone(driver)) continue;
        const model = DEFAULT_MODEL_BY_PROVIDER[driver.value]?.trim();
        if (model) items.push({ instanceId, driver: driver.value, model });
      }
      return settings.executors && settings.executors.length > 0
        ? items
        : items.toSorted((a, b) => rankDriver(a.driver) - rankDriver(b.driver));
    }

    return [];
  });

  const activeDelegations = Effect.fn("SilanWorkPolicy.activeDelegations")(function* (
    owner: SilanOwner,
    excludeWorkId?: SilanWorkId,
  ) {
    const [row] = yield* sql<{ readonly active: number }>`
      SELECT COUNT(DISTINCT w.id) AS active
      FROM silan_work_delegations d JOIN silan_work w ON w.id = d.work_id
      WHERE w.environment_id = ${owner.environmentId}
        AND d.status IN ('starting', 'running')
        ${excludeWorkId === undefined ? sql`` : sql`AND w.id != ${excludeWorkId}`}
    `;
    return row?.active ?? 0;
  });

  /** Create the approved work directory and pin inputs, exactly like a user approval. */
  const provisionWork = Effect.fn("SilanWorkPolicy.provisionWork")(function* (
    owner: SilanOwner,
    work: SilanWork,
    sourceRunId: SilanRunId,
  ) {
    if (work.botId !== undefined && bots) {
      yield* bots
        .validateWorkBotScope(owner, {
          botId: work.botId,
          spaceId: work.spaceId,
          projectId: work.projectId,
          categories: work.categories,
        })
        .pipe(
          Effect.mapError((err) =>
            err.reason === "botPaused" || err.reason === "botNotActive"
              ? fail("denied")
              : err.reason === "crossSpaceForbidden" || err.reason === "notSpaceMember"
                ? fail("crossSpaceForbidden")
                : fail("outOfScope"),
          ),
        );
    }
    const credentialDisclosures = yield* validateWorkCredentialBindings(owner, {
      spaceId: work.spaceId ?? null,
      workId: work.id,
      workTitle: work.title,
      botId: work.botId,
      bindings: work.credentialBindings,
    });
    const materials = !work.inputs.some(({ source }) => source.kind === "material")
      ? []
      : yield* runs.materials(sourceRunId, true).pipe(Effect.mapError(() => fail("invalidInputs")));
    const root = yield* sandboxBase(true);

    if (work.resource.kind === "projectWorktree") {
      const targetProjectId = work.resource.projectId;
      let targetWorkspaceRoot: string | undefined;
      if (work.spaceId !== undefined && spaces) {
        const resolvedMount = yield* spaces.resolveSpaceMount(owner, {
          spaceId: work.spaceId,
          mountId: work.mountId,
          projectId: targetProjectId,
        });
        if (!resolvedMount.ok) {
          return yield* fail(
            resolvedMount.reason === "mountMissing"
              ? "mountMissing"
              : resolvedMount.reason === "crossSpaceForbidden"
                ? "crossSpaceForbidden"
                : "invalidScope",
          );
        }
        if (resolvedMount.mount.workspaceRoot === null) {
          return yield* fail("mountMissing");
        }
        targetWorkspaceRoot = resolvedMount.mount.workspaceRoot;
        if (!execution?.available.gitWorktrees) {
          return yield* sandboxError();
        }
      } else {
        const mount = spaces
          ? yield* spaces.findMountByProjectId(owner, targetProjectId)
          : undefined;
        if (mount) {
          if (mount.missing || mount.workspaceRoot === null) {
            return yield* fail("mountMissing");
          }
          targetWorkspaceRoot = mount.workspaceRoot;
          if (!execution?.available.gitWorktrees) {
            return yield* sandboxError();
          }
        } else {
          if (!execution?.available.projects || !execution.available.gitWorktrees) {
            return yield* sandboxError();
          }
          const projects = yield* execution.listProjects().pipe(Effect.mapError(sandboxError));
          const project = projects.find(
            (entry) => entry.id === targetProjectId && entry.deletedAt === null,
          );
          if (!project) return yield* fail("invalidScope");
          targetWorkspaceRoot = project.workspaceRoot;
        }
      }

      const suffix = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 12);
      const rawWorktreeDir = root.path.join(root.directory, `wt-${work.id}-${suffix}`);
      const candidateBranch = `silan/work/${work.id.slice(0, 12)}-${suffix.slice(0, 6)}`;
      const { branch } = yield* execution
        .createWorktree({
          cwd: targetWorkspaceRoot,
          directory: rawWorktreeDir,
          branch: candidateBranch,
        })
        .pipe(Effect.mapError(sandboxError));

      const cleanupWorktree = execution
        .removeWorktree(targetWorkspaceRoot, rawWorktreeDir)
        .pipe(
          Effect.ignore,
          Effect.andThen(
            fs
              ? fs.remove(rawWorktreeDir, { recursive: true, force: true }).pipe(Effect.ignore)
              : Effect.void,
          ),
        );

      return yield* Effect.gen(function* () {
        const directory = yield* root.fs
          .realPath(rawWorktreeDir)
          .pipe(Effect.mapError(sandboxError));
        const rootIdentity = Option.getOrUndefined(
          identity(yield* root.fs.lstat(directory).pipe(Effect.mapError(sandboxError))),
        );
        if (!rootIdentity) return yield* sandboxError();
        const baseCommit = yield* execution
          .readHeadCommit(directory)
          .pipe(Effect.mapError(sandboxError));
        if (!baseCommit) return yield* sandboxError();

        if (work.inputs.length > 0) {
          const excludePath = yield* execution
            .getGitExcludePath(directory)
            .pipe(Effect.mapError(sandboxError));
          if (excludePath) {
            yield* root.fs.makeDirectory(root.path.dirname(excludePath), { recursive: true });
            const existingExclude = yield* root.fs
              .readFileString(excludePath)
              .pipe(Effect.orElseSucceed(() => ""));
            if (!existingExclude.includes(".t3-silan-inputs/")) {
              yield* root.fs.writeFileString(
                excludePath,
                `${existingExclude.endsWith("\n") || existingExclude.length === 0 ? existingExclude : `${existingExclude}\n`}.t3-silan-inputs/\n`,
              );
            }
          }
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
            const destFile = root.path.join(directory, input.file);
            yield* root.fs.makeDirectory(root.path.dirname(destFile), {
              recursive: true,
              mode: 0o700,
            });
            yield* root.fs.writeFileString(destFile, snapshot.text, {
              flag: "wx",
              mode: 0o400,
            });
          }
        }
        const approvedHash = yield* hashParameters(workParameters(work));
        if (Date.parse(work.expiresAt) <= DateTime.toEpochMillis(yield* DateTime.now)) {
          return yield* fail("expired");
        }
        return {
          directory,
          rootIdentity,
          approvedHash,
          credentialDisclosures,
          resource: {
            kind: "projectWorktree" as const,
            projectId: targetProjectId,
            ...(work.spaceId === undefined ? {} : { spaceId: work.spaceId }),
            ...(work.mountId === undefined ? {} : { mountId: work.mountId }),
            directory,
            branch,
            baseCommit,
          },
        };
      }).pipe(
        Effect.catchTags({ PlatformError: () => Effect.fail(sandboxError()) }),
        Effect.onError(() => cleanupWorktree),
      );
    }

    const directory = yield* root.fs
      .makeTempDirectory({
        directory: root.directory,
        prefix: work.id + "-",
      })
      .pipe(Effect.mapError(sandboxError));
    const rootIdentity = Option.getOrUndefined(
      identity(yield* root.fs.lstat(directory).pipe(Effect.mapError(sandboxError))),
    );
    if (!rootIdentity) return yield* sandboxError();
    return yield* Effect.gen(function* () {
      if (work.inputs.length > 0) {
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
          yield* root.fs.writeFileString(root.path.join(directory, input.file), snapshot.text, {
            flag: "wx",
            mode: 0o400,
          });
        }
      }
      const approvedHash = yield* hashParameters(workParameters(work));
      if (Date.parse(work.expiresAt) <= DateTime.toEpochMillis(yield* DateTime.now)) {
        return yield* fail("expired");
      }
      return {
        directory,
        rootIdentity,
        approvedHash,
        credentialDisclosures,
        resource: { kind: "sandboxDirectory" as const, directory },
      };
    }).pipe(
      Effect.catchTags({ PlatformError: () => Effect.fail(sandboxError()) }),
      Effect.onError(() =>
        fs
          ? fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore)
          : Effect.void,
      ),
    );
  });

  const readOwned = Effect.fn("SilanWorkPolicy.readOwned")(function* (
    owner: SilanOwner,
    id: SilanWorkId,
  ) {
    const [row] = yield* sql<WorkRow>`
      SELECT work_json AS json, source_run_id AS sourceRunId,
        approved_parameter_hash AS approvedHash, sandbox_identity AS sandboxIdentity,
        budget_used AS budgetUsed
      FROM silan_work
      WHERE id = ${id} AND environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope} AND principal_id = ${owner.principalId}
    `;
    if (!row) return yield* fail("notFound");
    return { ...row, work: decodeWork(row.json) };
  });

  const list = Effect.fn("SilanWorkPolicy.list")(
    function* (
      authorize: Authorize,
      { conversationId, spaceId, statuses, limit }: SilanListWorkInput,
    ) {
      const owner = yield* authorize;
      if (conversationId !== undefined) {
        yield* store.readConversation(owner, conversationId);
      }
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const effectiveStatus = sql`
        CASE
          WHEN status IN ('proposed', 'approved') AND expires_at_ms <= ${now} THEN 'expired'
          ELSE status
        END
      `;
      const spaceFilter =
        spaceId === undefined
          ? sql``
          : spaceId === null
            ? sql`AND space_id IS NULL`
            : sql`AND space_id = ${spaceId}`;
      const statusFilter =
        statuses === undefined || statuses.length === 0
          ? sql``
          : sql`AND (${effectiveStatus}) IN ${sql.in(statuses)}`;
      const rows = yield* sql<{ readonly json: string }>`
        SELECT work_json AS json FROM silan_work
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND principal_id = ${owner.principalId}
          ${conversationId === undefined ? sql`` : sql`AND conversation_id = ${conversationId}`}
          ${spaceFilter}
          ${statusFilter}
        ORDER BY (status IN ('proposed', 'approved') AND expires_at_ms > ${now}) DESC, rowid DESC
        LIMIT ${limit ?? listLimit}
      `;
      return { works: rows.map(({ json }) => visibleWork(decodeWork(json), now)) };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const get = Effect.fn("SilanWorkPolicy.get")(
    function* (
      authorize: Authorize,
      input: ConversationWorkScope & { readonly workId: SilanWorkId },
    ) {
      const owner = yield* authorize;
      const row = yield* readOwned(owner, input.workId);
      if (row.work.conversationId !== input.conversationId) return yield* fail("notFound");
      return { ...row, work: visibleWork(row.work, DateTime.toEpochMillis(yield* DateTime.now)) };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const propose = Effect.fn("SilanWorkPolicy.propose")(function* (
    authorize: Authorize,
    source: ConversationWorkScope & { readonly id: SilanRunId },
    commandId: CommandId,
    params: SilanWorkProposal,
    /** Configured server name and original tool name for `askBefore` mcp rules. */
    mcpTarget?: { readonly server: string; readonly tool: string },
  ) {
    const decoded = yield* decodeProposal(params).pipe(Effect.mapError(scopeError));
    if (
      decoded.mcpOperation &&
      (decoded.budget !== 1 ||
        decoded.categories.length !== 1 ||
        decoded.categories[0] !== "write" ||
        decoded.botId ||
        decoded.spaceId ||
        decoded.mountId ||
        decoded.target ||
        decoded.projectId ||
        decoded.acceptance ||
        decoded.materialIds?.length ||
        decoded.includePinnedNote ||
        decoded.matterId ||
        decoded.grantedMemoryIds?.length ||
        decoded.credentialBindings?.length)
    )
      return yield* scopeError();
    if (decoded.grantedMemoryIds && decoded.grantedMemoryIds.length > 0 && !decoded.botId) {
      return yield* scopeError();
    }
    const acceptance: Array<NonNullable<SilanWorkProposal["acceptance"]>[number]> = [];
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
    let memoryGrants: SilanGrantMemoriesToBotResult | undefined;
    const committed = yield* store.commitWork(
      authorize,
      "proposeWork",
      commandId,
      [source.id, source.conversationId, proposal],
      Effect.fn("SilanWorkPolicy.insertProposal")(function* (owner, now) {
        const conversation = yield* store.readConversation(owner, source.conversationId);
        if (conversation.lifecycle !== "active") return yield* fail("denied");
        if (proposal.matterId) {
          return yield* fail("invalidScope");
        }
        const activeSpaceId = conversation.spaceId ?? null;
        if (
          proposal.spaceId !== undefined &&
          (activeSpaceId === null || proposal.spaceId !== activeSpaceId)
        ) {
          return yield* fail("crossSpaceForbidden");
        }
        if (
          proposal.target === "sandbox" &&
          (proposal.mountId !== undefined || proposal.projectId !== undefined)
        ) {
          return yield* fail("invalidScope");
        }

        let resolvedSpaceId: SilanSpaceId | undefined = activeSpaceId ?? undefined;
        let resolvedMountId: SilanSpaceMountId | undefined;
        let resolvedProjectId: ProjectId | undefined;
        let targetWorkspaceRoot: string | undefined;

        if (!proposal.mcpOperation) {
          if (activeSpaceId !== null) {
            if (proposal.target !== "sandbox") {
              if (!spaces) return yield* sandboxError();
              const conversationMountId =
                proposal.mountId === undefined && proposal.projectId === undefined
                  ? (conversation.mountId ?? undefined)
                  : undefined;
              let resolved = yield* spaces.resolveSpaceMount(owner, {
                spaceId: activeSpaceId,
                mountId: proposal.mountId ?? conversationMountId,
                projectId: proposal.projectId,
              });
              if (
                !resolved.ok &&
                resolved.reason === "mountNotFound" &&
                proposal.mountId === undefined &&
                conversationMountId !== undefined
              ) {
                resolved = yield* spaces.resolveSpaceMount(owner, {
                  spaceId: activeSpaceId,
                  projectId: proposal.projectId,
                });
              }
              if (!resolved.ok) {
                switch (resolved.reason) {
                  case "mountRequired":
                    return yield* fail("mountRequired");
                  case "ambiguousMount":
                    return yield* fail("ambiguousMount");
                  case "mountMissing":
                    return yield* fail("mountMissing");
                  case "crossSpaceForbidden":
                    return yield* fail("crossSpaceForbidden");
                  default:
                    return yield* fail("invalidScope");
                }
              }
              if (resolved.mount.workspaceRoot === null) {
                return yield* fail("mountMissing");
              }
              resolvedMountId = resolved.mount.id;
              resolvedProjectId = resolved.mount.projectId;
              targetWorkspaceRoot = resolved.mount.workspaceRoot;
            }
          } else {
            if (proposal.mountId !== undefined) {
              return yield* fail("crossSpaceForbidden");
            }
            if (proposal.target === "mountedRepo" && proposal.projectId === undefined) {
              return yield* fail("mountRequired");
            }
            if (proposal.projectId !== undefined) {
              const mount = spaces
                ? yield* spaces.findMountByProjectId(owner, proposal.projectId)
                : undefined;
              if (mount) {
                if (mount.missing || mount.workspaceRoot === null) {
                  return yield* fail("mountMissing");
                }
                resolvedMountId = mount.id;
                resolvedProjectId = mount.projectId;
                targetWorkspaceRoot = mount.workspaceRoot;
              } else {
                if (!execution?.available.projects) return yield* sandboxError();
                const projects = yield* execution
                  .listProjects()
                  .pipe(Effect.mapError(() => fail("invalidScope")));
                const project = projects.find(
                  (entry) => entry.id === proposal.projectId && entry.deletedAt === null,
                );
                if (!project) return yield* fail("invalidScope");
                resolvedProjectId = project.id;
                targetWorkspaceRoot = project.workspaceRoot;
              }
            }
          }
        }

        if (proposal.botId !== undefined) {
          if (!bots) return yield* fail("invalidScope");
          yield* bots
            .validateWorkBotScope(owner, {
              botId: proposal.botId,
              spaceId: resolvedSpaceId,
              projectId: resolvedProjectId,
              categories: proposal.categories,
            })
            .pipe(
              Effect.mapError((err) =>
                err.reason === "crossSpaceForbidden" || err.reason === "notSpaceMember"
                  ? fail("crossSpaceForbidden")
                  : err.reason === "notFound" ||
                      err.reason === "projectNotFound" ||
                      err.reason === "spaceNotFound"
                    ? fail("invalidScope")
                    : err.reason === "botPaused" || err.reason === "botNotActive"
                      ? fail("denied")
                      : fail("outOfScope"),
              ),
            );
        }
        const [count] = yield* sql<{ readonly active: number }>`
          SELECT COUNT(*) AS active FROM silan_work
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
        const inputPrefix = resolvedProjectId !== undefined ? ".t3-silan-inputs/inputs" : "inputs";
        const materialIds = proposal.materialIds ?? [];
        const materials =
          materialIds.length === 0
            ? []
            : yield* runs
                .materials(source.id, true)
                .pipe(Effect.mapError(() => fail("invalidInputs")));
        const inputs: Array<SilanWork["inputs"][number]> = [];
        for (const materialId of materialIds) {
          const material = lookupInput(materials, materialId);
          if (!material) return yield* fail("invalidInputs");
          inputs.push({
            source: {
              kind: "material",
              materialId,
              revision: SilanRevision.make(material.revision),
            },
            name: material.name,
            digest: material.digest,
            file: `${inputPrefix}/${inputs.length + 1}.txt`,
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
            file: `${inputPrefix}/${inputs.length + 1}.md`,
          });
        }
        const settings = yield* delegationSettings();
        // Self-approval only ever narrows the ask: an over-scope budget or
        // window is clamped to the configured cap and recorded, not widened.
        const budget = proposal.askUser
          ? proposal.budget
          : Math.min(proposal.budget, settings.maxAttempts);
        const expiresInMinutes = proposal.askUser
          ? proposal.expiresInMinutes
          : Math.min(proposal.expiresInMinutes, settings.maxMinutes);
        const clamped = {
          ...(proposal.budget > budget
            ? { budget: [proposal.budget, budget] as [number, number] }
            : {}),
          ...(proposal.expiresInMinutes > expiresInMinutes
            ? {
                expiresInMinutes: [proposal.expiresInMinutes, expiresInMinutes] as [number, number],
              }
            : {}),
        };
        const id = SilanWorkId.make((yield* random.uuidV4()).replaceAll("-", ""));
        const credentialBindings =
          proposal.credentialBindings !== undefined && proposal.credentialBindings.length > 0
            ? proposal.credentialBindings
            : undefined;
        const credentialDisclosures = yield* validateWorkCredentialBindings(owner, {
          spaceId: resolvedSpaceId ?? null,
          workId: id,
          workTitle: proposal.title,
          botId: proposal.botId,
          bindings: credentialBindings,
        });
        const expiresAt = Date.parse(now) + expiresInMinutes * 60_000;
        const expiresAtIso = DateTime.formatIso(DateTime.makeUnsafe(expiresAt));
        if (
          unifiedMemory &&
          proposal.botId !== undefined &&
          proposal.grantedMemoryIds !== undefined &&
          proposal.grantedMemoryIds.length > 0
        ) {
          memoryGrants = yield* unifiedMemory.grantMemoriesToBot(owner, {
            botId: proposal.botId,
            memoryIds: proposal.grantedMemoryIds,
            grantScope: "work",
            workId: id,
            grantedBy: "silan",
            sourceRunId: source.id,
            reason: proposal.memoryGrantReason ?? proposal.title.slice(0, 160),
            expiresAt: expiresAtIso,
            now,
          });
        }
        const effectiveGrantedIds =
          memoryGrants && memoryGrants.granted.length > 0
            ? memoryGrants.granted.map((grant) => grant.memoryId)
            : undefined;
        const work: SilanWork = {
          ...owner,
          id,
          conversationId: conversation.id,
          ...(proposal.matterId === undefined ? {} : { matterId: proposal.matterId }),
          ...(proposal.botId === undefined ? {} : { botId: proposal.botId }),
          ...(resolvedSpaceId === undefined ? {} : { spaceId: resolvedSpaceId }),
          ...(resolvedMountId === undefined ? {} : { mountId: resolvedMountId }),
          ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
          title: proposal.title,
          goal: proposal.goal,
          categories: proposal.categories,
          budget,
          ...(proposal.actions === undefined ? {} : { actions: proposal.actions }),
          ...(credentialBindings === undefined ? {} : { credentialBindings }),
          ...(effectiveGrantedIds === undefined ? {} : { grantedMemoryIds: effectiveGrantedIds }),
          ...(effectiveGrantedIds !== undefined && proposal.memoryGrantReason !== undefined
            ? { memoryGrantReason: proposal.memoryGrantReason }
            : {}),
          inputs,
          ...(proposal.acceptance === undefined ? {} : { acceptance: proposal.acceptance }),
          executor: { kind: proposal.mcpOperation ? "silanMcp" : "t3Provider" },
          ...(proposal.mcpOperation ? { mcpOperation: proposal.mcpOperation } : {}),
          resource:
            resolvedProjectId !== undefined
              ? {
                  kind: "projectWorktree",
                  projectId: resolvedProjectId,
                  ...(resolvedSpaceId === undefined ? {} : { spaceId: resolvedSpaceId }),
                  ...(resolvedMountId === undefined ? {} : { mountId: resolvedMountId }),
                  directory: targetWorkspaceRoot ?? sandboxLocation,
                  branch: null,
                  baseCommit: "HEAD",
                }
              : { kind: "sandboxDirectory", directory: sandboxLocation },
          expiresAt: expiresAtIso,
          status: "proposed",
          revision: SilanRevision.make(1),
        };
        const enabled = yield* enabledExecutors();
        const active = yield* activeDelegations(owner);
        const approvalCheckDirectory =
          targetWorkspaceRoot ??
          (config && path ? path.join(config.baseDir, "silan", "work") : undefined);
        const { pendingReasons, matchedAskRule } = evaluateSelfApproval({
          settings,
          askUser: proposal.askUser,
          executorKind: work.executor.kind,
          actions: proposal.actions ?? [],
          budget,
          expiresInMinutes,
          enabledExecutors: enabled,
          activeDelegations: active,
          ...(approvalCheckDirectory === undefined ? {} : { directory: approvalCheckDirectory }),
          ...(mcpTarget === undefined ? {} : { mcp: mcpTarget }),
          ...(credentialBindings === undefined ? {} : { credentialBindings }),
        });
        const parameterHash = yield* hashParameters(workParameters(work));
        const approvalBase = {
          at: now,
          ...(proposal.approvalReason === undefined ? {} : { reason: proposal.approvalReason }),
          parameterHash,
          scope: scopeSnapshot(settings),
          ...(credentialDisclosures === undefined ? {} : { credentialDisclosures }),
          ...(Object.keys(clamped).length > 0 ? { clamped } : {}),
        } satisfies Partial<SilanWorkApproval>;
        if (pendingReasons.length > 0) {
          const pending: SilanWork = {
            ...work,
            approval: {
              by: "silan",
              decision: "asked",
              ...approvalBase,
              pendingReasons: [...pendingReasons],
              ...(matchedAskRule === undefined ? {} : { matchedAskRule }),
            },
          };
          yield* sql`
            INSERT INTO silan_work
              (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
              expires_at_ms, status, work_json, space_id, mount_id)
            VALUES (${pending.id}, ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId},
              ${pending.conversationId}, ${source.id}, ${expiresAt}, ${pending.status},
              ${encodeWork(pending)}, ${pending.spaceId ?? null}, ${pending.mountId ?? null})
          `;
          return { work: pending };
        }
        const provisioned = yield* provisionWork(owner, work, source.id);
        const approved: SilanWork = {
          ...work,
          status: "approved",
          resource: provisioned.resource,
          approval: {
            by: "silan",
            decision: "selfApproved",
            ...approvalBase,
            parameterHash: provisioned.approvedHash,
            directory: provisioned.directory,
          },
        };
        yield* sql`
          INSERT INTO silan_work
            (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
            expires_at_ms, status, work_json, approved_parameter_hash, sandbox_identity, space_id, mount_id)
          VALUES (${approved.id}, ${owner.environmentId}, ${owner.ownerScope},
            ${owner.principalId}, ${approved.conversationId}, ${source.id}, ${expiresAt},
            ${approved.status}, ${encodeWork(approved)}, ${provisioned.approvedHash},
            ${provisioned.rootIdentity}, ${approved.spaceId ?? null}, ${approved.mountId ?? null})
        `;
        return { work: approved };
      }),
    );
    return { ...committed, memoryGrants };
  });

  const sandboxBase = Effect.fn("SilanWorkPolicy.sandboxBase")(function* (create: boolean) {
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

  const decide = Effect.fn("SilanWorkPolicy.decide")(function* (
    authorize: Authorize,
    input: SilanDecideWorkInput,
    approve: boolean,
  ) {
    let provisioned: string | undefined;
    return yield* store
      .commitWork(
        authorize,
        approve ? "approveWork" : "revokeWork",
        input.commandId,
        [input.conversationId, input.workId, input.expectedRevision],
        Effect.fn("SilanWorkPolicy.applyDecision")(function* (owner, now) {
          const { work, sourceRunId } = yield* readOwned(owner, input.workId);
          if (work.conversationId !== input.conversationId) return yield* fail("notFound");
          if (work.revision !== input.expectedRevision) return yield* fail("revisionConflict");
          const conversation = yield* store.readConversation(owner, input.conversationId);
          const status = visibleWork(work, Date.parse(now)).status;
          if (status === "expired") return yield* fail("expired");

          let next: SilanWork = {
            ...work,
            status: "revoked",
            revision: nextRevision(work),
            ...(approve ? {} : { revokedAt: now }),
          };
          let approvedHash = null;
          let rootIdentity = null;
          if (approve) {
            if (status !== "proposed" || conversation.lifecycle !== "active")
              return yield* fail("denied");
            const provision = yield* provisionWork(owner, work, sourceRunId);
            provisioned = provision.directory;
            approvedHash = provision.approvedHash;
            rootIdentity = provision.rootIdentity;
            const scope = yield* delegationSettings().pipe(Effect.map(scopeSnapshot));
            next = {
              ...next,
              status: "approved",
              resource: provision.resource,
              approval: {
                by: "user",
                at: now,
                parameterHash: provision.approvedHash,
                scope,
                directory: provision.directory,
                ...(provision.credentialDisclosures === undefined
                  ? {}
                  : { credentialDisclosures: provision.credentialDisclosures }),
                // An askBefore-bounced start pins the executor Silan picked.
                ...(work.approval?.selectedInstanceId === undefined
                  ? {}
                  : {
                      selectedInstanceId: work.approval.selectedInstanceId,
                      ...(work.approval.selectedModel === undefined
                        ? {}
                        : { selectedModel: work.approval.selectedModel }),
                    }),
              },
            };
          } else if (status !== "proposed" && status !== "approved") {
            return yield* fail("denied");
          }
          yield* sql`
          UPDATE silan_work SET status = ${next.status}, work_json = ${encodeWork(next)},
            approved_parameter_hash = ${approvedHash}, sandbox_identity = ${rootIdentity}
          WHERE id = ${next.id}
        `;
          if (!approve) {
            yield* sql`DELETE FROM silan_work_claims WHERE work_id = ${next.id}`;
            if (unifiedMemory) {
              yield* unifiedMemory.expireWorkGrants(owner, { workId: next.id, now });
            }
          }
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

  const canonicalDirectory = Effect.fn("SilanWorkPolicy.canonicalDirectory")(function* (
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

  const readApproval = Effect.fn("SilanWorkPolicy.readApproval")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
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

  const assertLive = Effect.fn("SilanWorkPolicy.assertLive")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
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

  const grant = Effect.fn("SilanWorkPolicy.grant")(
    function* (authorize: Authorize, workId: SilanWorkId, category: SilanWorkCategory) {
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

  const checkNarrowing = Effect.fn("SilanWorkPolicy.checkNarrowing")(function* (
    parent: SilanWorkGrant,
    child: Pick<SilanWorkGrant, "category" | "resource" | "budget" | "expiresAt">,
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

  const narrow = Effect.fn("SilanWorkPolicy.narrow")(function* (
    parent: SilanWorkGrant,
    child: Pick<SilanWorkGrant, "category" | "resource" | "budget" | "expiresAt">,
  ) {
    if (!issuedGrants.has(parent)) return yield* fail("denied");
    return issue(yield* checkNarrowing(parent, child));
  });

  const check = Effect.fn("SilanWorkPolicy.check")(
    function* (authorize: Authorize, approval: SilanWorkGrant, action: WorkAction) {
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
      if (
        work.credentialBindings !== undefined &&
        work.credentialBindings.length > 0 &&
        work.approval?.by !== "user"
      )
        return yield* fail("notApproved");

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
      // Self-approved Work re-evaluates the delegation scope at execution time:
      // settings narrowed since approval, or an askBefore rule that now matches
      // the allocated directory, stops the action.
      if (work.approval?.by === "silan" && work.executor.kind === "t3Provider") {
        const settings = yield* delegationSettings();
        const enabled = yield* enabledExecutors();
        const active = yield* activeDelegations(owner, action.workId);
        const { pendingReasons } = evaluateSelfApproval({
          settings,
          askUser: false,
          executorKind: work.executor.kind,
          actions: work.actions ?? [],
          budget: work.budget,
          expiresInMinutes: Math.ceil(
            (Date.parse(work.expiresAt) - Date.parse(work.approval.at)) / 60_000,
          ),
          enabledExecutors: enabled,
          activeDelegations: active,
          directory,
          ...(work.credentialBindings === undefined
            ? {}
            : { credentialBindings: work.credentialBindings }),
        });
        if (pendingReasons.length > 0) return yield* fail("outOfScope");
      }
      return { work, directory, expiresAt };
    },
    Effect.catchTags({ SqlError: sqlError }),
  );

  const claim = Effect.fn("SilanWorkPolicy.claim")(
    (authorize: Authorize, approval: SilanWorkGrant, action: WorkAction) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const checked = yield* check(authorize, approval, action);
          const id = yield* random.uuidV4();
          yield* sql`
      UPDATE silan_work SET budget_used = budget_used + ${action.budget} WHERE id = ${action.workId}
    `;
          yield* sql`
      INSERT INTO silan_work_claims (id, work_id, revision, expires_at_ms, directory)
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

  const readClaim = Effect.fn("SilanWorkPolicy.readClaim")(function* (
    work: SilanWork,
    claimId: string,
  ) {
    const [claim] = yield* sql<{
      readonly directory: string;
      readonly expiresAt: number;
      readonly revision: number;
    }>`
      SELECT directory, expires_at_ms AS expiresAt, revision FROM silan_work_claims
      WHERE id = ${claimId} AND work_id = ${work.id}
    `;
    if (!claim || claim.revision !== work.revision) return yield* fail("denied");
    const now = yield* DateTime.now;
    if (claim.expiresAt <= DateTime.toEpochMillis(now)) return yield* fail("expired");
    return { ...claim, now };
  });

  const withClaim = Effect.fn("SilanWorkPolicy.withClaim")(function* <A, E, R>(
    authorize: Authorize,
    workId: SilanWorkId,
    claimId: string,
    persist: (work: SilanWork, now: DateTime.Utc, owner: SilanOwner) => Effect.Effect<A, E, R>,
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

  const releaseClaim = Effect.fn("SilanWorkPolicy.releaseClaim")(
    (workId: SilanWorkId, claimId: string) =>
      sql`DELETE FROM silan_work_claims WHERE work_id = ${workId} AND id = ${claimId}`,
  );

  const resultDirectory = Effect.fn("SilanWorkPolicy.resultDirectory")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
    directory: string,
    userAcceptance = false,
  ) {
    const { work, approvedHash } = yield* assertLive(owner, workId, userAcceptance);
    if (!work.categories.includes("read")) return yield* scopeError();
    if ((yield* hashParameters(workParameters(work))) !== approvedHash)
      return yield* fail("parametersChanged");
    const canonical = yield* canonicalDirectory(directory, work.resource.directory);
    if (
      work.resource.kind === "projectWorktree"
        ? canonical.directory !== work.resource.directory
        : path?.dirname(canonical.directory) !== work.resource.directory
    ) {
      return yield* scopeError();
    }
    return canonical.directory;
  });

  const advanceResult = Effect.fn("SilanWorkPolicy.advanceResult")(function* (
    work: SilanWork,
    status: "approved" | "completed",
    adjustWork: (work: SilanWork) => SilanWork = (work) => work,
  ) {
    const next = { ...adjustWork(work), status, revision: nextRevision(work) };
    yield* sql`
      UPDATE silan_work SET status = ${next.status}, work_json = ${encodeWork(next)}
      WHERE id = ${work.id}
    `;
    if (status === "completed" && unifiedMemory) {
      yield* unifiedMemory.expireWorkGrants(
        { environmentId: work.environmentId, ownerScope: work.ownerScope },
        { workId: work.id },
      );
    }
    return next;
  });

  const commitResult = Effect.fn("SilanWorkPolicy.commitResult")(
    <A, E, R>(
      authorize: Authorize,
      workId: SilanWorkId,
      claimId: string,
      persist: Effect.Effect<A, E, R>,
      options?: {
        readonly status?: "approved" | "completed";
        readonly adjustWork?: (work: SilanWork) => SilanWork;
      },
    ) =>
      withClaim(
        authorize,
        workId,
        claimId,
        Effect.fn("SilanWorkPolicy.finishClaim")(function* (work, now, owner) {
          const result = yield* persist;
          const completed = yield* advanceResult(
            work,
            options?.status ?? (work.acceptance ? "approved" : "completed"),
            options?.adjustWork,
          );
          yield* sql`DELETE FROM silan_work_claims WHERE work_id = ${workId}`;
          const sequence = yield* store.nextScopeEventSequence(owner, DateTime.formatIso(now));
          return { result, work: completed, sequence };
        }),
      ),
  );

  const approvedMcp = Effect.fn("SilanWorkPolicy.approvedMcp")(function* (
    authorize: Authorize,
    input: ConversationWorkScope,
  ) {
    const owner = yield* authorize;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const rows = yield* sql<{ json: string }>`
      SELECT work_json AS json FROM silan_work
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND principal_id = ${owner.principalId} AND conversation_id = ${input.conversationId}
        AND status = 'approved' AND expires_at_ms > ${now} AND budget_used = 0
        AND json_extract(work_json, '$.executor.kind') = 'silanMcp'
      ORDER BY rowid
    `.pipe(Effect.catchTags({ SqlError: sqlError }));
    return rows.flatMap(({ json }) => {
      const work = decodeWork(json);
      return work.mcpOperation ? [{ work, operation: work.mcpOperation }] : [];
    });
  });

  const claimMcp = Effect.fn("SilanWorkPolicy.claimMcp")(function* (
    authorize: Authorize,
    input: ConversationWorkScope,
    call: Pick<SilanModelToolCall, "toolName" | "arguments">,
  ) {
    const matches = ({ operation }: { operation: SilanMcpOperation }) =>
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
    listAvailableExecutors,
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

export class SilanWorkPolicy extends Context.Service<
  SilanWorkPolicy,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanWorkPolicy") {}

export const layer = Layer.effect(SilanWorkPolicy, make);
