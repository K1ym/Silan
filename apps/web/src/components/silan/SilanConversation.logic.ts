import {
  isSilanRunRetryable,
  SILAN_MATERIAL_MAX_BYTES,
  SilanMaterialInput,
  type SilanRunActivity,
  type SilanRunBudget,
  type SilanRunFailure,
  type SilanRunRecovery,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import { EnvironmentId } from "@t3tools/contracts";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);
const conversationIdFromSearch = Schema.decodeUnknownOption(SilanConversationId);

export interface SilanSearch {
  readonly environmentId?: EnvironmentId;
  readonly conversationId?: SilanConversationId;
}

export function validateSilanSearch(search: Record<string, unknown>): SilanSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const conversationId = Option.getOrUndefined(conversationIdFromSearch(search.conversationId));
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(conversationId === undefined ? {} : { conversationId }),
  };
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

const isMaterial = Schema.is(SilanMaterialInput);

export async function readSilanTextAttachment(file: File): Promise<SilanMaterialInput | null> {
  if (file.size > SILAN_MATERIAL_MAX_BYTES) return null;
  try {
    const material = {
      name: file.name,
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        await file.arrayBuffer(),
      ),
    };
    return isMaterial(material) ? material : null;
  } catch {
    return null;
  }
}

export function projectSilanActivity(
  activity: readonly SilanRunActivity[],
  options?: { readonly hideBudgetOutcome?: boolean },
) {
  const outcomes: Array<Exclude<SilanRunActivity, { kind: "inspection" | "recovery" }>> = [];
  const details: Array<Extract<SilanRunActivity, { kind: "inspection" | "tool" }>> = [];
  const inspected = new Set<string>();
  let recovered: SilanRunRecovery | undefined;
  for (const entry of activity) {
    if (entry.kind === "inspection") {
      details.push(entry);
      if (entry.range && entry.range.end > entry.range.start) inspected.add(entry.name);
    } else if (entry.kind === "recovery") {
      recovered = entry.recovered;
    } else if (entry.kind === "tool" && entry.error === undefined) {
      details.push(entry);
    } else if (entry.kind === "budget" && options?.hideBudgetOutcome) {
      continue;
    } else {
      outcomes.push(entry);
    }
  }
  return { outcomes, inspected: [...inspected], details, ...(recovered ? { recovered } : {}) };
}

/** While she replies the send key stops her, until there is something to send instead. */
export function silanComposerAction(input: {
  readonly replying: boolean;
  readonly pending: boolean;
  readonly text: string;
}): "stop" | "send" {
  return input.replying && !input.pending && input.text.trim() === "" ? "stop" : "send";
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

export function extractSilanPreSpeechHint(
  activity: readonly SilanRunActivity[] | undefined,
): { readonly kind: "inspect" | "step" | "tool" | "note" | "bot"; readonly label: string } | null {
  if (!activity || activity.length === 0) return null;
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index]!;
    if (entry.kind === "plan") {
      const activeStep =
        entry.steps.find((step) => step.status === "in_progress") ?? entry.steps.at(-1);
      if (activeStep) return { kind: "step", label: activeStep.step };
    } else if (entry.kind === "inspection") {
      return { kind: "inspect", label: entry.name };
    } else if (entry.kind === "bot") {
      return { kind: "bot", label: entry.name };
    } else if (entry.kind === "tool" && !entry.error) {
      return { kind: "tool", label: entry.tool };
    }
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
