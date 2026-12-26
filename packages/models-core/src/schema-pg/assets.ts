import { sql } from "drizzle-orm";
import { pgTable, text, real, integer, index } from "drizzle-orm/pg-core";
import { integerBoolean, jsonText } from "./helpers.js";

export const assets = pgTable(
  "nodetool_assets",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id").notNull(),
    parent_id: text("parent_id"),
    file_id: text("file_id"),
    name: text("name").notNull().default(""),
    content_type: text("content_type")
      .notNull()
      .default("application/octet-stream"),
    size: real("size"),
    duration: real("duration"),
    metadata: jsonText<Record<string, unknown>>()("metadata"),
    sketch_document_id: text("sketch_document_id"),
    workflow_id: text("workflow_id"),
    node_id: text("node_id"),
    job_id: text("job_id"),
    // Source timeline a video was rendered from. Lets "edit" on a video open
    // its underlying timeline sequence for re-editing.
    timeline_id: text("timeline_id"),
    // The project this asset belongs to — see schema/assets.ts.
    project_id: text("project_id").notNull().default("default"),
    // In-place file reference — see schema/assets.ts. Always null here.
    external_path: text("external_path"),
    // File path inside the project folder — see schema/assets.ts.
    workspace_path: text("workspace_path"),
    // SHA-256 of the whole project file — see schema/assets.ts.
    content_hash: text("content_hash"),
    // Starred by the user — see schema/assets.ts.
    favorite: integerBoolean("favorite").notNull().default(sql`0`),
    // Monotonic live revision counter — see schema/assets.ts.
    revision: integer("revision").notNull().default(0),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull()
  },
  (table) => [
    index("idx_assets_user_parent").on(table.user_id, table.parent_id),
    index("idx_assets_user_project").on(table.user_id, table.project_id)
  ]
);
