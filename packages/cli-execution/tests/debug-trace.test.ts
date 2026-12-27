/**
 * Tests for the debug harness trace summarizer (src/debug/trace.ts).
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getTraceFileSize,
  parseTraceJsonl,
  readTraceSummary,
  summarizeSpans,
  type TraceSpan
} from "../src/debug/trace.js";

function span(partial: Partial<TraceSpan>): TraceSpan {
  return {
    trace_id: "t",
    span_id: "s",
    parent_span_id: null,
    name: "span",
    kind: "INTERNAL",
    start_time_ms: 0,
    end_time_ms: 0,
    duration_ms: 0,
    status: { code: "OK" },
    attributes: {},
    events: [],
    resource: {},
    ...partial
  };
}

describe("parseTraceJsonl", () => {
  it("parses valid lines and skips blank/corrupt ones", () => {
    const text = [
      JSON.stringify(span({ name: "workflow.run" })),
      "",
      "{ not json",
      JSON.stringify(span({ name: "llm.chat" }))
    ].join("\n");
    const spans = parseTraceJsonl(text);
    expect(spans.map((s) => s.name)).toEqual(["workflow.run", "llm.chat"]);
  });
});

describe("summarizeSpans", () => {
  it("rolls up timing, token usage and cost", () => {
    const spans = [
      span({ name: "workflow.run", start_time_ms: 100, end_time_ms: 1100, duration_ms: 1000 }),
      span({
        name: "llm.chat",
        start_time_ms: 200,
        end_time_ms: 700,
        duration_ms: 500,
        attributes: {
          "gen_ai.usage.input_tokens": 100,
          "gen_ai.usage.output_tokens": 40,
          "gen_ai.usage.total_tokens": 140,
          "gen_ai.usage.cost_usd": 0.002
        }
      }),
      span({ name: "llm.chat", start_time_ms: 720, end_time_ms: 900, duration_ms: 180 })
    ];
    const summary = summarizeSpans(spans);
    expect(summary.spanCount).toBe(3);
    expect(summary.totalDurationMs).toBe(1000); // 1100 - 100
    expect(summary.tokens.total).toBe(140);
    expect(summary.costUsd).toBeCloseTo(0.002);
    expect(summary.byName["llm.chat"].count).toBe(2);
    expect(summary.byName["llm.chat"].totalDurationMs).toBe(680);
    expect(summary.slowest[0].name).toBe("workflow.run");
  });

  it("falls back to input+output when total_tokens is absent", () => {
    const summary = summarizeSpans([
      span({
        attributes: {
          "gen_ai.usage.input_tokens": 7,
          "gen_ai.usage.output_tokens": 3
        }
      })
    ]);
    expect(summary.tokens.total).toBe(10);
  });
});

describe("readTraceSummary byte-offset slicing", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "debug-trace-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("slices newly appended spans using byte offsets (including multi-byte UTF-8) and copies to bundle", async () => {
    const sink = join(dir, "sink.jsonl");
    const run2Bundle = join(dir, "run2", "server", "trace.jsonl");

    // Run 1 writes a span containing multi-byte UTF-8 characters.
    writeFileSync(
      sink,
      JSON.stringify(
        span({
          name: "run1.step",
          start_time_ms: 100,
          end_time_ms: 300,
          duration_ms: 200,
          attributes: { label: "日本語 → café 🚀", "gen_ai.usage.total_tokens": 50 }
        })
      ) + "\n",
      "utf8"
    );

    const offsetBeforeRun2 = await getTraceFileSize(sink);
    expect(offsetBeforeRun2).toBeGreaterThan(0);

    // Run 2 appends its own span.
    appendFileSync(
      sink,
      JSON.stringify(
        span({
          name: "run2.step",
          start_time_ms: 1000,
          end_time_ms: 1250,
          duration_ms: 250,
          attributes: { "gen_ai.usage.total_tokens": 12 }
        })
      ) + "\n",
      "utf8"
    );

    const summary = await readTraceSummary(sink, {
      fromOffset: offsetBeforeRun2,
      copyTo: run2Bundle
    });
    expect(summary).not.toBeNull();
    expect(summary!.spanCount).toBe(1);
    expect(summary!.totalDurationMs).toBe(250);
    expect(summary!.tokens.total).toBe(12);
    expect(Object.keys(summary!.byName)).toEqual(["run2.step"]);

    const copiedSpans = parseTraceJsonl(readFileSync(run2Bundle, "utf8"));
    expect(copiedSpans.map((s) => s.name)).toEqual(["run2.step"]);
  });

  it("removes stale copyTo file when no new spans were appended", async () => {
    const sink = join(dir, "sink.jsonl");
    const bundle = join(dir, "trace.jsonl");
    writeFileSync(sink, JSON.stringify(span({ name: "old" })) + "\n", "utf8");
    writeFileSync(bundle, JSON.stringify(span({ name: "stale" })) + "\n", "utf8");

    const offset = await getTraceFileSize(sink);
    const summary = await readTraceSummary(sink, {
      fromOffset: offset,
      copyTo: bundle
    });
    expect(summary).toBeNull();
    expect(existsSync(bundle)).toBe(false);
  });
});
