import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsTerms } from "../../silan/foundation/SilanFtsTerms.ts";
import { extractNoteBlockPlainText } from "../../silan/workspace/noteSearchText.ts";

const decodeBlockJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

interface ExistingBlockRow {
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly object_id: string;
  readonly block_id: string;
  readonly block_json: string;
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Rowid sidecar for silan_note_blocks (WITHOUT ROWID) so block edits update FTS5 in O(1).
  yield* sql`
    CREATE TABLE silan_note_block_search (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      block_id TEXT NOT NULL,
      plain_text TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, object_id, block_id),
      FOREIGN KEY (environment_id, owner_scope, object_id)
        REFERENCES silan_note_pages (environment_id, owner_scope, object_id) ON DELETE CASCADE
    )
  `;

  yield* sql`
    CREATE VIRTUAL TABLE silan_note_block_fts USING fts5(
      tokens,
      environment_id UNINDEXED,
      owner_scope UNINDEXED,
      object_id UNINDEXED,
      block_id UNINDEXED,
      tokenize = 'unicode61 tokenchars ''_-./:#@'''
    )
  `;
  yield* sql`
    INSERT INTO silan_note_block_fts(silan_note_block_fts, rank) VALUES ('secure-delete', 1)
  `;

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
    const plainText = extractNoteBlockPlainText(parsed.value);
    if (plainText.length === 0) continue;
    const tokens = silanFtsTerms(plainText).join(" ");
    if (tokens.length === 0) continue;

    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_note_block_search (
        environment_id, owner_scope, object_id, block_id, plain_text
      ) VALUES (
        ${row.environment_id},
        ${row.owner_scope},
        ${row.object_id},
        ${row.block_id},
        ${plainText}
      ) RETURNING position
    `;
    if (!inserted) continue;
    yield* sql`
      INSERT INTO silan_note_block_fts (
        rowid, tokens, environment_id, owner_scope, object_id, block_id
      ) VALUES (
        ${inserted.position},
        ${tokens},
        ${row.environment_id},
        ${row.owner_scope},
        ${row.object_id},
        ${row.block_id}
      )
    `;
  }
});
