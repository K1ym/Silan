import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  isProviderSendTurnSupportedImageMimeType,
  type ChatAttachment,
  type ServerSettings,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";

import { isMacPlatform } from "../../lib/utils";

import {
  inferSilanModelCapabilities,
  type SilanModelCapabilities,
} from "../../silan/onboarding/silanModelCard.logic";

export type SilanComposerOverrideScope = "topic" | "once";

export type SilanComposerEffortValue = "default" | SilanReasoningEffort;

export interface SilanComposerModelChoice {
  readonly id: string;
  readonly label: string;
  readonly capabilities: SilanModelCapabilities;
  readonly isDefault: boolean;
}

export interface SilanComposerOverrideState {
  readonly topicModel: string | null;
  readonly onceModel: string | null;
  readonly topicEffort: SilanComposerEffortValue;
  readonly onceEffort: SilanComposerEffortValue | null;
}

export const INITIAL_SILAN_COMPOSER_OVERRIDE_STATE: SilanComposerOverrideState = {
  topicModel: null,
  onceModel: null,
  topicEffort: "default",
  onceEffort: null,
};

/** Matches server-side W-20 limits in `SilanAttachments.ts`. */
export const SILAN_IMAGE_MAX_SINGLE_BYTES = 5 * 1024 * 1024;
export const SILAN_IMAGE_MAX_TOTAL_BYTES = 12 * 1024 * 1024;
export const SILAN_IMAGE_MAX_COUNT = 8;
export const SILAN_FILE_MAX_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;

export type SilanComposerAttachmentKind = "image" | "document";

export type SilanComposerAttachmentStatus = "ready" | "uploading" | "failed" | "oversize";

export type SilanComposerAttachmentErrorReason =
  | "uploadFailed"
  | "totalImageLimit"
  | "imageCountLimit"
  | "unsupportedImageType"
  | "offline";

export interface SilanComposerAttachmentItem {
  readonly id: string;
  readonly kind: SilanComposerAttachmentKind;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly extension: string;
  readonly status: SilanComposerAttachmentStatus;
  readonly progressPercent?: number;
  readonly previewUrl?: string;
  readonly maxBytes?: number;
  readonly errorReason?: SilanComposerAttachmentErrorReason;
  readonly attachmentId?: string;
  readonly chatAttachment?: ChatAttachment;
  readonly materialIndex?: number;
  readonly file?: File;
}

/**
 * Empty idle Silan composer renders as a compact 56px single-row pill.
 * Any typed text, attachment, mention, pending confirmation, or header badge expands it to 26px.
 */
export function isSilanComposerExpanded(input: {
  readonly text: string;
  readonly hasAttachments: boolean;
  readonly hasMentions?: boolean;
  readonly hasPending?: boolean;
  readonly hasHeaderContent?: boolean;
  readonly hasFooterNotice?: boolean;
}): boolean {
  return (
    input.text.length > 0 ||
    input.hasAttachments ||
    Boolean(input.hasMentions) ||
    Boolean(input.hasPending) ||
    Boolean(input.hasHeaderContent) ||
    Boolean(input.hasFooterNotice)
  );
}

/** Formats raw model ids concisely for the composer pill while keeping vendor names clear. */
export function formatSilanComposerModelLabel(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) return "";
  const slashIndex = trimmed.lastIndexOf("/");
  return slashIndex >= 0 && slashIndex < trimmed.length - 1
    ? trimmed.slice(slashIndex + 1)
    : trimmed;
}

/**
 * Builds the composer model menu from `silanModel.models` plus the active default `silanModel.model`.
 */
export function buildSilanComposerModelChoices(
  savedModel: ServerSettings["silanModel"],
): ReadonlyArray<SilanComposerModelChoice> {
  const defaultId = savedModel?.model.trim() ?? "";
  const seen = new Set<string>();
  const choices: SilanComposerModelChoice[] = [];

  const push = (rawId: string) => {
    const id = rawId.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    choices.push({
      id,
      label: formatSilanComposerModelLabel(id),
      capabilities: inferSilanModelCapabilities(id),
      isDefault: id === defaultId,
    });
  };

  if (defaultId) push(defaultId);
  for (const modelId of savedModel?.models ?? []) push(modelId);
  return choices;
}

/**
 * Effort levels conservatively supported by a model family. Returns empty array when the model
 * has no known thinking effort control so the composer hides the effort pill completely instead
 * of sending an unsupported reasoning effort that could trigger an upstream 400.
 */
