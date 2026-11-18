import { AliceAccessDeniedError } from "@t3tools/contracts/alice/protocol";
import * as Effect from "effect/Effect";

import { AliceService } from "../../../alice/runtime/AliceService.ts";
import type { AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { AliceNotesToolkit } from "./tools.ts";

const ownerOperation = <P, A, E>(
  run: (
    service: AliceService["Service"],
    caller: AuthenticatedSession,
    input: P,
  ) => Effect.Effect<A, E>,
) =>
  McpToolAccess.reads(
    Effect.fn("AliceNotesMcp.ownerOperation")(function* (input: P) {
      const { aliceOwner } = yield* McpInvocationContext;
      if (!aliceOwner) return yield* new AliceAccessDeniedError({});
      const service = yield* AliceService;
      return yield* run(service, aliceOwner, input);
    }),
  );

export const layer = McpToolAccess.toLayer(AliceNotesToolkit, {
  t3_notes_find_pages: ownerOperation((service, caller, input) =>
    service.findNotePages(caller, input),
  ),
  t3_notes_export_markdown: ownerOperation((service, caller, input) =>
    service.exportNoteMarkdown(caller, input),
  ),
  t3_notes_create_page: ownerOperation((service, caller, input) =>
    service.createNotePage(caller, input),
  ),
  t3_notes_create_block: ownerOperation((service, caller, input) =>
    service.createNoteBlock(caller, input),
  ),
  t3_notes_import_markdown: ownerOperation((service, caller, input) =>
    service.importNoteMarkdown(caller, input),
  ),
});
