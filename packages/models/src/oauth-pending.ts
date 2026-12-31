/**
 * The authorize-flow state of the OAuth server, stored in the database so
 * every server process sees it: a parked `/oauth/authorize` request while the
 * user is on the consent page, and the authorization code minted on approval.
 *
 * Both expire 10 minutes after they are written. Expired rows are deleted on
 * the next write, the same lazy pruning the in-memory store did. A code row
 * is keyed by the SHA-256 of the code, so reading the table cannot redeem
 * one.
 */

import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { hashSecret } from "./access-token.js";
import { getPortableDb, withTransaction } from "./db-runtime.js";
import { oauthPendingEntries } from "./schema/mcp-oauth.js";

/** Lifetime of a parked request and of an authorization code. */
export const OAUTH_PENDING_TTL_MS = 600_000;

/** Retention window for terminal OAuth client attempt status (2 minutes). */
export const OAUTH_CLIENT_STATUS_TTL_MS = 120_000;

export interface OauthClientAttemptStatus {
  readonly status: "pending" | "completed" | "failed" | "unknown";
  readonly error?: string;
  readonly server_id?: string;
  readonly account_label?: string | null;
}

/** A row's payload, decoded. */
export type OauthPendingPayload = Record<string, unknown>;

/** What reading or consuming a code returns. */
export interface OauthPendingCode {
  payload: OauthPendingPayload;
  /** True when the code had been consumed before this call. */
  consumedBefore: boolean;
}

function cutoff(now: number): string {
  return new Date(now - OAUTH_PENDING_TTL_MS).toISOString();
}

async function pruneExpired(now: number): Promise<void> {
  await getPortableDb()
    .delete(oauthPendingEntries)
    .where(lt(oauthPendingEntries.created_at, cutoff(now)));
}

