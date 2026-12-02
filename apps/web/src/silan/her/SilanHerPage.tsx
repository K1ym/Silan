import { useAtomValue } from "@effect/atom-react";
import { SILAN_FLOWER_PATH, resolveSilanSurfaceGate } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  workingRuleParts,
  type SilanConversationId,
  type SilanInferenceCategory,
  type SilanMemoryId,
  type SilanRevision,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_PINNED_LIMIT,
  type SilanMemoryConsolidationBatch,
  type SilanMemoryConsolidationBatchId,
  type SilanMemoryEntry,
  type SilanMemoryEntryChange,
  type SilanMemoryEntryKind,
  type SilanMemoryGrantItem,
  type SilanMemoryRestorationId,
  type SilanMemoryScope,
  type SilanMemorySensitivity,
  type SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  EllipsisIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { SilanPaper, SilanPaperCallout } from "../../components/silan/SilanPaper";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { observeResize } from "../../lib/observeResize";
import { cn, isMacPlatform, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
} from "../shell/silanShellState";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  SilanHerConsolidationTab,
  SilanHerRestoreBanner,
  formatConsolidationBatchSummary,
} from "./SilanHerConsolidationTab";
import { SilanHerDetailPanel } from "./SilanHerDetailPanel";
import {
  SilanHerBatchBar,
  SilanHerMoveScopeDialog,
  SilanHerShortcutsDialog,
  SilanHerUndoBatchDialog,
} from "./SilanHerModals";
import {
  extractSilanConsolidationError,
  projectConsolidationBatches,
  projectMemoryRestorations,
  resolveManualConsolidationRequest,
  resolveUndoConflictMemories,
  type ProjectedConsolidationBatch,
  type UndoConflictMemoryItem,
} from "./silanHerConsolidation.logic";
import {
  SILAN_HER_VIRTUALIZE_THRESHOLD,
  buildListMemoryEntriesParams,
  buildRecordMemoryEntryChange,
  buildSearchMemoryEntriesParams,
  computeVirtualWindow,
  filterSilanHerDecidedWorks,
  isEditableEventTarget,
  matchesMemoryFocus,
  memoryEntryKey,
  parseSilanHerScopeFilter,
  projectSilanHerConsoleView,
  resolveBatchActionTargets,
  resolveSilanHerDefaultRecordScope,
  resolveSilanHerKeyAction,
  resolveSilanWorkTimestamp,
  serializeSilanHerScopeFilter,
  toggleBatchSelectionId,
  type SilanHerConsoleFilters,
  type SilanHerKindFilter,
  type SilanHerScopeFilter,
  type SilanHerSearch,
  type SilanHerSensitivityFilter,
  type SilanHerStatusFilter,
  type SilanHerTab,
} from "./silanHer.logic";
import { silanHerForgetQueue, useSilanHerHiddenForgetKeys } from "./silanHerForgetQueue";
import {
  acknowledgeMemoryRestorationRpcCommand,
  listConsolidationRunsRpcCommand,
  listMemoryEntriesRpcCommand,
  mutateMemoryEntryRpcCommand,
  revokeMemoryGrantRpcCommand,
  runMemoryConsolidationRpcCommand,
  searchMemoryEntriesRpcCommand,
  silanConsolidationRunsQueryAtom,
  silanMemoryEntriesQueryAtom,
  silanOwnerWorkQueryAtom,
  undoConsolidationBatchRpcCommand,
} from "./silanHerQueries";
import "./silanHer.css";

const noCapability = Atom.make(false);
const emptyBotRosterAtom = Atom.make(AsyncResult.initial(false));

