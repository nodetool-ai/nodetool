import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  integer,
  index,
  uniqueIndex
} from "drizzle-orm/pg-core";
import { integerBoolean } from "./helpers.js";
import { predictions } from "./predictions.js";
import { generationOutputs } from "./generation-outputs.js";

export const generationAttachments = pgTable(
  "nodetool_generation_attachments",
  {
    id: text("id").primaryKey(),
    generation_id: text("generation_id")
      .notNull()
      .references(() => predictions.id, { onDelete: "cascade" }),
    output_id: text("output_id")
      .notNull()
      .references(() => generationOutputs.id, { onDelete: "cascade" }),
    target_type: text("target_type").notNull(),
    target_id: text("target_id").notNull(),
    status: text("status").notNull().default("pending"),
    // Drizzle Kit does not apply custom encoders when rendering DDL defaults.
    selected: integerBoolean("selected").notNull().default(sql`0`),
    error: text("error"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
    /**
     * The write count of the daemon (sidecar-contracts.md, contract B): a
     * put stores 0 and each patch adds 1, so an `expect` on it fences a
     * read. The Drizzle store leaves it alone.
     */
    row_version: integer("row_version").notNull().default(0)
  },
  (table) => [
    uniqueIndex("idx_generation_attachment_identity").on(
      table.generation_id,
      table.output_id,
      table.target_type,
      table.target_id
    ),
    index("idx_generation_attachment_target").on(
      table.target_type,
      table.target_id
    ),
    index("idx_generation_attachment_status").on(table.status)
  ]
);
