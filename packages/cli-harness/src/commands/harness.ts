/**
 * `nodetool harness` — list the registry, audit surface coverage, and run
 * the gate.
 *
 * The registry (src/harness/registry.ts) is the source of truth for
 * harness-first engineering: `list` prints every headless harness and what it
 * can do; `audit` prints each product surface with the harnesses covering it
 * and the documented gaps (`--strict` exits non-zero while any gap remains);
 * `gate` maps a diff onto surfaces and runs the selfcheck of every harness
 * covering a touched surface — the checks are selected by the diff, not by
 * the author. `gate`'s changed-file collection (rename handling, deleted
 * files, base-ref + working-tree merge) lives in ../harness/changed-files.ts;
 * `--timeout <seconds>` bounds each selfcheck (default 900s, fails closed on
 * timeout); a code file no surface claims fails the gate outright, and
 * `--strict` also fails on a touched surface only a gap note covers.
 * Selfchecks that only re-run workspace test suites `npm run test:affected`
 * already runs (`suiteOnly`) are skipped unless `--include-suites`.
 * `--jobs <n>` runs the cheap selfchecks n at a time, each one's output
 * buffered and printed as one block; expensive selfchecks stay serial.
 *
 * Every import of a built workspace package in this file is lazy, so the
 * planning commands (`list`, `audit`, `gate --dry-run`) work on a tree whose
 * `dist/` is not built (see ../nodetool.ts).
 */
