/**
 * Regression tests for multi-run trace capture in `runDebug` (src/debug/harness.ts).
 *
 * `initTelemetry()` is a process-wide one-shot that keeps appending to the
 * single file it opened first. Verifies that:
 * 1. Repeated `--watch` runs sharing the same `outDir` do not accumulate stale
 *    spans from earlier runs in either `report.server.trace` or `server/trace.jsonl`.
 * 2. Repeated `runDebug` calls with different `outDir`s in the same process
 *    each capture their own trace instead of dropping spans after the first run.
 * 3. A run that emits no spans clears any stale `server/trace.jsonl` from that
 *    bundle dir.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

let telemetrySinkFile: string | null = null;
let initCallCount = 0;
let spansForNextRun: Array<Record<string, unknown>> = [];

vi.mock("@nodetool-ai/runtime", () => ({
  // Mirrors the real `initTelemetry` singleton: only the first call binds the file.
  initTelemetry: async (opts: { traceFile?: string } = {}) => {
    initCallCount += 1;
    if (!telemetrySinkFile && opts.traceFile) {
      telemetrySinkFile = opts.traceFile;
    }
    return true;
  }
}));

vi.mock("../src/debug/server-runner.js", async () => {
  const { readTraceSummary } = await import("../src/debug/trace.js");
  const { collectExecutionSummary } = await import("../src/debug/collector.js");
  return {
    runOnServer: async (input: {
      tracePath?: string | null;
      traceStartOffset?: number;
      traceOutputPath?: string | null;
    }) => {
      if (telemetrySinkFile && spansForNextRun.length > 0) {
        mkdirSync(dirname(telemetrySinkFile), { recursive: true });
        for (const span of spansForNextRun) {
          appendFileSync(telemetrySinkFile, JSON.stringify(span) + "\n", "utf8");
        }
      }
      const trace = input.tracePath
        ? await readTraceSummary(input.tracePath, {
            fromOffset: input.traceStartOffset ?? 0,
            copyTo: input.traceOutputPath ?? undefined
          })
        : null;
      const summary = collectExecutionSummary([{ type: "job_update", status: "completed" }]);
      return {
        report: {
          surface: "server" as const,
          ok: true,
          status: "completed",
          error: null,
          durationMs: 10,
          summary,
          trace
        },
        rawMessages: []
      };
    }
  };
});

vi.mock("../src/validate/index.js", () => ({
  runValidate: async () => ({
    target: { ref: "wf", source: "id", workflowId: "wf", nodeCount: 0, edgeCount: 0 },
    report: {
      ok: true,
      nodeCount: 0,
      edgeCount: 0,
      counts: { errors: 0, warnings: 0, info: 0 },
      issues: []
    }
  })
}));

import { _resetDebugTraceSinkForTest, runDebug } from "../src/debug/harness.js";
import { parseTraceJsonl } from "../src/debug/trace.js";

function makeSpan(name: string, startMs: number, durationMs: number, tokens: number) {
  return {
    trace_id: "t1",
    span_id: `${name}-${startMs}`,
    parent_span_id: null,
    name,
    kind: "INTERNAL",
    start_time_ms: startMs,
    end_time_ms: startMs + durationMs,
    duration_ms: durationMs,
    status: { code: "OK" },
    attributes: { "gen_ai.usage.total_tokens": tokens },
    events: [],
    resource: {}
  };
}

describe("runDebug trace isolation across repeated runs", () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), "debug-harness-trace-"));
    telemetrySinkFile = null;
    initCallCount = 0;
    spansForNextRun = [];
    _resetDebugTraceSinkForTest();
  });

  afterEach(() => {
    if (telemetrySinkFile) {
      rmSync(telemetrySinkFile, { force: true });
    }
    rmSync(rootDir, { recursive: true, force: true });
  });

  const deps = {
    loadFromDb: async () => ({ graph: { nodes: [], edges: [] } })
  };

  it("does not accumulate stale spans across --watch re-runs sharing one outDir", async () => {
    const watchOutDir = join(rootDir, "watch-bundle");

    spansForNextRun = [makeSpan("run1.node", 100, 50, 100)];
    const first = await runDebug("wf-1", { trace: true, outDir: watchOutDir }, deps);
    expect(first.server?.trace?.spanCount).toBe(1);
    expect(first.server?.trace?.tokens.total).toBe(100);
    expect(first.server?.traceFile).toBe("server/trace.jsonl");

    spansForNextRun = [makeSpan("run2.node", 5000, 80, 25)];
    const second = await runDebug("wf-1", { trace: true, outDir: watchOutDir }, deps);
    expect(second.server?.trace?.spanCount).toBe(1);
    expect(second.server?.trace?.totalDurationMs).toBe(80);
    expect(second.server?.trace?.tokens.total).toBe(25);
    expect(Object.keys(second.server?.trace?.byName ?? {})).toEqual(["run2.node"]);

    const diskSpans = parseTraceJsonl(
      readFileSync(join(watchOutDir, "server", "trace.jsonl"), "utf8")
    );
    expect(diskSpans.map((s) => s.name)).toEqual(["run2.node"]);
    expect(initCallCount).toBe(1);
  });

  it("captures traces into each new outDir across multiple runs in one process", async () => {
    const outDir1 = join(rootDir, "run-1");
    const outDir2 = join(rootDir, "run-2");

    spansForNextRun = [makeSpan("first.run", 10, 40, 10)];
    const first = await runDebug("wf-1", { trace: true, outDir: outDir1 }, deps);
    expect(first.server?.trace?.spanCount).toBe(1);
    expect(first.server?.traceFile).toBe("server/trace.jsonl");

    spansForNextRun = [
      makeSpan("second.run.a", 200, 30, 20),
      makeSpan("second.run.b", 230, 70, 30)
    ];
    const second = await runDebug("wf-1", { trace: true, outDir: outDir2 }, deps);
    expect(second.server?.trace?.spanCount).toBe(2);
    expect(second.server?.trace?.tokens.total).toBe(50);
    expect(second.server?.traceFile).toBe("server/trace.jsonl");

    const dir1Spans = parseTraceJsonl(
      readFileSync(join(outDir1, "server", "trace.jsonl"), "utf8")
    );
    const dir2Spans = parseTraceJsonl(
      readFileSync(join(outDir2, "server", "trace.jsonl"), "utf8")
    );
    expect(dir1Spans.map((s) => s.name)).toEqual(["first.run"]);
    expect(dir2Spans.map((s) => s.name)).toEqual(["second.run.a", "second.run.b"]);
  });

  it("removes stale server/trace.jsonl when a subsequent run produces no spans", async () => {
    const watchOutDir = join(rootDir, "watch-empty");

    spansForNextRun = [makeSpan("run1.node", 100, 50, 100)];
    await runDebug("wf-1", { trace: true, outDir: watchOutDir }, deps);
    expect(existsSync(join(watchOutDir, "server", "trace.jsonl"))).toBe(true);

    spansForNextRun = [];
    const second = await runDebug("wf-1", { trace: true, outDir: watchOutDir }, deps);
    expect(second.server?.trace).toBeNull();
    expect(second.server?.traceFile).toBeUndefined();
    expect(existsSync(join(watchOutDir, "server", "trace.jsonl"))).toBe(false);
  });
});
