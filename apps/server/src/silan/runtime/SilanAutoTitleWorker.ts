import {
  SilanConversationTitle,
  type SilanConversationId,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import {
  formatThreadTitleContext,
  type ThreadTitleMessage,
} from "@t3tools/provider-core/server/threadTitleContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import type { SilanOutbox } from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { SilanStore } from "../foundation/SilanStore.ts";
import type { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { generateSilanThreadTitle, resolveAutoTitleReasoningEffort } from "./SilanAutoTitle.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type * as SilanService from "./SilanService.ts";

export const MAX_PENDING_TITLES = 256;
const isSilanConversationTitle = Schema.is(SilanConversationTitle);

export interface AutoTitleWorkerDeps {
  readonly outbox: SilanOutbox["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly store: SilanStore["Service"];
  readonly model: SilanModelDriver["Service"];
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly pendingTitles: Map<SilanConversationId, SilanRunId>;
}

export function createAutoTitleWorker(deps: AutoTitleWorkerDeps) {
  const { outbox, runs, store, model, control, service, pendingTitles } = deps;

  const autoTitle = Effect.fn("SilanRuntime.autoTitle")(function* (runId: SilanRunId) {
    const run = yield* runs.get(runId);
    if (!run || run.status !== "completed") return;
    const preparation = yield* outbox
      .transaction(
        Effect.gen(function* () {
          const owner = yield* control.authorizeRun(run);
          if (!(yield* store.shouldAutoTitle(run))) return undefined;
          const conversation = yield* store.readConversation(owner, run.conversationId);
          const runInput = yield* store.readRunInput(run, run.inputMessageId);
          if (!runInput) return undefined;
          const steeredRuns = yield* runs.steering(run.id, "completed");
          const steeringInputs = [];
          for (const item of steeredRuns) {
            const steeredInput = yield* store.readRunInput(run, item.inputMessageId);
            if (steeredInput) steeringInputs.push(steeredInput);
          }
          const spaceTitle = conversation.spaceId
            ? yield* store.readSpaceTitle(owner, conversation.spaceId)
            : undefined;
          return { runInput, steeringInputs, spaceTitle };
        }),
      )
      .pipe(
        Effect.catchTags({
          SilanAccessDeniedError: () => Effect.undefined,
          SilanConversationNotFoundError: () => Effect.undefined,
          SqlError: Effect.die,
        }),
      );
    if (!preparation) return;
    const messages: ThreadTitleMessage[] = [
      {
        role: "user",
        text: preparation.runInput.input,
        ...(preparation.runInput.attachments
          ? { attachments: preparation.runInput.attachments }
          : {}),
      },
      ...preparation.steeringInputs.map((item) => ({
        role: "user" as const,
        text: item.input,
        ...(item.attachments ? { attachments: item.attachments } : {}),
      })),
      ...(run.text.trim() ? [{ role: "assistant" as const, text: run.text }] : []),
    ];
    const titleContext = formatThreadTitleContext(messages);
    if (titleContext.message.length === 0 && titleContext.attachments.length === 0) return;
    const binding = yield* model.binding;
    const resolvedModel = run.model ?? run.requestedModel ?? binding.selection.model;
    const generated = yield* generateSilanThreadTitle({
      binding,
      model: resolvedModel,
      reasoningEffort: resolveAutoTitleReasoningEffort(run.requestedReasoningEffort),
      input: {
        cwd: "",
        message: titleContext.message,
        attachments: titleContext.attachments,
        ...(preparation.spaceTitle === undefined ? {} : { projectTitle: preparation.spaceTitle }),
        modelSelection: {
          ...binding.selection,
          model: resolvedModel,
        },
      },
    });
    const title = generated.title.trim();
    if (!title || title === "New thread" || !isSilanConversationTitle(title)) return;
    yield* service.setAutoConversationTitle(run, title);
  });

  const executeAutoTitle = Effect.fn("SilanRuntime.executeAutoTitle")(() =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const next = pendingTitles.entries().next().value;
        if (!next) return false;
        const [conversationId, runId] = next;
        pendingTitles.delete(conversationId);
        const exit = yield* restore(autoTitle(runId)).pipe(Effect.exit);
        if (Exit.isFailure(exit)) {
          if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.interrupt;
          yield* Effect.logWarning("Silan auto-title job failed", {
            runId,
            conversationId,
            cause: Cause.squash(exit.cause),
          });
        }
        return true;
      }),
    ),
  );

  return { autoTitle, executeAutoTitle };
}