import type { Command } from "commander";
import { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { printCommandError } from "@nodetool-ai/pack-manager/command-errors";
import {
  HARNESSES,
  SURFACES,
  auditHarnessCoverage,
  isUnclaimedPath,
  planGate,
  type GateCheck,
  type GatePlan
} from "../harness/registry.js";
import {
  computeAffected,
  readWorkspacePackages,
  type PackageInfo
} from "../affected/affected.js";
import {
  auditCapabilityCoverage,
  planCapabilityMappingGate,
  resolveGateBaseRef,
  readGateCapabilityTable
} from "../harness/capability-coverage.js";
import { CAPABILITY_COVERAGE } from "../harness/capability-table.js";
import {
  readChangedFiles,
  isGateRelevantCodeFile,
  isGlobalGateFile
} from "../harness/changed-files.js";
import {
  estimateCheckWeight,
  parseShardSpec,
  partitionChecks,
  shardChecks,
  type GateShard,
  type GateShardSummary
} from "../harness/shard.js";

export {
  estimateCheckWeight,
  parseShardSpec,
  partitionChecks,
  shardChecks,
  type GateShard,
  type GateShardSummary
};

/** Sentinel exit code for a selfcheck the gate had to kill on timeout. */
const TIMEOUT_EXIT_CODE = 124;

/**
 * How much a selfcheck may print before the gate stops buffering it.
 *
 * `--json` captures each selfcheck's output, and `spawnSync`'s default cap is
 * 1 MB: past that Node kills the child and leaves a signal behind, which the
 * gate read as a timeout. A jest leg covering a whole component tree prints
 * more than that in warnings alone, so a passing suite was reported as
 * "exceeded 900s" after three minutes.
 */
const SELFCHECK_MAX_BUFFER = 256 * 1024 * 1024;

/** Where the coverage table lives, as git sees it. */
const CAPABILITY_TABLE_PATH =
  "packages/cli-harness/src/harness/capability-table.ts";

function harnessRequiresCheckout(command: string): boolean {
  return !/^(?:nodetool(?:-chat)?\b|echo .*\| nodetool-chat\b)/.test(command) ||
    command.startsWith("nodetool affected");
}

function harnessRepositoryRoot(): string | null {
  let directory = resolve(process.cwd());
  for (;;) {
    if (existsSync(join(directory, ".git")) &&
      existsSync(join(directory, "packages/cli-harness/src/harness/registry.ts"))) {
      return directory;
    }
    const parent = dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

export function registerHarnessCommands(program: Command): void {
  const harness = program
    .command("harness")
    .description("Harness-first engineering: inventory and coverage audit");

  harness
    .command("list")
    .description("List CLI commands and repository checks, marking checks that require a NodeTool checkout")
    .option("--json", "Print the registry as JSON")
    .action((opts: { json?: boolean }) => {
      if (opts.json) {
        console.log(JSON.stringify(HARNESSES.map((harness) => ({
          ...harness,
          requiresCheckout: harnessRequiresCheckout(harness.command)
        })), null, 2));
        return;
      }
      console.log(`\n${HARNESSES.length} harnesses:\n`);
      for (const h of HARNESSES) {
        const caps = h.capabilities.length
          ? ` [${h.capabilities.join(", ")}]`
          : "";
        const tool = h.agentTool ? `  (agent tool: ${h.agentTool})` : "";
        console.log(`  ${h.id.padEnd(18)} ${h.kind.padEnd(9)} ${h.title}`);
        const availability = harnessRequiresCheckout(h.command) ? " [NodeTool checkout required]" : " [installed CLI]";
        console.log(`  ${"".padEnd(18)} ${h.command}${availability}${caps}${tool}`);
        console.log("");
      }
      console.log("Docs: https://github.com/nodetool-ai/nodetool/blob/main/docs/HARNESS_FIRST.md\n");
    });

  harness
    .command("audit")
    .description(
      "Audit surface coverage: every surface needs a harness or a documented gap"
    )
    .option("--json", "Print the audit result as JSON")
    .option("--strict", "Exit non-zero while any surface gap remains")
    .action((opts: { json?: boolean; strict?: boolean }) => {
      const result = auditHarnessCoverage();

      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `\nSurface coverage: ${result.coveredCount}/${SURFACES.length} covered, ${result.gapCount} gap(s)\n`
        );
        for (const s of result.surfaces) {
          if (s.covered) {
            console.log(`  ok   ${s.id.padEnd(20)} ${s.harnesses.join(", ")}`);
          } else {
            console.log(`  GAP  ${s.id.padEnd(20)} ${s.title}`);
          }
        }
        const gaps = result.surfaces.filter((s) => !s.covered);
        if (gaps.length > 0) {
          console.log("\nDocumented gaps:");
          for (const s of gaps) console.log(`\n  ${s.id}: ${s.gap}`);
        }
        if (result.undocumentedGaps.length > 0) {
          console.log(
            `\nUNDOCUMENTED gaps (no harness, no gap note): ${result.undocumentedGaps.join(", ")}`
          );
        }
        if (result.unknownHarnessRefs.length > 0) {
          console.log(
            `\nUnknown harness references: ${result.unknownHarnessRefs.join(", ")}`
          );
        }
        if (result.orphanHarnesses.length > 0) {
          console.log(
            `\nHarnesses no surface claims: ${result.orphanHarnesses.join(", ")}`
          );
        }
        console.log("");
      }

      const broken =
        result.undocumentedGaps.length > 0 ||
        result.unknownHarnessRefs.length > 0;
      if (broken || (opts.strict && result.gapCount > 0)) {
        process.exit(1);
      }
    });

  harness
    .command("capabilities")
    .description(
      "Audit capability coverage: every capability needs a suite, an eval case, or a gap note"
    )
    .option("--json", "Print the audit result as JSON")
    .option("--strict", "Exit non-zero while any capability gap remains")
    .action(async (opts: { json?: boolean; strict?: boolean }) => {
      // Lazy: declared-capabilities imports the built agents package.
      const { declaredCapabilities } = await import(
        "../harness/declared-capabilities.js"
      );
      const result = auditCapabilityCoverage(
        declaredCapabilities(),
        CAPABILITY_COVERAGE,
        HARNESSES
      );

      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `\nCapability coverage: ${result.coveredCount}/${result.rows.length} covered, ${result.gapCount} gap(s)\n`
        );
        for (const row of result.rows) {
          if (!row.covered) {
            console.log(`  GAP  ${row.name.padEnd(32)} ${row.module}`);
          }
        }
        const gaps = result.rows.filter((r) => !r.covered);
        if (gaps.length > 0) {
          console.log("\nDocumented gaps:");
          for (const row of gaps) console.log(`\n  ${row.name}: ${row.gap}`);
        }
        for (const [label, list] of [
          ["Capabilities with no entry", result.unmapped],
          ["Entries naming no capability", result.stale],
          ["Entries with no coverage and no gap note", result.undocumentedGaps],
          ["Entries naming an unknown selfcheck", result.unknownSelfchecks],
          ["Entries claiming a selfcheck with no suite", result.selfchecksWithoutSuites],
          ["Contract drift", result.contractDrift],
          ["Module mismatches", result.moduleMismatches],
          ["Duplicate entries", result.duplicates]
        ] as const) {
          if (list.length > 0) console.log(`\n${label}: ${list.join(", ")}`);
        }
        console.log("");
      }

      const broken =
        result.unmapped.length > 0 ||
        result.stale.length > 0 ||
        result.undocumentedGaps.length > 0 ||
        result.unknownSelfchecks.length > 0 ||
        result.selfchecksWithoutSuites.length > 0 ||
        result.contractDrift.length > 0 ||
        result.moduleMismatches.length > 0 ||
        result.duplicates.length > 0;
      if (broken || (opts.strict && result.gapCount > 0)) {
        process.exit(1);
      }
    });

  harness
    .command("gate [files...]")
    .description(
      "Map a diff to touched surfaces and run their harnesses' selfchecks"
    )
    .option(
      "--base <ref>",
      "Diff against a git ref (e.g. main) instead of the working tree"
    )
    .option("--all", "Ignore the diff and run every selfcheck")
    .option("--expensive", "Include expensive selfchecks (bundle staging etc.)")
    .option(
      "--include-suites",
      "Also run selfchecks that only re-run suites `npm run test:affected` runs"
    )
    .option(
      "--deps",
      "Also touch surfaces inside workspaces that depend on a changed one"
    )
    .option("--dry-run", "Print the plan without running anything")
    .option("--json", "Print the plan (and results, unless --dry-run) as JSON")
    .option(
      "--strict",
      "Exit non-zero when the diff touches a surface only a gap note covers"
    )
    .option(
      "--timeout <seconds>",
      "Kill a selfcheck that runs longer than this many seconds (default 900)",
      "900"
    )
    .option(
      "--jobs <n>",
      "Run up to n cheap selfchecks at once (default 1, serial)",
      "1"
    )
    .option(
      "--shard <index/total>",
      "Run only 1-based shard <index> of <total> of the selected selfchecks"
    )
    .action(
      async (
        files: string[],
        opts: {
          base?: string;
          all?: boolean;
          expensive?: boolean;
          includeSuites?: boolean;
          deps?: boolean;
          dryRun?: boolean;
          json?: boolean;
          strict?: boolean;
          timeout?: string;
          jobs?: string;
          shard?: string;
        }
      ) => {
        const repoRoot = harnessRepositoryRoot();
        if (!repoRoot) {
          process.exit(printCommandError(new Error(
            "harness gate requires a NodeTool Git checkout with repository test scripts. Run it from the checkout root. For a local document, use nodetool validate, jsscript test, app debug, or timeline debug."
          ), opts.json));
        }

        let shard: GateShard | undefined;
        if (opts.shard !== undefined) {
          try {
            shard = parseShardSpec(opts.shard);
          } catch (error) {
            process.exit(printCommandError(error, opts.json));
          }
        }

        // An unusable --timeout falls back to the default, and so does the
        // number the TIMEOUT line prints: it said "exceeded NaNs" before.
        const requestedTimeout = Number(opts.timeout ?? "900");
        const timeoutSeconds =
          Number.isFinite(requestedTimeout) && requestedTimeout > 0
            ? requestedTimeout
            : 900;
        const timeoutMs = timeoutSeconds * 1000;
        const jobsRequested = Number(opts.jobs ?? "1");
        const jobs =
          Number.isInteger(jobsRequested) && jobsRequested > 0
            ? jobsRequested
            : 1;

        let changedFiles = files;
        if (changedFiles.length === 0 && !opts.all) {
          changedFiles = readChangedFiles(repoRoot, opts.base);
        }

        const mappingViolations = opts.all
          ? []
          : await capabilityMappingViolations(
              repoRoot,
              opts.base ?? "HEAD",
              changedFiles
            );
        if (!opts.json && mappingViolations.length > 0) {
          console.log(
            "\nCapability mapping violations (harness capabilities):"
          );
          for (const v of mappingViolations) console.log(`  ${v}`);
        }

        const plan: GatePlan = opts.all
          ? {
              changedFiles: [],
              globalFiles: [],
              surfaces: [],
              checks: HARNESSES.filter((h) => h.selfcheck).map((h) => ({
                harnessId: h.id,
                command: h.selfcheck!.command,
                cost: h.selfcheck!.cost,
                suiteOnly: h.selfcheck!.suiteOnly ?? false,
                surfaces: []
              })),
              manual: [],
              uncoveredSurfaces: [],
              unmappedFiles: []
            }
          : planGate(
              changedFiles,
              undefined,
              undefined,
              opts.deps ? readWorkspacePackages(repoRoot) : undefined
            );

        const { toRun, skippedExpensive, skippedSuites, prunedSuites } = selectChecks(
          plan.checks,
          {
            expensive: opts.expensive,
            includeSuites: opts.includeSuites,
            globalFiles: plan.globalFiles,
            changedFiles: plan.changedFiles,
            workspaces: readWorkspacePackages(repoRoot)
          }
        );
        const checksToRun = shard ? shardChecks(toRun, shard) : toRun;
        const shardSummary: GateShardSummary | undefined = shard
          ? {
              index: shard.index,
              total: shard.total,
              checkCount: checksToRun.length,
              totalChecks: toRun.length,
              harnessIds: checksToRun.map((c) => c.harnessId)
            }
          : undefined;
        const unmappedCodeFiles = unclaimedCodeFiles(plan.unmappedFiles, repoRoot);

        if (!opts.json) {
          printGatePlan(
            plan,
            checksToRun.length,
            skippedExpensive.length,
            skippedSuites,
            opts.all,
            shardSummary
          );
          if (prunedSuites.length > 0) {
            console.log(
              "\nSteps left out because `npm run test:affected` runs their whole suite:"
            );
            for (const p of prunedSuites) {
              for (const c of p.commands) console.log(`  ${p.harnessId}: ${c}`);
            }
          }
          if (unmappedCodeFiles.length > 0) {
            console.log(
              "\nCode files no surface claims (the gate fails on these):"
            );
            for (const f of unmappedCodeFiles) console.log(`  ${f}`);
          }
        }

        const skippedSuiteIds = skippedSuites.map((c) => c.harnessId);

        if (opts.dryRun) {
          if (opts.json) {
            const payload: {
              plan: GatePlan;
              shard?: GateShardSummary;
              skippedSuites: string[];
              prunedSuites: PrunedSuites[];
              mappingViolations: string[];
              unmappedCodeFiles: string[];
            } = {
              plan,
              skippedSuites: skippedSuiteIds,
              prunedSuites,
              mappingViolations,
              unmappedCodeFiles
            };
            if (shardSummary) {
              payload.shard = shardSummary;
            }
            console.log(JSON.stringify(payload, null, 2));
          }
          if (
            mappingViolations.length > 0 ||
            unmappedCodeFiles.length > 0 ||
            (opts.strict && plan.uncoveredSurfaces.length > 0)
          ) {
            process.exit(1);
          }
          return;
        }

        const results = await executeChecks(checksToRun, {
          repoRoot,
          json: opts.json === true,
          timeoutMs,
          timeoutSeconds,
          jobs
        });

        const failed = results.filter((r) => !r.ok);
        if (opts.json) {
          const payload: {
            plan: GatePlan;
            shard?: GateShardSummary;
            results: GateCheckResult[];
            skippedSuites: string[];
            prunedSuites: PrunedSuites[];
            mappingViolations: string[];
            unmappedCodeFiles: string[];
          } = {
            plan,
            results,
            skippedSuites: skippedSuiteIds,
            prunedSuites,
            mappingViolations,
            unmappedCodeFiles
          };
          if (shardSummary) {
            payload.shard = shardSummary;
          }
          console.log(JSON.stringify(payload, null, 2));
        } else if (checksToRun.length > 0) {
          console.log(
            `\nGate: ${results.length - failed.length}/${results.length} selfchecks passed`
          );
          for (const r of failed) {
            const label = r.timedOut
              ? "TIMEOUT"
              : r.killed
                ? "KILLED"
                : "FAIL";
            console.log(
              `  ${label} ${r.harnessId} (exit ${r.exitCode}): ${r.command}`
            );
          }
          console.log("");
        }

        if (
          failed.length > 0 ||
          mappingViolations.length > 0 ||
          unmappedCodeFiles.length > 0 ||
          (opts.strict && plan.uncoveredSurfaces.length > 0)
        ) {
          process.exit(1);
        }
      }
    );
}

