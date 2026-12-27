/**
 * `nodetool affected` — map changed files to the workspaces that need checking.
 *
 * With no file arguments it reads the working-tree changes from git. Prints the
 * affected packages and the minimal build/test commands; `--json` for tooling.
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import {
  computeAffected,
  readWorkspacePackages,
  type AffectedResult
} from "../affected/affected.js";
import { collectChangedFiles } from "../harness/changed-files.js";

interface AffectedCliOptions {
  base?: string;
  json?: boolean;
}

export interface RegisterAffectedOptions {
  repoRoot?: string;
}

/** Read changed file paths from git without quoting non-ASCII names or losing rename sources. */
export function readAffectedFiles(repoRoot: string, base?: string): string[] {
  // argv, never a shell line: `--base` is a git ref, and ref names
  // may carry `;`, `$(…)` and backticks.
  const git = (args: readonly string[]): string =>
    execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8"
    });
  if (base) {
    return collectChangedFiles({
      base,
      statusOutput: "",
      diffOutput: git([
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        `${base}...HEAD`,
        "--"
      ])
    });
  }
  return collectChangedFiles({
    statusOutput: git([
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all"
    ])
  });
}

export function registerAffectedCommand(
  program: Command,
  options?: RegisterAffectedOptions
): void {
  program
    .command("affected [files...]")
    .description(
      "Map changed files (or git working-tree changes) to the workspaces that must be rebuilt/tested"
    )
    .option(
      "--base <ref>",
      "Compare against a git ref (e.g. main) instead of the working tree"
    )
    .option("--json", "Print the result as JSON")
    .action(async (files: string[], opts: AffectedCliOptions) => {
      try {
        const here = dirname(fileURLToPath(import.meta.url));
        // dist layout: packages/cli-harness/dist/commands → repo root is four up.
        const repoRoot =
          options?.repoRoot ?? resolve(here, "..", "..", "..", "..");

        const packages = readWorkspacePackages(repoRoot);
        const changedFiles =
          files.length > 0 ? files : readAffectedFiles(repoRoot, opts.base);

        const result = computeAffected(changedFiles, packages);

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          printAffected(result, changedFiles.length);
        }
      } catch (e) {
        console.error(String(e));
        process.exit(1);
      }
    });
}

function printAffected(result: AffectedResult, fileCount: number): void {
  if (fileCount === 0) {
    console.log("\nNo changed files detected.");
    return;
  }
  console.log(
    `\n${result.affected.length} affected workspace(s) from ${fileCount} changed file(s):`
  );
  for (const name of result.affected) {
    const tag = result.changed.includes(name) ? "changed" : "dependent";
    const build = result.needsBuild.includes(name) ? " (rebuild)" : "";
    console.log(`  ${tag.padEnd(9)} ${name}${build}`);
  }
  if (result.unmatched.length > 0) {
    console.log(`\n${result.unmatched.length} file(s) outside any workspace:`);
    for (const f of result.unmatched.slice(0, 10)) console.log(`  ${f}`);
    if (result.unmatched.length > 10) {
      console.log(`  …and ${result.unmatched.length - 10} more`);
    }
  }
  if (result.commands.length > 0) {
    console.log("\nSuggested commands:");
    for (const cmd of result.commands) console.log(`  ${cmd}`);
  } else {
    console.log("\nNo workspace commands needed.");
  }
}
