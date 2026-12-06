// The dependency guard (sidecar.md 4.1): it passes the package as it is and
// fails a deliberate forbidden import, in the metafile and in the closure.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { inspectClosure, inspectMetafile, nodeFilesIn } from "../scripts/guard.mjs";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(PACKAGE_DIR, "../..");
const temporary: string[] = [];

afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function metafileOf(...inputs: string[]): { inputs: Record<string, unknown> } {
  return { inputs: Object.fromEntries(inputs.map((input) => [input, { bytes: 1, imports: [] }])) };
}

describe("the metafile guard", () => {
  it("passes inputs of allowed packages and the stubbed addons", () => {
    const result = inspectMetafile(
      metafileOf("src/bin.ts", "../generation-services/src/index.ts", "../../node_modules/ws/index.js", "native-addon:sharp"),
      PACKAGE_DIR
    );
    expect(result.violations).toEqual([]);
    expect(result.inputs).toBe(4);
  });

  it("fails an input of a forbidden package", () => {
    const models = relative(PACKAGE_DIR, join(REPO, "packages/models/src/index.ts"));
    const result = inspectMetafile(metafileOf("src/bin.ts", models), PACKAGE_DIR);
    expect(result.violations).toEqual([`bundle input from forbidden package @nodetool-ai/models: ${models}`]);
  });

  it("fails a .node input and an input of a native addon package", () => {
    const sqlite = relative(PACKAGE_DIR, join(REPO, "node_modules/better-sqlite3/lib/index.js"));
    const extract = relative(PACKAGE_DIR, join(REPO, "node_modules/msgpackr-extract/index.js"));
    const result = inspectMetafile(metafileOf("addon/build/Release/x.node", sqlite, extract), PACKAGE_DIR);
    expect(result.violations).toEqual([
      "bundle input is a native addon file: addon/build/Release/x.node",
      `bundle input from forbidden package better-sqlite3: ${sqlite}`,
      `bundle input from native addon package msgpackr-extract: ${extract}`
    ]);
  });

  it("finds a .node file in an output folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "sidecar-guard-"));
    temporary.push(dir);
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "addon.node"), "");
    writeFileSync(join(dir, "sidecar.mjs"), "");
    expect(nodeFilesIn(dir)).toEqual([join(dir, "nested", "addon.node")]);
  });
});

describe("the closure guard", () => {
  it("finds no forbidden package in the production closure of the sidecar", () => {
    const result = inspectClosure(PACKAGE_DIR);
    expect(result.packages).toBeGreaterThan(10);
    expect(result.violations).toEqual([]);
  });

  it("fails a package that depends on a forbidden package, with the chain", () => {
    const dir = mkdtempSync(join(tmpdir(), "sidecar-guard-"));
    temporary.push(dir);
    mkdirSync(join(dir, "node_modules", "@nodetool-ai"), { recursive: true });
    symlinkSync(join(REPO, "packages/websocket"), join(dir, "node_modules", "@nodetool-ai", "websocket"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "guard-fixture", dependencies: { "@nodetool-ai/websocket": "*" } })
    );
    const result = inspectClosure(dir);
    expect(result.violations).toContain(
      "production dependency on forbidden package @nodetool-ai/models: guard-fixture -> @nodetool-ai/websocket -> @nodetool-ai/models"
    );
  });
});
