import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanConversationMessage,
  SilanMatter,
  SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMatterChange } from "@t3tools/contracts/silan/protocol";
import { T, useGT } from "gt-react";
import { useId, useRef, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { SilanEmptyIllustration } from "../../silan/silanEmptyIllustration";
import { silan } from "../../state/silan";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { SilanPaper, SilanPaperCallout, SilanPaperCard } from "./SilanPaper";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";

interface Props {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
}

type Transition = Extract<
  SilanMatterChange,
  { action: "confirm" | "pause" | "complete" | "abandon" | "reopen" }
>["action"];
const actionsByStatus = {
  candidate: ["confirm", "abandon"],
  active: ["pause", "complete", "abandon"],
  paused: ["reopen", "complete", "abandon"],
  completed: ["reopen", "abandon"],
  abandoned: ["reopen"],
} as const satisfies Record<SilanMatter["status"], ReadonlyArray<Transition>>;

type Draft = {
  readonly previous: SilanMatter | null;
  readonly title: string;
  readonly summary: string;
  readonly openQuestion: string;
  readonly sourceMessageId: SilanMessageId | null;
};

export function MattersPanel({
  onClose,
  ...props
}: Props & {
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <SilanWorkspacePanel title={gt("Ongoing matters")} onClose={onClose}>
      <MatterEntries {...props} />
    </SilanWorkspacePanel>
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
  const query = useEnvironmentQuery(silan.mattersAtom(environmentId, before));
  const canEdit = useAtomValue(silan.mutateMatter.permissionAtom(environmentId));
  const mutate = useAtomCommand(silan.mutateMatter, { reportFailure: false });
  const sources = messages
    .filter(({ lifecycle }) => lifecycle === "active")
    .map(({ id, content }) => ({
      value: id,
      label: content.length > 90 ? content.slice(0, 90) + "…" : content,
    }));
  const labels = {
    confirm: gt("Confirm"),
    pause: gt("Pause", { $context: "silan matter pause" }),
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

  function edit(previous: SilanMatter | null) {
    setFailed(false);
    setDraft({
      previous,
      title: previous?.title ?? "",
      summary: previous?.summary ?? "",
      openQuestion: previous?.openQuestion ?? "",
      sourceMessageId: null,
    });
  }

  async function submit(change: SilanMatterChange) {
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
      <SilanPaper width="panel" className="space-y-4">
        {canEdit && conversationId && sources.length > 0 && !draft ? (
          <Button size="sm" variant="outline" disabled={submitting} onClick={() => edit(null)}>
            <T>Keep a matter</T>
          </Button>
        ) : null}
        {failed ? (
          <SilanPaperCallout tone="danger" role="alert">
            <T>Could not save the matter.</T>
          </SilanPaperCallout>
        ) : null}
        {query.error ? (
          <SilanPaperCallout
            tone="danger"
            actions={
              <Button size="xs" variant="ghost" onClick={query.refresh}>
                <T>Try again</T>
              </Button>
            }
          >
            <T>Could not load ongoing matters.</T>
          </SilanPaperCallout>
        ) : query.data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading…</T>
          </p>
        ) : query.data.entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <SilanEmptyIllustration id="inbox-clear" maxWidthPx={164} />
            <p className="text-sm text-muted-foreground">
              <T>No ongoing matters yet.</T>
            </p>
          </div>
        ) : null}
        {query.data?.entries.map((matter) => (
          <SilanPaperCard
            key={matter.id}
            as="section"
            compact
            variant={matter.status === "candidate" ? "ask" : "mist"}
            className="space-y-2.5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <h3 className="text-base leading-7 font-medium wrap-break-word text-foreground">
                {matter.title}
              </h3>
              <span className="text-xs leading-4 text-muted-foreground">
                {statuses[matter.status]}
              </span>
            </div>
            <p
              data-silan-paper-prose=""
              className="whitespace-pre-wrap wrap-break-word text-foreground"
            >
              {matter.summary}
            </p>
            {matter.openQuestion ? (
              <SilanPaperCard variant="paper" compact className="text-sm leading-5.5">
                <p className="whitespace-pre-wrap wrap-break-word text-muted-foreground">
                  {matter.openQuestion}
                </p>
              </SilanPaperCard>
            ) : null}
            {canEdit && !draft ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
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
                {(matter.status === "abandoned" && matter.adopted === false
                  ? (["confirm"] as const)
                  : actionsByStatus[matter.status]
                ).map((action) => (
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
          </SilanPaperCard>
        ))}
        {draft && canEdit ? (
          <SilanPaperCard variant="paper" compact>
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
          </SilanPaperCard>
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
      </SilanPaper>
    </ScrollArea>
  );
}
