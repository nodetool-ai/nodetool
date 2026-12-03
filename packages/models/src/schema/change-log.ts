import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

/**
 * One committed change of a Host kind row (D14). On SQLite, triggers write
 * it in the writer's transaction (migrations/change-log.ts). `seq` orders
 * the log. Shared code adds the writer, the ops and, for a delete, the
 * users the row was shared with.
 */
export const changeLog = sqliteTable(
  "change_log",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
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
