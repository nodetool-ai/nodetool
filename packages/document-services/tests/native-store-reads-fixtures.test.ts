import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as models from "@nodetool-ai/models";
import * as reads from "../src/reads/index.js";
import * as lifecycle from "../src/lifecycle.js";
import { createNodeSaveHost } from "../src/node-host.js";

/**
 * The golden cases of the native reads and of the native create and remove of
 * the daemon (docs/plans/native-apps/daemon-native-store.md, "Verification").
 * The C++ suite tst_daemon_native_reads runs every case of the file. This test
 * runs the same requests on the same stored rows through this package, so a
 * change of a read or of the lifecycle here fails until the file, and then the
 * daemon, follow.
 *
 * Regenerate with: node native/daemon/tests/make-native-store-fixtures.mjs --write-reads
 */
type Answer = { body?: unknown; payload?: unknown; error?: string };
interface ReadCase {
  name: string;
  type: "read";
  userId: string;
  procedure: string;
  input: Record<string, unknown>;
  expect: Answer;
}
interface Step {
  create: boolean;
  userId: string;
  kind: string;
  input: Record<string, unknown>;
  expect: Answer;
}
interface LifecycleCase {
  name: string;
  type: "lifecycle";
  steps: Step[];
  rows: Array<{ kind: string; id: string; tables: Record<string, number> }>;
  loose: number;
}
interface Fixture {
  owner: string;
  tables: Record<string, Array<Record<string, unknown>>>;
  cases: Array<ReadCase | LifecycleCase>;
}
interface Oracle {
  makeOracle(deps: object): {
    runRead(request: Pick<ReadCase, "userId" | "procedure" | "input">): Promise<Answer>;
    runLifecycle(step: Omit<Step, "expect">): Promise<Answer>;
  };
  matches(expected: unknown, actual: unknown): boolean;
  countRows(sqlite: DatabaseSync, kind: string, id: string): Record<string, number>;
  loadTables(sqlite: DatabaseSync, tables: Fixture["tables"]): void;
  looseRows(sqlite: DatabaseSync, userId: string): number;
  withRoot(text: string, root: string): string;
}

const tests = fileURLToPath(new URL("../../../native/daemon/tests/", import.meta.url));

describe("native store golden fixtures: reads, create and remove", () => {
  let root: string;
  let database: string;
  let fixture: Fixture;
  let oracle: Oracle;
  let run: ReturnType<Oracle["makeOracle"]>;

  beforeAll(async () => {
    // SAFETY: the oracle is a plain script with these exports.
    oracle = (await import(join(tests, "native-store-oracle.mjs"))) as Oracle;
    run = oracle.makeOracle({ models, reads, lifecycle, host: createNodeSaveHost() });
    root = realpathSync(mkdtempSync(join(tmpdir(), "native-store-reads-")));
    const text = readFileSync(join(tests, "fixtures", "native-store", "reads-lifecycle.json"), "utf8");
    // SAFETY: the generator writes this shape.
    fixture = JSON.parse(oracle.withRoot(text, root)) as Fixture;
    database = join(root, "nodetool.sqlite3");
    await models.migrateSqliteDb(database);
    const sqlite = new DatabaseSync(database);
    oracle.loadTables(sqlite, fixture.tables);
    sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    sqlite.close();
    for (const workspace of fixture.tables.nodetool_workspaces) {
      mkdirSync(String(workspace.path), { recursive: true });
    }
  }, 120_000);

  afterAll(async () => {
    await models.closeDb();
    rmSync(root, { recursive: true, force: true });
  });

  it("answers every read case as the file holds it", async () => {
    models.initDb(database);
    const differing: string[] = [];
    let ran = 0;
    for (const item of fixture.cases) {
      if (item.type !== "read") continue;
      ran += 1;
      const answer = await run.runRead(item);
      if (JSON.stringify(answer) !== JSON.stringify(item.expect)) differing.push(item.name);
    }
    await models.closeDb();
    expect(differing).toEqual([]);
    expect(ran).toBeGreaterThan(200);
  }, 120_000);

  it("creates and removes as the file holds it", async () => {
    const differing: string[] = [];
    let ran = 0;
    for (const item of fixture.cases) {
      if (item.type !== "lifecycle") continue;
      ran += 1;
      const copy = join(root, "case.sqlite3");
      for (const suffix of ["", "-wal", "-shm"]) rmSync(copy + suffix, { force: true });
      copyFileSync(database, copy);
      models.initDb(copy);
      for (const [index, step] of item.steps.entries()) {
        const answer = await run.runLifecycle(step);
        const same =
          "error" in step.expect
            ? answer.error === step.expect.error
            : !("error" in answer) && oracle.matches(step.expect.payload, answer.payload);
        if (!same) differing.push(`${item.name} [step ${index}]`);
      }
      await models.closeDb();
      const sqlite = new DatabaseSync(copy, { readOnly: true });
      for (const watched of item.rows) {
        const counts = oracle.countRows(sqlite, watched.kind, watched.id);
        if (JSON.stringify(counts) !== JSON.stringify(watched.tables)) differing.push(`${item.name}: rows`);
      }
      if (oracle.looseRows(sqlite, fixture.owner) !== item.loose) differing.push(`${item.name}: loose rows`);
      sqlite.close();
    }
    expect(differing).toEqual([]);
    expect(ran).toBeGreaterThan(60);
  }, 300_000);
});
