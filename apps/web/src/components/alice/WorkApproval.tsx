import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { AliceConversationId } from "@t3tools/contracts/alice/domain";
import type { AliceWork } from "@t3tools/contracts/alice/work";
import { T, useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { randomUUID } from "../../lib/utils";
import { alice } from "../../state/alice";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

export function WorkApprovals({
  environmentId,
  conversationId,
  followEnd,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: AliceConversationId;
  readonly followEnd: () => void;
}) {
  const supported = useAtomValue(alice.workCapability(environmentId));
  const query = useEnvironmentQuery(
    supported ? alice.workAtom(environmentId, conversationId) : null,
  );
  const newest = query.data?.works[0]?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a new Work card when the conversation is already at the bottom
  useLayoutEffect(followEnd, [newest, followEnd]);

  if (query.error) {
    return (
      <div className="flex items-center gap-2 text-sm" role="status">
        <T>Could not load work proposals.</T>
        <Button size="sm" variant="ghost" onClick={query.refresh}>
          <T>Try again</T>
        </Button>
      </div>
    );
  }
  return query.data?.works.map((work) => (
    <WorkApproval key={work.id} environmentId={environmentId} work={work} refresh={query.refresh} />
  ));
}

function WorkApproval({
  environmentId,
  work,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: AliceWork;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const canApprove = useAtomValue(alice.approveWork.permissionAtom(environmentId));
  const canRevoke = useAtomValue(alice.revokeWork.permissionAtom(environmentId));
  const approve = useAtomCommand(alice.approveWork, { reportFailure: false });
  const revoke = useAtomCommand(alice.revokeWork, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);
  const lastCommand = useRef<{ revision: number; approving: boolean; id: CommandId } | null>(null);
  const active = work.status === "proposed" || work.status === "approved";
  const expiresAt = Date.parse(work.expiresAt);
  const expired = useDeadlinePassed(active ? expiresAt : null);
  const status = expired ? "expired" : work.status;
  const label = {
    proposed: gt("Approval needed"),
    approved: gt("Approved"),
    revoked: gt("Revoked"),
    expired: gt("Expired"),
    completed: gt("Completed"),
  }[status];
  const scope = work.categories
    .map((category) => (category === "read" ? gt("Read files") : gt("Write files")))
    .join(" · ");

  async function decide(approving: boolean) {
    if (pending || expired || (approving ? !canApprove : !canRevoke)) return;
    if (
      lastCommand.current?.revision !== work.revision ||
      lastCommand.current.approving !== approving
    ) {
      lastCommand.current = {
        revision: work.revision,
        approving,
        id: CommandId.make(randomUUID()),
      };
    }
    setPending(true);
    setFailure(false);
    const result = await (approving ? approve : revoke)({
      environmentId,
      input: {
        conversationId: work.conversationId,
        workId: work.id,
        expectedRevision: work.revision,
        commandId: lastCommand.current.id,
      },
    });
    setFailure(result._tag === "Failure");
    refresh();
    setPending(false);
  }

  return (
    <article className="min-w-0 space-y-2 rounded-lg border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="font-medium wrap-anywhere">{work.title}</h3>
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      <p className="whitespace-pre-wrap wrap-anywhere">{work.goal}</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <dt>
          <T>Scope</T>
        </dt>
        <dd>{scope}</dd>
        <dt>
          <T>Attempt limit</T>
        </dt>
        <dd>{work.budget}</dd>
        <dt>
          <T>Expires</T>
        </dt>
        <dd>
          <time dateTime={work.expiresAt}>{new Date(expiresAt).toLocaleString()}</time>
        </dd>
        <dt>
          <T>Sandbox folder</T>
        </dt>
        <dd className="wrap-anywhere">
          {work.resource.directory === "alice/work" ? (
            <T>Alice work folder in T3 home</T>
          ) : (
            work.resource.directory
          )}
        </dd>
        {work.inputs.length > 0 ? (
          <>
            <dt>
              <T>Read-only inputs</T>
            </dt>
            <dd className="wrap-anywhere">{work.inputs.map(({ name }) => name).join(", ")}</dd>
          </>
        ) : null}
      </dl>
      {failure ? (
        <p role="alert">
          <T>Could not update work approval.</T>
        </p>
      ) : null}
      {(status === "proposed" && (canApprove || canRevoke)) ||
      (status === "approved" && canRevoke) ? (
        <div className="flex gap-2">
          {status === "proposed" && canApprove ? (
            <Button size="sm" disabled={pending} onClick={() => void decide(true)}>
              <T>Approve</T>
            </Button>
          ) : null}
          {canRevoke ? (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => void decide(false)}
            >
              {status === "proposed" ? <T>Deny</T> : <T>Revoke</T>}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
