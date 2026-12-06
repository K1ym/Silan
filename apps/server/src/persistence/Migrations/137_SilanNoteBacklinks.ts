import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  extractNoteBlockBacklinkExcerpt,
  extractNoteBlockPageLinks,
} from "../../silan/workspace/noteLinks.ts";

const decodeBlockJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

interface ExistingPageTitleRow {
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly object_id: string;
  readonly title: string | null;
}

interface ExistingBlockRow {
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly object_id: string;
  readonly block_id: string;
  readonly block_json: string;
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_note_links (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      source_object_id TEXT NOT NULL,
      source_block_id TEXT NOT NULL,
      target_object_id TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, source_object_id, source_block_id, target_object_id),
      FOREIGN KEY (environment_id, owner_scope, source_object_id)
        REFERENCES silan_note_pages (environment_id, owner_scope, object_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE INDEX idx_silan_note_links_target
      ON silan_note_links (environment_id, owner_scope, target_object_id)
  `;

  const titleRows = yield* sql<ExistingPageTitleRow>`
    SELECT
      environment_id,
      owner_scope,
      object_id,
      json_extract(page_json, '$.title') AS title
    FROM silan_note_pages
  `;
  const titleByKey = new Map<string, string>();
  for (const row of titleRows) {
    if (typeof row.title === "string" && row.title.trim().length > 0) {
      titleByKey.set(
        `${row.environment_id}\u0000${row.owner_scope}\u0000${row.object_id}`,
        row.title,
      );
    }
  }

  const rows = yield* sql<ExistingBlockRow>`
    SELECT
      b.environment_id,
      b.owner_scope,
      b.object_id,
      b.block_id,
      b.block_json
    FROM silan_note_blocks b
    JOIN silan_work_objects o
      ON o.environment_id = b.environment_id
     AND o.owner_scope = b.owner_scope
     AND o.object_id = b.object_id
    WHERE b.block_json IS NOT NULL
      AND o.lifecycle = 'active'
    ORDER BY b.environment_id, b.owner_scope, b.object_id, b.block_id
  `;

  for (const row of rows) {
    const parsed = decodeBlockJson(row.block_json);
    if (Option.isNone(parsed)) continue;
    const targets = extractNoteBlockPageLinks(parsed.value, row.object_id);
    if (targets.length === 0) continue;
    const excerpt = extractNoteBlockBacklinkExcerpt(parsed.value, (pageId) =>
      titleByKey.get(`${row.environment_id}\u0000${row.owner_scope}\u0000${pageId}`),
    );
    for (const targetObjectId of targets) {
      yield* sql`
        INSERT OR REPLACE INTO silan_note_links (
          environment_id, owner_scope, source_object_id, source_block_id, target_object_id, excerpt
        ) VALUES (
          ${row.environment_id},
          ${row.owner_scope},
          ${row.object_id},
          ${row.block_id},
          ${targetObjectId},
          ${excerpt}
        )
      `;
    }
  }
});
