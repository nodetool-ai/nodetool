import {
  sqliteTable,
  text,
  integer,
  index,
  primaryKey
} from "drizzle-orm/sqlite-core";

/**
 * Strictly monotonic append-only catch-up delta log per document (D1 §2).
 *
 * Every accepted apply, undo, redo, or legacy save appends a new row at
 * `(kind, document_id, revision)` without rewriting earlier entries, keeping
 * `documents.getDeltasSince` contiguous across undo/redo cycles.
 */
export const documentRevisionDeltas = sqliteTable(
  "document_revision_deltas",
  {
    kind: text("kind").notNull(),
    document_id: text("document_id").notNull(),
    user_id: text("user_id").notNull(),
    revision: integer("revision").notNull(),
    base_revision: integer("base_revision").notNull(),
    transition_type: text("transition_type").notNull(),
    mutation_id: text("mutation_id"),
    actor_instance: text("actor_instance").notNull().default(""),
    delta_json: text("delta_json"),
    delta_omitted: integer("delta_omitted").notNull().default(0),
    delta_bytes: integer("delta_bytes").notNull().default(0),
    created_at: text("created_at").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.document_id, table.revision] }),
    index("idx_drd_owner").on(table.user_id, table.kind, table.document_id)
  ]
);
