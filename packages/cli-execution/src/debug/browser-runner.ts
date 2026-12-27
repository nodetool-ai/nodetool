/**
 * Real-browser ("browser") debug surface: drives the `e2e_runner` harness page
 * in headless Chromium via Playwright to execute the workflow end-to-end through
 * the actual web stack, capturing browser console errors, a canvas screenshot,
 * and the same logs / node IO / outputs the server surface reports.
 *
 * The heavy lifting (Vite + hermetic backend + the harness page) already exists
 * in `web/`; this module just resolves the web workspace, shells out to the
 * Playwright spec, and folds the resulting RunRecord into a `BrowserRunReport`.
 * It degrades gracefully (an `unavailableReason`) when the web deps or browser
 * binaries aren't installed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectExecutionSummary } from "./collector.js";
import type { BrowserRunReport, DebugGraph } from "./types.js";

const CONFIG_REL = "playwright.debug-harness.config.ts";
const DEFAULT_TIMEOUT_MS = 6 * 60_000;

/** Walk up from this module to the repo root (the dir whose `web/` has our config). */
function findWebDir(): string | null {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "web");
    if (existsSync(join(candidate, CONFIG_REL))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export interface BrowserRunInput {
  graph: DebugGraph;
  params: Record<string, unknown>;
  /** Bundle dir for the browser surface; record/screenshot/console land here. */
  outDir: string;
  /** Capture a screenshot at every run stage (expensive) vs. only the final frame. */
  captureStages?: boolean;
  timeoutMs?: number;
  /** Stream the Playwright child's stdout/stderr through. */
  onLog?: (line: string) => void;
}

interface BrowserRecord {
  status?: string;
  error?: string | null;
  durationMs?: number | null;
  events?: Array<Record<string, unknown>>;
}

interface StageEntry {
  index: number;
  status: string;
  /** Path relative to the browser out dir (e.g. "stages/00-running.png"). */
  file: string;
}

/** Grace period between SIGTERM and SIGKILL when tearing down the child's process group. */
const GROUP_KILL_GRACE_MS = 5_000;

/**
 * Send a signal to the Playwright child and, on POSIX where it runs in its own
 * detached process group, every descendant in that group (Playwright's Vite
 * webServer, the tsx e2e backend spawned by globalSetup, and Chromium).
 */
function signalChildTree(
  child: ChildProcess,
  signal: "SIGTERM" | "SIGKILL"
): void {
  if (process.platform !== "win32" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // Process group may already be gone.
    }
    return;
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited.
  }
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface ChildTeardownHandle {
  cancelGrace: () => void;
  forceKill: () => void;
}

/**
 * Tear down the Playwright child process group (SIGTERM followed by SIGKILL
 * after `graceMs`). Returns handles to cancel the pending SIGKILL once the
 * group is gone, or to escalate to SIGKILL immediately.
 */
function startChildTeardown(
  child: ChildProcess,
  graceMs = GROUP_KILL_GRACE_MS
): ChildTeardownHandle {
  signalChildTree(child, "SIGTERM");
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  if (process.platform !== "win32" && child.pid !== undefined) {
    graceTimer = setTimeout(() => {
      graceTimer = null;
      signalChildTree(child, "SIGKILL");
    }, graceMs);
    graceTimer.unref();
  }
  return {
    cancelGrace: () => {
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
    },
    forceKill: () => {
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      signalChildTree(child, "SIGKILL");
    }
  };
}

export interface BrowserChildOutcome {
  exitCode: number;
  interruptedBy: "SIGINT" | "SIGTERM" | null;
}

/**
 * Wait for a spawned Playwright child while tying its lifetime to timeout and
 * parent shutdown signals (`SIGINT`, `SIGTERM`, `exit`).
 *
 * On POSIX the child runs `detached: true` in its own process group so timeout
 * teardown can kill Vite, Chromium, and the backend together. Because detaching
 * shields that group from terminal Ctrl-C, forwarding `SIGINT`/`SIGTERM` here
 * prevents interrupted runs from leaving orphaned servers and browsers behind.
 */
export function waitForBrowserChild(
  child: ChildProcess,
  options: {
    timeoutMs: number;
    graceMs?: number;
    onLog?: (line: string) => void;
    /** Injectable in tests so re-raising a signal does not terminate Vitest. */
    reraiseSignal?: (signal: "SIGINT" | "SIGTERM") => void;
  }
): Promise<BrowserChildOutcome> {
  const graceMs = options.graceMs ?? GROUP_KILL_GRACE_MS;
  const reraise =
    options.reraiseSignal ??
    ((signal: "SIGINT" | "SIGTERM") => {
      if (process.platform === "win32") {
        process.exit(signal === "SIGINT" ? 130 : 143);
      }
      process.kill(process.pid, signal);
    });

  return new Promise<BrowserChildOutcome>((resolvePromise) => {
    let settled = false;
    let exited = false;
    let interruptedSignal: "SIGINT" | "SIGTERM" | null = null;
    let shouldReraise = false;
    let teardown: ChildTeardownHandle | null = null;

    const onChunk = (buf: Buffer) => options.onLog?.(buf.toString());
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);

    const onProcessExit = (): void => {
      if (exited) return;
      if (teardown) {
        teardown.forceKill();
      } else {
        signalChildTree(child, "SIGKILL");
      }
    };

    const removeSignalListeners = (): void => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
    };

    const removeAllListeners = (): void => {
      removeSignalListeners();
      process.off("exit", onProcessExit);
    };

    const finish = (outcome: BrowserChildOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      removeSignalListeners();
      if (exited) {
        process.off("exit", onProcessExit);
      }
      resolvePromise(outcome);
      if (shouldReraise && interruptedSignal) {
        reraise(interruptedSignal);
      }
    };

    const handleSignal = (signal: "SIGINT" | "SIGTERM"): void => {
      if (interruptedSignal !== null) {
        teardown?.forceKill();
        if (shouldReraise) {
          removeAllListeners();
          reraise(signal);
        }
        return;
      }
      interruptedSignal = signal;
      clearTimeout(timer);
      // Only re-raise when no other handler (such as `--watch` mode's SIGINT
      // drain) is managing shutdown for this signal.
      const otherListeners = process.listenerCount(signal) - 1;
      shouldReraise = otherListeners <= 0;
      teardown = startChildTeardown(child, graceMs);
    };

    const onSigint = (): void => handleSignal("SIGINT");
    const onSigterm = (): void => handleSignal("SIGTERM");

    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    process.on("exit", onProcessExit);

    const timer = setTimeout(() => {
      teardown = startChildTeardown(child, graceMs);
      finish({ exitCode: 124, interruptedBy: null });
    }, options.timeoutMs);

    const onChildEnded = (fallbackExitCode: number): void => {
      exited = true;
      if (teardown) {
        if (
          process.platform !== "win32" &&
          child.pid !== undefined &&
          isProcessGroupAlive(child.pid)
        ) {
          // Leader exited after SIGTERM, but a descendant in its group survived.
          teardown.forceKill();
        } else {
          teardown.cancelGrace();
        }
      }
      removeAllListeners();
      const exitCode = interruptedSignal
        ? interruptedSignal === "SIGINT"
          ? 130
          : 143
        : fallbackExitCode;
      finish({ exitCode, interruptedBy: interruptedSignal });
    };

    child.on("error", () => onChildEnded(127));
    child.on("exit", (code) => onChildEnded(code ?? 1));
  });
}

