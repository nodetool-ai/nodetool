/**
 * McpConnection model — per-user OAuth 2.1 connections to external HTTP MCP
 * servers (`nodetool_mcp_connections`).
 *
 * Stores issuer/resource binding, encrypted client registration + access and
 * refresh tokens, account metadata, generation/background consent flags, and
 * cross-replica refresh leases guarded by `row_version`.
 */

import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import {
  DBModel,
  ModelChangeEvent,
  ModelObserver,
  createStableUuid,
  nextUpdatedAtAfter
} from "./base-model.js";
import { getDatabase, getPortableDb, withTransaction } from "./db-runtime.js";
import { mcpConnections } from "./schema/mcp-connections.js";
import {
  decrypt,
  decryptFernet,
  encrypt,
  initMasterKey
} from "@nodetool-ai/security";

export type McpConnectionState =
  | "connected"
  | "reconnect_required"
  | "revoked";

export interface McpConnectionSafe {
  readonly id: string;
  readonly user_id: string;
  readonly server_id: string;
  readonly resource: string;
  readonly issuer: string;
  readonly client_id: string;
  readonly granted_scopes: string[];
  readonly token_type: string;
  readonly expires_at: string | null;
  readonly account_ref: string | null;
  readonly account_label: string | null;
  readonly state: McpConnectionState;
  readonly generation_enabled: boolean;
  readonly background_enabled: boolean;
  readonly row_version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const DEFAULT_REFRESH_LEASE_MS = 30_000;
const DEFAULT_WAIT_POLL_MS = 50;
const DEFAULT_WAIT_TIMEOUT_MS = 15_000;

async function decryptField(userId: string, ciphertext: string): Promise<string> {
  const masterKey = await initMasterKey();
  try {
    return decrypt(masterKey, userId, ciphertext);
  } catch {
    return decryptFernet(masterKey, userId, ciphertext);
  }
}

export interface RefreshLeaseResult {
  readonly accessToken: string;
  readonly refreshToken?: string | null;
  readonly tokenType?: string;
  readonly scope?: string | null;
  readonly expiresAt: string | null;
}

export class McpAccountUnverifiedError extends Error {
  readonly code = "ACCOUNT_UNVERIFIED" as const;

  constructor(
    message = "Verify account identity via Test or Reconnect before enabling generation."
  ) {
    super(message);
    this.name = "McpAccountUnverifiedError";
  }
}

export class McpConnection extends DBModel {
  static override table = mcpConnections;

  declare id: string;
  declare user_id: string;
  declare server_id: string;
  declare resource: string;
  declare issuer: string;
  declare client_id: string;
  declare encrypted_client_registration: string | null;
  declare granted_scopes: string[];
  declare encrypted_access_token: string | null;
  declare encrypted_refresh_token: string | null;
  declare token_type: string;
  declare expires_at: string | null;
  declare account_ref: string | null;
  declare account_label: string | null;
  declare state: McpConnectionState;
  declare generation_enabled: boolean;
  declare background_enabled: boolean;
  declare row_version: number;
  declare refresh_lease_owner: string | null;
  declare refresh_lease_expires_at: string | null;
  declare created_at: string;
  declare updated_at: string;

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createStableUuid(
      "mcp-connection",
      `${String(this.user_id ?? "")}\x00${String(this.server_id ?? "")}`
    );
    this.encrypted_client_registration ??= null;
    this.granted_scopes ??= [];
    this.encrypted_access_token ??= null;
    this.encrypted_refresh_token ??= null;
    this.token_type ??= "Bearer";
    this.expires_at ??= null;
    this.account_ref ??= null;
    this.account_label ??= null;
    this.state ??= "connected";
    this.generation_enabled = Boolean(this.generation_enabled);
    this.background_enabled = Boolean(this.background_enabled);
    this.row_version =
      typeof this.row_version === "number" && Number.isFinite(this.row_version)
        ? this.row_version
        : 1;
    this.refresh_lease_owner ??= null;
    this.refresh_lease_expires_at ??= null;
    this.created_at ??= now;
    this.updated_at ??= now;
  }

  static async listForUser(userId: string): Promise<McpConnection[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(mcpConnections)
      .where(eq(mcpConnections.user_id, userId))
      .orderBy(desc(mcpConnections.updated_at));
    return rows.map((r) => new McpConnection(r as Record<string, unknown>));
  }

