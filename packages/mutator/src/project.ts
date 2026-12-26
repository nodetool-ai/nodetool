/** Locate packages, their test commands, and their coverage reports. */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isText } from "./json.js";

export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

export function toPosix(path: string): string {
  return path.split("\\").join("/");
}

export function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function isWithin(root: string, target: string): boolean {
  const rel = toPosix(relative(resolve(root), resolve(target)));
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
}

/** Express `path` beneath `root`, resolving symlinks on `root`/`path` if needed, or `null` if outside `root`. */
export function pathUnderRoot(root: string, path: string): string | null {
  const top = resolve(root);
  const resolved = resolve(path);
  if (isWithin(top, resolved)) {
    return resolved;
  }
  const realTop = safeRealpath(top);
  const realPath = safeRealpath(resolved);
  if (isWithin(realTop, realPath)) {
    return join(top, relative(realTop, realPath));
  }
  return null;
}

export function relativeKey(root: string, path: string): string {
  const normalized = pathUnderRoot(root, path);
  return toPosix(relative(resolve(root), normalized ?? resolve(path)));
}

/** The nearest directory at or above `file` that holds a package.json. */
export function packageDirOf(file: string, root: string): string {
  const top = resolve(root);
  const normalized = pathUnderRoot(top, file);
  if (normalized === null) {
    return top;
  }
  let directory = dirname(normalized);
  while (isWithin(top, directory)) {
    if (existsSync(join(directory, "package.json"))) {
      return directory;
    }
    if (directory === top) {
      break;
    }
    const parent = dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }
  return top;
}

interface PackageJson {
  scripts?: Record<string, string>;
}

function readPackage(directory: string): PackageJson {
  try {
    const parsed: PackageJson = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    return parsed;
  } catch {
    return {};
  }
}

export function usesVitest(directory: string): boolean {
  const test = readPackage(directory).scripts?.test ?? "";
  if (/vitest/.test(test)) {
    return true;
  }
  return ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"].some((name) =>
    existsSync(join(directory, name))
  );
}

export function hasScript(directory: string, name: string): boolean {
  return isText(readPackage(directory).scripts?.[name]);
}

/** POSIX single-quote a shell argument. */
export function quote(value: string): string {
  return /^[\w./@:=+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The default test command for a package. unclebob/mutator runs `npm test`.
 * A Vitest package runs only the tests whose import graph reaches the mutated
 * file. Both phases allocate one inner Vitest worker. Only mutant runs stop
 * after the first failure, which already establishes that the mutant is killed.
 */
export function defaultTestCommand(packageDir: string, phase: "baseline" | "mutant" = "baseline"): string {
  if (usesVitest(packageDir)) {
    return `npx --no-install vitest related --run --passWithNoTests --maxWorkers=1${phase === "mutant" ? " --bail=1" : ""} {file}`;
  }
  return "npm test";
}

/** `{file}` is the mutated file relative to the command's directory. */
export function expandCommand(command: string, file: string, cwd: string): string {
  return command.replace(/\{file\}/g, quote(toPosix(relative(cwd, file))));
}
