import { resolveSilanClientTimeZone } from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { hasSilanErrorTag, isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanConversationMessage,
  SilanRevision,
} from "@t3tools/contracts/silan/domain";
import type { SilanReplacedTurnSideEffects } from "@t3tools/contracts/silan/protocol";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../../../components/ui/button";
import { toastManager } from "../../../components/ui/toast";
import { isElectron } from "../../../env";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";

function describeReplacedTurnSideEffects(
  sideEffects: SilanReplacedTurnSideEffects,
  gt: ReturnType<typeof useGT>,
): string | null {
  const parts: string[] = [];
  if (sideEffects.notesWritten.length > 0) {
    parts.push(
      sideEffects.notesWritten.length === 1
        ? gt("1 note update", { $context: "silan edit resend kept side effect" })
        : gt("{count} note updates", {
            count: sideEffects.notesWritten.length,
            $context: "silan edit resend kept side effect plural",
          }),
    );
  }
  if (sideEffects.worksStarted.length > 0) {
    parts.push(
      sideEffects.worksStarted.length === 1
        ? gt("1 delegated task", { $context: "silan edit resend kept side effect" })
        : gt("{count} delegated tasks", {
            count: sideEffects.worksStarted.length,
            $context: "silan edit resend kept side effect plural",
          }),
    );
  }
  if (parts.length === 0) return null;
  return gt("Resent. Previous outputs kept: {items}.", {
    items: parts.join(" · "),
    $context: "silan edit resend kept side effects notice",
  });
}

export function SilanEditLastMessageForm({
  environmentId,
  conversationId,
  expectedRevision,
  message,
  onCancel,
  onSuccess,
  onConflict,
  onDenied,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly expectedRevision: SilanRevision;
  readonly message: SilanConversationMessage;
  readonly onCancel: () => void;
  readonly onSuccess: () => void;
  readonly onConflict?: (() => void) | undefined;
  readonly onDenied?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(message.content);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editAndResend = useAtomCommand(silan.editAndResendLastMessage, { reportFailure: false });

  const trimmed = draft.trim();
  const hasAttachments = (message.attachments?.length ?? 0) > 0;
  const canSubmit = !submitting && (trimmed.length > 0 || hasAttachments);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    const timeZone = resolveSilanClientTimeZone();
    const res = await editAndResend({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId,
        expectedRevision,
        messageId: message.id,
        content: draft,
        ...(hasAttachments ? { attachments: message.attachments } : {}),
        clientMetadata: {
          surface: isElectron ? "desktop" : "web",
          ...(timeZone === undefined ? {} : { timeZone }),
        },
      },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      const notice = describeReplacedTurnSideEffects(res.value.sideEffects, gt);
      if (notice) {
        toastManager.add({
          type: "info",
          title: notice,
        });
      }
      onSuccess();
      return;
    }
    const failure = squashAtomCommandFailure(res);
    if (isSilanAccessDenied(failure)) {
      onDenied?.();
      return;
    }
    if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
      onConflict?.();
      setError(gt("The conversation changed. Refresh and try editing again."));
      return;
    }
    setError(gt("Could not update and resend this message."));
  };

  return (
    <div
      data-testid="silan-edit-last-message"
      className="flex w-full max-w-3/4 flex-col gap-2 rounded-2xl border border-border bg-background p-3 shadow-2xs"
    >
      <textarea
        autoFocus
        aria-label={gt("Edit last message", { $context: "silan edit last message" })}
        value={draft}
        disabled={submitting}
        rows={Math.min(8, Math.max(2, draft.split("\n").length))}
        maxLength={32000}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void handleSubmit();
          }
        }}
        className="w-full resize-y bg-transparent text-sm leading-6 text-foreground outline-none"
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-1.5">
        <Button type="button" size="xs" variant="ghost" disabled={submitting} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="button" size="xs" disabled={!canSubmit} onClick={() => void handleSubmit()}>
          {submitting ? (
            <T context="silan edit last message pending">Resending…</T>
          ) : (
            <T context="silan edit last message submit">Save & resend</T>
          )}
        </Button>
      </div>
    </div>
  );
}
