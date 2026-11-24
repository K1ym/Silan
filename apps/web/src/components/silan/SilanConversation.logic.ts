import { SILAN_MATERIAL_MAX_BYTES, SilanMaterialInput } from "@t3tools/contracts/silan/protocol";
import type { SilanRunActivity, SilanRunRecovery } from "@t3tools/contracts/silan/protocol";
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

export function projectSilanActivity(activity: readonly SilanRunActivity[]) {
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
