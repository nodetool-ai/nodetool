import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb, getRawDb, initReadOnlyDb } from "../src/db.js";
import { Asset } from "../src/asset.js";

describe("initReadOnlyDb", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await closeDb();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function fixture(): string {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-readonly-"));
    dirs.push(dir);
    const path = join(dir, "db.sqlite3");
    const sqlite = new DatabaseSync(path);
    sqlite.exec("create table nodetool_assets (id text primary key)");
    sqlite.close();
    return path;
  }

  it("opens without a write and refuses writes", async () => {
    const path = fixture();
    const before = statSync(path).mtimeMs;
    const raw = new DatabaseSync(path);
    const tablesBefore = raw.prepare("select count(*) as n from sqlite_master").get();
    raw.close();

    initReadOnlyDb(path);
    expect(Asset).toBeDefined();
    expect(() => getRawDb().exec("create table x (a)")).toThrow(/readonly|query_only/i);
    await closeDb();

    const after = new DatabaseSync(path);
    expect(after.prepare("select count(*) as n from sqlite_master").get()).toEqual(tablesBefore);
    after.close();
    expect(statSync(path).mtimeMs).toBe(before);
  });

  it("does not create a missing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-readonly-"));
    dirs.push(dir);
    expect(() => initReadOnlyDb(join(dir, "missing.sqlite3"))).toThrow();
  });
});
