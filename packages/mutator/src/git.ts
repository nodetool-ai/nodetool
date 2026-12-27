/** Changed files and functions, from git. */

import { execFileSync } from "node:child_process";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { formDigests, findForms } from "./forms.js";
import { isWithin, pathUnderRoot, safeRealpath, toPosix } from "./project.js";

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function split(output: string): string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

function repoFile(root: string, top: string, entry: string): string {
  const absolute = join(top, entry);
  return pathUnderRoot(root, absolute) ?? absolute;
}

function repoRelativePath(root: string, top: string, path: string): string | null {
  const resolvedPath = resolve(path);
  let candidate: string;
  if (isWithin(top, resolvedPath)) {
    candidate = resolvedPath;
  } else if (isWithin(root, resolvedPath)) {
    candidate = join(safeRealpath(root), relative(resolve(root), resolvedPath));
  } else {
    candidate = join(safeRealpath(dirname(resolvedPath)), basename(resolvedPath));
  }
  const base = isWithin(top, candidate) ? resolve(top) : safeRealpath(top);
  const rel = toPosix(relative(base, candidate));
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    return null;
  }
  return rel;
}

export function toplevel(root: string): string {
  return git(root, ["rev-parse", "--show-toplevel"]).trim();
}

/** Added, modified and untracked files from `git status`, as absolute paths. */
export function statusChangedFiles(root: string): string[] {
  const top = toplevel(root);
  const entries = split(git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]));
  const files: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (code.startsWith("R") || code.startsWith("C")) {
      // The rename's source path follows as its own entry.
      index += 1;
    }
    if (code.includes("D")) {
      continue;
    }
    files.push(repoFile(root, top, path));
  }
  return files;
}

export function mergeBase(root: string, ref: string): string {
  return git(root, ["merge-base", ref, "HEAD"]).trim();
}

/** Files added or modified since `base`, including uncommitted and untracked ones. */
export function filesChangedSince(root: string, base: string): string[] {
  const top = toplevel(root);
  const tracked = split(git(root, ["diff", "--name-only", "-z", "--diff-filter=AMR", base]));
  const untracked = split(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]));
  return [...new Set([...tracked, ...untracked])].map((path) => repoFile(root, top, path));
}

function sourceAt(root: string, base: string, repoPath: string): string | null {
  try {
    return git(root, ["show", `${base}:${repoPath}`]);
  } catch {
    return null;
  }
}

/**
 * Form keys whose text differs from `base`. A new file, or a new function,
 * counts as changed.
 */
export function formsChangedSince(
  root: string,
  base: string,
  path: string,
  fileKey: string,
  source: string
): Set<string> {
  const top = toplevel(root);
  const repoPath = repoRelativePath(root, top, path);
  const current = formDigests(source, findForms(source, path, fileKey));
  const prior = repoPath === null ? null : sourceAt(root, base, repoPath);
  const before = prior === null ? new Map<string, string>() : formDigests(prior, findForms(prior, path, fileKey));
  const changed = new Set<string>();
  for (const [key, digest] of current) {
    if (before.get(key) !== digest) {
      changed.add(key);
    }
  }
  return changed;
}