/**
 * Split a plan's checks into what runs now and what is deliberately left out.
 * A suite-only check is skipped (and named) rather than silently dropped:
 * `npm run test:affected` runs the same suites for the same diff, so running
 * them here again is pure repetition unless `--include-suites` asks for it.
 *
 * The same holds for one `npm run test --workspace=<pkg>` step of a chained
 * selfcheck when `test:affected` runs that package's whole suite for this
 * diff: every backend package `computeAffected` returns for `changedFiles`
 * (the CI `test-packages-*` shards run the same set), or every workspace on a
 * global diff. Such a step is pruned from the command and listed in
 * `prunedSuites`, and a check left with no step is skipped. Web and electron
 * steps are kept outside a global diff, because `test:affected` may run only
 * the tests related to their own changed files.
 */
/**
 * The changed code files no surface claims, which fail the gate. A directory
 * recorded in UNCLAIMED_PATHS has already been judged. A deleted file has no
 * code left to cover, so removing a package does not need a surface for it.
 */
export function unclaimedCodeFiles(
  unmappedFiles: readonly string[],
  repoRoot: string
): string[] {
  return unmappedFiles
    .filter(isGateRelevantCodeFile)
    .filter((f) => !isUnclaimedPath(f))
    .filter((f) => existsSync(join(repoRoot, f)));
}