export function supportedSilanEffortLevels(modelId: string): ReadonlyArray<SilanReasoningEffort> {
  const capabilities = inferSilanModelCapabilities(modelId);
  if (!capabilities.thinking) return [];
  const normalized = modelId.trim().toLowerCase();
  if (/(^|[/-])(o1|o3|o4)(-|$)/.test(normalized)) {
    return ["low", "medium", "high"];
  }
  if (/gpt-5/.test(normalized)) {
    return ["none", "low", "medium", "high", "xhigh"];
  }
  if (/gemini-2\.5|gemini-3|claude-3\.7|claude-4|claude-sonnet-4|claude-opus-4/.test(normalized)) {
    return ["none", "low", "medium", "high"];
  }
  if (/deepseek-r1|deepseek-reasoner|qwq|qwen3/.test(normalized)) {
    return ["low", "medium", "high"];
  }
  return [];
}

/**
 * Computes per-turn `SilanRunRequest` overrides. Sends `reasoningEffort: null` when switching
 * to a model that does not support the globally configured `silanModel.reasoningEffort`.
 */
export function buildSilanRunRequestOverrides(input: {
  readonly selection: ReturnType<typeof resolveEffectiveComposerSelection>;
  readonly savedModel: ServerSettings["silanModel"];
}): {
  readonly model?: string;
  readonly reasoningEffort?: SilanReasoningEffort | null;
} {
  const defaultModelId = input.savedModel?.model.trim() ?? "";
  const activeModelId = input.selection.activeModelId.trim();
  const model =
    activeModelId !== "" && activeModelId !== defaultModelId ? activeModelId : undefined;

  let reasoningEffort: SilanReasoningEffort | null | undefined;
  if (input.selection.activeEffort !== "default") {
    reasoningEffort = input.selection.activeEffort;
  } else if (input.savedModel?.reasoningEffort !== undefined) {
    const supported = input.selection.supportedEfforts;
    if (supported.length === 0 || !supported.includes(input.savedModel.reasoningEffort)) {
      reasoningEffort = null;
    }
  }

  return {
    ...(model !== undefined ? { model } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  };
}

export function resolveEffectiveComposerSelection(input: {
  readonly state: SilanComposerOverrideState;
  readonly savedModel: ServerSettings["silanModel"];
  readonly choices: ReadonlyArray<SilanComposerModelChoice>;
}): {
  readonly activeModelId: string;
  readonly activeModelLabel: string;
  readonly modelIsOnce: boolean;
  readonly capabilities: SilanModelCapabilities;
  readonly supportedEfforts: ReadonlyArray<SilanReasoningEffort>;
  readonly activeEffort: SilanComposerEffortValue;
  readonly effortIsOnce: boolean;
  readonly defaultEffort: SilanReasoningEffort | null;
} {
  const availableIds = new Set(input.choices.map((choice) => choice.id));
  const fallbackModelId = input.savedModel?.model.trim() || input.choices[0]?.id || "";
  const onceValid = input.state.onceModel !== null && availableIds.has(input.state.onceModel);
  const topicValid = input.state.topicModel !== null && availableIds.has(input.state.topicModel);

  const activeModelId = onceValid
    ? input.state.onceModel!
    : topicValid
      ? input.state.topicModel!
      : fallbackModelId;
  const matchedChoice = input.choices.find((choice) => choice.id === activeModelId);
  const capabilities = matchedChoice?.capabilities ?? inferSilanModelCapabilities(activeModelId);
  const supportedEfforts = supportedSilanEffortLevels(activeModelId);
  const supportedSet = new Set<string>(supportedEfforts);

  const rawEffort: SilanComposerEffortValue =
    input.state.onceEffort !== null ? input.state.onceEffort : input.state.topicEffort;
  const activeEffort: SilanComposerEffortValue =
    rawEffort === "default" || supportedSet.has(rawEffort) ? rawEffort : "default";

  return {
    activeModelId,
    activeModelLabel: matchedChoice?.label ?? formatSilanComposerModelLabel(activeModelId),
    modelIsOnce: onceValid,
    capabilities,
    supportedEfforts,
    activeEffort,
    effortIsOnce: input.state.onceEffort !== null && activeEffort === input.state.onceEffort,
    defaultEffort: input.savedModel?.reasoningEffort ?? null,
  };
}

export function applyComposerModelSelection(
  state: SilanComposerOverrideState,
  modelId: string,
  scope: SilanComposerOverrideScope,
): SilanComposerOverrideState {
  if (scope === "once") {
    return { ...state, onceModel: modelId };
  }
  return { ...state, topicModel: modelId, onceModel: null };
}

export function applyComposerEffortSelection(
  state: SilanComposerOverrideState,
  effort: SilanComposerEffortValue,
  scope: SilanComposerOverrideScope,
): SilanComposerOverrideState {
  if (scope === "once") {
    return { ...state, onceEffort: effort };
  }
  return { ...state, topicEffort: effort, onceEffort: null };
}

export function resetOnceComposerOverrides(
  state: SilanComposerOverrideState,
): SilanComposerOverrideState {
  if (state.onceModel === null && state.onceEffort === null) return state;
  return { ...state, onceModel: null, onceEffort: null };
}

/**
 * Conservative pre-send vision check: returns `true` only for known text-only model families.
 * Uncertain/custom model names return `false` so the server's `visionUnsupported` recovery handles them.
 */
export function isKnownNonVisionSilanModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return false;
  if (inferSilanModelCapabilities(normalized).vision) return false;
  return /(deepseek-(chat|r1|reasoner|coder|v3)|qwen3|qwen2\.5|qwq|o1-mini|o3-mini|gpt-3\.5|llama-3|codestral|mistral-small|command-r|phi-[34])/.test(
    normalized,
  );
}