function unavailable(reason: string): BrowserRunReport {
  return {
    surface: "browser",
    ok: false,
    status: "unavailable",
    error: null,
    durationMs: null,
    summary: collectExecutionSummary([]),
    consoleErrors: [],
    unavailableReason: reason
  };
}

export async function runInBrowser(
  input: BrowserRunInput
): Promise<BrowserRunReport> {
  const webDir = findWebDir();
  if (!webDir) return unavailable("could not locate the web workspace");

  const playwrightBin = join(webDir, "node_modules", ".bin", "playwright");
  if (!existsSync(playwrightBin)) {
    return unavailable(
      "web dependencies not installed (run `npm install` and `npx playwright install chromium`)"
    );
  }

  await mkdir(input.outDir, { recursive: true });
  const graphPath = join(input.outDir, "_graph.json");
  await writeFile(graphPath, JSON.stringify({ graph: input.graph }), "utf8");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODETOOL_DEBUG_GRAPH: graphPath,
    NODETOOL_DEBUG_OUT: input.outDir,
    NODETOOL_DEBUG_PARAMS: JSON.stringify(input.params ?? {})
  };
  if (input.captureStages) {
    env.NODETOOL_DEBUG_STAGES = "1";
  }
  // Read by debug.spec.ts to arm the in-page run's own timeout, so the
  // Playwright spec doesn't fall back to its internal RUN_TIMEOUT_MS cap.
  if (input.timeoutMs) {
    env.NODETOOL_DEBUG_TIMEOUT = String(input.timeoutMs);
  }

  // The child-kill timer below is the outer backstop; it must stay comfortably
  // above the in-page timeout the spec applies, or the child gets killed
  // before the harness can settle and write record.json.
  const killTimeoutMs =
    input.timeoutMs !== undefined
      ? Math.max(input.timeoutMs + 60_000, DEFAULT_TIMEOUT_MS)
      : DEFAULT_TIMEOUT_MS;

  const isWindows = process.platform === "win32";
  const child = spawn(playwrightBin, ["test", "-c", CONFIG_REL], {
    cwd: webDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    // .bin/playwright is a shell shim on win32 (no .exe), so it needs a
    // shell to resolve; shell mode has no process groups, so detach only
    // on POSIX where signalChildTree can use them for whole-tree teardown.
    ...(isWindows ? { shell: true } : { detached: true })
  });
  const outcome = await waitForBrowserChild(child, {
    timeoutMs: killTimeoutMs,
    onLog: input.onLog
  });
  if (outcome.interruptedBy) {
    return unavailable(`Playwright run interrupted by ${outcome.interruptedBy}`);
  }

  return buildBrowserReport(input.outDir, outcome.exitCode);
}

