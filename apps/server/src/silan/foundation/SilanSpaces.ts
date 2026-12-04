import { CommandId, ProjectId, type EnvironmentId, type Project } from "@t3tools/contracts";
import {
  SilanPrincipalId,
  SilanRevision,
  SilanSpaceId,
  SilanSpaceMountId,
  type SilanConversationId,
  type SilanExperienceId,
  type SilanExperienceRef,
  type SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanAccessDeniedError,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import {
  SilanMutateSpaceMountResult,
  SilanMutateSpaceResult,
  SilanSpace,
  SilanSpaceError,
  SilanSpaceMount,
  type SilanGetSpaceInput,
  type SilanGetSpaceResult,
  type SilanListMountableProjectsInput,
  type SilanListMountableProjectsResult,
  type SilanListSpacesInput,
  type SilanListSpacesResult,
  type SilanMountableProject,
  type SilanMutateSpaceInput,
  type SilanMutateSpaceMountInput,
  type SilanSpaceEntry,
} from "@t3tools/contracts/silan/spaces";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import {
  type SilanExecutionError,
  SilanExecutionPort,
} from "../execution/port/SilanExecutionPort.ts";
import { silanFtsLiteralQuery, silanFtsTerms } from "./SilanFtsTerms.ts";
import { SilanRunStore, type SilanRunScope } from "./SilanRunStore.ts";
import { SilanStore, type SilanOwner } from "./SilanStore.ts";

const silanPrincipal = SilanPrincipalId.make("silan");
const DEFAULT_SPACE_PAGE_SIZE = 20;
const ACTIVE_SPACE_LIMIT = 3;

const decodeSpace = Schema.decodeUnknownSync(SilanSpace);
const decodeMount = Schema.decodeUnknownSync(SilanSpaceMount);
const spaceReceiptCodec = Schema.fromJsonString(SilanMutateSpaceResult);
const mountReceiptCodec = Schema.fromJsonString(SilanMutateSpaceMountResult);

const normalizeSpaceTitle = (value: string): string =>
  value.trim().normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");

function isReservedSilanWorkProject(projectId: ProjectId, environmentId: EnvironmentId): boolean {
  return (
    projectId === `silan-work:${environmentId}` ||
    projectId.startsWith("silan-work:") ||
    projectId === `silan-group-discuss:${environmentId}` ||
    projectId.startsWith("silan-group-discuss:") ||
    projectId === "silan-work-sandbox"
  );
}

export interface SilanSpaceAnchor {
  readonly spaceId: SilanSpaceId;
  readonly revision: SilanRevision;
}

export type CaptureSpaceSource = (
  scope: SilanRunScope,
  messageId: SilanMessageId,
  now: string,
) => Effect.Effect<SilanExperienceRef, SilanSpaceError>;

type SpaceRow = Omit<SilanSpace, "adopted" | "source"> & {
  readonly position: number;
  readonly adopted: number;
  readonly originExperienceId: SilanExperienceId | null;
  readonly originExperienceRevision: SilanRevision | null;
};

type MountRow = {
  readonly id: SilanSpaceMountId;
  readonly environmentId: EnvironmentId;
  readonly ownerScope: SilanOwner["ownerScope"];
  readonly spaceId: SilanSpaceId;
  readonly revision: SilanRevision;
  readonly kind: "project";
  readonly projectId: ProjectId;
  readonly label: string | null;
  readonly workspaceRoot: string | null;
  readonly repoTitle: string | null;
  readonly repoRoot: string | null;
  readonly currentBranch: string | null;
  readonly defaultBranch: string | null;
  readonly needsRelink: number;
  readonly isDefault: number;
  readonly sortOrder: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

type PreparedMountTarget = {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly repoTitle: string;
  readonly repoRoot: string | null;
  readonly currentBranch: string | null;
  readonly defaultBranch: string | null;
};

const transitions = {
  pause: { from: ["active"], to: "paused" },
  complete: { from: ["active", "paused"], to: "completed" },
  abandon: { from: ["candidate", "active", "paused", "completed"], to: "abandoned" },
  reopen: { from: ["paused", "completed", "abandoned"], to: "active" },
} as const satisfies Record<string, { from: SilanSpace["status"][]; to: SilanSpace["status"] }>;

function fromSpaceRow({
  position: _position,
  adopted,
  originExperienceId,
  originExperienceRevision,
  ...row
}: SpaceRow): SilanSpace {
  return decodeSpace({
    ...row,
    adopted: adopted === 1,
    source:
      originExperienceId !== null && originExperienceRevision !== null
        ? { experienceId: originExperienceId, experienceRevision: originExperienceRevision }
        : null,
  });
}

function spaceSearchText(
  space: Pick<SilanSpace, "title" | "goal" | "progressSummary" | "blocker" | "nextStep">,
): string {
  return [space.title, space.goal, space.progressSummary, space.blocker, space.nextStep]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" ");
}

function fallbackTitleFromWorkspaceRoot(workspaceRoot: string): string {
  const trimmed = workspaceRoot.replace(/[\\/]+$/u, "");
  const parts = trimmed.split(/[\\/]/u).filter((part) => part.length > 0);
  return (parts.at(-1) ?? "Repository").slice(0, 256);
}

function mapBootstrapProjectError(err: SilanExecutionError): SilanSpaceError {
  const cause = err.cause;
  if (typeof cause === "object" && cause !== null && "_tag" in cause) {
    const tag = (cause as { readonly _tag?: unknown })._tag;
    const message =
      "message" in cause && typeof (cause as { readonly message?: unknown }).message === "string"
        ? (cause as { readonly message: string }).message
        : err.message;
    if (tag === "ProjectInvalidError") {
      return new SilanSpaceError({ reason: "invalidWorkspace", detail: message });
    }
    if (tag === "ProjectNotFoundError") {
      return new SilanSpaceError({ reason: "projectNotFound" });
    }
    if (tag === "ProjectOperationError") {
      const operation = (cause as { readonly operation?: unknown }).operation;
      return new SilanSpaceError({
        reason: operation === "normalize-workspace" ? "invalidWorkspace" : "projectFailed",
        detail: message,
      });
    }
    if (tag === "ProjectNotEmptyError") {
      return new SilanSpaceError({ reason: "projectFailed" });
    }
  }
  return new SilanSpaceError({ reason: "projectFailed", detail: err.message });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* SilanStore;
  const runs = yield* SilanRunStore;
  const random = yield* SecureRandom.SecureRandom;
  const execution = Option.getOrUndefined(yield* Effect.serviceOption(SilanExecutionPort));
  const workspacePaths = Option.getOrUndefined(
    yield* Effect.serviceOption(WorkspacePaths.WorkspacePaths),
  );
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const pathService = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));

  const spaceColumns = sql`
    position, space_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
    author_principal_id AS authorPrincipalId, revision, title, goal,
    progress_summary AS progressSummary, blocker, next_step AS nextStep,
    origin, status, adopted, origin_conversation_id AS originConversationId,
    origin_experience_id AS originExperienceId,
    origin_experience_revision AS originExperienceRevision,
    created_at AS createdAt, updated_at AS updatedAt
  `;

  const mountColumns = sql`
    mount_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
    space_id AS spaceId, revision, kind, project_id AS projectId, label,
    workspace_root AS workspaceRoot, repo_title AS repoTitle,
    repo_root AS repoRoot, current_branch AS currentBranch, default_branch AS defaultBranch,
    needs_relink AS needsRelink,
    is_default AS isDefault, sort_order AS sortOrder,
    created_at AS createdAt, updated_at AS updatedAt
  `;

  const scoped = (owner: Pick<SilanOwner, "environmentId" | "ownerScope">) => sql`
    environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
  `;

  const indexSpace = Effect.fn("SilanSpaces.indexSpace")(function* (
    position: number,
    entry: SilanSpace,
  ) {
    const tokens = silanFtsTerms(spaceSearchText(entry)).join(" ");
    yield* sql`
      INSERT INTO silan_space_fts (rowid, tokens, environment_id, owner_scope, origin, updated_at)
      VALUES (${position}, ${tokens}, ${entry.environmentId}, ${entry.ownerScope}, ${entry.origin}, ${entry.updatedAt})
    `;
    yield* sql`
      INSERT OR REPLACE INTO silan_space_recall_links (environment_id, owner_scope, space_id)
      VALUES (${entry.environmentId}, ${entry.ownerScope}, ${entry.id})
    `;
  }, Effect.orDie);

  const unindexSpace = Effect.fn("SilanSpaces.unindexSpace")(function* (
    position: number,
    entry: Pick<SilanSpace, "id" | "environmentId" | "ownerScope">,
  ) {
    yield* sql`DELETE FROM silan_space_fts WHERE rowid = ${position}`;
    yield* sql`
      DELETE FROM silan_space_recall_links
      WHERE environment_id = ${entry.environmentId} AND owner_scope = ${entry.ownerScope} AND space_id = ${entry.id}
    `;
  }, Effect.orDie);

  const hydrateMountRows = (rows: ReadonlyArray<MountRow>): ReadonlyArray<SilanSpaceMount> =>
    rows.map((row) => {
      const workspaceRoot =
        row.workspaceRoot !== null && row.workspaceRoot.trim().length > 0
          ? row.workspaceRoot
          : null;
      const reserved = isReservedSilanWorkProject(row.projectId, row.environmentId);
      const needsRelink = row.needsRelink === 1 || workspaceRoot === null || reserved;
      const ready = !needsRelink;
      return decodeMount({
        id: row.id,
        environmentId: row.environmentId,
        ownerScope: row.ownerScope,
        spaceId: row.spaceId,
        revision: row.revision,
        kind: row.kind,
        projectId: row.projectId,
        label: row.label,
        isDefault: row.isDefault === 1,
        sortOrder: row.sortOrder,
        repoTitle: ready ? (row.repoTitle ?? fallbackTitleFromWorkspaceRoot(workspaceRoot!)) : null,
        workspaceRoot: ready ? workspaceRoot : null,
        repoRoot: ready ? row.repoRoot : null,
        currentBranch: ready ? row.currentBranch : null,
        defaultBranch: ready ? row.defaultBranch : null,
        needsRelink,
        status: ready ? "ready" : "missing",
        missing: !ready,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    });

  const readMountsForSpaces = Effect.fn("SilanSpaces.readMountsForSpaces")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceIds: ReadonlyArray<SilanSpaceId>,
  ) {
    const grouped = new Map<SilanSpaceId, Array<SilanSpaceMount>>();
    if (spaceIds.length === 0) return grouped;
    const rows = yield* sql<MountRow>`
      SELECT ${mountColumns} FROM silan_space_mounts
      WHERE ${scoped(owner)} AND space_id IN ${sql.in(spaceIds)}
      ORDER BY sort_order ASC, created_at ASC, mount_id ASC
    `.pipe(Effect.orDie);
    for (const mount of hydrateMountRows(rows)) {
      const bucket = grouped.get(mount.spaceId);
      if (bucket) bucket.push(mount);
      else grouped.set(mount.spaceId, [mount]);
    }
    return grouped;
  });

  const listSpaceMounts = Effect.fn("SilanSpaces.listSpaceMounts")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceId: SilanSpaceId,
  ) {
    const grouped = yield* readMountsForSpaces(owner, [spaceId]);
    return grouped.get(spaceId) ?? [];
  });

  const getMountById = Effect.fn("SilanSpaces.getMountById")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    mountId: SilanSpaceMountId,
  ) {
    const rows = yield* sql<MountRow>`
      SELECT ${mountColumns} FROM silan_space_mounts
      WHERE ${scoped(owner)} AND mount_id = ${mountId}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (rows.length === 0) return undefined;
    return hydrateMountRows(rows)[0];
  });

  const findMountByProjectId = Effect.fn("SilanSpaces.findMountByProjectId")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    projectId: ProjectId,
  ) {
    const rows = yield* sql<MountRow>`
      SELECT ${mountColumns} FROM silan_space_mounts
      WHERE ${scoped(owner)} AND kind = 'project' AND project_id = ${projectId}
      ORDER BY (needs_relink = 0 AND workspace_root IS NOT NULL AND length(trim(workspace_root)) > 0) DESC,
        is_default DESC, sort_order ASC, created_at ASC, mount_id ASC
      LIMIT 1
    `.pipe(Effect.orDie);
    if (rows.length === 0) return undefined;
    return hydrateMountRows(rows)[0];
  });

  const resolveSpaceMount = Effect.fn("SilanSpaces.resolveSpaceMount")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    input: {
      readonly spaceId: SilanSpaceId;
      readonly mountId?: SilanSpaceMountId | undefined;
      readonly projectId?: ProjectId | undefined;
    },
  ) {
    if (input.mountId !== undefined) {
      const mount = yield* getMountById(owner, input.mountId);
      if (!mount) return { ok: false as const, reason: "mountNotFound" as const };
      if (mount.spaceId !== input.spaceId) {
        return { ok: false as const, reason: "crossSpaceForbidden" as const };
      }
      if (mount.missing) {
        return { ok: false as const, reason: "mountMissing" as const };
      }
      if (input.projectId !== undefined && input.projectId !== mount.projectId) {
        return { ok: false as const, reason: "invalidScope" as const };
      }
      return { ok: true as const, mount };
    }

    const mounts = yield* listSpaceMounts(owner, input.spaceId);
    if (input.projectId !== undefined) {
      const match = mounts.find((mount) => mount.projectId === input.projectId);
      if (!match) return { ok: false as const, reason: "crossSpaceForbidden" as const };
      if (match.missing) return { ok: false as const, reason: "mountMissing" as const };
      return { ok: true as const, mount: match };
    }

    const readyMounts = mounts.filter((mount) => !mount.missing);
    if (readyMounts.length === 0) {
      return { ok: false as const, reason: "mountRequired" as const, mounts };
    }
    if (readyMounts.length === 1) {
      return { ok: true as const, mount: readyMounts[0]! };
    }
    return { ok: false as const, reason: "ambiguousMount" as const, mounts: readyMounts };
  });

  const exists = Effect.fn("SilanSpaces.exists")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const list = Effect.fn("SilanSpaces.list")(function* (
    owner: SilanOwner,
    input: SilanListSpacesInput = {},
    modelOnly = false,
  ) {
    const limit = modelOnly ? 10 : (input.limit ?? DEFAULT_SPACE_PAGE_SIZE);
    const statuses = input.statuses;
    const rows = yield* sql<SpaceRow>`
      SELECT ${spaceColumns} FROM silan_spaces
      WHERE ${scoped(owner)}
        ${modelOnly ? sql`AND adopted = 1 AND status <> 'candidate'` : sql``}
        ${statuses && statuses.length > 0 ? sql`AND status IN ${sql.in(statuses)}` : sql``}
        ${input.originConversationId === undefined ? sql`` : sql`AND origin_conversation_id = ${input.originConversationId}`}
        ${input.before === undefined ? sql`` : sql`AND position < ${input.before}`}
      ORDER BY position DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    const spaces = page.map(fromSpaceRow);
    const mountsBySpace =
      input.includeMounts === false
        ? new Map<SilanSpaceId, Array<SilanSpaceMount>>()
        : yield* readMountsForSpaces(
            owner,
            spaces.map((space) => space.id),
          );
    const entries: ReadonlyArray<SilanSpaceEntry> = spaces.map((space) => ({
      ...space,
      mounts: mountsBySpace.get(space.id) ?? [],
    }));
    const result: SilanListSpacesResult = {
      entries,
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
    return result;
  });

  const get = Effect.fn("SilanSpaces.get")(function* (
    owner: SilanOwner,
    { spaceId }: SilanGetSpaceInput,
  ) {
    const [row] = yield* sql<SpaceRow>`
      SELECT ${spaceColumns} FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
    `.pipe(Effect.orDie);
    if (!row) return yield* new SilanSpaceError({ reason: "notFound" });
    const result: SilanGetSpaceResult = {
      space: fromSpaceRow(row),
      mounts: yield* listSpaceMounts(owner, spaceId),
    };
    return result;
  });

  const isActive = Effect.fn("SilanSpaces.isActive")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
        AND adopted = 1 AND status = 'active'
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const retrieveSpacePositions = Effect.fn("SilanSpaces.retrieveSpacePositions")(function* (
    scope: Pick<SilanOwner, "environmentId" | "ownerScope">,
    query: string,
  ) {
    const literal = silanFtsLiteralQuery(query);
    if (!literal) return [];
    const rows = yield* sql<{ position: number }>`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM silan_space_fts fts
        JOIN silan_spaces s ON s.position = fts.rowid
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE silan_space_fts MATCH ${literal.match}
          AND s.adopted = 1 AND s.status = 'active'
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT ranked.position FROM ranked JOIN silan_space_fts fts ON fts.rowid = ranked.position
      ORDER BY round(relevance, 12) DESC, (fts.origin = 'userStated') DESC,
        fts.updated_at DESC, ranked.position DESC
      LIMIT 4
    `.pipe(Effect.orDie);
    return rows.map(({ position }) => position);
  });

  const forContext = Effect.fn("SilanSpaces.forContext")(
    function* (scope: SilanRunScope, query: string, anchors: ReadonlyArray<SilanSpaceAnchor> = []) {
      const [conversationRow] = yield* sql<{ spaceId: SilanSpaceId | null }>`
        SELECT space_id AS spaceId FROM silan_conversations
        WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
          AND conversation_id = ${scope.conversationId}
      `;
      const activeRows = yield* sql<SpaceRow>`
        SELECT ${spaceColumns} FROM silan_spaces
        WHERE position IN (
          SELECT position FROM (
            SELECT position FROM silan_spaces
            WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
              AND (space_id = ${conversationRow?.spaceId ?? ""} OR origin_conversation_id = ${scope.conversationId})
            ORDER BY (space_id = ${conversationRow?.spaceId ?? ""}) DESC, updated_at DESC, position DESC
            LIMIT ${ACTIVE_SPACE_LIMIT}
          )
          UNION
          SELECT position FROM silan_spaces
          WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
            AND ${
              anchors.length === 0
                ? sql`0`
                : sql.or(
                    anchors.map(
                      ({ spaceId, revision }) =>
                        sql`(space_id = ${spaceId} AND revision = ${revision})`,
                    ),
                  )
            }
        )
        ORDER BY (space_id = ${conversationRow?.spaceId ?? ""}) DESC, updated_at DESC, position DESC
        LIMIT ${ACTIVE_SPACE_LIMIT}
      `;
      const positions = yield* retrieveSpacePositions(scope, query);
      const recalledRows =
        positions.length === 0
          ? []
          : yield* sql<SpaceRow>`
              SELECT ${spaceColumns} FROM silan_spaces
              WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
                AND position IN ${sql.in(positions)}
            `;
      const byPosition = new Map(recalledRows.map((row) => [row.position, row]));
      const seen = new Set<SilanSpaceId>();
      return [
        ...activeRows,
        ...positions.flatMap((pos) => (byPosition.has(pos) ? [byPosition.get(pos)!] : [])),
      ].flatMap((row) => {
        if (seen.has(row.id) || seen.size >= ACTIVE_SPACE_LIMIT) return [];
        seen.add(row.id);
        return [fromSpaceRow(row)];
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  const activeForContext = Effect.fn("SilanSpaces.activeForContext")(function* (
    scope: Pick<SilanOwner, "environmentId" | "ownerScope">,
    limit: number,
  ) {
    const rows = yield* sql<SpaceRow>`
      SELECT ${spaceColumns} FROM silan_spaces
      WHERE ${scoped(scope)} AND adopted = 1 AND status = 'active'
      ORDER BY updated_at DESC, position DESC LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map(fromSpaceRow);
  });

  const captureOptionalSource = Effect.fn("SilanSpaces.captureOptionalSource")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId | undefined,
    sourceMessageId: SilanMessageId | undefined,
    now: string,
    captureSource?: CaptureSpaceSource,
  ) {
    if (sourceMessageId === undefined) return null;
    if (!conversationId || !captureSource) {
      return yield* new SilanSpaceError({ reason: "sourceNotFound" });
    }
    const conversation = yield* store.readConversation(owner, conversationId);
    if (conversation.lifecycle !== "active") {
      return yield* new SilanValidationError({ reason: "conversationArchived" });
    }
    return yield* captureSource({ ...owner, conversationId }, sourceMessageId, now);
  });

  const mutate = Effect.fn("SilanSpaces.mutate")(function* (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateSpaceInput,
    actor: "client" | "silan",
    captureSource?: CaptureSpaceSource,
  ) {
    const { change, conversationId, commandId } = input;
    let boundConversationSequence: number | undefined;
    const committed = yield* store
      .commitBotCommand({
        authorize,
        operation: "mutateSpace",
        commandId,
        fingerprint: [
          conversationId ?? null,
          actor,
          change.action,
          "spaceId" in change ? (change.spaceId ?? null) : null,
          "expectedRevision" in change ? change.expectedRevision : null,
          "title" in change ? (change.title ?? null) : null,
          "goal" in change ? (change.goal ?? null) : null,
          "progressSummary" in change ? (change.progressSummary ?? null) : null,
          "blocker" in change ? (change.blocker ?? null) : null,
          "nextStep" in change ? (change.nextStep ?? null) : null,
          "origin" in change ? (change.origin ?? null) : null,
          "sourceMessageId" in change ? (change.sourceMessageId ?? null) : null,
          "bindOriginConversation" in change ? (change.bindOriginConversation ?? null) : null,
        ],
        codec: spaceReceiptCodec,
        revisionOf: (result) => result.space.revision,
        mutate: Effect.fn("SilanSpaces.applySpaceMutation")(function* (owner, now) {
          if (change.action === "create") {
            const origin = change.origin ?? (actor === "silan" ? "silanInferred" : "userStated");
            if (origin === "silanInferred" && !conversationId && !change.sourceMessageId) {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            if (conversationId !== undefined) {
              const originConv = yield* store.readConversation(owner, conversationId);
              if (originConv.lifecycle !== "active") {
                return yield* new SilanValidationError({ reason: "conversationArchived" });
              }
            }
            const source = yield* captureOptionalSource(
              owner,
              conversationId,
              change.sourceMessageId,
              now,
              captureSource,
            );
            if (origin === "silanInferred") {
              const candidates = yield* sql<SpaceRow>`
                  SELECT ${spaceColumns} FROM silan_spaces
                  WHERE ${scoped(owner)} AND origin = 'silanInferred' AND status = 'candidate'
                    ${
                      source
                        ? sql`AND origin_experience_id = ${source.experienceId} AND origin_experience_revision = ${source.experienceRevision}`
                        : conversationId
                          ? sql`AND origin_conversation_id = ${conversationId}`
                          : sql``
                    }
                  ORDER BY position
                `.pipe(Effect.orDie);
              const normalized = normalizeSpaceTitle(change.title);
              const existing = candidates.find(
                (row) => normalizeSpaceTitle(row.title) === normalized,
              );
              if (existing) {
                const space = fromSpaceRow(existing);
                return {
                  space,
                  mounts: yield* listSpaceMounts(owner, space.id),
                  scopeContextEpoch: yield* store.readEpoch(owner),
                  unchanged: true as const,
                };
              }
            }
            const spaceId = change.spaceId ?? SilanSpaceId.make(yield* random.uuidV4());
            const status = origin === "userStated" ? "active" : "candidate";
            const adopted = status === "active";
            const space: SilanSpace = {
              id: spaceId,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              authorPrincipalId: actor === "silan" ? silanPrincipal : owner.principalId,
              revision: SilanRevision.make(1),
              title: change.title,
              goal: change.goal,
              progressSummary: change.progressSummary ?? null,
              blocker: change.blocker ?? null,
              nextStep: change.nextStep ?? null,
              origin,
              status,
              adopted,
              originConversationId: conversationId ?? null,
              source,
              createdAt: now,
              updatedAt: now,
            };
            yield* sql`
                INSERT INTO silan_scope_states (
                  environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope) DO NOTHING
              `.pipe(Effect.orDie);
            const [inserted] = yield* sql<{ position: number }>`
                INSERT INTO silan_spaces (
                  environment_id, owner_scope, space_id, author_principal_id, revision,
                  title, goal, progress_summary, blocker, next_step, origin, status, adopted,
                  origin_conversation_id, origin_experience_id, origin_experience_revision,
                  created_at, updated_at
                ) VALUES (
                  ${space.environmentId}, ${space.ownerScope}, ${space.id}, ${space.authorPrincipalId},
                  ${space.revision}, ${space.title}, ${space.goal}, ${space.progressSummary},
                  ${space.blocker}, ${space.nextStep}, ${space.origin}, ${space.status},
                  ${Number(space.adopted)}, ${space.originConversationId},
                  ${source?.experienceId ?? null}, ${source?.experienceRevision ?? null},
                  ${now}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, space_id) DO NOTHING
                RETURNING position
              `.pipe(Effect.orDie);
            if (!inserted) {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            if (space.status === "active") {
              yield* indexSpace(inserted.position, space);
            }
            const boundConversation =
              space.status === "active" &&
              conversationId !== undefined &&
              change.bindOriginConversation === true
                ? yield* store.bindConversationSpaceInTx(owner, conversationId, space.id, now)
                : undefined;
            if (boundConversation !== undefined) {
              boundConversationSequence = yield* store.nextScopeEventSequence(owner, now);
            }
            return {
              space,
              mounts: [],
              ...(boundConversation === undefined ? {} : { boundConversation }),
              scopeContextEpoch: yield* store.readEpoch(owner),
            };
          }

          const [row] = yield* sql<SpaceRow>`
              SELECT ${spaceColumns} FROM silan_spaces
              WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
            `.pipe(Effect.orDie);
          if (!row || (actor === "silan" && !row.adopted)) {
            return yield* new SilanSpaceError({ reason: "notFound" });
          }
          if (
            (change.action === "confirm" && (actor !== "client" || row.adopted === 1)) ||
            (change.action === "reopen" && !row.adopted)
          ) {
            return yield* new SilanSpaceError({ reason: "invalidChange" });
          }
          if (row.revision !== change.expectedRevision) {
            return yield* new SilanSpaceError({ reason: "revisionConflict" });
          }

          const previous = fromSpaceRow(row);
          let next: SilanSpace = {
            ...previous,
            revision: SilanRevision.make(previous.revision + 1),
            updatedAt: now,
          };
          let boundConversation: SilanMutateSpaceResult["boundConversation"] | undefined;

          if (change.action === "confirm") {
            if (row.status !== "candidate") {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            next = {
              ...next,
              title: change.title ?? previous.title,
              goal: change.goal ?? previous.goal,
              status: "active",
              adopted: true,
            };
            const shouldBind = change.bindOriginConversation ?? true;
            const targetConvId = next.originConversationId ?? conversationId ?? null;
            if (shouldBind && targetConvId !== null) {
              const previousConv = yield* store
                .readConversation(owner, targetConvId)
                .pipe(Effect.orElseSucceed(() => undefined));
              boundConversation = yield* store.bindConversationSpaceInTx(
                owner,
                targetConvId,
                next.id,
                now,
              );
              if (
                boundConversation !== undefined &&
                previousConv !== undefined &&
                (previousConv.spaceId ?? null) !== next.id
              ) {
                boundConversationSequence = yield* store.nextScopeEventSequence(owner, now);
              }
            }
          } else if (change.action === "revise") {
            if (row.status === "abandoned" || row.status === "completed") {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            const nextSource =
              change.sourceMessageId !== undefined
                ? yield* captureOptionalSource(
                    owner,
                    conversationId ?? previous.originConversationId ?? undefined,
                    change.sourceMessageId,
                    now,
                    captureSource,
                  )
                : previous.source;
            next = {
              ...next,
              title: change.title ?? previous.title,
              goal: change.goal ?? previous.goal,
              progressSummary:
                change.progressSummary === undefined
                  ? previous.progressSummary
                  : change.progressSummary,
              blocker: change.blocker === undefined ? previous.blocker : change.blocker,
              nextStep: change.nextStep === undefined ? previous.nextStep : change.nextStep,
              source: nextSource,
            };
          } else {
            const { from, to } = transitions[change.action];
            if (!(from as ReadonlyArray<SilanSpace["status"]>).includes(row.status)) {
              return yield* new SilanSpaceError({ reason: "invalidChange" });
            }
            next = {
              ...next,
              status: to,
              adopted: row.adopted === 1,
            };
          }

          yield* sql`
              UPDATE silan_spaces
              SET revision = ${next.revision}, title = ${next.title}, goal = ${next.goal},
                progress_summary = ${next.progressSummary}, blocker = ${next.blocker},
                next_step = ${next.nextStep}, status = ${next.status},
                adopted = ${Number(next.adopted)},
                origin_experience_id = ${next.source?.experienceId ?? null},
                origin_experience_revision = ${next.source?.experienceRevision ?? null},
                updated_at = ${now}
              WHERE position = ${row.position}
            `.pipe(Effect.orDie);

          if (previous.status === "active") yield* unindexSpace(row.position, previous);
          if (next.status === "active") yield* indexSpace(row.position, next);
          if (next.status === "abandoned") yield* runs.clearScopeCheckpoints(owner);

          const scopeContextEpoch =
            previous.status === "active" || next.status === "abandoned"
              ? yield* store.advanceEpoch(owner, now)
              : yield* store.readEpoch(owner);
          return {
            space: next,
            mounts: yield* listSpaceMounts(owner, next.id),
            ...(boundConversation === undefined ? {} : { boundConversation }),
            scopeContextEpoch,
          };
        }),
      })
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    return {
      ...committed,
      ...(boundConversationSequence === undefined ? {} : { boundConversationSequence }),
    };
  });

  const listMountableProjects = Effect.fn("SilanSpaces.listMountableProjects")(function* (
    owner: SilanOwner,
    _input: SilanListMountableProjectsInput = {},
  ) {
    if (!execution?.available.projects) {
      return { projects: [] } satisfies SilanListMountableProjectsResult;
    }
    const projectList = yield* execution
      .listProjects()
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Project>));
    const mountRows = yield* sql<{ projectId: ProjectId; spaceId: SilanSpaceId }>`
      SELECT project_id AS projectId, space_id AS spaceId FROM silan_space_mounts
      WHERE ${scoped(owner)} AND kind = 'project'
      ORDER BY created_at ASC, mount_id ASC
    `.pipe(Effect.orDie);
    const spacesByProject = new Map<ProjectId, Array<SilanSpaceId>>();
    for (const row of mountRows) {
      const existing = spacesByProject.get(row.projectId);
      if (existing) {
        if (!existing.includes(row.spaceId)) existing.push(row.spaceId);
      } else {
        spacesByProject.set(row.projectId, [row.spaceId]);
      }
    }
    const items: ReadonlyArray<SilanMountableProject> = projectList
      .filter(
        (project) =>
          project.deletedAt === null &&
          !isReservedSilanWorkProject(project.id, owner.environmentId),
      )
      .map((project) => ({
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        mountedSpaceIds: spacesByProject.get(project.id) ?? [],
      }));
    const result: SilanListMountableProjectsResult = { projects: items };
    return result;
  });

  const probeGitMetadata = Effect.fn("SilanSpaces.probeGitMetadata")(function* (
    workspaceRoot: string,
  ) {
    if (!execution?.available.gitWorkflow && !execution?.available.gitWorktrees) {
      return { repoRoot: null, currentBranch: null, defaultBranch: null };
    }
    if (Object.hasOwn(execution, "inspectGitDirectory") && execution.inspectGitDirectory) {
      return yield* execution.inspectGitDirectory(workspaceRoot).pipe(
        Effect.orElseSucceed(() => ({
          repoRoot: null,
          currentBranch: null,
          defaultBranch: null,
        })),
      );
    }
    if (!execution.available.gitWorkflow) {
      return { repoRoot: null, currentBranch: null, defaultBranch: null };
    }
    const repoRoot = yield* execution
      .getRepositoryRoot(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => null));
    if (repoRoot === null) {
      return { repoRoot: null, currentBranch: null, defaultBranch: null };
    }
    const currentBranch = yield* execution
      .getCurrentBranch(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => null));
    return { repoRoot, currentBranch, defaultBranch: null };
  });

  const requireExistingProject = Effect.fn("SilanSpaces.requireExistingProject")(function* (
    owner: SilanOwner,
    projectId: ProjectId,
  ) {
    if (isReservedSilanWorkProject(projectId, owner.environmentId)) {
      return yield* new SilanSpaceError({ reason: "reservedProject" });
    }
    const existingMount = yield* findMountByProjectId(owner, projectId);
    if (existingMount && !existingMount.missing && existingMount.workspaceRoot !== null) {
      const hasPersistedGit =
        existingMount.repoRoot != null ||
        existingMount.currentBranch != null ||
        existingMount.defaultBranch != null;
      const git = hasPersistedGit
        ? {
            repoRoot: existingMount.repoRoot ?? null,
            currentBranch: existingMount.currentBranch ?? null,
            defaultBranch: existingMount.defaultBranch ?? null,
          }
        : yield* probeGitMetadata(existingMount.workspaceRoot);
      return {
        projectId: existingMount.projectId,
        workspaceRoot: existingMount.workspaceRoot,
        repoTitle:
          existingMount.repoTitle ?? fallbackTitleFromWorkspaceRoot(existingMount.workspaceRoot),
        ...git,
      } satisfies PreparedMountTarget;
    }
    if (!execution?.available.projects) {
      return yield* new SilanSpaceError({ reason: "projectFailed" });
    }
    const projects = yield* execution
      .listProjects()
      .pipe(
        Effect.mapError(
          (err) => new SilanSpaceError({ reason: "projectFailed", detail: err.message }),
        ),
      );
    const found = projects.find(
      (project) => project.id === projectId && project.deletedAt === null,
    );
    if (!found) {
      return yield* new SilanSpaceError({ reason: "projectNotFound" });
    }
    const workspaceRoot = found.workspaceRoot.trim();
    if (workspaceRoot.length === 0) {
      return yield* new SilanSpaceError({
        reason: "invalidWorkspace",
        detail: "Project workspace root is empty.",
      });
    }
    const git = yield* probeGitMetadata(workspaceRoot);
    return {
      projectId: found.id,
      workspaceRoot,
      repoTitle: found.title,
      ...git,
    } satisfies PreparedMountTarget;
  });

  const prepareLocalWorkspaceTarget = Effect.fn("SilanSpaces.prepareLocalWorkspaceTarget")(
    function* (
      owner: SilanOwner,
      input: {
        readonly commandId: CommandId;
        readonly workspaceRoot: string;
        readonly title?: string | undefined;
        readonly createWorkspaceRootIfMissing?: boolean | undefined;
      },
    ) {
      if (input.workspaceRoot.includes("\0")) {
        return yield* new SilanSpaceError({
          reason: "invalidWorkspace",
          detail: "Workspace path contains an invalid character.",
        });
      }
      let normalizedRoot = input.workspaceRoot.trim();
      if (normalizedRoot.length === 0) {
        return yield* new SilanSpaceError({
          reason: "invalidWorkspace",
          detail: "Workspace path cannot be empty.",
        });
      }
      if (workspacePaths) {
        normalizedRoot = yield* workspacePaths
          .normalizeWorkspaceRoot(
            normalizedRoot,
            input.createWorkspaceRootIfMissing === undefined
              ? undefined
              : { createIfMissing: input.createWorkspaceRootIfMissing },
          )
          .pipe(
            Effect.mapError(
              (err) => new SilanSpaceError({ reason: "invalidWorkspace", detail: err.message }),
            ),
          );
      } else if (!execution?.available.projects && fs && pathService) {
        if (!pathService.isAbsolute(normalizedRoot)) {
          return yield* new SilanSpaceError({
            reason: "invalidWorkspace",
            detail: `Workspace root must be an absolute path: ${normalizedRoot}`,
          });
        }
        const resolved = pathService.resolve(normalizedRoot);
        const existing = yield* fs.stat(resolved).pipe(
          Effect.matchEffect({
            onFailure: (cause) =>
              cause.reason._tag === "NotFound"
                ? Effect.succeed(null)
                : Effect.fail(
                    new SilanSpaceError({
                      reason: "invalidWorkspace",
                      detail: `Failed to inspect workspace root: ${resolved}`,
                    }),
                  ),
            onSuccess: Effect.succeed,
          }),
        );
        if (existing === null) {
          if (input.createWorkspaceRootIfMissing === true) {
            yield* fs.makeDirectory(resolved, { recursive: true }).pipe(
              Effect.mapError(
                () =>
                  new SilanSpaceError({
                    reason: "invalidWorkspace",
                    detail: `Failed to create workspace root: ${resolved}`,
                  }),
              ),
            );
          } else {
            return yield* new SilanSpaceError({
              reason: "invalidWorkspace",
              detail: `Workspace root does not exist: ${resolved}`,
            });
          }
        } else if (existing.type !== "Directory") {
          return yield* new SilanSpaceError({
            reason: "invalidWorkspace",
            detail: `Workspace root is not a directory: ${resolved}`,
          });
        }
        normalizedRoot = resolved;
      }

      let projectId: ProjectId;
      let repoTitle = input.title ?? fallbackTitleFromWorkspaceRoot(normalizedRoot);
      let workspaceRoot = normalizedRoot;

      if (execution?.available.projects) {
        const newProjectId = ProjectId.make(yield* random.uuidV4());
        const bootstrapped = yield* execution
          .bootstrapProject({
            commandId: CommandId.make(`silan-space-mount:${input.commandId}`),
            projectId: newProjectId,
            title: repoTitle,
            workspaceRoot: normalizedRoot,
            ...(input.createWorkspaceRootIfMissing === undefined
              ? {}
              : { createWorkspaceRootIfMissing: input.createWorkspaceRootIfMissing }),
          })
          .pipe(
            Effect.map(({ project }) => ({
              projectId: project.id,
              workspaceRoot: project.workspaceRoot,
              repoTitle: project.title,
            })),
            Effect.catchTags({
              // Inline conflict handler shares prepareLocalWorkspaceTarget's enclosing span.
              SilanExecutionProjectConflictError: Effect.fnUntraced(function* (conflict) {
                const existingMount = yield* findMountByProjectId(
                  owner,
                  conflict.conflictingProjectId,
                );
                if (
                  existingMount &&
                  !existingMount.missing &&
                  existingMount.workspaceRoot !== null
                ) {
                  return {
                    projectId: existingMount.projectId,
                    workspaceRoot: existingMount.workspaceRoot,
                    repoTitle: existingMount.repoTitle ?? repoTitle,
                  };
                }
                const projects = yield* execution
                  .listProjects()
                  .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Project>));
                const found = projects.find(
                  (project) =>
                    project.id === conflict.conflictingProjectId && project.deletedAt === null,
                );
                return found
                  ? {
                      projectId: found.id,
                      workspaceRoot: found.workspaceRoot,
                      repoTitle: found.title,
                    }
                  : {
                      projectId: conflict.conflictingProjectId,
                      workspaceRoot: normalizedRoot,
                      repoTitle,
                    };
              }),
              SilanExecutionError: (err) => Effect.fail(mapBootstrapProjectError(err)),
            }),
          );
        projectId = bootstrapped.projectId;
        workspaceRoot = bootstrapped.workspaceRoot;
        repoTitle = bootstrapped.repoTitle;
      } else if (workspacePaths || (fs && pathService)) {
        projectId = ProjectId.make(`silan-mount:${yield* random.uuidV4()}`);
      } else {
        return yield* new SilanSpaceError({ reason: "projectFailed" });
      }

      if (isReservedSilanWorkProject(projectId, owner.environmentId)) {
        return yield* new SilanSpaceError({ reason: "reservedProject" });
      }
      const git = yield* probeGitMetadata(workspaceRoot);
      return {
        projectId,
        workspaceRoot,
        repoTitle,
        ...git,
      } satisfies PreparedMountTarget;
    },
  );

  const mutateMount = Effect.fn("SilanSpaces.mutateMount")(function* (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateSpaceMountInput,
  ) {
    const { change, commandId } = input;

    const prepareMountTarget =
      change.action === "createAndAttachProject"
        ? Effect.gen(function* () {
            const owner = yield* authorize;
            const [spaceExists] = yield* sql`
              SELECT 1 FROM silan_spaces
              WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
              LIMIT 1
            `.pipe(Effect.orDie);
            if (!spaceExists) return yield* new SilanSpaceError({ reason: "notFound" });
            return yield* prepareLocalWorkspaceTarget(owner, {
              commandId,
              workspaceRoot: change.workspaceRoot,
              title: change.title,
              createWorkspaceRootIfMissing: change.createWorkspaceRootIfMissing,
            });
          })
        : change.action === "attachProject"
          ? Effect.gen(function* () {
              const owner = yield* authorize;
              return yield* requireExistingProject(owner, change.projectId);
            })
          : change.action === "rebindMount"
            ? Effect.gen(function* () {
                const owner = yield* authorize;
                if (change.workspaceRoot !== undefined) {
                  return yield* prepareLocalWorkspaceTarget(owner, {
                    commandId,
                    workspaceRoot: change.workspaceRoot,
                    title: change.title,
                    createWorkspaceRootIfMissing: change.createWorkspaceRootIfMissing,
                  });
                }
                if (change.projectId !== undefined) {
                  return yield* requireExistingProject(owner, change.projectId);
                }
                return yield* new SilanSpaceError({ reason: "invalidChange" });
              })
            : undefined;

    return yield* store
      .commitBotCommand({
        authorize,
        operation: "mutateSpaceMount",
        commandId,
        fingerprint: [
          change.action,
          change.spaceId,
          "mountId" in change ? (change.mountId ?? null) : null,
          "expectedRevision" in change ? change.expectedRevision : null,
          "projectId" in change ? (change.projectId ?? null) : null,
          "workspaceRoot" in change ? (change.workspaceRoot ?? null) : null,
          "title" in change ? (change.title ?? null) : null,
          "createWorkspaceRootIfMissing" in change
            ? (change.createWorkspaceRootIfMissing ?? null)
            : null,
          "label" in change ? (change.label ?? null) : null,
          "isDefault" in change ? (change.isDefault ?? null) : null,
          "sortOrder" in change ? (change.sortOrder ?? null) : null,
        ],
        codec: mountReceiptCodec,
        revisionOf: (result) => result.mount?.revision ?? SilanRevision.make(1),
        ...(prepareMountTarget === undefined ? {} : { prepare: prepareMountTarget }),
        mutate: Effect.fn("SilanSpaces.applyMountMutation")(
          function* (owner, now, preparedMountTarget) {
            const [spaceExists] = yield* sql`
              SELECT 1 FROM silan_spaces
              WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
              LIMIT 1
            `;
            if (!spaceExists) return yield* new SilanSpaceError({ reason: "notFound" });

            if (change.action === "attachProject" || change.action === "createAndAttachProject") {
              const target = yield* preparedMountTarget;
              if (!target) return yield* new SilanSpaceError({ reason: "projectFailed" });
              const [duplicate] = yield* sql`
                SELECT 1 FROM silan_space_mounts
                WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
                  AND (
                    (kind = 'project' AND project_id = ${target.projectId})
                    OR workspace_root = ${target.workspaceRoot}
                  )
                LIMIT 1
              `;
              if (duplicate) return yield* new SilanSpaceError({ reason: "mountExists" });

              const existingRows = yield* sql<MountRow>`
                SELECT ${mountColumns} FROM silan_space_mounts
                WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
                ORDER BY sort_order ASC, created_at ASC, mount_id ASC
              `;
              const makeDefault =
                change.isDefault === true ||
                (change.isDefault === undefined && existingRows.length === 0);
              if (makeDefault && existingRows.some((row) => row.isDefault === 1)) {
                yield* sql`
                  UPDATE silan_space_mounts
                  SET is_default = 0, revision = revision + 1, updated_at = ${now}
                  WHERE ${scoped(owner)} AND space_id = ${change.spaceId} AND is_default = 1
                `;
              }
              const maxSort = existingRows.reduce((max, row) => Math.max(max, row.sortOrder), 0);
              const mountId = change.mountId ?? SilanSpaceMountId.make(yield* random.uuidV4());
              const sortOrder = change.sortOrder ?? (existingRows.length === 0 ? 10 : maxSort + 10);
              const [inserted] = yield* sql`
                INSERT INTO silan_space_mounts (
                  environment_id, owner_scope, mount_id, space_id, revision, kind,
                  project_id, label, workspace_root, repo_title, repo_root,
                  current_branch, default_branch, needs_relink,
                  is_default, sort_order, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${mountId}, ${change.spaceId},
                  1, 'project', ${target.projectId}, ${change.label ?? null},
                  ${target.workspaceRoot}, ${target.repoTitle}, ${target.repoRoot},
                  ${target.currentBranch}, ${target.defaultBranch}, 0,
                  ${Number(makeDefault)}, ${sortOrder}, ${now}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, mount_id) DO NOTHING
                RETURNING mount_id
              `;
              if (!inserted) return yield* new SilanSpaceError({ reason: "invalidChange" });
              const mounts = yield* listSpaceMounts(owner, change.spaceId);
              const mount = mounts.find((entry) => entry.id === mountId) ?? null;
              return { spaceId: change.spaceId, mount, mounts };
            }

            const [current] = yield* sql<MountRow>`
              SELECT ${mountColumns} FROM silan_space_mounts
              WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
                AND mount_id = ${change.mountId}
            `;
            if (!current) return yield* new SilanSpaceError({ reason: "mountNotFound" });
            if (current.revision !== change.expectedRevision) {
              return yield* new SilanSpaceError({ reason: "revisionConflict" });
            }

            if (change.action === "detachMount") {
              yield* sql`
                DELETE FROM silan_space_mounts
                WHERE ${scoped(owner)} AND mount_id = ${change.mountId}
              `;
              if (current.isDefault === 1) {
                const [nextDefault] = yield* sql<{ id: SilanSpaceMountId }>`
                  SELECT mount_id AS id FROM silan_space_mounts
                  WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
                  ORDER BY sort_order ASC, created_at ASC, mount_id ASC
                  LIMIT 1
                `;
                if (nextDefault) {
                  yield* sql`
                    UPDATE silan_space_mounts
                    SET is_default = 1, revision = revision + 1, updated_at = ${now}
                    WHERE ${scoped(owner)} AND mount_id = ${nextDefault.id}
                  `;
                }
              }
              const mounts = yield* listSpaceMounts(owner, change.spaceId);
              return { spaceId: change.spaceId, mount: null, mounts };
            }

            if (change.action === "rebindMount") {
              const target = yield* preparedMountTarget;
              if (!target) return yield* new SilanSpaceError({ reason: "projectFailed" });
              const [duplicate] = yield* sql`
                SELECT 1 FROM silan_space_mounts
                WHERE ${scoped(owner)} AND space_id = ${change.spaceId}
                  AND (
                    (kind = 'project' AND project_id = ${target.projectId})
                    OR workspace_root = ${target.workspaceRoot}
                  )
                  AND mount_id <> ${change.mountId}
                LIMIT 1
              `;
              if (duplicate) return yield* new SilanSpaceError({ reason: "mountExists" });
              const nextRevision = SilanRevision.make(current.revision + 1);
              yield* sql`
                UPDATE silan_space_mounts
                SET project_id = ${target.projectId},
                  workspace_root = ${target.workspaceRoot},
                  repo_title = ${target.repoTitle},
                  repo_root = ${target.repoRoot},
                  current_branch = ${target.currentBranch},
                  default_branch = ${target.defaultBranch},
                  needs_relink = 0,
                  revision = ${nextRevision},
                  updated_at = ${now}
                WHERE ${scoped(owner)} AND mount_id = ${change.mountId}
              `;
              const mounts = yield* listSpaceMounts(owner, change.spaceId);
              const mount = mounts.find((entry) => entry.id === change.mountId) ?? null;
              return { spaceId: change.spaceId, mount, mounts };
            }

            const nextRevision = SilanRevision.make(current.revision + 1);
            const nextLabel = change.label === undefined ? current.label : change.label;
            const nextSort = change.sortOrder ?? current.sortOrder;
            const nextDefault =
              change.isDefault === undefined ? current.isDefault === 1 : change.isDefault;
            if (nextDefault && current.isDefault === 0) {
              yield* sql`
                UPDATE silan_space_mounts
                SET is_default = 0, revision = revision + 1, updated_at = ${now}
                WHERE ${scoped(owner)} AND space_id = ${change.spaceId} AND is_default = 1
              `;
            }
            yield* sql`
              UPDATE silan_space_mounts
              SET label = ${nextLabel}, is_default = ${Number(nextDefault)},
                sort_order = ${nextSort}, revision = ${nextRevision}, updated_at = ${now}
              WHERE ${scoped(owner)} AND mount_id = ${change.mountId}
            `;
            const mounts = yield* listSpaceMounts(owner, change.spaceId);
            const mount = mounts.find((entry) => entry.id === change.mountId) ?? null;
            return { spaceId: change.spaceId, mount, mounts };
          },
        ),
      })
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  return {
    list,
    get,
    exists,
    isActive,
    forContext,
    activeForContext,
    mutate,
    listSpaceMounts,
    getMountById,
    findMountByProjectId,
    resolveSpaceMount,
    listMountableProjects,
    mutateMount,
    indexSpace,
    unindexSpace,
    retrieveSpacePositions,
  };
});

export class SilanSpaces extends Context.Service<SilanSpaces, Effect.Success<typeof make>>()(
  "t3/silan/foundation/SilanSpaces",
) {}

export const layer = Layer.effect(SilanSpaces, make);