export function findFallbackVisionModel(
  choices: ReadonlyArray<SilanComposerModelChoice>,
  currentModelId: string,
): SilanComposerModelChoice | null {
  return (
    choices.find((choice) => choice.id !== currentModelId && choice.capabilities.vision) ?? null
  );
}

const IMAGE_EXTENSION_MIME_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export function extractFileExtensionBadge(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot >= fileName.length - 1) return "FILE";
  return fileName
    .slice(dot + 1)
    .toUpperCase()
    .slice(0, 4);
}

function resolveAttachmentMimeType(file: Pick<File, "name" | "type">): string {
  const explicit = file.type.trim().toLowerCase();
  if (explicit) return explicit;
  const ext = extractFileExtensionBadge(file.name).toLowerCase();
  return IMAGE_EXTENSION_MIME_TYPES[ext] ?? "application/octet-stream";
}

function isImageFile(file: Pick<File, "name" | "type">): boolean {
  if (file.type.startsWith("image/")) return true;
  const ext = extractFileExtensionBadge(file.name).toLowerCase();
  return ext in IMAGE_EXTENSION_MIME_TYPES;
}

export function classifySilanAttachmentFile(file: Pick<File, "name" | "type" | "size">): {
  readonly kind: SilanComposerAttachmentKind;
  readonly mimeType: string;
  readonly extension: string;
  readonly maxBytes: number;
  readonly oversize: boolean;
  readonly supportedImageMime: boolean;
} {
  const extension = extractFileExtensionBadge(file.name);
  const mimeType = resolveAttachmentMimeType(file);
  if (isImageFile(file)) {
    return {
      kind: "image",
      mimeType,
      extension,
      maxBytes: SILAN_IMAGE_MAX_SINGLE_BYTES,
      oversize: file.size > SILAN_IMAGE_MAX_SINGLE_BYTES,
      supportedImageMime: isProviderSendTurnSupportedImageMimeType(mimeType),
    };
  }
  return {
    kind: "document",
    mimeType,
    extension,
    maxBytes: SILAN_FILE_MAX_BYTES,
    oversize: file.size > SILAN_FILE_MAX_BYTES,
    supportedImageMime: true,
  };
}

export function hasBlockingComposerAttachments(
  items: ReadonlyArray<Pick<SilanComposerAttachmentItem, "status">>,
): boolean {
  return items.some(
    (item) => item.status === "uploading" || item.status === "failed" || item.status === "oversize",
  );
}

export function formatComposerFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    const kb = bytes / 1024;
    return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

export function shouldSubmitSilanComposerKeyDown(input: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly sendShortcut: ClientSettings["sendShortcut"];
  readonly text: string;
  readonly platform?: string;
}): boolean {
  if (input.key !== "Enter" || input.isComposing || input.keyCode === 229 || input.altKey) {
    return false;
  }
  const mac = isMacPlatform(input.platform ?? "");
  const modPressed = mac ? input.metaKey && !input.ctrlKey : input.ctrlKey && !input.metaKey;
  if (input.sendShortcut === "mod-enter") {
    return modPressed && !input.shiftKey;
  }
  if (input.sendShortcut === "mod-enter-multiline") {
    if (input.text.includes("\n")) return modPressed && !input.shiftKey;
    return !input.shiftKey && (modPressed || (!input.metaKey && !input.ctrlKey));
  }
  return !input.shiftKey && !input.metaKey && !input.ctrlKey;
}
