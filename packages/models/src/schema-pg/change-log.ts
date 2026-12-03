import { pgTable, text, integer, index } from "drizzle-orm/pg-core";

/** See src/schema/change-log.ts. Postgres has the table and no triggers. */
export const changeLog = pgTable(
  "change_log",
  {
    seq: integer("seq").primaryKey().generatedByDefaultAsIdentity(),
    kind: text("kind").notNull(),
    row_id: text("row_id").notNull(),
    event: text("event").notNull(),
    updated_at: text("updated_at"),
    schema_version: integer("schema_version"),
    owner_user_id: text("owner_user_id"),
    project_id: text("project_id"),
    shared_with_json: text("shared_with_json"),
    writer_instance: text("writer_instance"),
    ops_json: text("ops_json")
  },
  (table) => [index("idx_change_log_row").on(table.kind, table.row_id)]
);
