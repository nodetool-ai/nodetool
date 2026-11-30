import { execFileSync } from "node:child_process";
import { basename, dirname } from "node:path";

export {
  describeEnvLoad,
  envFileCandidates,
  envFilePermissionWarnings,
  loadCliEnvironment,
  type EnvFileCandidate,
  type EnvFileReport,
  type EnvFileScope,
  type EnvLoadOptions,
  type EnvLoadResult
} from "@nodetool-ai/config/env-files";

/** True when git tracks the file. False when git is missing or the file is outside a repository. */
export function isGitTracked(path: string): boolean {
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", basename(path)], { cwd: dirname(path), stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    // Untracked, outside a repository, or no git executable.
    return false;
  }
}

/**
 * Remove `--env-file <path>` and `--env-file=<path>` from argv, before any
 * `--`, so command features never see the flag.
 */
export function extractEnvFileFlag(argv: readonly string[]): { argv: string[]; envFile?: string } {
  const rest: string[] = [];
  let envFile: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index] ?? "";
    if (argument === "--") { rest.push(...argv.slice(index)); break; }
    if (argument === "--env-file") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) { throw new Error("--env-file needs a path, e.g. --env-file ./staging.env"); }
      envFile = value;
      index++;
    } else if (argument.startsWith("--env-file=")) {
      envFile = argument.slice("--env-file=".length);
      if (!envFile) { throw new Error("--env-file needs a path, e.g. --env-file=./staging.env"); }
    } else {
      rest.push(argument);
    }
  }
  return envFile === undefined ? { argv: rest } : { argv: rest, envFile };
}
