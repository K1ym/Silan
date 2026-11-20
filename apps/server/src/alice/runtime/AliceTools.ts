// @effect-diagnostics nodeBuiltinImport:off - the snapshot must inspect and read the same no-follow file descriptor.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  AliceConversationId,
  isWellFormedUnicode,
  type AliceMessageId,
  type AliceUnderstanding,
} from "@t3tools/contracts/alice/domain";
import {
  aliceInferenceCategories,
  aliceWorkingRuleKeys,
  aliceWorkingRuleValues,
} from "@t3tools/contracts/alice/domain";
import {
  ALICE_MATERIAL_MAX_BYTES,
  ALICE_PLAN_MAX_STEPS,
  ALICE_PLAN_MAX_STEP_LENGTH,
  AliceRunPlan,
  AliceMaterialInput,
  AliceListUnderstandingInput,
  AliceUnderstandingChange,
  AliceUnderstandingRevision,
  AliceWorkingRuleProposal,
  AliceMemoryChange,
  AliceMatterChange,
  AliceListMattersInput,
  type AliceListMattersResult,
  type AliceMatterMutationError,
  type AliceMutateMatterResult,
  type AliceMemoryMutationError,
  type AliceMutateMemoryResult,
  type AliceMutateUnderstandingResult,
  type AliceUnderstandingMutationError,
  type AliceReadError,
  type AliceRunActivity,
  AliceSetConversationTitleInput,
  type AliceSetConversationTitleResult,
  type AliceMutationError,
  AliceRunRequestError,
} from "@t3tools/contracts/alice/protocol";
import {
  AliceCreateNotePageInput,
  AliceCreateNoteBlockInput,
  AliceExportNoteMarkdownInput,
  AliceFindNotePagesInput,
  AliceImportNoteMarkdownInput,
  type AliceExportNoteMarkdownResult,
  type AliceFindNotePagesResult,
  type AliceMutateNotesResult,
  type AliceNoteMutationError,
  type AliceNoteReadError,
} from "@t3tools/contracts/alice/notes";
import {
  ALICE_WORK_FILE_PREVIEW_BYTES,
  ALICE_WORK_MAX_BUDGET,
  ALICE_WORK_MAX_CRITERIA,
  ALICE_WORK_MAX_CRITERION_LENGTH,
  ALICE_WORK_MAX_EVIDENCE_LENGTH,
  AliceReadWorkFile,
  type AliceReadWorkFileResult,
  AliceRecordWorkJudgement,
  AliceWorkResultTarget,
  ALICE_WORK_MAX_APPROVAL_REASON_LENGTH,
  ALICE_WORK_MAX_GOAL_LENGTH,
  ALICE_WORK_MAX_INPUTS,
  ALICE_WORK_MAX_MINUTES,
  AliceStartWorkInput,
  AliceCancelWorkInput,
  AliceWorkId,
  type AliceWork,
  AliceWorkCategory,
  AliceWorkProposal,
  type AliceDecideWorkResult,
  type AliceWorkRpcError,
} from "@t3tools/contracts/alice/work";
import { AliceWorkAction } from "@t3tools/contracts/alice/delegation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath, isWindowsDrivePath } from "@t3tools/shared/path";
import { stableStringify } from "@t3tools/shared/relaySigning";
import type * as ServerConfig from "../../config.ts";
import type {
  AliceWorkspaceFileGrant,
  AliceModelToolCall,
  AliceModelToolDefinition,
} from "@t3tools/contracts/alice/protocol";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import { bytes, estimateAliceToolResult, utf8Prefix } from "../context/AliceContext.ts";
import type { AliceMaterial } from "../foundation/AliceRunStore.ts";
import type {
  AliceConversationSearchCursor,
  AliceFindConversationsResult,
} from "../foundation/AliceStore.ts";
import { normalizeMatterTitle } from "../memory/AliceMatters.ts";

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
const noteBlockKinds = AliceCreateNoteBlockInput.fields.kind.schema.literals;

