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
