import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanConversationMessage,
  SilanMemory,
  SilanMemoryKind,
  SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryChange } from "@t3tools/contracts/silan/protocol";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { SilanEmptyIllustration } from "../../silan/silanEmptyIllustration";
import { silan } from "../../state/silan";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { SilanPaper, SilanPaperCallout, SilanPaperCard } from "./SilanPaper";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";

interface MemoryPanelProps {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly canRecord: boolean;
}

type Editor =
  | {
      readonly mode: "edit";
      readonly previous: SilanMemory | null;
      readonly text: string;
      readonly kind: SilanMemoryKind;
      readonly sourceMessageId: SilanMessageId | null;
    }
  | { readonly mode: "forget"; readonly memory: SilanMemory };

export function MemoryPanel({
  onClose,
  ...props
}: MemoryPanelProps & {
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <SilanWorkspacePanel
      title={gt("What she remembers", { $context: "silan memory panel title" })}
      onClose={onClose}
    >
      <MemoryEntries {...props} />
    </SilanWorkspacePanel>
  );
}

function revealEditor(form: HTMLFormElement | null) {
  form?.scrollIntoView({ block: "nearest" });
}

function MemoryEntries({ environmentId, conversationId, messages, canRecord }: MemoryPanelProps) {
  const gt = useGT();
  const [before, setBefore] = useState<number | null>(null);
  const query = useEnvironmentQuery(silan.memoryAtom(environmentId, before));
  const canEdit = useAtomValue(silan.mutateMemory.permissionAtom(environmentId));
  const mutate = useAtomCommand(silan.mutateMemory, { reportFailure: false });
  const [editor, setEditor] = useState<Editor | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastCommand = useRef<{ change: string; id: CommandId } | null>(null);
  const kinds = {
    practical: gt("Practical context"),
    commemorative: gt("Remembrance"),
    witness: gt("Witness"),
  };
  const origins = { userStated: gt("Stated by you"), silanInferred: gt("Inferred by Silan") };
  const statuses = {
    active: gt("Active"),
    candidate: gt("Candidate"),
    paused: gt("Paused"),
    superseded: gt("Superseded"),
  };
  const sources = messages
    .filter((message) => message.lifecycle === "active")
    .map(({ id, content }) => ({
      value: id,
      label: content.length > 90 ? content.slice(0, 90) + "…" : content,
    }));

  async function submit(
    change: SilanMemoryChange,
    fallbackConversationId?: SilanConversationId | null,
  ) {
    const targetConversationId = conversationId ?? fallbackConversationId ?? undefined;
    if (!canEdit || submitting) return;
    const key = JSON.stringify(change);
    if (lastCommand.current?.change !== key) {
      lastCommand.current = { change: key, id: CommandId.make(randomUUID()) };
    }
    setSubmitting(true);
    setFailed(false);
    const result = await mutate({
      environmentId,
      input: {
        ...(targetConversationId === undefined ? {} : { conversationId: targetConversationId }),
        commandId: lastCommand.current.id,
        change,
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      setFailed(true);
      query.refresh();
      return;
    }
    lastCommand.current = null;
    setEditor(null);
    setBefore(null);
    if (before === null) query.refresh();
  }

  function edit(previous: SilanMemory | null) {
    setFailed(false);
    setEditor({
      mode: "edit",
      previous,
      text: previous?.text ?? "",
      kind: previous?.kind ?? "practical",
      sourceMessageId: null,
    });
  }

  return (
    <ScrollArea className="min-h-0 flex-1">
      <SilanPaper width="panel" className="space-y-4">
        {canEdit && canRecord && conversationId !== null && sources.length > 0 && !editor ? (
          <Button size="sm" variant="outline" disabled={submitting} onClick={() => edit(null)}>
            <T>Save a memory</T>
          </Button>
        ) : null}
        {canEdit && editor?.mode === "edit" ? (
          <SilanPaperCard variant="paper" compact>
            <form
              ref={revealEditor}
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                const text = editor.text.trim();
                if (!text) return;
                const details = { text, kind: editor.kind };
                if (editor.previous) {
                  void submit(
                    {
                      action: "revise",
                      memoryId: editor.previous.id,
                      expectedRevision: editor.previous.revision,
                      ...details,
                    },
                    editor.previous.conversationId,
                  );
                } else if (editor.sourceMessageId && canRecord && conversationId !== null) {
                  void submit({
                    action: "record",
                    origin: "userStated",
                    sourceMessageId: editor.sourceMessageId,
                    ...details,
                  });
                }
              }}
            >
              <label className="flex flex-col gap-1.5 text-sm">
                <T>Memory text</T>
                <Textarea
                  value={editor.text}
                  required
                  maxLength={400}
                  disabled={submitting}
                  onChange={(event) => setEditor({ ...editor, text: event.target.value })}
                />
              </label>
              <Select
                items={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
                value={editor.kind}
                disabled={submitting}
                onValueChange={(kind) => {
                  if (kind === "practical" || kind === "commemorative" || kind === "witness") {
                    setEditor({ ...editor, kind });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Memory purpose")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="practical">{kinds.practical}</SelectItem>
                  <SelectItem value="commemorative">{kinds.commemorative}</SelectItem>
                  <SelectItem value="witness">{kinds.witness}</SelectItem>
                </SelectPopup>
              </Select>
              {!editor.previous ? (
                <Select
                  items={sources}
                  value={editor.sourceMessageId}
                  disabled={submitting}
                  onValueChange={(sourceMessageId) => setEditor({ ...editor, sourceMessageId })}
                >
                  <SelectTrigger size="sm" aria-label={gt("Source message")}>
                    <SelectValue placeholder={gt("Choose a source message")} />
                  </SelectTrigger>
                  <SelectPopup>
                    {sources.map(({ value, label }) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
              <div className="flex gap-2">
                <Button
                  size="sm"
                  type="submit"
                  disabled={
                    submitting ||
                    !editor.text.trim() ||
                    !(editor.previous || editor.sourceMessageId)
                  }
                >
                  <T>Save</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={submitting}
                  onClick={() => setEditor(null)}
                >
                  <T>Cancel</T>
                </Button>
              </div>
            </form>
          </SilanPaperCard>
        ) : null}
        {canEdit && editor?.mode === "forget" ? (
          <ForgetMemory
            environmentId={environmentId}
            memory={editor.memory}
            submitting={submitting}
            failed={failed}
            cancel={() => setEditor(null)}
            forget={() =>
              void submit(
                {
                  action: "forget",
                  memoryId: editor.memory.id,
                  expectedRevision: editor.memory.revision,
                },
                editor.memory.conversationId,
              )
            }
          />
        ) : null}
        {failed && editor?.mode !== "forget" ? (
          <SilanPaperCallout tone="danger" role="alert">
            <T>Could not update memory.</T>
          </SilanPaperCallout>
        ) : null}
        {query.error ? (
          <SilanPaperCallout
            tone="danger"
            actions={
              <Button size="xs" variant="outline" onClick={query.refresh}>
                <T>Could not load memories. Try again</T>
              </Button>
            }
          >
            <T>Could not load memories. Try again</T>
          </SilanPaperCallout>
        ) : query.data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading memories…</T>
          </p>
        ) : query.data.entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <SilanEmptyIllustration id="no-memories" maxWidthPx={164} />
            <p className="text-sm text-muted-foreground">
              <T>No memories on this page.</T>
            </p>
          </div>
        ) : null}
        <ul className="space-y-3">
          {query.data?.entries.map((memory) => {
            const { id, revision, status } = memory;
            const target = { memoryId: id, expectedRevision: revision };
            const disabled = submitting || editor !== null;
            return (
              <SilanPaperCard
                key={id}
                as="li"
                compact
                variant={status === "candidate" ? "ask" : "mist"}
                className="space-y-2"
              >
                <p
                  data-silan-paper-prose=""
                  className="wrap-break-word whitespace-pre-wrap text-foreground"
                >
                  {memory.text}
                </p>
                <p className="text-xs leading-4 text-muted-foreground">
                  {kinds[memory.kind]} · {origins[memory.origin]} · {statuses[status]}
                </p>
                {canEdit && status !== "superseded" ? (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {status === "candidate" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          void submit({ action: "confirm", ...target }, memory.conversationId)
                        }
                      >
                        <T>Confirm</T>
                      </Button>
                    ) : status === "paused" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          void submit({ action: "resume", ...target }, memory.conversationId)
                        }
                      >
                        <T>Resume recall</T>
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          void submit({ action: "pause", ...target }, memory.conversationId)
                        }
                      >
                        <T>Pause recall</T>
                      </Button>
                    )}
                    {status !== "candidate" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => edit(memory)}
                      >
                        <T>Revise</T>
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => {
                        setFailed(false);
                        setEditor({ mode: "forget", memory });
                      }}
                    >
                      <T>Review deletion</T>
                    </Button>
                  </div>
                ) : null}
              </SilanPaperCard>
            );
          })}
        </ul>
        {before !== null || query.data?.nextCursor ? (
          <div className="flex justify-between gap-2">
            {before !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting || !!editor}
                onClick={() => setBefore(null)}
              >
                <T>Newest</T>
              </Button>
            ) : null}
            {query.data?.nextCursor ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting || !!editor}
                onClick={() => setBefore(query.data?.nextCursor ?? null)}
              >
                <T>Older</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </SilanPaper>
    </ScrollArea>
  );
}

