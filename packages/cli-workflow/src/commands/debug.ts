import {trimHyphens} from "@nodetool-ai/cli-common/trimHyphens";
/**
 * `nodetool debug` — the workflow debug harness command.
 *
 * Runs a workflow end-to-end on the headless server and (optionally) in a real
 * browser, then writes a debug bundle (workflow JSON, every message/log/output/
 * error, an OpenTelemetry trace summary, plus browser console errors and a
 * screenshot) and prints an agent-friendly summary. Heavy dependencies are
 * imported lazily inside the action so command registration stays light and
 * unit-testable.
 */
import type { Command } from "commander";
import {
  formatInterventionLine,
  formatSupervisedSummary,
  summarizeInterventions
} from "@nodetool-ai/execution/debug";
import type { Intervention } from "@nodetool-ai/protocol";
import {
  addSupervisorOptions,
  parseSupervisorFlags,
  type SupervisorCliOptions
} from "@nodetool-ai/cli-execution/supervisor";
import { numericOptionParser } from "@nodetool-ai/cli-common/numeric-options";
import { printCommandError, commandMissingRuntime, commandMissingPack } from "@nodetool-ai/pack-manager/command-errors";
import { installMissingPacksAndReexec } from "./install-missing-packs.js";

interface DebugCliOptions extends SupervisorCliOptions {
  installMissing?: boolean;
  server?: boolean;
  browser?: boolean;
  trace?: boolean;
  stages?: boolean;
  params?: string;
  out?: string;
  timeout?: number;
  json?: boolean;
  watch?: boolean;
}

export function registerDebugCommands(program: Command): void {
  addSupervisorOptions(
    program
      .command("debug <workflow_id_or_file>")
      .description(
        "Run a workflow end-to-end (server and/or browser) and collect a full debug bundle"
      )
      .option("--no-server", "Skip the headless server surface")
      .option("--install-missing", "Authorize missing node pack installation, then re-execute once")
      .option(
        "--browser",
        "Also run the workflow in a real browser (Playwright) — expensive"
      )
      .option(
        "--trace",
        "Capture an OpenTelemetry trace of the server run (timing/tokens/cost) — expensive"
      )
      .option(
        "--stages",
        "Capture a canvas screenshot at every browser run stage (implies --browser) — expensive"
      )
      .option("--params <json>", "JSON params string keyed by input-node name")
      .option(
        "--out <dir>",
        "Bundle output directory (default: nodetool-debug/<id>-<timestamp>)"
      )
      .option(
        "--timeout <ms>",
        "Per-surface run timeout in milliseconds",
        numericOptionParser("--timeout", { integer: true, min: 0 })
      )
      .option("--json", "Print the full DebugReport as JSON to stdout")
      .option(
        "--watch",
        "Re-run on file change and print a diff of the verdict (file targets only)"
      )
  ).action(async (ref: string, opts: DebugCliOptions) => {
    const { setupLocalDb, closeLocalDb } = await import("@nodetool-ai/cli-local/local-db");
    let localDbAttempted = false;
    let localDbReleased = false;
    let localDbReleasePromise: Promise<void> | null = null;
    const releaseLocalDb = async (): Promise<void> => {
      if (!localDbAttempted || localDbReleased) return;
      if (!localDbReleasePromise) {
        const attempt = closeLocalDb().then(
          () => {
            localDbReleased = true;
            if (localDbReleasePromise === attempt) {
              localDbReleasePromise = null;
            }
          },
          (err) => {
            if (localDbReleasePromise === attempt) {
              localDbReleasePromise = null;
            }
            throw err;
          }
        );
        localDbReleasePromise = attempt;
      }
      await localDbReleasePromise;
    };
    let watchSigintHandler: (() => void) | null = null;
    let stopWatchRequested = false;
    let resolveStopWatch: (() => void) | null = null;
    const stopWatch = new Promise<void>((res) => {
      resolveStopWatch = res;
    });
    let inFinalTeardown = false;
    const removeWatchSigintHandler = (): void => {
      if (watchSigintHandler) {
        process.off("SIGINT", watchSigintHandler);
        watchSigintHandler = null;
      }
    };
    const installWatchSigintHandler = (): void => {
      if (watchSigintHandler) return;
      watchSigintHandler = () => {
        if (!stopWatchRequested) {
          stopWatchRequested = true;
          console.error("\nStopped watching.");
          resolveStopWatch?.();
        }
        // A1R8-11: If teardown already ran and `closeLocalDb()` previously
        // failed (e.g. `EPERM`), retry release on subsequent SIGINT and remove
        // this listener ONLY once release succeeds.
        if (inFinalTeardown && localDbAttempted && !localDbReleased) {
          void releaseLocalDb()
            .then(() => {
              if (localDbReleased) {
                removeWatchSigintHandler();
              }
            })
            .catch(() => undefined);
        }
      };
      process.on("SIGINT", watchSigintHandler);
    };
    let exitCode: number | null = null;
    try {
      const { Workflow } = await import("@nodetool-ai/models");
      const { initMasterKey } = await import("@nodetool-ai/security");
      const { runDebug, runWatchLoop, snapshotDebugReport } =
        await import("@nodetool-ai/cli-execution/debug/index");

      // A1R8-11: Install the idempotent SIGINT handler BEFORE DB setup and the
      // initial watch run so Ctrl-C is guarded across setup, initial run, watch
      // drain, and `closeLocalDb()` retries.
      if (opts.watch) {
        installWatchSigintHandler();
      }

      // Mark DB setup attempted BEFORE awaiting so failed setup cleanup
      // still runs through `closeLocalDb()` before exiting (`A1R5-2`, `A1R7-6`).
      localDbAttempted = true;
      await setupLocalDb({ unlockSecrets: false });
      try {
        await initMasterKey();
      } catch {
        // Secret decryption is best-effort for debug runs; a missing master
        // key only affects nodes that need secrets.
      }

      const params = opts.params
        ? (JSON.parse(opts.params) as Record<string, unknown>)
        : {};

      const loadFromDb = (id: string) =>
        Workflow.get(id) as Promise<{
          graph: { nodes: never[]; edges: never[] };
        } | null>;

      // In watch mode keep a stable bundle dir so each re-run overwrites
      // rather than littering timestamped directories.
      const supervisor = parseSupervisorFlags(opts);

      const runOptions: Parameters<typeof runDebug>[1] = {
        server: opts.server,
        browser: opts.browser ?? false,
        trace: opts.trace ?? false,
        stages: opts.stages ?? false,
        params
      };
      if (supervisor) {
        runOptions.supervisor = supervisor;
      }
      if (opts.out) {
        runOptions.outDir = opts.out;
      } else if (opts.watch) {
        runOptions.outDir = `nodetool-debug/${watchSlug(ref)}-watch`;
      }
      if (opts.timeout) {
        runOptions.timeoutMs = opts.timeout;
      }

      const runOnce = () =>
        runDebug(ref, runOptions, {
          loadFromDb,
          onLog: (line) => console.error(line.trimEnd())
        });

      const report = await runOnce();
      if (!report.verdict.ok && (commandMissingRuntime(report) || commandMissingPack(report))) {
        await releaseLocalDb();
        const exit = await installMissingPacksAndReexec(report, { command: "debug", installMissing: opts.installMissing });
        exitCode = exit !== null ? exit : printCommandError(report, opts.json);
      } else {
        if (opts.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          printSummary(report);
        }

        if (!opts.watch) {
          exitCode = report.verdict.ok ? 0 : 1;
        } else {
          // ── Watch mode ────────────────────────────────────────────────
          const { existsSync } = await import("node:fs");
          const { resolve } = await import("node:path");
          const watchPath = resolve(ref);
          if (!existsSync(watchPath)) {
            console.error(
              `\n--watch needs a file target to watch; "${ref}" is not a file on disk.`
            );
            exitCode = 1;
          } else {
            // Keep the already-installed idempotent SIGINT listener active
            // through watch-run draining AND `closeLocalDb()` retries (`A1R7-16`, `A1R8-11`).
            if (!stopWatchRequested) {
              await runWatchLoop({
                file: watchPath,
                first: report,
                run: runOnce,
                snapshot: snapshotDebugReport,
                log: (line) => console.error(line),
                stop: stopWatch
              });
            }
            exitCode = 0;
          }
        }
      }
    } catch (e) {
      if (commandMissingRuntime(e) || commandMissingPack(e)) {
        await releaseLocalDb();
        const exit = await installMissingPacksAndReexec(e, { command: "debug", installMissing: opts.installMissing });
        exitCode = exit !== null ? exit : printCommandError(e, opts.json);
      } else {
        exitCode = printCommandError(e, opts.json);
      }
    } finally {
      inFinalTeardown = true;
      await releaseLocalDb();
      // A1R8-11: Remove SIGINT protection ONLY after `releaseLocalDb()` has
      // confirmed termination/release; if `closeLocalDb()` threw (e.g. EPERM),
      // keep the listener installed so a second Ctrl-C cannot kill the CLI
      // while the helper still holds `writer.lock`.
      removeWatchSigintHandler();
    }
    process.exit(exitCode ?? 1);
  });
}

