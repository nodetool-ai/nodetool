import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
  check
} from "drizzle-orm/sqlite-core";

/**
 * Shared live undo/redo stack for all ten document kinds (D1 §2).
 *
 * Rows stay ordered by monotonic `seq` per `(kind, document_id)`. `state` is
 * `'applied'` (undo stack) or `'undone'` (redo stack). `user_id` is the
 * document owner for tenant scoping; `actor_user_id` records who authored the
 * edit so multi-user Cloud undo can guard cross-user reverts.
 */
export const documentUndoEntries = sqliteTable(
  "document_undo_entries",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    document_id: text("document_id").notNull(),
    user_id: text("user_id").notNull(),
    actor_user_id: text("actor_user_id").notNull(),
    seq: integer("seq").notNull(),
    state: text("state").notNull(),
    group_id: text("group_id"),
    mutation_id: text("mutation_id"),
    base_revision: integer("base_revision").notNull(),
    result_revision: integer("result_revision").notNull(),
    label: text("label").notNull().default(""),
    actor_instance: text("actor_instance").notNull().default(""),
    payload_format: text("payload_format").notNull(),
    forward_payload: text("forward_payload").notNull(),
    inverse_payload: text("inverse_payload").notNull(),
    payload_bytes: integer("payload_bytes").notNull().default(0),
    created_at: text("created_at").notNull()
  },
  (table) => [
    uniqueIndex("idx_due_doc_seq").on(table.kind, table.document_id, table.seq),
    index("idx_due_doc_state_seq").on(
      table.kind,
      table.document_id,
      table.state,
      table.seq
    ),
    index("idx_due_owner").on(table.user_id, table.kind, table.document_id),
    check("chk_due_state", sql`${table.state} IN ('applied', 'undone')`)
  ]
);
