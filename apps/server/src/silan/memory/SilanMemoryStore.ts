import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { canAccessMemory } from "./store/access.ts";
import { makeMemoryStoreAudit } from "./store/audit.ts";
import { makeMemoryStoreBotRead } from "./store/botMemoryRead.ts";
import { makeMemoryStoreDisclosure } from "./store/disclosure.ts";
import { makeMemoryStoreGrants } from "./store/grants.ts";
import { makeMemoryStoreMutations } from "./store/mutations.ts";
import { makeMemoryStoreQueries } from "./store/queries.ts";
import { makeMemoryStoreShared } from "./store/shared.ts";
import { makeMemoryStoreWorkingRules } from "./store/workingRules.ts";
import {
  SilanMemoryStoreError,
  entrySpaceId,
  formatMemoryScopeLabel,
  type SilanMemoryPreRemovalListener,
  type SilanMemoryStoreDeps,
} from "./store/types.ts";

export { SilanMemoryStoreError, canAccessMemory, entrySpaceId, formatMemoryScopeLabel };

export type {
  SilanMemoryAccessActor,
  SilanMemoryAccessDecision,
  SilanMemoryAccessOptions,
} from "./store/access.ts";
export type { SilanListMemoryAccessLogInput, SilanMemoryAccessLogInput } from "./store/audit.ts";
export type {
  SilanBotDisclosureBundle,
  SilanBotMemoryOpenResult,
  SilanBotMemorySearchResult,
} from "./store/botMemoryRead.ts";
export type {
  SilanBotMemoryAccess,
  SilanGrantMemoriesToBotInput,
  SilanGrantMemoriesToBotResult,
  SilanResolveBotMemoryAccessInput,
} from "./store/grants.ts";
export type { SilanNoteSectionDetail } from "./store/noteSections.ts";
export type {
  SilanMemoryDisclosureQueryInput,
  SilanOpenMemoriesInput,
  SilanOpenMemoriesResult,
  SilanOpenedMemoryItem,
  SilanReadMemoryEvidenceInput,
  SilanReadMemoryEvidenceOutcome,
} from "./store/disclosure.ts";
export type {
  MemoryRankingContext,
  MemoryRankingInput,
  MemoryRetrieverChannelHit,
  SilanMemoryRetrieverChannel,
} from "./store/scoring.ts";
export type {
  SilanProposeWorkingRuleInput,
  SilanProposeWorkingRuleResult,
} from "./store/workingRules.ts";
export type {
  SilanListMemoryEntriesInput,
  SilanMemoryDisclosureNoteSection,
  SilanMemoryDisclosureSnapshot,
  SilanMemoryEvidenceRecord,
  SilanMemoryEvidenceResult,
  SilanMemoryOwner,
  SilanMemorySearchHit,
  SilanMemorySearchScopeFilter,
  SilanRecordMemoryEntryInput,
  SilanReviseMemoryEntryInput,
  SilanSearchMemoryEntriesInput,
  SilanUpsertSuppressionInput,
} from "./store/types.ts";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const deps: SilanMemoryStoreDeps = { sql, random };

  const preRemovalListeners = new Set<SilanMemoryPreRemovalListener>();
  const shared = makeMemoryStoreShared(deps);
  const queries = makeMemoryStoreQueries(deps, shared);
  const disclosure = makeMemoryStoreDisclosure(deps, shared, {
    searchDetailed: queries.searchDetailed,
    touchUsed: queries.touchUsed,
  });
  const mutations = makeMemoryStoreMutations(deps, shared, {
    onPreRemoval: (event) => {
      for (const listener of preRemovalListeners) {
        listener(event);
      }
    },
  });
  const observePreRemovals = (listener: SilanMemoryPreRemovalListener) => {
    preRemovalListeners.add(listener);
    return () => {
      preRemovalListeners.delete(listener);
    };
  };
  const audit = makeMemoryStoreAudit(deps, shared);
  const grants = makeMemoryStoreGrants(deps, shared);
  const botRead = makeMemoryStoreBotRead(deps, shared, {
    resolveBotMemoryAccess: grants.resolveBotMemoryAccess,
    searchDetailed: queries.searchDetailed,
    touchUsed: queries.touchUsed,
    recordAccesses: audit.recordAccesses,
  });
  const workingRules = makeMemoryStoreWorkingRules(deps, shared);

  return {
    ...queries,
    ...disclosure,
    ...mutations,
    ...audit,
    ...grants,
    ...botRead,
    ...workingRules,
    observePreRemovals,
  };
});

export class SilanMemoryStore extends Context.Service<
  SilanMemoryStore,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemoryStore") {}

export const layer = Layer.effect(SilanMemoryStore, make);
