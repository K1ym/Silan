import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { workingRuleParts } from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryEntry,
  SilanMemoryEntryChange,
  SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { SilanEmptyIllustration } from "../../silan/silanEmptyIllustration";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  SilanPaper,
  SilanPaperCallout,
  SilanPaperCard,
  SilanPaperQuote,
  SilanPaperSection,
} from "./SilanPaper";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";

interface UnderstandingPanelProps {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly conversationSpaceId: SilanSpaceId | null;
  readonly editable: boolean;
}

interface UnderstandingDraft {
  readonly previous: SilanMemoryEntry | null;
  readonly text: string;
  readonly scope: "conversation" | "owner";
}

export function UnderstandingPanel({
  onClose,
  ...props
}: UnderstandingPanelProps & {
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <SilanWorkspacePanel title={gt("Current understanding")} onClose={onClose}>
      <UnderstandingEntries {...props} />
    </SilanWorkspacePanel>
  );
}

function UnderstandingEntries({
  environmentId,
  conversationId,
  conversationSpaceId,
  editable,
}: UnderstandingPanelProps) {
  const gt = useGT();
  const [before, setBefore] = useState<number | null>(null);
  const query = useEnvironmentQuery(
    silan.memoryEntriesAtom(environmentId, {
      kinds: ["preference", "workingRule"],
      includeSuppressed: true,
      limit: 50,
      ...(before === null ? {} : { before }),
    }),
  );
  const permitted = useAtomValue(silan.mutateMemoryEntry.permissionAtom(environmentId));
  const mutate = useAtomCommand(silan.mutateMemoryEntry, { reportFailure: false });
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [draft, setDraft] = useState<UnderstandingDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastCommand = useRef<{ key: string; id: CommandId } | null>(null);
  const canEdit = editable && permitted;
  const scopes = {
    conversation: gt("This conversation"),
    owner: gt("All Silan conversations"),
  };
  const origins: Record<SilanMemoryEntry["origin"], string> = {
    userStated: gt("Stated by you"),
    silanInferred: gt("Inferred by Silan"),
    thirdPartyClaim: gt("Third-party claim"),
    botObserved: gt("Inferred by Silan"),
    consolidated: gt("Inferred by Silan"),
  };
  const statuses = {
    active: gt("Active"),
    candidate: gt("Candidate"),
    superseded: gt("Superseded"),
    retracted: gt("Retracted"),
    paused: gt("Paused"),
  };

  async function submit(change: SilanMemoryEntryChange) {
    if (!canEdit || submitting) return;
    const key = JSON.stringify(change);
    if (lastCommand.current?.key !== key) {
      lastCommand.current = { key, id: CommandId.make(randomUUID()) };
    }
    setSubmitting(true);
    setFailed(false);
    const result = await mutate({
      environmentId,
      input: { commandId: lastCommand.current.id, change },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      setFailed(true);
      query.refresh();
      return;
    }
    lastCommand.current = null;
    setDraft(null);
    setBefore(null);
    if (before === null) query.refresh();
  }

  function edit(previous: SilanMemoryEntry | null) {
    setFailed(false);
    setDraft({
      previous,
      text: previous?.body ?? "",
      scope: previous?.scope.kind === "conversation" ? "conversation" : "owner",
    });
  }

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

  const visibleEntries = (query.data?.entries ?? []).filter((entry) => {
    switch (entry.scope.kind) {
      case "global":
        return true;
      case "space":
        return conversationSpaceId !== null && entry.scope.spaceId === conversationSpaceId;
      case "conversation":
        return entry.scope.conversationId === conversationId;
      case "bot":
      case "botInSpace":
        return false;
    }
  });

  const blockedSuppressions = (query.data?.suppressions ?? []).filter(
    (suppression): suppression is SilanMemorySuppression =>
      suppression.mode === "block" &&
      (suppression.scopeKind === "global" ||
        (suppression.scopeKind === "space" &&
          conversationSpaceId !== null &&
          suppression.scopeId === conversationSpaceId) ||
        (suppression.scopeKind === "conversation" && suppression.scopeId === conversationId)),
  );

  const blockedKeys = new Set(
    blockedSuppressions.map((s) => `${s.scopeKind}:${s.scopeId}:${s.ruleKey}`),
  );

  const entryBlockKey = (entry: SilanMemoryEntry): string | null => {
    const key = entry.ruleKey ?? entry.inferenceCategory;
    if (!key) return null;
    switch (entry.scope.kind) {
      case "global":
        return `global::${key}`;
      case "space":
        return `space:${entry.scope.spaceId}:${key}`;
      case "conversation":
        return `conversation:${entry.scope.conversationId}:${key}`;
      case "bot":
      case "botInSpace":
        return null;
    }
  };

  const sections: {
    key: string;
    title: string | null;
    entries: SilanMemoryEntry[];
  }[] = [
    { key: "working", title: gt("Working defaults"), entries: [] },
    { key: "review", title: gt("Needs your review"), entries: [] },
    { key: "understanding", title: null, entries: [] },
  ];
  const [working, review, understanding] = sections;
  for (const entry of visibleEntries) {
    const bKey = entryBlockKey(entry);
    if (entry.status === "retracted" && bKey !== null && blockedKeys.has(bKey)) {
      continue;
    }
    const entrySection = entry.ruleKey
      ? working
      : entry.status === "candidate"
        ? review
        : understanding;
    entrySection?.entries.push(entry);
  }
  const hasAnyRows = visibleEntries.length > 0 || blockedSuppressions.length > 0;
  const [renderedAtMs] = useState(() => Date.now());

  return (
    <ScrollArea className="min-h-0 flex-1">
      <SilanPaper width="panel" className="space-y-6">
        {canEdit && draft === null ? (
          <Button size="sm" variant="outline" disabled={submitting} onClick={() => edit(null)}>
            <T>Record understanding</T>
          </Button>
        ) : null}
        {canEdit && draft ? (
          <SilanPaperCard variant="paper" compact>
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = draft.text.trim();
                if (!trimmed) return;
                void submit(
                  draft.previous
                    ? {
                        action: "revise",
                        memoryId: draft.previous.id,
                        expectedRevision: draft.previous.revision,
                        body: trimmed,
                      }
                    : {
                        action: "record",
                        scope:
                          draft.scope === "owner"
                            ? { kind: "global" }
                            : {
                                kind: "conversation",
                                conversationId,
                                ...(conversationSpaceId ? { spaceId: conversationSpaceId } : {}),
                              },
                        kind: "preference",
                        body: trimmed,
                      },
                );
              }}
            >
              <label className="flex flex-col gap-1.5 text-sm">
                <T>Understanding</T>
                <Textarea
                  value={draft.text}
                  required
                  maxLength={400}
                  disabled={submitting}
                  onChange={(event) => setDraft({ ...draft, text: event.target.value })}
                />
              </label>
              {draft.previous === null ? (
                <Select
                  items={Object.entries(scopes).map(([value, label]) => ({ value, label }))}
                  value={draft.scope}
                  disabled={submitting}
                  onValueChange={(scope) => {
                    if (scope === "conversation" || scope === "owner")
                      setDraft({ ...draft, scope });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Applies to")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="conversation">{scopes.conversation}</SelectItem>
                    <SelectItem value="owner">{scopes.owner}</SelectItem>
                  </SelectPopup>
                </Select>
              ) : null}
              <div className="flex gap-2">
                <Button size="sm" type="submit" disabled={submitting || !draft.text.trim()}>
                  <T>Save</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={submitting}
                  onClick={() => setDraft(null)}
                >
                  <T>Cancel</T>
                </Button>
              </div>
            </form>
          </SilanPaperCard>
        ) : null}
        {failed ? (
          <SilanPaperCallout tone="danger" role="alert">
            <T>Could not update understanding.</T>
          </SilanPaperCallout>
        ) : null}
        {query.error ? (
          <SilanPaperCallout
            tone="danger"
            actions={
              <Button size="xs" variant="outline" onClick={query.refresh}>
                <T>Could not load understandings. Try again</T>
              </Button>
            }
          >
            <T>Could not load understandings. Try again</T>
          </SilanPaperCallout>
        ) : query.data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading understandings…</T>
          </p>
        ) : !hasAnyRows ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <SilanEmptyIllustration id="no-memories" maxWidthPx={164} />
            <p className="text-sm text-muted-foreground">
              <T>No understandings on this page.</T>
            </p>
          </div>
        ) : null}
        {sections.map(({ key, title, entries }) =>
          entries.length ? (
            <SilanPaperSection
              key={key}
              compact
              headingLevel="h3"
              title={title}
              meta={title ? entries.length : undefined}
            >
              <ul className="space-y-3">
                {entries.map((entry) => {
                  const {
                    id,
                    revision,
                    body,
                    scope,
                    origin,
                    status,
                    confirmed,
                    expiresAt,
                    ruleKey,
                    ruleValue,
                    evidenceQuote,
                    createdAt,
                  } = entry;
                  const expired = expiresAt !== null && Date.parse(expiresAt) <= renderedAtMs;
                  const target = { memoryId: id, expectedRevision: revision };
                  const rule = ruleKey && ruleValue ? workingRuleParts(ruleKey) : undefined;
                  const actionsDisabled = submitting || draft !== null;
                  const canCorrect = status !== "superseded" && status !== "retracted";
                  const canAdopt =
                    status === "candidate" ||
                    (rule &&
                      status === "active" &&
                      !confirmed &&
                      origin === "silanInferred" &&
                      !expired);
                  const scopeLabel =
                    scope.kind === "conversation" ? scopes.conversation : scopes.owner;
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
                        {rule && ruleValue ? (
                          <>
                            {artifacts[rule.artifact]} · {dimensions[rule.dimension]} ·{" "}
                            {values[ruleValue]}
                          </>
                        ) : (
                          body
                        )}
                      </p>
                      <p className="text-xs leading-4 text-muted-foreground">
                        {scopeLabel} · {confirmed ? gt("Adopted by you") : origins[origin]} ·{" "}
                        {expired ? gt("Expired") : statuses[status]}
                      </p>
                      {expiresAt && !expired && status === "active" ? (
                        <p className="text-xs leading-4 text-muted-foreground">
                          <T>Expires</T>{" "}
                          <time dateTime={expiresAt}>
                            {formatDayAwareTimestamp(expiresAt, timestampFormat)}
                          </time>
                        </p>
                      ) : null}
                      {evidenceQuote ? (
                        <details className="text-xs text-muted-foreground">
                          <summary className="cursor-pointer select-none">
                            <T>Source message</T>
                          </summary>
                          <div className="mt-2 space-y-2">
                            <SilanPaperQuote
                              tone={origin === "thirdPartyClaim" ? "neutral" : "ochre"}
                              meta={
                                <time dateTime={createdAt}>
                                  {formatDayAwareTimestamp(createdAt, timestampFormat)}
                                </time>
                              }
                            >
                              {evidenceQuote}
                            </SilanPaperQuote>
                          </div>
                        </details>
                      ) : null}
                      {canEdit && canCorrect ? (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {canAdopt ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={actionsDisabled}
                              onClick={() => void submit({ action: "confirm", ...target })}
                            >
                              <T>Adopt</T>
                            </Button>
                          ) : null}
                          {!rule && status !== "candidate" ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={actionsDisabled}
                              onClick={() => edit(entry)}
                            >
                              <T>Revise</T>
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={actionsDisabled}
                            onClick={() => void submit({ action: "retract", ...target })}
                          >
                            <T>Retract</T>
                          </Button>
                          {rule || entry.inferenceCategory || status === "candidate" ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={actionsDisabled}
                              onClick={() => void submit({ action: "block", ...target })}
                            >
                              <T>Don’t infer this</T>
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </SilanPaperCard>
                  );
                })}
              </ul>
            </SilanPaperSection>
          ) : null,
        )}
        {blockedSuppressions.length > 0 ? (
          <SilanPaperSection
            compact
            headingLevel="h3"
            title={gt("Blocked inferences")}
            meta={blockedSuppressions.length}
          >
            <ul className="space-y-3">
              {blockedSuppressions.map((suppression) => {
                const rule = suppression.ruleKey.includes(".")
                  ? workingRuleParts(suppression.ruleKey as never)
                  : undefined;
                const scopeLabel =
                  suppression.scopeKind === "conversation" ? scopes.conversation : scopes.owner;
                return (
                  <SilanPaperCard
                    key={`${suppression.scopeKind}:${suppression.scopeId}:${suppression.ruleKey}`}
                    as="li"
                    compact
                    variant="mist"
                    className="space-y-2"
                  >
                    <p
                      data-silan-paper-prose=""
                      className="wrap-break-word whitespace-pre-wrap text-foreground"
                    >
                      {rule ? (
                        <>
                          {artifacts[rule.artifact]} · {dimensions[rule.dimension]}
                        </>
                      ) : (
                        suppression.ruleKey
                      )}
                    </p>
                    <p className="text-xs leading-4 text-muted-foreground">
                      {scopeLabel} · {gt("Blocked")}
                    </p>
                    {canEdit ? (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={submitting || draft !== null}
                          onClick={() =>
                            void submit({
                              action: "unblock",
                              scopeKind: suppression.scopeKind,
                              scopeId: suppression.scopeId,
                              ruleKey: suppression.ruleKey,
                            })
                          }
                        >
                          <T>Unblock</T>
                        </Button>
                      </div>
                    ) : null}
                  </SilanPaperCard>
                );
              })}
            </ul>
          </SilanPaperSection>
        ) : null}
        {before !== null || query.data?.nextCursor ? (
          <div className="flex justify-between gap-2">
            {before !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setBefore(null)}
              >
                <T>Newest</T>
              </Button>
            ) : null}
            {query.data?.nextCursor ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting}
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
