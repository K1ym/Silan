import { ALICE_MATERIAL_MAX_BYTES, AliceMaterialInput } from "@t3tools/contracts/alice/protocol";
import type { AliceRunActivity, AliceRunRecovery } from "@t3tools/contracts/alice/protocol";
import { EnvironmentId } from "@t3tools/contracts";
import { AliceConversationId } from "@t3tools/contracts/alice/domain";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);
const conversationIdFromSearch = Schema.decodeUnknownOption(AliceConversationId);

export interface AliceSearch {
  readonly environmentId?: EnvironmentId;
  readonly conversationId?: AliceConversationId;
}

export function validateAliceSearch(search: Record<string, unknown>): AliceSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const conversationId = Option.getOrUndefined(conversationIdFromSearch(search.conversationId));
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(conversationId === undefined ? {} : { conversationId }),
  };
}

export function isAliceEntryPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/alice" || pathname === "/alice/";
}

export function aliceShortcutSearch(
  location: { readonly pathname: string; readonly search: Record<string, unknown> },
  action: "open" | "new",
): AliceSearch {
  if (!isAliceEntryPath(location.pathname)) return {};
  const search = validateAliceSearch(location.search);
  if (action === "open") return search;
  return search.environmentId === undefined ? {} : { environmentId: search.environmentId };
}

const isMaterial = Schema.is(AliceMaterialInput);

export async function readAliceTextAttachment(file: File): Promise<AliceMaterialInput | null> {
  if (file.size > ALICE_MATERIAL_MAX_BYTES) return null;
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

export function projectAliceActivity(activity: readonly AliceRunActivity[]) {
  const outcomes: Array<Exclude<AliceRunActivity, { kind: "inspection" | "recovery" }>> = [];
  const details: Array<Extract<AliceRunActivity, { kind: "inspection" | "tool" }>> = [];
  const inspected = new Set<string>();
  let recovered: AliceRunRecovery | undefined;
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
