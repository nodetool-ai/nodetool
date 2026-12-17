import { pgTable, text, integer, index, bigint, uniqueIndex } from "drizzle-orm/pg-core";

// See the SQLite schema (../schema/credits.ts) for field documentation.

export const creditLedger = pgTable(
  "nodetool_credit_ledger",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id").notNull(),
    delta: integer("delta").notNull(),
    kind: text("kind").notNull(),
    description: text("description"),
    period_key: text("period_key"),
    created_at: text("created_at").notNull()
  },
  (table) => [index("idx_credit_ledger_user").on(table.user_id)]
);

export const userSubscriptions = pgTable("nodetool_user_subscriptions", {
  user_id: text("user_id").primaryKey(),
  plan_id: text("plan_id").notNull().default("free"),
  status: text("status").notNull().default("active"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull()
});

/** A temporary hold on an account's balance until prediction costs land. */
export const creditReservations = pgTable(
  "nodetool_credit_reservations",
  {
    user_id: text("user_id").notNull(),
    id: text("id").primaryKey(),
    reservation_key: text("reservation_key").notNull(),
    estimated_microusd: bigint("estimated_microusd", { mode: "number" }).notNull(),
    expires_at: text("expires_at").notNull()
  },
  (table) => [
    uniqueIndex("idx_credit_reservations_user_key").on(table.user_id, table.reservation_key),
    index("idx_credit_reservations_expiry").on(table.expires_at)
  ]
);
