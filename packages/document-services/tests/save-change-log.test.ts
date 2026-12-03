/** A save names its writer on the change_log row its write produced (D14). */
import { beforeEach, expect, it } from "vitest";
import { getDatabase, initTestDb } from "@nodetool-ai/models";
import type Database from "better-sqlite3";
import { createDocument } from "../src/lifecycle.js";
import { saveDocument } from "../src/save.js";

beforeEach(() => {
  initTestDb();
});

it("records the editing instance on the row of the save", async () => {
  const row = await createDocument({ kind: "workflow", userId: "alice", body: { name: "W", graph: { nodes: [], edges: [] } } });
  await saveDocument({
    kind: "workflow",
    id: row.id,
    userId: "alice",
    editingInstance: "0123456789abcdef0123456789abcdef",
    body: { name: "W2", graph: { nodes: [], edges: [] } }
  });
  const { db } = getDatabase() as unknown as { db: { $client: Database.Database } };
  const rows = db.$client
    .prepare("SELECT event, writer_instance, owner_user_id FROM change_log WHERE kind = 'workflow' AND row_id = ? ORDER BY seq")
    .all(row.id) as { event: string; writer_instance: string | null; owner_user_id: string }[];
  expect(rows.at(0)).toMatchObject({ event: "created", writer_instance: null });
  expect(rows.at(-1)).toEqual({ event: "updated", writer_instance: "0123456789abcdef0123456789abcdef", owner_user_id: "alice" });
});
