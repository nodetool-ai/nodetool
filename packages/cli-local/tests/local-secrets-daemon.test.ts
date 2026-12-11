import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonClient, DaemonError } from "@nodetool-ai/daemon-client";
import type {
  DaemonSqlDatabase,
  DaemonSqlExecResult,
  DaemonSqlQueryResult,
  DaemonSqlSavepointAction,
  DaemonSqlTxLease,
  DaemonSqlValue
} from "@nodetool-ai/models-core/daemon-sqlite";
import {
  Setting,
  clearSecretCache,
  type DaemonCloseableSqlClient
} from "@nodetool-ai/models";
import { closeLocalDb, setupLocalDb } from "../src/local-db.js";
import { resolveLocalSecret } from "../src/local-secrets.js";

function createDaemonBackedTestClient(initialSecrets: Record<string, string>) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE nodetool_settings (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, key)
    );
  `);
  const secrets = new Map<string, string>(Object.entries(initialSecrets));
  const sqlStatements: string[] = [];

  const toParams = (params?: readonly DaemonSqlValue[]): SQLInputValue[] =>
    (params ?? []).map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));

  const client: DaemonCloseableSqlClient = {
    async sqlQuery(
      sqlText: string,
      params?: readonly DaemonSqlValue[],
      _options?: { txId?: string; database?: DaemonSqlDatabase }
    ): Promise<DaemonSqlQueryResult> {
      sqlStatements.push(sqlText);
      const stmt = sqlite.prepare(sqlText);
      const columns = stmt.columns().map((c) => c.name);
      stmt.setReturnArrays(true);
      const rows = stmt.all(...toParams(params)) as DaemonSqlValue[][];
      return { columns, rows };
    },
    async sqlExec(
      sqlText: string,
      params?: readonly DaemonSqlValue[],
      _options?: { txId?: string; database?: DaemonSqlDatabase }
    ): Promise<DaemonSqlExecResult> {
      sqlStatements.push(sqlText);
      const stmt = sqlite.prepare(sqlText);
      const cols = stmt.columns().map((c) => c.name);
      if (cols.length > 0) {
        stmt.setReturnArrays(true);
        const rows = stmt.all(...toParams(params)) as DaemonSqlValue[][];
        return { changes: rows.length, lastInsertRowid: 0, columns: cols, rows };
      }
      const info = stmt.run(...toParams(params));
      return { changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) };
    },
    async sqlTxBegin(): Promise<DaemonSqlTxLease> {
      sqlite.exec("BEGIN IMMEDIATE");
      return { txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 };
    },
    async sqlTxSavepoint(
      _txId: string,
      action: DaemonSqlSavepointAction,
      name: string
    ): Promise<void> {
      if (action === "create") sqlite.exec(`SAVEPOINT ${name}`);
      else if (action === "release") sqlite.exec(`RELEASE SAVEPOINT ${name}`);
      else sqlite.exec(`ROLLBACK TO SAVEPOINT ${name}`);
    },
    async sqlTxCommit(): Promise<void> {
      sqlite.exec("COMMIT");
    },
    async sqlTxRollback(): Promise<void> {
      if (sqlite.isTransaction) sqlite.exec("ROLLBACK");
    },
    async call(method: string, params: Record<string, unknown> = {}) {
      if (method === "secrets.list") {
        return {
          result: {
            secrets: [...secrets.keys()].sort().map((name) => ({ name, configured: true }))
          }
        };
      }
      if (method === "secrets.get") {
        const name = String(params.name ?? "");
        if (!secrets.has(name)) {
          throw new DaemonError("not_found", `secret ${name} not found`);
        }
        return { result: { value: secrets.get(name)! } };
      }
      throw new DaemonError("unsupported", `unexpected method ${method}`);
    },
    async close(): Promise<void> {
      if (sqlite.isOpen) {
        sqlite.close();
      }
    }
  };

  return {
    client: client as unknown as DaemonClient,
    sqlStatements,
    dispose: () => {
      if (sqlite.isOpen) {
        sqlite.close();
      }
    }
  };
}

describe("TSB10: resolveLocalSecret in daemon mode retains Settings fallback", () => {
  let disposeSqlite: (() => void) | null = null;

  afterEach(async () => {
    clearSecretCache();
    await closeLocalDb().catch(() => undefined);
    disposeSqlite?.();
    disposeSqlite = null;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("resolves daemon secrets, persisted Settings (like HF_ENDPOINT), and process.env fallback", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    vi.stubEnv("DB_PATH", "/tmp/nodetool-tsb10-test.sqlite3");
    vi.stubEnv("HF_ENDPOINT", "");
    delete process.env["HF_ENDPOINT"];
    vi.stubEnv("ENV_ONLY_SETTING", "from-env");

    const fake = createDaemonBackedTestClient({ OPENAI_API_KEY: "sk-daemon-value" });
    disposeSqlite = fake.dispose;
    vi.spyOn(DaemonClient, "connect").mockResolvedValue(fake.client);

    await setupLocalDb();

    // Persist HF_ENDPOINT in Settings (not in secrets or env).
    await Setting.create<Setting>({
      user_id: "1",
      key: "HF_ENDPOINT",
      value: "https://hf-mirror.example.com"
    });

    // 1. Daemon secret wins and never queries nodetool_secrets via SQL.
    expect(await resolveLocalSecret("OPENAI_API_KEY")).toBe("sk-daemon-value");
    expect(fake.sqlStatements.some((s) => s.includes("nodetool_secrets"))).toBe(false);

    // 2. Persisted Setting (HF_ENDPOINT) resolves when absent from daemon secrets and env.
    expect(await resolveLocalSecret("HF_ENDPOINT")).toBe("https://hf-mirror.example.com");

    // 3. Process environment fallback still works.
    expect(await resolveLocalSecret("ENV_ONLY_SETTING")).toBe("from-env");

    // 4. Absent everywhere returns null.
    expect(await resolveLocalSecret("ABSENT_EVERYWHERE")).toBeNull();
  });
});
