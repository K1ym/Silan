import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanDayPeriod,
  SILAN_FLOWER_PATH,
  type SilanDayPeriod,
  resolveSilanSurfaceGate,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  workingRuleParts,
  type SilanConversationId,
  type SilanInferenceCategory,
  type SilanMatter,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryChange,
  SilanUnderstandingChange,
} from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { msg, T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  GlobeIcon,
  PauseIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { SilanPaper, SilanPaperCallout } from "../../components/silan/SilanPaper";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { m } from "../../i18n/messages";
import { cn, isMacPlatform, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
} from "../shell/silanShellState";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  buildSilanHerRecordMemoryChange,
  buildSilanHerUnblockChange,
  createSilanHerDeferredForgetController,
  filterSilanHerWorks,
  handleSilanHerSearchKey,
  parseSilanHerSpaceFilter,
  projectSilanHerAboutView,
  resolveSilanHerDefaultRecordScope,
  resolveSilanHerStarterPrefill,
  resolveSilanWorkTimestamp,
  type SilanHerAboutItem,
  type SilanHerBlockedItem,
  type SilanHerSearch,
  type SilanHerTab,
} from "./silanHer.logic";
import { silanOwnerUnderstandingQueryAtom, silanOwnerWorkQueryAtom } from "./silanHerQueries";
import "./silanHer.css";

const noCapability = Atom.make(false);

function SilanHerCornerFlower({ empty }: { readonly empty: boolean }) {
  return (
    <svg
      viewBox="-1 -1 2 2"
      aria-hidden="true"
      data-silan-her-flower=""
      className={cn(
        "pointer-events-none absolute overflow-visible select-none",
        empty
          ? "-top-25 -right-25 size-50 lg:-top-27.5 lg:-right-27.5 lg:size-55"
          : "-top-26 -right-26 size-52 lg:-top-30 lg:-right-30 lg:size-60",
      )}
    >
      <path d={SILAN_FLOWER_PATH} fill="currentColor" />
      <path
        d={SILAN_FLOWER_PATH}
        fill="none"
        stroke="var(--color-silan-ochre)"
        strokeWidth={0.012}
        opacity={0.72}
        transform="translate(-0.035 0.035)"
      />
    </svg>
  );
}

