/**
 * Tests for the browser surface artifact folding (src/debug/browser-runner.ts).
 *
 * Covers `buildBrowserReport` — the pure step that turns the Playwright run's
 * on-disk artifacts (record.json, console-errors.log, screenshot.png) into a
 * `BrowserRunReport` — plus the "no record" unavailable path. The spawn itself
 * is exercised by `web/tests/debug-harness/debug.spec.ts`.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildBrowserReport,
  waitForBrowserChild
} from "../src/debug/browser-runner.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "debug-browser-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("buildBrowserReport", () => {
  it("folds a completed run record + console errors + screenshot", async () => {
    // The shape a real harness run produces (see web/tests/debug-harness).
    writeFileSync(
      join(dir, "record.json"),
      JSON.stringify({
        status: "completed",
        durationMs: 142,
        outputs: [{ output_name: "result", value: "hello debug harness" }],
        events: [
          { type: "node_update", node_id: "o", node_type: "ns.Out", status: "completed" },
          {
            type: "output_update",
            node_id: "o",
            output_name: "result",
            output_type: "any",
            value: "hello debug harness"
          },
          { type: "job_update", status: "completed" }
        ]
      })
    );
    writeFileSync(join(dir, "console-errors.log"), "TypeError: boom\n");
    writeFileSync(join(dir, "screenshot.png"), "fake-png-bytes");
    writeFileSync(
      join(dir, "stages.json"),
      JSON.stringify([
        { index: 0, status: "running", file: "stages/00-running.png" },
        { index: 1, status: "completed", file: "stages/01-completed.png" }
      ])
    );

    const report = await buildBrowserReport(dir);
    expect(report.surface).toBe("browser");
    expect(report.ok).toBe(true);
    expect(report.status).toBe("completed");
    expect(report.durationMs).toBe(142);
    expect(report.consoleErrors).toEqual(["TypeError: boom"]);
    expect(report.screenshotFile).toBe("browser/screenshot.png");
    expect(report.recordFile).toBe("browser/record.json");
    expect(report.summary.outputs[0].value).toBe("hello debug harness");
    expect(report.unavailableReason).toBeUndefined();
    // Staged screenshots are folded in with bundle-relative paths.
    expect(report.stages).toEqual([
      { index: 0, status: "running", file: "browser/stages/00-running.png" },
      { index: 1, status: "completed", file: "browser/stages/01-completed.png" }
    ]);
  });

  it("reports unavailable when no record was produced", async () => {
    const report = await buildBrowserReport(dir, 1);
    expect(report.ok).toBe(false);
    expect(report.status).toBe("unavailable");
    expect(report.unavailableReason).toContain("no record");
  });

  it("marks a failed run not-ok", async () => {
    writeFileSync(
      join(dir, "record.json"),
      JSON.stringify({
        status: "error",
        error: "node blew up",
        events: [{ type: "job_update", status: "failed", error: "node blew up" }]
      })
    );
    const report = await buildBrowserReport(dir);
    expect(report.ok).toBe(false);
    expect(report.status).toBe("error");
    expect(report.error).toBe("node blew up");
    expect(report.screenshotFile).toBeUndefined();
  });
});

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilDead(pid: number, timeoutMs = 3_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isPidAlive(pid);
}

describe("waitForBrowserChild signal teardown", () => {
  it("cleans up signal and exit listeners on normal child exit", async () => {
    const sigintBefore = process.listenerCount("SIGINT");
    const sigtermBefore = process.listenerCount("SIGTERM");
    const exitBefore = process.listenerCount("exit");

    const child = spawn(process.execPath, ["-e", "process.exit(0)"], {
      stdio: ["ignore", "pipe", "pipe"],
      ...(process.platform === "win32" ? {} : { detached: true })
    });
    const outcome = await waitForBrowserChild(child, { timeoutMs: 10_000 });

    expect(outcome).toEqual({ exitCode: 0, interruptedBy: null });
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
    expect(process.listenerCount("exit")).toBe(exitBefore);
  });

  it.skipIf(process.platform === "win32")(
    "tears down detached child and grandchild on SIGTERM and re-raises when no other listener handles it",
    async () => {
      const sigintBefore = process.listenerCount("SIGINT");
      const sigtermBefore = process.listenerCount("SIGTERM");
      const exitBefore = process.listenerCount("exit");

      let resolveGrandchildPid!: (pid: number) => void;
      const grandchildPidPromise = new Promise<number>((resolve) => {
        resolveGrandchildPid = resolve;
      });
      let stdoutBuf = "";

      // Detached parent spawns a long-lived grandchild in the same process group.
      const script = [
        'const { spawn } = require("node:child_process");',
        'const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });',
        'process.stdout.write(String(gc.pid) + "\\n");',
        "setTimeout(() => {}, 30000);"
      ].join("\n");

      const child = spawn(process.execPath, ["-e", script], {
        stdio: ["ignore", "pipe", "pipe"],
        detached: true
      });
      const reraised: Array<"SIGINT" | "SIGTERM"> = [];
      const countSpy = vi
        .spyOn(process, "listenerCount")
        .mockImplementation((event) => (event === "SIGTERM" ? 1 : 0));

      const waitPromise = waitForBrowserChild(child, {
        timeoutMs: 15_000,
        graceMs: 500,
        onLog: (chunk) => {
          stdoutBuf += chunk;
          const line = stdoutBuf.split("\n")[0]?.trim();
          if (line && /^\d+$/.test(line)) {
            resolveGrandchildPid(Number(line));
          }
        },
        reraiseSignal: (sig) => reraised.push(sig)
      });

      const grandchildPid = await grandchildPidPromise;
      expect(isPidAlive(grandchildPid)).toBe(true);

      process.emit("SIGTERM");
      const outcome = await waitPromise;
      countSpy.mockRestore();

      expect(outcome).toEqual({ exitCode: 143, interruptedBy: "SIGTERM" });
      expect(reraised).toEqual(["SIGTERM"]);
      expect(await waitUntilDead(child.pid!)).toBe(true);
      expect(await waitUntilDead(grandchildPid)).toBe(true);
      expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
      expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
      expect(process.listenerCount("exit")).toBe(exitBefore);
    }
  );

  it.skipIf(process.platform === "win32")(
    "tears down detached process group on SIGINT without re-raising when another listener (e.g. --watch) is active",
    async () => {
      let resolveGrandchildPid!: (pid: number) => void;
      const grandchildPidPromise = new Promise<number>((resolve) => {
        resolveGrandchildPid = resolve;
      });
      let stdoutBuf = "";

      const script = [
        'const { spawn } = require("node:child_process");',
        'const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });',
        'process.stdout.write(String(gc.pid) + "\\n");',
        "setTimeout(() => {}, 30000);"
      ].join("\n");

      const child = spawn(process.execPath, ["-e", script], {
        stdio: ["ignore", "pipe", "pipe"],
        detached: true
      });
      const reraised: Array<"SIGINT" | "SIGTERM"> = [];
      const watchListener = vi.fn();
      process.on("SIGINT", watchListener);

      try {
        const waitPromise = waitForBrowserChild(child, {
          timeoutMs: 15_000,
          graceMs: 500,
          onLog: (chunk) => {
            stdoutBuf += chunk;
            const line = stdoutBuf.split("\n")[0]?.trim();
            if (line && /^\d+$/.test(line)) {
              resolveGrandchildPid(Number(line));
            }
          },
          reraiseSignal: (sig) => reraised.push(sig)
        });

        const grandchildPid = await grandchildPidPromise;
        expect(isPidAlive(grandchildPid)).toBe(true);

        process.emit("SIGINT");
        const outcome = await waitPromise;

        expect(outcome).toEqual({ exitCode: 130, interruptedBy: "SIGINT" });
        expect(watchListener).toHaveBeenCalledOnce();
        expect(reraised).toEqual([]);
        expect(await waitUntilDead(child.pid!)).toBe(true);
        expect(await waitUntilDead(grandchildPid)).toBe(true);
      } finally {
        process.off("SIGINT", watchListener);
      }
    }
  );
});