async function liveRow(
  id: string,
  entryType: "request" | "code" | "client_state",
  now: number
): Promise<typeof oauthPendingEntries.$inferSelect | null> {
  const rows = await getPortableDb()
    .select()
    .from(oauthPendingEntries)
    .where(
      and(
        eq(oauthPendingEntries.id, id),
        eq(oauthPendingEntries.entry_type, entryType)
      )
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (Date.parse(row.created_at) <= now - OAUTH_PENDING_TTL_MS) return null;
  return row;
}

export const OauthPending = {
  /** Park an authorize request. Returns its `request_id`. */
  async putRequest(
    payload: OauthPendingPayload,
    now: number = Date.now()
  ): Promise<string> {
    await pruneExpired(now);
    const id = randomBytes(16).toString("hex");
    await getPortableDb().insert(oauthPendingEntries).values({
      id,
      entry_type: "request",
      user_id: null,
      payload,
      created_at: new Date(now).toISOString(),
      consumed_at: null
    });
    return id;
  },

  /** Read a parked request without consuming it. */
  async getRequest(
    id: string,
    now: number = Date.now()
  ): Promise<OauthPendingPayload | null> {
    const row = await liveRow(id, "request", now);
    return row?.payload ?? null;
  },

  /**
   * Consume a parked request. The delete is the claim, so two processes that
   * approve and deny the same request at once cannot both succeed.
   */
  async consumeRequest(
    id: string,
    now: number = Date.now()
  ): Promise<OauthPendingPayload | null> {
    const deleted = await getPortableDb()
      .delete(oauthPendingEntries)
      .where(
        and(
          eq(oauthPendingEntries.id, id),
          eq(oauthPendingEntries.entry_type, "request")
        )
      )
      .returning();
    const row = deleted[0];
    if (!row) return null;
    if (Date.parse(row.created_at) <= now - OAUTH_PENDING_TTL_MS) return null;
    return row.payload;
  },

  /** Store an authorization code approved by `userId`. Returns the code. */
  async putCode(
    payload: OauthPendingPayload,
    userId: string,
    now: number = Date.now()
  ): Promise<string> {
    await pruneExpired(now);
    const code = randomBytes(32).toString("base64url");
    await getPortableDb().insert(oauthPendingEntries).values({
      id: hashSecret(code),
      entry_type: "code",
      user_id: userId,
      payload,
      created_at: new Date(now).toISOString(),
      consumed_at: null
    });
    return code;
  },

  /** Read a code without spending it. */
  async peekCode(
    code: string,
    now: number = Date.now()
  ): Promise<OauthPendingCode | null> {
    const row = await liveRow(hashSecret(code), "code", now);
    if (!row) return null;
    return { payload: row.payload, consumedBefore: row.consumed_at !== null };
  },

  /**
   * Spend a code. The conditional update is the claim: of two exchanges that
   * race, one sets `consumed_at` and the other reads `consumedBefore`.
   */
  async consumeCode(
    code: string,
    now: number = Date.now()
  ): Promise<OauthPendingCode | null> {
    const id = hashSecret(code);
    const claimed = await getPortableDb()
      .update(oauthPendingEntries)
      .set({ consumed_at: new Date(now).toISOString() })
      .where(
        and(
          eq(oauthPendingEntries.id, id),
          eq(oauthPendingEntries.entry_type, "code"),
          isNull(oauthPendingEntries.consumed_at)
        )
      )
      .returning();
    const row = claimed[0];
    if (row) {
      if (Date.parse(row.created_at) <= now - OAUTH_PENDING_TTL_MS) return null;
      return { payload: row.payload, consumedBefore: false };
    }
    const existing = await liveRow(id, "code", now);
    if (!existing) return null;
    return { payload: existing.payload, consumedBefore: true };
  },

  /**
   * Store outbound OAuth client CSRF state + PKCE verifier in the database so
   * any server replica can complete the callback and state is consumed once.
   * Keyed by SHA-256 of `state` so a DB read cannot forge a callback URL.
   */
  async putClientState(
    state: string,
    userId: string,
    payload: OauthPendingPayload,
    now: number = Date.now()
  ): Promise<void> {
    await pruneExpired(now);
    await getPortableDb().insert(oauthPendingEntries).values({
      id: hashSecret(state),
      entry_type: "client_state",
      user_id: userId,
      payload,
      created_at: new Date(now).toISOString(),
      consumed_at: null
    });
  },

  /** Read an unconsumed client state entry without consuming it. */
  async peekClientState(
    state: string,
    now: number = Date.now()
  ): Promise<{ userId: string; payload: OauthPendingPayload } | null> {
    const row = await liveRow(hashSecret(state), "client_state", now);
    if (!row || row.consumed_at !== null || !row.user_id) return null;
    return { userId: row.user_id, payload: row.payload };
  },

  /**
   * Atomically consume an outbound OAuth client state entry. Returns `null` if
   * unknown, expired, already consumed, or (when `expectedUserId` is given)
   * owned by another user.
   *
   * F84: In the SAME transaction as deleting the one-time nonce row, writes an
   * in-progress `"pending"` status marker under `status:<state>` so
   * `getClientStatus` continues reporting `"pending"` while token exchange,
   * persistence, and account probing run (never transiently returning
   * `"unknown"`).
   */
  async consumeClientState(
    state: string,
    expectedUserId?: string,
    now: number = Date.now()
  ): Promise<{ userId: string; payload: OauthPendingPayload } | null> {
    const id = hashSecret(state);
    const statusId = hashSecret(`status:${state}`);
    const nowIso = new Date(now).toISOString();
    const conditions = [
      eq(oauthPendingEntries.id, id),
      eq(oauthPendingEntries.entry_type, "client_state"),
      isNull(oauthPendingEntries.consumed_at)
    ];
    if (expectedUserId !== undefined) {
      conditions.push(eq(oauthPendingEntries.user_id, expectedUserId));
    }

    return withTransaction(async () => {
      const db = getPortableDb();
      const deleted = await db
        .delete(oauthPendingEntries)
        .where(and(...conditions))
        .returning();
      const row = deleted[0];
      if (!row || !row.user_id) return null;
      if (Date.parse(row.created_at) <= now - OAUTH_PENDING_TTL_MS) return null;

      await db
        .insert(oauthPendingEntries)
        .values({
          id: statusId,
          entry_type: "client_state",
          user_id: row.user_id,
          payload: { kind: "client_status", status: "pending" },
          created_at: nowIso,
          consumed_at: nowIso
        })
        .onConflictDoUpdate({
          target: oauthPendingEntries.id,
          set: {
            user_id: row.user_id,
            payload: { kind: "client_status", status: "pending" },
            created_at: nowIso,
            consumed_at: nowIso
          }
        });

      return { userId: row.user_id, payload: row.payload };
    });
  },

  /**
   * Record a terminal (`completed` | `failed`) status for an outbound OAuth
   * attempt so the initiating browser client can poll by `state` across
   * replicas without relying on wall-clock heuristics or `row_version` bumps.
   * Stored under a separate hashed key with `consumed_at` set so it can never
   * be replayed as a pending state.
   */
  async recordClientStatus(
    state: string,
    userId: string,
    result: {
      status: "completed" | "failed";
      error?: string;
      server_id?: string;
      account_label?: string | null;
    },
    now: number = Date.now()
  ): Promise<void> {
    await pruneExpired(now);
    const id = hashSecret(`status:${state}`);
    const nowIso = new Date(now).toISOString();
    const payload: OauthPendingPayload = {
      kind: "client_status",
      status: result.status
    };
    if (result.error !== undefined) {
      payload.error = result.error;
    }
    if (result.server_id !== undefined) {
      payload.server_id = result.server_id;
    }
    if (result.account_label !== undefined) {
      payload.account_label = result.account_label;
    }
    await getPortableDb()
      .insert(oauthPendingEntries)
      .values({
        id,
        entry_type: "client_state",
        user_id: userId,
        payload,
        created_at: nowIso,
        consumed_at: nowIso
      })
      .onConflictDoUpdate({
        target: oauthPendingEntries.id,
        set: {
          user_id: userId,
          payload,
          created_at: nowIso,
          consumed_at: nowIso
        }
      });
  },

  /**
   * Owner-scoped status lookup for an outbound OAuth attempt by `state`.
   * Returns `unknown` for states owned by a different user or past retention.
   *
   * F84: Reads both `status:<state>` and `<state>` in a SINGLE SQL query so a
   * concurrent `consumeClientState` transaction (which deletes `<state>` and
   * inserts `status:<state>` atomically) can never interleave between two
   * separate SELECTs and return a spurious `"unknown"`.
   */
  async getClientStatus(
    state: string,
    expectedUserId: string,
    now: number = Date.now()
  ): Promise<OauthClientAttemptStatus> {
    const statusId = hashSecret(`status:${state}`);
    const pendingId = hashSecret(state);

    const rows = await getPortableDb()
      .select()
      .from(oauthPendingEntries)
      .where(
        and(
          inArray(oauthPendingEntries.id, [statusId, pendingId]),
          eq(oauthPendingEntries.entry_type, "client_state"),
          eq(oauthPendingEntries.user_id, expectedUserId)
        )
      );

    const statusRow = rows.find((r) => r.id === statusId);
    if (
      statusRow &&
      Date.parse(statusRow.created_at) > now - OAUTH_CLIENT_STATUS_TTL_MS
    ) {
      const p = statusRow.payload;
      if (p.status === "pending") {
        return { status: "pending" };
      }
      if (p.status === "completed" || p.status === "failed") {
        const result: {
          status: "completed" | "failed";
          error?: string;
          server_id?: string;
          account_label?: string | null;
        } = {
          status: p.status
        };
        if (typeof p.error === "string") {
          result.error = p.error;
        }
        if (typeof p.server_id === "string") {
          result.server_id = p.server_id;
        }
        if (typeof p.account_label === "string" || p.account_label === null) {
          result.account_label = p.account_label;
        }
        return result;
      }
    }

    const pendingRow = rows.find((r) => r.id === pendingId);
    if (
      pendingRow &&
      pendingRow.consumed_at === null &&
      Date.parse(pendingRow.created_at) > now - OAUTH_PENDING_TTL_MS
    ) {
      return { status: "pending" };
    }

    return { status: "unknown" };
  }
};
