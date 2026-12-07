import { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";

import { SilanService } from "../../../silan/runtime/SilanService.ts";
import type { AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SilanNotesToolkit } from "./tools.ts";

const ownerOperation = <P, A, E>(
  run: (
    service: SilanService["Service"],
    caller: AuthenticatedSession,
    input: P,
  ) => Effect.Effect<A, E>,
) =>
  McpToolAccess.reads(
    Effect.fn("SilanNotesMcp.ownerOperation")(function* (input: P) {
      const { silanOwner } = yield* McpInvocationContext;
      if (!silanOwner) return yield* new SilanAccessDeniedError({});
      const service = yield* SilanService;
      return yield* run(service, silanOwner, input);
    }),
  );

export const layer = McpToolAccess.toLayer(SilanNotesToolkit, {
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
  t3_notes_replace_markdown: ownerOperation((service, caller, input) =>
    service.replaceNoteMarkdown(caller, input),
  ),
  t3_notes_update_page: ownerOperation((service, caller, input) =>
    service.updateNotePage(caller, input),
  ),
  t3_notes_insert_media: ownerOperation((service, caller, input) =>
    service.insertNoteMedia(caller, input),
  ),
  t3_notes_create_database: ownerOperation((service, caller, input) =>
    service.createNoteDatabase(caller, input),
  ),
  t3_notes_upsert_database_rows: ownerOperation((service, caller, input) =>
    service.upsertNoteDatabaseRows(caller, input),
  ),
  t3_notes_move_page: ownerOperation((service, caller, input) =>
    service.moveNotePage(caller, input),
  ),
  t3_notes_set_page_lifecycle: ownerOperation((service, caller, input) =>
    service.setNotePageLifecycle(caller, input),
  ),
  t3_notes_update_blocks: ownerOperation((service, caller, input) =>
    service.updateNoteBlocks(caller, input),
  ),
  t3_notes_delete_blocks: ownerOperation((service, caller, input) =>
    service.deleteNoteBlocks(caller, input),
  ),
  t3_notes_move_blocks: ownerOperation((service, caller, input) =>
    service.moveNoteBlocks(caller, input),
  ),
});
