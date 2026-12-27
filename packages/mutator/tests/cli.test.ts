import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { isSourceFile, parseArgs, type Options, run, selectFiles, UsageError } from "../src/cli.js";
import { packageDirOf } from "../src/project.js";
import { ShellRunner, type CommandResult, type CommandRunner } from "../src/runner.js";
import { gitInit, MATH_PACKAGE, project } from "./fixture.js";

function parsed(argv: string[]): Options {
  const options = parseArgs(argv);
  if (options === "help") {
    throw new Error("expected options, got help");
  }
  return options;
}

function capture() {
  let out = "";
  let err = "";
  return {
    io: { out: (text: string) => void (out += text), err: (text: string) => void (err += text) },
    get out() {
      return out;
    },
    get err() {
      return err;
    }
  };
}

class CountingRunner implements CommandRunner {
  verbose = false;
  calls = 0;
  private readonly shell = new ShellRunner();
  run(command: string, cwd: string, timeout: number | null) {
    this.calls += 1;
    return this.shell.run(command, cwd, timeout);
  }
}

const TEST = ["--no-coverage", "--test-command", "node tests/run.mjs"];

describe("run", { timeout: 30_000 }, () => {
  it.each([false, true])("runs the complete baseline and stops only an already killed Vitest mutant (survives=%s)", async (survives) => {
    const root = project({
      "packages/math/package.json": JSON.stringify({ name: "math", type: "module", scripts: { test: "vitest run" } }),
      "packages/math/src/math.mjs": "export function compare(value, threshold) { return value > threshold; }\n",
      "packages/math/tests/math.test.mjs": [
        'import { it, expect } from "vitest";',
        'import { compare } from "../src/math.mjs";',
        `it("checks the comparison", () => expect(compare(${survives ? 2 : 1}, 1)).toBe(${survives}));`,
        'it("runs the later control", () => expect(compare(3, 1)).toBe(true));'
      ].join("\n")
    });
    symlinkSync(dirname(dirname(fileURLToPath(import.meta.resolve("vitest/package.json")))), join(root, "node_modules"), "junction");
    const results: CommandResult[] = [];
    const shell = new ShellRunner();
    const runner: CommandRunner = {
      verbose: false,
      run: async (command, cwd, timeout) => {
        const result = await shell.run(command, cwd, timeout);
        results.push(result);
        return result;
      }
    };
    const output = capture();
    const code = await run(["--root", root, "--no-coverage", join(root, "packages/math/src/math.mjs")], output.io, runner);
    expect(code).toBe(survives ? 3 : 0);
    expect(results).toHaveLength(2);
    expect(results[0]?.code).toBe(0);
    expect(stripVTControlCharacters(results[0]?.output ?? "")).toMatch(/Tests\s+2 passed/);
    expect(stripVTControlCharacters(results[1]?.output ?? "")).toMatch(survives ? /Tests\s+2 passed/ : /Tests\s+1 failed \(2\)/);
    expect(output.out).toContain(survives ? "SURVIVED" : "KILLED");
  });

  it.each([
    {
      label: "the generated Vitest command",
      options: [],
      expected: "npx --no-install vitest related --run --passWithNoTests --maxWorkers=1 src/math.mjs",
      mutant: "npx --no-install vitest related --run --passWithNoTests --maxWorkers=1 --bail=1 src/math.mjs"
    },
    {
      label: "an unchanged custom command",
      options: ["--test-command", "custom-oracle --workers=3 {file}"],
      expected: "custom-oracle --workers=3 src/math.mjs",
      mutant: "custom-oracle --workers=3 src/math.mjs"
    }
  ])("uses $label for the baseline and every selected mutant", async ({ options, expected, mutant }) => {
    const root = project({
      ...MATH_PACKAGE,
      "packages/math/package.json": JSON.stringify({ name: "math", type: "module", scripts: { test: "vitest run" } })
    });
    const commands: string[] = [];
    const runner: CommandRunner = {
      verbose: false,
      run: async (command) => {
        commands.push(command);
        return { code: 0, timedOut: false, seconds: 0, output: "" };
      }
    };

    const code = await run(
      ["--root", root, "--no-coverage", ...options, join(root, "packages/math/src/math.mjs")],
      capture().io,
      runner
    );

    expect(code).toBe(3);
    expect(commands).toEqual([expected, mutant, mutant, mutant]);
  });

  it("kills, survives, records the snapshot, and leaves the source alone", async () => {
    const root = project(MATH_PACKAGE);
    const source = join(root, "packages/math/src/math.mjs");
    const before = readFileSync(source, "utf8");
    const output = capture();

    const code = await run(["--root", root, ...TEST, source], output.io);

    // `n > 0` -> `n >= 0` survives: no test checks zero. `0 -> 1` survives
    // for the same reason. `*` -> `/` and `2 -> ...` change double(3).
    expect(output.out).toContain("SURVIVED  packages/math/src/math.mjs:2 > -> >=");
    expect(output.out).toContain("SURVIVED  packages/math/src/math.mjs:2 0 -> 1");
    expect(output.out).toContain("KILLED    packages/math/src/math.mjs:5 * -> /");
    expect(code).toBe(3);
    expect(readFileSync(source, "utf8")).toBe(before);

    const snapshot = JSON.parse(readFileSync(join(root, ".metrics/mutate/packages.math.src.math.json"), "utf8"));
    expect(snapshot).toMatchObject({ version: 1, source: "packages/math/src/math.mjs", namespace: "packages.math.src.math" });
    expect(snapshot.forms).toEqual([
      expect.objectContaining({ id: "defn/isPositive", killed: 0, survived: 2, uncovered: 0, sites: 2 }),
      expect.objectContaining({ id: "defn/double", killed: 1, survived: 0, sites: 1 })
    ]);
    expect(Object.values(snapshot.outcomes).sort()).toEqual(["killed", "survived", "survived"]);
  });

  it("reruns only survivors and rewritten functions on the next run", async () => {
    const root = project(MATH_PACKAGE);
    const source = join(root, "packages/math/src/math.mjs");
    await run(["--root", root, ...TEST, source], capture().io);

    const again = new CountingRunner();
    await run(["--root", root, ...TEST, source], capture().io, again);
    // One baseline and the two survivors. The killed mutant is carried forward.
    expect(again.calls).toBe(3);
    const snapshot = JSON.parse(readFileSync(join(root, ".metrics/mutate/packages.math.src.math.json"), "utf8"));
    expect(snapshot.forms[1]).toMatchObject({ id: "defn/double", killed: 1, survived: 0 });

    writeFileSync(source, readFileSync(source, "utf8").replace("n * 2", "n * 2 "));
    const rewritten = new CountingRunner();
    await run(["--root", root, ...TEST, source], capture().io, rewritten);
    expect(rewritten.calls).toBe(4);

    const all = new CountingRunner();
    await run(["--root", root, ...TEST, "--mutate-all", source], capture().io, all);
    expect(all.calls).toBe(4);
  });

  it("exits 0 when every mutant is killed", async () => {
    const root = project({
      ...MATH_PACKAGE,
      "packages/math/tests/run.mjs": `${MATH_PACKAGE["packages/math/tests/run.mjs"]}check(isPositive(0) === false);\ncheck(isPositive(1) === true);\n`
    });
    expect(await run(["--root", root, ...TEST, join(root, "packages/math/src/math.mjs")], capture().io)).toBe(0);
  });

  it("exits 2 and writes nothing when the baseline fails", async () => {
    const root = project(MATH_PACKAGE);
    const output = capture();
    const code = await run(
      ["--root", root, "--no-coverage", "--test-command", "exit 4", join(root, "packages/math/src/math.mjs")],
      output.io
    );
    expect(code).toBe(2);
    expect(output.err).toContain("Baseline failed for packages/math/src/math.mjs");
    expect(existsSync(join(root, ".metrics"))).toBe(false);
  });

  it("counts a mutant that hangs as killed", async () => {
    const root = project({
      "packages/loop/package.json": "{}\n",
      "packages/loop/src/loop.mjs": "export function go() {\n  while (false) {}\n}\n",
      "packages/loop/tests/run.mjs": 'import { go } from "../src/loop.mjs";\ngo();\n'
    });
    const output = capture();
    const code = await run(
      ["--root", root, ...TEST, "--timeout-factor", "1", join(root, "packages/loop/src/loop.mjs")],
      output.io
    );
    expect(output.out).toContain("KILLED    packages/loop/src/loop.mjs:2 false -> true");
    expect(code).toBe(0);
  });

  it("marks sites uncovered when the coverage report misses the file", async () => {
    const root = project({ ...MATH_PACKAGE, "packages/math/coverage/lcov.info": "SF:src/other.mjs\nend_of_record\n" });
    const output = capture();
    const code = await run(
      ["--root", root, "--use-existing-coverage", "--test-command", "node tests/run.mjs", join(root, "packages/math/src/math.mjs")],
      output.io
    );
    expect(code).toBe(0);
    expect(output.err).toContain("No coverage data for packages/math/src/math.mjs");
    expect(output.out).toContain("UNCOVERED packages/math/src/math.mjs:2 > -> >=");
  });

  it("runs only the lines a coverage report hits", async () => {
    const root = project({ ...MATH_PACKAGE, "packages/math/coverage/lcov.info": "SF:src/math.mjs\nDA:5,1\nend_of_record\n" });
    const output = capture();
    const code = await run(
      ["--root", root, "--use-existing-coverage", "--test-command", "node tests/run.mjs", join(root, "packages/math/src/math.mjs")],
      output.io
    );
    expect(code).toBe(0);
    expect(output.out).toContain("KILLED    packages/math/src/math.mjs:5 * -> /");
    expect(output.out).toContain("UNCOVERED packages/math/src/math.mjs:2 > -> >=");
  });

  it("with --base, mutates only functions changed since the base", async () => {
    const root = project(MATH_PACKAGE);
    gitInit(root);
    const source = join(root, "packages/math/src/math.mjs");
    writeFileSync(source, readFileSync(source, "utf8").replace("n * 2", "n * 2 + 0"));
    const output = capture();
    await run(["--root", root, ...TEST, "--base", "HEAD"], output.io);
    expect(output.out).not.toContain("math.mjs:2");
    expect(output.out).toContain("math.mjs:5 * -> /");
    expect(output.out).toContain("math.mjs:5 + -> -");
  });

  it("lists sites with --scan without running anything", async () => {
    const root = project(MATH_PACKAGE);
    const runner = new CountingRunner();
    const output = capture();
    expect(await run(["--root", root, "--scan", join(root, "packages")], output.io, runner)).toBe(0);
    expect(runner.calls).toBe(0);
    expect(output.out).toContain("Scan: 3 mutation sites in packages/math/src/math.mjs");
    expect(output.out).toContain("  packages/math/src/math.mjs:2 > -> >=  [defn/isPositive]");
  });

  it("prints help and rejects bad options", async () => {
    const output = capture();
    expect(await run(["--help"], output.io)).toBe(0);
    expect(output.out).toContain("Usage: nodetool-mutator");
    expect(await run(["--bogus"], capture().io)).toBe(1);
  });

  it("kills sibling child groups and waits for workers before deleting overlays on worker error", async () => {
    const root = project(MATH_PACKAGE);
    const markerDir = realpathSync(mkdtempSync(join(tmpdir(), "mutator-err-")));
    const started = join(markerDir, "started");
    const survived = join(markerDir, "survived");
    const runner = new ShellRunner();
    let mutantCalls = 0;
    const controlled: CommandRunner = {
      verbose: false,
      dispose: () => runner.dispose(),
      run: async (command, cwd, timeout) => {
        if (timeout === null) {
          return { code: 0, timedOut: false, seconds: 0.1, output: "" };
        }
        mutantCalls += 1;
        if (mutantCalls === 1) {
          const script = [
            `require('node:fs').writeFileSync(${JSON.stringify(started)}, 'ok');`,
            `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(survived)}, 'alive'), 800);`
          ].join(" ");
          return runner.run(`${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`, cwd, 5);
        }
        const deadline = Date.now() + 3000;
        while (!existsSync(started) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error("worker boom");
      }
    };
    try {
      await expect(
        run(["--root", root, "--no-coverage", "--max-workers", "2", join(root, "packages/math/src/math.mjs")], capture().io, controlled)
      ).rejects.toThrow("worker boom");
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(existsSync(survived)).toBe(false);
    } finally {
      runner.dispose();
      rmSync(markerDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("kills active child groups before removing worker overlays on SIGTERM", async () => {
    const root = project(MATH_PACKAGE);
    const markerDir = realpathSync(mkdtempSync(join(tmpdir(), "mutator-sig-")));
    const started = join(markerDir, "started");
    const survived = join(markerDir, "survived");
    const runner = new ShellRunner();
    const controlled: CommandRunner = {
      verbose: false,
      dispose: () => runner.dispose(),
      run: async (_command, cwd, timeout) => {
        if (timeout === null) {
          return { code: 0, timedOut: false, seconds: 0.1, output: "" };
        }
        const script = [
          `require('node:fs').writeFileSync(${JSON.stringify(started)}, 'ok');`,
          `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(survived)}, 'alive'), 800);`
        ].join(" ");
        return runner.run(`${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`, cwd, 5);
      }
    };
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    try {
      const pending = run(
        ["--root", root, "--no-coverage", "--max-workers", "1", join(root, "packages/math/src/math.mjs")],
        capture().io,
        controlled
      );
      const deadline = Date.now() + 3000;
      while (!existsSync(started) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(existsSync(started)).toBe(true);
      process.emit("SIGTERM", "SIGTERM");
      await pending.catch(() => {});
      expect(exitSpy).toHaveBeenCalledWith(143);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(existsSync(survived)).toBe(false);
    } finally {
      exitSpy.mockRestore();
      runner.dispose();
      rmSync(markerDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("mutates a symlinked package source file without modifying the real file", async () => {
    const realSource = "export function double(n) {\n  return n * 2;\n}\n";
    const root = project({
      "packages/shared/real.mjs": realSource,
      "packages/math/package.json": '{ "name": "math", "type": "module" }\n',
      "packages/math/tests/run.mjs": [
        'import { readFileSync } from "node:fs";',
        'import { double } from "../src/alias.mjs";',
        `if (readFileSync(${JSON.stringify("__REAL__")}, "utf8") !== ${JSON.stringify(realSource)}) process.exit(2);`,
        "if (double(3) !== 6) process.exit(1);"
      ].join("\n")
    });
    const realPath = join(root, "packages/shared/real.mjs");
    writeFileSync(
      join(root, "packages/math/tests/run.mjs"),
      readFileSync(join(root, "packages/math/tests/run.mjs"), "utf8").replace("__REAL__", realPath)
    );
    mkdirSync(join(root, "packages/math/src"), { recursive: true });
    const aliasPath = join(root, "packages/math/src/alias.mjs");
    symlinkSync(realPath, aliasPath);

    const output = capture();
    const code = await run(["--root", root, ...TEST, aliasPath], output.io);
    expect(code).toBe(0);
    expect(output.out).toContain("KILLED    packages/math/src/alias.mjs:2 * -> /");
    expect(readFileSync(realPath, "utf8")).toBe(realSource);
  });

  it.skipIf(process.platform === "win32")("refuses to mutate a file that resolves through a linked directory into the real tree", async () => {
    const distSource = "export function double(n) {\n  return n * 2;\n}\n";
    const root = project({
      ...MATH_PACKAGE,
      "packages/math/dist/built.mjs": distSource
    });
    const distFile = join(root, "packages/math/dist/built.mjs");
    await expect(run(["--root", root, ...TEST, distFile], capture().io)).rejects.toThrow(/outside worker overlay/);
    expect(readFileSync(distFile, "utf8")).toBe(distSource);
  });

  it.skipIf(process.platform === "win32")("supports --base, --changed, and existing coverage through a symlinked checkout", async () => {
    const root = project({
      ...MATH_PACKAGE,
      "packages/math/coverage/lcov.info": `SF:${join("__REAL__", "packages/math/src/math.mjs")}\nDA:2,1\nDA:5,1\nend_of_record\n`
    });
    writeFileSync(
      join(root, "packages/math/coverage/lcov.info"),
      readFileSync(join(root, "packages/math/coverage/lcov.info"), "utf8").replace("__REAL__", root)
    );
    gitInit(root);
    const realSource = join(root, "packages/math/src/math.mjs");
    writeFileSync(realSource, readFileSync(realSource, "utf8").replace("n * 2", "n * 2 + 0"));

    const linkParent = realpathSync(mkdtempSync(join(tmpdir(), "mutator-symlink-checkout-")));
    const linkRoot = join(linkParent, "repo");
    symlinkSync(root, linkRoot);
    try {
      expect(selectFiles(parsed(["--root", linkRoot, "--changed"]), linkRoot)).toEqual([
        join(linkRoot, "packages/math/src/math.mjs")
      ]);
      expect(selectFiles(parsed(["--root", linkRoot, "--base", "HEAD", "packages/math"]), linkRoot)).toEqual([
        join(linkRoot, "packages/math/src/math.mjs")
      ]);

      const output = capture();
      const code = await run(
        ["--root", linkRoot, "--use-existing-coverage", "--test-command", "node tests/run.mjs", "--base", "HEAD"],
        output.io
      );
      expect(code).toBe(3);
      expect(output.out).not.toContain("math.mjs:2");
      expect(output.out).toContain("math.mjs:5 * -> /");
      expect(output.out).toContain("math.mjs:5 + -> -");
    } finally {
      rmSync(linkParent, { recursive: true, force: true });
    }
  });
});

describe("parseArgs", () => {
  it("reads options", () => {
    expect(parseArgs(["--base", "origin/main", "--max-workers", "2", "--lines", "3,4", "src"], "/r")).toMatchObject({
      root: "/r",
      base: "origin/main",
      maxWorkers: 2,
      lines: new Set([3, 4]),
      targets: ["src"]
    });
    expect(() => parseArgs(["--max-workers", "0"])).toThrow(UsageError);
    expect(() => parseArgs(["--changed", "--base", "x"])).toThrow(UsageError);
  });
});

describe("selectFiles", () => {
  it("walks sources and skips tests, declarations, and build output", () => {
    const root = project({
      "pkg/src/a.ts": "",
      "pkg/src/a.test.ts": "",
      "pkg/src/b.d.ts": "",
      "pkg/tests/c.ts": "",
      "pkg/dist/d.js": "",
      "pkg/src/__tests__/e.ts": ""
    });
    expect(selectFiles(parsed(["--root", root]), root)).toEqual([join(root, "pkg/src/a.ts")]);
    expect(selectFiles(parsed(["--root", root, "a.ts"]), root)).toEqual([join(root, "pkg/src/a.ts")]);
    expect(selectFiles(parsed(["--root", root, "nomatch"]), root)).toEqual([]);
    expect(selectFiles(parsed(["--root", root, "--exclude", "pkg/src"]), root)).toEqual([]);
  });

  it("ignores sibling-prefix directories in packageDirOf and git file selection", () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "mutator-sibling-")));
    try {
      const repo = join(parent, "repo");
      const appDir = join(repo, "packages/app");
      const appCliDir = join(repo, "packages/app-cli");
      const siblingRepo = join(parent, "repo-other");
      mkdirSync(join(appDir, "src"), { recursive: true });
      mkdirSync(join(appCliDir, "src"), { recursive: true });
      mkdirSync(join(siblingRepo, "pkg/src"), { recursive: true });
      writeFileSync(join(appDir, "package.json"), "{}");
      writeFileSync(join(appCliDir, "package.json"), "{}");
      writeFileSync(join(siblingRepo, "pkg/package.json"), "{}");
      writeFileSync(join(appDir, "src/a.ts"), "export const a = 1;\n");
      writeFileSync(join(appCliDir, "src/b.ts"), "export const b = 1;\n");
      writeFileSync(join(siblingRepo, "pkg/src/c.ts"), "export const c = 1;\n");
      gitInit(repo);
      writeFileSync(join(appDir, "src/a.ts"), "export const a = 2;\n");
      writeFileSync(join(appCliDir, "src/b.ts"), "export const b = 2;\n");

      expect(packageDirOf(join(siblingRepo, "pkg/src/c.ts"), repo)).toBe(repo);
      expect(packageDirOf(join(appCliDir, "src/b.ts"), appDir)).toBe(appDir);
      expect(selectFiles(parsed(["--root", appDir, "--changed"]), appDir)).toEqual([join(appDir, "src/a.ts")]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("knows source files", () => {
    expect(isSourceFile("x.ts")).toBe(true);
    expect(isSourceFile("x.spec.tsx")).toBe(false);
    expect(isSourceFile("x.json")).toBe(false);
  });
});
