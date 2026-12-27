import { trimHyphens } from "@nodetool-ai/cli-common/trimHyphens";
/**
 * The workflow debug harness orchestrator.
 *
 * Resolves a target workflow, runs it on the requested surfaces (headless server
 * and/or real browser), folds everything into a `DebugReport`, and writes a
 * self-contained debug bundle to disk. Returns the report so an agent can act on
 * it directly and iterate (edit → re-run) without re-reading files.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { initTelemetry } from "@nodetool-ai/runtime";
import { runOnServer } from "./server-runner.js";
import { runInBrowser } from "./browser-runner.js";
import { buildVerdict } from "./verdict.js";
import { renderReportMarkdown } from "./markdown.js";
import { resolveTarget } from "./target.js";
import { getTraceFileSize } from "./trace.js";
import type { DebugGraph, DebugOptions, DebugReport } from "./types.js";

/**
 * `initTelemetry()` is a process-wide one-shot that appends to a single JSONL
 * file for the life of the process. Routing debug spans into one per-process
 * temp sink and slicing each run's newly appended bytes into that run's
 * `server/trace.jsonl` prevents `--watch` re-runs from accumulating stale
 * spans and ensures repeated runs with new `outDir`s each get their own trace.
 */
let activeTraceSinkPath: string | null = null;

