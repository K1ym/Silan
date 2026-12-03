import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanMemoryId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryAccessDenialReason,
  SilanMemoryEntry,
  SilanMemoryEntryKind,
  SilanMemoryGrantId,
  SilanMemoryScope,
} from "@t3tools/contracts/silan/memory";
import { SilanBotMemoryTemporal } from "@t3tools/contracts/silan/temporal";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import { SilanService } from "../../../silan/runtime/SilanService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const SilanBotMemoryVia = Schema.Literals([
  "owner",
  "silanDefault",
  "silanCrossSpace",
  "botOwn",
  "spaceMembership",
  "explicitGrant",
  "autoGrant",
  "userOverride",
]);

const SilanBotNoteRole = Schema.Literals(["spaceRules", "botSkill", "general"]);

export const SilanMemorySearchInput = Schema.Struct({
  query: TrimmedNonEmptyString,
  limit: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(25)),
  ),
});

export const SilanMemorySearchOutput = Schema.Struct({
  memories: Schema.Array(
    Schema.Struct({
      id: SilanMemoryId,
      revision: Schema.Int,
      scope: SilanMemoryScope,
      kind: SilanMemoryEntryKind,
      summary: Schema.String,
      updatedAt: Schema.String,
      via: SilanBotMemoryVia,
      grantId: Schema.optional(SilanMemoryGrantId),
    }),
  ),
  noteSections: Schema.Array(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      noteRole: SilanBotNoteRole,
      sectionId: Schema.String,
      heading: Schema.String,
      preview: Schema.String,
      byteLength: Schema.Int,
    }),
  ),
});

export const SilanMemoryOpenInput = Schema.Struct({
  memoryIds: Schema.optional(Schema.Array(SilanMemoryId).check(Schema.isMaxLength(8))),
  noteObjectId: Schema.optional(SilanWorkObjectId),
  noteSectionId: Schema.optional(TrimmedNonEmptyString),
});

export const SilanMemoryOpenOutput = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      entry: SilanMemoryEntry,
      temporal: Schema.optional(SilanBotMemoryTemporal),
      via: SilanBotMemoryVia,
      grantId: Schema.optional(SilanMemoryGrantId),
    }),
  ),
  noteSection: Schema.optional(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      noteRole: SilanBotNoteRole,
      noteRevision: Schema.Int,
      spaceId: Schema.NullOr(SilanSpaceId),
      botId: Schema.NullOr(SilanBotId),
      sectionId: Schema.String,
      heading: Schema.String,
      preview: Schema.String,
      blockIds: Schema.Array(Schema.String),
      byteLength: Schema.Int,
      markdown: Schema.String,
    }),
  ),
  notFound: Schema.Array(Schema.String),
  denied: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      reason: SilanMemoryAccessDenialReason,
    }),
  ),
});

const dependencies = [McpInvocationContext.McpInvocationContext, SilanService];
const botRead = {
  dependencies,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
};

export const SilanMemoryToolkit = Toolkit.make(
  Tool.make("silan_memory_search", {
    ...botRead,
    description:
      "Search the calling Bot's accessible memories and linked note sections (own memories, current Space memories/rules, and active Silan grants). Returns L1 summaries only.",
    parameters: SilanMemorySearchInput,
    success: SilanMemorySearchOutput,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("silan_memory_open", {
    ...botRead,
    description:
      "Open full memory entries by memoryIds (up to 8) and/or a specific section of an accessible Bot skill note or Space rules note by noteObjectId and noteSectionId.",
    parameters: SilanMemoryOpenInput,
    success: SilanMemoryOpenOutput,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
