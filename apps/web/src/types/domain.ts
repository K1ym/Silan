import type {
  BotCapPreset,
  BotHarness,
  DaemonCommitmentStatus,
  DaemonNoteBlockKind,
  LifecycleState,
  MemoryScope,
} from "@/api/silanTypes";

export type ActiveAppView = "home" | "space" | "now" | "knowledge" | "bots" | "settings";

export type DaemonSyncState =
  | "connecting"
  | "unauthenticated"
  | "ready"
  | "denied"
  | "offline"
  | "error";

export type AuthSessionInfo = {
  principal: string;
  isHuman: boolean;
  spaceId: string | null;
};

export type SpaceItem = {
  id: string;
  name: string;
  monogram: string;
  mountedFolders: string[];
  description?: string;
  compartmentId: string;
  lifecycleState: LifecycleState;
  isCode?: boolean;
  updatedAtMs: number;
};

export type Persona = {
  id: string;
  botId?: string;
  handle?: string;
  harness?: BotHarness;
  name: string;
  roleLabel: string;
  monogram?: string;
  isRole: boolean;
  blindReview?: boolean;
  isolationNote?: string;
};

export type BotRecord = {
  id: string;
  name: string;
  handle: string;
  monogram?: string;
  isMainBrain?: boolean;
  specialty: string;
  personaPrompt?: string;
  disclosureLabel: string;
  blindReview?: boolean;
  activeSpaceIds: string[];
  personaId: string;
  discloseToBrain: boolean;
  shareOwnPrivateInSpaces?: boolean;
  crossSpaceFacts: boolean;
  maxDisclosureBits?: number;
  lifecycleState?: LifecycleState;
  compartmentId?: string;
  defaultHarness?: BotHarness;
  capPreset?: BotCapPreset;
};

export type NoteBlock = {
  id: string;
  heading?: string;
  headingBlockId?: string;
  daemonKind?: DaemonNoteBlockKind;
  body: string;
  author: "human" | "silan";
};

export type SpaceNote = {
  id: string;
  spaceId: string;
  title: string;
  summary: string;
  revision: number;
  updatedAt: string;
  wordCount: string;
  blocks: NoteBlock[];
};

export type SpaceDeliberation = {
  id: string;
  spaceId: string;
  question: string;
  chosen: string;
  rejected: string;
  flipCondition: string;
  status: "active" | "flipped" | "superseded" | "archived";
  attribution: string;
  dateLabel: string;
};

export type SpaceCommitment = {
  id: string;
  spaceId: string;
  title: string;
  counterparty?: string;
  description?: string;
  direction: "owed_by_me" | "owed_to_me";
  posture: "drive" | "watch" | "prep_to_last_inch" | "witness_only";
  status: DaemonCommitmentStatus;
  dueAtMs?: number;
  done: boolean;
};

export type WhiteBoxMemory = {
  id: string;
  lineageId?: string;
  revision?: number;
  layer: "L0" | "L1" | "L2";
  group: MemoryScope;
  scopeLabel: string;
  spaceId?: string | null;
  botId?: string | null;
  compartmentId?: string;
  title: string;
  statement: string;
  evidence: string;
  updatedAt: string;
  status: "active" | "archived";
};

export type MemoryConflict = {
  id: string;
  topic: string;
  reason?: string;
  existingMemoryId: string;
  incomingMemoryId: string;
  existing: { text: string; source: string; space: string };
  incoming: { text: string; source: string; space: string };
};

export type VaultKeyRecord = {
  id: string;
  name: string;
  provider: string;
  masked: string;
  scope: string;
  spaceId?: string | null;
  updatedAt: string;
};

export type PairedDeviceRecord = {
  id: string;
  name: string;
  scope: string;
  active: string;
};

export type TurnCitation = {
  id: string;
  title: string;
  scope: MemoryScope;
  evidenceQuote: string;
};

export type TurnContent =
  | { kind: "answer"; text: string }
  | {
      kind: "local-context";
      citationCount: number;
      catalogCount: number;
      isOneShotAsk?: boolean;
    };

export type AttachedChip = {
  id: string;
  label: string;
  secret?: boolean;
  filePath?: string;
  noteId?: string;
};

export type TurnSaveMeta = {
  spaceId?: string | null;
  botId?: string | null;
  isRole?: boolean;
  speakerName?: string;
};

export type ConversationTurn =
  | {
      id: string;
      role: "user";
      text: string;
      chips?: AttachedChip[];
      createdAtMs: number;
    }
  | {
      id: string;
      role: "agent";
      speaker: string;
      speakerHandle?: string;
      speakerBotId?: string | null;
      turnSpaceId?: string | null;
      speakerHarness?: string;
      autoAttachedBot?: boolean;
      matchedMention?: string | null;
      liveMode: "model" | "local_context_only";
      isRole: boolean;
      content: TurnContent;
      citations: TurnCitation[];
      l1Count: number;
      turnWeight?: string;
      cachedRatio?: number | null;
      inputTokens?: number | null;
      outputTokens?: number | null;
      costUsd?: number | null;
      createdAtMs: number;
    };

export type SessionThreadSummary = {
  id: string;
  title: string;
  scopeKind: "space" | "bot" | "local";
  spaceId: string | null;
  botId?: string | null;
  persona: Persona;
  conversationId?: string;
  turnCount?: number;
  persisted?: boolean;
  turnsLoaded?: boolean;
  turns: ConversationTurn[];
  updatedAtMs: number;
};

export type CompareDocInput = {
  id: string;
  title: string;
  spaceId: string;
  spaceName: string;
  excerpt: string;
};

export type WorkbenchTab = "document" | "execution" | "context";

export type WorkbenchTarget =
  | { kind: "document-index"; spaceId?: string; subMode?: "notes" | "files" }
  | { kind: "note"; spaceId: string; noteId: string }
  | { kind: "file"; spaceId: string; path?: string }
  | { kind: "execution"; turnId?: string; effectId?: string }
  | { kind: "context"; turnId?: string };

export type ActionOutcome<T = undefined> = {
  ok: boolean;
  message: string;
  data?: T;
};

export const MAIN_BRAIN_PERSONA: Persona = {
  id: "silan",
  name: "Silan",
  handle: "@silan",
  roleLabel: "个人主脑总管",
  isRole: false,
  isolationNote: "全知主脑视角（尊重 Bot 隐私退出开关与空间隔离边界）",
};

export const MAIN_BRAIN_BOT: BotRecord = {
  id: "bot-silan",
  name: "Silan",
  handle: "@silan",
  isMainBrain: true,
  specialty: "个人主脑总管：统筹跨空间记忆、承诺账本与权限门禁，日常默认直接对话。",
  disclosureLabel: "主脑全域统筹 · 门禁中枢",
  activeSpaceIds: [],
  personaId: "silan",
  discloseToBrain: true,
  shareOwnPrivateInSpaces: true,
  crossSpaceFacts: true,
  lifecycleState: "active",
};
