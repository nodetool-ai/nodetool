import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * The saves of a document that named a mutation id, for a limited time. A
 * second delivery of a committed save finds its row here and gets the stored
 * result back instead of a conflict. `schema_version` is 0 for a kind that
 * records none. `stripped_json` is the list of input paths the save dropped.
 * `left_file_json` is the file a save that moved the document left in its
 * source project, so a replay after a crash still removes it.
 * `result_digest` is the digest of the content the save committed, for a kind
 * whose content is stored apart from its row.
 */
export const documentMutations = sqliteTable(
  "document_mutations",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    document_id: text("document_id").notNull(),
    mutation_id: text("mutation_id").notNull(),
    result_updated_at: text("result_updated_at").notNull(),
    schema_version: integer("schema_version").notNull(),
    stripped_json: text("stripped_json").notNull(),
    left_file_json: text("left_file_json"),
    result_digest: text("result_digest"),
    created_at: text("created_at").notNull()
  },
  (table) => [
    uniqueIndex("idx_document_mutations_entry").on(
      table.kind,
      table.document_id,
      table.mutation_id
    ),
    index("idx_document_mutations_created").on(table.created_at)
  ]
);
