import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { and, eq, getTableColumns, isNotNull, isNull, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { getTableConfig, pgTable, pgSchema, text, type PgDatabase, type PgQueryResultHKT } from "drizzle-orm/pg-core";
import { postgresAssets, postgresJobs, postgresSecrets, postgresWorkflows, resolveResourceId, SQLITE_CORE_BASELINE_SQL, JOB_TRACE_MARKER_DDL, ASSET_FAVORITE_DDL, ASSET_WORKSPACE_PATH_DDL, ASSET_CONTENT_HASH_DDL, ASSET_REVISION_DDL, WORKFLOW_FILE_PATH_DDL, WORKFLOW_FILE_HASH_DDL, WORKFLOW_FILE_ERROR_DDL, WORKFLOW_LAST_WRITER_DDL, WORKFLOW_SCHEMA_VERSION_DDL, WORKFLOW_REVISION_DDL, type Repository, type ResourceDocument, type ResourceKind } from "@nodetool-ai/models-core";

const tables = { workflows: postgresWorkflows, assets: postgresAssets, jobs: postgresJobs, secrets: postgresSecrets };
const tracking = pgTable("_nodetool_core_migrations", { version: text("version").primaryKey(), applied_at: text("applied_at").notNull() });
const informationColumns = pgSchema("information_schema").table("columns", {
  table_schema: text("table_schema"), table_name: text("table_name"), column_name: text("column_name")
});

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
type LegacySketchAssetMetadata = { readonly sketchDocumentId: string };

function isLegacySketchAssetMetadata(value: JsonValue): value is LegacySketchAssetMetadata {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "sketchDocumentId" in value &&
    typeof value.sketchDocumentId === "string"
  );
}

