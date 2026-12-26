import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeAffected,
  DECORATOR_PACKAGES,
  EXTRA_WORKSPACE_PATHS,
  type PackageInfo
} from "../src/affected/affected.js";

const PKGS: PackageInfo[] = [
  { name: "@nodetool-ai/protocol", dir: "packages/protocol", internalDeps: [] },
  {
    name: "@nodetool-ai/runtime",
    dir: "packages/runtime",
    internalDeps: ["@nodetool-ai/protocol"]
  },
  {
    name: "@nodetool-ai/node-sdk",
    dir: "packages/node-sdk",
    internalDeps: ["@nodetool-ai/runtime", "@nodetool-ai/protocol"]
  },
  {
    name: "@nodetool-ai/base-nodes",
    dir: "packages/base-nodes",
    internalDeps: ["@nodetool-ai/node-sdk"]
  },
  {
    name: "@nodetool-ai/cli-harness",
    dir: "packages/cli-harness",
    internalDeps: ["@nodetool-ai/base-nodes", "@nodetool-ai/node-sdk"]
  }
];

describe("computeAffected", () => {
  it("selects only the owning package for a changed test file", () => {
    const r = computeAffected(["packages/protocol/tests/schema.test.ts"], PKGS);
    expect(r.changed).toEqual(["@nodetool-ai/protocol"]);
    expect(r.affected).toEqual(["@nodetool-ai/protocol"]);
  });

  it("keeps the downstream closure for a test helper or a source change", () => {
    for (const files of [["packages/protocol/tests/helpers.ts"], ["packages/protocol/src/a.ts", "packages/protocol/tests/a.test.ts"]]) {
      expect(computeAffected(files, PKGS).affected, files.join(", ")).toContain("@nodetool-ai/runtime");
    }
  });

  it("maps a changed file to its owning package", () => {
    const r = computeAffected(["packages/cli-harness/src/nodetool.ts"], PKGS);
    expect(r.changed).toEqual(["@nodetool-ai/cli-harness"]);
  });

  it("includes the downstream closure of dependents", () => {
    const r = computeAffected(["packages/protocol/src/index.ts"], PKGS);
    // Everything depends on protocol transitively.
    expect(r.affected).toEqual(
      [
        "@nodetool-ai/base-nodes",
        "@nodetool-ai/cli-harness",
        "@nodetool-ai/node-sdk",
        "@nodetool-ai/protocol",
        "@nodetool-ai/runtime"
      ].sort()
    );
  });

  it("flags decorator packages as needing a rebuild", () => {
    const r = computeAffected(["packages/node-sdk/src/registry.ts"], PKGS);
    expect(r.needsBuild).toContain("@nodetool-ai/node-sdk");
    expect(r.needsBuild).toContain("@nodetool-ai/base-nodes");
    expect(r.commands[0]).toBe("npm run build:packages");
  });

  it("does not require a build for leaf, non-decorator packages", () => {
    const r = computeAffected(["packages/cli-harness/src/commands/debug.ts"], PKGS);
    expect(r.needsBuild).toEqual([]);
    expect(r.commands).not.toContain("npm run build:packages");
    expect(r.commands).toContain("npm run test --workspace=packages/cli-harness");
  });

  it("maps top-level workspaces (web/electron) to themselves", () => {
    const r = computeAffected(["web/src/App.tsx"], PKGS);
    expect(r.affected).toEqual(["web"]);
    expect(r.commands).toContain("cd web && npm run typecheck && npm test");
  });

  it("collects files outside any workspace", () => {
    const r = computeAffected(["README.md", "scripts/foo.mjs"], PKGS);
    expect(r.unmatched).toEqual(["README.md", "scripts/foo.mjs"]);
    expect(r.affected).toEqual([]);
  });

  it("picks the most specific package dir", () => {
    const pkgs: PackageInfo[] = [
      { name: "@x/foo", dir: "packages/foo", internalDeps: [] },
      { name: "@x/foo-bar", dir: "packages/foo-bar", internalDeps: [] }
    ];
    const r = computeAffected(["packages/foo-bar/src/x.ts"], pkgs);
    expect(r.changed).toEqual(["@x/foo-bar"]);
  });

  it("exposes the documented decorator package set", () => {
    expect(DECORATOR_PACKAGES.has("@nodetool-ai/base-nodes")).toBe(true);
    expect(DECORATOR_PACKAGES.has("@nodetool-ai/cli-harness")).toBe(false);
  });

  it("maps a workspace outside packages/ to itself", () => {
    const pkgs: PackageInfo[] = [
      ...PKGS,
      {
        name: "@nodetool-ai/reliability-harness",
        dir: "reliability/harness",
        internalDeps: ["@nodetool-ai/node-sdk"]
      }
    ];
    const r = computeAffected(["reliability/harness/src/index.ts"], pkgs);
    expect(r.changed).toEqual(["@nodetool-ai/reliability-harness"]);
    expect(r.unmatched).toEqual([]);
    expect(r.commands).toContain(
      "npm run test --workspace=reliability/harness"
    );
  });

  it("maps a workspace's extra owned dirs to it", () => {
    const pkgs: PackageInfo[] = [
      {
        name: "@nodetool-ai/reliability-harness",
        dir: "reliability/harness",
        internalDeps: [],
        ownedPaths: ["reliability/journeys"]
      }
    ];
    const r = computeAffected(
      ["reliability/journeys/linear-text-pipeline/workflow.json"],
      pkgs
    );
    expect(r.changed).toEqual(["@nodetool-ai/reliability-harness"]);
    expect(r.unmatched).toEqual([]);
  });

  it("includes web, electron, and mobile dependents with top-level commands when manifest names differ from dirs", () => {
    const pkgs: PackageInfo[] = [
      ...PKGS,
      {
        name: "nodetool",
        dir: "web",
        internalDeps: ["@nodetool-ai/protocol"]
      },
      {
        name: "nodetool-electron",
        dir: "electron",
        internalDeps: ["@nodetool-ai/protocol"]
      },
      {
        name: "mobile",
        dir: "mobile",
        internalDeps: ["@nodetool-ai/protocol"]
      }
    ];
    const r = computeAffected(["packages/protocol/src/index.ts"], pkgs);
    expect(r.affected).toEqual(
      expect.arrayContaining(["nodetool", "nodetool-electron", "mobile"])
    );
    expect(r.commands).toEqual(
      expect.arrayContaining([
        "cd web && npm run typecheck && npm test",
        "cd electron && npm run typecheck && npm test",
        "cd mobile && npm run typecheck && npm test"
      ])
    );
    expect(r.commands).not.toContain("npm run test --workspace=web");
    expect(r.commands).not.toContain("npm run test --workspace=electron");
  });
});