export function selectChecks(
  checks: readonly GateCheck[],
  opts: {
    expensive?: boolean;
    includeSuites?: boolean;
    globalFiles?: readonly string[];
    changedFiles?: readonly string[];
    workspaces?: readonly PackageInfo[];
  }
): {
  toRun: GateCheck[];
  skippedExpensive: GateCheck[];
  skippedSuites: GateCheck[];
  prunedSuites: PrunedSuites[];
} {
  const covered = opts.includeSuites
    ? new Set<string>()
    : coveredWorkspaces(opts);
  const skippedSuites: GateCheck[] = [];
  const prunedSuites: PrunedSuites[] = [];
  const rest: GateCheck[] = [];
  for (const c of checks) {
    if (!opts.includeSuites && c.suiteOnly) {
      skippedSuites.push(c);
      continue;
    }
    const pruned = pruneCoveredSuites(c.command, covered);
    if (pruned.command === null) {
      skippedSuites.push(c);
    } else if (pruned.removed.length > 0) {
      prunedSuites.push({ harnessId: c.harnessId, commands: pruned.removed });
      rest.push({ ...c, command: pruned.command });
    } else {
      rest.push(c);
    }
  }
  return {
    toRun: rest.filter((c) => opts.expensive || c.cost === "cheap"),
    skippedExpensive: rest.filter((c) => !opts.expensive && c.cost === "expensive"),
    skippedSuites,
    prunedSuites
  };
}

export interface PrunedSuites {
  harnessId: string;
  /** The test steps left out because `test:affected` runs them in full. */
  commands: string[];
}

/**
 * Workspaces, by name and directory, whose whole test suite `npm run
 * test:affected` runs for this diff. A global gate file selects the full
 * pass, so every package plus web and electron. Otherwise the backend
 * packages `computeAffected` returns: `test:affected` runs exactly those
 * through turbo, and `scripts/ci-plan.mjs` starts the shard of each of them.
 */
