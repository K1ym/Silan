import {
  isSilanRunRetryable,
  type SilanRunActivity,
  type SilanRunBudget,
  type SilanRunFailure,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);
const conversationIdFromSearch = Schema.decodeUnknownOption(SilanConversationId);
const spaceIdFromSearch = Schema.decodeUnknownOption(SilanSpaceId);
const notePageIdFromSearch = Schema.decodeUnknownOption(SilanWorkObjectId);

export interface SilanSearch {
  readonly environmentId?: EnvironmentId;
  readonly conversationId?: SilanConversationId;
  readonly spaceId?: SilanSpaceId;
}

export function validateSilanSearch(search: Record<string, unknown>): SilanSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const conversationId = Option.getOrUndefined(conversationIdFromSearch(search.conversationId));
  const spaceId = Option.getOrUndefined(spaceIdFromSearch(search.spaceId));
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(spaceId === undefined ? {} : { spaceId }),
  };
}

export interface SilanNotesSearch extends SilanSearch {
  readonly pageId?: SilanWorkObjectId;
}

export function validateSilanNotesSearch(search: Record<string, unknown>): SilanNotesSearch {
  const pageId = Option.getOrUndefined(notePageIdFromSearch(search.pageId));
  return { ...validateSilanSearch(search), ...(pageId === undefined ? {} : { pageId }) };
}

export function isSilanEntryPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/silan" || pathname === "/silan/";
}

export function silanShortcutSearch(
  location: { readonly pathname: string; readonly search: Record<string, unknown> },
  action: "open" | "new",
): SilanSearch {
  if (!isSilanEntryPath(location.pathname)) return {};
  const search = validateSilanSearch(location.search);
  if (action === "open") return search;
  return search.environmentId === undefined ? {} : { environmentId: search.environmentId };
}

export type SilanCitationActionKind =
  | "draftedBot"
  | "delegatedBot"
  | "createdNote"
  | "updatedNote"
  | "checkedNote"
  | "used"
  | "mentionedBot";

const CITATION_ACTION_ORDER: ReadonlyArray<SilanCitationActionKind> = [
  "draftedBot",
  "delegatedBot",
  "createdNote",
  "updatedNote",
  "checkedNote",
  "used",
  "mentionedBot",
];

function classifySilanCitationAction<
  T extends {
    readonly kind: "memory" | "understanding" | "note" | "bot";
    readonly noteReason?:
      | "pinnedBlocks"
      | "pinnedNote"
      | "createdNote"
      | "updatedNote"
      | "referencedNote"
      | undefined;
    readonly botReason?: "draftedBot" | "delegatedBot" | "mentionedBot" | undefined;
  },
>(entity: T): SilanCitationActionKind {
  if (entity.kind === "bot") {
    if (entity.botReason === "delegatedBot") return "delegatedBot";
    if (entity.botReason === "mentionedBot") return "mentionedBot";
    return "draftedBot";
  }
  if (entity.kind === "note") {
    if (entity.noteReason === "createdNote") return "createdNote";
    if (entity.noteReason === "updatedNote") return "updatedNote";
    return "checkedNote";
  }
  return "used";
}

/**
 * Drops tool-step entities (notes and bots) that `SilanTurnTrace` already surfaces as clickable
 * pills, leaving passive citations (memories, understandings, and non-trace mentions) below.
 */
export function filterSilanTraceCoveredCitations<
  T extends {
    readonly kind: "memory" | "understanding" | "note" | "bot";
    readonly objectId?: string | undefined;
    readonly botId?: string | undefined;
    readonly noteReason?:
      | "pinnedBlocks"
      | "pinnedNote"
      | "createdNote"
      | "updatedNote"
      | "referencedNote"
      | undefined;
  },
