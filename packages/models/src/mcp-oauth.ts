/**
 * MCP OAuth models — the durable half of the MCP OAuth 2.1 flow
 * (`docs/mcp-oauth-design.md` § "Token model and storage").
 *
 * Three tables, three classes:
 *
 * - `McpOauthClient` — a dynamically registered client (RFC 7591). Its id
 *   (`ntc_…`) doubles as the public `client_id`; DCR issues no secret. A
 *   client identified by a `https://…` URL (CIMD) is never a row here — its
 *   identity is the URL itself, resolved by `@nodetool-ai/websocket`'s CIMD
 *   fetcher, not this module.
 * - `McpOauthGrant` — one row per (user, client) consent. The unit the
 *   settings UI revokes.
 * - `McpOauthToken` — the access/refresh pair minted for a grant. Same
 *   secret-hash scheme as `AccessToken` (`access-token.ts`): only a SHA-256
 *   of the secret half is stored, so a database read cannot reconstruct a
 *   token. Refresh rotation is tracked through `rotated_from`, a
 *   self-referencing lineage: rotating a refresh token never deletes the row
 *   it replaces, it links the new row back to it. Presenting an
 *   already-superseded token is detected by that link existing, not by the
 *   presented row being gone — which is what makes reuse detectable even
 *   though the row is still there to hash-compare against.
 */

import { randomBytes } from "node:crypto";
import { oauthGrantMaxAgeMs } from "@nodetool-ai/config";
import { digestsMatch, hashSecret } from "./access-token.js";
import { and, eq, isNull, lt, notInArray, or } from "drizzle-orm";
import { isSqliteUniqueError } from "@nodetool-ai/models-core/node-sqlite";
import { DBModel, createTimeOrderedUuid } from "./base-model.js";
import { getPortableDb, getDbType, type DbTransaction } from "./db-runtime.js";
import {
  mcpOauthClients,
  mcpOauthGrants,
  mcpOauthTokens
} from "./schema/mcp-oauth.js";
import {
  NATIVE_ACCESS_TOKEN_PREFIX,
  NATIVE_ACCESS_TTL_MS,
  NATIVE_REFRESH_IDLE_TTL_MS,
  NATIVE_REVOCATION_HANDLE_PREFIX,
  type OauthGrantKind
} from "./native-session-constants.js";

/** What marks a dynamically registered client's id. No secret half — DCR for
 * a public client (`token_endpoint_auth_method: "none"`) issues none. */
export const MCP_OAUTH_CLIENT_ID_PREFIX = "ntc_";
/** What marks an OAuth access token. */
export const MCP_OAUTH_ACCESS_TOKEN_PREFIX = "nta_";
/** What marks an OAuth refresh token. */
export const MCP_OAUTH_REFRESH_TOKEN_PREFIX = "ntr_";

export const MCP_OAUTH_ACCESS_TTL_MS = 3_600_000;
export const MCP_OAUTH_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * How long after a rotation the superseded refresh token may still be
 * presented without revoking the grant. A client whose refresh response was
 * lost, or that refreshed from two requests at once, presents the same token
 * twice within seconds; treating that as theft revoked the grant and forced
 * the user to reconnect. Inside this window the retry gets a fresh pair.
 * Outside it, a superseded token still revokes the whole grant.
 */
export const MCP_OAUTH_REFRESH_REUSE_GRACE_MS = 60_000;

const CLIENT_ID_BYTES = 16;
const REVOCATION_HANDLE_BYTES = 32;
const TOKEN_ID_BYTES = 8;
const TOKEN_SECRET_BYTES = 32;

/** Split `<prefix><id>_<secret>` into its halves, or null when it does not
 * start with `prefix` or is malformed. */
function parseToken(
  token: string,
  prefix: string
): { id: string; secret: string } | null {
  if (!token.startsWith(prefix)) return null;
  const body = token.slice(prefix.length);
  const separator = body.indexOf("_");
  if (separator <= 0) return null;
  const id = body.slice(0, separator);
  const secret = body.slice(separator + 1);
  if (!id || !secret) return null;
  return { id, secret };
}

function isoNow(): string {
  return new Date().toISOString();
}

function isRowExpired(expiresAt: string, now: number): boolean {
  const expiry = Date.parse(expiresAt);
  return Number.isFinite(expiry) && expiry <= now;
}

/**
 * When a grant created at `createdAt` ends, or null when grants have no
 * maximum age (`NODETOOL_OAUTH_GRANT_MAX_AGE_DAYS`). Every token minted for
 * the grant expires by then, and a refresh at or after it ends the grant, so
 * rotation never extends a grant past its maximum age.
 */
function grantEndsAt(createdAt: string): Date | null {
  const maxAgeMs = oauthGrantMaxAgeMs();
  if (maxAgeMs === null) return null;
  const created = Date.parse(createdAt);
  // A row without a readable creation time is treated as already at its end.
  return new Date(Number.isFinite(created) ? created + maxAgeMs : 0);
}