function coveredWorkspaces(opts: {
  globalFiles?: readonly string[];
  changedFiles?: readonly string[];
  workspaces?: readonly PackageInfo[];
}): Set<string> {
  const isBackend = (p: PackageInfo): boolean =>
    /^(packages|reliability)\/[^/]+$/.test(p.dir);
  const workspaces = opts.workspaces ?? [];
  if (opts.globalFiles?.some(isGlobalGateFile)) {
    return new Set(
      workspaces
        .filter((p) => isBackend(p) || p.dir === "web" || p.dir === "electron")
        .flatMap((p) => [p.name, p.dir])
    );
  }
  if (!opts.changedFiles?.length) return new Set();
  const affected = new Set(computeAffected(opts.changedFiles, workspaces).affected);
  return new Set(
    workspaces
      .filter((p) => isBackend(p) && affected.has(p.name))
      .flatMap((p) => [p.name, p.dir])
  );
}

/**
 * Remove the `npm run test --workspace=…` steps whose workspaces are all
 * covered from a `&&` chain. Returns `command: null` when no step is left,
 * and the command unchanged when it is outside the restricted grammar below.
 */
function pruneCoveredSuites(
  command: string,
  covered: ReadonlySet<string>
): { command: string | null; removed: string[] } {
  const steps = covered.size > 0 ? splitAndChain(command) : null;
  if (!steps) return { command, removed: [] };
  const removed = steps.filter((s) => isCoveredTestStep(s.tokens, covered));
  if (removed.length === 0) return { command, removed: [] };
  const kept = steps.filter((s) => !removed.includes(s));
  return {
    command: kept.length > 0 ? kept.map((s) => s.text).join(" && ") : null,
    removed: removed.map((s) => s.text)
  };
}

/**
 * Split a command into its `&&` steps, each with its source text and words.
 * Quotes may protect filter expressions such as 'one|two'. Shell expansion,
 * redirection and every operator other than `&&` reject the whole command.
 */
