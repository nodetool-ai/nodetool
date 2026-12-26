import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWorker, mappedPath, workerCount } from "../src/workers.js";
import { MATH_PACKAGE, project } from "./fixture.js";

describe("createWorker", () => {
  it("copies the package, links its heavy directories, and links every sibling", () => {
    const root = project({
      ...MATH_PACKAGE,
      "package.json": "{}",
      "packages/other/index.mjs": "",
      "packages/math/node_modules/dep/index.js": "",
      "scripts/tool.mjs": "",
      "target/old": ""
    });
    mkdirSync(join(root, ".git"));
    const worker = join(root, "target/mutation-workers/run-x/worker-0");
    createWorker(worker, root, "packages/math");

    expect(lstatSync(join(worker, "scripts")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(worker, "packages/other")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(worker, "packages")).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(worker, "packages/math/src/math.mjs")).isFile()).toBe(true);
    expect(lstatSync(join(worker, "packages/math/tests/run.mjs")).isFile()).toBe(true);
    expect(lstatSync(join(worker, "packages/math/node_modules")).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(worker, "packages/math/node_modules"))).toBe(join(root, "packages/math/node_modules"));
    expect(() => lstatSync(join(worker, "target"))).toThrow();
    expect(() => lstatSync(join(worker, ".git"))).toThrow();
    expect(readFileSync(join(worker, "packages/math/src/math.mjs"), "utf8")).toBe(MATH_PACKAGE["packages/math/src/math.mjs"]);
    writeFileSync(join(worker, "packages/math/src/math.mjs"), "mutated");
    expect(readFileSync(join(root, "packages/math/src/math.mjs"), "utf8")).toBe(MATH_PACKAGE["packages/math/src/math.mjs"]);
    if (process.platform === "win32") {
      writeFileSync(join(worker, "package.json"), "changed");
      expect(readFileSync(join(root, "package.json"), "utf8")).toBe("{}");
    }
  });

  it.skipIf(process.platform === "win32")("copies symlinked package files and survives dangling symlinks and directory cycles", () => {
    const root = project({
      ...MATH_PACKAGE,
      "packages/shared/lib.mjs": "export function inc(n) { return n + 1; }\n",
      "packages/shared/sub/util.mjs": "export const ok = true;\n"
    });
    symlinkSync(join(root, "does-not-exist"), join(root, "dangling-root"));
    symlinkSync(join(root, "packages/missing-pkg"), join(root, "packages/dangling-sibling"));
    symlinkSync(join(root, "packages/math/missing-file"), join(root, "packages/math/dangling-inner"));
    symlinkSync(join(root, "packages/shared/lib.mjs"), join(root, "packages/math/src/linked.mjs"));
    symlinkSync(join(root, "packages/shared/sub"), join(root, "packages/math/src/linked-dir"));
    symlinkSync(join(root, "packages/math"), join(root, "packages/math/self-loop"));

    const worker = join(root, "target/mutation-workers/run-sym/worker-0");
    createWorker(worker, root, "packages/math");

    const workerFile = join(worker, "packages/math/src/linked.mjs");
    expect(lstatSync(workerFile).isSymbolicLink()).toBe(false);
    expect(lstatSync(workerFile).isFile()).toBe(true);
    writeFileSync(workerFile, "mutated");
    expect(readFileSync(join(root, "packages/shared/lib.mjs"), "utf8")).toBe("export function inc(n) { return n + 1; }\n");

    const workerDirFile = join(worker, "packages/math/src/linked-dir/util.mjs");
    expect(lstatSync(join(worker, "packages/math/src/linked-dir")).isSymbolicLink()).toBe(false);
    expect(lstatSync(workerDirFile).isFile()).toBe(true);
    writeFileSync(workerDirFile, "mutated");
    expect(readFileSync(join(root, "packages/shared/sub/util.mjs"), "utf8")).toBe("export const ok = true;\n");

    expect(lstatSync(join(worker, "dangling-root")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(worker, "packages/dangling-sibling")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(worker, "packages/math/dangling-inner")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(worker, "packages/math/self-loop")).isSymbolicLink()).toBe(true);
  });

  it("refuses the project root itself", () => {
    const root = project({ "package.json": "{}" });
    expect(() => createWorker(join(root, "w"), root, "")).toThrow();
  });
});

describe("workerCount", () => {
  it("is the smallest of sites, cores, and the cap", () => {
    expect(workerCount(10, null, 4)).toBe(4);
    expect(workerCount(2, null, 4)).toBe(2);
    expect(workerCount(10, 3, 8)).toBe(3);
    expect(workerCount(0, null, 4)).toBe(1);
  });
});

describe("mappedPath", () => {
  it("maps a real path into the worker", () => {
    expect(mappedPath("/w", "/root", "/root/packages/a/src/x.ts")).toBe(join("/w", "packages/a/src/x.ts"));
  });

  it("rejects sibling-prefix and outside paths", () => {
    expect(() => mappedPath("/w", "/root", "/root-other/packages/a/src/x.ts")).toThrow(/outside project root/);
    expect(() => mappedPath("/w", "/root", "/elsewhere/x.ts")).toThrow(/outside project root/);
  });

  it.skipIf(process.platform === "win32")("maps paths across a symlinked project root", () => {
    const root = project(MATH_PACKAGE);
    const linkParent = realpathSync(mkdtempSync(join(tmpdir(), "mutator-link-")));
    const linkRoot = join(linkParent, "checkout");
    symlinkSync(root, linkRoot);
    expect(mappedPath("/w", linkRoot, join(root, "packages/math/src/math.mjs"))).toBe(join("/w", "packages/math/src/math.mjs"));
  });
});
