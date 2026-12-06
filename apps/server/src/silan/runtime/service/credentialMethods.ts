import {
  CommandId,
  type AuthSessionId,
  type IsoDateTime,
  type SecretRequestAnswerInput,
} from "@t3tools/contracts";
import {
  SilanCredentialError,
  SilanCredentialRequestId,
  type SilanAnswerCredentialRequestInput,
  type SilanAnswerCredentialRequestOutcome,
  type SilanCreateCredentialInput,
  type SilanCredentialEnvVarName,
  type SilanCredentialId,
  type SilanCredentialRequestRecord,
  type SilanCredentialRequestSaveMode,
  type SilanCredentialRequestScope,
  type SilanCredentialServiceKind,
  type SilanCredentialSummary,
  type SilanListCredentialAuditInput,
  type SilanListCredentialRequestsInput,
  type SilanListCredentialsInput,
  type SilanRevokeCredentialInput,
  type SilanRotateCredentialInput,
  type SilanUpdateCredentialScopeInput,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanPrincipalId,
  type SilanConversationId,
  type SilanRunId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type { SilanCredentialContinuationItem } from "../../foundation/SilanRunStore.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { NoteRun, SilanServiceContext } from "./shared.ts";

export function makeCredentialMethods(
  ctx: SilanServiceContext,
  publishWorkChange: (work: SilanWork, sequence: number) => Effect.Effect<void>,
) {
  const {
    store,
    bots,
    delegation,
    runs,
    outbox,
    actions,
    credentials,
    execution,
    digest,
    encoder,
    gate,
    publishLiveEvent,
    authorizeNoteRun,
  } = ctx;

  const publishCredentialRequestUpdated = Effect.fn("SilanService.publishCredentialRequestUpdated")(
    function* (owner: SilanStore.SilanOwner, request: SilanCredentialRequestRecord) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "credentialRequestUpdated",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        request,
      });
    },
  );

  const publishCredentialsChanged = Effect.fn("SilanService.publishCredentialsChanged")(function* (
    owner: SilanStore.SilanOwner,
    change?: {
      readonly credentialId?: SilanCredentialId | undefined;
      readonly action?: "created" | "updated" | "rotated" | "revoked" | "purged" | undefined;
    },
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const sequence = yield* store
      .nextScopeEventSequence(owner, now)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    yield* publishLiveEvent({
      type: "credentialsChanged",
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      sequence,
      ...(change?.credentialId === undefined ? {} : { credentialId: change.credentialId }),
      ...(change?.action === undefined ? {} : { action: change.action }),
    });
  });

  const buildContinuationItem = (
    request: SilanCredentialRequestRecord,
    outcome: SilanAnswerCredentialRequestOutcome,
    credential?: SilanCredentialSummary,
  ): SilanCredentialContinuationItem => ({
    requestId: request.id,
    label: request.label,
    status: outcome,
    ...(outcome === "answered" && credential !== undefined
      ? {
          credential: {
            credentialId: credential.id,
            name: credential.name,
            slug: credential.slug,
            serviceKind: credential.serviceKind,
            envVarName: credential.envVarName,
            scope: credential.spaceId === null ? "global" : "space",
            spaceId: credential.spaceId,
            previewHint: credential.previewHint,
            saveMode: request.saveMode,
          },
        }
      : {}),
  });

  const scheduleCredentialContinuation = Effect.fn("SilanService.scheduleCredentialContinuation")(
    function* (
      owner: SilanStore.SilanOwner,
      conversationId: SilanConversationId,
      runId: SilanRunId,
      items: ReadonlyArray<SilanCredentialContinuationItem>,
      sessionId?: AuthSessionId,
    ) {
      if (items.length === 0) return undefined;
      const scope = {
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        conversationId,
      };
      const continued = yield* outbox
        .transaction(
          Effect.gen(function* () {
            if (yield* runs.active(scope)) return undefined;
            const epoch = yield* store.readEpoch(owner);
            yield* outbox.retireRun(runId);
            const requeued = yield* runs.requeueForCredentialResult(
              scope,
              runId,
              sessionId,
              epoch,
              items,
            );
            if (!requeued) return undefined;
            yield* credentials
              .markContinuationsDispatched(
                owner,
                items.map((item) => item.requestId),
              )
              .pipe(Effect.orDie);
            yield* outbox.enqueue("foreground", requeued.runId, requeued.runId);
            return requeued.runId;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (continued !== undefined) {
        yield* runs.publish(conversationId);
        yield* outbox.wake("foreground");
      }
      return continued;
    },
  );

  const expirePendingCredentialRequestsUnlocked = Effect.fn(
    "SilanService.expirePendingCredentialRequestsUnlocked",
  )(function* (owner: SilanStore.SilanOwner, cutoff?: IsoDateTime) {
    const expired = yield* credentials.expirePendingRequests(owner, cutoff);
    const resumedRunIds: SilanRunId[] = [];
    for (const request of expired) {
      yield* publishCredentialRequestUpdated(owner, request);
      if (request.autoContinue && request.conversationId !== null && request.runId !== null) {
        const resumed = yield* scheduleCredentialContinuation(
          owner,
          request.conversationId,
          request.runId,
          [buildContinuationItem(request, "expired")],
        );
        if (resumed !== undefined) resumedRunIds.push(resumed);
      }
    }
    return { expired, resumedRunIds };
  });

  const recoverWork = Effect.all([
    delegation?.recover(publishWorkChange, publishLiveEvent) ?? Effect.void,
    bots.recover(publishLiveEvent),
    credentials.expireAllPendingRequests().pipe(
      Effect.flatMap((expired) =>
        Effect.forEach(expired, (request) =>
          publishCredentialRequestUpdated(
            {
              environmentId: request.environmentId,
              ownerScope: request.ownerScope,
              principalId: SilanPrincipalId.make(request.ownerScope),
            },
            request,
          ),
        ),
      ),
      Effect.ignore,
    ),
  ]).pipe(Effect.asVoid);

  const listCredentials = Effect.fn("SilanService.listCredentials")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListCredentialsInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    return yield* credentials.list(owner, input);
  });
  const listCredentialAudit = Effect.fn("SilanService.listCredentialAudit")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListCredentialAuditInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const entries = yield* credentials.listAudit(owner, input);
    return { entries };
  });
  const createCredential = Effect.fn("SilanService.createCredential")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanCreateCredentialInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.create(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credential.id,
      action: "created",
    });
    return result;
  });
  const rotateCredential = Effect.fn("SilanService.rotateCredential")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRotateCredentialInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.rotate(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credential.id,
      action: "rotated",
    });
    return result;
  });
  const updateCredentialScope = Effect.fn("SilanService.updateCredentialScope")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanUpdateCredentialScopeInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.updateScope(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credential.id,
      action: "updated",
    });
    return result;
  });
  const revokeCredential = Effect.fn("SilanService.revokeCredential")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRevokeCredentialInput,
  ) {
    const owner = yield* actions.authorizeClient(caller);
    const result = yield* credentials.revoke(owner, input);
    yield* publishCredentialsChanged(owner, {
      credentialId: result.credentialId,
      action: result.purged ? "purged" : "revoked",
    });
    return result;
  });
  const listCredentialRequests = Effect.fn("SilanService.listCredentialRequests")(
    function* (caller: SilanStore.SilanCaller, input: SilanListCredentialRequestsInput) {
      const owner = yield* actions.authorizeClient(caller);
      yield* expirePendingCredentialRequestsUnlocked(owner);
      const requests = yield* credentials.listCredentialRequests(owner, input);
      return { requests };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const answerCredentialRequest = Effect.fn("SilanService.answerCredentialRequest")(
    function* (caller: SilanStore.SilanCaller, input: SilanAnswerCredentialRequestInput) {
      const owner = yield* actions.authorizeClient(caller);
      const answerBotSecret = (answerInput: SecretRequestAnswerInput) => {
        if (!execution?.answerSecretRequest) {
          return Effect.fail(new SilanCredentialError({ reason: "secretUnavailable" }));
        }
        return execution
          .answerSecretRequest(answerInput)
          .pipe(Effect.mapError(() => new SilanCredentialError({ reason: "secretUnavailable" })));
      };
      const resolved = yield* credentials.resolveCredentialRequest(owner, input, {
        answerBotSecret,
      });
      if (resolved.transitioned) {
        yield* publishCredentialRequestUpdated(owner, resolved.request);
        if (
          resolved.credential !== undefined &&
          (input.reply.action === "saveNew" || input.reply.action === "externalRef")
        ) {
          yield* publishCredentialsChanged(owner, {
            credentialId: resolved.credential.id,
            action: "created",
          });
        }
      }
      let resumedRunId: SilanRunId | undefined;
      if (
        resolved.transitioned &&
        resolved.request.autoContinue &&
        resolved.request.conversationId !== null &&
        resolved.request.runId !== null
      ) {
        resumedRunId = yield* scheduleCredentialContinuation(
          owner,
          resolved.request.conversationId,
          resolved.request.runId,
          [buildContinuationItem(resolved.request, resolved.outcome, resolved.credential)],
          caller?.sessionId,
        );
      }
      return {
        request: resolved.request,
        outcome: resolved.outcome,
        ...(resolved.credential === undefined ? {} : { credential: resolved.credential }),
        ...(resumedRunId === undefined ? {} : { resumedRunId }),
      };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const reissueCredentialRequest = Effect.fn("SilanService.reissueCredentialRequest")(
    function* (caller: SilanStore.SilanCaller, requestId: SilanCredentialRequestId) {
      const owner = yield* actions.authorizeClient(caller);
      const created = yield* credentials.reissueDeclinedRequest(owner, requestId);
      if (!created.deduplicated) {
        yield* publishCredentialRequestUpdated(owner, created.request);
      }
      return created;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const expirePendingCredentialRequests = Effect.fn("SilanService.expirePendingCredentialRequests")(
    function* (caller: SilanStore.SilanCaller, cutoff?: IsoDateTime) {
      const owner = yield* actions.authorizeClient(caller);
      return yield* expirePendingCredentialRequestsUnlocked(owner, cutoff);
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const listRunCredentials = Effect.fn("SilanService.listRunCredentials")(function* (
    job: SilanJob,
    run: NoteRun,
    spaceId: SilanSpaceId | null,
    filter?: {
      readonly serviceKind?: SilanCredentialServiceKind | undefined;
      readonly scope?: "eligible" | "space" | "global" | undefined;
    },
  ) {
    const owner = yield* authorizeNoteRun(job, run);
    const scopeMode = filter?.scope ?? (spaceId === null ? "global" : "eligible");
    const listed = yield* credentials.list(owner, {
      spaceId,
      scopeMode,
      ...(filter?.serviceKind === undefined ? {} : { serviceKind: filter.serviceKind }),
      includeRevoked: false,
    });
    return listed.credentials;
  });
  const requestRunCredential = Effect.fn("SilanService.requestRunCredential")(
    function* (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly label: string;
        readonly reason: string;
        readonly serviceKind?: SilanCredentialServiceKind | undefined;
        readonly suggestedName?: string | undefined;
        readonly suggestedEnvVar?: SilanCredentialEnvVarName | undefined;
        readonly scope: SilanCredentialRequestScope;
        readonly saveMode?: SilanCredentialRequestSaveMode | undefined;
        readonly url?: string | undefined;
      },
    ) {
      const owner = yield* authorizeNoteRun(job, run);
      const conversation = yield* store
        .readConversation(owner, run.conversationId)
        .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
      const hashHex = yield* digest.digestHex(
        Digest.sha256,
        encoder.encode(`silan-cred-req:${commandId}`),
      );
      const requestId = SilanCredentialRequestId.make(`req_${hashHex.slice(0, 20)}`);
      const created = yield* credentials.createCredentialRequest(owner, {
        requestId,
        conversationId: run.conversationId,
        runId: run.id,
        spaceId: conversation.spaceId ?? null,
        label: input.label,
        reason: input.reason,
        ...(input.serviceKind === undefined ? {} : { serviceKind: input.serviceKind }),
        ...(input.suggestedName === undefined ? {} : { suggestedName: input.suggestedName }),
        ...(input.suggestedEnvVar === undefined ? {} : { suggestedEnvVar: input.suggestedEnvVar }),
        suggestedScope: input.scope,
        ...(input.saveMode === undefined ? {} : { saveMode: input.saveMode }),
        ...(input.url === undefined ? {} : { url: input.url }),
        autoContinue: true,
      });
      if (!created.deduplicated) {
        yield* publishCredentialRequestUpdated(owner, created.request);
      }
      return created;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );
  const dispatchPendingCredentialContinuation = Effect.fn(
    "SilanService.dispatchPendingCredentialContinuation",
  )(
    function* (run: {
      readonly id: SilanRunId;
      readonly conversationId: SilanConversationId;
      readonly sessionId: AuthSessionId;
    }) {
      const owner = yield* store.resolveRunOwner(run.sessionId).pipe(Effect.option);
      if (Option.isNone(owner)) return false;
      const pending = yield* credentials
        .listPendingContinuationsForRun(owner.value, run.id)
        .pipe(Effect.orElseSucceed(() => []));
      if (pending.length === 0) return false;
      const items = pending.map(({ request, outcome, credential }) =>
        buildContinuationItem(request, outcome, credential),
      );
      const resumed = yield* scheduleCredentialContinuation(
        owner.value,
        run.conversationId,
        run.id,
        items,
        run.sessionId,
      );
      return resumed !== undefined;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  return {
    recoverWork,
    listCredentials,
    listCredentialAudit,
    createCredential,
    rotateCredential,
    updateCredentialScope,
    revokeCredential,
    listCredentialRequests,
    answerCredentialRequest,
    reissueCredentialRequest,
    expirePendingCredentialRequests,
    listRunCredentials,
    requestRunCredential,
    dispatchPendingCredentialContinuation,
  };
}