  static async findByUserAndServer(
    userId: string,
    serverId: string
  ): Promise<McpConnection | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(mcpConnections)
      .where(
        and(
          eq(mcpConnections.user_id, userId),
          eq(mcpConnections.server_id, serverId)
        )
      )
      .limit(1);
    return row ? new McpConnection(row as Record<string, unknown>) : null;
  }

  /**
   * Atomically create or replace the connection row for `(user_id, server_id)`.
   * Preserves existing consent flags on reconnect unless explicitly overridden.
   */
  static async upsertForUserAndServer(opts: {
    user_id: string;
    server_id: string;
    resource: string;
    issuer: string;
    client_id: string;
    client_registration?: Record<string, unknown> | null;
    granted_scopes: readonly string[];
    access_token: string;
    refresh_token?: string | null;
    token_type?: string;
    expires_at?: string | null;
    account_ref?: string | null;
    account_label?: string | null;
    state?: McpConnectionState;
    generation_enabled?: boolean;
    background_enabled?: boolean;
  }): Promise<McpConnection> {
    const masterKey = await initMasterKey();
    const encryptedAccessToken = encrypt(
      masterKey,
      opts.user_id,
      opts.access_token
    );
    const encryptedRefreshToken = opts.refresh_token
      ? encrypt(masterKey, opts.user_id, opts.refresh_token)
      : null;
    const encryptedClientRegistration = opts.client_registration
      ? encrypt(
          masterKey,
          opts.user_id,
          JSON.stringify(opts.client_registration)
        )
      : null;

    const stableId = createStableUuid(
      "mcp-connection",
      `${opts.user_id}\x00${opts.server_id}`
    );
    const now = new Date().toISOString();
    const connection = getDatabase();

    let savedRow: Record<string, unknown>;
    let existed: boolean;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      const result = await withTransaction(async () => {
        const tx = getPortableDb();
        const [existing] = await tx
          .select()
          .from(table)
          .where(
            and(
              eq(table.user_id, opts.user_id),
              eq(table.server_id, opts.server_id)
            )
          )
          .limit(1);

        const nextVersion = (existing?.row_version ?? 0) + 1;
        const createdAt = existing
          ? nextUpdatedAtAfter(existing.created_at)
          : now;
        const updatedAt = existing
          ? nextUpdatedAtAfter(existing.updated_at)
          : createdAt;
        const nextAccountRef = opts.account_ref ?? null;
        // F66: Preserve spend/background consent ONLY when both old and new
        // `account_ref` are non-null and identical. When either is null or
        // different, reset consent to require renewed confirmation.
        const sameVerifiedAccount =
          existing !== undefined &&
          existing.account_ref !== null &&
          nextAccountRef !== null &&
          existing.account_ref === nextAccountRef;
        const generationEnabled =
          opts.generation_enabled ??
          (sameVerifiedAccount ? existing.generation_enabled : false);
        const backgroundEnabled =
          opts.background_enabled ??
          (sameVerifiedAccount ? existing.background_enabled : false);

        const row = {
          id: existing?.id ?? stableId,
          user_id: opts.user_id,
          server_id: opts.server_id,
          resource: opts.resource,
          issuer: opts.issuer,
          client_id: opts.client_id,
          encrypted_client_registration: encryptedClientRegistration,
          granted_scopes: [...opts.granted_scopes],
          encrypted_access_token: encryptedAccessToken,
          encrypted_refresh_token: encryptedRefreshToken,
          token_type: opts.token_type ?? "Bearer",
          expires_at: opts.expires_at ?? null,
          account_ref: opts.account_ref ?? null,
          account_label: opts.account_label ?? null,
          state: opts.state ?? ("connected" as const),
          generation_enabled: generationEnabled,
          background_enabled: backgroundEnabled,
          row_version: nextVersion,
          refresh_lease_owner: null,
          refresh_lease_expires_at: null,
          created_at: createdAt,
          updated_at: updatedAt
        };

        await tx
          .insert(table)
          .values(row)
          .onConflictDoUpdate({
            target: table.id,
            set: {
              resource: row.resource,
              issuer: row.issuer,
              client_id: row.client_id,
              encrypted_client_registration: row.encrypted_client_registration,
              granted_scopes: row.granted_scopes,
              encrypted_access_token: row.encrypted_access_token,
              encrypted_refresh_token: row.encrypted_refresh_token,
              token_type: row.token_type,
              expires_at: row.expires_at,
              account_ref: row.account_ref,
              account_label: row.account_label,
              state: row.state,
              generation_enabled: row.generation_enabled,
              background_enabled: row.background_enabled,
              row_version: row.row_version,
              refresh_lease_owner: null,
              refresh_lease_expires_at: null,
              created_at: row.created_at,
              updated_at: row.updated_at
            }
          });
        return { row, hadExisting: existing !== undefined };
      });
      savedRow = result.row;
      existed = result.hadExisting;
    } else {
      const table = connection.schema.mcpConnections;
      const result = await connection.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`mcp-conn:${opts.user_id}:${opts.server_id}`}, 0))`
        );
        const [existing] = await tx
          .select()
          .from(table)
          .where(
            and(
              eq(table.user_id, opts.user_id),
              eq(table.server_id, opts.server_id)
            )
          )
          .limit(1)
          .for("update");

        const nextVersion = (existing?.row_version ?? 0) + 1;
        const createdAt = existing
          ? nextUpdatedAtAfter(existing.created_at)
          : now;
        const updatedAt = existing
          ? nextUpdatedAtAfter(existing.updated_at)
          : createdAt;
        const nextAccountRef = opts.account_ref ?? null;
        // F66: Preserve spend/background consent ONLY when both old and new
        // `account_ref` are non-null and identical. When either is null or
        // different, reset consent to require renewed confirmation.
        const sameVerifiedAccount =
          existing !== undefined &&
          existing.account_ref !== null &&
          nextAccountRef !== null &&
          existing.account_ref === nextAccountRef;
        const generationEnabled =
          opts.generation_enabled ??
          (sameVerifiedAccount ? existing.generation_enabled : false);
        const backgroundEnabled =
          opts.background_enabled ??
          (sameVerifiedAccount ? existing.background_enabled : false);

        const row = {
          id: existing?.id ?? stableId,
          user_id: opts.user_id,
          server_id: opts.server_id,
          resource: opts.resource,
          issuer: opts.issuer,
          client_id: opts.client_id,
          encrypted_client_registration: encryptedClientRegistration,
          granted_scopes: [...opts.granted_scopes],
          encrypted_access_token: encryptedAccessToken,
          encrypted_refresh_token: encryptedRefreshToken,
          token_type: opts.token_type ?? "Bearer",
          expires_at: opts.expires_at ?? null,
          account_ref: opts.account_ref ?? null,
          account_label: opts.account_label ?? null,
          state: opts.state ?? ("connected" as const),
          generation_enabled: generationEnabled,
          background_enabled: backgroundEnabled,
          row_version: nextVersion,
          refresh_lease_owner: null,
          refresh_lease_expires_at: null,
          created_at: createdAt,
          updated_at: updatedAt
        };

        await tx
          .insert(table)
          .values(row)
          .onConflictDoUpdate({
            target: table.id,
            set: {
              resource: row.resource,
              issuer: row.issuer,
              client_id: row.client_id,
              encrypted_client_registration: row.encrypted_client_registration,
              granted_scopes: row.granted_scopes,
              encrypted_access_token: row.encrypted_access_token,
              encrypted_refresh_token: row.encrypted_refresh_token,
              token_type: row.token_type,
              expires_at: row.expires_at,
              account_ref: row.account_ref,
              account_label: row.account_label,
              state: row.state,
              generation_enabled: row.generation_enabled,
              background_enabled: row.background_enabled,
              row_version: row.row_version,
              refresh_lease_owner: null,
              refresh_lease_expires_at: null,
              created_at: row.created_at,
              updated_at: row.updated_at
            }
          });
        return { row, hadExisting: existing !== undefined };
      });
      savedRow = result.row;
      existed = result.hadExisting;
    }

    const instance = new McpConnection(savedRow);
    ModelObserver.notify(
      instance,
      existed ? ModelChangeEvent.UPDATED : ModelChangeEvent.CREATED
    );
    return instance;
  }

  /** Update generation / background consent flags for `(userId, serverId)`. */
  static async updateConsentFlags(
    userId: string,
    serverId: string,
    patch: { generation_enabled?: boolean; background_enabled?: boolean }
  ): Promise<McpConnection | null> {
    const existing = await McpConnection.findByUserAndServer(userId, serverId);
    if (!existing) return null;

    if (
      patch.generation_enabled === undefined &&
      patch.background_enabled === undefined
    ) {
      return existing;
    }

    // F66: Refuse enabling generation or background runs until a stable
    // service-side account identity (`account_ref`) has been verified.
    const enablingConsent =
      patch.generation_enabled === true || patch.background_enabled === true;
    if (enablingConsent && !existing.account_ref) {
      throw new McpAccountUnverifiedError();
    }

    const observedAccountRef = existing.account_ref;
    const observedCreatedAt = existing.created_at;
    const updatedAt = nextUpdatedAtAfter(existing.updated_at);

    // Only write explicitly supplied fields so a partial disable (e.g.
    // `{ background_enabled: false }`) can never copy a stale `generation_enabled`
    // value onto a replacement sign-in.
    const setValues: {
      generation_enabled?: boolean;
      background_enabled?: boolean;
      updated_at: string;
    } = { updated_at: updatedAt };
    if (patch.generation_enabled !== undefined) {
      setValues.generation_enabled = patch.generation_enabled;
    }
    if (patch.background_enabled !== undefined) {
      setValues.background_enabled = patch.background_enabled;
    }

    const connection = getDatabase();
    let updatedRow: Record<string, unknown> | undefined;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      const whereClause = enablingConsent
        ? and(
            eq(table.id, existing.id),
            eq(table.user_id, userId),
            eq(table.account_ref, observedAccountRef!),
            eq(table.created_at, observedCreatedAt)
          )
        : and(
            eq(table.id, existing.id),
            eq(table.user_id, userId),
            eq(table.created_at, observedCreatedAt)
          );
      const [row] = await getPortableDb()
        .update(table)
        .set(setValues)
        .where(whereClause)
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    } else {
      const table = connection.schema.mcpConnections;
      const whereClause = enablingConsent
        ? and(
            eq(table.id, existing.id),
            eq(table.user_id, userId),
            eq(table.account_ref, observedAccountRef!),
            eq(table.created_at, observedCreatedAt)
          )
        : and(
            eq(table.id, existing.id),
            eq(table.user_id, userId),
            eq(table.created_at, observedCreatedAt)
          );
      const [row] = await connection.db
        .update(table)
        .set(setValues)
        .where(whereClause)
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    }

    if (!updatedRow) {
      const current = await McpConnection.findByUserAndServer(userId, serverId);
      if (enablingConsent && current) {
        throw new McpAccountUnverifiedError(
          "Account identity changed while updating consent. Verify via Test or Reconnect before enabling generation."
        );
      }
      // On a fenced disable that lost a race against a replacement sign-in,
      // return the fresh replacement row untouched (or null if disconnected).
      return current;
    }
    const updated = new McpConnection(updatedRow);
    ModelObserver.notify(updated, ModelChangeEvent.UPDATED);
    return updated;
  }

  /** Update account label / ref learned from the MCP server after sign-in. */
  static async updateAccountInfo(
    userId: string,
    serverId: string,
    info: { account_ref?: string | null; account_label?: string | null }
  ): Promise<McpConnection | null> {
    const existing = await McpConnection.findByUserAndServer(userId, serverId);
    if (!existing) return null;
    const updatedAt = nextUpdatedAtAfter(existing.updated_at);
    const connection = getDatabase();
    let updatedRow: Record<string, unknown> | undefined;

    const setValues: {
      account_ref?: string | null;
      account_label?: string | null;
      generation_enabled?: boolean;
      background_enabled?: boolean;
      updated_at: string;
    } = { updated_at: updatedAt };
    if (info.account_ref !== undefined) {
      setValues.account_ref = info.account_ref;
      if (
        existing.account_ref !== null &&
        existing.account_ref !== info.account_ref
      ) {
        setValues.generation_enabled = false;
        setValues.background_enabled = false;
      }
    }
    if (info.account_label !== undefined)
      setValues.account_label = info.account_label;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      const [row] = await getPortableDb()
        .update(table)
        .set(setValues)
        .where(and(eq(table.id, existing.id), eq(table.user_id, userId)))
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    } else {
      const table = connection.schema.mcpConnections;
      const [row] = await connection.db
        .update(table)
        .set(setValues)
        .where(and(eq(table.id, existing.id), eq(table.user_id, userId)))
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    }

    if (!updatedRow) return null;
    const updated = new McpConnection(updatedRow);
    ModelObserver.notify(updated, ModelChangeEvent.UPDATED);
    return updated;
  }

  /** Mark connection as requiring reconnect (e.g. `invalid_grant` or `insufficient_scope`). */
  static async markReconnectRequired(
    userId: string,
    serverId: string,
    expectedRowVersion?: number
  ): Promise<boolean> {
    const now = new Date().toISOString();
    const connection = getDatabase();
    let updatedRow: Record<string, unknown> | undefined;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      const conds = [
        eq(table.user_id, userId),
        eq(table.server_id, serverId)
      ];
      if (expectedRowVersion !== undefined) {
        conds.push(eq(table.row_version, expectedRowVersion));
      }
      const [row] = await getPortableDb()
        .update(table)
        .set({
          state: "reconnect_required",
          refresh_lease_owner: null,
          refresh_lease_expires_at: null,
          updated_at: now
        })
        .where(and(...conds))
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    } else {
      const table = connection.schema.mcpConnections;
      const conds = [
        eq(table.user_id, userId),
        eq(table.server_id, serverId)
      ];
      if (expectedRowVersion !== undefined) {
        conds.push(eq(table.row_version, expectedRowVersion));
      }
      const [row] = await connection.db
        .update(table)
        .set({
          state: "reconnect_required",
          refresh_lease_owner: null,
          refresh_lease_expires_at: null,
          updated_at: now
        })
        .where(and(...conds))
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    }

    if (!updatedRow) return false;
    ModelObserver.notify(new McpConnection(updatedRow), ModelChangeEvent.UPDATED);
    return true;
  }

  /**
   * Atomically delete and return the deleted connection row (with latest
   * rotated tokens for best-effort remote revocation).
   */
  static async deleteForUserAndServer(
    userId: string,
    serverId: string,
    expectedCreatedAt?: string
  ): Promise<McpConnection | null> {
    const connection = getDatabase();
    let deletedRow: Record<string, unknown> | undefined;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      const conds = [
        eq(table.user_id, userId),
        eq(table.server_id, serverId)
      ];
      if (expectedCreatedAt !== undefined) {
        conds.push(eq(table.created_at, expectedCreatedAt));
      }
      const [row] = await getPortableDb()
        .delete(table)
        .where(and(...conds))
        .returning();
      deletedRow = row as Record<string, unknown> | undefined;
    } else {
      const table = connection.schema.mcpConnections;
      const conds = [
        eq(table.user_id, userId),
        eq(table.server_id, serverId)
      ];
      if (expectedCreatedAt !== undefined) {
        conds.push(eq(table.created_at, expectedCreatedAt));
      }
      const [row] = await connection.db
        .delete(table)
        .where(and(...conds))
        .returning();
      deletedRow = row as Record<string, unknown> | undefined;
    }

    if (!deletedRow) return null;
    const deleted = new McpConnection(deletedRow);
    ModelObserver.notify(deleted, ModelChangeEvent.DELETED);
    return deleted;
  }

  /**
   * Coordinate a refresh across processes using a conditional lease on
   * `row_version`. Only one replica wins the lease and executes `performRefresh`;
   * competing replicas wait for `row_version` to advance (or the lease to
   * release) and read the newly persisted token without double-spending a
   * rotated refresh token.
   */
  static async refreshWithLease(opts: {
    userId: string;
    serverId: string;
    /** Row version observed by the caller before requesting a refresh. */
    expectedRowVersion?: number;
    /** Early-refresh skew window (ms) used to decide if a peer-updated token is already fresh. */
    skewMs?: number;
    performRefresh: (
      conn: McpConnection
    ) => Promise<
      | { status: "ok"; tokens: RefreshLeaseResult }
      | { status: "invalid_grant" }
      | { status: "transient_error" }
    >;
    leaseMs?: number;
    waitPollMs?: number;
    waitTimeoutMs?: number;
  }): Promise<{
    connection: McpConnection | null;
    accessToken: string | null;
    state: McpConnectionState | "missing";
  }> {
    const leaseMs = opts.leaseMs ?? DEFAULT_REFRESH_LEASE_MS;
    const waitPollMs = opts.waitPollMs ?? DEFAULT_WAIT_POLL_MS;
    const waitTimeoutMs = opts.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const skewMs = opts.skewMs ?? 60_000;
    const deadline = Date.now() + waitTimeoutMs;
    const owner = `lease-${randomBytes(8).toString("hex")}`;

    while (Date.now() <= deadline) {
      const current = await McpConnection.findByUserAndServer(
        opts.userId,
        opts.serverId
      );
      if (!current) {
        return { connection: null, accessToken: null, state: "missing" };
      }
      if (current.state !== "connected") {
        return { connection: current, accessToken: null, state: current.state };
      }

      // If another process already advanced `row_version` after the caller
      // observed `expectedRowVersion` and persisted a token valid outside the
      // refresh skew window, reuse it without acquiring a lease or issuing a
      // duplicate refresh request (F68), re-verifying id + row_version after
      // async decryption (F67).
      if (
        opts.expectedRowVersion !== undefined &&
        current.row_version !== opts.expectedRowVersion
      ) {
        const expiryMs = current.expires_at
          ? Date.parse(current.expires_at)
          : NaN;
        const validOutsideSkew =
          !current.expires_at ||
          Number.isNaN(expiryMs) ||
          Date.now() < expiryMs - skewMs;
        if (validOutsideSkew) {
          const peerToken = await current
            .getDecryptedAccessToken()
            .catch(() => null);
          if (peerToken) {
            const afterDecrypt = await McpConnection.findByUserAndServer(
              opts.userId,
              opts.serverId
            );
            if (!afterDecrypt) {
              return { connection: null, accessToken: null, state: "missing" };
            }
            if (afterDecrypt.state !== "connected") {
              return {
                connection: afterDecrypt,
                accessToken: null,
                state: afterDecrypt.state
              };
            }
            if (
              afterDecrypt.id === current.id &&
              afterDecrypt.row_version === current.row_version
            ) {
              return {
                connection: afterDecrypt,
                accessToken: peerToken,
                state: afterDecrypt.state
              };
            }
            continue;
          }
        }
      }

      const nowIso = new Date().toISOString();
      const leaseUntilIso = new Date(Date.now() + leaseMs).toISOString();

      // Attempt to claim the refresh lease conditionally on row_version + expired/absent lease.
      const claimed = await McpConnection.tryClaimRefreshLease(
        current.id,
        current.user_id,
        current.row_version,
        owner,
        nowIso,
        leaseUntilIso
      );

      if (claimed) {
        try {
          const outcome = await opts.performRefresh(current);
          if (outcome.status === "ok") {
            const committed = await McpConnection.commitRefreshedTokens({
              id: current.id,
              userId: current.user_id,
              expectedRowVersion: current.row_version,
              leaseOwner: owner,
              tokens: outcome.tokens
            });
            if (committed) {
              return {
                connection: committed,
                accessToken: outcome.tokens.accessToken,
                state: committed.state
              };
            }
            // Row was replaced or deleted concurrently while refreshing.
            const latest = await McpConnection.findByUserAndServer(
              opts.userId,
              opts.serverId
            );
            if (!latest) {
              return { connection: null, accessToken: null, state: "missing" };
            }
            if (latest.state !== "connected") {
              return {
                connection: latest,
                accessToken: null,
                state: latest.state
              };
            }
            const latestToken = await latest
              .getDecryptedAccessToken()
              .catch(() => null);
            if (latestToken) {
              const afterDecrypt = await McpConnection.findByUserAndServer(
                opts.userId,
                opts.serverId
              );
              if (
                afterDecrypt &&
                afterDecrypt.id === latest.id &&
                afterDecrypt.row_version === latest.row_version &&
                afterDecrypt.state === "connected"
              ) {
                return {
                  connection: afterDecrypt,
                  accessToken: latestToken,
                  state: afterDecrypt.state
                };
              }
              continue;
            }
            return {
              connection: latest,
              accessToken: null,
              state: latest.state
            };
          }

          if (outcome.status === "invalid_grant") {
            await McpConnection.markReconnectRequired(
              current.user_id,
              current.server_id,
              current.row_version
            );
            const updated = await McpConnection.findByUserAndServer(
              opts.userId,
              opts.serverId
            );
            return {
              connection: updated,
              accessToken: null,
              state: updated?.state ?? "reconnect_required"
            };
          }

          // Transient error: release lease without flipping to reconnect_required.
          await McpConnection.releaseRefreshLease(
            current.id,
            current.user_id,
            owner
          );
          return {
            connection: current,
            accessToken: null,
            state: current.state
          };
        } catch {
          await McpConnection.releaseRefreshLease(
            current.id,
            current.user_id,
            owner
          ).catch(() => undefined);
          return {
            connection: current,
            accessToken: null,
            state: current.state
          };
        }
      }

      // Another process holds the lease: wait briefly for row_version to advance.
      const observedVersion = current.row_version;
      await new Promise((resolve) => setTimeout(resolve, waitPollMs));
      const refreshed = await McpConnection.findByUserAndServer(
        opts.userId,
        opts.serverId
      );
      if (!refreshed) {
        return { connection: null, accessToken: null, state: "missing" };
      }
      if (refreshed.state !== "connected") {
        return {
          connection: refreshed,
          accessToken: null,
          state: refreshed.state
        };
      }
      if (refreshed.row_version > observedVersion) {
        const token = await refreshed
          .getDecryptedAccessToken()
          .catch(() => null);
        if (token) {
          const afterDecrypt = await McpConnection.findByUserAndServer(
            opts.userId,
            opts.serverId
          );
          if (!afterDecrypt) {
            return { connection: null, accessToken: null, state: "missing" };
          }
          if (afterDecrypt.state !== "connected") {
            return {
              connection: afterDecrypt,
              accessToken: null,
              state: afterDecrypt.state
            };
          }
          if (
            afterDecrypt.id === refreshed.id &&
            afterDecrypt.row_version === refreshed.row_version
          ) {
            return {
              connection: afterDecrypt,
              accessToken: token,
              state: afterDecrypt.state
            };
          }
          continue;
        }
        return {
          connection: refreshed,
          accessToken: null,
          state: refreshed.state
        };
      }
    }

    const finalConn = await McpConnection.findByUserAndServer(
      opts.userId,
      opts.serverId
    );
    return {
      connection: finalConn,
      accessToken: null,
      state: finalConn?.state ?? "missing"
    };
  }

  private static async tryClaimRefreshLease(
    id: string,
    userId: string,
    expectedRowVersion: number,
    owner: string,
    nowIso: string,
    leaseUntilIso: string
  ): Promise<boolean> {
    const connection = getDatabase();
    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      const updated = await getPortableDb()
        .update(table)
        .set({
          refresh_lease_owner: owner,
          refresh_lease_expires_at: leaseUntilIso
        })
        .where(
          and(
            eq(table.id, id),
            eq(table.user_id, userId),
            eq(table.row_version, expectedRowVersion),
            or(
              isNull(table.refresh_lease_expires_at),
              lte(table.refresh_lease_expires_at, nowIso)
            )
          )
        )
        .returning({ id: table.id });
      return updated.length > 0;
    }
    const table = connection.schema.mcpConnections;
    const updated = await connection.db
      .update(table)
      .set({
        refresh_lease_owner: owner,
        refresh_lease_expires_at: leaseUntilIso
      })
      .where(
        and(
          eq(table.id, id),
          eq(table.user_id, userId),
          eq(table.row_version, expectedRowVersion),
          or(
            isNull(table.refresh_lease_expires_at),
            lte(table.refresh_lease_expires_at, nowIso)
          )
        )
      )
      .returning({ id: table.id });
    return updated.length > 0;
  }

  private static async releaseRefreshLease(
    id: string,
    userId: string,
    owner: string
  ): Promise<void> {
    const connection = getDatabase();
    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      await getPortableDb()
        .update(table)
        .set({ refresh_lease_owner: null, refresh_lease_expires_at: null })
        .where(
          and(
            eq(table.id, id),
            eq(table.user_id, userId),
            eq(table.refresh_lease_owner, owner)
          )
        );
      return;
    }
    const table = connection.schema.mcpConnections;
    await connection.db
      .update(table)
      .set({ refresh_lease_owner: null, refresh_lease_expires_at: null })
      .where(
        and(
          eq(table.id, id),
          eq(table.user_id, userId),
          eq(table.refresh_lease_owner, owner)
        )
      );
  }

  private static async commitRefreshedTokens(opts: {
    id: string;
    userId: string;
    expectedRowVersion: number;
    leaseOwner: string;
    tokens: RefreshLeaseResult;
  }): Promise<McpConnection | null> {
    const masterKey = await initMasterKey();
    const encryptedAccessToken = encrypt(
      masterKey,
      opts.userId,
      opts.tokens.accessToken
    );
    const encryptedRefreshToken =
      opts.tokens.refreshToken !== undefined && opts.tokens.refreshToken !== null
        ? encrypt(masterKey, opts.userId, opts.tokens.refreshToken)
        : undefined;
    const now = new Date().toISOString();

    const patch: {
      encrypted_access_token: string;
      encrypted_refresh_token?: string;
      token_type?: string;
      granted_scopes?: string[];
      expires_at: string | null;
      state: "connected";
      row_version: number;
      refresh_lease_owner: null;
      refresh_lease_expires_at: null;
      updated_at: string;
    } = {
      encrypted_access_token: encryptedAccessToken,
      expires_at: opts.tokens.expiresAt,
      state: "connected",
      row_version: opts.expectedRowVersion + 1,
      refresh_lease_owner: null,
      refresh_lease_expires_at: null,
      updated_at: now
    };
    if (encryptedRefreshToken !== undefined) {
      patch.encrypted_refresh_token = encryptedRefreshToken;
    }
    if (opts.tokens.tokenType !== undefined) {
      patch.token_type = opts.tokens.tokenType;
    }
    if (opts.tokens.scope !== undefined && opts.tokens.scope !== null) {
      const scopes = opts.tokens.scope.split(/\s+/).filter(Boolean);
      if (scopes.length > 0) patch.granted_scopes = scopes;
    }

    const connection = getDatabase();
    let updatedRow: Record<string, unknown> | undefined;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.mcpConnections;
      const [row] = await getPortableDb()
        .update(table)
        .set(patch)
        .where(
          and(
            eq(table.id, opts.id),
            eq(table.user_id, opts.userId),
            eq(table.row_version, opts.expectedRowVersion),
            eq(table.refresh_lease_owner, opts.leaseOwner)
          )
        )
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    } else {
      const table = connection.schema.mcpConnections;
      const [row] = await connection.db
        .update(table)
        .set(patch)
        .where(
          and(
            eq(table.id, opts.id),
            eq(table.user_id, opts.userId),
            eq(table.row_version, opts.expectedRowVersion),
            eq(table.refresh_lease_owner, opts.leaseOwner)
          )
        )
        .returning();
      updatedRow = row as Record<string, unknown> | undefined;
    }

    if (!updatedRow) return null;
    const updated = new McpConnection(updatedRow);
    ModelObserver.notify(updated, ModelChangeEvent.UPDATED);
    return updated;
  }

  async getDecryptedAccessToken(): Promise<string | null> {
    if (!this.encrypted_access_token) return null;
    return decryptField(this.user_id, this.encrypted_access_token);
  }

  async getDecryptedRefreshToken(): Promise<string | null> {
    if (!this.encrypted_refresh_token) return null;
    return decryptField(this.user_id, this.encrypted_refresh_token);
  }

  async getDecryptedClientRegistration(): Promise<Record<string, unknown> | null> {
    if (!this.encrypted_client_registration) return null;
    const raw = await decryptField(
      this.user_id,
      this.encrypted_client_registration
    );
    return JSON.parse(raw) as Record<string, unknown>;
  }

  toSafeObject(): McpConnectionSafe {
    return {
      id: this.id,
      user_id: this.user_id,
      server_id: this.server_id,
      resource: this.resource,
      issuer: this.issuer,
      client_id: this.client_id,
      granted_scopes: [...this.granted_scopes],
      token_type: this.token_type,
      expires_at: this.expires_at,
      account_ref: this.account_ref,
      account_label: this.account_label,
      state: this.state,
      generation_enabled: this.generation_enabled,
      background_enabled: this.background_enabled,
      row_version: this.row_version,
      created_at: this.created_at,
      updated_at: this.updated_at
    };
  }
}
