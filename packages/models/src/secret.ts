/**
 * Secret model – stores encrypted secrets per user.
 *
 * Port of Python's `nodetool.models.secret`.
 */

import { eq, and, inArray } from "drizzle-orm";
import {
  DBModel,
  createTimeOrderedUuid,
  type ModelChangeEvent,
  type ModelConstructor
} from "./base-model.js";
import { callDaemon, getPortableDb, isDaemonDb } from "./db-runtime.js";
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

/** Local single-user owner served by `nodetool-daemon`'s `secrets.*` service. */
const DAEMON_LOCAL_USER_ID = "1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDaemonNotFoundError(error: unknown): boolean {
  return isRecord(error) && error.code === "not_found";
}

function assertDaemonLocalOwner(userId: string): void {
  if (userId !== DAEMON_LOCAL_USER_ID) {
    throw new Error(
      `Daemon secrets are only available for local owner "${DAEMON_LOCAL_USER_ID}".`
    );
  }
}

async function listDaemonSecretNames(): Promise<string[]> {
  const reply = await callDaemon("secrets.list", {});
  const body = isRecord(reply.result) ? reply.result : {};
  if (Array.isArray(body.secrets)) {
    const names: string[] = [];
    for (const entry of body.secrets) {
      if (
        isRecord(entry) &&
        typeof entry.name === "string" &&
        entry.name.length > 0 &&
        entry.configured !== false
      ) {
        names.push(entry.name);
      }
    }
    return names;
  }
  if (Array.isArray(body.names)) {
    return body.names.filter(
      (name): name is string => typeof name === "string" && name.length > 0
    );
  }
  if (Array.isArray(body.items)) {
    const names: string[] = [];
    for (const entry of body.items) {
      if (!isRecord(entry)) continue;
      const name =
        typeof entry.name === "string"
          ? entry.name
          : typeof entry.key === "string"
            ? entry.key
            : "";
      if (name.length > 0) {
        names.push(name);
      }
    }
    return names;
  }
  return [];
}

function makeDaemonSecretInstance<T extends DBModel>(
  ctor: ModelConstructor<T>,
  userId: string,
  key: string,
  description = ""
): T {
  return new ctor({
    id: key,
    user_id: userId,
    key,
    encrypted_value: "",
    description
  });
}

