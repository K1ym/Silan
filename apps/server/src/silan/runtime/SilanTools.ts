// @effect-diagnostics nodeBuiltinImport:off - the snapshot must inspect and read the same no-follow file descriptor.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { ProjectId } from "@t3tools/contracts";
import {
  SilanBotProjectRole,
  SilanBotTemplateId,
  SilanBotTenancy,
  type SilanBotRpcError,
  type SilanListBotTemplatesResult,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanCreateFromTemplateRunResult,
  SilanProposeFromRunResult,
} from "../execution/SilanBotService.ts";
import {
  SilanConversationId,
  SilanSpaceId,
  isWellFormedUnicode,
  type SilanMessageId,
  type SilanUnderstanding,
} from "@t3tools/contracts/silan/domain";
import type { SilanListMountableProjectsResult } from "@t3tools/contracts/silan/spaces";
import {
  silanInferenceCategories,
  silanWorkingRuleKeys,
  silanWorkingRuleValues,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MATERIAL_MAX_BYTES,
  SILAN_PLAN_MAX_STEPS,
  SILAN_PLAN_MAX_STEP_LENGTH,
  SilanRunPlan,
  SilanMaterialInput,
  SilanListUnderstandingInput,
  SilanUnderstandingChange,
  SilanUnderstandingRevision,
  SilanWorkingRuleProposal,
  SilanMemoryChange,
  SilanMatterChange,
  SilanListMattersInput,
  type SilanListMattersResult,
  type SilanMatterMutationError,
  type SilanMutateMatterResult,
  type SilanMemoryMutationError,
  type SilanMutateMemoryResult,
  type SilanMutateUnderstandingResult,
  type SilanUnderstandingMutationError,
  type SilanReadError,
  type SilanRunActivity,
  SilanSetConversationTitleInput,
  type SilanSetConversationTitleResult,
  type SilanMutationError,
  SilanRunRequestError,
} from "@t3tools/contracts/silan/protocol";
import {
  SilanCreateNotePageInput,
  SilanCreateNoteBlockInput,
  SilanDeleteNoteBlocksInput,
  SilanExportNoteMarkdownInput,
  SilanFindNotePagesInput,
  SilanImportNoteMarkdownInput,
  SilanMoveNoteBlocksInput,
  SilanMoveNotePageInput,
  SilanNoteBlockPatch,
  SilanSetNotePageLifecycleInput,
  SilanUpdateNoteBlocksInput,
  SilanUpdateNotePageInput,
  type SilanExportNoteMarkdownResult,
  type SilanFindNotePagesResult,
  type SilanMutateNotesResult,
  type SilanNoteMutationError,
  type SilanNoteReadError,
} from "@t3tools/contracts/silan/notes";
import {
  SILAN_WORK_FILE_PREVIEW_BYTES,
  SILAN_WORK_MAX_BUDGET,
  SILAN_WORK_MAX_CRITERIA,
  SILAN_WORK_MAX_CRITERION_LENGTH,
  SILAN_WORK_MAX_EVIDENCE_LENGTH,
  SilanReadWorkFile,
  type SilanReadWorkFileResult,
  SilanRecordWorkJudgement,
  SilanWorkResultTarget,
  SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
  SILAN_WORK_MAX_GOAL_LENGTH,
  SILAN_WORK_MAX_INPUTS,
  SILAN_WORK_MAX_MINUTES,
  SilanStartWorkInput,
  SilanCancelWorkInput,
  SilanWorkId,
  type SilanWork,
  SilanWorkCategory,
  SilanWorkProposal,
  type SilanDecideWorkResult,
  type SilanWorkRpcError,
} from "@t3tools/contracts/silan/work";
import { SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath, isWindowsDrivePath } from "@t3tools/shared/path";
import { stableStringify } from "@t3tools/shared/relaySigning";
import type * as ServerConfig from "../../config.ts";
import type {
  SilanWorkspaceFileGrant,
  SilanModelToolCall,
  SilanModelToolDefinition,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import {
  bytes,
  estimateSilanToolResult,
  utf8Prefix,
  type CurrentSpaceContext,
} from "../context/SilanContext.ts";
import type { SilanMaterial } from "../foundation/SilanRunStore.ts";
import type {
  SilanConversationSearchCursor,
  SilanFindConversationsResult,
} from "../foundation/SilanStore.ts";
import { normalizeMatterTitle } from "../memory/SilanMatters.ts";

const MAX_PAGE_BYTES = 4_096;
const RECALL_PAGE_BYTES = 512;
const MAX_RESULT_TOKENS = 24_576;
const rememberDirective =
  /(?:remember|commemorate)\b|(?:请\s*|請\s*)?(?:记住|記住)|覚えて|기억해|recuerd[ae]\b|garde\b|merk\b|lembre\b|запомни\b/u;
const memoryDirective = {
  record: new RegExp(
    /(?:save|record|keep|preserve)\b[^.!?。！？\n]*\b(?:memor(?:y|ies)|remembrance|memento|keepsake|moment|witness|for later)\b/u
      .source +
      "|" +
      rememberDirective.source,
    "u",
  ),
  revise:
    /(?:revise|update|correct|replace|edit)\b[^.!?。！？\n]*\b(?:memor(?:y|ies)|remembrance|memento|keepsake|witness)\b/u,
};
const understandingDirective = {
  record: new RegExp(
    /(?:save|record|note|keep)\b[^.!?。！？\n]*\b(?:understanding|preference|in mind|for (?:this|future) conversations?)\b|(?:(?:going forward|from now on)[,\s]+|always\s+)(?:address|answer|ask|call|format|give|keep|refer|reply|respond|show|use|write)\b|(?:en adelante|a partir de ahora|désormais|künftig|daqui em diante)\b|以后|以後|从今|從今|今後|앞으로|впредь/u
      .source +
      "|" +
      rememberDirective.source,
    "u",
  ),
  revise:
    /(?:revise|update|correct|replace|edit)\b[^.!?。！？\n]*\b(?:understanding|preference)\b/u,
};
const matterDirective = {
  create: /(?:create|leave|keep|save|record|start|open|add|track)\b[^.!?。！？\n]*\bmatter\b/u,
  revise: /(?:revise|update|correct|rename|edit)\b/u,
  pause: /(?:pause|defer|put\b[^.!?。！？\n]*\bon hold)\b/u,
  complete: /(?:complete|close|finish|mark\b[^.!?。！？\n]*\bcomplete)\b/u,
  abandon: /(?:abandon|drop|discard)\b/u,
  reopen: /(?:reopen|resume)\b/u,
};
const candidateMatter =
  /\bcandidate\b[^.!?。！？\n]*\bmatter\b|\bmatter\b[^.!?。！？\n]*\b(?:just|only) a lead\b/iu;

function hasUserDirective(text: string, directive: RegExp, quote = text) {
  const pattern = new RegExp(
    String.raw`(?:^|[.!?]\s+|[。！？]|\r?\n)\s*((?:please\s+|(?:can|could|would|will) you\s+|i(?:['’]d like| (?:just )?want| would like) (?:you )?to\s+|let['’]s\s+)*(?:${directive.source}))`,
    "giu",
  );
  for (const match of text.matchAll(pattern)) {
    const clause = match[1]!;
    const index = match.index + match[0].length - clause.length;
    const start = text.lastIndexOf(quote, index);
    if (start >= 0 && start + quote.length >= index + clause.length) return true;
  }
  return false;
}
const correctionRequest = {
  retract:
    /\b(?:retract|withdraw|forget|remove|delete|discard|drop|take back|no longer)\b|撤回|撤销|撤銷|删除|刪除|忘掉|不再保留/,
  block:
    /\b(?:stop inferring|never infer|do not infer|don't infer|don’t infer|stop learning|block|do not learn|don't learn|don’t learn)\b|别再推断|別再推斷|不要推断|不要推斷|禁止推断|禁止推斷/,
};
const idProperty = { type: "string" };
const revisionProperty = { type: "integer", minimum: 1 };
const blockIdsProperty = {
  type: "array",
  items: idProperty,
  minItems: 1,
  maxItems: 32,
  uniqueItems: true,
};
const cursorProperties = {
  objectId: idProperty,
  blockIds: blockIdsProperty,
  revision: revisionProperty,
  offset: { type: "integer", minimum: 0 },
  lossOffset: { type: "integer", minimum: 0 },
};
const noteBlockKinds = SilanCreateNoteBlockInput.fields.kind.schema.literals;
const noteBlockColors = SilanNoteBlockPatch.fields.color.schema.literals;

const workPathProperty = { type: "string" };
const workResultProperties = {
  workId: idProperty,
  expectedRevision: revisionProperty,
  attempt: revisionProperty,
};
const workResultRequired = ["workId", "expectedRevision", "attempt"];
const workEvidenceProperty = { type: "string", maxLength: SILAN_WORK_MAX_EVIDENCE_LENGTH };
export const proposeMcpWriteTool = {
  name: "proposeMcpWrite",
  description:
    "Propose one external MCP write. Use the server and tool names supplied by the owner, specify the exact arguments, and explain the intended effect in the goal. Pending writes surface in chat and Now (此刻). askUser true keeps it pending for the user; false self-approves inside the configured delegation scope (see the Work guidance). Always give a one-line approvalReason and declare every matching actions label.",
  parameters: {
    type: "object",
    properties: {
      server: { type: "string" },
      tool: { type: "string" },
      arguments: { type: "object" },
      goal: { type: "string" },
      askUser: {
        type: "boolean",
        description:
          "true keeps it pending for the user; false self-approves within the configured scope.",
      },
      approvalReason: {
        type: "string",
        minLength: 1,
        maxLength: SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
        description: "One line: why you asked, or why you self-approved.",
      },
      actions: {
        type: "array",
        items: { enum: SilanWorkAction.literals },
        maxItems: SilanWorkAction.literals.length,
        uniqueItems: true,
        description: "Action labels the write performs; send or pay match user askBefore rules.",
      },
    },
    required: ["server", "tool", "arguments", "goal", "askUser", "approvalReason"],
    additionalProperties: false,
  },
} satisfies SilanModelToolDefinition;

const toolInventory = [
  {
    access: "serial",
    name: "delegateSubtask",
    description:
      "Ask a helper to analyze a narrow question using only the excerpts you supply. Returns a summary and the excerpts it inspected. Share only material needed for the question.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", minLength: 1, maxLength: 512 },
        materials: { type: "array", maxItems: 4, items: { type: "string", maxLength: 1024 } },
      },
      required: ["task", "materials"],
      additionalProperties: false,
    },
  },
  {
    name: "inspectMaterial",
    access: "readOnly",
    description:
      "Read an attachment by id. An id findConversations returned this run opens that earlier conversation's attachment, and the result names it in fromConversationId.",
    parameters: {
      type: "object",
      properties: {
        materialId: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 4, maximum: MAX_PAGE_BYTES },
      },
      required: ["materialId"],
      additionalProperties: false,
    },
  },
  {
    name: "setConversationTitle",
    access: "write",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 256 },
        expectedRevision: { type: "integer", minimum: 1 },
      },
      required: ["title", "expectedRevision"],
      additionalProperties: false,
    },
  },
  {
    name: "listUnderstanding",
    access: "readOnly",
    parameters: {
      type: "object",
      properties: { before: { type: "integer", minimum: 1 } },
      additionalProperties: false,
    },
  },
  {
    name: "changeUnderstanding",
    access: "write",
    description:
      "For revise, copy understandingId and expectedRevision from listUnderstanding, keep the target scope, set origin to userStated, and copy just the replacement statement verbatim into text. Use quote for exact evidence from the current message.",
    parameters: {
      type: "object",
      properties: {
        action: { enum: ["record", "revise", "retract", "block"] },
        quote: { type: "string", minLength: 1, maxLength: 240 },
        text: { type: "string", minLength: 1, maxLength: 400 },
        scope: { enum: ["conversation", "owner"] },
        origin: { enum: ["userStated", "silanInferred", "thirdPartyClaim"] },
        understandingId: { type: "string" },
        matterId: { type: "string" },
        inferenceCategory: { enum: silanInferenceCategories },
        expectedRevision: { type: "integer", minimum: 1 },
      },
      required: ["action", "quote"],
      additionalProperties: false,
    },
  },
  {
    name: "proposeWork",
    access: "write",
    description:
      "Propose delegated Work. Pending Work surfaces in chat and Now (此刻); self-approved shows as Decided for you. askUser true keeps it pending for the user; false self-approves inside the configured delegation scope (see the Work guidance). Always give a one-line approvalReason and declare every matching actions label. Include acceptance criteria and read/write scope for file results. Use only material IDs the user attached or referenced this turn. Set includePinnedNote for their attached Notes selection and matterId for the active matter they named.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 256 },
        goal: {
          type: "string",
          minLength: 1,
          maxLength: SILAN_WORK_MAX_GOAL_LENGTH,
          description:
            "The executor sees only this; quote the user's exact specifications verbatim.",
        },
        askUser: {
          type: "boolean",
          description:
            "true keeps it pending for the user; false self-approves within the configured scope.",
        },
        approvalReason: {
          type: "string",
          minLength: 1,
          maxLength: SILAN_WORK_MAX_APPROVAL_REASON_LENGTH,
          description: "One line: why you asked, or why you self-approved.",
        },
        actions: {
          type: "array",
          items: { enum: SilanWorkAction.literals },
          maxItems: SilanWorkAction.literals.length,
          uniqueItems: true,
          description:
            "Action labels the Work performs; send, pay or deleteOutsideWorkdir match user askBefore rules.",
        },
        categories: {
          type: "array",
          items: { enum: SilanWorkCategory.literals },
          minItems: 1,
          maxItems: SilanWorkCategory.literals.length,
          uniqueItems: true,
        },
        budget: {
          type: "integer",
          minimum: 1,
          maximum: SILAN_WORK_MAX_BUDGET,
          description: "Attempts; a self-approval narrows it to the configured cap.",
        },
        expiresInMinutes: {
          type: "integer",
          minimum: 1,
          maximum: SILAN_WORK_MAX_MINUTES,
          description: "Work lifetime; a self-approval narrows it to the configured cap.",
        },
        acceptance: {
          type: "array",
          minItems: 1,
          maxItems: SILAN_WORK_MAX_CRITERIA,
          items: {
            type: "object",
            properties: {
              description: {
                type: "string",
                minLength: 1,
                maxLength: SILAN_WORK_MAX_CRITERION_LENGTH,
              },
              check: {
                type: "object",
                properties: {
                  kind: {
                    enum: ["fileExists", "csvColumns", "csvRowCount", "textContains", "jsonParses"],
                  },
                  path: workPathProperty,
                  columns: { type: "array", items: { type: "string" } },
                  min: { type: "integer", minimum: 0 },
                  max: { type: "integer", minimum: 0 },
                  text: workEvidenceProperty,
                },
                required: ["kind", "path"],
                additionalProperties: false,
                description:
                  "Relative to the attempt workspace. Use columns, min or max, or text for the corresponding check.",
              },
            },
            required: ["description"],
            additionalProperties: false,
          },
        },
        includePinnedNote: { type: "boolean" },
        matterId: { type: "string" },
        target: {
          enum: ["mountedRepo", "sandbox"],
          description:
            "mountedRepo runs in a Space mount (挂载); sandbox runs in an isolated scratch workspace.",
        },
        spaceId: { ...idProperty, description: "Target Space ID (空间)." },
        mountId: { ...idProperty, description: "Target mount ID (挂载) from currentSpace.mounts." },
        botId: {
          type: "string",
          description: "Active Bot ID from availableBots when delegating to a specific Bot.",
        },
        projectId: {
          type: "string",
          description: "Target repository mount ID (挂载 inside a Space / 空间).",
        },
        materialIds: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 128 },
          maxItems: SILAN_WORK_MAX_INPUTS,
          uniqueItems: true,
        },
      },
      required: [
        "title",
        "goal",
        "askUser",
        "approvalReason",
        "categories",
        "budget",
        "expiresInMinutes",
        "acceptance",
      ],
      additionalProperties: false,
    },
  },
  {
    name: "listBotTemplates",
    access: "readOnly",
    description:
      "List the built-in Bot templates (id, localized name/summary, avatar preset, default role/access, category) before recruiting or creating a Bot from a template.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "createBotFromTemplate",
    access: "write",
    description:
      "Create and immediately enable a Bot from one of the built-in templates when the user explicitly asks to create a Bot from a template. If no coding provider is ready yet, returns a structured setup card instead of creating the Bot.",
    parameters: {
      type: "object",
      properties: {
        templateId: { type: "string", minLength: 1, maxLength: 64 },
        locale: { enum: ["en", "zh"] },
        name: { type: "string", minLength: 1, maxLength: 80 },
        avatarPresetId: { type: "string", minLength: 1, maxLength: 64 },
        summary: { type: "string", minLength: 1, maxLength: 240 },
        instructions: { type: "string", maxLength: 4_000 },
        tenancy: {
          enum: ["permanent", "temporary"],
          description: "permanent = 常驻; temporary = 临时来帮忙.",
        },
        suggestedSpaces: {
          type: "array",
          maxItems: 8,
          description: "Spaces (空间) and roles to join immediately.",
          items: {
            type: "object",
            properties: {
              spaceId: { type: "string" },
              role: {
                enum: ["lead", "member", "reviewer"],
                description: "lead = 主责; member = 成员; reviewer = 审查.",
              },
            },
            required: ["spaceId", "role"],
            additionalProperties: false,
          },
        },
      },
      required: ["templateId"],
      additionalProperties: false,
    },
  },
  {
    name: "proposeBot",
    access: "write",
    description:
      "Propose recruiting a new Bot collaborator; renders an inline editable draft card in chat and in Now (此刻) waiting for the user to adjust and enable it. If no coding provider is ready, returns a setup card instead. Never claim the Bot is active until enabled.",
    parameters: {
      type: "object",
      properties: {
        templateId: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description: "Optional built-in template id from listBotTemplates.",
        },
        avatarPresetId: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description:
            "Optional avatar preset id (for example eng, qa, des, res, doc, tr, sec, ops).",
        },
        name: { type: "string", minLength: 1, maxLength: 80 },
        summary: { type: "string", minLength: 1, maxLength: 240 },
        instructions: { type: "string", maxLength: 4_000 },
        rationale: { type: "string", minLength: 1, maxLength: 400 },
        tenancy: {
          enum: ["permanent", "temporary"],
          description: "permanent = 常驻; temporary = 临时来帮忙.",
        },
        suggestedProjects: {
          type: "array",
          maxItems: 8,
          description: "Suggested repository mounts (挂载) and roles.",
          items: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              role: {
                enum: ["lead", "member", "reviewer"],
                description: "lead = 主责; member = 成员; reviewer = 审查.",
              },
            },
            required: ["projectId", "role"],
            additionalProperties: false,
          },
        },
        suggestedSpaces: {
          type: "array",
          maxItems: 8,
          description: "Suggested Spaces (空间) and roles.",
          items: {
            type: "object",
            properties: {
              spaceId: { type: "string" },
              role: {
                enum: ["lead", "member", "reviewer"],
                description: "lead = 主责; member = 成员; reviewer = 审查.",
              },
            },
            required: ["spaceId", "role"],
            additionalProperties: false,
          },
        },
      },
      required: ["name", "summary", "rationale", "tenancy"],
      additionalProperties: false,
    },
  },
  {
    name: "startWork",
    access: "write",
    description:
      "Start approved Work with the selected provider instance and model; prefer Codex when enabled. Repair verificationFailed or boundaryViolation results within the remaining budget; you may add a short repairNote saying what the next attempt must fix. A repairNote cannot change the directory, executor, budget or approved scope. Correcting how the goal restated the user's words is a repair; when what the user wants changes, propose new Work.",
    parameters: {
      type: "object",
      properties: {
        workId: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
        instanceId: { type: "string" },
        model: { type: "string", minLength: 1, maxLength: 256 },
        repairNote: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description:
            "Repair only: a short clarification appended to the original goal for this attempt. Name the part of the goal it corrects, and quote the user's exact words for any specification.",
        },
      },
      required: ["workId", "expectedRevision", "instanceId", "model"],
      additionalProperties: false,
    },
  },
  {
    name: "checkWork",
    access: "readOnly",
    description: "Read Work status, events and evidence. Omit workId for recent Work.",
    parameters: {
      type: "object",
      properties: { workId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "cancelWork",
    access: "write",
    description: "Cancel an active attempt when the user asks.",
    parameters: {
      type: "object",
      properties: {
        workId: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
        attempt: { type: "integer", minimum: 1 },
      },
      required: ["workId", "expectedRevision", "attempt"],
      additionalProperties: false,
    },
  },
  {
    name: "verifyWork",
    access: "write",
    description:
      "Run approved machine checks on the executed attempt. Results surface in chat and Now (此刻) for user acceptance. Report failed checks with evidence.",
    parameters: {
      type: "object",
      properties: workResultProperties,
      required: workResultRequired,
      additionalProperties: false,
    },
  },
  {
    name: "readWorkFile",
    access: "readOnly",
    description: `Read up to ${SILAN_WORK_FILE_PREVIEW_BYTES} UTF-8 bytes from a recorded result file.`,
    parameters: {
      type: "object",
      properties: { ...workResultProperties, path: workPathProperty },
      required: [...workResultRequired, "path"],
      additionalProperties: false,
    },
  },
  {
    name: "recordJudgement",
    access: "write",
    description:
      "Judge a needsJudgement criterion by zero-based index using an exact quote, path and hash from readWorkFile.",
    parameters: {
      type: "object",
      properties: {
        ...workResultProperties,
        path: workPathProperty,
        criterion: { type: "integer", minimum: 0, maximum: SILAN_WORK_MAX_CRITERIA - 1 },
        outcome: { enum: ["pass", "fail"] },
        sha256: idProperty,
        quote: workEvidenceProperty,
      },
      required: [...workResultRequired, "path", "criterion", "outcome", "sha256", "quote"],
      additionalProperties: false,
    },
  },
  {
    name: "proposeWorkingRule",
    access: "write",
    description:
      "Use statusDraft for status updates and progress reports such as a cutover verification report. Use document for other written artifacts, reply for conversational replies, and code for code.",
    parameters: {
      type: "object",
      properties: {
        ruleKey: { enum: silanWorkingRuleKeys },
        ruleValue: { enum: silanWorkingRuleValues },
        sourceMessageId: { type: "string" },
        quote: { type: "string", minLength: 1, maxLength: 240 },
        origin: { enum: ["silanInferred", "userStated"] },
      },
      required: ["ruleKey", "ruleValue", "sourceMessageId", "quote", "origin"],
      additionalProperties: false,
    },
  },
  {
    name: "changeMemory",
    access: "write",
    parameters: {
      type: "object",
      properties: {
        action: { enum: ["record", "revise"] },
        quote: { type: "string", minLength: 1, maxLength: 240 },
        text: { type: "string", minLength: 1, maxLength: 400 },
        kind: { enum: ["practical", "commemorative", "witness"] },
        origin: { enum: ["userStated", "silanInferred"] },
        memoryId: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
      },
      required: ["action", "quote", "text", "kind"],
      additionalProperties: false,
    },
  },
  {
    name: "findConversations",
    access: "readOnly",
    description:
      'List this owner\'s other conversations, most recent first: title, last activity, the latest user and reply excerpts, run status, and attachment names and ids. Use it when the user refers to earlier work ("last time", "continue", "上次", "继续", "之前") so you can check what was done instead of claiming there is no record. Pass a listed attachment id to inspectMaterial in this run to read it. Do not use it for questions that do not mention earlier work.',
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          maxLength: 512,
          description:
            "Optional words; each must appear in the title, a user message, or an attachment name.",
        },
        limit: { type: "integer", minimum: 1, maximum: 8 },
        before: {
          type: "string",
          maxLength: 256,
          description: "Pass the previous result's nextCursor to page older conversations.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "listMatters",
    access: "readOnly",
    parameters: {
      type: "object",
      properties: { before: { type: "integer", minimum: 1 } },
      additionalProperties: false,
    },
  },
  {
    name: "changeMatter",
    access: "write",
    parameters: {
      type: "object",
      properties: {
        action: { enum: ["create", "revise", "pause", "complete", "abandon", "reopen"] },
        quote: { type: "string", minLength: 1, maxLength: 240 },
        matterId: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
        title: { type: "string", maxLength: 256 },
        summary: { type: "string", maxLength: 400 },
        openQuestion: { type: ["string", "null"], maxLength: 400 },
        origin: { enum: ["userStated", "silanInferred"] },
        linkConversation: { type: "boolean" },
      },
      required: ["action", "quote"],
      additionalProperties: false,
    },
  },
  {
    name: "findNotes",
    access: "readOnly",
    description:
      "Search active Notes pages by title, or list them. Use the exact title the user named to resolve an append target.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 512 },
        after: idProperty,
        limit: { type: "integer", minimum: 1, maximum: 32 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "readNote",
    access: "readOnly",
    description:
      "Read a page or selected blocks as Markdown. Supply the reference revision and block IDs when reading a selection. Continue with nextCursor.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        blockIds: blockIdsProperty,
        expectedRevision: revisionProperty,
        cursor: {
          type: "object",
          properties: cursorProperties,
          required: ["objectId", "revision", "offset", "lossOffset"],
          additionalProperties: false,
        },
        limitBytes: { type: "integer", minimum: 4, maximum: 8192 },
      },
      required: ["objectId"],
      additionalProperties: false,
    },
  },
  {
    name: "createNote",
    access: "write",
    description: "Create a new empty Notes page when the user asks for one.",
    parameters: {
      type: "object",
      properties: { title: { type: "string", minLength: 1, maxLength: 512 } },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "appendToNote",
    access: "write",
    description:
      "Append Markdown or one text block to a user-referenced page or one you created in this conversation. On revision conflict, read the latest revision and decide again before appending.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        markdown: { type: "string", minLength: 1, maxLength: 16_384 },
        text: { type: "string", minLength: 1, maxLength: 16_384 },
        kind: { enum: noteBlockKinds },
        parentBlockId: idProperty,
        afterBlockId: idProperty,
      },
      required: ["objectId", "expectedRevision"],
      additionalProperties: false,
    },
  },
  {
    name: "updateNote",
    access: "write",
    description:
      "Change a Notes page's title, icon or favorite flag in place. At least one is required. On revision conflict, read the latest revision and decide again.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        title: { type: "string", minLength: 1, maxLength: 512 },
        icon: { type: "string", maxLength: 64 },
        favorite: { type: "boolean" },
      },
      required: ["objectId", "expectedRevision"],
      additionalProperties: false,
    },
  },
  {
    name: "moveNote",
    access: "write",
    description:
      "Move a Notes page under another page (parentId) or back to the top level (parentId null), optionally at rowOrder. Moving a page into itself or its own subtree is refused.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        parentId: { anyOf: [idProperty, { type: "null" }] },
        rowOrder: { anyOf: [{ type: "number" }, { type: "null" }] },
      },
      required: ["objectId", "expectedRevision", "parentId"],
      additionalProperties: false,
    },
  },
  {
    name: "setNoteLifecycle",
    access: "write",
    description:
      "Archive, trash or restore a Notes page: lifecycle is archived, trashed or active. Trashing or archiving detaches sub-pages; restoring an archived page needs a current expectedRevision.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        lifecycle: { enum: ["archived", "trashed", "active"] },
      },
      required: ["objectId", "expectedRevision", "lifecycle"],
      additionalProperties: false,
    },
  },
  {
    name: "updateNoteBlocks",
    access: "write",
    description:
      "Rewrite existing blocks of a Notes page in place by blockId: set text (or one-block markdown), kind, checked, language, color or icon. Block ids stay stable; siblings are untouched.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        blocks: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          items: {
            type: "object",
            properties: {
              blockId: idProperty,
              text: { type: "string", maxLength: 16_384 },
              markdown: { type: "string", maxLength: 16_384 },
              kind: { enum: noteBlockKinds },
              checked: { type: "boolean" },
              language: { type: "string", maxLength: 64 },
              color: { enum: noteBlockColors },
              icon: { type: "string", maxLength: 64 },
            },
            required: ["blockId"],
            additionalProperties: false,
          },
        },
      },
      required: ["objectId", "expectedRevision", "blocks"],
      additionalProperties: false,
    },
  },
  {
    name: "deleteNoteBlocks",
    access: "write",
    description:
      "Delete blocks and their nested children from a Notes page. The page keeps one empty paragraph when emptied.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        blockIds: blockIdsProperty,
      },
      required: ["objectId", "expectedRevision", "blockIds"],
      additionalProperties: false,
    },
  },
  {
    name: "moveNoteBlocks",
    access: "write",
    description:
      "Move blocks within a Notes page: under a parent block (parentBlockId), or before/after a sibling (beforeBlockId/afterBlockId). Exactly one anchor; moving a block into its own subtree is refused.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        blockIds: blockIdsProperty,
        parentBlockId: idProperty,
        beforeBlockId: idProperty,
        afterBlockId: idProperty,
      },
      required: ["objectId", "expectedRevision", "blockIds"],
      additionalProperties: false,
    },
  },
  {
    name: "updatePlan",
    access: "write",
    description:
      "Use only for multi-step work. Save a short ordered checklist for this run. Send the full revised list to change steps or mark progress.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          minItems: 1,
          maxItems: SILAN_PLAN_MAX_STEPS,
          items: {
            type: "object",
            properties: {
              step: { type: "string", minLength: 1, maxLength: SILAN_PLAN_MAX_STEP_LENGTH },
              status: { enum: SilanRunPlan.value.fields.status.literals },
            },
            required: ["step", "status"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
  },
  {
    name: "recallToolResult",
    access: "readOnly",
    description:
      "Read a page of a compacted tool result from this run by its id. Use nextOffset to continue. Ids still in context or already recalled answer with a status instead of a page.",
    parameters: {
      type: "object",
      properties: {
        id: idProperty,
        offset: { type: "integer", minimum: 0 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
] as const satisfies ReadonlyArray<
  SilanModelToolDefinition & { access: "readOnly" | "write" | "serial" }
>;

export const SILAN_TOOLS: ReadonlyArray<SilanModelToolDefinition> = toolInventory.map(
  ({ access: _access, ...definition }) => definition,
);
const toolAccess = new Map<string, "readOnly" | "write" | "serial">(
  toolInventory.map(({ name, access }) => [name, access]),
);
const noteWriteTools = new Set([
  "appendToNote",
  "updateNote",
  "moveNote",
  "setNoteLifecycle",
  "updateNoteBlocks",
  "deleteNoteBlocks",
  "moveNoteBlocks",
]);

export function isReadOnlySilanTool(call: SilanModelToolCall) {
  return toolAccess.get(call.toolName) === "readOnly";
}

export function isWriteSilanTool(call: SilanModelToolCall) {
  return toolAccess.get(call.toolName) === "write";
}

const noteArgs = { onExcessProperty: "error" } as const;
const decodePlan = Schema.decodeUnknownResult(Schema.Struct({ steps: SilanRunPlan }), noteArgs);
const decodeRecall = Schema.decodeUnknownResult(
  Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^r[0-9]+\.[0-9]+$/u)),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  noteArgs,
);
const decodeFindNotes = Schema.decodeUnknownResult(SilanFindNotePagesInput, noteArgs);
const decodeReadNote = Schema.decodeUnknownResult(SilanExportNoteMarkdownInput, noteArgs);
const CreateNoteArguments = Schema.Struct({ title: SilanCreateNotePageInput.fields.title });
const decodeCreateNote = Schema.decodeUnknownResult(CreateNoteArguments, noteArgs);
const { commandId: _blockCommandId, ...blockFields } = SilanCreateNoteBlockInput.fields;
const { commandId: _importCommandId, ...importFields } = SilanImportNoteMarkdownInput.fields;
const { commandId: _updatePageCommandId, ...updatePageFields } = SilanUpdateNotePageInput.fields;
const { commandId: _movePageCommandId, ...movePageFields } = SilanMoveNotePageInput.fields;
const { commandId: _lifecycleCommandId, ...lifecycleFields } =
  SilanSetNotePageLifecycleInput.fields;
const { commandId: _updateBlocksCommandId, ...updateBlocksFields } =
  SilanUpdateNoteBlocksInput.fields;
const { commandId: _deleteBlocksCommandId, ...deleteBlocksFields } =
  SilanDeleteNoteBlocksInput.fields;
const { commandId: _moveBlocksCommandId, ...moveBlocksFields } = SilanMoveNoteBlocksInput.fields;
const AppendNoteArguments = Schema.Union([
  Schema.Struct(blockFields).check(
    Schema.makeFilter((input) => !(input.parentBlockId && input.afterBlockId)),
  ),
  Schema.Struct(importFields),
  Schema.Struct(updatePageFields).check(
    Schema.makeFilter(
      (input) =>
        input.title !== undefined ||
        input.icon !== undefined ||
        input.favorite !== undefined ||
        "updateNote changes at least one of title, icon or favorite",
    ),
  ),
  Schema.Struct(movePageFields),
  Schema.Struct(lifecycleFields),
  Schema.Struct(updateBlocksFields),
  Schema.Struct(deleteBlocksFields),
  Schema.Struct(moveBlocksFields).check(
    Schema.makeFilter((input) => {
      const anchors = [input.parentBlockId, input.beforeBlockId, input.afterBlockId].filter(
        (anchor) => anchor !== undefined,
      ).length;
      return (
        anchors === 1 ||
        "moveNoteBlocks takes exactly one of parentBlockId, beforeBlockId or afterBlockId"
      );
    }),
  ),
]);
const decodeAppendNote = Schema.decodeUnknownResult(AppendNoteArguments, noteArgs);
type NoteActions = {
  readonly findNotes: (
    input: SilanFindNotePagesInput,
  ) => Effect.Effect<SilanFindNotePagesResult, SilanNoteReadError>;
  readonly readNote: (
    input: SilanExportNoteMarkdownInput,
  ) => Effect.Effect<SilanExportNoteMarkdownResult, SilanNoteReadError>;
  readonly createNote: (
    input: typeof CreateNoteArguments.Type,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
  readonly appendToNote: (
    input: typeof AppendNoteArguments.Type,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
};

function noteError(error: SilanNoteMutationError) {
  switch (error._tag) {
    case "SilanRevisionConflictError":
      return {
        error: error._tag,
        objectId: error.objectId,
        expectedRevision: error.expectedRevision,
        actualRevision: error.actualRevision,
      };
    case "SilanNoteError":
      return { error: error._tag, reason: error.reason };
    default:
      return { error: error._tag };
  }
}

const Arguments = Schema.Struct({
  materialId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 32_768 }))),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: MAX_PAGE_BYTES })),
  ),
});
const decode = Schema.decodeUnknownResult(Arguments, { onExcessProperty: "error" });
const TitleArguments = Schema.Struct({
  title: SilanSetConversationTitleInput.fields.title,
  expectedRevision: SilanSetConversationTitleInput.fields.expectedRevision,
});
const decodeTitle = Schema.decodeUnknownResult(TitleArguments, { onExcessProperty: "error" });
const decodeList = Schema.decodeUnknownResult(
  Schema.Struct({ before: SilanListUnderstandingInput.fields.before }),
  { onExcessProperty: "error" },
);
const decodeChange = Schema.decodeUnknownResult(SilanUnderstandingChange, {
  onExcessProperty: "error",
});
const decodeRevision = Schema.decodeUnknownResult(SilanUnderstandingRevision, {
  onExcessProperty: "error",
});
const formatChangeIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => {
    if (issue._tag === "MissingKey") return "is required";
    if (issue._tag === "UnexpectedKey") return "is not supported";
    return "has an invalid value";
  },
  checkHook: () => "has an invalid value",
});
const CreateBotFromTemplateArguments = Schema.Struct({
  templateId: SilanBotTemplateId,
  locale: Schema.optionalKey(Schema.Literals(["en", "zh"])),
  name: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  avatarPresetId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240))),
  instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  tenancy: Schema.optionalKey(SilanBotTenancy),
  suggestedSpaces: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        spaceId: SilanSpaceId,
        role: SilanBotProjectRole,
      }),
    ).check(Schema.isMaxLength(8)),
  ),
});
const decodeCreateBotFromTemplate = Schema.decodeUnknownResult(CreateBotFromTemplateArguments, {
  onExcessProperty: "error",
});
const decodeListBotTemplates = Schema.decodeUnknownResult(Schema.Struct({}), {
  onExcessProperty: "error",
});
const ProposeBotArguments = Schema.Struct({
  templateId: Schema.optionalKey(SilanBotTemplateId),
  avatarPresetId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  rationale: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
  tenancy: SilanBotTenancy,
  suggestedProjects: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        projectId: ProjectId,
        role: SilanBotProjectRole,
      }),
    ).check(Schema.isMaxLength(8)),
  ),
  suggestedSpaces: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        spaceId: SilanSpaceId,
        role: SilanBotProjectRole,
      }),
    ).check(Schema.isMaxLength(8)),
  ),
});
const decodeProposeBot = Schema.decodeUnknownResult(ProposeBotArguments, {
  onExcessProperty: "error",
});
const decodeWorkProposal = Schema.decodeUnknownResult(SilanWorkProposal, {
  onExcessProperty: "error",
});
const WorkStartArguments = Schema.Struct({
  workId: SilanStartWorkInput.fields.workId,
  expectedRevision: SilanStartWorkInput.fields.expectedRevision,
  instanceId: SilanStartWorkInput.fields.instanceId,
  model: SilanStartWorkInput.fields.model,
  repairNote: SilanStartWorkInput.fields.repairNote,
});
const WorkCancelArguments = Schema.Struct({
  workId: SilanCancelWorkInput.fields.workId,
  expectedRevision: SilanCancelWorkInput.fields.expectedRevision,
  attempt: SilanCancelWorkInput.fields.attempt,
});
const decodeWorkStart = Schema.decodeUnknownResult(WorkStartArguments, {
  onExcessProperty: "error",
});
const decodeWorkCancel = Schema.decodeUnknownResult(WorkCancelArguments, {
  onExcessProperty: "error",
});
const decodeWorkCheck = Schema.decodeUnknownResult(
  Schema.Struct({ workId: Schema.optionalKey(SilanWorkId) }),
  { onExcessProperty: "error" },
);
const decodeVerifyWork = Schema.decodeUnknownResult(SilanWorkResultTarget, noteArgs);
const decodeReadWorkFile = Schema.decodeUnknownResult(SilanReadWorkFile, noteArgs);
const decodeJudgement = Schema.decodeUnknownResult(SilanRecordWorkJudgement, noteArgs);