async function ensureDebugTraceSink(): Promise<string | null> {
  if (activeTraceSinkPath) {
    return activeTraceSinkPath;
  }
  const sinkPath = join(
    tmpdir(),
    `nodetool-debug-trace-${process.pid}-${randomUUID()}.jsonl`
  );
  const initialized = await initTelemetry({ traceFile: sinkPath, silent: true });
  if (initialized === false) {
    return null;
  }
  activeTraceSinkPath = sinkPath;
  process.once("exit", () => {
    try {
      rmSync(sinkPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  });
  return sinkPath;
}

/** Test-only reset for the cached per-process debug trace sink path. */
export function _resetDebugTraceSinkForTest(): void {
  activeTraceSinkPath = null;
}

export interface DebugHarnessDeps {
  /** Load a workflow graph by DB id (injected to keep models out of light paths). */
  loadFromDb: (id: string) => Promise<{ graph: DebugGraph } | null>;
  /** Progress/log sink for surfacing child-process output. */
  onLog?: (line: string) => void;
}

function defaultOutDir(ref: string): string {
  const slug =
    trimHyphens(ref.replace(/[^a-zA-Z0-9_-]+/g, "-")).slice(0, 40) ||
    "workflow";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return resolve(`nodetool-debug/${slug}-${stamp}`);
}

/**
 * A run skips a node type it does not know and ignores a value it cannot
 * read, then reports success. Fold the static check into the verdict so
 * those graphs do not pass as clean.
 */
async function addStaticValidation(
  verdict: DebugReport["verdict"],
  ref: string,
  deps: DebugHarnessDeps,
  log: (line: string) => void
): Promise<void> {
  try {
    const { runValidate } = await import("../validate/index.js");
    const { report } = await runValidate(ref, { loadFromDb: deps.loadFromDb });
    const errors = report.issues.filter((issue) => issue.severity === "error");
    const notes = report.issues.filter(
      (issue) => issue.severity === "warning" || issue.code === "unread_output"
    );
    if (errors.length > 0) {
      verdict.ok = false;
      verdict.issues.unshift(...errors.map((issue) => `Validation: ${issue.message}`));
      verdict.headline = `Workflow has issues — Validation: ${errors[0]?.message ?? ""}`;
    }
    if (notes.length > 0) {
      verdict.warnings = [
        ...(verdict.warnings ?? []),
        ...notes.map((issue) => `Validation: ${issue.message}`)
      ];
    }
  } catch (error) {
    log(`Static validation skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function runDebug(
  ref: string,
  options: DebugOptions,
  deps: DebugHarnessDeps
): Promise<DebugReport> {
  const runServer = options.server ?? true;
  // `--stages` is a browser-surface modifier, so opting into it implies the
  // browser surface.
  const runBrowser = (options.browser ?? false) || (options.stages ?? false);
  const captureTrace = options.trace ?? false;
  const log = deps.onLog ?? (() => {});

  // A run with no surface exercises nothing, and the verdict builder scored it
  // "ran clean on no surface" — a green report for a workflow that never ran.
  if (!runServer && !runBrowser) {
    throw new Error(
      "Nothing to debug: --no-server was passed without --browser. Enable at least one surface."
    );
  }

  const resolved = await resolveTarget(ref, deps.loadFromDb);
  const params = { ...resolved.fileParams, ...(options.params ?? {}) };

  const outDir = options.outDir ? resolve(options.outDir) : defaultOutDir(ref);
  await mkdir(outDir, { recursive: true });
  await writeFile(
    join(outDir, "workflow.json"),
    JSON.stringify(resolved.graph, null, 2),
    "utf8"
  );

  const report: DebugReport = {
    generatedAt: new Date().toISOString(),
    target: resolved.info,
    workflow: resolved.graph,
    server: null,
    browser: null,
    verdict: { ok: false, headline: "", issues: [] },
    bundleDir: outDir
  };

  if (runServer) {
    log("Running workflow on the server surface…");
    const serverDir = join(outDir, "server");
    await mkdir(serverDir, { recursive: true });

    // Tracing is opt-in (`--trace`): loading the OTel SDK and processing spans
    // is real overhead. When enabled, route span output through one process-wide
    // sink and copy only this run's slice into the bundle — this wins because
    // the `debug` command skips the global telemetry init.
    let tracePath: string | null = null;
    let traceOutputPath: string | null = null;
    let traceStartOffset: number | undefined;
    if (captureTrace) {
      traceOutputPath = join(serverDir, "trace.jsonl");
      await rm(traceOutputPath, { force: true });
      tracePath = await ensureDebugTraceSink();
      if (tracePath) {
        traceStartOffset = await getTraceFileSize(tracePath);
      }
    }

    const runInput: Parameters<typeof runOnServer>[0] = {
      graph: resolved.graph,
      workflowId: resolved.info.workflowId,
      params,
      tracePath,
      traceOutputPath,
      traceStartOffset,
      timeoutMs: options.timeoutMs,
      onInterventionLine: log
    };
    if (options.supervisor) {
      runInput.supervisor = options.supervisor;
    }
    const outcome = await runOnServer(runInput);

    const messagesPath = join(serverDir, "messages.jsonl");
    await writeFile(
      messagesPath,
      outcome.rawMessages.map((m) => JSON.stringify(m)).join("\n") + "\n",
      "utf8"
    );
    outcome.report.messagesFile = "server/messages.jsonl";
    if (outcome.report.trace) outcome.report.traceFile = "server/trace.jsonl";
    report.server = outcome.report;
    log(
      `Server run: ${outcome.report.status} · ${outcome.report.summary.counts.errored} node error(s)`
    );
  }

  if (runBrowser) {
    log("Running workflow on the browser surface (Playwright)…");
    const browserDir = join(outDir, "browser");
    report.browser = await runInBrowser({
      graph: resolved.graph,
      params,
      outDir: browserDir,
      captureStages: options.stages ?? false,
      timeoutMs: options.timeoutMs,
      onLog: log
    });
    log(
      report.browser.unavailableReason
        ? `Browser run skipped: ${report.browser.unavailableReason}`
        : `Browser run: ${report.browser.status} · ${report.browser.consoleErrors.length} console error(s)`
    );
  }

  report.verdict = buildVerdict(report.server, report.browser);
  await addStaticValidation(report.verdict, ref, deps, log);

  await writeFile(
    join(outDir, "report.json"),
    JSON.stringify(report, null, 2),
    "utf8"
  );
  await writeFile(
    join(outDir, "report.md"),
    renderReportMarkdown(report),
    "utf8"
  );

  return report;
}
