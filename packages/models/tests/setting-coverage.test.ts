import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ModelChangeEvent, ModelObserver } from "../src/base-model.js";
import { closeDb, initTestDb } from "../src/db.js";
import * as dbRuntime from "../src/db-runtime.js";
import { Setting } from "../src/setting.js";
import { initPgliteTestDb } from "./helpers/pglite-test-db.js";

describe("Setting model", () => {
  beforeEach(async () => {
    await closeDb();
    initTestDb();
  });
  afterEach(async () => {
    ModelObserver.clear();
    await closeDb();
  });

  it("creates a setting via upsert with defaults applied", async () => {
    const setting = await Setting.upsert({
      userId: "user-1",
      key: "autosave",
      value: "true"
    });

    expect(setting.id).toBeTruthy();
    expect(setting.user_id).toBe("user-1");
    expect(setting.key).toBe("autosave");
    expect(setting.value).toBe("true");
    // description defaults to empty string when omitted
    expect(setting.description).toBe("");
    expect(setting.created_at).toBeTruthy();
    expect(setting.updated_at).toBeTruthy();
  });

  it("stores the value as plaintext (no encryption)", async () => {
    const setting = await Setting.upsert({
      userId: "user-1",
      key: "path",
      value: "/home/user/data"
    });

    expect(setting.getValue()).toBe("/home/user/data");
    const found = await Setting.find("user-1", "path");
    expect(found!.value).toBe("/home/user/data");
  });

  it("passes through a provided description on create", async () => {
    const setting = await Setting.upsert({
      userId: "user-1",
      key: "theme",
      value: "dark",
      description: "UI theme"
    });
    expect(setting.description).toBe("UI theme");
  });

  it("finds a setting by userId and key", async () => {
    await Setting.upsert({ userId: "user-1", key: "k1", value: "v1" });

    const found = await Setting.find("user-1", "k1");
    expect(found).not.toBeNull();
    expect(found!.key).toBe("k1");
    expect(found!.user_id).toBe("user-1");
    expect(found!.getValue()).toBe("v1");
  });

  it("returns null when a setting is not found", async () => {
    const found = await Setting.find("user-1", "MISSING");
    expect(found).toBeNull();
  });

  it("upsert updates an existing setting in place (same id)", async () => {
    const created = await Setting.upsert({
      userId: "user-1",
      key: "k",
      value: "original",
      description: "orig"
    });
    const createdId = created.id;

    const updated = await Setting.upsert({
      userId: "user-1",
      key: "k",
      value: "changed",
      description: "new"
    });

    expect(updated.id).toBe(createdId);
    expect(updated.value).toBe("changed");
    expect(updated.description).toBe("new");

    // Only one row should exist for this user+key.
    const all = await Setting.listForUser("user-1");
    expect(all).toHaveLength(1);
    expect(all[0].value).toBe("changed");
  });

  it("upsert keeps the existing description when none is passed on update", async () => {
    await Setting.upsert({
      userId: "user-1",
      key: "keepdesc",
      value: "a",
      description: "keep me"
    });

    const updated = await Setting.upsert({
      userId: "user-1",
      key: "keepdesc",
      value: "b"
    });

    // description is undefined on the update call, so it stays unchanged
    expect(updated.description).toBe("keep me");
    expect(updated.value).toBe("b");
  });

  it("upsert normalizes a null description to an empty string on update", async () => {
    await Setting.upsert({
      userId: "user-1",
      key: "nulldesc",
      value: "a",
      description: "before"
    });

    const updated = await Setting.upsert({
      userId: "user-1",
      key: "nulldesc",
      value: "b",
      description: null as unknown as string
    });

    expect(updated.description).toBe("");
  });

  it("beforeSave refreshes updated_at on save", async () => {
    const setting = await Setting.upsert({
      userId: "user-1",
      key: "ts",
      value: "v"
    });
    const original = setting.updated_at;
    // Force a distinct timestamp then re-save.
    setting.value = "v2";
    setting.updated_at = "2000-01-01T00:00:00.000Z";
    await setting.save();
    expect(setting.updated_at).not.toBe("2000-01-01T00:00:00.000Z");
    expect(new Date(setting.updated_at).getTime()).toBeGreaterThanOrEqual(
      new Date(original).getTime()
    );
  });

  it("deletes a setting and reports true", async () => {
    await Setting.upsert({ userId: "user-1", key: "del", value: "x" });

    const deleted = await Setting.deleteSetting("user-1", "del");
    expect(deleted).toBe(true);

    const found = await Setting.find("user-1", "del");
    expect(found).toBeNull();
  });

  it("returns false when deleting a non-existent setting", async () => {
    const deleted = await Setting.deleteSetting("user-1", "NOPE");
    expect(deleted).toBe(false);
  });

  it("lists all settings for a single user only", async () => {
    await Setting.upsert({ userId: "user-1", key: "A", value: "1" });
    await Setting.upsert({ userId: "user-1", key: "B", value: "2" });
    await Setting.upsert({ userId: "user-2", key: "C", value: "3" });

    const settings = await Setting.listForUser("user-1");
    expect(settings).toHaveLength(2);
    const keys = settings.map((s) => s.key).sort();
    expect(keys).toEqual(["A", "B"]);
  });

  it("returns an empty list for a user with no settings", async () => {
    const settings = await Setting.listForUser("nobody");
    expect(settings).toEqual([]);
  });

  it("isolates settings with the same key across users", async () => {
    await Setting.upsert({ userId: "user-1", key: "shared", value: "one" });
    await Setting.upsert({ userId: "user-2", key: "shared", value: "two" });

    const s1 = await Setting.find("user-1", "shared");
    const s2 = await Setting.find("user-2", "shared");
    expect(s1!.getValue()).toBe("one");
    expect(s2!.getValue()).toBe("two");
  });

  it("constructor fills defaults for id/description/timestamps but respects supplied values", () => {
    const supplied = new Setting({
      id: "fixed-id",
      user_id: "u",
      key: "k",
      value: "v",
      description: "d",
      created_at: "2021-01-01T00:00:00.000Z",
      updated_at: "2021-01-01T00:00:00.000Z"
    });
    expect(supplied.id).toBe("fixed-id");
    expect(supplied.description).toBe("d");
    expect(supplied.created_at).toBe("2021-01-01T00:00:00.000Z");

    const bare = new Setting({ user_id: "u", key: "k", value: "v" });
    expect(bare.id).toBeTruthy();
    expect(bare.description).toBe("");
    expect(bare.created_at).toBeTruthy();
    expect(bare.updated_at).toBeTruthy();
  });

  it("concurrent upserts for the same (userId, key) succeed atomically without UNIQUE constraint failures", async () => {
    const events: ModelChangeEvent[] = [];
    ModelObserver.subscribe((_model, event) => {
      events.push(event);
    }, "Setting");

    const results = await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        Setting.upsert({
          userId: "user-concurrent",
          key: "shared_key",
          value: `value-${i}`
        })
      )
    );

    const ids = new Set(results.map((r) => r.id));
    expect(ids.size).toBe(1);

    const rows = await Setting.listForUser("user-concurrent");
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(results[0].id);
    expect(rows[0].value).toMatch(/^value-\d+$/);

    expect(events.filter((e) => e === ModelChangeEvent.CREATED)).toHaveLength(1);
    expect(events.filter((e) => e === ModelChangeEvent.UPDATED)).toHaveLength(15);
  });

  it("concurrent upserts preserve description when omitted and update when provided", async () => {
    await Setting.upsert({
      userId: "user-desc",
      key: "k",
      value: "v0",
      description: "initial"
    });

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        Setting.upsert({
          userId: "user-desc",
          key: "k",
          value: `v${i + 1}`
        })
      )
    );

    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    const found = await Setting.find("user-desc", "k");
    expect(found!.description).toBe("initial");
  });

  it("executes atomic concurrent upserts on PostgreSQL as well as SQLite", async () => {
    await closeDb();
    await initPgliteTestDb();

    const events: ModelChangeEvent[] = [];
    ModelObserver.subscribe((_model, event) => {
      events.push(event);
    }, "Setting");

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => {
        const opts: {
          userId: string;
          key: string;
          value: string;
          description?: string;
        } = {
          userId: "pg-user",
          key: "pg_key",
          value: `pg-${i}`
        };
        if (i === 0) {
          opts.description = "first";
        }
        return Setting.upsert(opts);
      })
    );

    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(events.filter((e) => e === ModelChangeEvent.CREATED)).toHaveLength(1);
    expect(events.filter((e) => e === ModelChangeEvent.UPDATED)).toHaveLength(7);

    const updated = await Setting.upsert({
      userId: "pg-user",
      key: "pg_key",
      value: "pg-final"
    });
    expect(updated.id).toBe(results[0].id);
    expect(updated.value).toBe("pg-final");
    expect(updated.created_at).toBe(results[0].created_at);

    // ASTRA-R2-GR-31 PG coverage: verify description preservation on omitted
    // description, explicit empty-string clearing, and created_at preservation.
    const createdWithDesc = await Setting.upsert({
      userId: "pg-user",
      key: "pg_desc_key",
      value: "v1",
      description: "persisted description"
    });
    expect(createdWithDesc.description).toBe("persisted description");
    const originalCreatedAt = createdWithDesc.created_at;

    const preserved = await Setting.upsert({
      userId: "pg-user",
      key: "pg_desc_key",
      value: "v2"
    });
    expect(preserved.id).toBe(createdWithDesc.id);
    expect(preserved.value).toBe("v2");
    expect(preserved.description).toBe("persisted description");
    expect(preserved.created_at).toBe(originalCreatedAt);

    const reloadedPreserved = await Setting.find("pg-user", "pg_desc_key");
    expect(reloadedPreserved).not.toBeNull();
    expect(reloadedPreserved!.description).toBe("persisted description");
    expect(reloadedPreserved!.created_at).toBe(originalCreatedAt);

    const cleared = await Setting.upsert({
      userId: "pg-user",
      key: "pg_desc_key",
      value: "v3",
      description: ""
    });
    expect(cleared.id).toBe(createdWithDesc.id);
    expect(cleared.value).toBe("v3");
    expect(cleared.description).toBe("");
    expect(cleared.created_at).toBe(originalCreatedAt);

    const reloadedCleared = await Setting.find("pg-user", "pg_desc_key");
    expect(reloadedCleared).not.toBeNull();
    expect(reloadedCleared!.description).toBe("");
    expect(reloadedCleared!.created_at).toBe(originalCreatedAt);
  }, 60_000);

  it("serializes absent-guard conditional upsertManyIf on PostgreSQL without losing concurrent initial updates (ASTRA-PKG-CORE-8)", async () => {
    await closeDb();
    await initPgliteTestDb();

    // Two concurrent callers both expect the migration guard to be absent (null).
    const [first, second] = await Promise.all([
      Setting.upsertManyIf(
        "pg-race-user",
        { key: "migration_state", expected: null },
        [
          { key: "migration_state", value: "running" },
          { key: "migration_owner", value: "process-a" }
        ]
      ),
      Setting.upsertManyIf(
        "pg-race-user",
        { key: "migration_state", expected: null },
        [
          { key: "migration_state", value: "confirmed" },
          { key: "migration_owner", value: "process-b" }
        ]
      )
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
    const winnerState = first ? "running" : "confirmed";
    const winnerOwner = first ? "process-a" : "process-b";
    expect((await Setting.find("pg-race-user", "migration_state"))?.value).toBe(
      winnerState
    );
    expect((await Setting.find("pg-race-user", "migration_owner"))?.value).toBe(
      winnerOwner
    );

    // Absent guard when writes do not include the guard key itself:
    expect(
      await Setting.upsertManyIf(
        "pg-race-user",
        { key: "never_created", expected: null },
        [{ key: "companion", value: "ok" }]
      )
    ).toBe(true);
    expect((await Setting.find("pg-race-user", "companion"))?.value).toBe("ok");

    // Non-absent guard fails when value does not match, succeeds when it matches:
    expect(
      await Setting.upsertManyIf(
        "pg-race-user",
        { key: "migration_state", expected: "stale" },
        [{ key: "migration_state", value: "bad" }]
      )
    ).toBe(false);
    expect(
      await Setting.upsertManyIf(
        "pg-race-user",
        { key: "migration_state", expected: winnerState },
        [{ key: "migration_state", value: "done" }]
      )
    ).toBe(true);
    expect((await Setting.find("pg-race-user", "migration_state"))?.value).toBe(
      "done"
    );
  }, 60_000);

  it("acquires pg_advisory_xact_lock and uses ON CONFLICT DO NOTHING RETURNING on PostgreSQL absent-guard claims (ASTRA-PKG-CORE-8)", async () => {
    const events: string[] = [];
    const insertedKeys: string[] = [];
    const fakeTable = {
      user_id: "user_id",
      key: "key",
      value: "value",
      id: "id"
    };
    const fakeTx = {
      execute: vi.fn(async () => {
        events.push("advisory_lock");
      }),
      select: vi.fn(() => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: async (mode: string) => {
                events.push(`select_for_${mode}`);
                // Simulate another transaction inserting the guard row right after SELECT.
                return [];
              }
            })
          })
        })
      })),
      insert: vi.fn(() => ({
        values: (row: { key: string }) => {
          insertedKeys.push(row.key);
          return {
            onConflictDoNothing: () => ({
              returning: async () => {
                events.push(`insert_do_nothing:${row.key}`);
                // Conflict occurred — another writer won the race.
                return [];
              }
            }),
            onConflictDoUpdate: async () => {
              events.push(`insert_do_update:${row.key}`);
            }
          };
        }
      }))
    };

    const getDbSpy = vi.spyOn(dbRuntime, "getDatabase").mockReturnValue({
      dialect: "postgres",
      schema: { appSettings: fakeTable },
      db: {
        transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>) => fn(fakeTx)
      }
    } as unknown as ReturnType<typeof dbRuntime.getDatabase>);

    try {
      const committed = await Setting.upsertManyIf(
        "u1",
        { key: "guard_key", expected: null },
        [
          { key: "other_key", value: "should-not-write" },
          { key: "guard_key", value: "v1" }
        ]
      );
      expect(committed).toBe(false);
      // Lock acquired before SELECT, guard claimed first via ON CONFLICT DO NOTHING,
      // and companion write was never executed once claim failed.
      expect(events).toEqual([
        "advisory_lock",
        "select_for_update",
        "insert_do_nothing:guard_key"
      ]);
      expect(insertedKeys).toEqual(["guard_key"]);
    } finally {
      getDbSpy.mockRestore();
    }
  });
});