/**
 * Fold the artifacts a Playwright debug run leaves in `outDir`
 * (record.json, console-errors.log, screenshot.png) into a `BrowserRunReport`.
 * Pure file IO — separated from the spawn so it's directly testable against a
 * real captured bundle.
 */
export async function buildBrowserReport(
  outDir: string,
  exitCode = 0
): Promise<BrowserRunReport> {
  const recordPath = join(outDir, "record.json");
  if (!existsSync(recordPath)) {
    return unavailable(
      `Playwright run produced no record (exit ${exitCode}); check that the web app builds and chromium is installed`
    );
  }

  let record: BrowserRecord;
  try {
    record = JSON.parse(await readFile(recordPath, "utf8")) as BrowserRecord;
  } catch (err) {
    return unavailable(`could not parse browser record: ${String(err)}`);
  }

  const consoleErrors = existsSync(join(outDir, "console-errors.log"))
    ? (await readFile(join(outDir, "console-errors.log"), "utf8"))
        .split("\n")
        .filter(Boolean)
    : [];

  const summary = collectExecutionSummary(record.events ?? []);
  const status = record.status ?? summary.status;

  const report: BrowserRunReport = {
    surface: "browser",
    ok: status === "completed",
    status,
    error: record.error ?? summary.error,
    durationMs: record.durationMs ?? null,
    summary,
    consoleErrors,
    recordFile: "browser/record.json"
  };
  if (existsSync(join(outDir, "screenshot.png"))) {
    report.screenshotFile = "browser/screenshot.png";
  }

  if (existsSync(join(outDir, "stages.json"))) {
    try {
      const stages = JSON.parse(
        await readFile(join(outDir, "stages.json"), "utf8")
      ) as StageEntry[];
      report.stages = stages.map((s) => ({
        index: s.index,
        status: s.status,
        file: `browser/${s.file}`
      }));
    } catch {
      // A malformed stages manifest just means no staged screenshots.
    }
  }

  return report;
}