/** The earlier of two optional expiry bounds. */
function earlierBound(a: Date | null, b: Date | null): Date | null {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

// ── Clients ──────────────────────────────────────────────────────────

export interface McpOauthClientRow {
  id: string;
  client_name: string;
  redirect_uris: string[];
}

// @ts-expect-error -- the pinned contract (Tasks.md) fixes this factory's
// name and shape as `create(input): Promise<{ id }>`, which is not a valid
// override of DBModel's generic `create<T>(data): Promise<T>` factory this
// class never calls; TS's static-side check does not know that.
export class McpOauthClient extends DBModel {
  static override table = mcpOauthClients;

  declare id: string;
  declare client_name: string;
  declare redirect_uris: string[];
  declare created_at: string;
  declare last_used_at: string | null;

  constructor(data: Record<string, unknown>) {
    super(data);
    this.created_at ??= isoNow();
    this.last_used_at ??= null;
  }

  /** Register a new dynamic client. Returns its `ntc_…` id. */
  static async create(input: {
    client_name: string;
    redirect_uris: string[];
  }): Promise<{ id: string }> {
    const id = `${MCP_OAUTH_CLIENT_ID_PREFIX}${randomBytes(CLIENT_ID_BYTES).toString("hex")}`;
    const client = new McpOauthClient({
      id,
      client_name: input.client_name,
      redirect_uris: input.redirect_uris,
      created_at: isoNow(),
      last_used_at: null
    });
    await client.save();
    return { id };
  }

  static async get(id: string): Promise<McpOauthClientRow | null> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(mcpOauthClients)
      .where(eq(mcpOauthClients.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const client = new McpOauthClient(row as Record<string, unknown>);
    return {
      id: client.id,
      client_name: client.client_name,
      redirect_uris: client.redirect_uris
    };
  }

  /**
   * Record that a client was used, at most once a minute — same throttling
   * as `AccessToken.touch`, so a busy client does not write on every call.
   */
  static async touch(id: string, now: number = Date.now()): Promise<void> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(mcpOauthClients)
      .where(eq(mcpOauthClients.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) return;
    const client = new McpOauthClient(row as Record<string, unknown>);
    const last = client.last_used_at ? Date.parse(client.last_used_at) : 0;
    if (Number.isFinite(last) && now - last < 60_000) return;
    client.last_used_at = new Date(now).toISOString();
    await client.save();
  }

  /**
   * Delete client rows with no grant row at all that were created before
   * `olderThanMs` ago. A client the user never approved is dead weight; one
   * with any grant — active or revoked — is kept, because the revoked grant
   * row is the user-visible record of who was once connected.
   * Returns the number of rows deleted.
   */
  static async gcUnused(olderThanMs: number): Promise<number> {
    const db = getPortableDb();
    const usedRows = await db
      .select({ client_id: mcpOauthGrants.client_id })
      .from(mcpOauthGrants);
    const usedIds = [
      ...new Set(usedRows.map((r: { client_id: string }) => r.client_id))
    ];
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    // created_at is an ISO string; lexicographic comparison matches
    // chronological order.
    const condition =
      usedIds.length > 0
        ? and(
            lt(mcpOauthClients.created_at, cutoff),
            notInArray(mcpOauthClients.id, usedIds)
          )
        : lt(mcpOauthClients.created_at, cutoff);
    const deleted = await db
      .delete(mcpOauthClients)
      .where(condition)
      .returning({ id: mcpOauthClients.id });
    return deleted.length;
  }
}

// ── Grants ───────────────────────────────────────────────────────────

export interface McpOauthGrantRow {
  id: string;
  user_id: string;
  client_id: string;
  client_name: string;
  scope: string;
  resource: string;
  created_at: Date;
  revoked_at: Date | null;
  kind: OauthGrantKind;
  app_name: string | null;
  device_name: string | null;
  last_used_at: Date | null;
}

function toGrantRow(grant: McpOauthGrant): McpOauthGrantRow {
  return {
    id: grant.id,
    user_id: grant.user_id,
    client_id: grant.client_id,
    client_name: grant.client_name,
    scope: grant.scope,
    resource: grant.resource,
    created_at: new Date(grant.created_at),
    revoked_at: grant.revoked_at ? new Date(grant.revoked_at) : null,
    kind: grant.kind,
    app_name: grant.app_name,
    device_name: grant.device_name,
    last_used_at: grant.last_used_at ? new Date(grant.last_used_at) : null
  };
}

/** What presenting a revocation handle did. */
export type RevocationHandleOutcome = "ended" | "already_ended" | "unknown";

// @ts-expect-error -- same static-side conflict as McpOauthClient above.
export class McpOauthGrant extends DBModel {
  static override table = mcpOauthGrants;

  declare id: string;
  declare user_id: string;
  declare client_id: string;
  declare client_name: string;
  declare scope: string;
  declare resource: string;
  declare created_at: string;
  declare revoked_at: string | null;
  declare kind: OauthGrantKind;
  declare app_name: string | null;
  declare device_name: string | null;
  declare last_used_at: string | null;
  declare revocation_handle_hash: string | null;

  constructor(data: Record<string, unknown>) {
    super(data);
    this.id ??= createTimeOrderedUuid();
    this.created_at ??= isoNow();
    this.revoked_at ??= null;
    this.kind ??= "mcp";
    this.app_name ??= null;
    this.device_name ??= null;
    this.last_used_at ??= null;
    this.revocation_handle_hash ??= null;
  }

  static async create(input: {
    user_id: string;
    client_id: string;
    client_name: string;
    scope: string;
    resource: string;
    kind?: OauthGrantKind;
    app_name?: string | null;
    device_name?: string | null;
  }): Promise<{ id: string }> {
    const grant = new McpOauthGrant({
      id: createTimeOrderedUuid(),
      user_id: input.user_id,
      client_id: input.client_id,
      client_name: input.client_name,
      scope: input.scope,
      resource: input.resource,
      created_at: isoNow(),
      revoked_at: null,
      kind: input.kind ?? "mcp",
      app_name: input.app_name ?? null,
      device_name: input.device_name ?? null
    });
    await grant.save();
    return { id: grant.id };
  }

  /**
   * Issue the revocation handle of a native grant: 256 random bits, stored
   * only as a hash. Returns the handle once, or null when the grant already
   * has one, is revoked, or is not native — the token exchange is the only
   * caller, and a second exchange never sees a handle again.
   */
  static async issueRevocationHandle(id: string): Promise<string | null> {
    const handle = `${NATIVE_REVOCATION_HANDLE_PREFIX}${randomBytes(REVOCATION_HANDLE_BYTES).toString("base64url")}`;
    const updated = await getPortableDb()
      .update(mcpOauthGrants)
      .set({ revocation_handle_hash: hashSecret(handle) })
      .where(
        and(
          eq(mcpOauthGrants.id, id),
          eq(mcpOauthGrants.kind, "native"),
          isNull(mcpOauthGrants.revoked_at),
          isNull(mcpOauthGrants.revocation_handle_hash)
        )
      )
      .returning({ id: mcpOauthGrants.id });
    return updated.length > 0 ? handle : null;
  }

  /**
   * End the grant a revocation handle belongs to, with no other credential.
   * The handle stays on the revoked row, so presenting it again answers
   * `already_ended` instead of `unknown` — a client retrying after a lost
   * response must not read that as a handle it never held.
   */
  static async endByRevocationHandle(
    handle: string
  ): Promise<{ outcome: RevocationHandleOutcome; grantId: string | null }> {
    if (!handle.startsWith(NATIVE_REVOCATION_HANDLE_PREFIX)) {
      return { outcome: "unknown", grantId: null };
    }
    const rows = await getPortableDb()
      .select()
      .from(mcpOauthGrants)
      .where(eq(mcpOauthGrants.revocation_handle_hash, hashSecret(handle)))
      .limit(1);
    const row = rows[0];
    if (!row) return { outcome: "unknown", grantId: null };
    if (row.revoked_at) return { outcome: "already_ended", grantId: row.id };
    await revokeGrantCompletely(row.id);
    return { outcome: "ended", grantId: row.id };
  }

  /**
   * Record that the grant authenticated a request, at most once a minute,
   * for the "last used" column of the device sessions list.
   */
  static async touch(id: string, now: number = Date.now()): Promise<void> {
    const cutoff = new Date(now - 60_000).toISOString();
    await getPortableDb()
      .update(mcpOauthGrants)
      .set({ last_used_at: new Date(now).toISOString() })
      .where(
        and(
          eq(mcpOauthGrants.id, id),
          or(
            isNull(mcpOauthGrants.last_used_at),
            lt(mcpOauthGrants.last_used_at, cutoff)
          )
        )
      );
  }

  static async get(id: string): Promise<McpOauthGrantRow | null> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(mcpOauthGrants)
      .where(eq(mcpOauthGrants.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return toGrantRow(new McpOauthGrant(row as Record<string, unknown>));
  }

  /** Every grant a user has approved that has not been revoked. */
  static async listForUser(user_id: string): Promise<McpOauthGrantRow[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(mcpOauthGrants)
      .where(
        and(
          eq(mcpOauthGrants.user_id, user_id),
          isNull(mcpOauthGrants.revoked_at)
        )
      );
    return rows
      .map((row: Record<string, unknown>) =>
        toGrantRow(new McpOauthGrant(row))
      )
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  }

  /**
   * Revoke a user's grant: marks it revoked and deletes every token minted
   * for it. Scoped to the owner, like `AccessToken.revoke`.
   */
  static async revoke(user_id: string, id: string): Promise<boolean> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(mcpOauthGrants)
      .where(and(eq(mcpOauthGrants.id, id), eq(mcpOauthGrants.user_id, user_id)))
      .limit(1);
    const row = rows[0];
    if (!row) return false;
    // One transaction under the grant lock, so a refresh in flight on another
    // process cannot insert tokens after the delete.
    await revokeGrantCompletely(id);
    return true;
  }
}

// ── Tokens ───────────────────────────────────────────────────────────

interface MintedTokenRow {
  id: string;
  grant_id: string;
  kind: "access" | "refresh";
  /** What the raw token starts with: `nta_`, `ntd_` or `ntr_`. */
  prefix: string;
  secret: string;
  secretHash: string;
  expiresAt: Date;
  rotatedFrom: string | null;
}

function mintTokenRow(
  grant_id: string,
  kind: "access" | "refresh",
  ttlMs: number,
  rotatedFrom: string | null = null,
  absoluteExpiry: Date | null = null,
  grantKind: OauthGrantKind = "mcp"
): MintedTokenRow {
  const id = randomBytes(TOKEN_ID_BYTES).toString("hex");
  const secret = randomBytes(TOKEN_SECRET_BYTES).toString("base64url");
  const fromTtl = new Date(Date.now() + ttlMs);
  // A rotated refresh token inherits its chain's expiry: the 30-day refresh
  // lifetime is absolute from first mint, not sliding — a client that
  // rotates monthly must still re-consent when the chain runs out.
  const expiresAt =
    absoluteExpiry && absoluteExpiry < fromTtl ? absoluteExpiry : fromTtl;
  return {
    id,
    grant_id,
    kind,
    prefix: tokenPrefix(kind, grantKind),
    secret,
    secretHash: hashSecret(secret),
    expiresAt,
    rotatedFrom
  };
}

function tokenPrefix(
  kind: "access" | "refresh",
  grantKind: OauthGrantKind
): string {
  if (kind === "refresh") return MCP_OAUTH_REFRESH_TOKEN_PREFIX;
  return grantKind === "native"
    ? NATIVE_ACCESS_TOKEN_PREFIX
    : MCP_OAUTH_ACCESS_TOKEN_PREFIX;
}

/** Access token lifetime by grant kind: one hour for MCP, 15 minutes native. */
function accessTtl(grantKind: OauthGrantKind): number {
  return grantKind === "native" ? NATIVE_ACCESS_TTL_MS : MCP_OAUTH_ACCESS_TTL_MS;
}

/** Refresh token lifetime by grant kind. */
function refreshTtl(grantKind: OauthGrantKind): number {
  return grantKind === "native"
    ? NATIVE_REFRESH_IDLE_TTL_MS
    : MCP_OAUTH_REFRESH_TTL_MS;
}

function tokenValues(row: MintedTokenRow): {
  id: string;
  grant_id: string;
  kind: "access" | "refresh";
  secret_hash: string;
  expires_at: string;
  rotated_from: string | null;
  last_used_at: string | null;
} {
  return {
    id: row.id,
    grant_id: row.grant_id,
    kind: row.kind,
    secret_hash: row.secretHash,
    expires_at: row.expiresAt.toISOString(),
    rotated_from: row.rotatedFrom,
    last_used_at: null
  };
}

/** The name of the unique index that makes a rotation an atomic claim. */
const ROTATED_FROM_INDEX = "idx_mcp_oauth_token_rotated_from";

/**
 * True only for the unique-index violation on `rotated_from` — the one error
 * that means another rotation already claimed this refresh token, which is
 * reuse. Every other failure (a closed connection, a full disk, a timeout) is
 * transient and must propagate: classifying it as reuse would revoke a working
 * grant because the database hiccuped.
 */
function isRotatedFromConflict(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current != null && depth < 5; depth += 1) {
    const candidate = current as {
      code?: unknown;
      constraint_name?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    const code = typeof candidate.code === "string" ? candidate.code : "";
    const constraint =
      typeof candidate.constraint_name === "string"
        ? candidate.constraint_name
        : "";
    const message =
      typeof candidate.message === "string" ? candidate.message : "";
    // node:sqlite / SQLite
    if (
      isSqliteUniqueError(candidate) &&
      message.includes("mcp_oauth_tokens.rotated_from")
    ) {
      return true;
    }
    // postgres.js
    if (
      code === "23505" &&
      (constraint === ROTATED_FROM_INDEX || message.includes(ROTATED_FROM_INDEX))
    ) {
      return true;
    }
    if (candidate.cause === current) break;
    current = candidate.cause;
  }
  return false;
}

/**
 * Run a body in a transaction that holds the row lock of one grant.
 *
 * Every path that issues, rotates or deletes the tokens of a grant takes this
 * lock first, so exchange, rotation and revocation of one grant run one at a
 * time on PostgreSQL. The body re-reads the token rows under the lock and
 * sees what the previous holder committed. The lock is an UPDATE of the
 * grant row that writes its id back unchanged: PostgreSQL holds the row lock
 * it takes until commit, and the statement is the same on SQLite, whose write
 * transactions run one at a time anyway. The body receives the grant row as
 * the lock read it, or undefined when the grant does not exist.
 */
async function withLockedGrant<T>(
  grantId: string,
  sqliteBody: (tx: DbTransaction, grant: LockedGrant | undefined) => T,
  postgresBody: (tx: DbTransaction, grant: LockedGrant | undefined) => Promise<T>
): Promise<T> {
  const db = getPortableDb();
  const lock = (tx: DbTransaction) =>
    tx
      .update(mcpOauthGrants)
      .set({ id: grantId })
      .where(eq(mcpOauthGrants.id, grantId))
      .returning({
        id: mcpOauthGrants.id,
        kind: mcpOauthGrants.kind,
        revoked_at: mcpOauthGrants.revoked_at,
        created_at: mcpOauthGrants.created_at
      });
  if (getDbType() === "sqlite") {
    // better-sqlite3 transactions must be fully synchronous.
    return db.transaction((tx: DbTransaction): T => sqliteBody(tx, lock(tx).all()[0]));
  }
  return await db.transaction(async (tx: DbTransaction): Promise<T> => {
    const [grant] = await lock(tx);
    return postgresBody(tx, grant);
  });
}

interface LockedGrant {
  id: string;
  kind: OauthGrantKind;
  revoked_at: string | null;
  created_at: string;
}

/** Mark a grant revoked and delete every token minted for it. */
function revokeGrantSync(tx: DbTransaction, grant_id: string): void {
  if (getDbType() !== "sqlite") {
    throw new Error("Synchronous OAuth revocation requires SQLite");
  }
  tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.grant_id, grant_id)).run();
  tx.update(mcpOauthGrants)
    .set({ revoked_at: isoNow() })
    .where(eq(mcpOauthGrants.id, grant_id))
    .run();
}

