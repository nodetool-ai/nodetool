import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex
} from "drizzle-orm/sqlite-core";
import { jsonText } from "./helpers.js";

/**
 * Per-user OAuth 2.1 connections to external HTTP MCP servers (Kling,
 * ElevenLabs, Higgsfield, Runway, Pika, Krea, or custom HTTPS MCP servers).
 *
 * Stores issuer/resource binding, encrypted client registration + access and
 * refresh tokens, account metadata, generation/background consent flags, and a
 * `row_version` + lease pair so multiple server replicas coordinate refresh
 * token rotation without double-spending a single-use refresh token.
 */
export const mcpConnections = sqliteTable(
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
    generation_enabled: integer("generation_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    background_enabled: integer("background_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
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
