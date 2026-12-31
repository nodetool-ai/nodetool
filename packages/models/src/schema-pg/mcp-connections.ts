import {
  pgTable,
  text,
  integer,
  boolean,
  index,
  uniqueIndex
} from "drizzle-orm/pg-core";
import { jsonText } from "./helpers.js";

/** PostgreSQL twin of `schema/mcp-connections.ts`. */
export const mcpConnections = pgTable(
  "nodetool_mcp_connections",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id").notNull(),
    server_id: text("server_id").notNull(),
    resource: text("resource").notNull(),
    issuer: text("issuer").notNull(),
    client_id: text("client_id").notNull(),
    encrypted_client_registration: text("encrypted_client_registration"),
    granted_scopes: jsonText<string[]>()("granted_scopes").notNull().default([]),
    encrypted_access_token: text("encrypted_access_token"),
    encrypted_refresh_token: text("encrypted_refresh_token"),
    token_type: text("token_type").notNull().default("Bearer"),
    expires_at: text("expires_at"),
    account_ref: text("account_ref"),
    account_label: text("account_label"),
    state: text("state", {
      enum: ["connected", "reconnect_required", "revoked"]
    })
      .notNull()
      .default("connected"),
    generation_enabled: boolean("generation_enabled").notNull().default(false),
    background_enabled: boolean("background_enabled").notNull().default(false),
    row_version: integer("row_version").notNull().default(1),
    refresh_lease_owner: text("refresh_lease_owner"),
    refresh_lease_expires_at: text("refresh_lease_expires_at"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull()
  },
  (table) => [
    index("idx_mcp_conn_user").on(table.user_id),
    uniqueIndex("idx_mcp_conn_user_server").on(table.user_id, table.server_id)
  ]
);