function ScopeBadge({
  spaceId,
  spaceTitle,
  globalLabel,
}: {
  readonly spaceId?: string | null | undefined;
  readonly spaceTitle: string | null;
  readonly globalLabel: string;
}) {
  if (!spaceTitle) {
    return (
      <span data-silan-her-scope-badge="global">
        <GlobeIcon className="size-3 shrink-0" aria-hidden="true" />
        <span>{globalLabel}</span>
      </span>
    );
  }
  return (
    <span data-silan-her-scope-badge="">
      <SilanSpaceSeal space={{ id: spaceId, title: spaceTitle }} size="xs" />
      <span className="max-w-36 truncate">{spaceTitle}</span>
    </span>
  );
}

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

  const understandingSupported = useAtomValue(silan.understandingCapability(environmentId));
  const mattersSupported = useAtomValue(silan.mattersCapability(environmentId));
  const workSupported = useAtomValue(silan.workCapability(environmentId));
  const canMutateMemory = useAtomValue(silan.mutateMemory.permissionAtom(environmentId));
  const canMutateUnderstanding = useAtomValue(
    silan.mutateUnderstanding.permissionAtom(environmentId),
  );
  const canMutateMatter = useAtomValue(silan.mutateMatter.permissionAtom(environmentId));
  const canRevokeWork = useAtomValue(silan.revokeWork.permissionAtom(environmentId));

  // Mount conversation list so topic titles resolve and live stream updates flow.
  useEnvironmentQuery(silan.listAtom(environmentId));
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));

  const memoriesQuery = useEnvironmentQuery(silan.memoryAtom(environmentId, null));
  const understandingsQuery = useEnvironmentQuery(
    understandingSupported
      ? silanOwnerUnderstandingQueryAtom({ environmentId, input: { environmentId } })
      : null,
  );
  const mattersQuery = useEnvironmentQuery(
    mattersSupported ? silan.mattersAtom(environmentId, null) : null,
  );
  const worksQuery = useEnvironmentQuery(
    workSupported ? silanOwnerWorkQueryAtom({ environmentId, input: { environmentId } }) : null,
  );
  const { spaces, spacesById } = useSilanSpaces(environmentId);

  const mutateMemory = useAtomCommand(silan.mutateMemory, { reportFailure: false });
  const mutateUnderstanding = useAtomCommand(silan.mutateUnderstanding, { reportFailure: false });
  const mutateMatter = useAtomCommand(silan.mutateMatter, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });

  const activeTab: SilanHerTab = search.tab ?? "about";
  const activeSpaceRaw = search.space ?? "all";
  const spaceFilter = parseSilanHerSpaceFilter(activeSpaceRaw);

  const [searchQuery, setSearchQuery] = useState("");
  const [recordOpen, setRecordOpen] = useState(false);
  const [recordDraft, setRecordDraft] = useState("");
  const [recordScopeId, setRecordScopeId] = useState<SilanSpaceId | null>(null);
  const [recordFocusNonce, setRecordFocusNonce] = useState(0);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [blockedExpanded, setBlockedExpanded] = useState(false);
  const [hiddenForgetKeys, setHiddenForgetKeys] = useState<ReadonlySet<string>>(() => new Set());

  const [deferredForget] = useState(() =>
    createSilanHerDeferredForgetController({
      commitForget: async (payload) => {
        if (payload.kind === "memory") {
          const res = await mutateMemory({
            environmentId,
            input: {
              commandId: CommandId.make(randomUUID()),
              change: payload.change,
            },
          });
          memoriesQuery.refresh();
          if (res._tag === "Failure") {
            throw new Error(m(msg("Could not forget memory.")));
          }
          return;
        }
        const res = await mutateUnderstanding({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: payload.change,
          },
        });
        understandingsQuery.refresh();
        if (res._tag === "Failure") {
          throw new Error(m(msg("Could not forget understanding.")));
        }
      },
      openUndoToast: ({ itemKind, onUndo, onCommit }) =>
        showSilanUndoToast({
          message:
            itemKind === "memory"
              ? m(msg("Memory forgotten", { $context: "silan her undo toast" }))
              : m(msg("Understanding forgotten", { $context: "silan her undo toast" })),
          commitErrorTitle:
            itemKind === "memory"
              ? m(msg("Could not forget memory."))
              : m(msg("Could not forget understanding.")),
          durationMs: 5_000,
          onUndo,
          onCommit,
        }),
      onChange: setHiddenForgetKeys,
    }),
  );

  const focusedRowRef = useRef<HTMLDivElement | null>(null);
  const recordInputRef = useRef<HTMLInputElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls focused row into view when arriving from a chat citation link
  useEffect(() => {
    if (!search.focus) return;
    focusedRowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [search.focus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses record input and places caret at end after drawer opens or prefill updates
  useEffect(() => {
    if (!recordOpen || recordFocusNonce === 0) return;
    const input = recordInputRef.current;
    if (!input) return;
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [recordOpen, recordFocusNonce]);

  const conversationTitles = new Map<SilanConversationId, string>();
  for (const conv of silanEnvState.conversations) {
    if (conv.title) {
      conversationTitles.set(conv.id, conv.title);
    }
  }

  const memories = memoriesQuery.data?.entries ?? [];
  const understandings = understandingsQuery.data?.entries ?? [];
  const matters = mattersQuery.data?.entries ?? [];
  const works = worksQuery.data?.works ?? [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes committed forget keys once refreshed query data omits them
  useEffect(() => {
    const presentKeys = new Set<string>();
    for (const memory of memories) {
      if (memory.status !== "superseded") {
        presentKeys.add(`memory:${memory.id}`);
      }
    }
    for (const entry of understandings) {
      if (
        !entry.blocked &&
        entry.understanding.status !== "superseded" &&
        entry.understanding.status !== "retracted"
      ) {
        presentKeys.add(`understanding:${entry.understanding.id}`);
      }
    }
    deferredForget.pruneRemoved(presentKeys);
  }, [deferredForget, memories, understandings]);

  const view = projectSilanHerAboutView({
    memories,
    understandings,
    matters,
    works,
    spaces,
    conversationTitles,
    spaceFilter,
    searchQuery,
    focus: search.focus,
    hiddenKeys: hiddenForgetKeys,
  });

  const updateUrlSearch = (patch: Partial<SilanHerSearch>) => {
    const nextTab = patch.tab ?? search.tab;
    const nextSpace = patch.space ?? search.space;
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

  const formatRuleLabel = (item: Extract<SilanHerAboutItem, { itemKind: "understanding" }>) => {
    if (!item.ruleKey || !item.ruleValue) return item.text;
    const parts = workingRuleParts(item.ruleKey);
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
    return `${artifacts[parts.artifact]} · ${dimensions[parts.dimension]} · ${values[item.ruleValue]}`;
  };

  const runMemoryAction = async (key: string, change: SilanMemoryChange) => {
    if (!canMutateMemory || busyKey !== null) return false;
    setBusyKey(key);
    setActionError(null);
    const res = await mutateMemory({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change,
      },
    });
    setBusyKey(null);
    if (res._tag === "Failure") {
      setActionError(gt("Could not update memory."));
      memoriesQuery.refresh();
      return false;
    }
    memoriesQuery.refresh();
    return true;
  };

  const runUnderstandingAction = async (
    key: string,
    change: SilanUnderstandingChange,
    conversationId?: SilanConversationId,
  ) => {
    if (!canMutateUnderstanding || busyKey !== null) return false;
    setBusyKey(key);
    setActionError(null);
    const res = await mutateUnderstanding({
      environmentId,
      input: {
        ...(conversationId === undefined ? {} : { conversationId }),
        commandId: CommandId.make(randomUUID()),
        change,
      },
    });
    setBusyKey(null);
    if (res._tag === "Failure") {
      setActionError(gt("Could not update understanding."));
      understandingsQuery.refresh();
      return false;
    }
    understandingsQuery.refresh();
    return true;
  };

  const openRecordBar = (options?: {
    readonly text?: string | undefined;
    readonly spaceId?: SilanSpaceId | null | undefined;
  }) => {
    if (!canMutateMemory) return;
    if (options && "text" in options) {
      setRecordDraft(options.text ?? "");
    }
    setRecordScopeId(
      options && "spaceId" in options
        ? (options.spaceId ?? null)
        : resolveSilanHerDefaultRecordScope(spaceFilter),
    );
    setRecordOpen(true);
    setRecordFocusNonce((prev) => prev + 1);
  };

  const closeRecordBar = () => {
    setRecordOpen(false);
    setRecordDraft("");
  };

  const handleToggleRecordBar = () => {
    if (recordOpen) {
      closeRecordBar();
      return;
    }
    openRecordBar({
      text: "",
      spaceId: resolveSilanHerDefaultRecordScope(spaceFilter),
    });
  };

  const handleSaveRecordBar = async () => {
    if (!canMutateMemory || busyKey !== null) return;
    const change = buildSilanHerRecordMemoryChange({
      text: recordDraft,
      spaceId: recordScopeId,
    });
    if (!change) return;
    const ok = await runMemoryAction("record-memory", change);
    if (ok) {
      closeRecordBar();
      setSearchQuery("");
      if (activeTab !== "about") {
        updateUrlSearch({ tab: "about" });
      }
    }
  };

  const handleConfirmCandidate = async (item: SilanHerAboutItem) => {
    if (item.itemKind === "memory") {
      await runMemoryAction(item.key, {
        action: "confirm",
        memoryId: item.memoryId,
        expectedRevision: item.revision,
      });
      return;
    }
    await runUnderstandingAction(item.key, {
      action: "revise",
      confirm: true,
      understandingId: item.understandingId,
      expectedRevision: item.revision,
    });
  };

  const handleDismissCandidate = async (item: SilanHerAboutItem) => {
    if (item.itemKind === "memory") {
      await runMemoryAction(item.key, {
        action: "forget",
        memoryId: item.memoryId,
        expectedRevision: item.revision,
      });
      return;
    }
    await runUnderstandingAction(item.key, {
      action: "retract",
      understandingId: item.understandingId,
      expectedRevision: item.revision,
    });
  };

  const formatBlockedCategoryLabel = (item: SilanHerBlockedItem): string => {
    if (item.ruleKey) {
      const parts = workingRuleParts(item.ruleKey);
      const artifacts = {
        reply: gt("Reply"),
        document: gt("Document"),
        statusDraft: gt("Status draft"),
        code: gt("Code"),
      };
      const dimensions = { format: gt("Format"), length: gt("Length"), language: gt("Language") };
      return `${artifacts[parts.artifact]} · ${dimensions[parts.dimension]}`;
    }
    if (item.inferenceCategory) {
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
      return categoryLabels[item.inferenceCategory];
    }
    return item.text;
  };

  const handleUnblockCategory = async (item: SilanHerBlockedItem) => {
    await runUnderstandingAction(item.key, buildSilanHerUnblockChange(item));
  };

  const handleBlockCandidateCategory = async (item: SilanHerAboutItem) => {
    if (item.itemKind === "memory") {
      await handleDismissCandidate(item);
      return;
    }
    await runUnderstandingAction(item.key, {
      action: "block",
      understandingId: item.understandingId,
      expectedRevision: item.revision,
    });
  };

  const handlePauseOrResume = async (item: SilanHerAboutItem, nextAction: "pause" | "resume") => {
    if (item.itemKind === "memory") {
      await runMemoryAction(item.key, {
        action: nextAction,
        memoryId: item.memoryId,
        expectedRevision: item.revision,
      });
      return;
    }
    await runUnderstandingAction(item.key, {
      action: nextAction,
      understandingId: item.understandingId,
      expectedRevision: item.revision,
    });
  };

  const handleForgetItem = (item: SilanHerAboutItem) => {
    const canAct = item.itemKind === "memory" ? canMutateMemory : canMutateUnderstanding;
    if (!canAct || busyKey !== null) return;
    if (editingKey === item.key) {
      setEditingKey(null);
    }
    setActionError(null);
    deferredForget.schedule(item);
  };

  const handleMoveSpace = async (item: SilanHerAboutItem, nextSpaceId: SilanSpaceId | null) => {
    if (item.spaceId === nextSpaceId) return;
    if (item.itemKind === "memory") {
      await runMemoryAction(item.key, {
        action: "revise",
        memoryId: item.memoryId,
        expectedRevision: item.revision,
        text: item.text,
        kind: item.memoryKind,
        spaceId: nextSpaceId,
      });
      return;
    }
    await runUnderstandingAction(item.key, {
      action: "setSpace",
      understandingId: item.understandingId,
      expectedRevision: item.revision,
      spaceId: nextSpaceId,
    });
  };

  const handleSaveInlineRevision = async (item: SilanHerAboutItem) => {
    const trimmed = editingText.trim();
    if (!trimmed) return;
    if (trimmed === item.text) {
      setEditingKey(null);
      return;
    }
    if (item.itemKind === "memory") {
      const ok = await runMemoryAction(item.key, {
        action: "revise",
        memoryId: item.memoryId,
        expectedRevision: item.revision,
        text: trimmed,
        kind: item.memoryKind,
      });
      if (ok) setEditingKey(null);
      return;
    }
    const ok = await runUnderstandingAction(
      item.key,
      {
        action: "revise",
        understandingId: item.understandingId,
        expectedRevision: item.revision,
        text: trimmed,
        scope: item.scope,
        origin: "userStated",
        sourceMessageId: item.sourceMessageId,
      },
      item.conversationId,
    );
    if (ok) setEditingKey(null);
  };

  const [now] = useState(() => new Date());
  const period = resolveSilanDayPeriod(now);
  const periodLabels: Record<SilanDayPeriod, string> = {
    morning: gt("morning", { $context: "silan header time of day" }),
    afternoon: gt("afternoon", { $context: "silan header time of day" }),
    evening: gt("evening", { $context: "silan header time of day" }),
    lateNight: gt("late night", { $context: "silan header time of day" }),
  };
  const dateStamp = `${String(now.getMonth() + 1).padStart(2, "0")}·${String(now.getDate()).padStart(2, "0")} · ${periodLabels[period]}`;
  const globalLabel = gt("Global", { $context: "silan her space scope" });

  const starterExamples: ReadonlyArray<{
    readonly text: string;
    readonly hint: string;
    readonly scope: "global" | "space";
  }> = [
    {
      text: gt("Keep weekly reports to bullet points, at most 5 items"),
      hint: gt("Global habit · Click to prefill"),
      scope: "global",
    },
    {
      text: gt("Always check the rollback script before altering tables in this space"),
      hint: gt("Applies only in its space · Click to prefill"),
      scope: "space",
    },
    {
      text: gt("Hold non-urgent updates after 11 PM"),
      hint: gt("Global quiet hours · Click to prefill"),
      scope: "global",
    },
  ];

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

  const renderSearchAndRecordToolbar = (mobile: boolean) => (
    <div className={cn("flex items-center gap-2", mobile ? "w-full" : "ms-auto")}>
      <div
        className={cn(
          "flex h-7 items-center gap-1.5 rounded-lg bg-silan-mist px-2.5 ring-1 ring-inset ring-border",
          mobile ? "min-w-0 flex-1" : "w-52",
        )}
      >
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            const action = handleSilanHerSearchKey(event.key);
            if (action === "filter") {
              event.preventDefault();
            } else if (action === "clear") {
              event.preventDefault();
              setSearchQuery("");
            }
          }}
          placeholder={gt("Filter memories…")}
          aria-label={gt("Filter memories")}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
      </div>
      {canMutateMemory ? (
        <Button
          type="button"
          variant="default"
          size="compact"
          aria-expanded={recordOpen}
          onClick={handleToggleRecordBar}
        >
          <PlusIcon aria-hidden="true" />
          <span>
            <T context="silan her open record bar">Remember</T>
          </span>
        </Button>
      ) : null}
    </div>
  );

  return (
    <div data-silan-her-page="" className="flex h-full min-h-0 flex-col overflow-hidden">
      {isElectron ? (
        <div
          aria-hidden="true"
          className={cn(
            "drag-region shrink-0",
            isMacPlatform(navigator.platform) ? "h-7 md:h-4" : "h-3",
          )}
        />
      ) : null}

      {/* < 960px Narrow Top Header (shares SidebarControl [◧] slot via WorkspacePageHeader) */}
      <WorkspacePageHeader
        electron={isElectron}
        data-silan-her-narrow-header=""
        className="justify-between border-b border-border"
      >
        <h1 className="truncate text-sm font-medium text-foreground">
          <T context="silan her page title">What she remembers</T>
        </h1>
        <span data-silan-mono="" className="shrink-0 text-2xs text-muted-foreground">
          {gt("{remembered} remembered · {waiting} to review", {
            remembered: view.stats.rememberedCount,
            waiting: view.stats.waitingCount,
          })}
        </span>
      </WorkspacePageHeader>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex min-h-full flex-col">
          {/* Desktop Editorial Letterhead Hero */}
          <section
            data-silan-her-hero=""
            className="relative shrink-0 overflow-x-clip px-8 pt-8.5 pb-5.5 lg:px-14"
          >
            <SilanHerCornerFlower empty={view.isEmptyAll} />
            <div className="relative z-10 text-xs font-medium text-muted-foreground">
              <T context="silan her page title">What she remembers</T>
            </div>
            <h1
              data-silan-display=""
              className="relative z-10 mt-2 text-2xl leading-8 font-medium tracking-tight text-foreground sm:text-3xl"
            >
              {view.isEmptyAll ? <T>We just met</T> : <T>You, through her eyes</T>}
            </h1>

            {view.isEmptyAll ? (
              <p className="relative z-10 mt-2.5 max-w-150 text-sm leading-7 text-muted-foreground">
                <T>Nothing written down yet.</T>
                <br />
                <T>
                  What you tell me, what I notice, and what you ask me to keep will be organized
                  here by space or globally.
                </T>
                <span className="mt-1 block text-xs leading-5 text-muted-foreground/85">
                  <T>
                    Every entry shows where it came from, and you can revise, pause, or delete it
                    anytime.
                  </T>
                </span>
              </p>
            ) : (
              <>
                <p className="relative z-10 mt-2.5 max-w-160 text-sm leading-7 text-foreground">
                  {view.heroLeadTexts.length >= 2 ? (
                    <>
                      {view.heroLeadTexts[0]}
                      <br />
                      {view.heroLeadTexts[1]}
                    </>
                  ) : view.heroLeadTexts.length === 1 ? (
                    view.heroLeadTexts[0]
                  ) : (
                    <T>
                      Keeping track of your spaces, ongoing matters, and the small calls you let me
                      handle.
                    </T>
                  )}
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    <T>
                      Gathered across your spaces and globally. Revise, pause, or delete anything
                      that feels off, and the very next reply will follow it.
                    </T>
                  </span>
                </p>
                <div className="relative z-10 mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                  <span aria-hidden="true" className="h-px w-5 bg-muted-foreground/60" />
                  <strong data-silan-display="" className="text-sm font-medium text-foreground">
                    {"Silan"}
                  </strong>
                  <span data-silan-mono="">{dateStamp}</span>
                </div>
              </>
            )}

            <div className="relative z-10 mt-4.5 flex items-baseline gap-10">
              <div>
                <b data-silan-her-stat-value="" className="block text-foreground">
                  {view.stats.rememberedCount}
                </b>
                <span className="text-xs text-muted-foreground">
                  <T context="silan her hero stat">Remembered</T>
                </span>
              </div>
              <div>
                <b data-silan-her-stat-value="" className="block text-foreground">
                  {view.stats.noticedCount}
                </b>
                <span className="text-xs text-muted-foreground">
                  <T context="silan her hero stat">Noticed</T>
                </span>
              </div>
              <div>
                <b
                  data-silan-her-stat-value=""
                  className={cn(
                    "block",
                    view.stats.waitingCount > 0 ? "text-silan-ochre-foreground" : "text-foreground",
                  )}
                >
                  {view.stats.waitingCount}
                </b>
                <span className="text-xs text-muted-foreground">
                  <T context="silan her hero stat">For your review</T>
                </span>
              </div>
            </div>
          </section>

          {/* Tabs + Desktop Search */}
          <div
            data-h-scroll-fade=""
            className="flex shrink-0 items-center gap-5 overflow-x-auto border-b border-border px-3.5 md:gap-6 md:px-8 lg:px-14"
          >
            <button
              type="button"
              data-silan-her-tab=""
              data-active={activeTab === "about" ? "" : undefined}
              onClick={() => updateUrlSearch({ tab: "about" })}
            >
              <T context="silan her tab">About you</T>
            </button>
            <button
              type="button"
              data-silan-her-tab=""
              data-active={activeTab === "matters" ? "" : undefined}
              onClick={() => updateUrlSearch({ tab: "matters" })}
            >
              <T context="silan her tab">Ongoing</T>
            </button>
            <button
              type="button"
              data-silan-her-tab=""
              data-active={activeTab === "decided" ? "" : undefined}
              onClick={() => updateUrlSearch({ tab: "decided" })}
            >
              <T context="silan her tab">Calls made</T>
            </button>
            <button
              type="button"
              data-silan-her-tab=""
              data-active={activeTab === "done" ? "" : undefined}
              onClick={() => updateUrlSearch({ tab: "done" })}
            >
              <T context="silan her tab">Done</T>
            </button>

            <div className="ms-auto hidden py-1.5 md:block">
              {renderSearchAndRecordToolbar(false)}
            </div>
          </div>

          {/* Mobile Search + Remember Toolbar & Single-Layer Mist Record Drawer */}
          <div className="shrink-0 px-3.5 md:px-8 lg:px-14">
            <div className="pt-3 md:hidden">{renderSearchAndRecordToolbar(true)}</div>
            {canMutateMemory ? (
              <div data-silan-her-record-drawer="" data-open={recordOpen ? "true" : "false"}>
                <div inert={!recordOpen}>
                  <div className="pt-3">
                    <form
                      data-silan-her-record-bar=""
                      onSubmit={(event) => {
                        event.preventDefault();
                        void handleSaveRecordBar();
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          ref={recordInputRef}
                          type="text"
                          data-silan-her-record-input=""
                          value={recordDraft}
                          maxLength={400}
                          onChange={(event) => setRecordDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              closeRecordBar();
                            }
                          }}
                          placeholder={gt(
                            "Ask Silan to remember something, like a habit or preference…",
                          )}
                          aria-label={gt("New memory")}
                        />
                        <select
                          data-silan-her-scope-select=""
                          aria-label={gt("Scope", { $context: "silan her record scope" })}
                          value={recordScopeId ?? ""}
                          onChange={(event) => {
                            const next = event.target.value;
                            setRecordScopeId(next ? (next as SilanSpaceId) : null);
                          }}
                        >
                          <option value="">{globalLabel}</option>
                          {spaces.map((space) => (
                            <option key={space.id} value={space.id}>
                              {gt("Space · {title}", {
                                title: space.title,
                                $context: "silan her record scope",
                              })}
                            </option>
                          ))}
                        </select>
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="compact"
                          disabled={busyKey === "record-memory"}
                          onClick={closeRecordBar}
                        >
                          <T>Cancel</T>
                        </Button>
                        <Button
                          type="submit"
                          variant="default"
                          size="compact"
                          disabled={busyKey !== null || !recordDraft.trim()}
                        >
                          <T context="silan her record submit">Save</T>
                        </Button>
                      </div>
                    </form>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Body */}
          <div className="flex flex-1 flex-col gap-4 px-3.5 py-4 md:gap-4.5 md:px-8 md:pt-4.5 md:pb-7 lg:px-14">
            {actionError ? (
              <SilanPaperCallout tone="danger" role="alert">
                {actionError}
              </SilanPaperCallout>
            ) : null}

            {activeTab === "about" && view.isEmptyAll && !searchQuery.trim() ? (
              <div className="flex flex-col gap-3">
                <p className="text-xs text-muted-foreground">
                  <T>Pick one to try, edit before saving</T>
                </p>
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  {starterExamples.map((example) => (
                    <button
                      key={example.text}
                      type="button"
                      disabled={!canMutateMemory || busyKey !== null}
                      onClick={() => {
                        openRecordBar(
                          resolveSilanHerStarterPrefill({
                            text: example.text,
                            scope: example.scope,
                            spaceFilter,
                            spaces,
                          }),
                        );
                      }}
                      className="flex cursor-pointer flex-col items-start gap-1 rounded-xl bg-silan-mist px-4 py-3.5 text-start transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
                    >
                      <span className="text-sm leading-5 text-foreground">
                        {`“${example.text}”`}
                      </span>
                      <span className="text-xs text-muted-foreground">{example.hint}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {/* Space Filter Pills */}
                {activeTab !== "matters" ? (
                  <div
                    role="group"
                    aria-label={gt("Filter by space")}
                    data-h-scroll-fade=""
                    className="flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap"
                  >
                    {view.spaceChips.map((chip) => {
                      const isActive =
                        (chip.id === "all" && spaceFilter.kind === "all") ||
                        (chip.id === "global" && spaceFilter.kind === "global") ||
                        (spaceFilter.kind === "space" && spaceFilter.spaceId === chip.spaceId);
                      return (
                        <button
                          key={chip.id}
                          type="button"
                          data-silan-her-space-chip=""
                          data-active={isActive ? "" : undefined}
                          onClick={() => updateUrlSearch({ space: chip.filterValue })}
                        >
                          {chip.id === "all" ? (
                            <span>
                              {gt("All · {count}", {
                                count: chip.count,
                                $context: "silan her space filter",
                              })}
                            </span>
                          ) : chip.id === "global" ? (
                            <>
                              <GlobeIcon className="size-3 shrink-0" aria-hidden="true" />
                              <span>
                                {gt("Global · {count}", {
                                  count: chip.count,
                                  $context: "silan her space filter",
                                })}
                              </span>
                            </>
                          ) : (
                            <>
                              <SilanSpaceSeal
                                space={{ id: chip.id, title: chip.title ?? "" }}
                                size="xs"
                              />
                              <span className="max-w-44 truncate">{chip.title}</span>
                              <span className="opacity-75">{`· ${chip.count}`}</span>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {activeTab === "about" ? (
                  <>
                    {/* Candidate Cards: Waiting for Your Review */}
                    {view.waitingItems.length > 0 ? (
                      <section className="space-y-2">
                        <h2 className="text-xs font-medium text-silan-ochre-foreground">
                          <T>Waiting for your review (she won't use these until you confirm)</T>
                        </h2>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {view.waitingItems.map((item) => {
                            const canAct =
                              item.itemKind === "memory" ? canMutateMemory : canMutateUnderstanding;
                            const isBusy = busyKey === item.key;
                            const displayText =
                              item.itemKind === "understanding" ? formatRuleLabel(item) : item.text;
                            return (
                              <div
                                key={item.key}
                                data-silan-her-wait-card=""
                                className="flex flex-col gap-2"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <ScopeBadge
                                    spaceId={item.spaceId}
                                    spaceTitle={item.spaceTitle}
                                    globalLabel={globalLabel}
                                  />
                                  <span className="text-2xs text-muted-foreground">
                                    {item.origin === "thirdPartyClaim" ? (
                                      <T>Involves others · Needs confirmation</T>
                                    ) : (
                                      <T>Noticed by Silan</T>
                                    )}
                                  </span>
                                </div>
                                <p className="text-sm leading-5.5 text-foreground">
                                  {`“${displayText}”`}
                                </p>
                                {canAct ? (
                                  <div className="mt-0.5 flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={isBusy || busyKey !== null}
                                      onClick={() => void handleConfirmCandidate(item)}
                                      className="inline-flex h-7 cursor-pointer items-center justify-center rounded-md bg-silan-action px-2.75 text-xs font-medium text-silan-action-foreground transition-colors hover:bg-silan-action-hover disabled:opacity-50"
                                    >
                                      <T>Yes, keep it</T>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy || busyKey !== null}
                                      onClick={() => void handleDismissCandidate(item)}
                                      className="inline-flex h-7 cursor-pointer items-center justify-center rounded-md bg-silan-row px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-silan-row-on disabled:opacity-50"
                                    >
                                      <T>Not quite</T>
                                    </button>
                                    {item.canBlockCategory ? (
                                      <button
                                        type="button"
                                        disabled={isBusy || busyKey !== null}
                                        onClick={() => void handleBlockCandidateCategory(item)}
                                        className="ms-auto cursor-pointer text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                                      >
                                        <T>Stop guessing this kind</T>
                                      </button>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    ) : null}

                    {/* Active & Paused Memory / Understanding Rows */}
                    {view.listItems.length > 0 ? (
                      <div data-silan-her-list="collapsible" className="flex flex-col">
                        {view.listItems.map((item) => {
                          const isEditing = editingKey === item.key;
                          const isPaused = item.status === "paused";
                          const isPendingForget = item.isPendingForget;
                          const canAct =
                            item.itemKind === "memory" ? canMutateMemory : canMutateUnderstanding;
                          const isBusy = busyKey === item.key;
                          const displayText =
                            item.itemKind === "understanding" ? formatRuleLabel(item) : item.text;
                          const dateLabel = formatShortSilanMonthDay(item.createdAt);
                          const originLabel =
                            item.origin === "userStated" ||
                            (item.itemKind === "understanding" && item.confirmed)
                              ? gt("You said")
                              : gt("She noticed");

                          const rowBody = isEditing ? (
                            <div
                              ref={item.isFocused ? focusedRowRef : undefined}
                              data-silan-her-row="hit"
                              className="flex flex-col gap-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-medium text-foreground">
                                  <T>Revise entry</T>
                                </span>
                                <ScopeBadge
                                  spaceId={item.spaceId}
                                  spaceTitle={item.spaceTitle}
                                  globalLabel={globalLabel}
                                />
                              </div>
                              <div data-silan-her-edit-box="" className="px-2.5 py-2">
                                <textarea
                                  rows={2}
                                  value={editingText}
                                  maxLength={400}
                                  autoFocus
                                  onChange={(event) => setEditingText(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Escape") {
                                      event.preventDefault();
                                      setEditingKey(null);
                                    } else if (
                                      event.key === "Enter" &&
                                      (event.metaKey || event.ctrlKey)
                                    ) {
                                      event.preventDefault();
                                      void handleSaveInlineRevision(item);
                                    }
                                  }}
                                  aria-label={gt("Memory text")}
                                  className="w-full resize-none bg-transparent text-xs leading-5 text-foreground focus:outline-none sm:text-sm"
                                />
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="text-muted-foreground">
                                  <T>Saved as your own words and used from the next reply</T>
                                </span>
                                <div className="ms-auto flex items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setEditingKey(null)}
                                    className="inline-flex h-6.5 cursor-pointer items-center justify-center rounded-md bg-silan-row px-2.5 text-xs font-medium text-foreground hover:bg-silan-row-on disabled:opacity-50"
                                  >
                                    <T>Cancel</T>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy || !editingText.trim()}
                                    onClick={() => void handleSaveInlineRevision(item)}
                                    className="inline-flex h-6.5 cursor-pointer items-center justify-center rounded-md bg-silan-action px-2.75 text-xs font-medium text-silan-action-foreground hover:bg-silan-action-hover disabled:opacity-50"
                                  >
                                    <T>Save revision</T>
                                  </button>
                                </div>
                              </div>
                            </div>
                          ) : isPaused ? (
                            <div
                              ref={item.isFocused ? focusedRowRef : undefined}
                              data-silan-her-row="paused"
                              className="flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span className="text-sm text-muted-foreground line-through">
                                  {displayText}
                                </span>
                                <span className="rounded-full bg-silan-row px-2 py-0.5 text-2xs text-muted-foreground">
                                  <T>Paused · Not active</T>
                                </span>
                              </div>
                              <div className="ms-auto flex flex-wrap items-center gap-2.5 text-xs">
                                <ScopeBadge
                                  spaceId={item.spaceId}
                                  spaceTitle={item.spaceTitle}
                                  globalLabel={globalLabel}
                                />
                                {canAct ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isBusy || busyKey !== null}
                                      onClick={() => void handlePauseOrResume(item, "resume")}
                                      className="cursor-pointer font-medium text-primary hover:underline disabled:opacity-50"
                                    >
                                      <T>Resume</T>
                                    </button>
                                    <InlineButton
                                      tone="muted"
                                      disabled={isBusy || busyKey !== null}
                                      onClick={() => handleForgetItem(item)}
                                    >
                                      <T context="silan her row action">Forget</T>
                                    </InlineButton>
                                  </>
                                ) : null}
                              </div>
                            </div>
                          ) : (
                            <div
                              ref={item.isFocused ? focusedRowRef : undefined}
                              data-silan-her-row={item.isFocused ? "hit" : ""}
                              className="flex flex-col gap-1.75"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                  <span
                                    className={cn(
                                      "text-sm leading-5.5 text-foreground",
                                      item.isFocused && "font-medium",
                                    )}
                                  >
                                    {displayText}
                                  </span>
                                  {item.isFocused ? (
                                    <span className="rounded-full bg-background px-2 py-0.5 text-2xs font-medium text-silan-ochre-foreground">
                                      <T>From chat citation</T>
                                    </span>
                                  ) : null}
                                </div>
                                <ScopeBadge
                                  spaceId={item.spaceId}
                                  spaceTitle={item.spaceTitle}
                                  globalLabel={globalLabel}
                                />
                              </div>

                              {item.quote !== null &&
                              (item.isFocused || item.quote !== displayText) ? (
                                <blockquote
                                  data-silan-her-quote=""
                                  className="text-xs leading-5 text-foreground"
                                >
                                  {`“${item.quote}”`}
                                </blockquote>
                              ) : null}

                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="text-muted-foreground">
                                  {item.fromTopicTitle && item.conversationId ? (
                                    <>
                                      {`${originLabel} · ${dateLabel} · `}
                                      <button
                                        type="button"
                                        onClick={() => openTopic(item.conversationId!)}
                                        className="inline cursor-pointer text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                                      >
                                        {gt("From “{topic}”", {
                                          topic: item.fromTopicTitle,
                                          $context: "silan entity hover card source topic",
                                        })}
                                      </button>
                                    </>
                                  ) : (
                                    `${originLabel} · ${dateLabel}`
                                  )}
                                </span>

                                {canAct ? (
                                  <div className="ms-auto flex flex-wrap items-center gap-3.5 text-xs">
                                    {item.canInlineEdit ? (
                                      <button
                                        type="button"
                                        disabled={isBusy || busyKey !== null}
                                        onClick={() => {
                                          setEditingKey(item.key);
                                          setEditingText(item.text);
                                        }}
                                        className="inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline disabled:opacity-50"
                                      >
                                        <PencilIcon className="size-3" aria-hidden="true" />
                                        <span>
                                          <T context="silan her row action">Revise</T>
                                        </span>
                                      </button>
                                    ) : null}

                                    <Menu>
                                      <MenuTrigger
                                        render={
                                          <button
                                            type="button"
                                            disabled={isBusy || busyKey !== null}
                                            className="cursor-pointer text-muted-foreground hover:text-foreground disabled:opacity-50"
                                          />
                                        }
                                      >
                                        <T>Move space…</T>
                                      </MenuTrigger>
                                      <MenuPopup align="end">
                                        <MenuItem onClick={() => void handleMoveSpace(item, null)}>
                                          <GlobeIcon className="size-3.5 text-muted-foreground" />
                                          <span className="flex-1">{globalLabel}</span>
                                          {item.spaceId === null ? (
                                            <CheckIcon className="size-3.5 text-primary" />
                                          ) : null}
                                        </MenuItem>
                                        {spaces.map((space) => (
                                          <MenuItem
                                            key={space.id}
                                            onClick={() => void handleMoveSpace(item, space.id)}
                                          >
                                            <SilanSpaceSeal space={space} size="xs" />
                                            <span className="max-w-44 flex-1 truncate">
                                              {space.title}
                                            </span>
                                            {item.spaceId === space.id ? (
                                              <CheckIcon className="size-3.5 text-primary" />
                                            ) : null}
                                          </MenuItem>
                                        ))}
                                      </MenuPopup>
                                    </Menu>

                                    <button
                                      type="button"
                                      disabled={isBusy || busyKey !== null}
                                      onClick={() => void handlePauseOrResume(item, "pause")}
                                      className="inline-flex cursor-pointer items-center gap-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
                                    >
                                      <PauseIcon className="size-3" aria-hidden="true" />
                                      <span>
                                        <T context="silan her row action">Pause</T>
                                      </span>
                                    </button>

                                    <InlineButton
                                      tone="muted"
                                      disabled={isBusy || busyKey !== null}
                                      onClick={() => handleForgetItem(item)}
                                    >
                                      <T context="silan her row action">Forget</T>
                                    </InlineButton>
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          );

                          return (
                            <div
                              key={item.key}
                              className="silan-collapse-row"
                              data-collapsed={isPendingForget ? "true" : undefined}
                            >
                              <div inert={isPendingForget}>{rowBody}</div>
                            </div>
                          );
                        })}
                      </div>
                    ) : view.waitingItems.length === 0 ? (
                      <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
                        <SilanEmptyIllustration id="no-memories" maxWidthPx={156} />
                        {searchQuery.trim().length > 0 ? (
                          <>
                            <p>
                              {gt("No memories matching “{query}”.", {
                                query: searchQuery.trim(),
                              })}
                            </p>
                            {canMutateMemory ? (
                              <Button
                                type="button"
                                variant="primary-text"
                                size="compact"
                                onClick={() =>
                                  openRecordBar({
                                    text: searchQuery.trim(),
                                    spaceId: resolveSilanHerDefaultRecordScope(spaceFilter),
                                  })
                                }
                              >
                                <T context="silan her promote search query">
                                  Save this as a new memory…
                                </T>
                              </Button>
                            ) : null}
                          </>
                        ) : (
                          <p>
                            <T>No matching memories in this view.</T>
                          </p>
                        )}
                      </div>
                    ) : null}
                  </>
                ) : activeTab === "matters" ? (
                  <SilanHerMattersSection
                    matters={matters}
                    searchQuery={searchQuery}
                    canMutate={canMutateMatter}
                    busyKey={busyKey}
                    onMutate={async (matter, action) => {
                      if (!canMutateMatter || busyKey !== null) return;
                      const key = `matter:${matter.id}`;
                      setBusyKey(key);
                      setActionError(null);
                      const res = await mutateMatter({
                        environmentId,
                        input: {
                          commandId: CommandId.make(randomUUID()),
                          change: {
                            action,
                            matterId: matter.id,
                            expectedRevision: matter.revision,
                          },
                        },
                      });
                      setBusyKey(null);
                      if (res._tag === "Failure") {
                        setActionError(gt("Could not save the matter."));
                      }
                      mattersQuery.refresh();
                    }}
                  />
                ) : (
                  <SilanHerWorksSection
                    works={filterSilanHerWorks({
                      works,
                      tab: activeTab,
                      spaceFilter,
                      searchQuery,
                    })}
                    tab={activeTab}
                    spacesById={spacesById}
                    conversationTitles={conversationTitles}
                    globalLabel={globalLabel}
                    canRevoke={canRevokeWork}
                    busyKey={busyKey}
                    onOpenTopic={openTopic}
                    onRevoke={async (work) => {
                      if (!canRevokeWork || busyKey !== null) return;
                      const key = `work:${work.id}`;
                      setBusyKey(key);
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
              </>
            )}

            {activeTab === "about" && view.blockedItems.length > 0 ? (
              <section data-silan-her-blocked="" className="mt-6 flex flex-col gap-2">
                <button
                  type="button"
                  aria-expanded={blockedExpanded}
                  onClick={() => setBlockedExpanded((prev) => !prev)}
                  className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors duration-(--silan-dur-press,120ms) ease-out hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
                >
                  <ChevronRightIcon
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-(--silan-dur-collapse,160ms) ease-(--silan-ease-out) motion-reduce:transition-none",
                      blockedExpanded && "rotate-90",
                    )}
                    aria-hidden="true"
                  />
                  <span className="tabular-nums">
                    {gt("Won't guess ({count})", {
                      count: view.blockedItems.length,
                      $context: "silan her blocked inference categories section heading",
                    })}
                  </span>
                </button>
                <div
                  className="silan-collapse-row"
                  data-collapsed={blockedExpanded ? "false" : "true"}
                >
                  <div inert={!blockedExpanded}>
                    <ul className="flex flex-col gap-1 rounded-xl bg-silan-mist px-3.5 py-2">
                      {view.blockedItems.map((item) => {
                        const label = formatBlockedCategoryLabel(item);
                        const showDetail = item.text && item.text !== label;
                        const isBusy = busyKey === item.key;
                        return (
                          <li
                            key={item.key}
                            className="flex items-center justify-between gap-3 py-1.5"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium text-foreground">
                                {label}
                              </div>
                              {showDetail ? (
                                <p className="truncate text-xs text-muted-foreground">
                                  {item.text}
                                </p>
                              ) : null}
                            </div>
                            {canMutateUnderstanding ? (
                              <span className="shrink-0 text-xs">
                                <InlineButton
                                  tone="default"
                                  disabled={isBusy || busyKey !== null}
                                  onClick={() => void handleUnblockCategory(item)}
                                >
                                  <T context="silan her unblock category">Restore</T>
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
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}

function SilanHerMattersSection({
  matters,
  searchQuery,
  canMutate,
  busyKey,
  onMutate,
}: {
  readonly matters: ReadonlyArray<SilanMatter>;
  readonly searchQuery: string;
  readonly canMutate: boolean;
  readonly busyKey: string | null;
  readonly onMutate: (
    matter: SilanMatter,
    action: "confirm" | "pause" | "complete" | "abandon" | "reopen",
  ) => Promise<void>;
}) {
  const gt = useGT();
  const q = searchQuery.trim().toLowerCase();
  const visible = matters.filter((matter) => {
    if (matter.status === "abandoned") return false;
    if (!q) return true;
    return (
      matter.title.toLowerCase().includes(q) ||
      matter.summary.toLowerCase().includes(q) ||
      (matter.openQuestion?.toLowerCase().includes(q) ?? false)
    );
  });

  if (visible.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
        <SilanEmptyIllustration id="inbox-clear" maxWidthPx={156} />
        <p>
          <T>No ongoing matters yet.</T>
        </p>
      </div>
    );
  }

  const statusLabels: Record<SilanMatter["status"], string> = {
    active: gt("Active"),
    candidate: gt("For your review", { $context: "silan her hero stat" }),
    paused: gt("Paused"),
    completed: gt("Completed"),
    abandoned: gt("Abandoned"),
  };

  return (
    <div data-silan-her-list="" className="flex flex-col gap-1.5">
      {visible.map((matter) => {
        const key = `matter:${matter.id}`;
        const isPaused = matter.status === "paused";
        const isCandidate = matter.status === "candidate";
        return (
          <div
            key={matter.id}
            data-silan-her-row={isCandidate ? "hit" : isPaused ? "paused" : ""}
            className="flex flex-col gap-1.75"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={cn(
                  "text-sm font-medium text-foreground",
                  isPaused && "text-muted-foreground line-through",
                )}
              >
                {matter.title}
              </span>
              <span className="rounded-full bg-silan-row px-2 py-0.5 text-2xs text-muted-foreground">
                {statusLabels[matter.status]}
              </span>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">{matter.summary}</p>
            {matter.openQuestion ? (
              <blockquote data-silan-her-quote="" className="text-xs leading-5 text-foreground">
                {matter.openQuestion}
              </blockquote>
            ) : null}
            {canMutate ? (
              <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
                {isCandidate ? (
                  <>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void onMutate(matter, "confirm")}
                      className="inline-flex h-6.5 cursor-pointer items-center justify-center rounded-md bg-silan-action px-2.5 text-xs font-medium text-silan-action-foreground hover:bg-silan-action-hover disabled:opacity-50"
                    >
                      <T>Yes, keep it</T>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void onMutate(matter, "abandon")}
                      className="cursor-pointer text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <T>Not quite</T>
                    </button>
                  </>
                ) : isPaused || matter.status === "completed" ? (
                  <>
                    <button
                      type="button"
                      disabled={busyKey === key || busyKey !== null}
                      onClick={() => void onMutate(matter, "reopen")}
                      className="cursor-pointer font-medium text-primary hover:underline disabled:opacity-50"
                    >
                      <T>Resume</T>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === key || busyKey !== null}
                      onClick={() => void onMutate(matter, "abandon")}
                      className="cursor-pointer text-destructive-foreground hover:underline disabled:opacity-50"
                    >
                      <T>Delete</T>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busyKey === key || busyKey !== null}
                      onClick={() => void onMutate(matter, "complete")}
                      className="cursor-pointer font-medium text-primary hover:underline disabled:opacity-50"
                    >
                      <T>Mark done</T>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === key || busyKey !== null}
                      onClick={() => void onMutate(matter, "pause")}
                      className="cursor-pointer text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <T context="silan her row action">Pause</T>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === key || busyKey !== null}
                      onClick={() => void onMutate(matter, "abandon")}
                      className="cursor-pointer text-destructive-foreground hover:underline disabled:opacity-50"
                    >
                      <T>Delete</T>
                    </button>
                  </>
                )}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function SilanHerWorksSection({
  works,
  tab,
  spacesById,
  conversationTitles,
  globalLabel,
  canRevoke,
  busyKey,
  onOpenTopic,
  onRevoke,
}: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly tab: "decided" | "done";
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
      <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
        <SilanEmptyIllustration id="inbox-clear" maxWidthPx={156} />
        <p>
          {tab === "decided" ? (
            <T>No autonomous calls recorded yet.</T>
          ) : (
            <T>Nothing completed yet.</T>
          )}
        </p>
      </div>
    );
  }

  return (
    <div data-silan-her-list="" className="flex flex-col gap-1.5">
      {works.map((work) => {
        const spaceTitle = work.spaceId ? (spacesById.get(work.spaceId)?.title ?? null) : null;
        const topicTitle = conversationTitles.get(work.conversationId) ?? null;
        const dateLabel = formatShortSilanMonthDay(resolveSilanWorkTimestamp(work));
        const canUndo =
          tab === "decided" &&
          canRevoke &&
          work.status === "approved" &&
          work.delegation === undefined;
        const detailText =
          tab === "decided"
            ? (work.approval?.reason ?? work.goal)
            : work.delegation?.result?.finalMessage?.trim() || work.goal;

        return (
          <div key={work.id} data-silan-her-row="" className="flex flex-col gap-1.75">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">{work.title}</span>
              <ScopeBadge
                spaceId={work.spaceId}
                spaceTitle={spaceTitle}
                globalLabel={globalLabel}
              />
            </div>
            {detailText ? (
              <blockquote
                data-silan-her-quote=""
                className="line-clamp-2 text-xs leading-5 text-foreground"
              >
                {detailText}
              </blockquote>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {topicTitle
                  ? `${dateLabel} · ${gt("From “{topic}”", {
                      topic: topicTitle,
                      $context: "silan entity hover card source topic",
                    })}`
                  : dateLabel}
              </span>
              <div className="ms-auto flex items-center gap-3">
                {canUndo ? (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void onRevoke(work)}
                    className="cursor-pointer text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    <T>Undo</T>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => onOpenTopic(work.conversationId)}
                  className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-primary hover:underline"
                >
                  <span>
                    <T>Open topic</T>
                  </span>
                  <ArrowUpRightIcon className="size-3" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
