import { DatabaseSync } from "node:sqlite";
import { eq, sql } from "drizzle-orm";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { describe, expect, it, vi } from "vitest";

import { drizzle, isSqliteUniqueError } from "../src/node-sqlite.js";

const items = sqliteTable("items", {
  id: text("id").primaryKey(),
  name: text("name").notNull()
});

function createTestDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE items (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL)");
  return { sqlite, db: drizzle(sqlite, { schema: { items } }) };
}

describe("NodeSqliteTransaction nested transactions", () => {
  it("preserves original SQLite error instead of masking with savepoint error when SQLite aborts the transaction", () => {
    const { sqlite, db } = createTestDb();
    db.insert(items).values({ id: "existing", name: "first" }).run();

    let caught: unknown;
    try {
      db.transaction((tx) => {
        tx.insert(items).values({ id: "outer", name: "kept?" }).run();
        tx.transaction((inner) => {
          // INSERT OR ROLLBACK triggers SQLite to roll back the entire enclosing transaction
          inner.run(sql`INSERT OR ROLLBACK INTO items (id, name) VALUES ('existing', 'dup')`);
        });
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(isSqliteUniqueError(caught)).toBe(true);
    expect(String(caught)).not.toMatch(/no such savepoint/i);
    expect(sqlite.isTransaction).toBe(false);
    expect(db.select().from(items).where(eq(items.id, "outer")).get()).toBeUndefined();
    sqlite.close();
  });

  it("releases the savepoint after rolling back a failed nested transaction", () => {
    const { sqlite, db } = createTestDb();
    const execSpy = vi.spyOn(sqlite, "exec");

    db.transaction((tx) => {
      tx.insert(items).values({ id: "outer", name: "kept" }).run();
      expect(() =>
        tx.transaction((inner) => {
          inner.insert(items).values({ id: "inner-fail", name: "reverted" }).run();
          throw new Error("nested boom");
        })
      ).toThrow("nested boom");

      // A subsequent sibling nested transaction works cleanly and commits
      tx.transaction((inner) => {
        inner.insert(items).values({ id: "inner-ok", name: "saved" }).run();
      });
    });

    const executed = execSpy.mock.calls.map(([stmt]) => String(stmt));
    const rollbackIdx = executed.findIndex((s) => s.startsWith("ROLLBACK TO SAVEPOINT "));
    expect(rollbackIdx).toBeGreaterThan(-1);
    const spName = executed[rollbackIdx]!.slice("ROLLBACK TO SAVEPOINT ".length);
    expect(executed[rollbackIdx + 1]).toBe(`RELEASE SAVEPOINT ${spName}`);

    const rows = db.select().from(items).all();
    expect(rows.map((r) => r.id).sort()).toEqual(["inner-ok", "outer"]);
    sqlite.close();
  });

  it("rejects async callbacks in nested transactions and rolls back synchronous writes before await", () => {
    const { sqlite, db } = createTestDb();

    db.transaction((tx) => {
      tx.insert(items).values({ id: "outer", name: "kept" }).run();
      expect(() =>
        tx.transaction((async (inner) => {
          inner.insert(items).values({ id: "async-write", name: "reverted" }).run();
          await Promise.resolve();
          return "bad";
        }) as unknown as (inner: typeof tx) => string)
      ).toThrow(new TypeError("Transaction function cannot return a promise"));
    });

    const rows = db.select().from(items).all();
    expect(rows.map((r) => r.id)).toEqual(["outer"]);
    sqlite.close();
  });
});
