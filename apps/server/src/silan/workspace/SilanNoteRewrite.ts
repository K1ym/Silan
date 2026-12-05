import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  SilanMemoryEntryError,
  summarizeSilanMemoryBody,
} from "@t3tools/contracts/silan/memory";
import { SilanModelError, type SilanModelRequest } from "@t3tools/contracts/silan/protocol";
import {
  SilanNoteError,
  type SilanNoteRewriteError,
  type SilanRememberNoteSelectionError,
  type SilanRememberNoteSelectionInput,
  type SilanRememberNoteSelectionResult,
  type SilanRewriteNoteSelectionInput,
  type SilanRewriteNoteSelectionResult,
} from "@t3tools/contracts/silan/notes";
import type { SilanCaller } from "../foundation/stores/shared.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as SilanStore from "../foundation/SilanStore.ts";
import * as SilanMemoryStore from "../memory/SilanMemoryStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import * as SilanNotes from "./SilanNotes.ts";

const PRESET_DIRECTIONS = {
  tighten:
    "Tighten the passage: remove filler, hedges and redundancy while keeping the meaning and the order of key points.",
  tone: "Adjust the tone to be calm and factual: no exclamation marks, no embellishment, no filler.",
  custom: "Follow the user's rewrite instruction as closely as the passage allows.",
} as const;

const DistilledNoteMemory = Schema.Struct({
  kind: Schema.Literals(["fact", "preference"]),
  body: Schema.String,
});
const decodeDistilledNoteMemory = Schema.decodeUnknownOption(DistilledNoteMemory);

/** The model's answer read back: its own words only, no greeting, no quoting of
 *  the source, and no Markdown code fence around the passage. */
function cleanRewriteOutput(text: string): string {
  let cleaned = text.trim();
  const fenced = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```\s*$/u.exec(cleaned);
  if (fenced) cleaned = fenced[1]!.trim();
  return cleaned;
}

function parseRememberOutput(
  text: string,
): { readonly kind: "fact" | "preference"; readonly body: string } | null {
  const cleaned = cleanRewriteOutput(text);
  if (!cleaned) return null;
  const candidates = [cleaned];
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start && (start > 0 || end < cleaned.length - 1)) {
    candidates.push(cleaned.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    const decoded = decodeDistilledNoteMemory(parsed);
    if (Option.isNone(decoded)) continue;
    const rawBody = decoded.value.body.trim();
    if (!rawBody) continue;
    const body =
      rawBody.length > SILAN_MEMORY_BODY_MAX_LENGTH
        ? summarizeSilanMemoryBody(rawBody, SILAN_MEMORY_BODY_MAX_LENGTH)
        : rawBody;
    return { kind: decoded.value.kind, body };
  }
  return null;
}

export class SilanNoteRewrite extends Context.Service<
  SilanNoteRewrite,
  {
    readonly rewriteSelection: (
      caller: SilanCaller,
      input: SilanRewriteNoteSelectionInput,
    ) => Effect.Effect<SilanRewriteNoteSelectionResult, SilanNoteRewriteError>;
    readonly rememberSelection: (
      caller: SilanCaller,
      input: SilanRememberNoteSelectionInput,
    ) => Effect.Effect<SilanRememberNoteSelectionResult, SilanRememberNoteSelectionError>;
  }
>()("t3/silan/workspace/SilanNoteRewrite") {}

const make = Effect.gen(function* () {
  const store = yield* SilanStore.SilanStore;
  const notes = yield* SilanNotes.SilanNotes;
  const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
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

  const rememberSelection = Effect.fn("SilanNoteRewrite.rememberSelection")(function* (
    caller: SilanCaller,
    input: SilanRememberNoteSelectionInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    const object = yield* notes.readObject(owner, input.objectId);
    const binding = yield* model.binding;
    const request: SilanModelRequest = {
      selection: binding.selection,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content: [
            "You distill a passage the user selected in their note into ONE standalone memory.",
            'Reply with only a JSON object: {"kind":"fact"|"preference","body":"..."}.',
            'Use "preference" for tastes, habits, or working preferences; otherwise use "fact".',
            `Keep "body" concise, self-contained, in the passage's language, and at most ${SILAN_MEMORY_BODY_MAX_LENGTH} characters.`,
            "No preamble, no explanation, no Markdown code fence.",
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
    if (!cleanRewriteOutput(output)) {
      return yield* new SilanModelError({ reason: "prematureEof" });
    }
    const distilled = parseRememberOutput(output);
    if (distilled === null) {
      return yield* new SilanModelError({ reason: "protocolError" });
    }

    const now = DateTime.formatIso(yield* DateTime.now);
    yield* store.ensureScopeState(owner, now);
    const sourceRevision = input.revision ?? object.revision;
    const anchorBlockId = input.blockIds?.[0];
    const noteAnchor = {
      kind: "note" as const,
      id: input.objectId,
      revision: sourceRevision,
      ...(anchorBlockId !== undefined ? { blockId: anchorBlockId } : {}),
    };
    const scope = object.spaceId
      ? ({ kind: "space", spaceId: object.spaceId } as const)
      : ({ kind: "global" } as const);
    const entry = yield* memoryStore
      .record(owner, {
        scope,
        kind: distilled.kind,
        origin: "silanInferred",
        author: { kind: "silan" },
        status: "candidate",
        confirmed: false,
        body: distilled.body,
        source: noteAnchor,
        reference: noteAnchor,
        evidenceQuote: input.selection,
        now,
      })
      .pipe(
        Effect.catchTags({
          SilanMemoryStoreError: (err) =>
            Effect.fail(new SilanMemoryEntryError({ reason: err.reason })),
        }),
      );
    return { entry };
  });

  return SilanNoteRewrite.of({ rewriteSelection, rememberSelection });
});

export const layer = Layer.effect(SilanNoteRewrite, make);