function splitAndChain(
  command: string
): Array<{ text: string; tokens: string[] }> | null {
  if (/[$`\\\n\r;<>%!^]/.test(command)) {
    return null;
  }
  const steps: Array<{ text: string; tokens: string[] }> = [];
  let segment: string[] = [];
  let segmentStart = 0;
  let token = "";
  let quote = "";
  const flush = (): void => {
    if (token) {
      segment.push(token);
    }
    token = "";
  };
  const close = (end: number): boolean => {
    flush();
    if (segment.length === 0) return false;
    steps.push({ text: command.slice(segmentStart, end).trim(), tokens: segment });
    segment = [];
    return true;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command.charAt(i);
    if (quote) {
      if (char === quote) {
        quote = "";
      } else {
        token += char;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (/\s/.test(char)) {
      flush();
    } else if (char === "&" && command[i + 1] === "&") {
      if (!close(i)) return null;
      i++;
      segmentStart = i + 1;
    } else if (";&|<>()*?{}[]#".includes(char)) {
      return null;
    } else {
      token += char;
    }
  }
  if (quote || !close(command.length)) {
    return null;
  }
  return steps;
}

/** `npm [run] test --workspace=<covered>… [-- <file filters>]`. */
function isCoveredTestStep(
  tokens: readonly string[],
  covered: ReadonlySet<string>
): boolean {
  let i = 0;
  if (tokens[i++] !== "npm") {
    return false;
  }
  if (tokens[i] === "run") {
    i++;
  }
  if (tokens[i++] !== "test") {
    return false;
  }
  let count = 0;
  while (tokens[i]?.startsWith("--workspace=")) {
    const workspace = tokens[i];
    if (!workspace || !covered.has(workspace.slice("--workspace=".length))) {
      return false;
    }
    i++;
    count++;
  }
  if (count === 0) {
    return false;
  }
  if (i === tokens.length) {
    return true;
  }
  if (tokens[i++] !== "--") {
    return false;
  }
  return tokens.slice(i).every((arg) => !arg.startsWith("-") ||
    arg === "--runInBand" || /^(--testPathPattern|--testNamePattern)=.+/.test(arg)
  );
}

export interface GateCheckResult {
  harnessId: string;
  command: string;
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
  /** Killed by a signal or a spawn error that is not the timeout. */
  killed: boolean;
  /** Wall-clock execution time, excluding time waiting for a pool worker. */
  durationMs: number;
}

export interface ExecuteChecksOptions {
  repoRoot: string;
  json: boolean;
  timeoutMs: number;
  timeoutSeconds: number;
  jobs: number;
}

/** What one selfcheck did, before the gate interprets it. */
interface RawOutcome {
  status: number | null;
  signal: NodeJS.Signals | null;
  /** `ETIMEDOUT` when the gate's timer fired, else a spawn error's code. */
  errorCode: string | undefined;
  hasError: boolean;
  stdout: string;
  stderr: string;
}

/** Cap on what a failing selfcheck prints into `--json` mode's stderr. */
const FAILURE_OUTPUT_CHARS = 20_000;

/**
 * Selfchecks decide their own module resolution: strip the `nodetool-dev`
 * conditions this CLI may be running under (set by `npm run dev:nodetool`), or
 * dist-mode scripts like reliability:ring0 resolve packages to src/ and fail.
 */
function selfcheckEnv(): NodeJS.ProcessEnv {
  const nodeOptions = (process.env["NODE_OPTIONS"] ?? "")
    .replace(/--conditions[= ]nodetool-dev/g, "")
    .trim();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(nodeOptions ? { NODE_OPTIONS: nodeOptions } : { NODE_OPTIONS: "" })
  };
  // Managed runtime bins can contain a different Node ABI than this checkout.
  const pathKey = process.platform === "win32"
    ? Object.keys(env).find(key => key.toLowerCase() === "path") ?? "PATH"
    : "PATH";
  env[pathKey] = [dirname(process.execPath), env[pathKey]].filter(Boolean).join(delimiter);
  if (process.platform === "win32") {
    for (const key of Object.keys(env)) {
      if (key !== pathKey && key.toLowerCase() === "path") delete env[key];
    }
  }
  return env;
}

function selfcheckShell(): string | boolean {
  if (process.platform !== "win32") {
    return true;
  }
  const bash = process.env["NODETOOL_BASH"] ??
    join(process.env["ProgramFiles"] ?? "C:/Program Files", "Git", "bin", "bash.exe");
  if (!existsSync(bash)) {
    throw new Error("Windows harness commands need Git Bash. Set NODETOOL_BASH to bash.exe.");
  }
  return bash;
}

/** Kill switches for every selfcheck process group still running. */
const liveGroups = new Set<() => void>();

function killProcessTree(child: ChildProcess): void {
  if (child.pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    // Windows has no POSIX process groups. Wait for the tree before continuing.
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function killLiveGroups(): void {
  for (const kill of liveGroups) kill();
}

function interruptGate(): never {
  killLiveGroups();
  process.exit(130);
}

function terminateGate(): never {
  killLiveGroups();
  process.exit(143);
}

/**
 * Tie a selfcheck's process group to the gate's own lifetime and return the
 * release to call once it has settled. Each check leads its own group
 * (`detached`) on POSIX so a timeout can kill everything its shell started.
 * Detaching also keeps terminal Ctrl-C from reaching the check. The handlers
 * prevent an interrupted gate from leaving it running. They live only while a group
 * does, and are shared, so `--jobs` past ten adds no listener per check.
 */
function trackGroup(killGroup: () => void): () => void {
  if (liveGroups.size === 0) {
    process.on("exit", killLiveGroups);
    process.on("SIGINT", interruptGate);
    process.on("SIGTERM", terminateGate);
  }
  liveGroups.add(killGroup);
  return () => {
    if (!liveGroups.delete(killGroup) || liveGroups.size > 0) return;
    process.removeListener("exit", killLiveGroups);
    process.removeListener("SIGINT", interruptGate);
    process.removeListener("SIGTERM", terminateGate);
  };
}

/** Run one serial selfcheck, retaining live output and bounded JSON capture. */
async function runCheckSerial(
  check: GateCheck,
  o: ExecuteChecksOptions
): Promise<RawOutcome> {
  const { spawn } = await import("node:child_process");
  return new Promise<RawOutcome>((resolveOutcome) => {
    const stdout = { chunks: [] as Buffer[], bytes: 0 };
    const stderr = { chunks: [] as Buffer[], bytes: 0 };
    let errorCode: string | undefined;
    let settled = false;
    const child = spawn(check.command, {
      cwd: o.repoRoot,
      shell: selfcheckShell(),
      stdio: o.json ? ["ignore", "pipe", "pipe"] : "inherit",
      detached: process.platform !== "win32",
      windowsHide: true,
      env: selfcheckEnv()
    });
    let groupKilled = false;
    const killGroup = (): void => {
      if (groupKilled) {
        return;
      }
      groupKilled = true;
      killProcessTree(child);
    };
    const release = trackGroup(killGroup);
    const settle = (
      status: number | null,
      signal: NodeJS.Signals | null
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      release();
      resolveOutcome({
        status,
        signal,
        errorCode,
        hasError: errorCode !== undefined,
        stdout: Buffer.concat(stdout.chunks, stdout.bytes).toString("utf8"),
        stderr: Buffer.concat(stderr.chunks, stderr.bytes).toString("utf8")
      });
    };
    const kill = (reason: string): void => {
      if (errorCode !== undefined) {
        return;
      }
      errorCode = reason;
      killGroup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle(null, "SIGKILL");
    };
    const timer = setTimeout(() => kill("ETIMEDOUT"), o.timeoutMs);
    const capture = (
      stream: { chunks: Buffer[]; bytes: number },
      chunk: Buffer
    ): void => {
      if (errorCode !== undefined) {
        return;
      }
      const remaining = SELFCHECK_MAX_BUFFER - stream.bytes;
      const take = Math.min(chunk.length, remaining);
      if (take > 0) {
        stream.chunks.push(chunk.subarray(0, take));
        stream.bytes += take;
      }
      if (chunk.length > remaining) {
        kill("ENOBUFS");
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      capture(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      capture(stderr, chunk);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      errorCode ??= error.code ?? "UNKNOWN";
      settle(null, null);
    });
    child.on("close", (status, signal) => {
      settle(status, signal);
    });
  });
}

/**
 * Run one selfcheck without blocking, buffering its output. A stream keeps only
 * its tail past the cap instead of killing the child, which is what a full
 * pipe did to `spawnSync` (see SELFCHECK_MAX_BUFFER). The child leads its own
 * process group so the timeout's SIGKILL reaches what the shell started, and
 * the result settles at the kill rather than waiting on pipes a grandchild
 * still holds.
 */
async function runCheckAsync(
  check: GateCheck,
  o: ExecuteChecksOptions
): Promise<RawOutcome> {
  const { spawn } = await import("node:child_process");
  const cap = o.json ? FAILURE_OUTPUT_CHARS : SELFCHECK_MAX_BUFFER;
  return new Promise<RawOutcome>((resolveOutcome) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: NodeJS.ErrnoException | undefined;
    let settled = false;
    const child = spawn(check.command, {
      cwd: o.repoRoot,
      shell: selfcheckShell(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
      env: selfcheckEnv()
    });
    let groupKilled = false;
    const killGroup = (): void => {
      if (groupKilled) return;
      groupKilled = true;
      killProcessTree(child);
    };
    const release = trackGroup(killGroup);
    const settle = (
      status: number | null,
      signal: NodeJS.Signals | null
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      release();
      resolveOutcome({
        status,
        signal,
        errorCode: timedOut ? "ETIMEDOUT" : spawnError?.code,
        hasError: timedOut || spawnError !== undefined,
        stdout,
        stderr
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
      settle(null, "SIGKILL");
    }, o.timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      stdout += d;
      if (stdout.length > cap) stdout = stdout.slice(-cap);
    });
    child.stderr?.on("data", (d: string) => {
      stderr += d;
      if (stderr.length > cap) stderr = stderr.slice(-cap);
    });
    child.on("error", (e) => {
      spawnError = e;
      settle(null, null);
    });
    child.on("close", (code, signal) => settle(code, signal));
  });
}

/**
 * Turn what a selfcheck did into a result and print its report. `emit` receives
 * the text so a parallel run can print it as one block.
 *
 * Fails closed on a kill: a timeout or any other signal leaves `status` null,
 * which counts as a failure, never as the "no exit code, assume ok" case. Only
 * ETIMEDOUT is reported as a timeout, though — every other signal used to be
 * too, and a check killed for some other reason then claimed to have run for
 * the full `--timeout` when it had run for three minutes.
 */
function interpretOutcome(
  check: GateCheck,
  raw: RawOutcome,
  o: ExecuteChecksOptions,
  durationMs: number
): { result: GateCheckResult; stdoutText: string; stderrText: string } {
  const timedOut = raw.errorCode === "ETIMEDOUT";
  const killed = raw.signal != null || raw.hasError;
  const exitCode = timedOut ? TIMEOUT_EXIT_CODE : (raw.status ?? 1);
  let stderrText = "";
  let stdoutText = "";
  if (o.json && (timedOut || killed || exitCode !== 0)) {
    const output = `${raw.stdout}\n${raw.stderr}`.slice(-FAILURE_OUTPUT_CHARS);
    stderrText = `\n${check.harnessId} failed (exit ${exitCode}):\n${output}\n`;
  }
  if (!o.json && timedOut) {
    stdoutText = `\nTIMEOUT ${check.harnessId} exceeded ${o.timeoutSeconds}s: ${check.command}\n`;
  } else if (!o.json && killed) {
    stdoutText = `\nKILLED ${check.harnessId} (${raw.signal ?? raw.errorCode}): ${check.command}\n`;
  }
  return {
    result: {
      harnessId: check.harnessId,
      command: check.command,
      ok: !timedOut && !killed && exitCode === 0,
      exitCode,
      timedOut,
      killed,
      durationMs
    },
    stdoutText,
    stderrText
  };
}

/**
 * Run the selected selfchecks and return their results in plan order.
 *
 * With `jobs` of 1 every check runs serially in plan order with live output.
 * With more, the cheap checks run `jobs` at a time with buffered output
 * printed per check as a block, then the expensive ones run serially: they
 * stage bundles and bind ports, so they cannot share a machine with each other
 * or with the cheap pool.
 */
export async function executeChecks(
  checks: readonly GateCheck[],
  o: ExecuteChecksOptions
): Promise<GateCheckResult[]> {
  const results: GateCheckResult[] = new Array(checks.length);

  const runSerial = async (index: number): Promise<void> => {
    const check = checks[index]!;
    process.stderr.write(`START ${check.harnessId}\n`);
    const started = performance.now();
    if (!o.json) console.log(`\n── ${check.harnessId}: ${check.command}\n`);
    const { result, stdoutText, stderrText } = interpretOutcome(
      check,
      await runCheckSerial(check, o),
      o,
      Math.round(performance.now() - started)
    );
    if (stderrText) process.stderr.write(stderrText);
    if (stdoutText) process.stdout.write(stdoutText);
    results[index] = result;
    process.stderr.write(
      `${result.ok ? "PASS" : "FAIL"} ${check.harnessId} (${result.durationMs}ms)\n`
    );
  };

  if (o.jobs <= 1) {
    for (let i = 0; i < checks.length; i++) await runSerial(i);
    return results;
  }

  const cheap: number[] = [];
  const expensive: number[] = [];
  checks.forEach((c, i) => (c.cost === "cheap" ? cheap : expensive).push(i));

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < cheap.length) {
      const index = cheap[next++]!;
      const check = checks[index]!;
      process.stderr.write(`START ${check.harnessId}\n`);
      const started = performance.now();
      const raw = await runCheckAsync(check, o);
      const { result, stdoutText, stderrText } = interpretOutcome(
        check, raw, o, Math.round(performance.now() - started)
      );
      // One block per check, written without an await in between, so output
      // from checks that finish together does not interleave.
      if (!o.json) {
        process.stdout.write(`\n── ${check.harnessId}: ${check.command}\n\n${raw.stdout}`);
        if (raw.stderr) process.stderr.write(raw.stderr);
      }
      if (stderrText) process.stderr.write(stderrText);
      if (stdoutText) process.stdout.write(stdoutText);
      results[index] = result;
      process.stderr.write(
        `${result.ok ? "PASS" : "FAIL"} ${check.harnessId} (${result.durationMs}ms)\n`
      );
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(o.jobs, cheap.length) }, () => worker())
  );
  for (const index of expensive) await runSerial(index);
  return results;
}

export function printGatePlan(
  plan: GatePlan,
  runCount: number,
  skippedExpensive: number,
  skippedSuites: readonly GateCheck[],
  all?: boolean,
  shard?: GateShardSummary
): void {
  const skipNote = [
    shard
      ? `shard ${shard.index}/${shard.total}: ${shard.checkCount}/${shard.totalChecks}`
      : "",
    skippedExpensive > 0
      ? `${skippedExpensive} expensive skipped — pass --expensive`
      : "",
    skippedSuites.length > 0
      ? `${skippedSuites.length} suite-only skipped — pass --include-suites`
      : ""
  ].filter(Boolean);
  const suffix = skipNote.length > 0 ? ` (${skipNote.join("; ")})` : "";
  const printSkippedSuites = (): void => {
    if (skippedSuites.length === 0) return;
    console.log(
      "\nCovered by `npm run test:affected` (selfcheck only re-runs those suites):"
    );
    for (const c of skippedSuites) console.log(`  ${c.harnessId}`);
  };
  if (all) {
    console.log(
      shard
        ? `\nRunning ${runCount} selfcheck(s)${suffix}`
        : `\nRunning all ${runCount} selfcheck(s)${suffix}`
    );
    printSkippedSuites();
    return;
  }
  if (plan.changedFiles.length === 0) {
    console.log("\nNo changed files — nothing to gate.");
    return;
  }
  if (plan.globalFiles.length > 0) {
    console.log(
      `\n${plan.globalFiles.length} global file(s) force every selfcheck:`
    );
    for (const f of plan.globalFiles.slice(0, 8)) console.log(`  ${f}`);
    if (plan.globalFiles.length > 8) {
      console.log(`  …and ${plan.globalFiles.length - 8} more`);
    }
  }
  console.log(
    `\n${plan.changedFiles.length} changed file(s) touch ${plan.surfaces.length} surface(s):`
  );
  for (const s of plan.surfaces) {
    const via = s.viaDependency ? "  (via dependency)" : "";
    console.log(`  ${s.id.padEnd(20)} (${s.files.length} file(s))${via}`);
  }
  if (plan.unmappedFiles.length > 0) {
    console.log(`\n${plan.unmappedFiles.length} file(s) outside any surface:`);
    for (const f of plan.unmappedFiles.slice(0, 8)) console.log(`  ${f}`);
    if (plan.unmappedFiles.length > 8) {
      console.log(`  …and ${plan.unmappedFiles.length - 8} more`);
    }
  }
  if (plan.uncoveredSurfaces.length > 0) {
    console.log(
      `\nTouched surfaces with NO harness (documented gaps): ${plan.uncoveredSurfaces.join(", ")}`
    );
  }
  if (plan.manual.length > 0) {
    console.log("\nManual harnesses (need a target/key — run yourself):");
    for (const m of plan.manual) {
      console.log(`  ${m.harnessId.padEnd(18)} ${m.command}`);
    }
  }
  printSkippedSuites();
  console.log(`\n${runCount} selfcheck(s) to run${suffix}`);
}

/**
 * A capability whose declared contract moved without its coverage mapping
 * moving with it. Adding a capability, or changing what one promises, means
 * saying which eval case or suite covers the new contract — a refactor that
 * leaves the contract alone says nothing and runs the mapped checks as usual.
 */
async function capabilityMappingViolations(
  repoRoot: string,
  baseRef: string,
  changedFiles: readonly string[]
): Promise<string[]> {
  const { execFileSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");

  // argv, never a shell line: `--base` is a git ref, and ref names may carry
  // `;`, `$(…)` and backticks.
  const git = (args: readonly string[]): string =>
    execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });



  let working: string;
  try {
    working = readFileSync(join(repoRoot, CAPABILITY_TABLE_PATH), "utf8");
  } catch {
    // Running from a package without the source tree; nothing to compare.
    return [];
  }
  return planCapabilityMappingGate(
    readGateCapabilityTable(resolveGateBaseRef(baseRef, git), git),
    working,
    changedFiles
  ).violations.map((v) => v.detail);
}
