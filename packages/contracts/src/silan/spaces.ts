import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import {
  SilanConversation,
  SilanConversationId,
  SilanConversationTitle,
  SilanExperienceRef,
  SilanMemoryOrigin,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeContextEpoch,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanSpaceStatus,
  isWellFormedUnicode,
} from "./domain.ts";
import {
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanCommandId,
  SilanReadError,
  SilanReceipt,
} from "./protocol.ts";

export { SilanSpaceId, SilanSpaceMountId, SilanSpaceStatus };

const wellFormed = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const boundedTrimmed = (max: number) =>
  TrimmedNonEmptyString.check(wellFormed, Schema.isMaxLength(max));

export const SilanSpaceGoal = boundedTrimmed(400);
export type SilanSpaceGoal = typeof SilanSpaceGoal.Type;

export const SilanSpaceProgressText = boundedTrimmed(1_000);
export type SilanSpaceProgressText = typeof SilanSpaceProgressText.Type;

export const SilanSpaceDetailText = boundedTrimmed(400);
export type SilanSpaceDetailText = typeof SilanSpaceDetailText.Type;

export const SilanSpaceMountLabel = boundedTrimmed(80);
export type SilanSpaceMountLabel = typeof SilanSpaceMountLabel.Type;

const SilanSpaceFields = {
  title: SilanConversationTitle,
  goal: SilanSpaceGoal,
  progressSummary: Schema.NullOr(SilanSpaceProgressText),
  blocker: Schema.NullOr(SilanSpaceDetailText),
  nextStep: Schema.NullOr(SilanSpaceDetailText),
};

export const SilanSpace = Schema.Struct({
  id: SilanSpaceId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  authorPrincipalId: SilanPrincipalId,
  revision: SilanRevision,
  ...SilanSpaceFields,
  origin: SilanMemoryOrigin,
  status: SilanSpaceStatus,
  adopted: Schema.Boolean,
  originConversationId: Schema.NullOr(SilanConversationId),
  source: Schema.NullOr(SilanExperienceRef),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanSpace = typeof SilanSpace.Type;

export const SilanSpaceMountKind = Schema.Literals(["project"]);
export type SilanSpaceMountKind = typeof SilanSpaceMountKind.Type;

export const SilanSpaceMountStatus = Schema.Literals(["ready", "missing"]);
export type SilanSpaceMountStatus = typeof SilanSpaceMountStatus.Type;

export const SilanSpaceMount = Schema.Struct({
  id: SilanSpaceMountId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  spaceId: SilanSpaceId,
  revision: SilanRevision,
  kind: SilanSpaceMountKind,
  projectId: ProjectId,
  label: Schema.NullOr(SilanSpaceMountLabel),
  isDefault: Schema.Boolean,
  sortOrder: Schema.Finite,
  repoTitle: Schema.NullOr(Schema.String),
  workspaceRoot: Schema.NullOr(Schema.String),
  repoRoot: Schema.optionalKey(Schema.NullOr(Schema.String)),
  currentBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  defaultBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  needsRelink: Schema.optionalKey(Schema.Boolean),
  status: SilanSpaceMountStatus,
  missing: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanSpaceMount = typeof SilanSpaceMount.Type;

export const SilanSpaceEntry = Schema.Struct({
  ...SilanSpace.fields,
  mounts: Schema.Array(SilanSpaceMount),
});
export type SilanSpaceEntry = typeof SilanSpaceEntry.Type;

export const SilanMountableProject = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  workspaceRoot: Schema.String,
  mountedSpaceIds: Schema.Array(SilanSpaceId),
});
export type SilanMountableProject = typeof SilanMountableProject.Type;

export const SilanListSpacesInput = Schema.Struct({
  statuses: Schema.optionalKey(Schema.Array(SilanSpaceStatus).check(Schema.isMaxLength(5))),
  originConversationId: Schema.optionalKey(SilanConversationId),
  includeMounts: Schema.optionalKey(Schema.Boolean),
  before: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type SilanListSpacesInput = typeof SilanListSpacesInput.Type;

export const SilanListSpacesResult = Schema.Struct({
  entries: Schema.Array(SilanSpaceEntry),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type SilanListSpacesResult = typeof SilanListSpacesResult.Type;

export const SilanGetSpaceInput = Schema.Struct({
  spaceId: SilanSpaceId,
});
export type SilanGetSpaceInput = typeof SilanGetSpaceInput.Type;

export const SilanGetSpaceResult = Schema.Struct({
  space: SilanSpace,
  mounts: Schema.Array(SilanSpaceMount),
});
export type SilanGetSpaceResult = typeof SilanGetSpaceResult.Type;

const spaceTarget = {
  spaceId: SilanSpaceId,
  expectedRevision: SilanRevision,
};

export const SilanSpaceChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    spaceId: Schema.optionalKey(SilanSpaceId),
    title: SilanConversationTitle,
    goal: SilanSpaceGoal,
    progressSummary: Schema.optionalKey(Schema.NullOr(SilanSpaceProgressText)),
    blocker: Schema.optionalKey(Schema.NullOr(SilanSpaceDetailText)),
    nextStep: Schema.optionalKey(Schema.NullOr(SilanSpaceDetailText)),
    origin: Schema.optionalKey(SilanMemoryOrigin),
    sourceMessageId: Schema.optionalKey(SilanMessageId),
    bindOriginConversation: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("confirm"),
    ...spaceTarget,
    title: Schema.optionalKey(SilanConversationTitle),
    goal: Schema.optionalKey(SilanSpaceGoal),
    bindOriginConversation: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("revise"),
    ...spaceTarget,
    title: Schema.optionalKey(SilanConversationTitle),
    goal: Schema.optionalKey(SilanSpaceGoal),
    progressSummary: Schema.optionalKey(Schema.NullOr(SilanSpaceProgressText)),
    blocker: Schema.optionalKey(Schema.NullOr(SilanSpaceDetailText)),
    nextStep: Schema.optionalKey(Schema.NullOr(SilanSpaceDetailText)),
    sourceMessageId: Schema.optionalKey(SilanMessageId),
  }),
  Schema.Struct({
    action: Schema.Literals(["pause", "complete", "abandon", "reopen"]),
    ...spaceTarget,
  }),
]);
export type SilanSpaceChange = typeof SilanSpaceChange.Type;

export const SilanMutateSpaceInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: Schema.optionalKey(SilanConversationId),
  change: SilanSpaceChange,
});
export type SilanMutateSpaceInput = typeof SilanMutateSpaceInput.Type;