>(
  entities: ReadonlyArray<T>,
  input: {
    readonly activity?: ReadonlyArray<SilanRunActivity> | undefined;
    readonly anchoredWorks?: ReadonlyArray<{ readonly botId?: string | undefined }> | undefined;
  },
): ReadonlyArray<T> {
  const activity = input.activity ?? [];
  if (activity.length === 0 || entities.length === 0) return entities;

  const traceNoteIds = new Set<string>();
  const traceBotIds = new Set<string>();
  let hasReadNoteTool = false;
  let hasWorkDispatch = false;

  for (const entry of activity) {
    if (entry.kind === "note") {
      traceNoteIds.add(entry.objectId);
    } else if (entry.kind === "bot") {
      traceBotIds.add(entry.botId);
    } else if (entry.kind === "subtask") {
      hasWorkDispatch = true;
    } else if (entry.kind === "tool" && entry.error === undefined) {
      if (entry.tool === "readNote") {
        hasReadNoteTool = true;
      } else if (
        entry.tool === "proposeWork" ||
        entry.tool === "startWork" ||
        entry.tool === "delegateSubtask"
      ) {
        hasWorkDispatch = true;
      }
    }
  }

  if (hasWorkDispatch) {
    const primaryWorkBotId = input.anchoredWorks?.[0]?.botId;
    if (primaryWorkBotId) {
      traceBotIds.add(primaryWorkBotId);
    }
  }

  return entities.filter((entity) => {
    if (entity.kind === "note") {
      if (entity.objectId && traceNoteIds.has(entity.objectId)) return false;
      if (hasReadNoteTool && entity.noteReason === "referencedNote") return false;
      return true;
    }
    if (entity.kind === "bot") {
      if (entity.botId && traceBotIds.has(entity.botId)) return false;
      return true;
    }
    return true;
  });
}

export function groupSilanTurnCitations<
  T extends {
    readonly kind: "memory" | "understanding" | "note" | "bot";
    readonly noteReason?:
      | "pinnedBlocks"
      | "pinnedNote"
      | "createdNote"
      | "updatedNote"
      | "referencedNote"
      | undefined;
    readonly botReason?: "draftedBot" | "delegatedBot" | "mentionedBot" | undefined;
  },
>(
  entities: ReadonlyArray<T>,
): ReadonlyArray<{ readonly kind: SilanCitationActionKind; readonly entities: ReadonlyArray<T> }> {
  if (entities.length === 0) return [];
  const buckets = new Map<SilanCitationActionKind, T[]>();
  for (const entity of entities) {
    const actionKind = classifySilanCitationAction(entity);
    const list = buckets.get(actionKind);
    if (list) {
      list.push(entity);
    } else {
      buckets.set(actionKind, [entity]);
    }
  }
  const groups: Array<{
    readonly kind: SilanCitationActionKind;
    readonly entities: ReadonlyArray<T>;
  }> = [];
  for (const kind of CITATION_ACTION_ORDER) {
    const list = buckets.get(kind);
    if (list && list.length > 0) {
      groups.push({ kind, entities: list });
    }
  }
  return groups;
}
/** While she replies the send key stops her, until there is something to send instead. */
export function silanComposerAction(input: {
  readonly replying: boolean;
  readonly pending: boolean;
  readonly text: string;
  readonly hasAttachments?: boolean;
}): "stop" | "send" {
  return input.replying && !input.pending && input.text.trim() === "" && !input.hasAttachments
    ? "stop"
    : "send";
}

/**
 * While a send RPC is in flight (`saving === true`), the draft still stores `pending` for reload
 * durability, but the UI renders the message optimistically in the timeline instead of flashing
 * the "awaiting confirmation" retry banner. That banner only appears after a failure or reload.
 */
export function resolveSilanPendingDisplay(input: {
  readonly hasPending: boolean;
  readonly saving: boolean;
}): {
  readonly showPendingBanner: boolean;
  readonly showOptimisticMessage: boolean;
} {
  return {
    showPendingBanner: input.hasPending && !input.saving,
    showOptimisticMessage: input.hasPending && input.saving,
  };
}

export type SilanRunFailureAction =
  | "retry"
  | "retryLater"
  | "continue"
  | "continueNewTurn"
  | "resend"
  | "settings"
  | "changeModel"
  | "raiseLimit";

export interface SilanRunFailureDescription {
  readonly kind: SilanRunFailure | "interrupted";
  readonly budgetLimit?: SilanRunBudget;
  readonly waitedSeconds?: number;
  readonly wallClockMinutes?: number;
  readonly actions: ReadonlyArray<SilanRunFailureAction>;
}