async function migrate<T extends PgQueryResultHKT>(database: PgDatabase<T>): Promise<void> {
  await database.transaction(async db => {
    // Serialize concurrent startup attempts before reading or altering the schema.
    await db.execute(sql`SELECT pg_advisory_xact_lock(1719390529)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS _nodetool_core_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
    const applied = new Set((await db.select().from(tracking)).map(({ version }) => version));
    if (!applied.has("20261001_000000")) {
      const statements = SQLITE_CORE_BASELINE_SQL.split(";").map(statement => statement.trim()).filter(Boolean);
      for (const statement of statements.filter(value => value.startsWith("CREATE TABLE"))) {
        await db.execute(sql.raw(statement));
        const table = /^CREATE TABLE IF NOT EXISTS "([a-z_]+)"/.exec(statement)?.[1];
        if (!table) { throw new Error("Invalid frozen core table declaration"); }
        const existing = new Set((await db.select().from(informationColumns).where(and(eq(informationColumns.table_schema, "public"), eq(informationColumns.table_name, table)))).map(row => row.column_name));
        for (const line of statement.split("\n")) {
          const match = /^\s*"([a-z_]+)"\s+(.+?)(?:,)?$/.exec(line);
          if (!match) { continue; }
          const [, column, declaration] = match;
          if (!column || !declaration || existing.has(column)) { continue; }
          const definition = declaration.replace(/ PRIMARY KEY/g, "").replace(/ NOT NULL(?! DEFAULT)/g, "");
          await db.execute(sql`ALTER TABLE ${sql.identifier(table)} ADD COLUMN ${sql.identifier(column)} ${sql.raw(definition)}`);
        }
      }
      for (const statement of statements.filter(value => value.startsWith("CREATE INDEX") || value.startsWith("CREATE UNIQUE INDEX"))) { await db.execute(sql.raw(statement)); }
      await db.execute(sql`UPDATE nodetool_assets SET updated_at = created_at WHERE updated_at IS NULL`);
      const assetRows = await db
        .select({ id: postgresAssets.id, metadata: sql<string>`${postgresAssets.metadata}::text` })
        .from(postgresAssets)
        .where(and(isNull(postgresAssets.sketch_document_id), isNotNull(postgresAssets.metadata)));
      for (const row of assetRows) {
        let parsed: JsonValue;
        try {
          parsed = JSON.parse(row.metadata);
        } catch {
          // Skip historical rows whose metadata text is empty or not valid JSON.
          continue;
        }
        if (isLegacySketchAssetMetadata(parsed)) {
          await db.update(postgresAssets).set({ sketch_document_id: parsed.sketchDocumentId }).where(eq(postgresAssets.id, row.id));
        }
      }
      await db.insert(tracking).values({ version: "20261001_000000", applied_at: new Date().toISOString() });
    }
    for (const [version, table, column, declaration] of [
      ["20261004_000003", "nodetool_jobs", "has_run_trace", JOB_TRACE_MARKER_DDL],
      ["20261006_000000", "nodetool_assets", "favorite", ASSET_FAVORITE_DDL],
      ["20261117_000000", "nodetool_assets", "workspace_path", ASSET_WORKSPACE_PATH_DDL],
      // The SHA-256 of an asset's whole file, which a background job fills in.
      ["20261118_000000", "nodetool_assets", "content_hash", ASSET_CONTENT_HASH_DDL],
      // A project workflow is a JSON file in its project's folder, and the
      // row records the hash of the file content last synced with it.
      ["20261119_000000", "nodetool_workflows", "file_path", WORKFLOW_FILE_PATH_DDL],
      ["20261120_000000", "nodetool_workflows", "file_hash", WORKFLOW_FILE_HASH_DDL],
      // What the last reconcile found wrong with a workflow's file.
      ["20261121_000000", "nodetool_workflows", "file_error", WORKFLOW_FILE_ERROR_DDL],
      // The editing instance that wrote the stored revision, and the document
      // schema version it was written in.
      ["20261128_000000", "nodetool_workflows", "last_writer_instance", WORKFLOW_LAST_WRITER_DDL],
      ["20261128_000001", "nodetool_workflows", "schema_version", WORKFLOW_SCHEMA_VERSION_DDL],
      // Monotonic live revision counters for workflow and asset-backed documents.
      ["20261214_000001", "nodetool_workflows", "revision", WORKFLOW_REVISION_DDL],
      ["20261214_000002", "nodetool_assets", "revision", ASSET_REVISION_DDL]
    ]) {
      if (!version || !table || !column || !declaration || applied.has(version)) { continue; }
      const existing = await db.select().from(informationColumns).where(and(eq(informationColumns.table_schema, "public"), eq(informationColumns.table_name, table), eq(informationColumns.column_name, column)));
      if (existing.length === 0) { await db.execute(sql.raw(declaration)); }
      if (column === "has_run_trace") {
        const traceColumns = await db.select().from(informationColumns).where(and(eq(informationColumns.table_schema, "public"), eq(informationColumns.table_name, "nodetool_run_traces")));
        if (traceColumns.length > 0) {
          await db.execute(sql`UPDATE nodetool_jobs SET has_run_trace = 1 WHERE EXISTS (SELECT 1 FROM nodetool_run_traces t WHERE t.kind = 'workflow' AND t.source_id = nodetool_jobs.id AND t.user_id = nodetool_jobs.user_id)`);
        }
      }
      await db.insert(tracking).values({ version, applied_at: new Date().toISOString() });
    }
  });
}

/** Use an actual Drizzle PostgreSQL database, including an embedded PostgreSQL test engine. */
export async function createPostgresRepositoryFromDatabase<T extends PgQueryResultHKT>(db: PgDatabase<T>, close: () => void | Promise<void>): Promise<Repository> {
  await migrate(db);
  async function list(kind: ResourceKind, userId: string): Promise<ResourceDocument[]> {
    const table = tables[kind];
    return db.select().from(table).where(eq(table.user_id, userId));
  }
  async function getFrom(
    executor: PgDatabase<T>,
    kind: ResourceKind,
    userId: string,
    id: string,
    forUpdate = false
  ): Promise<ResourceDocument | null> {
    const table = tables[kind];
    const exactQuery = executor.select().from(table).where(and(eq(table.user_id, userId), eq(table.id, id))).limit(1);
    const exact = await (forUpdate ? exactQuery.for("update") : exactQuery);
    if (exact[0]) {
      return exact[0];
    }
    if (!/^[0-9a-f]{12}$/.test(id)) {
      return null;
    }
    const prefixQuery = executor
      .select()
      .from(table)
      .where(and(eq(table.user_id, userId), like(table.id, `${id}%`), sql`${table.id} ~ '^[0-9a-f]{32}$'`))
      .limit(2);
    const matches = await (forUpdate ? prefixQuery.for("update") : prefixQuery);
    return resolveResourceId(matches, id);
  }
  async function get(kind: ResourceKind, userId: string, id: string): Promise<ResourceDocument | null> {
    return getFrom(db, kind, userId, id);
  }
  return {
    get, list, close,
    async put(kind, userId, document) {
      if (!userId) { throw new Error("A resource owner is required"); }
      return db.transaction(async tx => {
        const existing = document.id ? await getFrom(tx, kind, userId, document.id, true) : null;
        const id = existing?.id ?? (document.id || randomBytes(16).toString("hex"));
        const now = new Date().toISOString();
        const definedDocument = Object.fromEntries(
          Object.entries(document).filter(([, value]) => value !== undefined)
        );
        const data: ResourceDocument = {
          ...existing,
          ...definedDocument,
          id,
          user_id: userId,
          created_at: existing?.created_at ?? now,
          updated_at: now
        };
        const table = tables[kind];
        const values = Object.entries(getTableColumns(table))
          .filter(([key]) => data[key] !== undefined)
          .map(([key, column]) => ({
            name: column.name,
            value: data[key] === null ? null : column.mapToDriverValue(data[key])
          }));
        const tableName = getTableConfig(table).name;
        const names = sql.join(values.map(({ name }) => sql.identifier(name)), sql`, `);
        const parameters = sql.join(values.map(({ value }) => sql`${value}`), sql`, `);
        const updates = sql.join(
          values
            .filter(({ name }) => name !== "id" && name !== "created_at")
            .map(({ name }) => sql`${sql.identifier(name)} = excluded.${sql.identifier(name)}`),
          sql`, `
        );
        await tx.execute(
          sql`INSERT INTO ${sql.identifier(tableName)} (${names}) VALUES (${parameters}) ON CONFLICT(id) DO UPDATE SET ${updates} WHERE ${sql.identifier(tableName)}.user_id = ${userId}`
        );
        const saved = await tx.select().from(table).where(and(eq(table.user_id, userId), eq(table.id, id))).limit(1);
        if (!saved[0]) { throw new Error("Resource ID is already owned by another user"); }
        return saved[0];
      });
    },
    async delete(kind, userId, id) {
      const table = tables[kind];
      if (!/^[0-9a-f]{12}$/.test(id)) {
        const deleted = await db
          .delete(table)
          .where(and(eq(table.id, id), eq(table.user_id, userId)))
          .returning({ id: table.id });
        return deleted.length > 0;
      }
      return db.transaction(async tx => {
        const existing = await getFrom(tx, kind, userId, id, true);
        if (!existing) { return false; }
        const deleted = await tx
          .delete(table)
          .where(and(eq(table.id, existing.id), eq(table.user_id, userId)))
          .returning({ id: table.id });
        return deleted.length > 0;
      });
    }
  };
}

/** Connect the independently installed PostgreSQL adapter and migrate execution tables. */
export async function createPostgresRepository(connectionString: string): Promise<Repository> {
  const client = postgres(connectionString);
  try { return await createPostgresRepositoryFromDatabase(drizzle(client), () => client.end()); }
  catch (cause) { await client.end(); throw new Error("PostgreSQL execution database startup failed", { cause }); }
}
