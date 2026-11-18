import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  AliceConversationId,
  AliceConversationMessage,
  AliceMatter,
  AliceMessageId,
} from "@t3tools/contracts/alice/domain";
import type { AliceMatterChange } from "@t3tools/contracts/alice/protocol";
import { T, useGT } from "gt-react";
import { useId, useRef, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { alice } from "../../state/alice";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Textarea } from "../ui/textarea";

interface Props {
  readonly environmentId: EnvironmentId;
  readonly conversationId: AliceConversationId | null;
  readonly messages: ReadonlyArray<AliceConversationMessage>;
}

type Transition = Extract<
  AliceMatterChange,
  { action: "confirm" | "pause" | "complete" | "abandon" | "reopen" }
>["action"];
const actionsByStatus = {
  candidate: ["confirm", "abandon"],
  active: ["pause", "complete", "abandon"],
  paused: ["reopen", "complete", "abandon"],
  completed: ["reopen", "abandon"],
  abandoned: ["reopen"],
} as const satisfies Record<AliceMatter["status"], ReadonlyArray<Transition>>;

type Draft = {
  readonly previous: AliceMatter | null;
  readonly title: string;
  readonly summary: string;
  readonly openQuestion: string;
  readonly sourceMessageId: AliceMessageId | null;
};

export function MattersPanel({
  open,
  onOpenChange,
  ...props
}: Props & { readonly open: boolean; readonly onOpenChange: (open: boolean) => void }) {
  const gt = useGT();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup aria-label={gt("Ongoing matters")}>
        <SheetHeader>
          <SheetTitle>
            <T>Ongoing matters</T>
          </SheetTitle>
        </SheetHeader>
        {open ? <MatterEntries {...props} /> : null}
      </SheetPopup>
    </Sheet>
  );
}

function revealEditor(form: HTMLFormElement | null) {
  form?.scrollIntoView({ block: "nearest" });
}

