import { sqliteTable, text, real, integer, index } from "drizzle-orm/sqlite-core";
import { jsonText } from "./helpers.js";

export const assets = sqliteTable(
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
    // The project this asset belongs to, spelled exactly as every document
    // table spells it: the loose bucket's id rather than null. Only entities
    // (assets carrying the entity marker) are shown per project today; every
    // other asset sits in the loose bucket and is never read by project.
    project_id: text("project_id").notNull().default("default"),
    // Absolute disk path of a file the asset references in place instead of a
    // copy under the storage root. Local mode only; always null in the cloud.
    external_path: text("external_path"),
    // Path of the asset's file, relative to the folder of the project in
    // `project_id`. Bytes are read from there before `external_path` and the
    // legacy storage key. Null for every asset created before project folders.
    workspace_path: text("workspace_path"),
    // SHA-256 of the whole file at `workspace_path`, in hex. A background job
    // fills it in after the row exists. Null until then, and again from the
    // moment the file's fingerprint changes.
    content_hash: text("content_hash"),
    // The user starred this asset. Drives the asset browser's Favorites view.
    favorite: integer("favorite", { mode: "boolean" }).notNull().default(false),
    // Monotonic live revision counter, bumped only on content-changing writes
    // for asset-backed document kinds (`model3d` and `text-document`).
    revision: integer("revision").notNull().default(0),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull()
  },
  (table) => [
    index("idx_assets_user_parent").on(table.user_id, table.parent_id),
    index("idx_assets_user_project").on(table.user_id, table.project_id)
  ]
);