describe("EXTRA_WORKSPACE_PATHS", () => {
  const repoRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    ".."
  );

  it("names workspaces the root package.json declares", () => {
    const workspaces = new Set<string>(
      (
        JSON.parse(
          readFileSync(join(repoRoot, "package.json"), "utf8")
        ) as { workspaces?: string[] }
      ).workspaces ?? []
    );
    const names = Object.keys(EXTRA_WORKSPACE_PATHS);
    // Emptying the map would satisfy the loop below by iterating nothing.
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const owner = [...workspaces].find((dir) => {
        try {
          const pkg = JSON.parse(
            readFileSync(join(repoRoot, dir, "package.json"), "utf8")
          ) as { name?: string };
          return pkg.name === name;
        } catch {
          return false;
        }
      });
      expect(owner, `no workspace is named ${name}`).toBeDefined();
    }
  });
});

describe("nodetool affected --base", () => {
  it("hands the ref to git as an argument, never to a shell", async () => {
    const { registerAffectedCommand } = await import(
      "../src/commands/affected.js"
    );
    const dir = mkdtempSync(join(tmpdir(), "affected-base-"));
    const marker = join(dir, "pwned");
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const program = new Command();
      program.exitOverride();
      registerAffectedCommand(program);
      await program.parseAsync(
        ["affected", "--base", `HEAD;touch ${marker};`, "--json"],
        { from: "user" }
      );
      expect(existsSync(marker)).toBe(false);
    } finally {
      exit.mockRestore();
      err.mockRestore();
      log.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("includes web, electron, and mobile dependents when a shared package changes", async () => {
    const { registerAffectedCommand } = await import(
      "../src/commands/affected.js"
    );
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      lines.push(args.map(String).join(" "));
    });
    try {
      const program = new Command();
      program.exitOverride();
      registerAffectedCommand(program);
      await program.parseAsync(
        ["affected", "packages/protocol/src/index.ts", "--json"],
        { from: "user" }
      );
      const parsed = JSON.parse(lines.join("\n")) as {
        affected: string[];
        commands: string[];
      };
      expect(parsed.affected).toEqual(
        expect.arrayContaining(["nodetool", "nodetool-electron", "mobile"])
      );
      expect(parsed.commands).toEqual(
        expect.arrayContaining([
          "cd web && npm run typecheck && npm test",
          "cd electron && npm run typecheck && npm test",
          "cd mobile && npm run typecheck && npm test"
        ])
      );
    } finally {
      log.mockRestore();
    }
  });

  it("handles git renames and non-ASCII paths in both working-tree and --base modes", async () => {
    const { registerAffectedCommand } = await import(
      "../src/commands/affected.js"
    );
    const repo = mkdtempSync(join(tmpdir(), "affected-git-"));
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    const runAffectedJson = async (args: string[]) => {
      const lines: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation((...a) => {
        lines.push(a.map(String).join(" "));
      });
      try {
        const program = new Command();
        program.exitOverride();
        registerAffectedCommand(program, { repoRoot: repo });
        await program.parseAsync(["affected", ...args, "--json"], {
          from: "user"
        });
        return JSON.parse(lines.join("\n")) as {
          changed: string[];
          affected: string[];
          unmatched: string[];
        };
      } finally {
        log.mockRestore();
      }
    };

    try {
      mkdirSync(join(repo, "packages/a/src"), { recursive: true });
      mkdirSync(join(repo, "packages/b/src"), { recursive: true });
      mkdirSync(join(repo, "web/src"), { recursive: true });
      writeFileSync(
        join(repo, "package.json"),
        JSON.stringify({ workspaces: ["packages/*", "web"] })
      );
      writeFileSync(
        join(repo, "packages/a/package.json"),
        JSON.stringify({ name: "@nodetool-ai/a" })
      );
      writeFileSync(
        join(repo, "packages/b/package.json"),
        JSON.stringify({ name: "@nodetool-ai/b" })
      );
      writeFileSync(
        join(repo, "web/package.json"),
        JSON.stringify({
          name: "nodetool",
          dependencies: { "@nodetool-ai/a": "*" }
        })
      );
      writeFileSync(join(repo, "packages/a/src/old.ts"), "export const x = 1;\n");

      git("init", "-q");
      git("config", "user.email", "test@example.invalid");
      git("config", "user.name", "Affected test");
      git("add", ".");
      git("commit", "-qm", "initial");
      const base = git("rev-parse", "HEAD").trim();

      // Staged rename across packages + untracked non-ASCII file
      git("mv", "packages/a/src/old.ts", "packages/b/src/new.ts");
      writeFileSync(join(repo, "packages/a/src/café.ts"), "export const c = 1;\n");

      const workingTree = await runAffectedJson([]);
      expect(workingTree.changed).toEqual(["@nodetool-ai/a", "@nodetool-ai/b"]);
      expect(workingTree.affected).toContain("nodetool");
      expect(workingTree.unmatched).toEqual([]);

      git("add", ".");
      git("commit", "-qm", "rename and unicode");

      const againstBase = await runAffectedJson(["--base", base]);
      expect(againstBase.changed).toEqual(["@nodetool-ai/a", "@nodetool-ai/b"]);
      expect(againstBase.affected).toContain("nodetool");
      expect(againstBase.unmatched).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
