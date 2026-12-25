import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { drizzle, runSqliteTransaction } from "@nodetool-ai/models-core/node-sqlite";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { assets, jobs, secrets, workflows, resolveResourceId, type Repository, type ResourceDocument, type ResourceKind } from "@nodetool-ai/models-core";
import { migrateSqliteCore } from "./migrations.js";

const tables = { workflows, assets, jobs, secrets };

export interface SqliteRepositoryOptions {
  /**
   * Optional synchronous liveness guard invoked immediately before every SQLite
   * driver statement, including statements executed after an `await` inside
   * `list`, `get`, `put`, and `delete` (`A1R6-8`).
   */
  readonly beforeDriverOp?: () => void;
}

/** Open the lean repository using the same tables and codecs as the full server. */
export function createSqliteRepository(
  path: string,
  options?: SqliteRepositoryOptions
): Repository {
  const beforeDriverOp = options?.beforeDriverOp;
  beforeDriverOp?.();
  const client = new DatabaseSync(path);
  const db = drizzle(client);
  try {
    client.exec("PRAGMA busy_timeout = 5000");
    client.exec("PRAGMA journal_mode = WAL");
    beforeDriverOp?.();
    migrateSqliteCore(client);
  } catch (cause) {
    if (client.isOpen) { client.close(); }
    throw new Error("SQLite execution database migration failed", { cause });
  }
  async function list(kind: ResourceKind, userId: string): Promise<ResourceDocument[]> {
    const table = tables[kind];
    beforeDriverOp?.();
    const rows = db.select().from(table).where(eq(table.user_id, userId)).all();
    return rows;
  }
  function getSync(kind: ResourceKind, userId: string, id: string): ResourceDocument | null {
    const table = tables[kind];
    beforeDriverOp?.();
    if (!/^[0-9a-f]{12}$/.test(id)) {
      const rows = db.select().from(table).where(and(eq(table.user_id, userId), eq(table.id, id))).limit(1).all();
      return rows[0] ?? null;
    }
    const matches = db
      .select()
      .from(table)
      .where(
        and(
          eq(table.user_id, userId),
          sql`(${table.id} = ${id} OR (${table.id} GLOB ${`${id}*`} AND length(${table.id}) = 32 AND ${table.id} NOT GLOB '*[^0-9a-f]*'))`
        )
      )
      .orderBy(sql`CASE WHEN ${table.id} = ${id} THEN 0 ELSE 1 END`)
      .limit(2)
      .all();
    return resolveResourceId(matches, id);
  }
  async function get(kind: ResourceKind, userId: string, id: string): Promise<ResourceDocument | null> {
    return getSync(kind, userId, id);
  }
  return {
    list, get,
    async put(kind, userId, document) {
      if (!userId) { throw new Error("A resource owner is required"); }
      return runSqliteTransaction(client, () => {
        const existing = document.id ? getSync(kind, userId, document.id) : null;
        const id = existing?.id ?? (document.id || randomBytes(16).toString("hex"));
        const now = new Date().toISOString();
        const definedDocument: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(document)) {
          if (value !== undefined) {
            definedDocument[key] = value;
          }
        }
        const data: ResourceDocument = { ...existing, ...definedDocument, id, user_id: userId, created_at: existing?.created_at ?? now, updated_at: now };
        const table = tables[kind];
        const columns = getTableColumns(table);
        const values: Array<{ name: string; value: unknown }> = [];
        for (const [key, column] of Object.entries(columns)) {
          if (!(key in data)) { continue; }
          const value = data[key];
          values.push({ name: column.name, value: value == null ? null : column.mapToDriverValue(value) });
        }
        // Dynamic documents use the schema's own column codecs, including JSON graph columns.
        const names = sql.join(values.map(({ name }) => sql.identifier(name)), sql`, `);
        const parameters = sql.join(values.map(({ value }) => sql`${value}`), sql`, `);
        const updates = sql.join(values.filter(({ name }) => name !== "id" && name !== "created_at").map(({ name }) => sql`${sql.identifier(name)} = excluded.${sql.identifier(name)}`), sql`, `);
        const tableName = getTableConfig(table).name;
        beforeDriverOp?.();
        db.run(sql`INSERT INTO ${sql.identifier(tableName)} (${names}) VALUES (${parameters}) ON CONFLICT(id) DO UPDATE SET ${updates} WHERE ${sql.identifier(tableName)}.user_id = ${userId}`);
        const saved = getSync(kind, userId, id);
        if (!saved) { throw new Error("Resource ID is already owned by another user"); }
        return saved;
      }, "immediate");
    },
    async delete(kind, userId, id) {
      return runSqliteTransaction(client, () => {
        const existing = getSync(kind, userId, id);
        if (!existing) { return false; }
        const table = tables[kind];
        beforeDriverOp?.();
        const result = db.delete(table).where(and(eq(table.id, existing.id), eq(table.user_id, userId))).run();
        return Number(result.changes) > 0;
      }, "immediate");
    },
    close() { if (client.isOpen) { client.close(); } }
  };
}