async function revokeGrantAsync(
  tx: DbTransaction,
  grant_id: string
): Promise<void> {
  await tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.grant_id, grant_id));
  await tx
    .update(mcpOauthGrants)
    .set({ revoked_at: isoNow() })
    .where(eq(mcpOauthGrants.id, grant_id));
}

/** Revoke a grant in its own transaction — the two writes never land apart. */
async function revokeGrantCompletely(grant_id: string): Promise<void> {
  await withLockedGrant(
    grant_id,
    (tx) => revokeGrantSync(tx, grant_id),
    (tx) => revokeGrantAsync(tx, grant_id)
  );
}

/** The grant a refresh-token row belongs to, read outside any transaction. */
async function grantIdOfToken(tokenId: string): Promise<string | null> {
  const rows = await getPortableDb()
    .select({ grant_id: mcpOauthTokens.grant_id })
    .from(mcpOauthTokens)
    .where(eq(mcpOauthTokens.id, tokenId))
    .limit(1);
  return rows[0]?.grant_id ?? null;
}

/** One rotation attempt in its own transaction. */
async function rotateOnce(parsed: ParsedToken): Promise<RefreshRotation> {
  const now = Date.now();
  // A token row never changes grant, so this read needs no lock. The
  // rotation itself reads the token and its successor again under the lock.
  const grantId = await grantIdOfToken(parsed.id);
  if (!grantId) return null;
  return withLockedGrant(
    grantId,
    (tx, grant): RefreshRotation =>
      grant && !grant.revoked_at
        ? rotateSqlite(tx, parsed, now, grantEndsAt(grant.created_at))
        : null,
    async (tx, grant): Promise<RefreshRotation> =>
      grant && !grant.revoked_at
        ? rotatePostgres(tx, parsed, now, grantEndsAt(grant.created_at))
        : null
  );
}

