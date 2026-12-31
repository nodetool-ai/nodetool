/**
 * OAuthCredential model – stores OAuth tokens for third-party services.
 *
 * Port of Python's `nodetool.models.oauth_credential`.
 */

import { eq, and, ne, desc, sql } from "drizzle-orm";
import {
  DBModel,
  ModelChangeEvent,
  ModelObserver,
  createStableUuid,
  createTimeOrderedUuid,
  nextUpdatedAtAfter
} from "./base-model.js";
import { getDatabase, getPortableDb, withTransaction } from "./db-runtime.js";
import { oauthCredentials } from "./schema/oauth-credentials.js";
import {
  encrypt,
  decrypt,
  decryptFernet,
  initMasterKey
} from "@nodetool-ai/security";

export class OAuthCredential extends DBModel {
  static override table = oauthCredentials;

  declare id: string;
  declare user_id: string;
  declare provider: string;
  declare account_id: string;
  declare encrypted_access_token: string;
  declare encrypted_refresh_token: string | null;
  declare username: string | null;
  declare token_type: string;
  declare scope: string | null;
  declare received_at: string;
  declare expires_at: string | null;
  declare created_at: string;
  declare updated_at: string;

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createTimeOrderedUuid();
    this.encrypted_refresh_token ??= null;
    this.username ??= null;
    this.scope ??= null;
    this.expires_at ??= null;
    this.token_type ??= "Bearer";
    this.received_at ??= now;
    this.created_at ??= now;
    this.updated_at ??= now;
  }

  override beforeSave(): void {
    this.updated_at = new Date().toISOString();
  }

  /** Upsert an OAuth credential. Encrypts tokens before storing. */
  static async upsert(opts: {
    user_id: string;
    provider: string;
    account_id: string;
    access_token: string;
    refresh_token?: string | null;
    username?: string | null;
    token_type: string;
    scope?: string | null;
    received_at: string;
    expires_at?: string | null;
  }): Promise<OAuthCredential> {
    const masterKey = await initMasterKey();
    const encryptedAccessToken = encrypt(
      masterKey,
      opts.user_id,
      opts.access_token
    );
    const encryptedRefreshToken = opts.refresh_token
      ? encrypt(masterKey, opts.user_id, opts.refresh_token)
      : null;

    const existing = await OAuthCredential.findByAccount(
      opts.user_id,
      opts.provider,
      opts.account_id
    );

    if (existing) {
      existing.encrypted_access_token = encryptedAccessToken;
      existing.encrypted_refresh_token =
        encryptedRefreshToken ?? existing.encrypted_refresh_token;
      existing.username = opts.username ?? existing.username;
      existing.token_type = opts.token_type;
      existing.scope = opts.scope ?? existing.scope;
      existing.received_at = opts.received_at;
      existing.expires_at = opts.expires_at ?? existing.expires_at;
      await existing.save();
      return existing;
    }

    return OAuthCredential.create<OAuthCredential>({
      user_id: opts.user_id,
      provider: opts.provider,
      account_id: opts.account_id,
      encrypted_access_token: encryptedAccessToken,
      encrypted_refresh_token: encryptedRefreshToken,
      username: opts.username ?? null,
      token_type: opts.token_type,
      scope: opts.scope ?? null,
      received_at: opts.received_at,
      expires_at: opts.expires_at ?? null
    });
  }

  /**
   * Atomically replace any stored credentials for `(user_id, provider)` with a
   * single credential row keyed by a deterministic primary key so concurrent
   * callbacks cannot create duplicates and a failed write rolls back cleanly
   * without removing the prior sign-in.
   */
  static async replaceSingleForUserAndProvider(opts: {
    user_id: string;
    provider: string;
    account_id: string;
    access_token: string;
    refresh_token?: string | null;
    username?: string | null;
    token_type: string;
    scope?: string | null;
    received_at: string;
    expires_at?: string | null;
  }): Promise<OAuthCredential> {
    const masterKey = await initMasterKey();
    const encryptedAccessToken = encrypt(
      masterKey,
      opts.user_id,
      opts.access_token
    );
    const encryptedRefreshToken = opts.refresh_token
      ? encrypt(masterKey, opts.user_id, opts.refresh_token)
      : null;

    const stableId = createStableUuid(
      "oauth-single",
      `${opts.user_id}\x00${opts.provider}`
    );
    const now = new Date().toISOString();
    const connection = getDatabase();

    let savedRow: Record<string, unknown>;
    let existed: boolean;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.oauthCredentials;
      const result = await withTransaction(async () => {
        const tx = getPortableDb();
        const existingRows = await tx
          .select()
          .from(table)
          .where(
            and(
              eq(table.user_id, opts.user_id),
              eq(table.provider, opts.provider)
            )
          );
        let latestUpdatedAt = "";
        let latestCreatedAt = "";
        for (const row of existingRows) {
          if (row.updated_at > latestUpdatedAt) {
            latestUpdatedAt = row.updated_at;
          }
          if (row.created_at > latestCreatedAt) {
            latestCreatedAt = row.created_at;
          }
        }
        const hadExisting = existingRows.length > 0;
        const createdAt = latestCreatedAt
          ? nextUpdatedAtAfter(latestCreatedAt)
          : now;
        const updatedAt = latestUpdatedAt
          ? nextUpdatedAtAfter(latestUpdatedAt)
          : createdAt;

        await tx
          .delete(table)
          .where(
            and(
              eq(table.user_id, opts.user_id),
              eq(table.provider, opts.provider),
              ne(table.id, stableId)
            )
          );

        const row = {
          id: stableId,
          user_id: opts.user_id,
          provider: opts.provider,
          account_id: opts.account_id,
          encrypted_access_token: encryptedAccessToken,
          encrypted_refresh_token: encryptedRefreshToken,
          username: opts.username ?? null,
          token_type: opts.token_type,
          scope: opts.scope ?? null,
          received_at: opts.received_at,
          expires_at: opts.expires_at ?? null,
          created_at: createdAt,
          updated_at: updatedAt
        };

        await tx
          .insert(table)
          .values(row)
          .onConflictDoUpdate({
            target: table.id,
            set: {
              account_id: row.account_id,
              encrypted_access_token: row.encrypted_access_token,
              encrypted_refresh_token: row.encrypted_refresh_token,
              username: row.username,
              token_type: row.token_type,
              scope: row.scope,
              received_at: row.received_at,
              expires_at: row.expires_at,
              created_at: row.created_at,
              updated_at: row.updated_at
            }
          });

        return { row, hadExisting };
      });
      savedRow = result.row;
      existed = result.hadExisting;
    } else {
      const table = connection.schema.oauthCredentials;
      const result = await connection.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`oauth-single:${opts.user_id}:${opts.provider}`}, 0))`
        );
        const existingRows = await tx
          .select()
          .from(table)
          .where(
            and(
              eq(table.user_id, opts.user_id),
              eq(table.provider, opts.provider)
            )
          )
          .for("update");
        let latestUpdatedAt = "";
        let latestCreatedAt = "";
        for (const row of existingRows) {
          if (row.updated_at > latestUpdatedAt) {
            latestUpdatedAt = row.updated_at;
          }
          if (row.created_at > latestCreatedAt) {
            latestCreatedAt = row.created_at;
          }
        }
        const hadExisting = existingRows.length > 0;
        const createdAt = latestCreatedAt
          ? nextUpdatedAtAfter(latestCreatedAt)
          : now;
        const updatedAt = latestUpdatedAt
          ? nextUpdatedAtAfter(latestUpdatedAt)
          : createdAt;

        await tx
          .delete(table)
          .where(
            and(
              eq(table.user_id, opts.user_id),
              eq(table.provider, opts.provider),
              ne(table.id, stableId)
            )
          );

        const row = {
          id: stableId,
          user_id: opts.user_id,
          provider: opts.provider,
          account_id: opts.account_id,
          encrypted_access_token: encryptedAccessToken,
          encrypted_refresh_token: encryptedRefreshToken,
          username: opts.username ?? null,
          token_type: opts.token_type,
          scope: opts.scope ?? null,
          received_at: opts.received_at,
          expires_at: opts.expires_at ?? null,
          created_at: createdAt,
          updated_at: updatedAt
        };

        await tx
          .insert(table)
          .values(row)
          .onConflictDoUpdate({
            target: table.id,
            set: {
              account_id: row.account_id,
              encrypted_access_token: row.encrypted_access_token,
              encrypted_refresh_token: row.encrypted_refresh_token,
              username: row.username,
              token_type: row.token_type,
              scope: row.scope,
              received_at: row.received_at,
              expires_at: row.expires_at,
              created_at: row.created_at,
              updated_at: row.updated_at
            }
          });

        return { row, hadExisting };
      });
      savedRow = result.row;
      existed = result.hadExisting;
    }

    const instance = new OAuthCredential(savedRow);
    ModelObserver.notify(
      instance,
      existed ? ModelChangeEvent.UPDATED : ModelChangeEvent.CREATED
    );
    return instance;
  }

  /** Find a credential by user, provider and account. */
  static async findByAccount(
    userId: string,
    provider: string,
    accountId: string
  ): Promise<OAuthCredential | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(oauthCredentials)
      .where(
        and(
          eq(oauthCredentials.user_id, userId),
          eq(oauthCredentials.provider, provider),
          eq(oauthCredentials.account_id, accountId)
        )
      )
      .limit(1);
    return row ? new OAuthCredential(row) : null;
  }

  /** List all credentials for a user and provider. */
  static async listForUserAndProvider(
    userId: string,
    provider: string
  ): Promise<OAuthCredential[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(oauthCredentials)
      .where(
        and(
          eq(oauthCredentials.user_id, userId),
          eq(oauthCredentials.provider, provider)
        )
      )
      .orderBy(desc(oauthCredentials.updated_at));
    return rows.map((r: Record<string, unknown>) => new OAuthCredential(r));
  }

  /** Create a new credential with encrypted tokens. */
  static async createEncrypted(opts: {
    user_id: string;
    provider: string;
    account_id: string;
    access_token: string;
    refresh_token?: string | null;
    username?: string | null;
    token_type?: string;
    scope?: string | null;
    received_at?: string;
    expires_at?: string | null;
  }): Promise<OAuthCredential> {
    const masterKey = await initMasterKey();
    const encryptedAccessToken = encrypt(
      masterKey,
      opts.user_id,
      opts.access_token
    );
    const encryptedRefreshToken = opts.refresh_token
      ? encrypt(masterKey, opts.user_id, opts.refresh_token)
      : null;

    return OAuthCredential.create<OAuthCredential>({
      user_id: opts.user_id,
      provider: opts.provider,
      account_id: opts.account_id,
      encrypted_access_token: encryptedAccessToken,
      encrypted_refresh_token: encryptedRefreshToken,
      username: opts.username ?? null,
      token_type: opts.token_type ?? "Bearer",
      scope: opts.scope ?? null,
      received_at: opts.received_at ?? new Date().toISOString(),
      expires_at: opts.expires_at ?? null
    });
  }

  /** Decrypt and return the access token. */
  async getDecryptedAccessToken(): Promise<string> {
    const masterKey = await initMasterKey();
    try {
      return decrypt(masterKey, this.user_id, this.encrypted_access_token);
    } catch {
      return decryptFernet(
        masterKey,
        this.user_id,
        this.encrypted_access_token
      );
    }
  }

  /** Decrypt and return the refresh token, or null if not set. */
  async getDecryptedRefreshToken(): Promise<string | null> {
    if (!this.encrypted_refresh_token) return null;
    const masterKey = await initMasterKey();
    try {
      return decrypt(masterKey, this.user_id, this.encrypted_refresh_token);
    } catch {
      return decryptFernet(
        masterKey,
        this.user_id,
        this.encrypted_refresh_token
      );
    }
  }

  /** Update tokens with new encrypted values. */
  async updateTokens(opts: {
    accessToken: string;
    refreshToken?: string | null;
    tokenType?: string;
    scope?: string | null;
    receivedAt?: string;
    expiresAt?: string | null;
  }): Promise<void> {
    const masterKey = await initMasterKey();
    this.encrypted_access_token = encrypt(
      masterKey,
      this.user_id,
      opts.accessToken
    );

    if (opts.refreshToken !== undefined && opts.refreshToken !== null) {
      this.encrypted_refresh_token = encrypt(
        masterKey,
        this.user_id,
        opts.refreshToken
      );
    }
    if (opts.tokenType !== undefined) {
      this.token_type = opts.tokenType;
    }
    if (opts.scope !== undefined) {
      this.scope = opts.scope;
    }
    this.received_at = opts.receivedAt ?? new Date().toISOString();
    if (opts.expiresAt !== undefined) {
      this.expires_at = opts.expiresAt;
    }

    await this.save();
  }

  /**
   * Conditionally persist refreshed tokens only when the row still exists with
   * the same identity and `updated_at` timestamp. Uses an `UPDATE ... WHERE`
   * statement so a delayed refresh can never resurrect a deleted or replaced
   * credential.
   *
   * Returns `true` if updated, `false` if the row was deleted or modified.
   */
  async updateTokensIfUnchanged(opts: {
    expectedUpdatedAt: string;
    accessToken: string;
    refreshToken?: string | null;
    tokenType?: string;
    scope?: string | null;
    receivedAt?: string;
    expiresAt: string | null;
  }): Promise<boolean> {
    const masterKey = await initMasterKey();
    const encryptedAccessToken = encrypt(
      masterKey,
      this.user_id,
      opts.accessToken
    );
    const encryptedRefreshToken =
      opts.refreshToken !== undefined && opts.refreshToken !== null
        ? encrypt(masterKey, this.user_id, opts.refreshToken)
        : undefined;

    const nextUpdatedAt = nextUpdatedAtAfter(opts.expectedUpdatedAt);
    const receivedAt = opts.receivedAt ?? nextUpdatedAt;
    const tokenType = opts.tokenType ?? this.token_type;

    const patch: {
      encrypted_access_token: string;
      encrypted_refresh_token?: string;
      token_type: string;
      scope?: string | null;
      received_at: string;
      expires_at: string | null;
      updated_at: string;
    } = {
      encrypted_access_token: encryptedAccessToken,
      token_type: tokenType,
      received_at: receivedAt,
      expires_at: opts.expiresAt,
      updated_at: nextUpdatedAt
    };
    if (encryptedRefreshToken !== undefined) {
      patch.encrypted_refresh_token = encryptedRefreshToken;
    }
    if (opts.scope !== undefined) {
      patch.scope = opts.scope;
    }

    const connection = getDatabase();
    let updatedCount: number;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.oauthCredentials;
      const updated = await getPortableDb()
        .update(table)
        .set(patch)
        .where(
          and(
            eq(table.id, this.id),
            eq(table.user_id, this.user_id),
            eq(table.provider, this.provider),
            eq(table.account_id, this.account_id),
            eq(table.updated_at, opts.expectedUpdatedAt)
          )
        )
        .returning({ id: table.id });
      updatedCount = updated.length;
    } else {
      const table = connection.schema.oauthCredentials;
      const updated = await connection.db
        .update(table)
        .set(patch)
        .where(
          and(
            eq(table.id, this.id),
            eq(table.user_id, this.user_id),
            eq(table.provider, this.provider),
            eq(table.account_id, this.account_id),
            eq(table.updated_at, opts.expectedUpdatedAt)
          )
        )
        .returning({ id: table.id });
      updatedCount = updated.length;
    }

    if (updatedCount === 0) {
      return false;
    }

    this.encrypted_access_token = encryptedAccessToken;
    if (encryptedRefreshToken !== undefined) {
      this.encrypted_refresh_token = encryptedRefreshToken;
    }
    this.token_type = tokenType;
    if (opts.scope !== undefined) {
      this.scope = opts.scope;
    }
    this.received_at = receivedAt;
    this.expires_at = opts.expiresAt;
    this.updated_at = nextUpdatedAt;
    ModelObserver.notify(this, ModelChangeEvent.UPDATED);
    return true;
  }

  /**
   * Conditionally delete this credential only when the row still represents the
   * same sign-in (`id`, `user_id`, `provider`, `account_id`, `created_at`),
   * atomically returning the deleted row (with the latest persisted tokens) or
   * `null` if it was already removed or replaced.
   *
   * Matching `created_at` (immutable across token refreshes, strictly advanced
   * on replacement sign-ins) ensures a concurrent token refresh cannot block
   * disconnect and returning the deleted row ensures remote revocation receives
   * the most recently rotated token while still protecting newer replacement
   * sign-ins that share the same deterministic primary key.
   */
  async deleteIfSameSignIn(
    expectedCreatedAt: string
  ): Promise<OAuthCredential | null> {
    const connection = getDatabase();
    let deletedRow: Record<string, unknown> | undefined;

    if (connection.dialect === "sqlite") {
      const table = connection.schema.oauthCredentials;
      const [row] = await getPortableDb()
        .delete(table)
        .where(
          and(
            eq(table.id, this.id),
            eq(table.user_id, this.user_id),
            eq(table.provider, this.provider),
            eq(table.account_id, this.account_id),
            eq(table.created_at, expectedCreatedAt)
          )
        )
        .returning();
      deletedRow = row as Record<string, unknown> | undefined;
    } else {
      const table = connection.schema.oauthCredentials;
      const [row] = await connection.db
        .delete(table)
        .where(
          and(
            eq(table.id, this.id),
            eq(table.user_id, this.user_id),
            eq(table.provider, this.provider),
            eq(table.account_id, this.account_id),
            eq(table.created_at, expectedCreatedAt)
          )
        )
        .returning();
      deletedRow = row as Record<string, unknown> | undefined;
    }

    if (!deletedRow) {
      return null;
    }

    const deleted = new OAuthCredential(deletedRow);
    ModelObserver.notify(deleted, ModelChangeEvent.DELETED);
    return deleted;
  }

  /** Return a safe dictionary representation without encrypted tokens. */
  toSafeObject() {
    return {
      id: this.id,
      user_id: this.user_id,
      provider: this.provider,
      account_id: this.account_id,
      username: this.username,
      token_type: this.token_type,
      scope: this.scope,
      received_at: this.received_at,
      expires_at: this.expires_at,
      created_at: this.created_at,
      updated_at: this.updated_at
    };
  }
}
