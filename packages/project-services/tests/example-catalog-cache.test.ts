import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildExampleWorkflows,
  clearExampleCatalogCache
} from "../src/example-catalog.js";
import { sharedExampleWorkflowCatalog } from "../src/mcp-tool-host-deps.js";

let dir: string;

function writeExample(file: string, body: Record<string, unknown>, mtime: Date): void {
  const path = join(dir, file);
  writeFileSync(path, JSON.stringify(body));
  utimesSync(path, mtime, mtime);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "example-catalog-cache-"));
  clearExampleCatalogCache();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function names(): string[] {
  return buildExampleWorkflows({ examplesDir: dir }).map(
    (w) => (w as { name: string }).name
  );
}

describe("example catalog cache", () => {
  it("rereads a file whose mtime changed", () => {
    writeExample("a.json", { name: "First" }, new Date(1_000_000));
    expect(names()).toEqual(["First"]);
    writeExample("a.json", { name: "Second" }, new Date(2_000_000));
    expect(names()).toEqual(["Second"]);
  });

  it("serves an unchanged file from the cache", () => {
    const mtime = new Date(1_000_000);
    writeExample("a.json", { name: "Cached" }, mtime);
    expect(names()).toEqual(["Cached"]);
    // Same size and mtime: the cache cannot tell, so the first parse stands.
    writeExample("a.json", { name: "Edited" }, mtime);
    expect(names()).toEqual(["Cached"]);
  });

  it("lists new and removed files", () => {
    writeExample("a.json", { name: "A" }, new Date(1_000_000));
    expect(names()).toEqual(["A"]);
    writeExample("b.json", { name: "B" }, new Date(1_000_000));
    expect(names()).toEqual(["A", "B"]);
    rmSync(join(dir, "a.json"));
    expect(names()).toEqual(["B"]);
  });

  it("gives each call fresh entry objects", () => {
    writeExample("a.json", { name: "A", tags: ["x"] }, new Date(1_000_000));
    const [first] = buildExampleWorkflows({ examplesDir: dir });
    const [second] = buildExampleWorkflows({ examplesDir: dir });
    expect(first).not.toBe(second);
    expect((first as { name: string }).name).toBe(
      (second as { name: string }).name
    );
  });

  it("shares one MCP catalog per example source", () => {
    const a = sharedExampleWorkflowCatalog({ examplesDir: dir });
    const b = sharedExampleWorkflowCatalog({ examplesDir: dir });
    const other = sharedExampleWorkflowCatalog({ examplesDir: join(dir, "x") });
    expect(a).toBe(b);
    expect(other).not.toBe(a);
  });
});