export function SilanHerPage({ search }: { readonly search: SilanHerSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const memorySupported = useAtomValue(
    environmentId === null ? noCapability : silan.memoryCapability(environmentId),
  );
  const gate = resolveSilanSurfaceGate(selection, memorySupported);
  const unavailableMessage =
    gate === "select-environment"
      ? gt("Choose a computer for Silan.")
      : gate === "connecting"
        ? gt("Connecting to Silan…")
        : gate === "no-computer"
          ? gt("No computer connected", { $context: "silan unconnected capsule" })
          : gate === "unavailable"
            ? gt("Memories are not available on this computer.")
            : null;

  return (
    <SidebarInset
      role="main"
      aria-label={gt("What she remembers", { $context: "silan her page main label" })}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {unavailableMessage === null && environmentId !== null ? (
        <SilanHerConnectedView
          key={environmentId}
          environmentId={environmentId}
          explicitEnvironmentId={search.environmentId}
          search={search}
        />
      ) : (
        <>
          <WorkspacePageHeader electron={isElectron}>
            <h1 className="min-w-0 truncate text-sm font-medium">
              <T context="silan her page title">What she remembers</T>
            </h1>
          </WorkspacePageHeader>
          <div className="flex flex-1 items-center justify-center overflow-auto scrollbar-gutter-both">
            <SilanPaper width="note" className="flex flex-col items-center gap-4 text-center">
              <SilanEmptyIllustration
                id={selection.status === "offline" ? "offline" : "no-memories"}
                maxWidthPx={180}
              />
              <SilanPaperCallout className="justify-center text-center text-muted-foreground">
                {unavailableMessage}
              </SilanPaperCallout>
            </SilanPaper>
          </div>
        </>
      )}
    </SidebarInset>
  );
}

function SilanHerConnectedView({
  environmentId,
  explicitEnvironmentId,
  search,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly search: SilanHerSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { background: sidebarBackground } = useSidebarInsetBackground();

  const workSupported = useAtomValue(silan.workCapability(environmentId));
  const botsSupported = useAtomValue(silan.botsCapability(environmentId));
  const canMutateMemory = useAtomValue(mutateMemoryEntryRpcCommand.permissionAtom(environmentId));
  const canRevokeGrant = useAtomValue(revokeMemoryGrantRpcCommand.permissionAtom(environmentId));
  const canRevokeWork = useAtomValue(silan.revokeWork.permissionAtom(environmentId));
  const canRunConsolidation = useAtomValue(
    runMemoryConsolidationRpcCommand.permissionAtom(environmentId),
  );
  const canUndoConsolidation = useAtomValue(
    undoConsolidationBatchRpcCommand.permissionAtom(environmentId),
  );
  const canAcknowledgeRestoration = useAtomValue(
    acknowledgeMemoryRestorationRpcCommand.permissionAtom(environmentId),
  );
  const consolidationSettings = useEnvironmentSettings(
    environmentId,
    (settings) => settings.silanMemoryConsolidation,
  );
  const llmConsolidationEnabled = consolidationSettings.llmEnabled;

  // Mount conversation list so topic titles resolve and live stream updates flow.
  useEnvironmentQuery(silan.listAtom(environmentId));
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));
  const botRosterResult = useAtomValue(
    botsSupported ? silan.botRosterAtom(environmentId) : emptyBotRosterAtom,
  );
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const worksQuery = useEnvironmentQuery(
    workSupported ? silanOwnerWorkQueryAtom({ environmentId, input: { environmentId } }) : null,
  );
  const consolidationQuery = useEnvironmentQuery(
    silanConsolidationRunsQueryAtom({ environmentId, input: { environmentId } }),
  );
  const { spaces, spacesById } = useSilanSpaces(environmentId);

  const listEntriesCmd = useAtomCommand(listMemoryEntriesRpcCommand, { reportFailure: false });
  const searchEntriesCmd = useAtomCommand(searchMemoryEntriesRpcCommand, { reportFailure: false });
  const mutateEntryCmd = useAtomCommand(mutateMemoryEntryRpcCommand, { reportFailure: false });
  const revokeGrantCmd = useAtomCommand(revokeMemoryGrantRpcCommand, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const listConsolidationCmd = useAtomCommand(listConsolidationRunsRpcCommand, {
    reportFailure: false,
  });
  const runConsolidationCmd = useAtomCommand(runMemoryConsolidationRpcCommand, {
    reportFailure: false,
  });
  const undoConsolidationCmd = useAtomCommand(undoConsolidationBatchRpcCommand, {
    reportFailure: false,
  });
  const ackRestorationCmd = useAtomCommand(acknowledgeMemoryRestorationRpcCommand, {
    reportFailure: false,
  });

  const activeTab: SilanHerTab =
    search.tab === "tidy"
      ? "tidy"
      : search.tab === "decided" || search.tab === "done"
        ? "decided"
        : "about";
  const scopeFilter: SilanHerScopeFilter = parseSilanHerScopeFilter(search.space);

  const [kindFilter, setKindFilter] = useState<SilanHerKindFilter>("all");
  const [sensFilter, setSensFilter] = useState<SilanHerSensitivityFilter>("all");
  const [statusFilter, setStatusFilter] = useState<SilanHerStatusFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchState, setSearchState] = useState<{
    readonly key: string;
    readonly status: "done" | "error";
    readonly entries: ReadonlyArray<SilanMemoryEntry>;
    readonly error: string | null;
  } | null>(null);
  const [searchRetryNonce, setSearchRetryNonce] = useState(0);

  const [extraPages, setExtraPages] = useState<{
    readonly filterKey: string;
    readonly entries: ReadonlyArray<SilanMemoryEntry>;
    readonly nextCursor: number | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const [recordOpen, setRecordOpen] = useState(false);
  const [recordBody, setRecordBody] = useState("");
  const [recordScopeId, setRecordScopeId] = useState<SilanSpaceId | null>(null);
  const [recordKind, setRecordKind] =
    useState<Exclude<SilanMemoryEntryKind, "workingRule" | "skill">>("fact");
  const [recordSensitivity, setRecordSensitivity] = useState<SilanMemorySensitivity>("standard");
  const [recordFocusNonce, setRecordFocusNonce] = useState(0);

  const [focusedId, setFocusedId] = useState<SilanMemoryId | null>(null);
  const [detailId, setDetailId] = useState<SilanMemoryId | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<SilanMemoryId>>(() => new Set());
  const [editingId, setEditingId] = useState<SilanMemoryId | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [moveScopeTargets, setMoveScopeTargets] = useState<ReadonlyArray<SilanMemoryId> | null>(
    null,
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [extraBatches, setExtraBatches] = useState<{
    readonly batches: ReadonlyArray<SilanMemoryConsolidationBatch>;
    readonly nextCursor: number | null;
  } | null>(null);
  const [loadingMoreBatches, setLoadingMoreBatches] = useState(false);
  const [expandedBatchIds, setExpandedBatchIds] = useState<
    ReadonlySet<SilanMemoryConsolidationBatchId>
  >(() => new Set());
  const [undoConfirmBatch, setUndoConfirmBatch] = useState<ProjectedConsolidationBatch | null>(
    null,
  );
  const [undoConflictByBatch, setUndoConflictByBatch] = useState<
    ReadonlyMap<SilanMemoryConsolidationBatchId, ReadonlyArray<UndoConflictMemoryItem>>
  >(() => new Map());
  const [ackedRestorationIds, setAckedRestorationIds] = useState<
    ReadonlySet<SilanMemoryRestorationId>
  >(() => new Set());

  const hiddenForgetKeys = useSilanHerHiddenForgetKeys(environmentId);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const recordTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineEditRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const searchSeqRef = useRef(0);

  const [scrollMetrics, setScrollMetrics] = useState<{
    readonly scrollTop: number;
    readonly viewportHeight: number;
  }>({ scrollTop: 0, viewportHeight: 720 });

  const filters: SilanHerConsoleFilters = {
    scope: scopeFilter,
    kind: kindFilter,
    sensitivity: sensFilter,
    status: statusFilter,
  };
  const listParams = buildListMemoryEntriesParams(filters);
  const filterKey = JSON.stringify(listParams);

  const entriesQuery = useEnvironmentQuery(
    silanMemoryEntriesQueryAtom({
      environmentId,
      input: { environmentId, filterKey, params: listParams },
    }),
  );

  const activeExtraPages = extraPages?.filterKey === filterKey ? extraPages : null;
  const mergedListEntries: ReadonlyArray<SilanMemoryEntry> = (() => {
    const first = entriesQuery.data?.entries ?? [];
    if (!activeExtraPages || activeExtraPages.entries.length === 0) return first;
    const seen = new Set(first.map((entry) => entry.id));
    const combined = [...first];
    for (const entry of activeExtraPages.entries) {
      if (!seen.has(entry.id)) {
        seen.add(entry.id);
        combined.push(entry);
      }
    }
    return combined;
  })();

  const trimmedSearch = searchQuery.trim();
  const isSearchActive = trimmedSearch.length > 0;
  const searchParams = isSearchActive
    ? buildSearchMemoryEntriesParams(trimmedSearch, filters)
    : null;
  const searchRequestKey = searchParams
    ? JSON.stringify({
        environmentId,
        params: searchParams,
        memorySequence: silanEnvState.memorySequence,
        retry: searchRetryNonce,
      })
    : null;
  const currentSearchState =
    searchRequestKey !== null && searchState?.key === searchRequestKey ? searchState : null;
  const searching = searchRequestKey !== null && currentSearchState === null;
  const searchResults =
    searchRequestKey === null
      ? null
      : currentSearchState?.status === "done"
        ? currentSearchState.entries
        : searchState?.status === "done"
          ? searchState.entries
          : null;
  const searchError = currentSearchState?.status === "error" ? currentSearchState.error : null;

  const activeEntries = isSearchActive ? (searchResults ?? mergedListEntries) : mergedListEntries;
  const nextCursor = isSearchActive
    ? null
    : activeExtraPages
      ? activeExtraPages.nextCursor
      : (entriesQuery.data?.nextCursor ?? null);
  const suppressions = entriesQuery.data?.suppressions ?? [];

  const view = projectSilanHerConsoleView({
    entries: activeEntries,
    suppressions,
    serverStats: entriesQuery.data?.stats,
    filters,
    searchQuery,
    focus: search.focus,
    hiddenKeys: hiddenForgetKeys,
  });

  const resolvedFocusedId =
    focusedId && view.listEntries.some((entry) => entry.id === focusedId)
      ? focusedId
      : search.focus
        ? (view.listEntries.find((entry) => matchesMemoryFocus(search.focus, entry.id))?.id ??
          view.listEntries[0]?.id ??
          null)
        : null;

  const detailEntry = detailId !== null ? (view.entryById.get(detailId) ?? null) : null;
  const detailVisible =
    detailEntry !== null && !hiddenForgetKeys.has(memoryEntryKey(detailEntry.id));

  const visibleSelectedIds = new Set<SilanMemoryId>();
  for (const id of selectedIds) {
    if (view.listEntries.some((entry) => entry.id === id)) {
      visibleSelectedIds.add(id);
    }
  }

  const conversationTitles = new Map<SilanConversationId, string>();
  for (const conv of silanEnvState.conversations) {
    if (conv.title) {
      conversationTitles.set(conv.id, conv.title);
    }
  }

  const botNameById = new Map<string, string>();
  if (botRoster) {
    for (const bot of botRoster.bots) {
      botNameById.set(bot.id, bot.name);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces server-side full-text memory search against the active filter set
  useEffect(() => {
    if (searchRequestKey === null) {
      searchSeqRef.current += 1;
      return;
    }
    const input = buildSearchMemoryEntriesParams(trimmedSearch, {
      scope: parseSilanHerScopeFilter(search.space),
      kind: kindFilter,
      sensitivity: sensFilter,
      status: statusFilter,
    });
    if (!input) {
      searchSeqRef.current += 1;
      return;
    }
    const seq = ++searchSeqRef.current;
    const key = searchRequestKey;
    const timer = window.setTimeout(() => {
      void searchEntriesCmd({ environmentId, input }).then((res) => {
        if (searchSeqRef.current !== seq) return;
        if (res._tag === "Success") {
          setSearchState({
            key,
            status: "done",
            entries: res.value.entries,
            error: null,
          });
        } else {
          setSearchState({
            key,
            status: "error",
            entries: [],
            error: gt("Could not search memories."),
          });
        }
      });
    }, 220);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    environmentId,
    trimmedSearch,
    search.space,
    kindFilter,
    sensFilter,
    statusFilter,
    searchRequestKey,
    searchEntriesCmd,
    gt,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes committed forget keys once refreshed query data omits them
  useEffect(() => {
    if (entriesQuery.data === null) return;
    const presentKeys = new Set<string>();
    for (const entry of mergedListEntries) {
      if (entry.status !== "superseded" && entry.status !== "retracted") {
        presentKeys.add(memoryEntryKey(entry.id));
      }
    }
    silanHerForgetQueue.pruneRemoved(environmentId, presentKeys);
  }, [environmentId, entriesQuery.data, mergedListEntries]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses record textarea after opening the remember drawer
  useEffect(() => {
    if (!recordOpen || recordFocusNonce === 0) return;
    recordTextareaRef.current?.focus();
  }, [recordOpen, recordFocusNonce]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses inline editor textarea when entering edit mode
  useEffect(() => {
    if (editingId === null) return;
    const area = inlineEditRef.current;
    if (!area) return;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }, [editingId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks scroll viewport bounds for list virtualization when entries exceed threshold
  useEffect(() => {
    if (view.listEntries.length <= SILAN_HER_VIRTUALIZE_THRESHOLD) return;
    const scrollEl = scrollContainerRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );
    if (!scrollEl) return;

    const updateMetrics = () => {
      const listTop = listContainerRef.current?.offsetTop ?? 0;
      setScrollMetrics({
        scrollTop: Math.max(0, scrollEl.scrollTop - listTop),
        viewportHeight: scrollEl.clientHeight || 720,
      });
    };
    updateMetrics();
    scrollEl.addEventListener("scroll", updateMetrics, { passive: true });
    const stopObserving = observeResize(scrollEl, updateMetrics);
    return () => {
      scrollEl.removeEventListener("scroll", updateMetrics);
      stopObserving();
    };
  }, [view.listEntries.length]);

  const updateUrlSearch = (patch: Partial<SilanHerSearch>) => {
    const nextTab = patch.tab ?? search.tab;
    const nextSpace = "space" in patch ? patch.space : search.space;
    const nextFocus = "focus" in patch ? patch.focus : search.focus;
    void navigate({
      to: "/her",
      replace: true,
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(nextTab && nextTab !== "about" ? { tab: nextTab } : {}),
        ...(nextSpace && nextSpace !== "all" ? { space: nextSpace } : {}),
        ...(nextFocus ? { focus: nextFocus } : {}),
      },
    });
  };

  const globalLabel = gt("Global", { $context: "silan her space scope" });

  const formatKindLabel = (kind: SilanMemoryEntryKind): string => {
    switch (kind) {
      case "fact":
        return gt("Fact", { $context: "silan her memory kind" });
      case "preference":
        return gt("Preference", { $context: "silan her memory kind" });
      case "workingRule":
        return gt("Working rule", { $context: "silan her memory kind" });
      case "commemorative":
      case "witness":
        return gt("Commemorative & witness", { $context: "silan her memory kind" });
      case "skill":
        return gt("Bot experience", { $context: "silan her memory kind" });
    }
  };

  const formatSensitivityLabel = (sensitivity: SilanMemorySensitivity): string => {
    switch (sensitivity) {
      case "standard":
        return gt("Standard", { $context: "silan her memory sensitivity" });
      case "sensitive":
        return gt("Sensitive", { $context: "silan her memory sensitivity" });
      case "commemorative":
        return gt("Private commemorative", { $context: "silan her memory sensitivity" });
    }
  };

  const formatScopeLabel = (entry: SilanMemoryEntry): string => {
    switch (entry.scope.kind) {
      case "global":
        return globalLabel;
      case "conversation":
        return gt("Topic temporary", { $context: "silan her scope label" });
      case "bot": {
        const name = botNameById.get(entry.scope.botId);
        return name
          ? gt("{bot} experience", { bot: name, $context: "silan her scope label" })
          : gt("Bot experience", { $context: "silan her scope label" });
      }
      case "botInSpace": {
        const botName = botNameById.get(entry.scope.botId);
        const spaceTitle = spacesById.get(entry.scope.spaceId)?.title;
        if (botName && spaceTitle) return `${botName} · ${spaceTitle}`;
        return botName ?? spaceTitle ?? gt("Bot experience", { $context: "silan her scope label" });
      }
      case "space":
        return (
          spacesById.get(entry.scope.spaceId)?.title ??
          gt("Space", { $context: "silan her scope label" })
        );
    }
  };

  const formatOriginLabel = (entry: SilanMemoryEntry): string => {
    if (entry.author.kind === "bot") {
      const botName = botNameById.get(entry.author.botId);
      return botName
        ? gt("Noted by {bot}", { bot: botName, $context: "silan her memory origin" })
        : gt("Noted by Bot", { $context: "silan her memory origin" });
    }
    switch (entry.origin) {
      case "userStated":
        return gt("You stated", { $context: "silan her memory origin" });
      case "consolidated":
        return gt("Consolidated", { $context: "silan her memory origin" });
      case "thirdPartyClaim":
        return gt("Involves others", { $context: "silan her memory origin" });
      case "botObserved":
        return gt("Noted by Bot", { $context: "silan her memory origin" });
      case "silanInferred":
        return entry.confirmed
          ? gt("Confirmed by you", { $context: "silan her memory origin" })
          : gt("Noticed by Silan", { $context: "silan her memory origin" });
    }
  };

  const formatRuleLabel = (entry: SilanMemoryEntry): string => {
    if (!entry.ruleKey || !entry.ruleValue) return entry.summary;
    const parts = workingRuleParts(entry.ruleKey);
    const artifacts = {
      reply: gt("Reply"),
      document: gt("Document"),
      statusDraft: gt("Status draft"),
      code: gt("Code"),
    };
    const dimensions = { format: gt("Format"), length: gt("Length"), language: gt("Language") };
    const values = {
      bullets: gt("Bullets"),
      paragraphs: gt("Paragraphs"),
      table: gt("Table"),
      brief: gt("Brief"),
      standard: gt("Standard"),
      detailed: gt("Detailed"),
      zh: gt("Chinese"),
      en: gt("English"),
      match: gt("Match the conversation"),
    };
    return `${artifacts[parts.artifact]} · ${dimensions[parts.dimension]} · ${values[entry.ruleValue]}`;
  };

  const formatSuppressionLabel = (item: SilanMemorySuppression): string => {
    if (item.ruleKey.startsWith("inference:")) {
      const cat = item.ruleKey.slice("inference:".length) as SilanInferenceCategory;
      const categoryLabels: Record<SilanInferenceCategory, string> = {
        personal: gt("Personal preferences", { $context: "silan blocked inference category" }),
        identity: gt("Personal background", { $context: "silan blocked inference category" }),
        emotion: gt("Mood & emotions", { $context: "silan blocked inference category" }),
        health: gt("Health & wellbeing", { $context: "silan blocked inference category" }),
        relationship: gt("Relationships", { $context: "silan blocked inference category" }),
        finances: gt("Finances", { $context: "silan blocked inference category" }),
        belief: gt("Beliefs & values", { $context: "silan blocked inference category" }),
        thirdParty: gt("Notes about others", { $context: "silan blocked inference category" }),
      };
      return categoryLabels[cat] ?? item.ruleKey;
    }
    try {
      const parts = workingRuleParts(item.ruleKey as Parameters<typeof workingRuleParts>[0]);
      const artifacts = {
        reply: gt("Reply"),
        document: gt("Document"),
        statusDraft: gt("Status draft"),
        code: gt("Code"),
      };
      const dimensions = { format: gt("Format"), length: gt("Length"), language: gt("Language") };
      return `${artifacts[parts.artifact]} · ${dimensions[parts.dimension]}`;
    } catch {
      return item.ruleKey;
    }
  };

  const openTopic = (conversationId: SilanConversationId) => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    void navigate({
      to: "/silan",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        conversationId,
      },
    });
  };

  const refreshEntries = () => {
    setExtraPages(null);
    entriesQuery.refresh();
  };

  const runSingleMutation = async (change: SilanMemoryEntryChange) => {
    return mutateEntryCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change,
      },
    });
  };

  const handleTogglePin = async (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry => entry !== undefined && entry.status === "active",
      );
    if (targets.length === 0) return;
    const shouldPin = targets.some((entry) => !entry.pinned);
    const toChange = targets.filter((entry) => entry.pinned !== shouldPin);
    if (toChange.length === 0) return;

    if (shouldPin && view.stats.pinnedCount + toChange.length > SILAN_MEMORY_PINNED_LIMIT) {
      showSilanUndoToast({
        message: gt("Always-on pinned limit ({limit}) reached. Unpin an entry first.", {
          limit: SILAN_MEMORY_PINNED_LIMIT,
          $context: "silan her pinned limit toast",
        }),
        durationMs: 4_000,
      });
      return;
    }

    setBusyKey("pin");
    setActionError(null);
    const updatedRecords: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly previousPinned: boolean;
    }> = [];
    let failed = false;
    for (const entry of toChange) {
      const res = await runSingleMutation({
        action: "setPinned",
        memoryId: entry.id,
        expectedRevision: entry.revision,
        pinned: shouldPin,
      });
      if (res._tag === "Success" && res.value.entry) {
        updatedRecords.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          previousPinned: entry.pinned,
        });
      } else {
        failed = true;
      }
    }
    setBusyKey(null);
    setSelectedIds(new Set());
    refreshEntries();

    if (updatedRecords.length > 0) {
      showSilanUndoToast({
        message: shouldPin
          ? gt("Pinned {count} to always-on (L0)", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            })
          : gt("Unpinned {count} from always-on", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updatedRecords) {
            await runSingleMutation({
              action: "setPinned",
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
              pinned: rec.previousPinned,
            });
          }
          refreshEntries();
        },
      });
    } else if (failed) {
      setActionError(gt("Could not update pinned state."));
    }
  };

  const handleTogglePause = async (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry =>
          entry !== undefined && (entry.status === "active" || entry.status === "paused"),
      );
    if (targets.length === 0) return;
    const shouldPause = targets.some((entry) => entry.status === "active");
    const toChange = targets.filter((entry) =>
      shouldPause ? entry.status === "active" : entry.status === "paused",
    );
    if (toChange.length === 0) return;

    setBusyKey("pause");
    setActionError(null);
    const updatedRecords: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly undoAction: "pause" | "resume";
    }> = [];
    for (const entry of toChange) {
      const res = await runSingleMutation({
        action: shouldPause ? "pause" : "resume",
        memoryId: entry.id,
        expectedRevision: entry.revision,
      });
      if (res._tag === "Success" && res.value.entry) {
        updatedRecords.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          undoAction: shouldPause ? "resume" : "pause",
        });
      }
    }
    setBusyKey(null);
    setSelectedIds(new Set());
    refreshEntries();

    if (updatedRecords.length > 0) {
      showSilanUndoToast({
        message: shouldPause
          ? gt("Paused {count} memories; won't be read in the next reply", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            })
          : gt("Resumed {count} memories", {
              count: updatedRecords.length,
              $context: "silan her undo toast",
            }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updatedRecords) {
            await runSingleMutation({
              action: rec.undoAction,
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
            });
          }
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not update memory status."));
    }
  };

  const handleMoveScope = async (
    ids: ReadonlyArray<SilanMemoryId>,
    nextSpaceId: SilanSpaceId | null,
  ) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const nextScope: SilanMemoryScope =
      nextSpaceId === null ? { kind: "global" } : { kind: "space", spaceId: nextSpaceId };
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter(
        (entry): entry is SilanMemoryEntry =>
          entry !== undefined && (entry.status === "active" || entry.status === "paused"),
      );
    if (targets.length === 0) {
      setMoveScopeTargets(null);
      return;
    }

    setBusyKey("move");
    setActionError(null);
    const updatedRecords: Array<{
      readonly memoryId: SilanMemoryId;
      readonly nextRevision: SilanRevision;
      readonly previousScope: SilanMemoryScope;
    }> = [];
    for (const entry of targets) {
      const res = await runSingleMutation({
        action: "setScope",
        memoryId: entry.id,
        expectedRevision: entry.revision,
        scope: nextScope,
      });
      if (res._tag === "Success" && res.value.entry) {
        updatedRecords.push({
          memoryId: res.value.entry.id,
          nextRevision: res.value.entry.revision,
          previousScope: entry.scope,
        });
      }
    }
    setBusyKey(null);
    setMoveScopeTargets(null);
    setSelectedIds(new Set());
    refreshEntries();

    if (updatedRecords.length > 0) {
      const targetLabel =
        nextSpaceId === null ? globalLabel : (spacesById.get(nextSpaceId)?.title ?? globalLabel);
      showSilanUndoToast({
        message: gt("Moved {count} to “{scope}”", {
          count: updatedRecords.length,
          scope: targetLabel,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          for (const rec of updatedRecords) {
            await runSingleMutation({
              action: "setScope",
              memoryId: rec.memoryId,
              expectedRevision: rec.nextRevision,
              scope: rec.previousScope,
            });
          }
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not move memory."));
    }
  };

  const handleForgetEntries = (ids: ReadonlyArray<SilanMemoryId>) => {
    if (!canMutateMemory || busyKey !== null || ids.length === 0) return;
    const targets = ids
      .map((id) => view.entryById.get(id))
      .filter((entry): entry is SilanMemoryEntry => entry !== undefined)
      .map((entry) => ({ memoryId: entry.id, revision: entry.revision }));
    if (targets.length === 0) return;
    if (editingId !== null && ids.includes(editingId)) {
      setEditingId(null);
    }
    if (detailId !== null && ids.includes(detailId)) {
      setDetailId(null);
    }
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
    setActionError(null);
    silanHerForgetQueue.scheduleBatch(environmentId, targets);
  };

  const handleSaveInlineEdit = async (entry: SilanMemoryEntry) => {
    const trimmed = editingBody.trim();
    if (!trimmed || !canMutateMemory || busyKey !== null) return;
    if (trimmed === entry.body) {
      setEditingId(null);
      return;
    }
    setBusyKey(entry.id);
    setActionError(null);
    const res = await runSingleMutation({
      action: "revise",
      memoryId: entry.id,
      expectedRevision: entry.revision,
      body: trimmed,
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value.entry) {
      const nextEntry = res.value.entry;
      setEditingId(null);
      if (detailId === entry.id) setDetailId(nextEntry.id);
      setFocusedId(nextEntry.id);
      refreshEntries();
      showSilanUndoToast({
        message: gt("Saved revision v{revision}", {
          revision: nextEntry.revision,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          await runSingleMutation({
            action: "revise",
            memoryId: nextEntry.id,
            expectedRevision: nextEntry.revision,
            body: entry.body,
          });
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not save revision."));
    }
  };

  const handleSaveRecord = async () => {
    if (!canMutateMemory || busyKey !== null) return;
    const change = buildRecordMemoryEntryChange({
      body: recordBody,
      spaceId: recordScopeId,
      kind: recordKind,
      sensitivity: recordSensitivity,
    });
    if (!change) return;
    setBusyKey("record");
    setActionError(null);
    const res = await runSingleMutation(change);
    setBusyKey(null);
    if (res._tag === "Success") {
      setRecordOpen(false);
      setRecordBody("");
      setSearchQuery("");
      if (res.value.entry) {
        setFocusedId(res.value.entry.id);
      }
      refreshEntries();
      showSilanUndoToast({
        message: gt("Saved to memory; active from the next reply", {
          $context: "silan her record toast",
        }),
        durationMs: 4_000,
      });
    } else {
      setActionError(gt("Could not save memory."));
    }
  };

  const handleResolveCandidate = async (
    entry: SilanMemoryEntry,
    mode: "confirm" | "reject" | "block" | "keepExisting" | "replaceWithCandidate" | "keepBoth",
  ) => {
    if (!canMutateMemory || busyKey !== null) return;
    setBusyKey(entry.id);
    setActionError(null);
    const change: SilanMemoryEntryChange =
      mode === "confirm"
        ? { action: "confirm", memoryId: entry.id, expectedRevision: entry.revision }
        : mode === "reject"
          ? { action: "retract", memoryId: entry.id, expectedRevision: entry.revision }
          : mode === "block"
            ? { action: "block", memoryId: entry.id, expectedRevision: entry.revision }
            : {
                action: "resolveConflict",
                memoryId: entry.id,
                expectedRevision: entry.revision,
                resolution: mode,
              };
    const res = await runSingleMutation(change);
    setBusyKey(null);
    if (res._tag === "Failure") {
      setActionError(gt("Could not update candidate memory."));
    }
    refreshEntries();
  };

  const handleUnblockSuppression = async (item: SilanMemorySuppression) => {
    if (!canMutateMemory || busyKey !== null) return;
    const label = formatSuppressionLabel(item);
    setBusyKey(`unblock:${item.ruleKey}`);
    setActionError(null);
    const res = await runSingleMutation({
      action: "unblock",
      scopeKind: item.scopeKind,
      scopeId: item.scopeId,
      ruleKey: item.ruleKey,
    });
    setBusyKey(null);
    refreshEntries();
    if (res._tag === "Success") {
      showSilanUndoToast({
        message: gt("Unblocked “{category}”", {
          category: label,
          $context: "silan her undo toast",
        }),
        durationMs: 5_000,
        onUndo: async () => {
          await runSingleMutation({
            action: "blockSuppression",
            scopeKind: item.scopeKind,
            scopeId: item.scopeId,
            ruleKey: item.ruleKey,
          });
          refreshEntries();
        },
      });
    } else {
      setActionError(gt("Could not unblock inference category."));
    }
  };

  const handleRevokeGrant = async (grant: SilanMemoryGrantItem) => {
    if (!canRevokeGrant || busyKey !== null) return;
    setBusyKey(`grant:${grant.grantId}`);
    setActionError(null);
    const res = await revokeGrantCmd({
      environmentId,
      input: { grantId: grant.grantId },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      const botName = grant.botName ?? botNameById.get(grant.botId) ?? grant.botId;
      showSilanUndoToast({
        message: gt("Revoked read access for “{bot}” (future reads blocked)", {
          bot: botName,
          $context: "silan her revoke grant toast",
        }),
        durationMs: 4_000,
      });
    } else {
      setActionError(gt("Could not revoke Bot read access."));
    }
  };

  const handleLoadMore = async () => {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    const pageParams = buildListMemoryEntriesParams(filters, { before: nextCursor });
    const res = await listEntriesCmd({ environmentId, input: pageParams });
    setLoadingMore(false);
    if (res._tag === "Success") {
      setExtraPages((prev) => ({
        filterKey,
        entries: [
          ...(prev && prev.filterKey === filterKey ? prev.entries : []),
          ...res.value.entries,
        ],
        nextCursor: res.value.nextCursor,
      }));
    } else {
      setActionError(gt("Could not load more memories."));
    }
  };

  const projectedBatches = projectConsolidationBatches({
    batches: consolidationQuery.data?.batches ?? [],
    extraBatches: extraBatches?.batches,
  });
  const restorationView = projectMemoryRestorations({
    restorations: consolidationQuery.data?.restorations ?? [],
    acknowledgedIds: ackedRestorationIds,
  });
  const dailyConsolidationUsage = consolidationQuery.data?.dailyUsage ?? null;
  const batchesNextCursor = extraBatches
    ? extraBatches.nextCursor
    : (consolidationQuery.data?.nextCursor ?? null);

  const toggleBatchExpanded = (batchId: SilanMemoryConsolidationBatchId) => {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  };

  const handleRunConsolidation = async () => {
    if (!canRunConsolidation || busyKey !== null) return;
    setBusyKey("consolidate");
    setActionError(null);
    const req = resolveManualConsolidationRequest({
      llmEnabled: llmConsolidationEnabled,
      scopeFilter,
    });
    const res = await runConsolidationCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        ...req,
      },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      setExtraBatches(null);
      consolidationQuery.refresh();
      refreshEntries();
      if (res.value.batch.operations.length > 0) {
        setExpandedBatchIds((prev) => new Set(prev).add(res.value.batch.batchId));
      }
      updateUrlSearch({ tab: "tidy" });
      showSilanUndoToast({
        message: !llmConsolidationEnabled
          ? gt("Ran zero-cost local tidy only. Enable LLM consolidation in Settings for merges.", {
              $context: "silan her consolidation toast",
            })
          : res.value.batch.status === "applied"
            ? gt("Tidy pass complete. Undo anytime from Tidy history.", {
                $context: "silan her consolidation toast",
              })
            : gt("Everything looks tidy already. No changes needed.", {
                $context: "silan her consolidation toast",
              }),
        durationMs: 4_500,
      });
      return;
    }

    const parsed = extractSilanConsolidationError(res.cause);
    if (parsed?.reason === "budgetExceeded") {
      consolidationQuery.refresh();
      updateUrlSearch({ tab: "tidy" });
      setActionError(
        dailyConsolidationUsage
          ? gt(
              "Daily LLM consolidation budget reached ({calls}/{maxCalls} calls · {tokens}/{maxTokens} tokens · ${cost}/${maxCost}). Try again tomorrow, or turn off LLM consolidation in Settings for zero-cost local checks.",
              {
                calls: dailyConsolidationUsage.calls,
                maxCalls: dailyConsolidationUsage.maxCalls,
                tokens: dailyConsolidationUsage.tokens.toLocaleString(),
                maxTokens: dailyConsolidationUsage.maxTokens.toLocaleString(),
                cost: dailyConsolidationUsage.costUsd.toFixed(3),
                maxCost: dailyConsolidationUsage.maxCostUsd.toFixed(2),
                $context: "silan her consolidation budget error",
              },
            )
          : gt(
              "Daily LLM consolidation budget reached. Try again tomorrow, or turn off LLM consolidation in Settings for zero-cost local checks.",
              { $context: "silan her consolidation budget error" },
            ),
      );
      return;
    }
    if (parsed?.reason === "modelUnavailable") {
      setActionError(
        gt("Her model is not ready for LLM consolidation. Check Her model in Settings.", {
          $context: "silan her consolidation error",
        }),
      );
      return;
    }
    setActionError(
      gt("Could not run memory consolidation.", { $context: "silan her consolidation error" }),
    );
  };

  const handleConfirmUndoBatch = async () => {
    const target = undoConfirmBatch;
    if (!target || !canUndoConsolidation || busyKey !== null) return;
    setBusyKey("undo-batch");
    setActionError(null);
    const res = await undoConsolidationCmd({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        batchId: target.batch.batchId,
      },
    });
    setBusyKey(null);
    setUndoConfirmBatch(null);

    if (res._tag === "Success") {
      setUndoConflictByBatch((prev) => {
        if (!prev.has(target.batch.batchId)) return prev;
        const next = new Map(prev);
        next.delete(target.batch.batchId);
        return next;
      });
      setExtraBatches(null);
      consolidationQuery.refresh();
      refreshEntries();
      showSilanUndoToast({
        message: gt("Undid tidy batch; previous memories restored.", {
          $context: "silan her consolidation toast",
        }),
        durationMs: 4_500,
      });
      return;
    }

    const parsed = extractSilanConsolidationError(res.cause);
    if (parsed?.reason === "undoConflict") {
      const conflicts = resolveUndoConflictMemories({
        conflictingMemoryIds: parsed.conflictingMemoryIds,
        entryById: view.entryById,
        operations: target.batch.operations,
      });
      setUndoConflictByBatch((prev) => new Map(prev).set(target.batch.batchId, conflicts));
      return;
    }
    if (parsed?.reason === "alreadyUndone") {
      consolidationQuery.refresh();
      setActionError(
        gt("This tidy batch was already undone.", { $context: "silan her consolidation error" }),
      );
      return;
    }
    if (parsed?.reason === "notUndoable") {
      setActionError(
        gt("This tidy batch did not modify any memories that can be undone.", {
          $context: "silan her consolidation error",
        }),
      );
      return;
    }
    setActionError(
      gt("Could not undo this tidy batch.", { $context: "silan her consolidation error" }),
    );
  };

  const handleAcknowledgeRestoration = async (restorationId: SilanMemoryRestorationId) => {
    if (!canAcknowledgeRestoration || busyKey !== null) return;
    setBusyKey(`ack:${restorationId}`);
    setActionError(null);
    setAckedRestorationIds((prev) => new Set(prev).add(restorationId));
    const res = await ackRestorationCmd({
      environmentId,
      input: { restorationId },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      consolidationQuery.refresh();
      return;
    }
    setAckedRestorationIds((prev) => {
      const next = new Set(prev);
      next.delete(restorationId);
      return next;
    });
    setActionError(
      gt("Could not acknowledge restoration notice.", { $context: "silan her restore error" }),
    );
  };

  const handleInspectRestoredMemory = (memoryId: SilanMemoryId) => {
    setFocusedId(memoryId);
    setDetailId(memoryId);
    const notInCurrentEntries = !view.entryById.has(memoryId);
    if (notInCurrentEntries) {
      setKindFilter("all");
      setSensFilter("all");
      setStatusFilter("all");
      setSearchQuery("");
      setSearchState(null);
    }
    if (activeTab !== "about" || notInCurrentEntries) {
      updateUrlSearch({
        tab: "about",
        ...(notInCurrentEntries ? { space: "all" } : {}),
        focus: memoryEntryKey(memoryId),
      });
    }
  };

  const handleLoadMoreBatches = async () => {
    if (batchesNextCursor === null || loadingMoreBatches) return;
    setLoadingMoreBatches(true);
    const res = await listConsolidationCmd({
      environmentId,
      input: {
        before: batchesNextCursor,
        limit: 40,
        includeRestorations: false,
      },
    });
    setLoadingMoreBatches(false);
    if (res._tag === "Success") {
      setExtraBatches((prev) => ({
        batches: [...(prev?.batches ?? []), ...res.value.batches],
        nextCursor: res.value.nextCursor,
      }));
    } else {
      setActionError(
        gt("Could not load more tidy history.", { $context: "silan her consolidation error" }),
      );
    }
  };

  const clearAllFilters = () => {
    setKindFilter("all");
    setSensFilter("all");
    setStatusFilter("active");
    setSearchQuery("");
    setSearchState(null);
    updateUrlSearch({ space: "all" });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Linear-style single-key console shortcuts with IME, input, and overlay guards
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const hasOpenPopup =
        Array.from(
          document.querySelectorAll('[data-popup-open], [role="dialog"]:not([hidden])'),
        ).some(
          (el) =>
            el.closest('[data-slot="toast-viewport"], [data-slot="toast-viewport-anchored"]') ===
            null,
        ) &&
        !helpOpen &&
        moveScopeTargets === null;
      const inField = isEditableEventTarget(event.target);
      const action = resolveSilanHerKeyAction({
        key: event.key,
        keyCode: event.keyCode,
        isComposing: event.isComposing,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        inField,
        backgroundOverlayOpen: sidebarBackground || hasOpenPopup,
        helpOpen,
        moveScopeOpen: moveScopeTargets !== null,
        hasEditing: editingId !== null,
        hasRecordOpen: recordOpen,
        hasDetailOpen: detailVisible,
        activeTab,
        hasListItems: view.listEntries.length > 0,
        hasFocusedItem: resolvedFocusedId !== null,
        selectionCount: visibleSelectedIds.size,
        hasBlockedItems: suppressions.length > 0,
      });

      if (action === "ignore") return;

      switch (action) {
        case "escape-help":
          event.preventDefault();
          setHelpOpen(false);
          return;
        case "escape-move":
          event.preventDefault();
          setMoveScopeTargets(null);
          return;
        case "escape-edit":
          event.preventDefault();
          setEditingId(null);
          return;
        case "escape-record":
          event.preventDefault();
          setRecordOpen(false);
          return;
        case "escape-detail":
          event.preventDefault();
          setDetailId(null);
          return;
        case "escape-selection":
          event.preventDefault();
          setSelectedIds(new Set());
          return;
        case "escape-blur":
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          return;
        case "escape-focus":
          event.preventDefault();
          setFocusedId(null);
          return;
        case "next": {
          event.preventDefault();
          const curIdx = resolvedFocusedId
            ? view.listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
            : -1;
          const next = view.listEntries[Math.min(view.listEntries.length - 1, curIdx + 1)];
          if (next) {
            setFocusedId(next.id);
            document
              .querySelector(`[data-silan-her-row-id="${next.id}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        case "prev": {
          event.preventDefault();
          const curIdx = resolvedFocusedId
            ? view.listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
            : view.listEntries.length;
          const prev = view.listEntries[Math.max(0, curIdx <= 0 ? 0 : curIdx - 1)];
          if (prev) {
            setFocusedId(prev.id);
            document
              .querySelector(`[data-silan-her-row-id="${prev.id}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        case "toggle-detail":
          if (!resolvedFocusedId) return;
          event.preventDefault();
          setDetailId((prev) => (prev === resolvedFocusedId ? null : resolvedFocusedId));
          return;
        case "toggle-select":
          if (!resolvedFocusedId) return;
          event.preventDefault();
          setSelectedIds((prev) => toggleBatchSelectionId(prev, resolvedFocusedId));
          return;
        case "pin": {
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          void handleTogglePin(targets);
          return;
        }
        case "edit": {
          if (!resolvedFocusedId || !canMutateMemory) return;
          const entry = view.entryById.get(resolvedFocusedId);
          if (!entry || entry.kind === "workingRule" || entry.status === "candidate") return;
          event.preventDefault();
          setEditingId(entry.id);
          setEditingBody(entry.body);
          return;
        }
        case "move": {
          if (!canMutateMemory) return;
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          if (targets.length > 0) setMoveScopeTargets(targets);
          return;
        }
        case "pause": {
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          void handleTogglePause(targets);
          return;
        }
        case "forget": {
          event.preventDefault();
          const targets = resolveBatchActionTargets(visibleSelectedIds, resolvedFocusedId);
          handleForgetEntries(targets);
          return;
        }
        case "unblock": {
          const firstBlocked = suppressions[0];
          if (!firstBlocked) return;
          event.preventDefault();
          void handleUnblockSuppression(firstBlocked);
          return;
        }
        case "focus-search":
          event.preventDefault();
          searchInputRef.current?.focus();
          return;
        case "open-record":
          if (!canMutateMemory) return;
          event.preventDefault();
          setRecordScopeId(resolveSilanHerDefaultRecordScope(scopeFilter));
          setRecordOpen(true);
          setRecordFocusNonce((n) => n + 1);
          return;
        case "toggle-help":
          event.preventDefault();
          setHelpOpen((prev) => !prev);
          return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  });

  const focusedIndex = resolvedFocusedId
    ? view.listEntries.findIndex((entry) => entry.id === resolvedFocusedId)
    : -1;
  const editingIndex = editingId
    ? view.listEntries.findIndex((entry) => entry.id === editingId)
    : -1;
  const virtualWindow = computeVirtualWindow({
    itemCount: view.listEntries.length,
    scrollTop: scrollMetrics.scrollTop,
    viewportHeight: scrollMetrics.viewportHeight,
    pinnedIndex: editingIndex >= 0 ? editingIndex : focusedIndex >= 0 ? focusedIndex : undefined,
  });
  const renderedRows = view.listEntries.slice(virtualWindow.start, virtualWindow.end);

  const selectedList = [...visibleSelectedIds]
    .map((id) => view.entryById.get(id))
    .filter((entry): entry is SilanMemoryEntry => entry !== undefined);
  const allSelectedPaused =
    selectedList.length > 0 && selectedList.every((entry) => entry.status === "paused");

  const scopeButtons: ReadonlyArray<{
    readonly filter: SilanHerScopeFilter;
    readonly key: string;
    readonly label: string;
  }> = [
    {
      filter: { kind: "all" },
      key: "all",
      label: gt("All", { $context: "silan her scope strip" }),
    },
    { filter: { kind: "global" }, key: "global", label: globalLabel },
    ...spaces.map((space) => ({
      filter: { kind: "space", spaceId: space.id } as const,
      key: space.id,
      label: space.title,
    })),
    {
      filter: { kind: "conversation" },
      key: "conversation",
      label: gt("Topic temporary", { $context: "silan her scope strip" }),
    },
    {
      filter: { kind: "bot" },
      key: "bot",
      label: gt("Bot experience", { $context: "silan her scope strip" }),
    },
  ];

  const isInitialLoading = entriesQuery.isPending && entriesQuery.data === null;
  const isInitialError = entriesQuery.error !== null && entriesQuery.data === null;
  const decidedWorks = filterSilanHerDecidedWorks({
    works: worksQuery.data?.works ?? [],
    scope: scopeFilter,
    searchQuery,
  });

  return (
    <div
      data-silan-her-console=""
      data-silan-her-batch-active={visibleSelectedIds.size > 0 ? "true" : undefined}
    >
      <div data-silan-her-main="">
        {isElectron ? (
          <div
            aria-hidden="true"
            className={cn(
              "drag-region shrink-0",
              isMacPlatform(navigator.platform) ? "h-7 md:h-4" : "h-3",
            )}
          />
        ) : null}

        {/* Quiet 44px topbar (no bottom divider line) */}
        <WorkspacePageHeader electron={isElectron} className="justify-between">
          <span className="truncate text-sm font-medium text-foreground">
            <T context="silan her page title">What she remembers</T>
          </span>
          <div className="flex items-center gap-1.5">
            {canRunConsolidation ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="compact"
                      disabled={busyKey !== null}
                      onClick={() => void handleRunConsolidation()}
                    />
                  }
                >
                  {busyKey === "consolidate" ? (
                    <T context="silan her consolidation trigger">Tidying…</T>
                  ) : (
                    <T context="silan her consolidation trigger">Tidy up</T>
                  )}
                </TooltipTrigger>
                <TooltipPopup>
                  {llmConsolidationEnabled
                    ? gt("Run reply-only LLM consolidation within daily budget", {
                        $context: "silan her consolidation trigger tooltip",
                      })
                    : gt("Zero-cost local tidy only (LLM consolidation is off in Settings)", {
                        $context: "silan her consolidation trigger tooltip",
                      })}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt("Keyboard shortcuts", { $context: "silan her shortcuts button" })}
              onClick={() => setHelpOpen(true)}
            >
              <CircleHelpIcon aria-hidden="true" />
            </Button>
          </div>
        </WorkspacePageHeader>

        <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-hidden">
          <ScrollArea className="h-full">
            <div className="px-4 pt-2 pb-24 sm:px-9 sm:pt-5">
              <div className="mx-auto max-w-180">
                {/* Page Header with breathing room */}
                <section className="pt-2 pb-5.5">
                  <h1
                    data-silan-display=""
                    className="text-xl leading-7 font-medium tracking-tight text-balance text-foreground sm:text-2xl sm:leading-8"
                  >
                    <T>You, through her eyes</T>
                  </h1>
                  <p className="mt-1.5 max-w-140 text-sm leading-5.25 text-muted-foreground">
                    <T>
                      Long-term memories, working habits, and Bot experience organized across
                      spaces. Revise, pause, or forget any entry and the next reply follows it
                      immediately.
                    </T>
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                    <span>
                      <strong className="font-medium text-foreground">
                        {view.stats.activeCount}
                      </strong>{" "}
                      <T context="silan her stats">active</T>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <strong className="font-medium text-foreground">
                        {`${view.stats.pinnedCount} / ${SILAN_MEMORY_PINNED_LIMIT}`}
                      </strong>{" "}
                      <T context="silan her stats">always-on pinned</T>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <span
                        className={cn(
                          view.stats.waitingCount > 0 && "font-medium text-silan-ochre-foreground",
                        )}
                      >
                        {view.stats.waitingCount}
                      </span>{" "}
                      <T context="silan her stats">to review</T>
                    </span>
                  </div>
                </section>

                {/* Primary tabs (2px cobalt underline) */}
                <div className="mb-4.5 flex items-center justify-between gap-4 border-b border-border">
                  <div className="flex items-center gap-5.5 overflow-x-auto" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      data-silan-her-tab=""
                      aria-selected={activeTab === "about"}
                      onClick={() => updateUrlSearch({ tab: "about" })}
                    >
                      <T context="silan her tab">About you</T>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-silan-her-tab=""
                      aria-selected={activeTab === "tidy"}
                      onClick={() => updateUrlSearch({ tab: "tidy" })}
                    >
                      <span>
                        <T context="silan her tab">Tidy history</T>
                      </span>
                      {restorationView.hasUnacknowledged ? (
                        <span
                          data-silan-her-tab-dot=""
                          aria-label={gt("Host restored memories to review", {
                            $context: "silan her tidy tab dot",
                          })}
                        />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-silan-her-tab=""
                      aria-selected={activeTab === "decided"}
                      onClick={() => updateUrlSearch({ tab: "decided" })}
                    >
                      <T context="silan her tab">Calls made</T>
                    </button>
                  </div>
                </div>

                {actionError ? (
                  <div className="mb-4">
                    <SilanPaperCallout tone="danger" role="alert">
                      {actionError}
                    </SilanPaperCallout>
                  </div>
                ) : null}

                {activeTab === "about" ? (
                  isInitialLoading ? (
                    <div
                      className="flex flex-col gap-3.5 py-2"
                      aria-busy="true"
                      data-silan-her-loading=""
                    >
                      <div className="text-xs text-muted-foreground">
                        <T context="silan her loading state">Loading memories…</T>
                      </div>
                      <div className="flex flex-col gap-1.75 py-2">
                        <div data-silan-her-static-bar="" className="w-[74%]" />
                        <div data-silan-her-static-bar="sm" className="w-[38%]" />
                      </div>
                      <div className="flex flex-col gap-1.75 py-2">
                        <div data-silan-her-static-bar="" className="w-[88%]" />
                        <div data-silan-her-static-bar="sm" className="w-[30%]" />
                      </div>
                      <div className="flex flex-col gap-1.75 py-2">
                        <div data-silan-her-static-bar="" className="w-[62%]" />
                        <div data-silan-her-static-bar="sm" className="w-[44%]" />
                      </div>
                    </div>
                  ) : isInitialError ? (
                    <div
                      role="alert"
                      data-silan-her-error=""
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3.5"
                    >
                      <div>
                        <div className="text-sm font-medium text-destructive-foreground">
                          <T context="silan her error title">
                            Could not connect to local memory store
                          </T>
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          <T context="silan her error desc">
                            Your latest filters were not applied. Check the local service and retry.
                          </T>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        onClick={() => entriesQuery.refresh()}
                      >
                        <T>Retry</T>
                      </Button>
                    </div>
                  ) : view.isFirstTimeEmpty && !recordOpen ? (
                    <div
                      data-silan-her-empty="first-time"
                      className="flex flex-col items-center gap-2.5 px-4 py-13 text-center"
                    >
                      <svg
                        width="42"
                        height="42"
                        viewBox="-1 -1 2 2"
                        aria-hidden="true"
                        className="text-primary/15"
                      >
                        <path
                          d={SILAN_FLOWER_PATH}
                          fill="currentColor"
                          stroke="var(--primary)"
                          strokeWidth={0.04}
                        />
                      </svg>
                      <h2 className="text-base font-medium text-foreground">
                        <T context="silan her empty title">Nothing remembered yet</T>
                      </h2>
                      <p className="max-w-100 text-sm leading-5.25 text-muted-foreground">
                        <T context="silan her empty desc">
                          Habits you share in conversation, space rules, and anything you note down
                          will be quietly gathered here by space.
                        </T>
                      </p>
                      {canMutateMemory ? (
                        <Button
                          type="button"
                          variant="default"
                          size="compact"
                          onClick={() => {
                            setRecordScopeId(resolveSilanHerDefaultRecordScope(scopeFilter));
                            setRecordOpen(true);
                            setRecordFocusNonce((n) => n + 1);
                          }}
                        >
                          <T context="silan her empty cta">Remember first entry</T>
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      {/* Toolbar: Server-side search + Remember primary button (B11 separated) */}
                      <div className="mb-3 flex flex-wrap items-center gap-2">
                        <div data-silan-her-search-box="">
                          <SearchIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <input
                            ref={searchInputRef}
                            type="search"
                            value={searchQuery}
                            onChange={(event) => setSearchQuery(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                              if (event.key === "Enter") {
                                event.preventDefault();
                                // B11: Enter only confirms search and focuses first hit; never creates a memory.
                                const first = view.listEntries[0];
                                if (first) {
                                  setFocusedId(first.id);
                                  event.currentTarget.blur();
                                }
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                if (searchQuery) {
                                  setSearchQuery("");
                                } else {
                                  event.currentTarget.blur();
                                }
                              }
                            }}
                            placeholder={gt("Search memories, quotes, or spaces…", {
                              $context: "silan her search placeholder",
                            })}
                            aria-label={gt("Search memories", {
                              $context: "silan her search label",
                            })}
                            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
                          />
                          <span className="text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
                            {searching
                              ? gt("Searching…", { $context: "silan her search status" })
                              : isSearchActive
                                ? gt("{count} hits", {
                                    count: view.listEntries.length,
                                    $context: "silan her search status",
                                  })
                                : ""}
                          </span>
                          {!searchQuery ? <span data-silan-her-kbd-hint="">/</span> : null}
                        </div>
                        {canMutateMemory ? (
                          <Button
                            type="button"
                            variant="default"
                            size="compact"
                            aria-expanded={recordOpen}
                            onClick={() => {
                              if (recordOpen) {
                                setRecordOpen(false);
                              } else {
                                setRecordScopeId(resolveSilanHerDefaultRecordScope(scopeFilter));
                                setRecordOpen(true);
                                setRecordFocusNonce((n) => n + 1);
                              }
                            }}
                          >
                            <T context="silan her open record bar">Remember</T>
                          </Button>
                        ) : null}
                      </div>

                      {/* Collapsible Record Drawer */}
                      {canMutateMemory ? (
                        <div
                          data-silan-her-record-drawer=""
                          data-open={recordOpen ? "true" : "false"}
                        >
                          <div inert={!recordOpen}>
                            <form
                              data-silan-her-record-card=""
                              onSubmit={(event) => {
                                event.preventDefault();
                                void handleSaveRecord();
                              }}
                            >
                              <textarea
                                ref={recordTextareaRef}
                                data-silan-her-record-input=""
                                value={recordBody}
                                maxLength={2000}
                                onChange={(event) => setRecordBody(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.nativeEvent.isComposing || event.keyCode === 229)
                                    return;
                                  if (event.key === "Escape") {
                                    event.preventDefault();
                                    setRecordOpen(false);
                                  } else if (
                                    event.key === "Enter" &&
                                    (event.metaKey || event.ctrlKey)
                                  ) {
                                    event.preventDefault();
                                    void handleSaveRecord();
                                  }
                                }}
                                placeholder={gt(
                                  "Write a fact, working habit, or space rule you want her to remember…",
                                  { $context: "silan her record placeholder" },
                                )}
                                aria-label={gt("New memory", {
                                  $context: "silan her record input",
                                })}
                              />
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <select
                                    data-silan-her-quiet-select="paper"
                                    aria-label={gt("Scope", { $context: "silan her record scope" })}
                                    value={recordScopeId ?? ""}
                                    onChange={(event) => {
                                      const val = event.target.value;
                                      setRecordScopeId(val ? (val as SilanSpaceId) : null);
                                    }}
                                  >
                                    <option value="">{globalLabel}</option>
                                    {spaces.map((space) => (
                                      <option key={space.id} value={space.id}>
                                        {space.title}
                                      </option>
                                    ))}
                                  </select>
                                  <select
                                    data-silan-her-quiet-select="paper"
                                    aria-label={gt("Category", {
                                      $context: "silan her record category",
                                    })}
                                    value={recordKind}
                                    onChange={(event) => {
                                      const next = event.target.value as Exclude<
                                        SilanMemoryEntryKind,
                                        "workingRule" | "skill"
                                      >;
                                      setRecordKind(next);
                                      if (next === "commemorative" || next === "witness") {
                                        setRecordSensitivity("commemorative");
                                      }
                                    }}
                                  >
                                    <option value="fact">{formatKindLabel("fact")}</option>
                                    <option value="preference">
                                      {formatKindLabel("preference")}
                                    </option>
                                    <option value="commemorative">
                                      {formatKindLabel("commemorative")}
                                    </option>
                                  </select>
                                  <select
                                    data-silan-her-quiet-select="paper"
                                    aria-label={gt("Sensitivity", {
                                      $context: "silan her record sensitivity",
                                    })}
                                    value={recordSensitivity}
                                    onChange={(event) =>
                                      setRecordSensitivity(
                                        event.target.value as SilanMemorySensitivity,
                                      )
                                    }
                                  >
                                    <option value="standard">
                                      {gt("Standard (space-readable)", {
                                        $context: "silan her record sensitivity option",
                                      })}
                                    </option>
                                    <option value="sensitive">
                                      {gt("Sensitive (no auto-Bot grant)", {
                                        $context: "silan her record sensitivity option",
                                      })}
                                    </option>
                                    <option value="commemorative">
                                      {gt("Private commemorative (no auto-Bot grant)", {
                                        $context: "silan her record sensitivity option",
                                      })}
                                    </option>
                                  </select>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <Button
                                    type="button"
                                    variant="ghost-muted"
                                    size="compact"
                                    disabled={busyKey === "record"}
                                    onClick={() => setRecordOpen(false)}
                                  >
                                    <T>Cancel</T>
                                  </Button>
                                  <Button
                                    type="submit"
                                    variant="default"
                                    size="compact"
                                    disabled={busyKey !== null || !recordBody.trim()}
                                  >
                                    <T context="silan her record submit">Save to memory</T>
                                  </Button>
                                </div>
                              </div>
                            </form>
                          </div>
                        </div>
                      ) : null}

                      {/* Scope strip + quiet select filters */}
                      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2">
                        <div
                          className="flex flex-wrap items-center gap-1"
                          role="group"
                          aria-label={gt("Filter by scope", { $context: "silan her filter bar" })}
                        >
                          {scopeButtons.map((btn) => {
                            const pressed = serializeSilanHerScopeFilter(scopeFilter) === btn.key;
                            return (
                              <button
                                key={btn.key}
                                type="button"
                                data-silan-her-scope-btn=""
                                aria-pressed={pressed}
                                onClick={() => updateUrlSearch({ space: btn.key })}
                              >
                                {btn.label}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            data-silan-her-quiet-select=""
                            aria-label={gt("Filter by category", {
                              $context: "silan her filter bar",
                            })}
                            value={kindFilter}
                            onChange={(event) =>
                              setKindFilter(event.target.value as SilanHerKindFilter)
                            }
                          >
                            <option value="all">
                              {gt("All types", { $context: "silan her kind filter" })}
                            </option>
                            <option value="fact">{formatKindLabel("fact")}</option>
                            <option value="preference">{formatKindLabel("preference")}</option>
                            <option value="workingRule">{formatKindLabel("workingRule")}</option>
                            <option value="commemorative">
                              {formatKindLabel("commemorative")}
                            </option>
                            <option value="skill">{formatKindLabel("skill")}</option>
                          </select>
                          <select
                            data-silan-her-quiet-select=""
                            aria-label={gt("Filter by sensitivity", {
                              $context: "silan her filter bar",
                            })}
                            value={sensFilter}
                            onChange={(event) =>
                              setSensFilter(event.target.value as SilanHerSensitivityFilter)
                            }
                          >
                            <option value="all">
                              {gt("All sensitivity", { $context: "silan her sensitivity filter" })}
                            </option>
                            <option value="standard">{formatSensitivityLabel("standard")}</option>
                            <option value="sensitive">{formatSensitivityLabel("sensitive")}</option>
                            <option value="commemorative">
                              {formatSensitivityLabel("commemorative")}
                            </option>
                          </select>
                          <select
                            data-silan-her-quiet-select=""
                            aria-label={gt("Filter by status", {
                              $context: "silan her filter bar",
                            })}
                            value={statusFilter}
                            onChange={(event) =>
                              setStatusFilter(event.target.value as SilanHerStatusFilter)
                            }
                          >
                            <option value="active">
                              {gt("Active", { $context: "silan her status filter" })}
                            </option>
                            <option value="paused">
                              {gt("Paused", { $context: "silan her status filter" })}
                            </option>
                            <option value="all">
                              {gt("All statuses", { $context: "silan her status filter" })}
                            </option>
                          </select>
                        </div>
                      </div>

                      {restorationView.latestUnacknowledged !== null && !isSearchActive ? (
                        <div className="mb-5">
                          <SilanHerRestoreBanner
                            restoration={restorationView.latestUnacknowledged}
                            unacknowledgedCount={restorationView.unacknowledged.length}
                            canAcknowledge={canAcknowledgeRestoration}
                            acknowledging={
                              busyKey ===
                              `ack:${restorationView.latestUnacknowledged.restorationId}`
                            }
                            onInspectMemory={handleInspectRestoredMemory}
                            onAcknowledge={(restorationId) =>
                              void handleAcknowledgeRestoration(restorationId)
                            }
                          />
                        </div>
                      ) : null}

                      {searchError ? (
                        <div
                          role="alert"
                          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-4 py-3"
                        >
                          <span className="text-xs text-destructive-foreground">{searchError}</span>
                          <Button
                            type="button"
                            variant="secondary"
                            size="compact"
                            onClick={() => setSearchRetryNonce((n) => n + 1)}
                          >
                            <T>Retry</T>
                          </Button>
                        </div>
                      ) : null}

                      {/* Waiting for Review & Conflicts */}
                      {view.waitingEntries.length > 0 ? (
                        <section className="mb-7">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <h2 className="text-xs font-medium text-silan-ochre-foreground tabular-nums">
                              {gt("Waiting for review & conflicts · {count}", {
                                count: view.waitingEntries.length,
                                $context: "silan her candidates heading",
                              })}
                            </h2>
                          </div>
                          <div className="flex flex-col gap-2.5">
                            {view.waitingEntries.map((cand) => {
                              const conflictTarget = cand.conflictWithId
                                ? (view.entryById.get(cand.conflictWithId) ?? null)
                                : null;
                              const isConflict = cand.conflictWithId !== null;
                              const canBlock = Boolean(cand.inferenceCategory || cand.ruleKey);
                              const isBusy = busyKey === cand.id;
                              return (
                                <div key={cand.id} data-silan-her-wait-card="">
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                                    <span className="font-medium text-silan-ochre-foreground">
                                      {isConflict ? (
                                        <T context="silan her candidate badge">Conflict</T>
                                      ) : (
                                        <T context="silan her candidate badge">Needs review</T>
                                      )}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatScopeLabel(cand)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatKindLabel(cand.kind)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatShortSilanMonthDay(cand.updatedAt)}</span>
                                  </div>

                                  {isConflict ? (
                                    <div className="mt-0.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                      <div className="rounded-lg bg-silan-mist px-2.75 py-2.25">
                                        <div className="mb-1 text-2xs text-muted-foreground">
                                          <T context="silan her conflict col">
                                            Previously remembered
                                          </T>
                                        </div>
                                        <div className="text-sm leading-5 text-foreground">
                                          {conflictTarget?.body ??
                                            gt("Existing memory", {
                                              $context: "silan her conflict fallback",
                                            })}
                                        </div>
                                      </div>
                                      <div className="rounded-lg bg-silan-mist px-2.75 py-2.25">
                                        <div className="mb-1 text-2xs text-muted-foreground">
                                          <T context="silan her conflict col">Newly mentioned</T>
                                        </div>
                                        <div className="text-sm leading-5 text-foreground">
                                          {cand.body}
                                        </div>
                                      </div>
                                    </div>
                                  ) : (
                                    <>
                                      <div className="text-sm leading-5.5 text-foreground">
                                        {cand.kind === "workingRule"
                                          ? formatRuleLabel(cand)
                                          : cand.body}
                                      </div>
                                      {cand.evidenceQuote ? (
                                        <blockquote data-silan-her-quote="">
                                          {`“${cand.evidenceQuote}”`}
                                        </blockquote>
                                      ) : null}
                                    </>
                                  )}

                                  {canMutateMemory ? (
                                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                      {isConflict ? (
                                        <>
                                          <Button
                                            type="button"
                                            variant="default"
                                            size="compact"
                                            disabled={isBusy || busyKey !== null}
                                            onClick={() =>
                                              void handleResolveCandidate(
                                                cand,
                                                "replaceWithCandidate",
                                              )
                                            }
                                          >
                                            <T context="silan her conflict action">
                                              Replace with new
                                            </T>
                                          </Button>
                                          <Button
                                            type="button"
                                            variant="secondary"
                                            size="compact"
                                            disabled={isBusy || busyKey !== null}
                                            onClick={() =>
                                              void handleResolveCandidate(cand, "keepExisting")
                                            }
                                          >
                                            <T context="silan her conflict action">Keep existing</T>
                                          </Button>
                                          <Button
                                            type="button"
                                            variant="ghost-muted"
                                            size="compact"
                                            disabled={isBusy || busyKey !== null}
                                            onClick={() =>
                                              void handleResolveCandidate(cand, "keepBoth")
                                            }
                                          >
                                            <T context="silan her conflict action">Keep both</T>
                                          </Button>
                                        </>
                                      ) : (
                                        <>
                                          <Button
                                            type="button"
                                            variant="default"
                                            size="compact"
                                            disabled={isBusy || busyKey !== null}
                                            onClick={() =>
                                              void handleResolveCandidate(cand, "confirm")
                                            }
                                          >
                                            <T context="silan her candidate action">Keep it</T>
                                          </Button>
                                          <Button
                                            type="button"
                                            variant="secondary"
                                            size="compact"
                                            disabled={isBusy || busyKey !== null}
                                            onClick={() =>
                                              void handleResolveCandidate(cand, "reject")
                                            }
                                          >
                                            <T context="silan her candidate action">Dismiss</T>
                                          </Button>
                                          {canBlock ? (
                                            <Button
                                              type="button"
                                              variant="ghost-muted"
                                              size="compact"
                                              disabled={isBusy || busyKey !== null}
                                              onClick={() =>
                                                void handleResolveCandidate(cand, "block")
                                              }
                                            >
                                              <T context="silan her candidate action">
                                                Stop guessing this kind
                                              </T>
                                            </Button>
                                          ) : null}
                                        </>
                                      )}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      ) : null}

                      {/* Unified Memory List */}
                      <section className="mb-7">
                        <div className="mb-2 flex items-center justify-between gap-2.5">
                          <h2 className="text-xs font-medium text-muted-foreground tabular-nums">
                            {gt("Memories · {count}", {
                              count: view.listEntries.length,
                              $context: "silan her list heading",
                            })}
                          </h2>
                          <span className="hidden text-xs text-muted-foreground sm:inline">
                            <T context="silan her list hint">
                              Click a row for citations & Bot access
                            </T>
                          </span>
                        </div>

                        {view.listEntries.length === 0 ? (
                          view.isFirstTimeEmpty ? null : (
                            <div
                              data-silan-her-empty="no-match"
                              className="flex flex-col items-center gap-2.5 px-4 py-13 text-center"
                            >
                              <p className="text-base font-medium text-foreground">
                                <T context="silan her no-match title">
                                  No memories match these filters
                                </T>
                              </p>
                              <p className="max-w-100 text-sm leading-5.25 text-muted-foreground">
                                <T context="silan her no-match desc">
                                  Try another keyword, or broaden your scope and sensitivity
                                  filters.
                                </T>
                              </p>
                              <Button
                                type="button"
                                variant="primary-text"
                                size="compact"
                                onClick={clearAllFilters}
                              >
                                <T context="silan her no-match clear">Clear filters</T>
                              </Button>
                            </div>
                          )
                        ) : (
                          <>
                            <div
                              ref={listContainerRef}
                              role="list"
                              aria-label={gt("Memory list", { $context: "silan her list label" })}
                              data-virtualized={virtualWindow.virtualized ? "true" : undefined}
                              className="flex flex-col gap-0.5"
                            >
                              {virtualWindow.topSpacerPx > 0 ? (
                                <div
                                  aria-hidden="true"
                                  style={{ height: virtualWindow.topSpacerPx }}
                                />
                              ) : null}

                              {renderedRows.map((entry) => {
                                if (editingId === entry.id) {
                                  return (
                                    <div key={entry.id} data-silan-her-inline-edit="">
                                      <textarea
                                        ref={inlineEditRef}
                                        value={editingBody}
                                        maxLength={2000}
                                        rows={2}
                                        onChange={(event) => setEditingBody(event.target.value)}
                                        onKeyDown={(event) => {
                                          if (
                                            event.nativeEvent.isComposing ||
                                            event.keyCode === 229
                                          ) {
                                            return;
                                          }
                                          if (event.key === "Escape") {
                                            event.preventDefault();
                                            setEditingId(null);
                                          } else if (
                                            event.key === "Enter" &&
                                            (event.metaKey || event.ctrlKey)
                                          ) {
                                            event.preventDefault();
                                            void handleSaveInlineEdit(entry);
                                          }
                                        }}
                                        aria-label={gt("Memory text", {
                                          $context: "silan her inline edit",
                                        })}
                                        className="min-h-13.5 w-full resize-y border-0 bg-transparent text-sm leading-5.5 text-foreground focus:outline-none"
                                      />
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                        <span>
                                          {gt(
                                            "Saves as v{revision}; earlier version stays in lineage",
                                            {
                                              revision: entry.revision + 1,
                                              $context: "silan her inline edit hint",
                                            },
                                          )}
                                        </span>
                                        <div className="flex items-center gap-1.5">
                                          <Button
                                            type="button"
                                            variant="ghost-muted"
                                            size="compact"
                                            disabled={busyKey === entry.id}
                                            onClick={() => setEditingId(null)}
                                          >
                                            <T>Cancel</T>
                                          </Button>
                                          <Button
                                            type="button"
                                            variant="default"
                                            size="compact"
                                            disabled={busyKey !== null || !editingBody.trim()}
                                            onClick={() => void handleSaveInlineEdit(entry)}
                                          >
                                            <T context="silan her inline edit submit">
                                              Save revision
                                            </T>
                                          </Button>
                                        </div>
                                      </div>
                                    </div>
                                  );
                                }

                                const isFocused = resolvedFocusedId === entry.id;
                                const isSelected = visibleSelectedIds.has(entry.id);
                                const isPaused = entry.status === "paused";
                                const canEdit = canMutateMemory && entry.kind !== "workingRule";
                                const displaySummary =
                                  entry.kind === "workingRule"
                                    ? formatRuleLabel(entry)
                                    : entry.summary;

                                return (
                                  <div
                                    key={entry.id}
                                    role="listitem"
                                    tabIndex={0}
                                    data-silan-her-row=""
                                    data-silan-her-row-id={entry.id}
                                    data-focused={isFocused ? "true" : undefined}
                                    data-selected={isSelected ? "true" : undefined}
                                    data-paused={isPaused ? "true" : undefined}
                                    onClick={(event) => {
                                      if ((event.target as HTMLElement).closest("button")) return;
                                      setFocusedId(entry.id);
                                      setDetailId((prev) => (prev === entry.id ? null : entry.id));
                                    }}
                                    onFocus={() => setFocusedId(entry.id)}
                                  >
                                    <button
                                      type="button"
                                      role="checkbox"
                                      data-silan-her-check=""
                                      aria-checked={isSelected}
                                      aria-label={gt("Select memory", {
                                        $context: "silan her row checkbox",
                                      })}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        setSelectedIds((prev) =>
                                          toggleBatchSelectionId(prev, entry.id),
                                        );
                                      }}
                                    >
                                      {isSelected ? (
                                        <CheckIcon
                                          className="size-2.5"
                                          strokeWidth={3}
                                          aria-hidden="true"
                                        />
                                      ) : null}
                                    </button>

                                    <div className="min-w-0 flex-1">
                                      <div
                                        className={cn(
                                          "text-sm leading-5.5 break-words text-foreground",
                                          isPaused && "text-muted-foreground line-through",
                                        )}
                                      >
                                        {entry.pinned ? (
                                          <span className="me-1 text-xs font-medium text-primary">
                                            <T context="silan her pinned prefix">Pinned</T>
                                          </span>
                                        ) : null}
                                        {displaySummary}
                                      </div>
                                      <div className="mt-0.75 flex flex-wrap items-center gap-1.25 text-xs leading-4.5 text-muted-foreground tabular-nums">
                                        <span>{formatKindLabel(entry.kind)}</span>
                                        {!view.isSingleSpaceFilter ? (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span>{formatScopeLabel(entry)}</span>
                                          </>
                                        ) : null}
                                        {entry.sensitivity !== "standard" ? (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span className="text-silan-ochre-foreground">
                                              {formatSensitivityLabel(entry.sensitivity)}
                                            </span>
                                          </>
                                        ) : null}
                                        <span aria-hidden="true">·</span>
                                        <span>{formatShortSilanMonthDay(entry.updatedAt)}</span>
                                        {entry.hitCount > 0 ? (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span>
                                              {gt("Used {count}×", {
                                                count: entry.hitCount,
                                                $context: "silan her row hit count",
                                              })}
                                            </span>
                                          </>
                                        ) : null}
                                        {isPaused ? (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span>
                                              <T context="silan her row status">Paused</T>
                                            </span>
                                          </>
                                        ) : null}
                                      </div>
                                    </div>

                                    {canMutateMemory ? (
                                      <div data-silan-her-row-actions="">
                                        {canEdit ? (
                                          <Button
                                            type="button"
                                            variant="ghost-muted"
                                            size="compact"
                                            disabled={busyKey !== null}
                                            onClick={(event) => {
                                              event.stopPropagation();
                                              setEditingId(entry.id);
                                              setEditingBody(entry.body);
                                            }}
                                          >
                                            <T context="silan her row action">Revise</T>
                                          </Button>
                                        ) : null}

                                        <Menu>
                                          <MenuTrigger
                                            render={
                                              <Button
                                                type="button"
                                                variant="ghost-muted"
                                                size="icon-xs"
                                                aria-label={gt("More actions", {
                                                  $context: "silan her row menu",
                                                })}
                                                onClick={(event) => event.stopPropagation()}
                                              />
                                            }
                                          >
                                            <EllipsisIcon aria-hidden="true" />
                                          </MenuTrigger>
                                          <MenuPopup align="end">
                                            <MenuItem
                                              onClick={() => {
                                                setFocusedId(entry.id);
                                                setDetailId(entry.id);
                                              }}
                                            >
                                              <span className="flex-1">
                                                <T context="silan her row menu">
                                                  View citations & access
                                                </T>
                                              </span>
                                              <span className="font-mono text-2xs text-muted-foreground">
                                                ↵
                                              </span>
                                            </MenuItem>
                                            {entry.status === "active" ? (
                                              <MenuItem
                                                onClick={() => void handleTogglePin([entry.id])}
                                              >
                                                <span className="flex-1">
                                                  {entry.pinned ? (
                                                    <T context="silan her row menu">Unpin</T>
                                                  ) : (
                                                    <T context="silan her row menu">
                                                      Pin to always-on
                                                    </T>
                                                  )}
                                                </span>
                                                <span className="font-mono text-2xs text-muted-foreground">
                                                  P
                                                </span>
                                              </MenuItem>
                                            ) : null}
                                            <MenuItem
                                              onClick={() => setMoveScopeTargets([entry.id])}
                                            >
                                              <span className="flex-1">
                                                <T context="silan her row menu">Move to space…</T>
                                              </span>
                                              <span className="font-mono text-2xs text-muted-foreground">
                                                M
                                              </span>
                                            </MenuItem>
                                            <MenuItem
                                              onClick={() => void handleTogglePause([entry.id])}
                                            >
                                              <span className="flex-1">
                                                {isPaused ? (
                                                  <T context="silan her row menu">Resume</T>
                                                ) : (
                                                  <T context="silan her row menu">Pause</T>
                                                )}
                                              </span>
                                              <span className="font-mono text-2xs text-muted-foreground">
                                                S
                                              </span>
                                            </MenuItem>
                                            <MenuSeparator />
                                            <MenuItem
                                              variant="destructive"
                                              onClick={() => handleForgetEntries([entry.id])}
                                            >
                                              <span className="flex-1">
                                                <T context="silan her row menu">
                                                  Forget this memory
                                                </T>
                                              </span>
                                              <span className="font-mono text-2xs opacity-75">
                                                ⌫
                                              </span>
                                            </MenuItem>
                                          </MenuPopup>
                                        </Menu>
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}

                              {virtualWindow.bottomSpacerPx > 0 ? (
                                <div
                                  aria-hidden="true"
                                  style={{ height: virtualWindow.bottomSpacerPx }}
                                />
                              ) : null}
                            </div>

                            {nextCursor !== null ? (
                              <div className="mt-4 flex justify-center">
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="compact"
                                  disabled={loadingMore}
                                  onClick={() => void handleLoadMore()}
                                >
                                  {loadingMore ? (
                                    <T context="silan her load more">Loading…</T>
                                  ) : (
                                    <T context="silan her load more">Load more</T>
                                  )}
                                </Button>
                              </div>
                            ) : null}
                          </>
                        )}
                      </section>

                      {/* Blocked inference collapsible section */}
                      {suppressions.length > 0 && !isSearchActive ? (
                        <section data-silan-her-blocked="" className="mt-6.5 mb-7">
                          <button
                            type="button"
                            aria-expanded={blockedOpen}
                            onClick={() => setBlockedOpen((prev) => !prev)}
                            className="inline-flex cursor-pointer items-center gap-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors duration-(--silan-dur-press,120ms) hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            <ChevronRightIcon
                              className={cn(
                                "size-3.5 shrink-0 transition-transform duration-(--silan-dur-collapse,140ms) ease-(--silan-ease-out)",
                                blockedOpen && "rotate-90",
                              )}
                              aria-hidden="true"
                            />
                            <span className="tabular-nums">
                              {gt("Won't guess ({count})", {
                                count: suppressions.length,
                                $context: "silan her blocked inference categories section heading",
                              })}
                            </span>
                          </button>
                          <div
                            className="silan-collapse-row"
                            data-collapsed={blockedOpen ? "false" : "true"}
                          >
                            <div inert={!blockedOpen}>
                              <ul className="mt-2 flex flex-col rounded-xl bg-silan-mist px-3 py-1.5">
                                {suppressions.map((item, idx) => {
                                  const label = formatSuppressionLabel(item);
                                  const scopeText =
                                    item.scopeKind === "space"
                                      ? (spacesById.get(item.scopeId as SilanSpaceId)?.title ??
                                        item.scopeId)
                                      : item.scopeKind === "conversation"
                                        ? gt("Topic temporary", {
                                            $context: "silan her scope label",
                                          })
                                        : globalLabel;
                                  return (
                                    <li
                                      key={`${item.scopeKind}:${item.scopeId}:${item.ruleKey}`}
                                      className={cn(
                                        "flex items-center justify-between gap-2.5 py-2",
                                        idx > 0 && "border-t border-border",
                                      )}
                                    >
                                      <div className="min-w-0 flex-1">
                                        <div className="truncate text-sm font-medium text-foreground">
                                          {label}
                                        </div>
                                        <div className="text-xs text-muted-foreground tabular-nums">
                                          {`${scopeText} · ${formatShortSilanMonthDay(item.updatedAt)}`}
                                        </div>
                                      </div>
                                      {canMutateMemory ? (
                                        <span className="shrink-0 text-xs">
                                          <InlineButton
                                            tone="default"
                                            disabled={busyKey !== null}
                                            onClick={() => void handleUnblockSuppression(item)}
                                          >
                                            <T context="silan her unblock category">Unblock</T>
                                          </InlineButton>
                                        </span>
                                      ) : null}
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          </div>
                        </section>
                      ) : null}
                    </>
                  )
                ) : activeTab === "tidy" ? (
                  <SilanHerConsolidationTab
                    explicitEnvironmentId={explicitEnvironmentId}
                    llmEnabled={llmConsolidationEnabled}
                    dailyUsage={dailyConsolidationUsage}
                    batches={projectedBatches}
                    restorations={restorationView}
                    spacesById={spacesById}
                    globalLabel={globalLabel}
                    isInitialLoading={
                      consolidationQuery.isPending && consolidationQuery.data === null
                    }
                    isInitialError={
                      consolidationQuery.error !== null && consolidationQuery.data === null
                    }
                    hasMore={batchesNextCursor !== null}
                    loadingMore={loadingMoreBatches}
                    canRun={canRunConsolidation}
                    canUndo={canUndoConsolidation}
                    canAcknowledge={canAcknowledgeRestoration}
                    busyKey={busyKey}
                    expandedBatchIds={expandedBatchIds}
                    undoConflictByBatch={undoConflictByBatch}
                    onToggleBatchExpanded={toggleBatchExpanded}
                    onRunNow={() => void handleRunConsolidation()}
                    onRequestUndo={(projected) => setUndoConfirmBatch(projected)}
                    onInspectMemory={handleInspectRestoredMemory}
                    onAcknowledgeRestoration={(restorationId) =>
                      void handleAcknowledgeRestoration(restorationId)
                    }
                    onJumpToReview={() => updateUrlSearch({ tab: "about" })}
                    onLoadMore={() => void handleLoadMoreBatches()}
                    onRetry={() => consolidationQuery.refresh()}
                  />
                ) : (
                  <SilanHerDecidedWorksSection
                    works={decidedWorks}
                    spacesById={spacesById}
                    conversationTitles={conversationTitles}
                    globalLabel={globalLabel}
                    canRevoke={canRevokeWork}
                    busyKey={busyKey}
                    onOpenTopic={openTopic}
                    onRevoke={async (work) => {
                      if (!canRevokeWork || busyKey !== null) return;
                      setBusyKey(`work:${work.id}`);
                      setActionError(null);
                      const res = await revokeWork({
                        environmentId,
                        input: {
                          conversationId: work.conversationId,
                          workId: work.id,
                          expectedRevision: work.revision,
                          commandId: CommandId.make(randomUUID()),
                        },
                      });
                      setBusyKey(null);
                      if (res._tag === "Failure") {
                        setActionError(gt("Could not undo this decision."));
                      }
                      worksQuery.refresh();
                    }}
                  />
                )}
              </div>
            </div>
          </ScrollArea>
        </div>

        {/* Floating batch action bar (current selection only) */}
        {activeTab === "about" ? (
          <SilanHerBatchBar
            count={visibleSelectedIds.size}
            allPaused={allSelectedPaused}
            canMutate={canMutateMemory}
            busy={busyKey !== null}
            onPin={() => void handleTogglePin([...visibleSelectedIds])}
            onMove={() => setMoveScopeTargets([...visibleSelectedIds])}
            onPauseToggle={() => void handleTogglePause([...visibleSelectedIds])}
            onForget={() => handleForgetEntries([...visibleSelectedIds])}
            onClear={() => setSelectedIds(new Set())}
          />
        ) : null}
      </div>

      {/* Right Provenance & Bot Grants Side Paper */}
      {detailVisible && detailEntry !== null ? (
        <SilanHerDetailPanel
          environmentId={environmentId}
          entry={detailEntry}
          scopeLabel={formatScopeLabel(detailEntry)}
          kindLabel={formatKindLabel(detailEntry.kind)}
          sensitivityLabel={formatSensitivityLabel(detailEntry.sensitivity)}
          originLabel={formatOriginLabel(detailEntry)}
          spacesById={spacesById}
          conversationTitles={conversationTitles}
          botRoster={botRoster}
          canMutate={canMutateMemory}
          canRevokeGrant={canRevokeGrant}
          busy={busyKey !== null}
          onClose={() => setDetailId(null)}
          onTogglePin={(entry) => void handleTogglePin([entry.id])}
          onStartEdit={(entry) => {
            setEditingId(entry.id);
            setEditingBody(entry.body);
          }}
          onForget={(entry) => handleForgetEntries([entry.id])}
          onRevokeGrant={handleRevokeGrant}
          onOpenTopic={openTopic}
        />
      ) : null}

      {/* Keyboard Shortcuts Help Dialog */}
      <SilanHerShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />

      {/* Move Scope Dialog */}
      <SilanHerMoveScopeDialog
        open={moveScopeTargets !== null}
        targetCount={moveScopeTargets?.length ?? 0}
        spaces={spaces}
        globalLabel={globalLabel}
        busy={busyKey !== null}
        onOpenChange={(open) => {
          if (!open) setMoveScopeTargets(null);
        }}
        onSelectScope={(spaceId) => {
          if (moveScopeTargets) {
            void handleMoveScope(moveScopeTargets, spaceId);
          }
        }}
      />

      {/* Undo Consolidation Batch Confirm Dialog */}
      <SilanHerUndoBatchDialog
        open={undoConfirmBatch !== null}
        batchSummary={undoConfirmBatch ? formatConsolidationBatchSummary(undoConfirmBatch, gt) : ""}
        batchTimeLabel={
          undoConfirmBatch ? formatShortSilanMonthDay(undoConfirmBatch.batch.createdAt) : ""
        }
        busy={busyKey === "undo-batch"}
        onOpenChange={(open) => {
          if (!open) setUndoConfirmBatch(null);
        }}
        onConfirm={() => void handleConfirmUndoBatch()}
      />
    </div>
  );
}

function SilanHerDecidedWorksSection({
  works,
  spacesById,
  conversationTitles,
  globalLabel,
  canRevoke,
  busyKey,
  onOpenTopic,
  onRevoke,
}: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly globalLabel: string;
  readonly canRevoke: boolean;
  readonly busyKey: string | null;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
  readonly onRevoke: (work: SilanWork) => Promise<void>;
}) {
  const gt = useGT();
  if (works.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
        <p>
          <T>No autonomous calls recorded yet.</T>
        </p>
      </div>
    );
  }

  return (
    <section className="mb-7">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground tabular-nums">
          {gt("Autonomous decisions · {count}", {
            count: works.length,
            $context: "silan her calls heading",
          })}
        </h2>
      </div>
      <div className="flex flex-col gap-0.5">
        {works.map((work) => {
          const spaceTitle = work.spaceId
            ? (spacesById.get(work.spaceId)?.title ?? globalLabel)
            : globalLabel;
          const topicTitle = conversationTitles.get(work.conversationId) ?? null;
          const dateLabel = formatShortSilanMonthDay(resolveSilanWorkTimestamp(work));
          const isRevoked = work.status === "revoked";
          const canUndo = canRevoke && work.status === "approved" && work.delegation === undefined;
          return (
            <div key={work.id} data-silan-her-row="">
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    "text-sm leading-5.5 text-foreground",
                    isRevoked && "text-muted-foreground line-through",
                  )}
                >
                  {work.title}
                </div>
                <div className="mt-0.75 flex flex-wrap items-center gap-1.25 text-xs text-muted-foreground tabular-nums">
                  <span>{spaceTitle}</span>
                  <span aria-hidden="true">·</span>
                  <span>{dateLabel}</span>
                  {topicTitle ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{topicTitle}</span>
                    </>
                  ) : null}
                  {isRevoked ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        <T context="silan her call status">Revoked</T>
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {canUndo ? (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="compact"
                    disabled={busyKey !== null}
                    onClick={() => void onRevoke(work)}
                  >
                    <T context="silan her call action">Revoke</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="primary-text"
                  size="compact"
                  onClick={() => onOpenTopic(work.conversationId)}
                >
                  <span>
                    <T>Open topic</T>
                  </span>
                  <ArrowUpRightIcon aria-hidden="true" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
