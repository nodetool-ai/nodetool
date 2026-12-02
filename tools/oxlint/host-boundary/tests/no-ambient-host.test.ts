import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const fixtureDirectory = mkdtempSync(
  join(root, "packages", "llm-nodes", "src", ".host-boundary-test-")
);
const oxlint = join(root, "node_modules", "oxlint", "bin", "oxlint");
const config = join(root, ".oxlintrc.json");

afterAll(() => {
  rmSync(fixtureDirectory, { recursive: true, force: true });
});

function lint(source: string): { status: number | null; errors: string[] } {
  const file = join(fixtureDirectory, "fixture.ts");
  writeFileSync(file, source);
  const result = spawnSync(
    process.execPath,
    [oxlint, file, "--config", config, "--format=json"],
    { cwd: root, encoding: "utf8" }
  );
  expect(result.error).toBeUndefined();
  const report = JSON.parse(result.stdout);
  const errors = report.diagnostics.filter(
    (item: { code: string }) => item.code === "host-boundary(no-ambient-host)"
  );
  return {
    status: result.status,
    errors: errors.map((item: { message: string }) => item.message)
  };
}

describe("host-boundary/no-ambient-host", () => {
  it.each([
    'import fs from "node:fs"; void fs;',
    'import { readFile } from "node:fs/promises"; void readFile;',
    'import { spawn } from "node:child_process"; void spawn;',
    'import fs from "fs"; void fs;',
    'void import("node:fs");',
    'void importNodeBuiltin("node:child_process");',
    "export const key = process.env.API_KEY;",
    'export const key = process["env"];',
    'export const run = () => fetch("https://example.com");',
    'export const run = () => globalThis.fetch("https://example.com");'
  ])("rejects ambient host access: %s", (source) => {
    const result = lint(source);
    expect(result.status).toBe(1);
    expect(result.errors).toHaveLength(1);
  });

  it("allows type-only imports and host/member methods", () => {
    const result = lint(
      [
        'import type { Stats } from "node:fs";',
        "export type S = Stats;",
        'export const run = (host: { io: { files: (r: "scratch") => unknown; fetch: (u: string) => unknown } }) => {',
        '  host.io.files("scratch");',
        '  return host.io.fetch("https://example.com");',
        "};"
      ].join("\n")
    );
    expect(result.status).toBe(0);
    expect(result.errors).toHaveLength(0);
  });

  it("ratchets baseline entries: allows listed count, rejects additions, fails stale entries", () => {
    const isolatedRoot = realpathSync(mkdtempSync(join(tmpdir(), "host-ratchet-")));
    try {
      const pluginDirectory = join(isolatedRoot, "tools/oxlint/host-boundary");
      mkdirSync(pluginDirectory, { recursive: true });
      mkdirSync(join(isolatedRoot, "packages/nodes-core/src"), {
        recursive: true
      });
      cpSync(
        join(root, "tools/oxlint/host-boundary/index.mjs"),
        join(pluginDirectory, "index.mjs")
      );
      symlinkSync(
        join(root, "node_modules"),
        join(isolatedRoot, "node_modules"),
        process.platform === "win32" ? "junction" : "dir"
      );
      const statement = "process.env";
      writeFileSync(
        join(pluginDirectory, "migration-baseline.json"),
        JSON.stringify({
          "packages/nodes-core/src/fixture.ts": [
            { kind: "env", target: "process.env", statement, count: 1 }
          ]
        })
      );
      const isolatedConfig = join(isolatedRoot, ".oxlintrc.json");
      writeFileSync(
        isolatedConfig,
        JSON.stringify({
          jsPlugins: [join(pluginDirectory, "index.mjs")],
          rules: { "host-boundary/no-ambient-host": "error" }
        })
      );
      const fixture = join(isolatedRoot, "packages/nodes-core/src/fixture.ts");
      for (const [source, status, message] of [
        ["export const a = process.env.FOO;", 0, ""],
        ["export const a = process.env.FOO; export const b = process.env.BAR;", 1, "process.env"],
        ["export const a = 42;", 1, "unused migration baseline"]
      ] as const) {
        writeFileSync(fixture, source);
        const result = spawnSync(
          process.execPath,
          [oxlint, fixture, "--config", isolatedConfig, "--format=json"],
          { cwd: isolatedRoot, encoding: "utf8" }
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stdout + result.stderr).toBe(status);
        if (message) {
          expect(result.stdout).toContain(message);
        }
      }
    } finally {
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  });

  it("has no baseline entries for the migrated llm-nodes scratch files", () => {
    const baseline = JSON.parse(
      readFileSync(
        join(root, "tools/oxlint/host-boundary/migration-baseline.json"),
        "utf8"
      )
    );
    expect(baseline).not.toHaveProperty("packages/llm-nodes/src/nodes/shots.ts");
    expect(baseline).not.toHaveProperty(
      "packages/llm-nodes/src/nodes/video-frames.ts"
    );
  });
});