/** What one refresh rotation decided. */
export type RefreshRotation =
  | {
      accessToken: string;
      refreshToken: string;
      expiresAt: Date;
      grantId: string;
      grantKind: OauthGrantKind;
    }
  | { reuseDetected: true }
  | null;

interface ParsedToken {
  id: string;
  secret: string;
}

type RotationStep =
  | { verdict: "unknown" }
  | { verdict: "reuse"; grantId: string }
  | { verdict: "retry"; record: McpOauthToken }
  | { verdict: "replace_lost"; record: McpOauthToken; successorId: string }
  | { verdict: "expired"; grantId: string }
  | { verdict: "grant_ended"; grantId: string }
  | { verdict: "rotate"; record: McpOauthToken };

/** The refresh row that replaced the presented one, when there is one. */
interface SuccessorRow {
  id: string;
  last_used_at: string | null;
}

/**
 * The rotation decision that needs no database access: what the presented row
 * means. Shared by both dialect branches so they cannot drift.
 */
function rotationStep(
  row: Record<string, unknown> | undefined,
  parsed: ParsedToken,
  successor: SuccessorRow | undefined,
  grantKind: OauthGrantKind,
  now: number,
  grantEnd: Date | null
): RotationStep {
  if (!row) return { verdict: "unknown" };
  const record = new McpOauthToken(row);
  if (!digestsMatch(record.secret_hash, hashSecret(parsed.secret))) {
    return { verdict: "unknown" };
  }
  if (grantEnd !== null && grantEnd.getTime() <= now) {
    return { verdict: "grant_ended", grantId: record.grant_id };
  }
  if (successor) {
    // `last_used_at` on a refresh row records when it was rotated.
    const rotatedAt = record.last_used_at ? Date.parse(record.last_used_at) : NaN;
    const inGrace =
      now - rotatedAt <= MCP_OAUTH_REFRESH_REUSE_GRACE_MS &&
      !isRowExpired(record.expires_at, now);
    if (inGrace && grantKind === "native") {
      // A native app that crashed between the server's rotation and its own
      // keychain write presents the old token again. That is a lost
      // rotation only while the token that replaced it was never presented;
      // the replacement is then discarded, so one refresh chain stays live.
      if (successor.last_used_at === null) {
        return { verdict: "replace_lost", record, successorId: successor.id };
      }
      return { verdict: "reuse", grantId: record.grant_id };
    }
    if (inGrace) return { verdict: "retry", record };
    return { verdict: "reuse", grantId: record.grant_id };
  }
  if (isRowExpired(record.expires_at, now)) {
    return { verdict: "expired", grantId: record.grant_id };
  }
  return { verdict: "rotate", record };
}

