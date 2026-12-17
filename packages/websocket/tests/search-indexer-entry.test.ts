import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { searchIndexerEntry } from "../src/search-indexer.js";

let dir: string;
const base = (): string => pathToFileURL(join(dir, "server.mjs")).href;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "indexer-entry-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("searchIndexerEntry", () => {
  it("forks the flattened indexer beside server.mjs", () => {
    writeFileSync(join(dir, "search-indexer.mjs"), "");
    expect(searchIndexerEntry(base(), "/srv/server.mjs")).toBe(
      join(dir, "search-indexer.mjs")
    );
  });

  it("prefers the compiled entry", () => {
    writeFileSync(join(dir, "search-indexer-main.js"), "");
    writeFileSync(join(dir, "search-indexer.mjs"), "");
    expect(searchIndexerEntry(base(), "/srv/server.mjs")).toBe(
      join(dir, "search-indexer-main.js")
    );
  });

  it("falls back to this process's entry when no indexer entry ships", () => {
    expect(searchIndexerEntry(base(), "/srv/server.mjs")).toBe("/srv/server.mjs");
  });

  it("finds the source entry next to the module", () => {
    expect(searchIndexerEntry()).toMatch(/search-indexer-main\.ts$/);
  });
});
