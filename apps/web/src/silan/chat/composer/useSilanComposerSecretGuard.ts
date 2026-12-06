import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanListSpacesResult } from "@t3tools/contracts/silan/spaces";
import { isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  detectHighConfidenceSecrets,
  type DetectedSecretMatch,
} from "@t3tools/shared/secretDetector";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useContext, useRef, useState, type RefObject } from "react";

import { silan, silanDrafts } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  evaluateComposerSecretInterception,
  stripDetectedSecretsFromDraft,
} from "../credentials/silanChatCredentials.logic";

const noSecretPermissionAtom = Atom.make(false);
const emptySpacesResultAtom = Atom.make(AsyncResult.initial<SilanListSpacesResult>());

export function useSilanComposerSecretGuard({
  environmentId,
  conversationId,
  effectiveSpaceId,
  isComposingRef,
  isSavingRef,
  readyChatAttachmentCount,
  syncMentionsWithText,
  onBypassSave,
  onDenied,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly effectiveSpaceId: SilanSpaceId | null;
  readonly isComposingRef: RefObject<boolean>;
  readonly isSavingRef: RefObject<boolean>;
  readonly readyChatAttachmentCount: number;
  readonly syncMentionsWithText: (nextText: string) => void;
  readonly onBypassSave: () => void;
  readonly onDenied: () => void;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const draftAtom = silanDrafts.atom(environmentId, conversationId);

  const canStoreSecret = useAtomValue(
    typeof silan.storeDetectedSecret?.permissionAtom === "function"
      ? silan.storeDetectedSecret.permissionAtom(environmentId)
      : noSecretPermissionAtom,
  );
  const spacesSupported = useAtomValue(
    effectiveSpaceId !== null && typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : noSecretPermissionAtom,
  );
  const spacesResult = useAtomValue(
    effectiveSpaceId !== null && spacesSupported && typeof silan.spacesAtom === "function"
      ? silan.spacesAtom(environmentId)
      : emptySpacesResultAtom,
  );
  const effectiveSpaceTitle =
    effectiveSpaceId !== null && AsyncResult.isSuccess(spacesResult)
      ? (spacesResult.value.entries.find((space) => space.id === effectiveSpaceId)?.title ?? null)
      : null;

  const storeDetectedSecret = useAtomCommand(silan.storeDetectedSecret, {
    label: "silan-store-detected-secret",
    // Keep detected secret values out of console errors and diagnostic reports.
    reportFailure: false,
    reportDefect: false,
  });

  const [secretInterception, setSecretInterception] =
    useState<ReadonlyArray<DetectedSecretMatch> | null>(null);
  const [secretSaving, setSecretSaving] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);
  const acknowledgedSecretTextRef = useRef<string | null>(null);

  const interceptBeforeSend = (text: string): boolean => {
    const decision = evaluateComposerSecretInterception({
      text,
      isComposing: isComposingRef.current,
      acknowledgedText: acknowledgedSecretTextRef.current,
    });
    if (decision.kind === "intercept") {
      setSecretInterception(decision.matches);
      setSecretError(null);
      return true;
    }
    return false;
  };

  const resetInterception = () => {
    setSecretInterception(null);
    setSecretError(null);
    acknowledgedSecretTextRef.current = null;
  };

  const handleDraftTextChanged = (nextValue: string) => {
    if (
      acknowledgedSecretTextRef.current !== null &&
      acknowledgedSecretTextRef.current !== nextValue
    ) {
      acknowledgedSecretTextRef.current = null;
    }
    if (secretInterception !== null && !isComposingRef.current) {
      const nextMatches = detectHighConfidenceSecrets(nextValue);
      setSecretInterception(nextMatches.length > 0 ? nextMatches : null);
      if (nextMatches.length === 0) setSecretError(null);
    }
  };

  async function handleSaveSecretAndReplace(options: {
    readonly name: string;
    readonly scope: "space" | "global";
  }) {
    if (!canStoreSecret || secretSaving || isSavingRef.current) return;
    const current = registry.get(draftAtom);
    const liveMatches = detectHighConfidenceSecrets(current.text);
    const primary = liveMatches[0];
    if (!primary) {
      setSecretInterception(null);
      setSecretError(null);
      onBypassSave();
      return;
    }
    setSecretSaving(true);
    setSecretError(null);
    const result = await storeDetectedSecret({
      environmentId,
      input: {
        draft: current.text,
        match: primary,
        name: options.name,
        spaceId: options.scope === "space" ? effectiveSpaceId : null,
      },
    });
    setSecretSaving(false);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      if (isSilanAccessDenied(failure)) {
        onDenied();
        return;
      }
      setSecretError(gt("Could not save the credential to the vault. Try again."));
      return;
    }
    const nextDraft = result.value.nextDraft;
    silanDrafts.setText(registry, environmentId, conversationId, nextDraft);
    syncMentionsWithText(nextDraft);
    const remaining = detectHighConfidenceSecrets(nextDraft);
    if (remaining.length > 0) {
      setSecretInterception(remaining);
      return;
    }
    setSecretInterception(null);
    setSecretError(null);
    onBypassSave();
  }

  function handleStripSecretAndSend() {
    if (secretSaving || isSavingRef.current) return;
    const current = registry.get(draftAtom);
    const liveMatches = detectHighConfidenceSecrets(current.text);
    const cleaned = stripDetectedSecretsFromDraft(
      current.text,
      liveMatches,
      gt("[removed secret]"),
    ).trim();
    silanDrafts.setText(registry, environmentId, conversationId, cleaned);
    syncMentionsWithText(cleaned);
    setSecretInterception(null);
    setSecretError(null);
    if (cleaned.length > 0 || readyChatAttachmentCount > 0) {
      onBypassSave();
    }
  }

  function handleSendSecretAnyway() {
    if (secretSaving || isSavingRef.current) return;
    const current = registry.get(draftAtom);
    acknowledgedSecretTextRef.current = current.text;
    setSecretInterception(null);
    setSecretError(null);
    onBypassSave();
  }

  function dismissInterception() {
    setSecretInterception(null);
    setSecretError(null);
  }

  return {
    canStoreSecret,
    effectiveSpaceTitle,
    secretInterception,
    secretSaving,
    secretError,
    interceptBeforeSend,
    resetInterception,
    handleDraftTextChanged,
    handleSaveSecretAndReplace,
    handleStripSecretAndSend,
    handleSendSecretAnyway,
    dismissInterception,
  };
}
