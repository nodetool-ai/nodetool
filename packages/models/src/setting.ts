/**
 * Setting model – stores unencrypted settings per user.
 *
 * Parallel to Secret but without encryption – for non-secret config
 * like paths, autosave settings, etc.
 */

import { eq, and, sql } from "drizzle-orm";
import {
  DBModel,
  ModelChangeEvent,
  ModelObserver,
  createTimeOrderedUuid
} from "./base-model.js";
import { getDatabase, getPortableDb, withTransaction } from "./db-runtime.js";
import { appSettings } from "./schema/settings.js";

export class Setting extends DBModel {
  static override table = appSettings;

  declare id: string;
  declare user_id: string;
  declare key: string;
  declare value: string;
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

  /** Find a setting by user_id and key. */
  static async find(userId: string, key: string): Promise<Setting | null> {
    const db = getPortableDb();
    const [row] = await db
      .select()
      .from(appSettings)
      .where(and(eq(appSettings.user_id, userId), eq(appSettings.key, key)))
      .limit(1);
    return row ? new Setting(row) : null;
  }

  /** Create or update a setting. Value is stored as plaintext. */
  static async upsert(opts: {
    userId: string;
    key: string;
    value: string;
    description?: string;
  }): Promise<Setting> {
    const now = new Date().toISOString();
    const candidateId = createTimeOrderedUuid();
    const rowValues = {
      id: candidateId,
      user_id: opts.userId,
      key: opts.key,
      value: opts.value,
      description: opts.description ?? "",
      created_at: now,
      updated_at: now
    };
    const updateSet: { value: string; updated_at: string; description?: string } = {
      value: opts.value,
      updated_at: now
    };
    if (opts.description !== undefined) {
      updateSet.description = opts.description ?? "";
    }

    const [written] = await getPortableDb()
      .insert(appSettings)
      .values(rowValues)
      .onConflictDoUpdate({
        target: [appSettings.user_id, appSettings.key],
        set: updateSet
      })
      .returning();

    if (!written) {
      throw new Error(`Setting upsert returned no row for (${opts.userId}, ${opts.key})`);
    }
    const setting = new Setting(written);
    ModelObserver.notify(
      setting,
      setting.id === candidateId ? ModelChangeEvent.CREATED : ModelChangeEvent.UPDATED
    );
    return setting;
  }

  /**
   * Upsert `writes` in one transaction, but only while the user's setting
   * `guard.key` still holds `guard.expected` (null: no row). Returns false,
   * with nothing written, when it does not.
   */
  static async upsertManyIf(
    userId: string,
    guard: { key: string; expected: string | null },
    writes: Array<{ key: string; value: string }>
  ): Promise<boolean> {
    const now = new Date().toISOString();
    const rows = writes.map((write) => ({
      id: createTimeOrderedUuid(),
      user_id: userId,
      key: write.key,
      value: write.value,
      description: "",
      created_at: now,
      updated_at: now
    }));
    const connection = getDatabase();
    if (connection.dialect === "sqlite") {
      const table = connection.schema.appSettings;
      const owner = and(eq(table.user_id, userId), eq(table.key, guard.key));
      return withTransaction(async (): Promise<boolean> => {
        const tx = getPortableDb();
        const [current] = await tx.select({ value: table.value }).from(table)
          .where(owner).limit(1);
        if ((current?.value ?? null) !== guard.expected) return false;
        for (const row of rows) {
          await tx.insert(table).values(row).onConflictDoUpdate({
            target: [table.user_id, table.key],
            set: { value: row.value, updated_at: now }
          });
        }
        return true;
      });
    }
    const table = connection.schema.appSettings;
    const owner = and(eq(table.user_id, userId), eq(table.key, guard.key));
    return connection.db.transaction(async (tx): Promise<boolean> => {
      // Serialize concurrent conditional updates on this (user, guard.key),
      // including the absent-row case where SELECT ... FOR UPDATE locks nothing.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`setting:${userId}:${guard.key}`}, 0))`
      );
      const [current] = await tx.select({ value: table.value }).from(table)
        .where(owner).limit(1).for("update");
      if ((current?.value ?? null) !== guard.expected) return false;

      if (guard.expected === null) {
        // Claim an absent guard atomically with ON CONFLICT DO NOTHING so even
        // a writer outside upsertManyIf (e.g. Setting.upsert) cannot be
        // overwritten if it inserted the guard concurrently.
        let guardRowIndex = -1;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i]!.key === guard.key) {
            guardRowIndex = i;
            break;
          }
        }
        if (guardRowIndex >= 0) {
          const guardRow = rows[guardRowIndex]!;
          const [claimed] = await tx
            .insert(table)
            .values(guardRow)
            .onConflictDoNothing({ target: [table.user_id, table.key] })
            .returning({ id: table.id });
          if (!claimed) return false;
        }
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]!;
          if (row.key === guard.key) continue;
          await tx.insert(table).values(row).onConflictDoUpdate({
            target: [table.user_id, table.key],
            set: { value: row.value, updated_at: now }
          });
        }
        return true;
      }

      for (const row of rows) {
        await tx.insert(table).values(row).onConflictDoUpdate({
          target: [table.user_id, table.key],
          set: { value: row.value, updated_at: now }
        });
      }
      return true;
    });
  }

  /** Delete a setting by user_id and key. */
  static async deleteSetting(userId: string, key: string): Promise<boolean> {
    const setting = await Setting.find(userId, key);
    if (setting) {
      await setting.delete();
      return true;
    }
    return false;
  }

  /** List all settings for a user. */
  static async listForUser(userId: string): Promise<Setting[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.user_id, userId));
    return rows.map((r: Record<string, unknown>) => new Setting(r));
  }

  /**
   * Every user's setting under `key`. Deliberately not user-scoped, for
   * startup jobs, so it must never back a request handler.
   */
  static async listByKey(key: string): Promise<Setting[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, key));
    return rows.map((r: Record<string, unknown>) => new Setting(r));
  }

  /** Get the plaintext value. */
  getValue(): string {
    return this.value;
  }
}
