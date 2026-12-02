import type { SqlClient } from "effect/sql/SqlClient";

export function spaceEligibility(sql: SqlClient, use: "context" | "list") {
  return sql`m.adopted = 1 AND ${use === "context" ? sql`m.status = 'active'` : sql`m.status <> 'candidate'`}`;
}
