import { DatabaseSync } from "node:sqlite";
import { is } from "drizzle-orm";
import { SQLiteTable, getTableConfig } from "drizzle-orm/sqlite-core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrateSqliteDb } from "../src/db.js";
import * as schema from "../src/schema/index.js";

/** Inspect the real migrated SQLite schema, including the versioned compatibility baseline. */

const TABLES_NOT_IN_THE_CHAIN = new Set<string>();

/**
 * `nodetool_assets.size` was migrated in as `INTEGER` and later declared `real`
 * in Drizzle. SQLite stores either, and Postgres widens an integer column to
 * accept the value, so the two agree in practice; closing it needs a migration
 * that rewrites the column on both dialects.
 */
const KNOWN_TYPE_DRIFT = new Set(["nodetool_assets.size"]);

type ChainTable = Map<string, string>;

const drizzleTables = new Map<string, ReturnType<typeof getTableConfig>>();
for (const exported of Object.values(schema)) {
  if (!is(exported, SQLiteTable)) continue;
  const config = getTableConfig(exported);
  drizzleTables.set(config.name, config);
}

let dir: string;
let migrated: DatabaseSync;
let appliedCount = 0;

function chainColumns(tableName: string): ChainTable {
  const rows = migrated
    .prepare(`SELECT name, type FROM pragma_table_info(?)`)
    .all(tableName) as Array<{ name: string; type: string }>;
  return new Map(rows.map((row) => [row.name, row.type.toLowerCase()]));
}

describe("migration chain vs Drizzle schema", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "nodetool-migration-parity-"));
    const dbPath = join(dir, "migrated.sqlite3");
    appliedCount = (await migrateSqliteDb(dbPath)).length;
    migrated = new DatabaseSync(dbPath, { readOnly: true });
  }, 60_000);

  afterAll(() => {
    migrated?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("has a chain and a schema to compare", () => {
    // Both halves empty would satisfy every assertion below.
    expect(appliedCount).toBeGreaterThan(0);
    expect(drizzleTables.size).toBeGreaterThanOrEqual(40);
  });

  it("creates every Drizzle table", () => {
    const missing = [...drizzleTables.keys()].filter(
      (name) =>
        !TABLES_NOT_IN_THE_CHAIN.has(name) && chainColumns(name).size === 0
    );
    expect(missing).toEqual([]);
  });

  it("gives every table it creates the columns and types Drizzle declares", () => {
    // Only this direction is asserted: the chain also carries columns the
    // schema has since dropped (`nodetool_assets.type`, the four
    // `nodetool_jobs.suspension_*`), which are inert residue on old rows.
    const disagreements: string[] = [];
    for (const [tableName, config] of drizzleTables) {
      const actual = chainColumns(tableName);
      if (actual.size === 0) continue;
      for (const column of config.columns) {
        const got = actual.get(column.name);
        if (got === undefined) {
          disagreements.push(
            `${tableName}.${column.name}: missing from the chain`
          );
          continue;
        }
        const want = column.getSQLType().toLowerCase();
        if (
          got !== want &&
          !KNOWN_TYPE_DRIFT.has(`${tableName}.${column.name}`)
        ) {
          disagreements.push(
            `${tableName}.${column.name}: type chain=${got} drizzle=${want}`
          );
        }
      }
    }
    expect(disagreements).toEqual([]);
  });
  it("preserves declared indexes and foreign keys through the complete chain", () => {
    for (const [table, config] of drizzleTables) {
      const actual = migrated
        .prepare(`SELECT name, "unique" AS uniq FROM pragma_index_list(?)`)
        .all(table) as Array<{ name: string; uniq: number }>;
      for (const index of config.indexes) {
        expect(
          actual.find(({ name }) => name === index.config.name),
          `${table}.${index.config.name}`
        ).toEqual({
          name: index.config.name,
          uniq: index.config.unique ? 1 : 0
        });
      }
      const foreignKeys = migrated
        .prepare("SELECT * FROM pragma_foreign_key_list(?)")
        .all(table);
      expect(foreignKeys.length, table).toBe(config.foreignKeys.length);
    }
  });

  it("preserves constant defaults used by newly created rows", () => {
    expect(
      migrated
        .prepare(
          "SELECT dflt_value FROM pragma_table_info('games') WHERE name = 'draft_version_id'"
        )
        .get()
    ).toEqual({ dflt_value: "''" });
    expect(
      migrated
        .prepare(
          "SELECT dflt_value FROM pragma_table_info('application_invocations') WHERE name = 'status'"
        )
        .get()
    ).toEqual({ dflt_value: "'running'" });
    expect(
      migrated
        .prepare(
          "SELECT dflt_value FROM pragma_table_info('trigger_registrations') WHERE name = 'enabled'"
        )
        .get()
    ).toEqual({ dflt_value: "1" });
  });
});