export const SilanMutateSpaceResult = Schema.Struct({
  receipt: SilanReceipt,
  space: SilanSpace,
  mounts: Schema.Array(SilanSpaceMount),
  boundConversation: Schema.optionalKey(SilanConversation),
  scopeContextEpoch: SilanScopeContextEpoch,
});
export type SilanMutateSpaceResult = typeof SilanMutateSpaceResult.Type;

export const SilanListMountableProjectsInput = Schema.Struct({
  spaceId: Schema.optionalKey(SilanSpaceId),
});
export type SilanListMountableProjectsInput = typeof SilanListMountableProjectsInput.Type;

export const SilanListMountableProjectsResult = Schema.Struct({
  projects: Schema.Array(SilanMountableProject),
});
export type SilanListMountableProjectsResult = typeof SilanListMountableProjectsResult.Type;

const mountTarget = {
  spaceId: SilanSpaceId,
  mountId: SilanSpaceMountId,
  expectedRevision: SilanRevision,
};

export const SilanSpaceMountChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("attachProject"),
    spaceId: SilanSpaceId,
    mountId: Schema.optionalKey(SilanSpaceMountId),
    projectId: ProjectId,
    label: Schema.optionalKey(Schema.NullOr(SilanSpaceMountLabel)),
    isDefault: Schema.optionalKey(Schema.Boolean),
    sortOrder: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    action: Schema.Literal("createAndAttachProject"),
    spaceId: SilanSpaceId,
    mountId: Schema.optionalKey(SilanSpaceMountId),
    workspaceRoot: boundedTrimmed(1_024),
    title: Schema.optionalKey(boundedTrimmed(256)),
    createWorkspaceRootIfMissing: Schema.optionalKey(Schema.Boolean),
    label: Schema.optionalKey(Schema.NullOr(SilanSpaceMountLabel)),
    isDefault: Schema.optionalKey(Schema.Boolean),
    sortOrder: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    action: Schema.Literal("updateMount"),
    ...mountTarget,
    label: Schema.optionalKey(Schema.NullOr(SilanSpaceMountLabel)),
    isDefault: Schema.optionalKey(Schema.Boolean),
    sortOrder: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    action: Schema.Literal("detachMount"),
    ...mountTarget,
  }),
  Schema.Struct({
    action: Schema.Literal("rebindMount"),
    ...mountTarget,
    projectId: Schema.optionalKey(ProjectId),
    workspaceRoot: Schema.optionalKey(boundedTrimmed(1_024)),
    title: Schema.optionalKey(boundedTrimmed(256)),
    createWorkspaceRootIfMissing: Schema.optionalKey(Schema.Boolean),
  }).check(
    Schema.makeFilter(
      ({ projectId, workspaceRoot }) =>
        projectId !== undefined ||
        workspaceRoot !== undefined ||
        "Expected either projectId or workspaceRoot",
    ),
  ),
]);
export type SilanSpaceMountChange = typeof SilanSpaceMountChange.Type;

export const SilanMutateSpaceMountInput = Schema.Struct({
  commandId: SilanCommandId,
  change: SilanSpaceMountChange,
});
export type SilanMutateSpaceMountInput = typeof SilanMutateSpaceMountInput.Type;

export const SilanMutateSpaceMountResult = Schema.Struct({
  receipt: SilanReceipt,
  spaceId: SilanSpaceId,
  mount: Schema.NullOr(SilanSpaceMount),
  mounts: Schema.Array(SilanSpaceMount),
});
export type SilanMutateSpaceMountResult = typeof SilanMutateSpaceMountResult.Type;

export class SilanSpaceError extends Schema.TaggedError<SilanSpaceError>()("SilanSpaceError", {
  reason: Schema.Literals([
    "sourceNotFound",
    "notFound",
    "mountNotFound",
    "mountExists",
    "projectNotFound",
    "reservedProject",
    "invalidWorkspace",
    "revisionConflict",
    "invalidChange",
    "projectFailed",
  ]),
  detail: Schema.optionalKey(Schema.String),
}) {
  override get message() {
    return this.detail ?? `Silan space error: ${this.reason}`;
  }
}

export const SilanSpaceReadError = Schema.Union([SilanAccessDeniedError, SilanSpaceError]);
export type SilanSpaceReadError = typeof SilanSpaceReadError.Type;

export const SilanSpaceMutationError = Schema.Union([
  ...SilanReadError.members,
  SilanSpaceError,
  SilanCommandConflictError,
]);
export type SilanSpaceMutationError = typeof SilanSpaceMutationError.Type;