/**
 * The pair a rotation mints, given the row it replaces. A grace-window retry
 * mints a pair that links to no ancestor: the `rotated_from` slot already
 * belongs to the first rotation's successor, and the unique index on it is
 * what makes a concurrent first rotation detectable. The retry's chain keeps
 * the original absolute expiry. No token outlives the grant's end.
 */
function rotationPair(
  record: McpOauthToken,
  linkAncestor: boolean,
  grantKind: OauthGrantKind,
  grantEnd: Date | null
): {
  access: MintedTokenRow;
  refresh: MintedTokenRow;
} {
  return {
    access: mintTokenRow(
      record.grant_id,
      "access",
      accessTtl(grantKind),
      null,
      grantEnd,
      grantKind
    ),
    refresh: mintTokenRow(
      record.grant_id,
      "refresh",
      refreshTtl(grantKind),
      linkAncestor ? record.id : null,
      // An MCP chain keeps its absolute expiry. A native chain is an
      // inactivity limit, so each rotation starts a new period, up to the
      // grant's end.
      earlierBound(
        grantKind === "native" ? null : new Date(record.expires_at),
        grantEnd
      ),
      grantKind
    )
  };
}

/** Whether a rotation verdict mints a pair linked to the presented row. */
function linksAncestor(verdict: RotationStep["verdict"]): boolean {
  return verdict === "rotate" || verdict === "replace_lost";
}

