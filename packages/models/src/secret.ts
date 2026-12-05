/**
 * Secret model – stores encrypted secrets per user.
 *
 * Port of Python's `nodetool.models.secret`.
 */

import { eq, and, inArray } from "drizzle-orm";
import { DBModel, createTimeOrderedUuid } from "./base-model.js";
import { getPortableDb } from "./db-runtime.js";
import { secrets } from "./schema/secrets.js";
import {
  encryptFernet,
  decrypt,
  decryptFernet,
  initMasterKey
} from "@nodetool-ai/security";
import { createLogger } from "@nodetool-ai/config";
import { resolveUserSecretValue } from "./onepassword.js";

const log = createLogger("nodetool.models.secret");

export class Secret extends DBModel {
  static override table = secrets;

  declare id: string;
  declare user_id: string;
  declare key: string;
  declare encrypted_value: string;
  declare description: string;
  declare created_at: string;
  declare updated_at: string;

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createTimeOrderedUuid();
    this.description ??= "";
    this.created_at ??= now;
    this.updated_at ??= now;
  }

  override beforeSave(): void {
    this.updated_at = new Date().toISOString();
  }

  /** Find a secret by user_id and key. */
  static async find(userId: string, key: string): Promise<Secret | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(secrets)
      .where(and(eq(secrets.user_id, userId), eq(secrets.key, key)))
      .limit(1);
    return row ? new Secret(row) : null;
  }

  /** Read the requested keys within one caller's secret store. */
  static async findByKeys(userId: string, keys: readonly string[]): Promise<Secret[]> {
    if (keys.length === 0) {
      return [];
    }
    const rows = await getPortableDb()
      .select()
      .from(secrets)
      .where(and(eq(secrets.user_id, userId), inArray(secrets.key, [...new Set(keys)])));
    return rows.map((row) => new Secret(row));
  }

  /** Create or update a secret. Encrypts the plaintext value before storing. */
  static async upsert(opts: {
    userId: string;
    key: string;
    value: string;
    description?: string;
  }): Promise<Secret> {
    // Use the async master-key resolver so a fresh process that has not
    // pre-initialized the keychain still encrypts with the same persistent
    // key that decryption (Secret.getDecryptedValue) will later load. The
    // sync getMasterKey() would silently auto-generate a one-shot key here
    // and leave the encrypted value undecryptable on the next launch.
    const masterKey = await initMasterKey();
    const encryptedValue = encryptFernet(masterKey, opts.userId, opts.value);
    const now = new Date().toISOString();

    const existing = await Secret.find(opts.userId, opts.key);

    if (existing) {
      existing.encrypted_value = encryptedValue;
      existing.updated_at = now;
      if (opts.description !== undefined) {
        existing.description = opts.description ?? "";
      }
      await existing.save();
      return existing;
    }

    return Secret.create<Secret>({
      id: createTimeOrderedUuid(),
      user_id: opts.userId,
      key: opts.key,
      encrypted_value: encryptedValue,
      description: opts.description ?? "",
      created_at: now,
      updated_at: now
    });
  }

  /** Create or update a secret with a pre-encrypted value (no re-encryption). */
  static async upsertEncrypted(opts: {
    userId: string;
    key: string;
    encryptedValue: string;
    description?: string;
  }): Promise<Secret> {
    const now = new Date().toISOString();
    const existing = await Secret.find(opts.userId, opts.key);

    if (existing) {
      existing.encrypted_value = opts.encryptedValue;
      existing.updated_at = now;
      if (opts.description !== undefined) {
        existing.description = opts.description ?? "";
      }
      await existing.save();
      return existing;
    }

    return Secret.create<Secret>({
      id: createTimeOrderedUuid(),
      user_id: opts.userId,
      key: opts.key,
      encrypted_value: opts.encryptedValue,
      description: opts.description ?? "",
      created_at: now,
      updated_at: now
    });
  }

  /** Delete a secret by user_id and key. */
  static async deleteSecret(userId: string, key: string): Promise<boolean> {
    const secret = await Secret.find(userId, key);
    if (secret) {
      await secret.delete();
      return true;
    }
    return false;
  }

  /** List all secrets for a user. */
  static async listForUser(
    userId: string,
    limit = 100
  ): Promise<[Secret[], string]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(secrets)
      .where(eq(secrets.user_id, userId))
      .limit(limit + 1);

    const items = rows.map((r: Record<string, unknown>) => new Secret(r));
    if (items.length <= limit) return [items, ""];
    items.pop();
    const cursor = items[items.length - 1]?.id ?? "";
    return [items, cursor];
  }

  /** List all secrets across all users (admin only). */
  static async listAll(limit = 1000): Promise<Secret[]> {
    const db = getPortableDb();
    const rows = await db.select().from(secrets).limit(limit);
    return rows.map((r: Record<string, unknown>) => new Secret(r));
  }

  /** Get the decrypted plaintext value. */
  async getDecryptedValue(): Promise<string> {
    const masterKey = await initMasterKey();
    try {
      return decrypt(masterKey, this.user_id, this.encrypted_value);
    } catch {
      try {
        return decryptFernet(masterKey, this.user_id, this.encrypted_value);
      } catch (fernetErr) {
        log.error("Both AES-GCM and Fernet decryption failed", {
          key: this.key,
          userId: this.user_id,
          fernetError: String(fernetErr)
        });
        throw fernetErr;
      }
    }
  }

  /**
   * Get the value to use at runtime. Same as getDecryptedValue() unless the
   * stored value is a 1Password reference (`op://...`), which is resolved
   * through 1Password, or reads as null where references are not allowed.
   * Settings screens that show or edit the stored value keep
   * getDecryptedValue().
   */
  async getResolvedValue(): Promise<string | null> {
    return resolveUserSecretValue(
      this.key,
      await this.getDecryptedValue(),
      this.user_id
    );
  }

  /** Return a safe dictionary representation without the encrypted value. */
  toSafeObject() {
    return {
      id: this.id,
      user_id: this.user_id,
      key: this.key,
      description: this.description,
      created_at: this.created_at,
      updated_at: this.updated_at
    };
  }
}