function MatterEntries({ environmentId, conversationId, messages }: Props) {
  const gt = useGT();
  const formId = useId();
  const [before, setBefore] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastCommand = useRef<{ key: string; id: CommandId } | null>(null);
  const query = useEnvironmentQuery(alice.mattersAtom(environmentId, before));
  const canEdit = useAtomValue(alice.mutateMatter.permissionAtom(environmentId));
  const mutate = useAtomCommand(alice.mutateMatter, { reportFailure: false });
  const sources = messages
    .filter(({ lifecycle }) => lifecycle === "active")
    .map(({ id, content }) => ({
      value: id,
      label: content.length > 90 ? content.slice(0, 90) + "…" : content,
    }));
  const labels = {
    confirm: gt("Confirm"),
    pause: gt("Pause"),
    complete: gt("Complete matter"),
    abandon: gt("Abandon matter"),
    reopen: gt("Reopen matter"),
  };
  const statuses = {
    active: gt("Active"),
    candidate: gt("Candidate"),
    paused: gt("Paused"),
    completed: gt("Completed"),
    abandoned: gt("Abandoned"),
  };
  const next = query.data?.nextCursor ?? null;

  function edit(previous: AliceMatter | null) {
    setFailed(false);
    setDraft({
      previous,
      title: previous?.title ?? "",
      summary: previous?.summary ?? "",
      openQuestion: previous?.openQuestion ?? "",
      sourceMessageId: null,
    });
  }

  async function submit(change: AliceMatterChange) {
    if (!canEdit || submitting || (change.action === "create" && !conversationId)) return;
    const key = JSON.stringify(change);
    if (lastCommand.current?.key !== key) {
      lastCommand.current = { key, id: CommandId.make(randomUUID()) };
    }
    setSubmitting(true);
    setFailed(false);
    const result = await mutate({
      environmentId,
      input: {
        commandId: lastCommand.current.id,
        ...(change.action === "create" && conversationId ? { conversationId } : {}),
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
    setDraft(null);
    if (change.action === "create" && before !== null) setBefore(null);
    else query.refresh();
  }

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="space-y-4 px-4 pb-4">
        {canEdit && conversationId && sources.length > 0 && !draft ? (
          <Button size="sm" variant="outline" disabled={submitting} onClick={() => edit(null)}>
            <T>Keep a matter</T>
          </Button>
        ) : null}
        {failed ? (
          <p role="alert" className="text-sm">
            <T>Could not save the matter.</T>
          </p>
        ) : null}
        {query.error ? (
          <div className="flex items-center gap-2 text-sm">
            <T>Could not load ongoing matters.</T>
            <Button size="sm" variant="ghost" onClick={query.refresh}>
              <T>Try again</T>
            </Button>
          </div>
        ) : query.data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading…</T>
          </p>
        ) : query.data.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No ongoing matters yet.</T>
          </p>
        ) : null}
        {query.data?.entries.map((matter) => (
          <section key={matter.id} className="space-y-2 border-b pb-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <h3 className="break-words text-sm font-medium">{matter.title}</h3>
              <span className="text-xs text-muted-foreground">{statuses[matter.status]}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm">{matter.summary}</p>
            {matter.openQuestion ? (
              <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                {matter.openQuestion}
              </p>
            ) : null}
            {canEdit && !draft ? (
              <div className="flex flex-wrap gap-1">
                {matter.status !== "completed" && matter.status !== "abandoned" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={submitting}
                    onClick={() => edit(matter)}
                  >
                    <T>Edit</T>
                  </Button>
                ) : null}
                {actionsByStatus[matter.status].map((action) => (
                  <Button
                    key={action}
                    size="sm"
                    variant="ghost"
                    disabled={submitting}
                    onClick={() =>
                      void submit({
                        action,
                        matterId: matter.id,
                        expectedRevision: matter.revision,
                      })
                    }
                  >
                    {labels[action]}
                  </Button>
                ))}
              </div>
            ) : null}
          </section>
        ))}
        {draft && canEdit ? (
          <form
            ref={revealEditor}
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              const details = {
                title: draft.title.trim(),
                summary: draft.summary.trim(),
                openQuestion: draft.openQuestion.trim() || null,
              };
              if (!details.title || !details.summary) return;
              if (draft.previous) {
                void submit({
                  action: "revise",
                  matterId: draft.previous.id,
                  expectedRevision: draft.previous.revision,
                  ...details,
                });
              } else if (draft.sourceMessageId) {
                void submit({
                  action: "create",
                  origin: "userStated",
                  sourceMessageId: draft.sourceMessageId,
                  ...details,
                });
              }
            }}
          >
            <div className="space-y-1">
              <label className="text-sm" htmlFor={formId + "-title"}>
                <T>Title</T>
              </label>
              <Input
                id={formId + "-title"}
                required
                maxLength={256}
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </div>
            <div className="space-y-1">
              <label className="text-sm" htmlFor={formId + "-summary"}>
                <T>Summary</T>
              </label>
              <Textarea
                id={formId + "-summary"}
                required
                maxLength={400}
                value={draft.summary}
                onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
              />
            </div>
            <div className="space-y-1">
              <label className="text-sm" htmlFor={formId + "-question"}>
                <T>Open question</T>
              </label>
              <Textarea
                id={formId + "-question"}
                maxLength={400}
                value={draft.openQuestion}
                onChange={(event) => setDraft({ ...draft, openQuestion: event.target.value })}
              />
            </div>
            {!draft.previous ? (
              <Select
                items={sources}
                value={draft.sourceMessageId}
                onValueChange={(sourceMessageId) => setDraft({ ...draft, sourceMessageId })}
              >
                <SelectTrigger aria-label={gt("Source message")}>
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
                  !draft.title.trim() ||
                  !draft.summary.trim() ||
                  (!draft.previous && !draft.sourceMessageId)
                }
              >
                <T>Save</T>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={submitting}
                onClick={() => setDraft(null)}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </form>
        ) : null}
        {!draft && (before !== null || next !== null) ? (
          <div className="flex gap-2">
            {before !== null ? (
              <Button size="sm" variant="ghost" onClick={() => setBefore(null)}>
                <T>Newest</T>
              </Button>
            ) : null}
            {next !== null ? (
              <Button size="sm" variant="ghost" onClick={() => setBefore(next)}>
                <T>Older</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ScrollArea>
  );
}