const workPathProperty = { type: "string" };
const workResultProperties = {
  workId: idProperty,
  expectedRevision: revisionProperty,
  attempt: revisionProperty,
};
const workResultRequired = ["workId", "expectedRevision", "attempt"];
const workEvidenceProperty = { type: "string", maxLength: ALICE_WORK_MAX_EVIDENCE_LENGTH };
export const proposeMcpWriteTool = {
  name: "proposeMcpWrite",
  description:
    "Propose one external MCP write. Use the server and tool names supplied by the owner, specify the exact arguments, and explain the intended effect in the goal. askUser true keeps it pending for the user; false self-approves inside the configured delegation scope (see the Work guidance). Always give a one-line approvalReason and declare every matching actions label.",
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
        maxLength: ALICE_WORK_MAX_APPROVAL_REASON_LENGTH,
        description: "One line: why you asked, or why you self-approved.",
      },
      actions: {
        type: "array",
        items: { enum: AliceWorkAction.literals },
        maxItems: AliceWorkAction.literals.length,
        uniqueItems: true,
        description: "Action labels the write performs; send or pay match user askBefore rules.",
      },
    },
    required: ["server", "tool", "arguments", "goal", "askUser", "approvalReason"],
    additionalProperties: false,
  },
} satisfies AliceModelToolDefinition;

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
        origin: { enum: ["userStated", "aliceInferred", "thirdPartyClaim"] },
        understandingId: { type: "string" },
        matterId: { type: "string" },
        inferenceCategory: { enum: aliceInferenceCategories },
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
      "Propose delegated Work. askUser true keeps it pending for the user; false self-approves inside the configured delegation scope (see the Work guidance). Always give a one-line approvalReason and declare every matching actions label. Include acceptance criteria and read/write scope for file results. Use only material IDs the user attached or referenced this turn. Set includePinnedNote for their attached Notes selection and matterId for the active matter they named.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 256 },
        goal: {
          type: "string",
          minLength: 1,
          maxLength: ALICE_WORK_MAX_GOAL_LENGTH,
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
          maxLength: ALICE_WORK_MAX_APPROVAL_REASON_LENGTH,
          description: "One line: why you asked, or why you self-approved.",
        },
        actions: {
          type: "array",
          items: { enum: AliceWorkAction.literals },
          maxItems: AliceWorkAction.literals.length,
          uniqueItems: true,
          description:
            "Action labels the Work performs; send, pay or deleteOutsideWorkdir match user askBefore rules.",
        },
        categories: {
          type: "array",
          items: { enum: AliceWorkCategory.literals },
          minItems: 1,
          maxItems: AliceWorkCategory.literals.length,
          uniqueItems: true,
        },
        budget: {
          type: "integer",
          minimum: 1,
          maximum: ALICE_WORK_MAX_BUDGET,
          description: "Attempts; a self-approval narrows it to the configured cap.",
        },
        expiresInMinutes: {
          type: "integer",
          minimum: 1,
          maximum: ALICE_WORK_MAX_MINUTES,
          description: "Work lifetime; a self-approval narrows it to the configured cap.",
        },
        acceptance: {
          type: "array",
          minItems: 1,
          maxItems: ALICE_WORK_MAX_CRITERIA,
          items: {
            type: "object",
            properties: {
              description: {
                type: "string",
                minLength: 1,
                maxLength: ALICE_WORK_MAX_CRITERION_LENGTH,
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
        materialIds: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 128 },
          maxItems: ALICE_WORK_MAX_INPUTS,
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
      "Run approved machine checks on the executed attempt. Report failed checks with evidence.",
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
    description: `Read up to ${ALICE_WORK_FILE_PREVIEW_BYTES} UTF-8 bytes from a recorded result file.`,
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
        criterion: { type: "integer", minimum: 0, maximum: ALICE_WORK_MAX_CRITERIA - 1 },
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
        ruleKey: { enum: aliceWorkingRuleKeys },
        ruleValue: { enum: aliceWorkingRuleValues },
        sourceMessageId: { type: "string" },
        quote: { type: "string", minLength: 1, maxLength: 240 },
        origin: { enum: ["aliceInferred", "userStated"] },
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
        origin: { enum: ["userStated", "aliceInferred"] },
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
        origin: { enum: ["userStated", "aliceInferred"] },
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
          maxItems: ALICE_PLAN_MAX_STEPS,
          items: {
            type: "object",
            properties: {
              step: { type: "string", minLength: 1, maxLength: ALICE_PLAN_MAX_STEP_LENGTH },
              status: { enum: AliceRunPlan.value.fields.status.literals },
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
  AliceModelToolDefinition & { access: "readOnly" | "write" | "serial" }
>;

export const ALICE_TOOLS: ReadonlyArray<AliceModelToolDefinition> = toolInventory.map(
  ({ access: _access, ...definition }) => definition,
);
const toolAccess = new Map<string, "readOnly" | "write" | "serial">(
  toolInventory.map(({ name, access }) => [name, access]),
);

export function isReadOnlyAliceTool(call: AliceModelToolCall) {
  return toolAccess.get(call.toolName) === "readOnly";
}

export function isWriteAliceTool(call: AliceModelToolCall) {
  return toolAccess.get(call.toolName) === "write";
}

const noteArgs = { onExcessProperty: "error" } as const;
const decodePlan = Schema.decodeUnknownResult(Schema.Struct({ steps: AliceRunPlan }), noteArgs);
const decodeRecall = Schema.decodeUnknownResult(
  Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^r[0-9]+\.[0-9]+$/u)),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  noteArgs,
);
const decodeFindNotes = Schema.decodeUnknownResult(AliceFindNotePagesInput, noteArgs);
const decodeReadNote = Schema.decodeUnknownResult(AliceExportNoteMarkdownInput, noteArgs);
const CreateNoteArguments = Schema.Struct({ title: AliceCreateNotePageInput.fields.title });
const decodeCreateNote = Schema.decodeUnknownResult(CreateNoteArguments, noteArgs);
const { commandId: _blockCommandId, ...blockFields } = AliceCreateNoteBlockInput.fields;
const { commandId: _importCommandId, ...importFields } = AliceImportNoteMarkdownInput.fields;
const AppendNoteArguments = Schema.Union([
  Schema.Struct(blockFields).check(
    Schema.makeFilter((input) => !(input.parentBlockId && input.afterBlockId)),
  ),
  Schema.Struct(importFields),
]);
const decodeAppendNote = Schema.decodeUnknownResult(AppendNoteArguments, noteArgs);
type NoteActions = {
  readonly findNotes: (
    input: AliceFindNotePagesInput,
  ) => Effect.Effect<AliceFindNotePagesResult, AliceNoteReadError>;
  readonly readNote: (
    input: AliceExportNoteMarkdownInput,
  ) => Effect.Effect<AliceExportNoteMarkdownResult, AliceNoteReadError>;
  readonly createNote: (
    input: typeof CreateNoteArguments.Type,
  ) => Effect.Effect<AliceMutateNotesResult, AliceNoteMutationError>;
  readonly appendToNote: (
    input: typeof AppendNoteArguments.Type,
  ) => Effect.Effect<AliceMutateNotesResult, AliceNoteMutationError>;
};

function noteError(error: AliceNoteMutationError) {
  switch (error._tag) {
    case "AliceRevisionConflictError":
      return {
        error: error._tag,
        objectId: error.objectId,
        expectedRevision: error.expectedRevision,
        actualRevision: error.actualRevision,
      };
    case "AliceNoteError":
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
  title: AliceSetConversationTitleInput.fields.title,
  expectedRevision: AliceSetConversationTitleInput.fields.expectedRevision,
});
const decodeTitle = Schema.decodeUnknownResult(TitleArguments, { onExcessProperty: "error" });
const decodeList = Schema.decodeUnknownResult(
  Schema.Struct({ before: AliceListUnderstandingInput.fields.before }),
  { onExcessProperty: "error" },
);
const decodeChange = Schema.decodeUnknownResult(AliceUnderstandingChange, {
  onExcessProperty: "error",
});
const decodeRevision = Schema.decodeUnknownResult(AliceUnderstandingRevision, {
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
const decodeWorkProposal = Schema.decodeUnknownResult(AliceWorkProposal, {
  onExcessProperty: "error",
});
const WorkStartArguments = Schema.Struct({
  workId: AliceStartWorkInput.fields.workId,
  expectedRevision: AliceStartWorkInput.fields.expectedRevision,
  instanceId: AliceStartWorkInput.fields.instanceId,
  model: AliceStartWorkInput.fields.model,
  repairNote: AliceStartWorkInput.fields.repairNote,
});
const WorkCancelArguments = Schema.Struct({
  workId: AliceCancelWorkInput.fields.workId,
  expectedRevision: AliceCancelWorkInput.fields.expectedRevision,
  attempt: AliceCancelWorkInput.fields.attempt,
});
const decodeWorkStart = Schema.decodeUnknownResult(WorkStartArguments, {
  onExcessProperty: "error",
});
const decodeWorkCancel = Schema.decodeUnknownResult(WorkCancelArguments, {
  onExcessProperty: "error",
});
const decodeWorkCheck = Schema.decodeUnknownResult(
  Schema.Struct({ workId: Schema.optionalKey(AliceWorkId) }),
  { onExcessProperty: "error" },
);
const decodeVerifyWork = Schema.decodeUnknownResult(AliceWorkResultTarget, noteArgs);
const decodeReadWorkFile = Schema.decodeUnknownResult(AliceReadWorkFile, noteArgs);
const decodeJudgement = Schema.decodeUnknownResult(AliceRecordWorkJudgement, noteArgs);

function workToolView(
  { id, status, title, revision, delegation, acceptance, budget, approval }: AliceWork,
  summary = false,
) {
  const result = delegation?.result;
  return {
    workId: id,
    status,
    title,
    revision,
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

const decodeWorkingRule = Schema.decodeUnknownResult(AliceWorkingRuleProposal, {
  onExcessProperty: "error",
});
const decodeMemoryChange = Schema.decodeUnknownResult(AliceMemoryChange, {
  onExcessProperty: "error",
});
const decodeListMatters = Schema.decodeUnknownResult(AliceListMattersInput, {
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
const decodeMatterChange = Schema.decodeUnknownResult(AliceMatterChange, {
  onExcessProperty: "error",
});
const encodeToolResult = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const protectedSegment =
  /^(?:\.env(?:\.|$)|\.t3code$|\.git$|\.ssh$|\.gnupg$|\.aws$|\.azure$|\.kube$|\.codex$|\.claude$|\.config$|\.docker$|\.npmrc$|\.netrc$|_netrc$|\.git-credentials$)|\.(?:pem|key|p12|pfx)$/i;
const reservedSegment =
  /[<>:"|?*\u0000-\u001f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const isMaterialInput = Schema.is(AliceMaterialInput);

function withinRoot(path: string, root: string) {
  const relative = NodePath.relative(root, path);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

export const snapshotWorkspaceFile = Effect.fn("AliceTools.snapshotWorkspaceFile")(function* (
  grant: AliceWorkspaceFileGrant,
  config:
    | Pick<
        ServerConfig.ServerConfig["Service"],
        "stateDir" | "secretsDir" | "providerStatusCacheDir"
      >
    | undefined,
) {
  const invalid = () => new AliceRunRequestError({ reason: "invalidMaterials" });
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
      if (!before.isFile() || before.nlink !== 1 || before.size > ALICE_MATERIAL_MAX_BYTES)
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
          stat.size > ALICE_MATERIAL_MAX_BYTES
        )
          throw invalid();
        const content = Buffer.alloc(ALICE_MATERIAL_MAX_BYTES + 1);
        let offset = 0;
        while (offset < content.length) {
          const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        if (offset > ALICE_MATERIAL_MAX_BYTES) throw invalid();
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

export function materialMetadata({ materialId, name, revision, digest, text }: AliceMaterial) {
  return { materialId, name, revision, digest, sizeBytes: bytes(text) };
}

function privateMatterCall({ toolName, arguments: args }: AliceModelToolCall) {
  return toolName === "changeMatter" && args.action === "create" && args.origin === "aliceInferred";
}

export function writeCallTarget(call: AliceModelToolCall) {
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
      return [args.objectId];
    case "proposeWork":
      return [args.matterId, args.title];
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
  call: AliceModelToolCall,
  target: ReturnType<typeof writeCallTarget>,
) {
  if (target === undefined) return undefined;
  return stableStringify([
    call.toolName,
    privateMatterCall(call) ? [call.arguments.origin, ...target] : call.arguments,
  ]);
}

function privateUnderstandingCall(call: AliceModelToolCall) {
  return (
    call.toolName === "changeUnderstanding" &&
    (call.arguments.origin === "aliceInferred" || call.arguments.origin === "thirdPartyClaim")
  );
}

export function toolResult(
  call: AliceModelToolCall,
  body: Record<string, unknown>,
  activity?: AliceRunActivity,
  redactCall = false,
) {
  let error = typeof body.error === "string" ? body.error : undefined;
  let content = encodeToolResult(body);
  let resultTokens = estimateAliceToolResult(content);
  if (resultTokens > MAX_RESULT_TOKENS) {
    error = "resultTooLarge";
    content = encodeToolResult({
      error,
      message: "This tool result exceeded the size limit. Request a smaller page if available.",
    });
    resultTokens = estimateAliceToolResult(content);
  }
  return {
    redactCall,
    resultTokens,
    response: { role: "tool" as const, toolCallId: call.toolCallId, content },
    activity: error ? { kind: "tool" as const, tool: call.toolName, error } : activity,
  };
}

export function aliceToolTimeout(call: AliceModelToolCall) {
  return toolResult(
    call,
    { error: "toolTimeout", message: "This tool did not finish within its time limit." },
    undefined,
    privateUnderstandingCall(call) ||
      call.toolName === "changeMemory" ||
      call.toolName === "changeMatter",
  );
}

export function aliceRecoveredTool(call: AliceModelToolCall, recovery: "committed" | "unknown") {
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

export const executeAliceTool = Effect.fn("AliceTools.execute")(function* (
  call: AliceModelToolCall,
  actions: {
    readonly repeated: boolean;
    readonly recallToolResult: (
      id: string,
    ) => "inContext" | "alreadyRecalled" | { readonly content: string } | undefined;
    readonly notes: NoteActions;
    readonly proposeWork: (
      input: AliceWorkProposal,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly startWork: (
      input: typeof WorkStartArguments.Type,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly checkWork: (
      workId?: AliceWorkId,
    ) => Effect.Effect<ReadonlyArray<AliceWork>, AliceWorkRpcError>;
    readonly cancelWork: (
      input: typeof WorkCancelArguments.Type,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly verifyWork: (
      input: AliceWorkResultTarget,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly readWorkFile: (
      input: AliceReadWorkFile,
    ) => Effect.Effect<AliceReadWorkFileResult, AliceWorkRpcError>;
    readonly recordJudgement: (
      input: AliceRecordWorkJudgement,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly userEvidence: { readonly id: AliceMessageId; readonly text: string };
    readonly listUnderstanding: (before: number | undefined) => Effect.Effect<
      {
        readonly understandings: ReadonlyArray<AliceUnderstanding>;
        readonly nextCursor: number | null;
      },
      AliceReadError
    >;
    readonly changeUnderstanding: (
      change: AliceUnderstandingChange,
    ) => Effect.Effect<AliceMutateUnderstandingResult, AliceUnderstandingMutationError>;
    readonly findConversations: (
      input: typeof FindConversationsArguments.Type & {
        readonly cursor?: AliceConversationSearchCursor;
      },
    ) => Effect.Effect<AliceFindConversationsResult, AliceReadError>;
    readonly listMatters: (
      before: number | undefined,
    ) => Effect.Effect<AliceListMattersResult, AliceReadError>;
    readonly changeMatter: (
      change: AliceMatterChange,
    ) => Effect.Effect<AliceMutateMatterResult, AliceMatterMutationError>;
    readonly changeMemory: (
      change: Extract<AliceMemoryChange, { kind: string }>,
    ) => Effect.Effect<AliceMutateMemoryResult, AliceMemoryMutationError>;
    readonly loadMaterial: (id: string) => Effect.Effect<
      | {
          readonly material: AliceMaterial;
          readonly fromConversationId?: AliceConversationId;
        }
      | undefined,
      "denied" | "failed"
    >;
    readonly setConversationTitle: (
      input: typeof TitleArguments.Type,
    ) => Effect.Effect<AliceSetConversationTitleResult, AliceMutationError>;
  },
) {
  const respond = (
    body: Record<string, unknown>,
    activity?: AliceRunActivity,
    redactCall = false,
  ) => toolResult(call, body, activity, redactCall);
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
    if (cached === undefined) return respond({ error: "toolResultNotFound" });
    if (cached === "inContext") {
      return respond({
        id,
        status: "inContext",
        message: "This result is still in context; read it there.",
      });
    }
    if (cached === "alreadyRecalled") {
      return respond({
        id,
        status: "alreadyRecalled",
        message: "This result was already recalled in this run and is still in context.",
      });
    }
    const page = resultPage(cached.content, offset, RECALL_PAGE_BYTES);
    if (page === undefined) return respond({ error: "invalidOffset" });
    return respond({ id, offset, text: page.text, nextOffset: page.nextOffset });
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
    const result = yield* Effect.result(actions.proposeWork(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (error._tag === "AliceWorkError" && error.reason === "invalidScope") {
        return respond({
          error: error.reason,
          message:
            "Acceptance criteria need the read category alongside write, and matterId must name an active matter. Fix the proposal and resend it.",
        });
      }
      return respond({ error: error._tag === "AliceWorkError" ? error.reason : error._tag });
    }
    const { id, status, expiresAt, approval } = result.success.work;
    return respond({
      workId: id,
      status,
      expiresAt,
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
          ? "You approved this Work yourself. Call startWork to begin it."
          : "This Work waits for the user's approval. Explain why and do not start it.",
    });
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
        error._tag === "AliceWorkError" &&
        error.reason === "notFound"
      ) {
        return respond({
          error: "unknownWorkId",
          hint: "Omit workId to list recent Work; never guess an id.",
          ...(yield* recentWork()),
        });
      }
      if (error._tag === "AliceWorkError" && error.reason === "outOfScope") {
        return respond({
          error: error.reason,
          message:
            "The configured delegation scope no longer permits this Work. Leave it for the user and say so.",
        });
      }
      if (error._tag === "AliceWorkError" && error.reason === "executorMismatch") {
        return respond({
          error: error.reason,
          message:
            "This Work's approval is bound to the executor recorded on it. Call checkWork to read selectedInstanceId and start with that one.",
        });
      }
      return respond({ error: error._tag === "AliceWorkError" ? error.reason : error._tag });
    }
    const summary = call.toolName === "checkWork" && call.arguments.workId === undefined;
    const works = result.success.map((work) => workToolView(work, summary));
    return respond({
      works,
      ...(call.toolName === "startWork" && works[0]?.status === "proposed"
        ? {
            message:
              "A configured askBefore rule matched, so this Work now waits for the user's approval. Tell them which rule matched and do not retry startWork until it is approved.",
          }
        : {}),
    });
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
        error._tag === "AliceWorkError" &&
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
      return respond({ error: error._tag === "AliceWorkError" ? error.reason : error._tag });
    }
    return respond(workToolView(result.success.work));
  }
  if (call.toolName === "readWorkFile") {
    const input = decodeReadWorkFile(call.arguments);
    if (Result.isFailure(input)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(actions.readWorkFile(input.success));
    if (Result.isFailure(result)) {
      const error = result.failure;
      return respond({ error: error._tag === "AliceWorkError" ? error.reason : error._tag });
    }
    return respond({ ...result.success });
  }
  if (call.toolName === "findNotes" || call.toolName === "readNote") {
    const operation: Result.Result<
      Effect.Effect<Record<string, unknown>, AliceNoteReadError>,
      Schema.SchemaError
    > = call.toolName === "findNotes"
      ? Result.map(decodeFindNotes(call.arguments), actions.notes.findNotes)
      : Result.map(decodeReadNote(call.arguments), actions.notes.readNote);
    if (Result.isFailure(operation)) return respond({ error: "invalidArguments" });
    const result = yield* Effect.result(operation.success);
    return Result.isFailure(result)
      ? respond(noteError(result.failure))
      : respond(result.success, { kind: "tool", tool: call.toolName });
  }
  if (call.toolName === "createNote" || call.toolName === "appendToNote") {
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
      if (error._tag === "AliceValidationError" && error.reason === "customTitle")
        return respond({ error: "customTitle" });
      return respond(
        error._tag === "AliceRevisionConflictError"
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
        error: failure._tag === "AliceUnderstandingError" ? failure.reason : failure._tag,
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
    if (args.action === "unblock" || args.action === "proposeRule")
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
            Object.hasOwn(AliceUnderstandingRevision.fields, field)
            ? `${field} ${issue.message}.`
            : "revise accepts understandingId, expectedRevision, scope, origin, text and quote.",
        );
      }
      return respond({ error: "invalidArguments" }, undefined, privateUnderstanding);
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
    const result = yield* Effect.result(actions.changeUnderstanding(decoded.success));
    if (Result.isFailure(result)) {
      const { failure } = result;
      return respond(
        {
          error: failure._tag === "AliceUnderstandingError" ? failure.reason : failure._tag,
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
    let cursor: AliceConversationSearchCursor | undefined;
    if (before !== undefined) {
      const parsed = decodeSearchCursor(before);
      if (Result.isFailure(parsed)) return respond({ error: "invalidCursor" });
      cursor = {
        activityAt: parsed.success.a,
        conversationId: AliceConversationId.make(parsed.success.c),
      };
    }
    const result = yield* Effect.result(
      actions.findConversations({ ...input, ...(cursor === undefined ? {} : { cursor }) }),
    );
    if (Result.isFailure(result)) return respond({ error: result.failure._tag });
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
      { kind: "tool", tool: call.toolName },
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
            "Use origin aliceInferred for a requested candidate. The user adopts candidates in the Matters panel.",
        },
        undefined,
        true,
      );
    }
    const result = yield* Effect.result(actions.changeMatter(decoded.success));
    if (Result.isFailure(result)) {
      const { failure } = result;
      return respond(
        { error: failure._tag === "AliceMatterError" ? failure.reason : failure._tag },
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
        error: failure._tag === "AliceMemoryError" ? failure.reason : failure._tag,
      });
    }
    const { memoryId, revision } = result.success;
    return decoded.success.action === "record" && decoded.success.origin === "aliceInferred"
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
