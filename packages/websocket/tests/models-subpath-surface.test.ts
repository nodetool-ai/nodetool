/**
 * Ensures websocket Vitest tests resolve the real production export surfaces
 * of `@nodetool-ai/models/{reads,documents,secret,db-sqlite}` rather than
 * aliasing them to the `@nodetool-ai/models` barrel.
 */
import { describe, expect, it } from "vitest";
import * as dbSqlite from "@nodetool-ai/models/db-sqlite";
import * as documents from "@nodetool-ai/models/documents";
import * as reads from "@nodetool-ai/models/reads";
import * as secret from "@nodetool-ai/models/secret";

describe("@nodetool-ai/models subpath surfaces in websocket tests", () => {
  it("resolves @nodetool-ai/models/reads without Secret, migrations, or postgres exports", () => {
    const keys = new Set(Object.keys(reads));
    expect(keys.has("Workflow")).toBe(true);
    expect(keys.has("Secret")).toBe(false);
    expect(keys.has("migrateSqliteDb")).toBe(false);
    expect(keys.has("initPostgresDb")).toBe(false);
  });

  it("resolves @nodetool-ai/models/documents without Secret, migrations, or postgres exports", () => {
    const keys = new Set(Object.keys(documents));
    expect(keys.has("DocumentMutations")).toBe(true);
    expect(keys.has("Secret")).toBe(false);
    expect(keys.has("migrateSqliteDb")).toBe(false);
    expect(keys.has("initPostgresDb")).toBe(false);
  });

  it("resolves @nodetool-ai/models/db-sqlite with SQLite runtime only", () => {
    const keys = new Set(Object.keys(dbSqlite));
    expect(keys.has("initWritableDb")).toBe(true);
    expect(keys.has("Workflow")).toBe(false);
    expect(keys.has("Secret")).toBe(false);
  });

  it("resolves @nodetool-ai/models/secret with Secret exports only", () => {
    const keys = new Set(Object.keys(secret));
    expect(keys.has("Secret")).toBe(true);
    expect(keys.has("Workflow")).toBe(false);
  });
});
