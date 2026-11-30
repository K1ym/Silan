import { SilanModelError, type SilanModelRequest } from "@t3tools/contracts/silan/protocol";
import {
  SilanNoteError,
  type SilanNoteRewriteError,
  type SilanRewriteNoteSelectionInput,
  type SilanRewriteNoteSelectionResult,
} from "@t3tools/contracts/silan/notes";
import type { SilanCaller } from "../foundation/stores/shared.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as SilanStore from "../foundation/SilanStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import * as SilanNotes from "./SilanNotes.ts";

const PRESET_DIRECTIONS = {
  tighten:
    "Tighten the passage: remove filler, hedges and redundancy while keeping the meaning and the order of key points.",
  tone: "Adjust the tone to be calm and factual: no exclamation marks, no embellishment, no filler.",
  custom: "Follow the user's rewrite instruction as closely as the passage allows.",
} as const;

/** The model's answer read back: its own words only, no greeting, no quoting of
 *  the source, and no Markdown code fence around the passage. */
function cleanRewriteOutput(text: string): string {
  let cleaned = text.trim();
  const fenced = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```\s*$/u.exec(cleaned);
  if (fenced) cleaned = fenced[1]!.trim();
  return cleaned;
}

export class SilanNoteRewrite extends Context.Service<
  SilanNoteRewrite,
  {
    readonly rewriteSelection: (
      caller: SilanCaller,
      input: SilanRewriteNoteSelectionInput,
    ) => Effect.Effect<SilanRewriteNoteSelectionResult, SilanNoteRewriteError>;
  }
>()("t3/silan/workspace/SilanNoteRewrite") {}

const make = Effect.gen(function* () {
  const store = yield* SilanStore.SilanStore;
  const notes = yield* SilanNotes.SilanNotes;
  const model = yield* SilanModelDriver;

  const rewriteSelection = Effect.fn("SilanNoteRewrite.rewriteSelection")(function* (
    caller: SilanCaller,
    input: SilanRewriteNoteSelectionInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    const object = yield* notes.readObject(owner, input.objectId);
    if (object.readOnly) {
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "readOnly" });
    }

    const binding = yield* model.binding;
    const instruction = input.instruction?.trim();
    const direction = PRESET_DIRECTIONS[input.preset];
    const request: SilanModelRequest = {
      selection: binding.selection,
      temperature: 0.3,
      messages: [
        {
          role: "system",
          content: [
            "You rewrite a passage the user selected in their note.",
            direction,
            ...(instruction ? [`The user also asked: ${instruction}`] : []),
            "Keep the passage's language.",
            "Reply with only the rewritten passage: no preamble, no quotation of the source, no Markdown code fence.",
          ].join("\n"),
        },
        { role: "user", content: input.selection },
      ],
    };

    const output = yield* Stream.runFold(
      binding.stream(request),
      () => "",
      (text, event) => (event.type === "textDelta" ? text + event.text : text),
    );
    const cleaned = cleanRewriteOutput(output);
    if (!cleaned) {
      return yield* new SilanModelError({ reason: "prematureEof" });
    }
    return { text: cleaned };
  });

  return SilanNoteRewrite.of({ rewriteSelection });
});

export const layer = Layer.effect(SilanNoteRewrite, make);