function watchSlug(ref: string): string {
  return (
    trimHyphens(ref.replace(/[^a-zA-Z0-9_-]+/g, "-"))
      .slice(0, 40) || "workflow"
  );
}

function printSummary(report: {
  verdict: {
    ok: boolean;
    headline: string;
    issues: string[];
    warnings?: string[];
  };
  bundleDir: string | null;
  server: {
    status: string;
    summary: { counts: { errored: number }; interventions: Intervention[] };
    supervised?: { provider: string; model: string };
  } | null;
  browser: {
    status: string;
    unavailableReason?: string;
    consoleErrors: string[];
  } | null;
}): void {
  const mark = report.verdict.ok ? "✅" : "❌";
  console.log(`\n${mark} ${report.verdict.headline}`);
  if (report.server) {
    console.log(
      `  server:  ${report.server.status} (${report.server.summary.counts.errored} node error(s))`
    );
    const interventions = report.server.summary.interventions;
    if (report.server.supervised && interventions.length > 0) {
      for (const intervention of interventions) {
        console.log(`  ${formatInterventionLine(intervention)}`);
      }
      console.log(
        `  ${formatSupervisedSummary(summarizeInterventions(interventions))}`
      );
    }
  }
  if (report.browser) {
    console.log(
      report.browser.unavailableReason
        ? `  browser: skipped — ${report.browser.unavailableReason}`
        : `  browser: ${report.browser.status} (${report.browser.consoleErrors.length} console error(s))`
    );
  }
  if (report.verdict.issues.length > 0) {
    console.log("\nIssues:");
    for (const issue of report.verdict.issues) console.log(`  - ${issue}`);
  }
  if (report.verdict.warnings && report.verdict.warnings.length > 0) {
    console.log("\nWarnings:");
    for (const warning of report.verdict.warnings)
      console.log(`  - ${warning}`);
  }
  if (report.bundleDir) {
    const parts = ["report.md / report.json", "workflow.json"];
    if (report.server) parts.push("server/");
    if (report.browser && !report.browser.unavailableReason)
      parts.push("browser/");
    console.log(`\nDebug bundle: ${report.bundleDir}`);
    console.log(`  ${parts.join(" · ")}`);
  }
}