function rotated(
  access: MintedTokenRow,
  refresh: MintedTokenRow,
  grantId: string,
  grantKind: OauthGrantKind
): RefreshRotation {
  return {
    accessToken: rawToken(access),
    refreshToken: rawToken(refresh),
    expiresAt: access.expiresAt,
    grantId,
    grantKind
  };
}

function rotateSqlite(
  tx: DbTransaction,
  parsed: ParsedToken,
  now: number,
  grantEnd: Date | null
): RefreshRotation {
  if (getDbType() !== "sqlite") {
    throw new Error("Synchronous OAuth rotation requires SQLite");
  }
  const row = tx
    .select()
    .from(mcpOauthTokens)
    .where(
      and(eq(mcpOauthTokens.id, parsed.id), eq(mcpOauthTokens.kind, "refresh"))
    )
    .limit(1)
    .get();
  const successor: SuccessorRow | undefined = row
    ? tx
        .select({
          id: mcpOauthTokens.id,
          last_used_at: mcpOauthTokens.last_used_at
        })
        .from(mcpOauthTokens)
        .where(eq(mcpOauthTokens.rotated_from, parsed.id))
        .limit(1)
        .get()
    : undefined;
  const grantKind: OauthGrantKind = row
    ? (tx
        .select({ kind: mcpOauthGrants.kind })
        .from(mcpOauthGrants)
        .where(eq(mcpOauthGrants.id, row.grant_id))
        .limit(1)
        .get()?.kind ?? "mcp")
    : "mcp";
  const step = rotationStep(
    row as Record<string, unknown> | undefined,
    parsed,
    successor,
    grantKind,
    now,
    grantEnd
  );
  if (step.verdict === "unknown") return null;
  if (step.verdict === "reuse") {
    revokeGrantSync(tx, step.grantId);
    return { reuseDetected: true };
  }
  if (step.verdict === "grant_ended") {
    revokeGrantSync(tx, step.grantId);
    return null;
  }
  if (step.verdict === "expired") {
    tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.id, parsed.id)).run();
    return null;
  }
  if (step.verdict === "replace_lost") {
    tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.id, step.successorId)).run();
  }
  const { access, refresh } = rotationPair(
    step.record,
    linksAncestor(step.verdict),
    grantKind,
    grantEnd
  );
  // The refresh row goes first: the unique index on `rotated_from` makes it
  // the atomic claim on this rotation. Two concurrent presentations of the
  // same token both pass the successor check above, but only one insert
  // survives the constraint — the loser is a reuse presentation, classified
  // by `isRotatedFromConflict` and handled by the caller.
  tx.insert(mcpOauthTokens).values(tokenValues(refresh)).run();
  tx.insert(mcpOauthTokens).values(tokenValues(access)).run();
  if (step.verdict === "rotate") {
    tx.update(mcpOauthTokens)
      .set({ last_used_at: new Date(now).toISOString() })
      .where(eq(mcpOauthTokens.id, parsed.id))
      .run();
  }
  return rotated(access, refresh, step.record.grant_id, grantKind);
}

