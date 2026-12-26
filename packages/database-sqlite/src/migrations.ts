import { DatabaseSync } from "node:sqlite";
import { SQLITE_CORE_BASELINE_SQL, JOB_TRACE_MARKER_DDL, ASSET_FAVORITE_DDL, ASSET_WORKSPACE_PATH_DDL, ASSET_CONTENT_HASH_DDL, ASSET_REVISION_DDL, WORKFLOW_FILE_PATH_DDL, WORKFLOW_FILE_HASH_DDL, WORKFLOW_FILE_ERROR_DDL, WORKFLOW_LAST_WRITER_DDL, WORKFLOW_SCHEMA_VERSION_DDL, WORKFLOW_REVISION_DDL } from "@nodetool-ai/models-core";
import { runSqliteTransaction, sqlitePragma } from "@nodetool-ai/models-core/node-sqlite";

interface ColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
}

const coreTables = ["nodetool_workflows", "nodetool_assets", "nodetool_jobs", "nodetool_secrets"];

function columns(sqlite: DatabaseSync, table: string): ColumnInfo[] {
  return sqlitePragma<ColumnInfo>(sqlite, `table_info("${table}")`);
}

function hasColumn(sqlite: DatabaseSync, table: string, column: string): boolean {
  return columns(sqlite, table).some(({ name }) => name === column);
}

function hasTable(sqlite: DatabaseSync, table: string): boolean {
  return sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
}

function applyCoreBaseline(sqlite: DatabaseSync): void {
  const statements = SQLITE_CORE_BASELINE_SQL.split(";").map((statement) => statement.trim()).filter(Boolean);
  sqlite.exec(statements.filter((statement) => statement.startsWith("CREATE TABLE")).join(";"));
  const frozen = new DatabaseSync(":memory:");
  try {
    frozen.exec(SQLITE_CORE_BASELINE_SQL);
    for (const table of coreTables) {
      const existing = new Set(columns(sqlite, table).map(({ name }) => name));
      for (const column of columns(frozen, table)) {
        if (existing.has(column.name)) { continue; }
        // Match the full server's frozen additive compatibility repair: SQLite
        // cannot add a required historical column without a constant default.
        const definition = column.type + (column.notnull && column.dflt_value !== null ? ` NOT NULL DEFAULT ${column.dflt_value}` : "");
        sqlite.exec(`ALTER TABLE "${table}" ADD COLUMN "${column.name}" ${definition}`);
      }
    }
    sqlite.exec(statements.filter((statement) => statement.startsWith("CREATE INDEX") || statement.startsWith("CREATE UNIQUE INDEX")).join(";"));
  } finally { frozen.close(); }
}

/** Apply only execution-table compatibility work without claiming full feature migrations. */
export function migrateSqliteCore(sqlite: DatabaseSync): void {
  runSqliteTransaction(sqlite, () => {
    sqlite.exec("CREATE TABLE IF NOT EXISTS _nodetool_core_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
    const migrations = [
      {
        version: "20261001_000000",
        up() {
          applyCoreBaseline(sqlite);
          sqlite.exec("UPDATE nodetool_assets SET updated_at = created_at WHERE updated_at IS NULL");
          sqlite.exec(`UPDATE nodetool_assets SET sketch_document_id = json_extract(metadata, '$.sketchDocumentId')
            WHERE sketch_document_id IS NULL AND metadata IS NOT NULL AND json_valid(metadata)
            AND json_extract(metadata, '$.sketchDocumentId') IS NOT NULL`);
        }
      },
      {
        version: "20261004_000003",
        up() {
          if (!hasColumn(sqlite, "nodetool_jobs", "has_run_trace")) { sqlite.exec(JOB_TRACE_MARKER_DDL); }
          if (hasTable(sqlite, "nodetool_run_traces")) {
            sqlite.exec("UPDATE nodetool_jobs SET has_run_trace = 1 WHERE EXISTS (SELECT 1 FROM nodetool_run_traces t WHERE t.kind = 'workflow' AND t.source_id = nodetool_jobs.id AND t.user_id = nodetool_jobs.user_id)");
          }
        }
      },
      {
        version: "20261006_000000",
        up() {
          if (!hasColumn(sqlite, "nodetool_assets", "favorite")) { sqlite.exec(ASSET_FAVORITE_DDL); }
        }
      },
      {
        version: "20261117_000000",
        up() {
          if (!hasColumn(sqlite, "nodetool_assets", "workspace_path")) { sqlite.exec(ASSET_WORKSPACE_PATH_DDL); }
        }
      },
      {
        // The SHA-256 of an asset's whole file, which a background job fills in.
        version: "20261118_000000",
        up() {
          if (!hasColumn(sqlite, "nodetool_assets", "content_hash")) { sqlite.exec(ASSET_CONTENT_HASH_DDL); }
        }
      },
      {
        // A project workflow is a JSON file in its project's folder.
        version: "20261119_000000",
        up() {
          if (!hasColumn(sqlite, "nodetool_workflows", "file_path")) { sqlite.exec(WORKFLOW_FILE_PATH_DDL); }
        }
      },
      {
        // The hash of the workflow file content last synced with the row.
        version: "20261120_000000",
        up() {
          if (!hasColumn(sqlite, "nodetool_workflows", "file_hash")) { sqlite.exec(WORKFLOW_FILE_HASH_DDL); }
        }
      },
      {
        // What the last reconcile found wrong with a workflow's file.
        version: "20261121_000000",
        up() {
          if (!hasColumn(sqlite, "nodetool_workflows", "file_error")) { sqlite.exec(WORKFLOW_FILE_ERROR_DDL); }
        }
      },
      {
        // The editing instance that wrote the stored revision.
        version: "20261128_000000",
        up() {
          if (!hasColumn(sqlite, "nodetool_workflows", "last_writer_instance")) { sqlite.exec(WORKFLOW_LAST_WRITER_DDL); }
        }
      },
      {
        // The document schema version the stored graph was written in.
        version: "20261128_000001",
        up() {
          if (!hasColumn(sqlite, "nodetool_workflows", "schema_version")) { sqlite.exec(WORKFLOW_SCHEMA_VERSION_DDL); }
        }
      },
      {
        // Monotonic live revision counter for workflow documents.
        version: "20261214_000001",
        up() {
          if (!hasColumn(sqlite, "nodetool_workflows", "revision")) { sqlite.exec(WORKFLOW_REVISION_DDL); }
        }
      },
      {
        // Monotonic live revision counter for asset-backed documents.
        version: "20261214_000002",
        up() {
          if (!hasColumn(sqlite, "nodetool_assets", "revision")) { sqlite.exec(ASSET_REVISION_DDL); }
        }
      }
    ];
    for (const migration of migrations) {
      if (sqlite.prepare("SELECT version FROM _nodetool_core_migrations WHERE version = ?").get(migration.version)) { continue; }
      migration.up();
      sqlite.prepare("INSERT INTO _nodetool_core_migrations (version, applied_at) VALUES (?, ?)").run(migration.version, new Date().toISOString());
    }
  }, "immediate");
}