export function describeSilanRunFailure(
  run: Pick<SilanRunSummary, "status" | "failure" | "activity" | "usage">,
  options: {
    readonly isLatest: boolean;
    readonly busy: boolean;
    readonly modelConfigured: boolean;
    readonly canSubmit: boolean;
  },
): SilanRunFailureDescription | null {
  const canActOnTurn =
    options.isLatest && !options.busy && options.modelConfigured && options.canSubmit;
  if (run.status === "interrupted") {
    return {
      kind: "interrupted",
      actions: canActOnTurn ? ["continue"] : [],
    };
  }
  if (run.status !== "failed") return null;
  const kind: SilanRunFailure = run.failure ?? "modelFailed";
  const canRetry = canActOnTurn && isSilanRunRetryable(run as SilanRunSummary);
  switch (kind) {
    case "modelTimeout": {
      const waitedSeconds =
        run.usage?.durationMs !== undefined && run.usage.durationMs >= 1_000
          ? Math.max(1, Math.round(run.usage.durationMs / 1_000))
          : undefined;
      return {
        kind,
        ...(waitedSeconds === undefined ? {} : { waitedSeconds }),
        actions: [...(canRetry ? (["retry"] as const) : []), "settings"],
      };
    }
    case "rateLimited":
      return {
        kind,
        actions: [...(canRetry ? (["retryLater"] as const) : []), "settings"],
      };
    case "modelUnavailable":
      return {
        kind,
        actions: [...(canRetry ? (["retry"] as const) : []), "changeModel"],
      };
    case "modelFailed":
      return {
        kind,
        actions: [...(canRetry ? (["retry"] as const) : []), "settings"],
      };
    case "invalidResponse":
      return {
        kind,
        actions: canRetry ? ["retry"] : [],
      };
    case "budgetExceeded": {
      let budgetLimit: SilanRunBudget | undefined;
      for (const entry of run.activity ?? []) {
        if (entry.kind === "budget") budgetLimit = entry.limit;
      }
      const budgetMs = run.usage?.wallClockBudgetMs ?? run.usage?.durationMs;
      const wallClockMinutes =
        budgetLimit === "wallClock" && budgetMs !== undefined && budgetMs > 0
          ? Math.max(1, Math.round(budgetMs / 60_000))
          : undefined;
      return {
        kind,
        ...(budgetLimit === undefined ? {} : { budgetLimit }),
        ...(wallClockMinutes === undefined ? {} : { wallClockMinutes }),
        actions: [...(canActOnTurn ? (["continueNewTurn"] as const) : []), "raiseLimit"],
      };
    }
    case "accessChanged":
      return {
        kind,
        actions: canActOnTurn ? ["resend"] : [],
      };
    case "visionUnsupported":
      return {
        kind,
        actions: ["changeModel"],
      };
  }
}

export interface SilanComposerTrigger {
  readonly mode: "mention" | "slash";
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
}

/**
 * Detects an active `@query` mention token or leading `/query` slash command
 * at the caret inside the Silan composer textarea.
 */
export function detectSilanComposerTrigger(
  text: string,
  selectionStart: number,
): SilanComposerTrigger | null {
  const cursor = Math.max(0, Math.min(selectionStart, text.length));
  const before = text.slice(0, cursor);

  const slashMatch = /^\/([^\s/]*)$/u.exec(before);
  if (slashMatch) {
    return {
      mode: "slash",
      query: slashMatch[1] ?? "",
      replaceStart: 0,
      replaceEnd: cursor,
    };
  }

  const mentionMatch = /(?:^|[\s([{"'“‘《])@([^\s@]*)$/u.exec(before);
  if (mentionMatch) {
    const query = mentionMatch[1] ?? "";
    const replaceStart = cursor - query.length - 1;
    return {
      mode: "mention",
      query,
      replaceStart,
      replaceEnd: cursor,
    };
  }

  return null;
}

export function formatShortSilanMonthDay(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate.slice(0, 10);
  return `${parsed.getMonth() + 1}·${String(parsed.getDate()).padStart(2, "0")}`;
}

export function shortenSilanMemoryLabel(text: string, datePrefix?: string): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  const maxChars = 16;
  const glyphs = Array.from(clean);
  const body = glyphs.length > maxChars ? `${glyphs.slice(0, maxChars).join("")}…` : clean;
  return datePrefix ? `${datePrefix} ${body}` : body;
}

const SILAN_SCROLL_FOLLOW_BOTTOM_THRESHOLD_PX = 48;

export interface SilanScrollFollowInput {
  readonly currentlyFollowing: boolean;
  readonly scrollTop: number;
  readonly prevScrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly userInitiated: boolean;
}

export function nextSilanScrollFollowState(input: SilanScrollFollowInput): boolean {
  const distanceFromBottom = Math.max(0, input.scrollHeight - input.clientHeight - input.scrollTop);
  if (input.userInitiated && input.scrollTop < input.prevScrollTop - 1) {
    return false;
  }
  return distanceFromBottom <= SILAN_SCROLL_FOLLOW_BOTTOM_THRESHOLD_PX;
}