function makeDaemonSecret(
  userId: string,
  key: string,
  description = ""
): Secret {
  return makeDaemonSecretInstance(Secret, userId, key, description);
}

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

  static override async create<T extends DBModel>(
    this: ModelConstructor<T>,
    data: Record<string, unknown>
  ): Promise<T> {
    if (isDaemonDb()) {
      throw new Error(
        "Secret.create is not supported on a daemon-backed database; use Secret.upsert instead."
      );
    }
    return super.create<T>(data);
  }

  static override async get<T extends DBModel>(
    this: ModelConstructor<T>,
    key: string | number
  ): Promise<T | null> {
    if (isDaemonDb()) {
      if (typeof key !== "string" || key.length === 0) {
        return null;
      }
      const names = await listDaemonSecretNames();
      return names.includes(key)
        ? makeDaemonSecretInstance(this, DAEMON_LOCAL_USER_ID, key)
        : null;
    }
    return super.get<T>(key);
  }

  static override async getMany<T extends DBModel>(
    this: ModelConstructor<T>,
    keys: readonly string[]
  ): Promise<T[]> {
    if (isDaemonDb()) {
      if (keys.length === 0) {
        return [];
      }
      const wanted = new Set(keys);
      const names = await listDaemonSecretNames();
      return names
        .filter((name) => wanted.has(name))
        .map((name) => makeDaemonSecretInstance(this, DAEMON_LOCAL_USER_ID, name));
    }
    return super.getMany<T>(keys);
  }

  static override async getForUser<T extends DBModel>(
    this: ModelConstructor<T>,
    userId: string,
    key: string
  ): Promise<T | null> {
    if (isDaemonDb()) {
      if (userId !== DAEMON_LOCAL_USER_ID) {
        return null;
      }
      const names = await listDaemonSecretNames();
      return names.includes(key)
        ? makeDaemonSecretInstance(this, userId, key)
        : null;
    }
    return super.getForUser<T>(userId, key);
  }

  override async insertIfAbsent(): Promise<boolean> {
    if (isDaemonDb()) {
      throw new Error(
        "Secret.insertIfAbsent is not supported on a daemon-backed database; use Secret.upsert instead."
      );
    }
    return super.insertIfAbsent();
  }

  override async save(): Promise<this> {
    if (isDaemonDb()) {
      throw new Error(
        "Secret.save is not supported on a daemon-backed database; use Secret.upsert instead."
      );
    }
    return super.save();
  }

  protected override async persist(event: ModelChangeEvent): Promise<this> {
    if (isDaemonDb()) {
      throw new Error(
        "Secret.save is not supported on a daemon-backed database; use Secret.upsert instead."
      );
    }
    return super.persist(event);
  }

  override async update(data: Partial<Record<string, unknown>>): Promise<this> {
    if (isDaemonDb()) {
      throw new Error(
        "Secret.update is not supported on a daemon-backed database; use Secret.upsert instead."
      );
    }
    return super.update(data);
  }

  override async reload(): Promise<this> {
    if (isDaemonDb()) {
      const found = await Secret.find(this.user_id, this.key);
      if (!found) {
        throw new Error(`Item not found: ${this.partitionValue()}`);
      }
      Object.assign(this, found);
      return this;
    }
    return super.reload();
  }

  override async delete(): Promise<void> {
    if (isDaemonDb()) {
      await Secret.deleteSecret(this.user_id, this.key);
      return;
    }
    return super.delete();
  }

  /** Find a secret by user_id and key. */
  static async find(userId: string, key: string): Promise<Secret | null> {
    if (isDaemonDb()) {
      if (userId !== DAEMON_LOCAL_USER_ID) {
        return null;
      }
      const names = await listDaemonSecretNames();
      return names.includes(key) ? makeDaemonSecret(userId, key) : null;
    }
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
    if (isDaemonDb()) {
      if (userId !== DAEMON_LOCAL_USER_ID) {
        return [];
      }
      const wanted = new Set(keys);
      const names = await listDaemonSecretNames();
      return names
        .filter((name) => wanted.has(name))
        .map((name) => makeDaemonSecret(userId, name));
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
    if (isDaemonDb()) {
      assertDaemonLocalOwner(opts.userId);
      await callDaemon("secrets.set", { name: opts.key, value: opts.value });
      return makeDaemonSecret(opts.userId, opts.key, opts.description ?? "");
    }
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
    if (isDaemonDb()) {
      throw new Error(
        "Secret.upsertEncrypted is not supported on a daemon-backed database; use Secret.upsert instead."
      );
    }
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
    if (isDaemonDb()) {
      if (userId !== DAEMON_LOCAL_USER_ID) {
        return false;
      }
      try {
        await callDaemon("secrets.remove", { name: key });
        return true;
      } catch (err) {
        if (isDaemonNotFoundError(err)) {
          return false;
        }
        throw err;
      }
    }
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
    if (isDaemonDb()) {
      if (userId !== DAEMON_LOCAL_USER_ID) {
        return [[], ""];
      }
      const names = await listDaemonSecretNames();
      const items = names
        .slice(0, limit + 1)
        .map((name) => makeDaemonSecret(userId, name));
      if (items.length <= limit) return [items, ""];
      items.pop();
      const cursor = items[items.length - 1]?.id ?? "";
      return [items, cursor];
    }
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
    if (isDaemonDb()) {
      const names = await listDaemonSecretNames();
      return names
        .slice(0, limit)
        .map((name) => makeDaemonSecret(DAEMON_LOCAL_USER_ID, name));
    }
    const db = getPortableDb();
    const rows = await db.select().from(secrets).limit(limit);
    return rows.map((r: Record<string, unknown>) => new Secret(r));
  }

  /** Get the decrypted plaintext value. */
  async getDecryptedValue(): Promise<string> {
    if (isDaemonDb()) {
      assertDaemonLocalOwner(this.user_id);
      const reply = await callDaemon("secrets.get", { name: this.key });
      const body = isRecord(reply.result) ? reply.result : {};
      if (typeof body.value === "string") {
        return body.value;
      }
      throw new Error(`Secret '${this.key}' not found in daemon secret store`);
    }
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