function workToolView(
  {
    id,
    status,
    title,
    revision,
    botId,
    spaceId,
    mountId,
    projectId,
    delegation,
    acceptance,
    budget,
    approval,
  }: SilanWork,
  summary = false,
) {
  const result = delegation?.result;
  return {
    workId: id,
    status,
    title,
    revision,
    ...(botId ? { botId } : {}),
    ...(spaceId ? { spaceId } : {}),
    ...(mountId ? { mountId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(approval
      ? {
          approval: {
            by: approval.by,
            decision: approval.decision,
            ...(approval.pendingReasons ? { pendingReasons: approval.pendingReasons } : {}),
            ...(approval.matchedAskRule ? { matchedRule: approval.matchedAskRule } : {}),
            ...(approval.clamped ? { clamped: approval.clamped } : {}),
            ...(approval.selectedInstanceId
              ? {
                  selectedInstanceId: approval.selectedInstanceId,
                  ...(approval.selectedModel ? { selectedModel: approval.selectedModel } : {}),
                }
              : {}),
            ...(approval.boundary ? { boundary: approval.boundary.summary } : {}),
          },
        }
      : {}),
    remainingAttempts: Math.max(0, budget - (delegation?.attempt ?? 0)),
    ...(approval?.boundary ? { boundary: { summary: approval.boundary.summary } } : {}),
    ...(!summary && acceptance ? { acceptance } : {}),
    ...(delegation
      ? {
          delegation: {
            status: delegation.status,
            attempt: delegation.attempt,
            instanceId: delegation.instanceId,
            model: delegation.actualModel ?? delegation.model,
            ...(delegation.runId ? { threadId: delegation.threadId } : {}),
            ...(!summary ? { events: delegation.events.slice(-4) } : {}),
            ...(result
              ? {
                  result: {
                    status: result.status === "awaitingVerification" ? "executed" : result.status,
                    ...(!summary
                      ? {
                          files: result.files,
                          filesTruncated: result.filesTruncated,
                          finalMessage: result.finalMessage.slice(0, 1_000),
                          ...(result.verification ? { verification: result.verification } : {}),
                        }
                      : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

const decodeWorkingRule = Schema.decodeUnknownResult(SilanWorkingRuleProposal, {
  onExcessProperty: "error",
});
const decodeMemoryChange = Schema.decodeUnknownResult(SilanMemoryChange, {
  onExcessProperty: "error",
});
const decodeListMatters = Schema.decodeUnknownResult(SilanListMattersInput, {
  onExcessProperty: "error",
});
const FindConversationsArguments = Schema.Struct({
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  before: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});
const decodeFindConversations = Schema.decodeUnknownResult(FindConversationsArguments, noteArgs);
const searchCursor = Schema.fromJsonString(Schema.Struct({ a: Schema.String, c: Schema.String }));
const decodeSearchCursor = Schema.decodeUnknownResult(searchCursor);
const encodeSearchCursor = Schema.encodeSync(searchCursor);
const decodeMatterChange = Schema.decodeUnknownResult(SilanMatterChange, {
  onExcessProperty: "error",
});
const encodeToolResult = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const protectedSegment =
  /^(?:\.env(?:\.|$)|\.t3code$|\.git$|\.ssh$|\.gnupg$|\.aws$|\.azure$|\.kube$|\.codex$|\.claude$|\.config$|\.docker$|\.npmrc$|\.netrc$|_netrc$|\.git-credentials$)|\.(?:pem|key|p12|pfx)$/i;
const reservedSegment =
  /[<>:"|?*\u0000-\u001f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const isMaterialInput = Schema.is(SilanMaterialInput);

function withinRoot(path: string, root: string) {
  const relative = NodePath.relative(root, path);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

export const snapshotWorkspaceFile = Effect.fn("SilanTools.snapshotWorkspaceFile")(function* (
  grant: SilanWorkspaceFileGrant,
  config:
    | Pick<
        ServerConfig.ServerConfig["Service"],
        "stateDir" | "secretsDir" | "providerStatusCacheDir"
      >
    | undefined,
) {
  const invalid = () => new SilanRunRequestError({ reason: "invalidMaterials" });
  const platform = yield* HostProcess.Platform;
  const { directory, relativePath } = grant;
  const segments = relativePath.split(/[/\\]/u);
  if (
    !config ||
    !NodePath.isAbsolute(directory) ||
    (platform === "win32" && !isWindowsDrivePath(directory)) ||
    isNetworkPath(directory) ||
    !isWellFormedUnicode(directory) ||
    !isWellFormedUnicode(relativePath) ||
    directory.slice(NodePath.parse(directory).root.length).includes(":") ||
    directory.split(/[/\\]/u).includes("..") ||
    segments.some(
      (segment) => !segment || segment === "." || segment === ".." || reservedSegment.test(segment),
    )
  )
    return yield* invalid();

  const selected = NodePath.resolve(directory);
  const candidate = NodePath.join(selected, ...segments);
  const deniedRoots = [
    config.stateDir,
    config.secretsDir,
    config.providerStatusCacheDir,
    "/dev",
    "/proc",
    "/sys",
    "/etc",
    "/run",
    "/var/run",
    "/private/etc",
    "/private/var/run",
  ];
  const isProtected = (path: string) =>
    path.split(/[/\\]/u).some((segment) => protectedSegment.test(segment)) ||
    /(?:^|[/\\])\.t3[/\\](?!(?:projects|worktrees)[/\\])/i.test(path) ||
    deniedRoots.some((root) => withinRoot(path, root));

  if (isProtected(candidate)) return yield* invalid();

  return yield* Effect.tryPromise({
    try: async () => {
      const before = await NodeFSP.lstat(candidate);
      if (!before.isFile() || before.nlink !== 1 || before.size > SILAN_MATERIAL_MAX_BYTES)
        throw invalid();
      const resolved = await NodeFSP.realpath(candidate);
      if (
        isNetworkPath(resolved) ||
        isProtected(resolved) ||
        !withinRoot(resolved, selected) ||
        NodePath.relative(resolved, candidate) !== ""
      )
        throw invalid();
      const handle = await NodeFSP.open(
        candidate,
        NodeFS.constants.O_RDONLY |
          (NodeFS.constants.O_NONBLOCK ?? 0) |
          (NodeFS.constants.O_NOFOLLOW ?? 0),
      );
      try {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.dev !== before.dev ||
          stat.ino !== before.ino ||
          stat.nlink !== 1 ||
          stat.size > SILAN_MATERIAL_MAX_BYTES
        )
          throw invalid();
        const content = Buffer.alloc(SILAN_MATERIAL_MAX_BYTES + 1);
        let offset = 0;
        while (offset < content.length) {
          const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        if (offset > SILAN_MATERIAL_MAX_BYTES) throw invalid();
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          content.subarray(0, offset),
        );
        const snapshot = { name: segments.at(-1) ?? "", text };
        if (!isMaterialInput(snapshot)) throw invalid();
        return snapshot;
      } finally {
        await handle.close();
      }
    },
    catch: invalid,
  });
});

export function materialMetadata({ materialId, name, revision, digest, text }: SilanMaterial) {
  return { materialId, name, revision, digest, sizeBytes: bytes(text) };
}

function privateMatterCall({ toolName, arguments: args }: SilanModelToolCall) {
  return toolName === "changeMatter" && args.action === "create" && args.origin === "silanInferred";
}

export function writeCallTarget(call: SilanModelToolCall) {
  const { toolName, arguments: args } = call;
  switch (toolName) {
    case "changeUnderstanding":
      if (args.action === "record") {
        if (args.origin === "userStated")
          return [args.action, args.origin, args.scope, args.matterId];
        const category = args.origin === "thirdPartyClaim" ? "thirdParty" : args.inferenceCategory;
        return [args.action, category ?? "personal"];
      }
      if (args.action === "revise") return [args.action, args.understandingId, args.scope];
      return [args.action, args.understandingId];
    case "changeMemory":
      return [args.action, args.action === "record" ? args.kind : args.memoryId];
    case "changeMatter":
      if (privateMatterCall(call) && typeof args.title === "string") {
        return [args.action, normalizeMatterTitle(args.title)];
      }
      return [args.action, args.action === "create" ? args.title : args.matterId];
    case "setConversationTitle":
      return [];
    case "proposeWorkingRule":
      return [args.ruleKey];
    case "createNote":
      return [args.title];
    case "appendToNote":
    case "updateNote":
    case "moveNote":
    case "setNoteLifecycle":
    case "updateNoteBlocks":
    case "deleteNoteBlocks":
    case "moveNoteBlocks":
      return [args.objectId];
    case "proposeWork":
      return [args.matterId, args.title];
    case "proposeBot":
      return [args.name];
    case "createBotFromTemplate":
      return [args.templateId, args.name];
    case "startWork":
      return [args.workId];
    case "cancelWork":
    case "verifyWork":
      return [args.workId, args.attempt];
    case "recordJudgement":
      return [args.workId, args.attempt, args.criterion];
  }
}

export function writeCallFingerprint(
  call: SilanModelToolCall,
  target: ReturnType<typeof writeCallTarget>,
) {
  if (target === undefined) return undefined;
  return stableStringify([
    call.toolName,
    privateMatterCall(call) ? [call.arguments.origin, ...target] : call.arguments,
  ]);
}

function privateUnderstandingCall(call: SilanModelToolCall) {
  return (
    call.toolName === "changeUnderstanding" &&
    (call.arguments.origin === "silanInferred" || call.arguments.origin === "thirdPartyClaim")
  );
}

export function summarizeSilanToolTarget(value: unknown, maxChars = 120): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

export function toolResult(
  call: SilanModelToolCall,
  body: Record<string, unknown>,
  activity?: SilanRunActivity,
  redactCall = false,
  target?: string,
) {
  let error = typeof body.error === "string" ? body.error : undefined;
  let content = encodeToolResult(body);
  let resultTokens = estimateSilanToolResult(content);
  if (resultTokens > MAX_RESULT_TOKENS) {
    error = "resultTooLarge";
    content = encodeToolResult({
      error,
      message: "This tool result exceeded the size limit. Request a smaller page if available.",
    });
    resultTokens = estimateSilanToolResult(content);
  }
  return {
    redactCall,
    resultTokens,
    response: { role: "tool" as const, toolCallId: call.toolCallId, content },
    activity: error
      ? {
          kind: "tool" as const,
          tool: call.toolName,
          ...(target === undefined ? {} : { target }),
          error,
        }
      : activity,
  };
}

export function silanToolTimeout(call: SilanModelToolCall) {
  return toolResult(
    call,
    { error: "toolTimeout", message: "This tool did not finish within its time limit." },
    undefined,
    privateUnderstandingCall(call) ||
      call.toolName === "changeMemory" ||
      call.toolName === "changeMatter",
  );
}

export function silanRecoveredTool(call: SilanModelToolCall, recovery: "committed" | "unknown") {
  return toolResult(
    call,
    {
      recovery,
      message:
        recovery === "committed"
          ? "This action committed before the interruption and was not repeated. Read the current state if you need details."
          : "This external action may have taken effect. It was not repeated. Check Work and tell the user what still needs verification.",
    },
    undefined,
    privateUnderstandingCall(call) ||
      call.toolName === "changeMemory" ||
      call.toolName === "changeMatter",
  );
}

function resultPage(value: string, offset: number, limit: number) {
  const data = new TextEncoder().encode(value);
  if (offset > data.length || ((data[offset] ?? 0) & 0xc0) === 0x80) return undefined;
  let end = Math.min(offset + limit, data.length);
  while (((data[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(data.subarray(offset, end));
  return { offset, text, nextOffset: end < data.length ? end : null, end };
}

export const executeSilanTool = Effect.fn("SilanTools.execute")(function* (
  call: SilanModelToolCall,
  actions: {
    readonly repeated: boolean;
    readonly recallToolResult: (
      id: string,
    ) => "inContext" | "alreadyRecalled" | { readonly content: string } | undefined;
    readonly notes: NoteActions;
    readonly proposeWork: (
      input: SilanWorkProposal,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly currentSpace?: CurrentSpaceContext | undefined;
    readonly listMountableProjects?: () => Effect.Effect<
      SilanListMountableProjectsResult,
      SilanReadError
    >;
    readonly listBotTemplates?: () => Effect.Effect<SilanListBotTemplatesResult, SilanReadError>;
    readonly createBotFromTemplate?: (
      input: typeof CreateBotFromTemplateArguments.Type,
    ) => Effect.Effect<SilanCreateFromTemplateRunResult, SilanBotRpcError>;
    readonly proposeBot: (
      input: typeof ProposeBotArguments.Type,
    ) => Effect.Effect<SilanProposeFromRunResult, SilanBotRpcError>;
    readonly startWork: (
      input: typeof WorkStartArguments.Type,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly checkWork: (
      workId?: SilanWorkId,
    ) => Effect.Effect<ReadonlyArray<SilanWork>, SilanWorkRpcError>;
    readonly cancelWork: (
      input: typeof WorkCancelArguments.Type,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly verifyWork: (
      input: SilanWorkResultTarget,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly readWorkFile: (
      input: SilanReadWorkFile,
    ) => Effect.Effect<SilanReadWorkFileResult, SilanWorkRpcError>;
    readonly recordJudgement: (
      input: SilanRecordWorkJudgement,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly userEvidence: { readonly id: SilanMessageId; readonly text: string };
    readonly listUnderstanding: (before: number | undefined) => Effect.Effect<
      {
        readonly understandings: ReadonlyArray<SilanUnderstanding>;
        readonly nextCursor: number | null;
      },
      SilanReadError
    >;
    readonly changeUnderstanding: (
      change: Exclude<
        SilanUnderstandingChange,
        { readonly action: "pause" | "resume" | "setSpace" }
      >,
    ) => Effect.Effect<SilanMutateUnderstandingResult, SilanUnderstandingMutationError>;
    readonly findConversations: (
      input: typeof FindConversationsArguments.Type & {
        readonly cursor?: SilanConversationSearchCursor;
      },
    ) => Effect.Effect<SilanFindConversationsResult, SilanReadError>;
    readonly listMatters: (
      before: number | undefined,
    ) => Effect.Effect<SilanListMattersResult, SilanReadError>;
    readonly changeMatter: (
      change: SilanMatterChange,
    ) => Effect.Effect<SilanMutateMatterResult, SilanMatterMutationError>;
    readonly changeMemory: (
      change: Extract<SilanMemoryChange, { kind: string }>,
    ) => Effect.Effect<SilanMutateMemoryResult, SilanMemoryMutationError>;
    readonly loadMaterial: (id: string) => Effect.Effect<
      | {
          readonly material: SilanMaterial;
          readonly fromConversationId?: SilanConversationId;
        }
      | undefined,
      "denied" | "failed"
    >;
    readonly setConversationTitle: (
      input: typeof TitleArguments.Type,
    ) => Effect.Effect<SilanSetConversationTitleResult, SilanMutationError>;
  },
) {
  const respond = (
    body: Record<string, unknown>,
    activity?: SilanRunActivity,
    redactCall = false,
    target?: string,
  ) => toolResult(call, body, activity, redactCall, target);
  const privateUnderstanding = privateUnderstandingCall(call);
  const privateMatter = privateMatterCall(call);
  if (actions.repeated) {
    return respond(
      {
        error: "repeatedToolCall",
        message: "Stop repeating this call and answer or try something different.",
      },
      undefined,
      privateUnderstanding || privateMatter,
    );
  }
  if (call.toolName === "updatePlan") {
    const result = decodePlan(call.arguments);
    if (Result.isFailure(result)) return respond({ error: "invalidArguments" });
    const { steps } = result.success;
    return respond({ updated: true, steps }, { kind: "plan", steps });
  }
  if (call.toolName === "recallToolResult") {
    const result = decodeRecall(call.arguments);
    if (Result.isFailure(result)) return respond({ error: "invalidArguments" });
    const { id, offset = 0 } = result.success;
    const cached = actions.recallToolResult(id);
    if (cached === undefined) return respond({ error: "toolResultNotFound" }, undefined, false, id);
    if (cached === "inContext") {
      return respond(
        {
          id,
          status: "inContext",
          message: "This result is still in context; read it there.",
        },
        { kind: "tool", tool: "recallToolResult", target: id },
      );
    }
    if (cached === "alreadyRecalled") {
      return respond(
        {
          id,
          status: "alreadyRecalled",
          message: "This result was already recalled in this run and is still in context.",
        },
        { kind: "tool", tool: "recallToolResult", target: id },
      );
    }
    const page = resultPage(cached.content, offset, RECALL_PAGE_BYTES);
    if (page === undefined) return respond({ error: "invalidOffset" }, undefined, false, id);
    return respond(
      { id, offset, text: page.text, nextOffset: page.nextOffset },
      { kind: "tool", tool: "recallToolResult", target: id },
    );
  }
  if (call.toolName === "proposeWork") {
    const input = decodeWorkProposal(call.arguments);
    if (Result.isFailure(input) || !input.success.acceptance) {
      return respond({
        error: "invalidArguments",
        message:
          "acceptance is required; each item needs a description and a check object ({kind, path} plus columns, min/max or text).",
      });
    }
    const proposalTarget = summarizeSilanToolTarget(input.success.title);
    const result = yield* Effect.result(actions.proposeWork(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanWorkError" && error.reason === "mountRequired") {
        const mountables = actions.listMountableProjects
          ? yield* actions.listMountableProjects().pipe(
              Effect.map(({ projects }) => projects),
              Effect.orElseSucceed(() => []),
            )
          : [];
        return respond(
          {
            error: error.reason,
            ...(actions.currentSpace ? { spaceId: actions.currentSpace.spaceId } : {}),
            mountableProjects: mountables.map(({ projectId, title, workspaceRoot }) => ({
              projectId,
              title,
              workspaceRoot,
            })),
            message:
              "This Space has no mount (挂载) yet. Ask the user which repository to mount before delegating code work, or pass target='sandbox' for an isolated scratch task.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "ambiguousMount") {
        return respond(
          {
            error: error.reason,
            ...(actions.currentSpace
              ? {
                  spaceId: actions.currentSpace.spaceId,
                  mounts: actions.currentSpace.mounts.filter((mount) => mount.status === "ready"),
                }
              : {}),
            message:
              "This Space has multiple mounted repositories. Specify mountId from the active Space's mounts (or ask the user which repository to target) and retry proposeWork.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "mountMissing") {
        return respond(
          {
            error: error.reason,
            message:
              "The selected mount (挂载) is missing or no longer available. Ask the user to rebind it or add another mount in this Space.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "crossSpaceForbidden") {
        return respond(
          {
            error: error.reason,
            message:
              "The requested Space, mount, repository, or Bot is outside the active Space. Only use mounts and Bots belonging to the active Space.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      if (error._tag === "SilanWorkError" && error.reason === "invalidScope") {
        return respond(
          {
            error: error.reason,
            message:
              "Acceptance criteria need the read category alongside write, and matterId must name an active matter. Fix the proposal and resend it.",
          },
          undefined,
          false,
          proposalTarget,
        );
      }
      return respond(
        { error: error._tag === "SilanWorkError" ? error.reason : error._tag },
        undefined,
        false,
        proposalTarget,
      );
    }
    const { id, status, title, expiresAt, approval, botId, spaceId, mountId, projectId } =
      result.success.work;
    const workTarget = summarizeSilanToolTarget(title);
    return respond(
      {
        workId: id,
        status,
        expiresAt,
        ...(botId ? { botId } : {}),
        ...(spaceId ? { spaceId } : {}),
        ...(mountId ? { mountId } : {}),
        ...(projectId ? { projectId } : {}),
        ...(approval
          ? {
              approval: {
                by: approval.by,
                decision: approval.decision,
                ...(approval.pendingReasons ? { pendingReasons: approval.pendingReasons } : {}),
                ...(approval.matchedAskRule ? { matchedRule: approval.matchedAskRule } : {}),
                ...(approval.clamped ? { clamped: approval.clamped } : {}),
              },
            }
          : {}),
        message:
          status === "approved"
            ? "Self-approved (shown as 「替你定的」 with Undo in chat). Call startWork to begin it."
            : "Shown in chat and in Now (「此刻」) waiting for the user's Allow / No. Explain why in plain words (no raw rule or enum codes) and do not start it.",
      },
      {
        kind: "tool",
        tool: "proposeWork",
        ...(workTarget === undefined ? {} : { target: workTarget }),
        mutating: true,
      },
    );
  }
  if (call.toolName === "listBotTemplates") {
    const input = decodeListBotTemplates(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    if (!actions.listBotTemplates) return respond({ error: "unavailable" });
    const result = yield* Effect.result(actions.listBotTemplates());
    if (Result.isFailure(result)) {
      return respond({ error: result.failure._tag });
    }
    return respond(
      {
        templates: result.success.templates.map((template) => ({
          id: template.id,
          name: template.name,
          summary: template.summary,
          avatarPresetId: template.avatarPresetId,
          defaultAccess: template.defaultAccess,
          defaultRole: template.defaultRole,
          defaultTenancy: template.defaultTenancy,
          category: template.category,
        })),
      },
      { kind: "tool", tool: "listBotTemplates" },
    );
  }
  if (call.toolName === "createBotFromTemplate") {
    const input = decodeCreateBotFromTemplate(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    if (!actions.createBotFromTemplate) return respond({ error: "unavailable" });
    const result = yield* Effect.result(actions.createBotFromTemplate(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanBotError" && error.reason === "providerUnavailable") {
        return respond({
          error: error.reason,
          message:
            "No ready coding provider is available right now. Tell the user plainly to install or sign in to one in Settings → Coding providers (设置 → 编码 Provider), and do not claim a Bot was created.",
        });
      }
      return respond({ error: error._tag === "SilanBotError" ? error.reason : error._tag });
    }
    if (result.success.kind === "needsCodingProvider") {
      const { card } = result.success;
      return respond(
        {
          status: "needsCodingProvider",
          reason: "providerUnavailable",
          card,
          message:
            "No ready coding provider is available right now. A setup card has been shown inline in chat so the user can install or sign in to a coding provider (or open Settings → Coding providers / 设置 → 编码 Provider). Do not claim a Bot was created, and never ask the user to paste credentials into chat.",
        },
        { kind: "providerSetup", reason: "needsCodingProvider", card },
      );
    }
    const { bot } = result.success.result;
    return respond(
      {
        botId: bot.id,
        name: bot.name,
        status: bot.lifecycle,
        ...(bot.templateId ? { templateId: bot.templateId } : {}),
        message:
          "Bot created and enabled from the selected template. Describe its role plainly without raw enum names.",
      },
      { kind: "tool", tool: "createBotFromTemplate", target: bot.name, mutating: true },
    );
  }
  if (call.toolName === "proposeBot") {
    const input = decodeProposeBot(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(actions.proposeBot(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanBotError" && error.reason === "providerUnavailable") {
        return respond({
          error: error.reason,
          message:
            "No ready coding provider is available right now. Tell the user plainly to install or sign in to one in Settings → Coding providers (设置 → 编码 Provider), and do not claim a Bot was proposed.",
        });
      }
      return respond({ error: error._tag === "SilanBotError" ? error.reason : error._tag });
    }
    if (result.success.kind === "needsCodingProvider") {
      const { card } = result.success;
      return respond(
        {
          status: "needsCodingProvider",
          reason: "providerUnavailable",
          card,
          message:
            "No ready coding provider is available right now. A setup card has been shown inline in chat so the user can install or sign in to a coding provider (or open Settings → Coding providers / 设置 → 编码 Provider). Do not claim a Bot was proposed, and never ask the user to paste credentials into chat.",
        },
        { kind: "providerSetup", reason: "needsCodingProvider", card },
      );
    }
    const {
      result: { bot },
      draft,
    } = result.success;
    return respond(
      {
        botId: bot.id,
        name: bot.name,
        status: bot.lifecycle,
        draft,
        message:
          "Editable Bot draft card shown inline in chat (and in Now / 「此刻」), waiting for the user to review, adjust, and enable it. Describe its role and whether it is permanent (常驻) or temporary (临时来帮忙) in plain words without raw enum names, and wait for acceptance before delegating Work to it.",
      },
      { kind: "bot", action: "propose", botId: bot.id, name: bot.name, draft },
    );
  }
  if (
    call.toolName === "startWork" ||
    call.toolName === "checkWork" ||
    call.toolName === "cancelWork"
  ) {
    const operation =
      call.toolName === "startWork"
        ? Result.map(decodeWorkStart(call.arguments), (input) =>
            actions.startWork(input).pipe(Effect.map(({ work }) => [work])),
          )
        : call.toolName === "cancelWork"
          ? Result.map(decodeWorkCancel(call.arguments), (input) =>
              actions.cancelWork(input).pipe(Effect.map(({ work }) => [work])),
            )
          : Result.map(decodeWorkCheck(call.arguments), ({ workId }) => actions.checkWork(workId));
    const recentWork = () =>
      Effect.map(Effect.result(actions.checkWork(undefined)), (listed) =>
        Result.isSuccess(listed)
          ? { works: listed.success.map((work) => workToolView(work, true)) }
          : {},
      );
    if (Result.isFailure(operation)) {
      return respond(
        call.toolName === "checkWork"
          ? {
              error: "invalidArguments",
              hint: "Omit workId to list recent Work; never guess an id.",
              ...(yield* recentWork()),
            }
          : { error: "invalidArguments" },
      );
    }
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (
        call.toolName === "checkWork" &&
        error._tag === "SilanWorkError" &&
        error.reason === "notFound"
      ) {
        return respond({
          error: "unknownWorkId",
          hint: "Omit workId to list recent Work; never guess an id.",
          ...(yield* recentWork()),
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "outOfScope") {
        return respond({
          error: error.reason,
          message:
            "The configured delegation scope no longer permits this Work. Leave it for the user and say so.",
        });
      }
      if (error._tag === "SilanWorkError" && error.reason === "executorMismatch") {
        return respond({
          error: error.reason,
          message:
            "This Work's approval is bound to the executor recorded on it. Call checkWork to read selectedInstanceId and start with that one.",
        });
      }
      return respond({ error: error._tag === "SilanWorkError" ? error.reason : error._tag });
    }
    const summary = call.toolName === "checkWork" && call.arguments.workId === undefined;
    const works = result.success.map((work) => workToolView(work, summary));
    const workTarget =
      call.toolName === "checkWork"
        ? works.length === 1
          ? summarizeSilanToolTarget(works[0]?.title)
          : undefined
        : summarizeSilanToolTarget(works[0]?.title);
    return respond(
      {
        works,
        ...(call.toolName === "startWork" && works[0]?.status === "proposed"
          ? {
              message:
                "A configured askBefore rule matched, so this Work is now waiting in chat and Now (「此刻」) for the user's approval. Explain which rule matched in plain words and do not retry startWork until it is approved.",
            }
          : {}),
      },
      {
        kind: "tool",
        tool: call.toolName,
        ...(workTarget === undefined ? {} : { target: workTarget }),
        ...(call.toolName === "checkWork" ? {} : { mutating: true as const }),
      },
    );
  }
  if (call.toolName === "verifyWork" || call.toolName === "recordJudgement") {
    const verification =
      call.toolName === "verifyWork" ? decodeVerifyWork(call.arguments) : undefined;
    const operation = verification
      ? Result.map(verification, actions.verifyWork)
      : Result.map(decodeJudgement(call.arguments), actions.recordJudgement);
    if (Result.isFailure(operation)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (
        verification &&
        Result.isSuccess(verification) &&
        error._tag === "SilanWorkError" &&
        (error.reason === "revisionConflict" || error.reason === "invalidResultState")
      ) {
        const current = yield* Effect.result(actions.checkWork(verification.success.workId));
        const work = Result.isSuccess(current) ? current.success[0] : undefined;
        if (work) {
          const { revision, delegation } = work;
          const resultStatus = delegation?.result?.status;
          const canVerify =
            work.status === "approved" &&
            delegation?.status === "executed" &&
            resultStatus &&
            resultStatus !== "userAccepted" &&
            resultStatus !== "userRejected";
          return respond({
            error: error.reason,
            actualRevision: revision,
            attempt: delegation?.attempt ?? null,
            status: delegation?.status ?? work.status,
            message: canVerify
              ? `Use expectedRevision ${revision} and attempt ${delegation.attempt} for the current executed result.`
              : `The current Work revision is ${revision}. Verify only an approved, executed attempt awaiting acceptance.`,
          });
        }
      }
      return respond({ error: error._tag === "SilanWorkError" ? error.reason : error._tag });
    }
    const workTarget = summarizeSilanToolTarget(result.success.work.title);
    return respond(workToolView(result.success.work), {
      kind: "tool",
      tool: call.toolName,
      ...(workTarget === undefined ? {} : { target: workTarget }),
      mutating: true,
    });
  }
  if (call.toolName === "readWorkFile") {
    const input = decodeReadWorkFile(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    const fileTarget = summarizeSilanToolTarget(input.success.path);
    const result = yield* Effect.result(actions.readWorkFile(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      return respond(
        { error: error._tag === "SilanWorkError" ? error.reason : error._tag },
        undefined,
        false,
        fileTarget,
      );
    }
    return respond(
      { ...result.success },
      {
        kind: "tool",
        tool: "readWorkFile",
        ...(fileTarget === undefined ? {} : { target: fileTarget }),
      },
    );
  }
  if (call.toolName === "findNotes" || call.toolName === "readNote") {
    const operation: Result.Result<
      Effect.Effect<Record<string, unknown>, SilanNoteReadError>,
      Schema.SchemaError
    > = call.toolName === "findNotes"
      ? Result.map(decodeFindNotes(call.arguments), actions.notes.findNotes)
      : Result.map(decodeReadNote(call.arguments), actions.notes.readNote);
    if (Result.isFailure(operation)) return respond({ error: "invalidArguments" });
    const queryTarget =
      call.toolName === "findNotes" ? summarizeSilanToolTarget(call.arguments.query) : undefined;
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) {
      return respond(noteError(result.failure), undefined, false, queryTarget);
    }
    const noteTarget =
      call.toolName === "readNote" ? summarizeSilanToolTarget(result.success.title) : queryTarget;
    return respond(result.success, {
      kind: "tool",
      tool: call.toolName,
      ...(noteTarget === undefined ? {} : { target: noteTarget }),
    });
  }
  if (call.toolName === "createNote" || noteWriteTools.has(call.toolName)) {
    const operation =
      call.toolName === "createNote"
        ? Result.map(decodeCreateNote(call.arguments), actions.notes.createNote)
        : Result.map(decodeAppendNote(call.arguments), actions.notes.appendToNote);
    if (Result.isFailure(operation)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) return respond(noteError(result.failure));
    const { objectId, revision } = result.success.changes[0]!;
    return respond({
      objectId,
      revision,
      ...(result.success.createdBlockIds ? { blockIds: result.success.createdBlockIds } : {}),
    });
  }
  if (call.toolName === "setConversationTitle") {
    const decoded = decodeTitle(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(actions.setConversationTitle(decoded.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "SilanValidationError" && error.reason === "customTitle")
        return respond({ error: "customTitle" });
      return respond(
        error._tag === "SilanRevisionConflictError"
          ? {
              error: error._tag,
              expectedRevision: error.expectedRevision,
              actualRevision: error.actualRevision,
            }
          : { error: error._tag },
      );
    }
    const { title, revision } = result.success.conversation;
    return respond({ title, revision });
  }
  if (call.toolName === "listUnderstanding") {
    const decoded = decodeList(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(actions.listUnderstanding(decoded.success.before));
    if (Result.isFailure(result)) return respond({ error: result.failure._tag });
    return respond(
      {
        entries: result.success.understandings.map(
          ({ id, revision, text, scope, origin, status }) => ({
            id,
            revision,
            text: utf8Prefix(text, 240),
            scope,
            origin,
            status,
          }),
        ),
        nextCursor: result.success.nextCursor,
      },
      { kind: "tool", tool: call.toolName },
    );
  }
  if (call.toolName === "proposeWorkingRule") {
    const decoded = decodeWorkingRule(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(
      actions.changeUnderstanding({ action: "proposeRule", ...decoded.success }),
    );
    if (Result.isFailure(result)) {
      const { failure } = result;
      return respond({
        error: failure._tag === "SilanUnderstandingError" ? failure.reason : failure._tag,
      });
    }
    return respond({ saved: true });
  }
  if (call.toolName === "changeUnderstanding") {
    const { quote, ...args } = call.arguments;
    const invalid = (message: string) =>
      respond({ error: "invalidArguments", message }, undefined, privateUnderstanding);
    if (
      typeof quote !== "string" ||
      quote.trim().length === 0 ||
      quote.length > 240 ||
      !actions.userEvidence.text.includes(quote)
    ) {
      return invalid(
        "quote must be an exact excerpt of 1 to 240 characters from the current user message.",
      );
    }
    if ("confirm" in args) return invalid("confirm is only available in the Understanding panel.");
    if ("sourceMessageId" in args)
      return invalid("sourceMessageId is set automatically for this tool.");
    if (
      args.action === "unblock" ||
      args.action === "proposeRule" ||
      args.action === "pause" ||
      args.action === "resume" ||
      args.action === "setSpace"
    )
      return invalid("action must be record, revise, retract or block.");
    const correction =
      args.action === "retract" || args.action === "block" ? args.action : undefined;
    if (correction && !correctionRequest[correction].test(quote.toLowerCase())) {
      return invalid(`quote must include the user's explicit request to ${correction}.`);
    }
    const decoded = (args.action === "revise" ? decodeRevision : decodeChange)(
      correction
        ? args
        : {
            ...args,
            quote,
            sourceMessageId: actions.userEvidence.id,
          },
    );
    if (Result.isFailure(decoded)) {
      if (args.action === "revise") {
        const [issue] = formatChangeIssue(decoded.failure.issue).issues;
        const field = issue?.path?.[0];
        return invalid(
          issue &&
            typeof field === "string" &&
            Object.hasOwn(SilanUnderstandingRevision.fields, field)
            ? `${field} ${issue.message}.`
            : "revise accepts understandingId, expectedRevision, scope, origin, text and quote.",
        );
      }
      return respond({ error: "invalidArguments" }, undefined, privateUnderstanding);
    }
    const change = decoded.success;
    if (change.action === "pause" || change.action === "resume" || change.action === "setSpace") {
      return invalid("action must be record, revise, retract or block.");
    }
    if (args.origin === "userStated") {
      const directive =
        args.action === "revise" ? understandingDirective.revise : understandingDirective.record;
      if (!hasUserDirective(actions.userEvidence.text, directive))
        return invalid(
          "origin userStated requires an explicit request to save or revise the understanding.",
        );
      if (
        typeof args.text !== "string" ||
        !actions.userEvidence.text
          .toLowerCase()
          .includes(args.text.toLowerCase().replace(/[.!?。！？]$/u, ""))
      )
        return invalid("text must use the user's exact wording from the current message.");
    }
    const result = yield* Effect.result(actions.changeUnderstanding(change));
    if (Result.isFailure(result)) {
      const { failure } = result;
      return respond(
        {
          error: failure._tag === "SilanUnderstandingError" ? failure.reason : failure._tag,
        },
        undefined,
        privateUnderstanding,
      );
    }
    const { id, revision, status, inferenceCategory } = result.success.understanding;
    if (status === "candidate" || (privateUnderstanding && args.action === "record")) {
      return respond(
        {
          saved: true,
          ...(inferenceCategory && inferenceCategory !== "personal"
            ? {
                message:
                  "Saved privately for the user's review. It will not appear in listUnderstanding. Do not save it again in this conversation.",
              }
            : {}),
        },
        undefined,
        true,
      );
    }
    return respond({ id, revision, status });
  }
  if (call.toolName === "findConversations") {
    const decoded = decodeFindConversations(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const { before, ...input } = decoded.success;
    let cursor: SilanConversationSearchCursor | undefined;
    if (before !== undefined) {
      const parsed = decodeSearchCursor(before);
      if (Result.isFailure(parsed)) return respond({ error: "invalidCursor" });
      cursor = {
        activityAt: parsed.success.a,
        conversationId: SilanConversationId.make(parsed.success.c),
      };
    }
    const queryTarget = summarizeSilanToolTarget(input.query);
    const result = yield* Effect.result(
      actions.findConversations({ ...input, ...(cursor === undefined ? {} : { cursor }) }),
    );
    if (Result.isFailure(result))
      return respond({ error: result.failure._tag }, undefined, false, queryTarget);
    return respond(
      {
        conversations: result.success.conversations.map(
          ({ id, title, lastMessageAt, messageCount, turns, materials }) => ({
            id,
            title,
            lastMessageAt,
            messageCount,
            turns: turns.map(({ user, reply }) => ({
              user: utf8Prefix(user, 240),
              ...(reply === undefined
                ? {}
                : {
                    reply: {
                      runId: reply.runId,
                      status: reply.status,
                      failure: reply.failure,
                      text: utf8Prefix(reply.text, 240),
                    },
                  }),
            })),
            materials,
          }),
        ),
        nextCursor:
          result.success.nextCursor === null
            ? null
            : encodeSearchCursor({
                a: result.success.nextCursor.activityAt,
                c: result.success.nextCursor.conversationId,
              }),
      },
      {
        kind: "tool",
        tool: call.toolName,
        ...(queryTarget === undefined ? {} : { target: queryTarget }),
      },
    );
  }
  if (call.toolName === "listMatters") {
    const decoded = decodeListMatters(call.arguments);
    if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(actions.listMatters(decoded.success.before));
    if (Result.isFailure(result)) return respond({ error: result.failure._tag });
    return respond(
      {
        entries: result.success.entries.map(({ id, revision, title, status }) => ({
          matterId: id,
          revision,
          title,
          status,
        })),
        nextCursor: result.success.nextCursor,
      },
      { kind: "tool", tool: call.toolName },
    );
  }
  if (call.toolName === "changeMatter") {
    const { quote, ...args } = call.arguments;
    if (args.action === "confirm")
      return respond(
        { error: "invalidArguments", message: "The user adopts candidates in the Matters panel." },
        undefined,
        true,
      );
    if (
      typeof quote !== "string" ||
      quote.trim().length === 0 ||
      quote.length > 240 ||
      !actions.userEvidence.text.includes(quote) ||
      "sourceMessageId" in args
    ) {
      return respond({ error: "invalidArguments" }, undefined, privateMatter);
    }
    const decoded = decodeMatterChange(
      args.action === "create" || args.action === "revise"
        ? { ...args, sourceMessageId: actions.userEvidence.id }
        : args,
    );
    if (Result.isFailure(decoded))
      return respond({ error: "invalidArguments" }, undefined, privateMatter);
    const action = decoded.success.action;
    if (
      action === "confirm" ||
      !hasUserDirective(actions.userEvidence.text, matterDirective[action], quote)
    ) {
      return respond(
        {
          error: "invalidArguments",
          message:
            "Quote the current user's request for this matter change. The user adopts candidates in the Matters panel.",
        },
        undefined,
        privateMatter,
      );
    }
    if (
      decoded.success.action === "create" &&
      decoded.success.origin === "userStated" &&
      candidateMatter.test(actions.userEvidence.text)
    ) {
      return respond(
        {
          error: "invalidArguments",
          message:
            "Use origin silanInferred for a requested candidate. The user adopts candidates in the Matters panel.",
        },
        undefined,
        true,
      );
    }
    const result = yield* Effect.result(actions.changeMatter(decoded.success));
    if (Result.isFailure(result)) {
      const { failure } = result;
      return respond(
        { error: failure._tag === "SilanMatterError" ? failure.reason : failure._tag },
        undefined,
        privateMatter,
      );
    }
    const { id, revision, status } = result.success.matter;
    return status === "candidate"
      ? respond(
          {
            saved: true,
            message:
              "Candidate saved for the user's review in the Matters panel. It will not appear in listMatters. Do not create this candidate again.",
          },
          undefined,
          true,
        )
      : respond({ matterId: id, revision, status });
  }
  if (call.toolName === "changeMemory") {
    const { quote, ...args } = call.arguments;
    if (
      typeof quote !== "string" ||
      quote.trim().length === 0 ||
      quote.length > 240 ||
      !actions.userEvidence.text.includes(quote) ||
      "sourceMessageId" in args ||
      "reference" in args ||
      "spaceId" in args ||
      (args.action !== "record" && args.action !== "revise")
    ) {
      return respond({ error: "invalidArguments" });
    }
    const decoded = decodeMemoryChange({ ...args, sourceMessageId: actions.userEvidence.id });
    if (Result.isFailure(decoded) || !("kind" in decoded.success))
      return respond({ error: "invalidArguments" });
    if (!hasUserDirective(actions.userEvidence.text, memoryDirective[args.action], quote)) {
      return respond({
        error: "invalidArguments",
        message: "Quote the current user's request to save or revise a memory.",
      });
    }
    const result = yield* Effect.result(actions.changeMemory(decoded.success));
    if (Result.isFailure(result)) {
      const { failure } = result;
      return respond({
        error: failure._tag === "SilanMemoryError" ? failure.reason : failure._tag,
      });
    }
    const { memoryId, revision } = result.success;
    return decoded.success.action === "record" && decoded.success.origin === "silanInferred"
      ? respond({ saved: true }, undefined, true)
      : respond({ memoryId, revision });
  }
  if (call.toolName !== "inspectMaterial") return respond({ error: "unknownTool" });
  const decoded = decode(call.arguments);
  if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
  const { materialId, offset = 0, limit } = decoded.success;
  const loaded = yield* Effect.result(actions.loadMaterial(materialId));
  if (Result.isFailure(loaded)) return respond({ error: loaded.failure });
  if (loaded.success === undefined) return respond({ error: "materialNotFound" });
  const { material, fromConversationId } = loaded.success;
  const metadata = {
    ...materialMetadata(material),
    ...(fromConversationId === undefined ? {} : { fromConversationId }),
  };
  if (limit === undefined) return respond(metadata, { kind: "inspection", name: material.name });

  const page = resultPage(material.text, offset, limit);
  if (!page) return respond({ error: "invalidOffset" });
  const { end, ...result } = page;
  return respond(
    { ...metadata, ...result },
    { kind: "inspection", name: material.name, range: { start: offset, end } },
  );
});