function ForgetMemory({
  environmentId,
  memory,
  submitting,
  failed,
  cancel,
  forget,
}: {
  readonly environmentId: EnvironmentId;
  readonly memory: SilanMemory;
  readonly submitting: boolean;
  readonly failed: boolean;
  readonly cancel: () => void;
  readonly forget: () => void;
}) {
  const query = useEnvironmentQuery(
    silan.memoryReferencesAtom(environmentId, memory.id, memory.revision),
  );
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) cancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Review deletion</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Forgetting removes every saved revision and clears Silan’s cached conversation
              summaries in this environment. Source conversations remain. In-flight model requests
              and external backups may still hold copies.
            </T>
          </AlertDialogDescription>
          {query.isSuccess && query.data ? (
            <>
              <p className="text-xs font-medium">
                <T>References across revisions</T>
              </p>
              <ul className="max-h-40 space-y-1 overflow-y-auto wrap-anywhere text-xs text-muted-foreground">
                {query.data.revisions.map(({ memoryId, conversationId, source, reference }) => (
                  <li key={memoryId} className="space-y-0.5">
                    {conversationId ? (
                      <div>
                        <T>Conversation</T> · {conversationId}
                      </div>
                    ) : null}
                    {source ? (
                      <div>
                        <T>Experience</T> · {source.experienceId} · v{source.experienceRevision}
                      </div>
                    ) : null}
                    {reference ? (
                      <div>
                        {reference.kind === "matter" ? <T>Matter</T> : <T>Object</T>} ·{" "}
                        {reference.id} · v{reference.revision}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p role="status" className="text-xs text-muted-foreground">
              {query.error ? (
                <T>Could not inspect memory references.</T>
              ) : (
                <T>Loading memory references…</T>
              )}
            </p>
          )}
          {failed ? (
            <p role="alert" className="text-sm text-destructive">
              <T>Could not update memory.</T>
            </p>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose disabled={submitting} render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            variant="destructive"
            disabled={!query.isSuccess || query.isPending || submitting}
            onClick={forget}
          >
            <T>Forget memory</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