async function rotatePostgres(
  tx: DbTransaction,
  parsed: ParsedToken,
  now: number,
  grantEnd: Date | null
): Promise<RefreshRotation> {
  const rows = await tx
    .select()
    .from(mcpOauthTokens)
    .where(
      and(eq(mcpOauthTokens.id, parsed.id), eq(mcpOauthTokens.kind, "refresh"))
    )
    .limit(1);
  const successors: SuccessorRow[] = rows[0]
    ? await tx
        .select({
          id: mcpOauthTokens.id,
          last_used_at: mcpOauthTokens.last_used_at
        })
        .from(mcpOauthTokens)
        .where(eq(mcpOauthTokens.rotated_from, parsed.id))
        .limit(1)
    : [];
  const grantRows: Array<{ kind: OauthGrantKind }> = rows[0]
    ? await tx
        .select({ kind: mcpOauthGrants.kind })
        .from(mcpOauthGrants)
        .where(eq(mcpOauthGrants.id, rows[0].grant_id))
        .limit(1)
    : [];
  const grantKind: OauthGrantKind = grantRows[0]?.kind ?? "mcp";
  const step = rotationStep(
    rows[0] as Record<string, unknown> | undefined,
    parsed,
    successors[0],
    grantKind,
    now,
    grantEnd
  );
  if (step.verdict === "unknown") return null;
  if (step.verdict === "reuse") {
    await revokeGrantAsync(tx, step.grantId);
    return { reuseDetected: true };
  }
  if (step.verdict === "grant_ended") {
    await revokeGrantAsync(tx, step.grantId);
    return null;
  }
  if (step.verdict === "expired") {
    await tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.id, parsed.id));
    return null;
  }
  if (step.verdict === "replace_lost") {
    await tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.id, step.successorId));
  }
  const { access, refresh } = rotationPair(
    step.record,
    linksAncestor(step.verdict),
    grantKind,
    grantEnd
  );
  await tx.insert(mcpOauthTokens).values(tokenValues(refresh));
  await tx.insert(mcpOauthTokens).values(tokenValues(access));
  if (step.verdict === "rotate") {
    await tx
      .update(mcpOauthTokens)
      .set({ last_used_at: new Date(now).toISOString() })
      .where(eq(mcpOauthTokens.id, parsed.id));
  }
  return rotated(access, refresh, step.record.grant_id, grantKind);
}

function rawToken(row: MintedTokenRow): string {
  return `${row.prefix}${row.id}_${row.secret}`;
}

export class McpOauthToken extends DBModel {
  static override table = mcpOauthTokens;

  declare id: string;
  declare grant_id: string;
  declare kind: "access" | "refresh";
  declare secret_hash: string;
  declare expires_at: string;
  declare rotated_from: string | null;
  declare last_used_at: string | null;

  constructor(data: Record<string, unknown>) {
    super(data);
    this.rotated_from ??= null;
    this.last_used_at ??= null;
  }

  /**
   * Mint a fresh access+refresh pair for a grant. Returns the raw tokens —
   * the only time they exist in the clear, mirroring `AccessToken.mint`.
   */
  static async mintPair(
    grant_id: string,
    grantKind: OauthGrantKind = "mcp"
  ): Promise<{ accessToken: string; refreshToken: string; expiresAt: Date }> {
    // The pair is minted under the lock, from the grant row the lock read,
    // so both tokens end by the grant's end.
    const pairFor = (grant: LockedGrant | undefined) => {
      if (!grant || grant.revoked_at) return null;
      const grantEnd = grantEndsAt(grant.created_at);
      if (grantEnd !== null && grantEnd.getTime() <= Date.now()) return null;
      return {
        access: mintTokenRow(grant_id, "access", accessTtl(grantKind), null, grantEnd, grantKind),
        refresh: mintTokenRow(grant_id, "refresh", refreshTtl(grantKind), null, grantEnd, grantKind)
      };
    };
    const minted = await withLockedGrant(
      grant_id,
      (tx, grant) => {
        if (getDbType() !== "sqlite") throw new Error("Synchronous token minting requires SQLite");
        const pair = pairFor(grant);
        if (!pair) return null;
        tx.insert(mcpOauthTokens).values(tokenValues(pair.access)).run();
        tx.insert(mcpOauthTokens).values(tokenValues(pair.refresh)).run();
        return pair;
      },
      async (tx, grant) => {
        const pair = pairFor(grant);
        if (!pair) return null;
        await tx.insert(mcpOauthTokens).values(tokenValues(pair.access));
        await tx.insert(mcpOauthTokens).values(tokenValues(pair.refresh));
        return pair;
      }
    );
    if (!minted) {
      throw new Error(`OAuth grant ${grant_id} is revoked, ended or missing`);
    }
    const { access, refresh } = minted;
    return {
      accessToken: rawToken(access),
      refreshToken: rawToken(refresh),
      expiresAt: access.expiresAt
    };
  }

  /**
   * Full verification of a presented `nta_` token: parse, hash-compare,
   * expiry, and the grant behind it must still be active. An expired token
   * row is deleted on the way past — nothing else sweeps this table.
   */
  static async verifyAccess(
    token: string
  ): Promise<{ userId: string; grantId: string; resource: string; expiresAt: Date } | null> {
    return verifyAccessOfKind(token, "mcp");
  }

  /**
   * Full verification of a presented `ntd_` token: the same checks as
   * {@link verifyAccess}, against a grant of kind `native`. A token id of an
   * MCP grant presented under the native prefix, or the other way round, is
   * refused, so the prefix alone decides the audience.
   */
  static async verifyNativeAccess(
    token: string
  ): Promise<{ userId: string; grantId: string; resource: string; expiresAt: Date } | null> {
    return verifyAccessOfKind(token, "native");
  }


