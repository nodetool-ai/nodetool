/**
 * The server publishes commits that other connections make on its SQLite
 * folder, from change_log (D14).
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb, migrateSqliteDb, ModelObserver, Asset } from "@nodetool-ai/models";
import { ChangeLogReader } from "../src/lib/change-log-reader.js";
import {
  resourceChangeBus,
  startResourceChangeFeeds,
  stopResourceChangeFeeds,
  type ResourceBusSignal
} from "../src/lib/resource-change-bus.js";
import { subscribeResourceChanges } from "../src/lib/resource-change-fanout.js";

let dir: string;
let file: string;
let reader: ChangeLogReader;
let other: Database.Database;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "change-log-reader-"));
  file = join(dir, "db.sqlite");
  await migrateSqliteDb(file);
  initDb(file);
  other = new Database(file);
  reader = new ChangeLogReader({ dbPath: file, bus: resourceChangeBus });
});

afterEach(async () => {
  reader.stop();
  other.close();
  stopResourceChangeFeeds();
  ModelObserver.clear();
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const insertTimeline = (id: string, user: string) =>
  other
    .prepare(`INSERT INTO timeline_sequences (id, user_id, project_id, name, document, created_at, updated_at)
      VALUES (?, ?, 'p1', 'T', '{}', '2026-12-01', '2026-12-01')`)
    .run(id, user);

it("publishes a raw SQL delete of another connection as a delete", () => {
  insertTimeline("t1", "alice");
  reader.poll();
  const signals: ResourceBusSignal[] = [];
  const off = resourceChangeBus.subscribe((s) => signals.push(s));
  other.prepare("DELETE FROM timeline_sequences WHERE id = 't1'").run();
  expect(reader.poll()).toBe(1);
  off();
  expect(signals).toEqual([
    {
      resource_type: "timelinesequence",
      event: "deleted",
      resource: { id: "t1", project_id: "p1", updated_at: "2026-12-01" },
      owner_user_id: "alice",
      schema_version: expect.any(Number)
    }
  ]);
});

it("skips a change its own model observer published", async () => {
  startResourceChangeFeeds();
  const signals: ResourceBusSignal[] = [];
  const off = resourceChangeBus.subscribe((s) => signals.push(s));
  await Asset.create({ user_id: "alice", name: "Own", content_type: "image/png" });
  expect(reader.poll()).toBe(1);
  off();
  expect(signals).toHaveLength(1);
});

it("sends a delete row to the owner and a collaborator, not to an unrelated user", async () => {
  insertTimeline("t2", "alice");
  reader.poll();
  const got: Record<string, unknown[]> = { alice: [], bob: [], eve: [] };
  const offs = Object.keys(got).map((user) =>
    subscribeResourceChanges({
      accepts: (owner, recipients) => owner === user || (recipients?.has(user) ?? false),
      deliver: (frame) => got[user]!.push(frame)
    })
  );
  other.transaction(() => {
    other.prepare("DELETE FROM timeline_sequences WHERE id = 't2'").run();
    other.prepare(`UPDATE change_log SET shared_with_json = '["bob"]'
      WHERE seq = (SELECT MAX(seq) FROM change_log WHERE kind = 'timeline' AND row_id = 't2')`).run();
  })();
  reader.poll();
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (const off of offs) off();
  expect(got["alice"]).toHaveLength(1);
  expect(got["bob"]).toHaveLength(1);
  expect(got["eve"]).toHaveLength(0);
});

it("publishes nothing for an ownerless row", () => {
  const signals: ResourceBusSignal[] = [];
  const off = resourceChangeBus.subscribe((s) => signals.push(s));
  other.prepare("INSERT INTO change_log (kind, row_id, event) VALUES ('asset', 'a1', 'updated')").run();
  expect(reader.poll()).toBe(1);
  off();
  expect(signals).toEqual([]);
});
