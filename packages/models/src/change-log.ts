/**
 * Adds to the newest `change_log` row of a document what a trigger cannot
 * know: the writer, the ops, and for a delete the users it was shared with.
 * Call it in the transaction of the write. Postgres has no triggers, so it
 * does nothing there.
 */
import { sql } from "drizzle-orm";
import { getDatabase } from "./db-runtime.js";

/** The Host kinds and the tables that hold them. */
export const CHANGE_LOG_TABLES: readonly { table: string; kind: string }[] = [
  { table: "nodetool_assets", kind: "asset" },
  { table: "nodetool_workflows", kind: "workflow" },
  { table: "nodetool_jobs", kind: "job" },
  { table: "nodetool_threads", kind: "thread" },
  { table: "nodetool_messages", kind: "message" },
  { table: "scripts", kind: "script" },
  { table: "storyboards", kind: "storyboard" },
  { table: "image_documents", kind: "image_document" },
  { table: "timeline_sequences", kind: "timeline" },
  { table: "projects", kind: "project" }
];

export interface ChangeLogNote {
  /** The Host kind: "timeline", "workflow", ... */
  kind: string;
  rowId: string;
  writerInstance?: string | null;
  /** The document ops as JSON text. */
  opsJson?: string | null;
  sharedWith?: readonly string[] | null;
}

export async function annotateChangeLog(note: ChangeLogNote): Promise<void> {
  const connection = getDatabase();
  if (connection.dialect !== "sqlite") return;
  const shared = note.sharedWith ? JSON.stringify([...note.sharedWith]) : null;
  connection.db.run(sql`UPDATE change_log
    SET writer_instance = COALESCE(${note.writerInstance ?? null}, writer_instance),
        ops_json = COALESCE(${note.opsJson ?? null}, ops_json),
        shared_with_json = COALESCE(${shared}, shared_with_json)
    WHERE seq = (SELECT MAX(seq) FROM change_log WHERE kind = ${note.kind} AND row_id = ${note.rowId})`);
}

export interface ChangeLogEntry {
  kind: string;
  rowId: string;
  event: "created" | "updated" | "deleted";
  updatedAt?: string | null;
  ownerUserId?: string | null;
  projectId?: string | null;
}

/**
 * Logs a change that no row write shows, such as a finished video proxy:
 * the asset row stays the same, so no trigger fires. SQLite only.
 */
export async function recordChangeLog(entry: ChangeLogEntry): Promise<void> {
  const connection = getDatabase();
  if (connection.dialect !== "sqlite") return;
  connection.db.run(sql`INSERT INTO change_log (kind, row_id, event, updated_at, owner_user_id, project_id)
    VALUES (${entry.kind}, ${entry.rowId}, ${entry.event}, ${entry.updatedAt ?? null}, ${entry.ownerUserId ?? null}, ${entry.projectId ?? null})`);
}
