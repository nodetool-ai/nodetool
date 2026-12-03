import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, executeRaw, migrateSqliteDb, withTransaction } from "../src/db.js";
import { annotateChangeLog } from "../src/change-log.js";
import {
  CHANGE_LOG_RETENTION,
  CHANGE_LOG_TABLES,
  changeLogTriggers
} from "../src/migrations/change-log.js";
import { initPgliteTestDb } from "./helpers/pglite-test-db.js";
import { initTestDb, getDatabase } from "../src/db.js";
import { TimelineSequence } from "../src/timeline-sequence.js";

let dir: string | null = null;
afterEach(async () => {
  await closeDb();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

async function migrated(): Promise<Database.Database> {
  dir = mkdtempSync(join(tmpdir(), "change-log-"));
  const file = join(dir, "db.sqlite");
  await migrateSqliteDb(file);
  return new Database(file);
}

const log = (db: Database.Database) =>
  db.prepare("SELECT kind, row_id, event, updated_at, owner_user_id, project_id, schema_version FROM change_log ORDER BY seq").all();

const insertTimeline = (db: Database.Database, id: string) =>
  db.prepare(`INSERT INTO timeline_sequences (id, user_id, project_id, name, document, schema_version, created_at, updated_at)
    VALUES (?, 'u1', 'p1', 'T', '{}', 3, '2026-12-01', '2026-12-01')`).run(id);

describe("change_log on SQLite", () => {
  it("logs insert, update and delete, and not a file sync", async () => {
    const db = await migrated();
    insertTimeline(db, "t1");
    db.prepare("UPDATE timeline_sequences SET file_hash = 'h', file_path = 'p' WHERE id = 't1'").run();
    db.prepare("UPDATE timeline_sequences SET name = 'U' WHERE id = 't1'").run();
    db.prepare("DELETE FROM timeline_sequences WHERE id = 't1'").run();
    expect(log(db)).toEqual([
      { kind: "timeline", row_id: "t1", event: "created", updated_at: "2026-12-01", owner_user_id: "u1", project_id: "p1", schema_version: 3 },
      { kind: "timeline", row_id: "t1", event: "updated", updated_at: "2026-12-01", owner_user_id: "u1", project_id: "p1", schema_version: 3 },
      { kind: "timeline", row_id: "t1", event: "deleted", updated_at: "2026-12-01", owner_user_id: "u1", project_id: "p1", schema_version: 3 }
    ]);
    db.close();
  });

  it("has the trigger text that changeLogTriggers gives, for every kind table", async () => {
    const db = await migrated();
    const columnsOf = (table: string) => {
      const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      return rows.length ? rows.map((r) => r.name) : null;
    };
    const expected = changeLogTriggers(columnsOf);
    expect(expected).toHaveLength(1 + 3 * CHANGE_LOG_TABLES.length);
    const stored = new Map(
      (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as { name: string; sql: string }[])
        .map((r) => [r.name, r.sql])
    );
    for (const t of expected) expect(stored.get(t.name)).toBe(t.sql);
    db.close();
  });

  it("watches every column of each kind table, so a later migration that adds a column must recreate the trigger", async () => {
    const db = await migrated();
    const fileSync = new Set(["file_path", "file_hash", "file_error"]);
    let checked = 0;
    for (const { table } of CHANGE_LOG_TABLES) {
      const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((r) => r.name);
      if (columns.length === 0) continue;
      const trigger = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?")
        .get(`change_log_${table}_update`) as { sql: string } | undefined;
      expect(trigger, table).toBeDefined();
      const missing = columns.filter((c) => !fileSync.has(c) && !trigger!.sql.includes(`OLD."${c}" IS NOT NEW."${c}"`));
      expect(missing, `${table} columns missing from change_log_${table}_update`).toEqual([]);
      checked += 1;
    }
    expect(checked).toBe(CHANGE_LOG_TABLES.length);
    db.close();
  });

  it("keeps the newest rows only", async () => {
    const db = await migrated();
    const add = db.prepare("INSERT INTO change_log (kind, row_id, event) VALUES ('asset', 'a', 'updated')");
    db.transaction(() => { for (let i = 0; i < CHANGE_LOG_RETENTION + 5; i++) add.run(); })();
    const { n, low } = db.prepare("SELECT COUNT(*) AS n, MIN(seq) AS low FROM change_log").get() as { n: number; low: number };
    expect(n).toBe(CHANGE_LOG_RETENTION);
    expect(low).toBe(6);
    db.close();
  });

  it("annotateChangeLog fills writer, ops and shared users of the newest row", async () => {
    initTestDb();
    const { db } = getDatabase() as { db: { $client: Database.Database } };
    insertTimeline(db.$client, "t2");
    await withTransaction(() => annotateChangeLog({ kind: "timeline", rowId: "t2", writerInstance: "w1", opsJson: "[1]", sharedWith: ["u2"] }));
    expect(db.$client.prepare("SELECT writer_instance, ops_json, shared_with_json FROM change_log WHERE row_id = 't2'").get())
      .toEqual({ writer_instance: "w1", ops_json: "[1]", shared_with_json: '["u2"]' });
  });
});

describe("a delete of a shared document", () => {
  it("records the users it was shared with on the delete row", async () => {
    initTestDb();
    const { db } = getDatabase() as { db: { $client: Database.Database } };
    insertTimeline(db.$client, "t3");
    db.$client.prepare(`INSERT INTO nodetool_document_collaborators (id, document_type, document_id, user_id, role, invited_by, created_at)
      VALUES ('g1', 'timeline', 't3', 'u2', 'editor', 'u1', '2026-12-01')`).run();
    expect(await TimelineSequence.deleteOwned("u1", "t3")).toBe(true);
    expect(db.$client.prepare("SELECT event, owner_user_id, shared_with_json FROM change_log WHERE row_id = 't3' AND event = 'deleted'").get())
      .toEqual({ event: "deleted", owner_user_id: "u1", shared_with_json: '["u2"]' });
  });
});

describe("change_log on Postgres", () => {
  it("has the table and no triggers", async () => {
    await initPgliteTestDb();
    await executeRaw("INSERT INTO change_log (kind, row_id, event) VALUES ('asset', 'a', 'created')");
    const { rows } = await executeRaw("SELECT seq FROM change_log");
    expect(rows).toEqual([{ seq: 1 }]);
    const triggers = await executeRaw("SELECT tgname FROM pg_trigger WHERE tgname LIKE 'change_log%'");
    expect(triggers.rows).toEqual([]);
  });
});