  /**
   * Rotate a refresh token: mint a fresh access+refresh pair, and link the
   * new refresh row back to the one it replaces via `rotated_from`. The old
   * row is never deleted — its continued presence, plus the successor link,
   * is exactly what makes reuse detectable: presenting it again finds a
   * successor already pointing back at it and revokes the whole grant.
   */
  static async rotateRefresh(token: string): Promise<RefreshRotation> {
    const parsed = parseToken(token, MCP_OAUTH_REFRESH_TOKEN_PREFIX);
    if (!parsed) return null;
    try {
      return await rotateOnce(parsed);
    } catch (err) {
      if (!isRotatedFromConflict(err)) throw err;
      // Another presentation of this same token claimed the rotation while
      // this one was in flight. The transaction rolled back and the winner has
      // committed, so a second pass sees the successor and decides between a
      // grace-window retry and reuse.
      try {
        return await rotateOnce(parsed);
      } catch (retryErr) {
        if (!isRotatedFromConflict(retryErr)) throw retryErr;
        const grantId = await grantIdOfToken(parsed.id);
        if (grantId) await revokeGrantCompletely(grantId);
        return { reuseDetected: true };
      }
    }
  }

  /**
   * The kind of the grant a presented refresh token names, or null when the
   * token is malformed or unknown. Reads no secret: it only lets the token
   * endpoint pick the gate before a rotation. The rotation still verifies the
   * token in full.
   */
  static async grantKindOfRefresh(token: string): Promise<OauthGrantKind | null> {
    const parsed = parseToken(token, MCP_OAUTH_REFRESH_TOKEN_PREFIX);
    if (!parsed) return null;
    const rows = await getPortableDb()
      .select({ kind: mcpOauthGrants.kind })
      .from(mcpOauthTokens)
      .innerJoin(mcpOauthGrants, eq(mcpOauthGrants.id, mcpOauthTokens.grant_id))
      .where(
        and(eq(mcpOauthTokens.id, parsed.id), eq(mcpOauthTokens.kind, "refresh"))
      )
      .limit(1);
    return rows[0]?.kind ?? null;
  }

  /** Delete every token row for a grant, under the grant's lock. */
  static async revokeGrantTokens(grant_id: string): Promise<void> {
    await withLockedGrant(
      grant_id,
      (tx) => {
        if (getDbType() !== "sqlite") throw new Error("Synchronous token deletion requires SQLite");
        tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.grant_id, grant_id)).run();
      },
      async (tx) => {
        await tx.delete(mcpOauthTokens).where(eq(mcpOauthTokens.grant_id, grant_id));
      }
    );
  }

  /**
   * Revoke a presented token (RFC 7009): `nta_` or `ntr_`. Returns whether
   * a matching row was found — the route always answers 200 either way.
   *
   * An access token deletes only its own row. A refresh token revokes the
   * whole grant (RFC 7009 §2.1): deleting just the presented row would
   * erase the `rotated_from` link that reuse detection depends on, letting
   * an exfiltrated *ancestor* refresh token rotate successfully after the
   * user "disconnected" the client.
   */
  static async revokeByRawToken(token: string): Promise<boolean> {
    const parsed =
      parseToken(token, MCP_OAUTH_ACCESS_TOKEN_PREFIX) ??
      parseToken(token, NATIVE_ACCESS_TOKEN_PREFIX) ??
      parseToken(token, MCP_OAUTH_REFRESH_TOKEN_PREFIX);
    if (!parsed) return false;
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(mcpOauthTokens)
      .where(eq(mcpOauthTokens.id, parsed.id))
      .limit(1);
    const row = rows[0];
    if (!row) return false;
    const record = new McpOauthToken(row as Record<string, unknown>);
    if (!digestsMatch(record.secret_hash, hashSecret(parsed.secret))) {
      return false;
    }
    if (record.kind === "refresh") {
      await revokeGrantCompletely(record.grant_id);
      return true;
    }
    await record.delete();
    return true;
  }
}

/**
 * Verify an access token of one grant kind: parse, hash-compare, expiry, and
 * an active grant of that kind. An expired token row is deleted on the way
 * past, since nothing else sweeps this table.
 */
async function verifyAccessOfKind(
  token: string,
  grantKind: OauthGrantKind
): Promise<{ userId: string; grantId: string; resource: string; expiresAt: Date } | null> {
  const parsed = parseToken(
    token,
    grantKind === "native"
      ? NATIVE_ACCESS_TOKEN_PREFIX
      : MCP_OAUTH_ACCESS_TOKEN_PREFIX
  );
  if (!parsed) return null;
  const db = getPortableDb();
  const rows = await db
    .select()
    .from(mcpOauthTokens)
    .where(
      and(
        eq(mcpOauthTokens.id, parsed.id),
        eq(mcpOauthTokens.kind, "access")
      )
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const record = new McpOauthToken(row as Record<string, unknown>);
  if (!digestsMatch(record.secret_hash, hashSecret(parsed.secret))) {
    return null;
  }
  if (isRowExpired(record.expires_at, Date.now())) {
    await record.delete();
    return null;
  }
  const grantRows = await db
    .select()
    .from(mcpOauthGrants)
    .where(eq(mcpOauthGrants.id, record.grant_id))
    .limit(1);
  const grantRow = grantRows[0];
  if (!grantRow) return null;
  const grant = new McpOauthGrant(grantRow as Record<string, unknown>);
  if (grant.revoked_at || grant.kind !== grantKind) return null;
  return {
    userId: grant.user_id,
    grantId: grant.id,
    resource: grant.resource,
    expiresAt: new Date(record.expires_at)
  };
}
