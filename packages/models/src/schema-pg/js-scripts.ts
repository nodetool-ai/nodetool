import { pgTable, text, integer, index } from "drizzle-orm/pg-core";

export const jsScripts = pgTable(
  "js_scripts",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id").notNull(),
    project_id: text("project_id").notNull(),
    name: text("name").notNull(),
    document: text("document").notNull(),
    /** Monotonic live revision counter — see schema/js-scripts.ts. */
    revision: integer("revision").notNull().default(0),
    // File in the project folder and the hash last synced — see
    // schema/js-scripts.ts.
    file_path: text("file_path"),
    file_hash: text("file_hash"),
    file_error: text("file_error"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull()
  },
  (table) => [
    index("idx_js_script_user").on(table.user_id),
    index("idx_js_script_project").on(table.project_id),
    index("idx_js_script_updated").on(table.updated_at)
  ]
);
