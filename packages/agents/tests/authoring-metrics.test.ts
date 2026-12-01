/**
 * Shared authoring metrics: what the recorder counts off the message stream,
 * the summary every graph suite reports, and the Markdown comparison table.
 */
import { describe, it, expect } from "vitest";
import {
  AuthoringMetricsRecorder,
  emptyAuthoringMetrics,
  formatAuthoringMetricsLine,
  formatAuthoringMetricsMarkdown,
  summarizeAuthoringMetrics,
  type AuthoringCaseLike
} from "../src/evals/authoring-metrics.js";
import type { BaseProvider } from "@nodetool-ai/runtime";
import type { ProcessingMessage } from "@nodetool-ai/protocol";

function providerWithUsage() {
  const totals = { inputTokens: 100, outputTokens: 10, cachedTokens: 0 };
  const provider = {
    get usageTotals() {
      return { ...totals };
    }
  } as unknown as BaseProvider;
  return { provider, totals };
}

const result = (
  name: string,
  value: Record<string, unknown>,
  isError = false
): ProcessingMessage =>
  ({
    type: "tool_result_update",
    node_id: "s",
    tool_call_id: "t",
    name,
    is_error: isError,
    result: value
  }) as unknown as ProcessingMessage;

describe("AuthoringMetricsRecorder", () => {
  it("counts validations, refusals, example searches and the token delta", () => {
    const { provider, totals } = providerWithUsage();
    const recorder = new AuthoringMetricsRecorder(provider);
    const call = {
      type: "tool_call_update",
      node_id: "s",
      name: "validate_workflow"
    } as unknown as ProcessingMessage;
    recorder.observe(call);
    recorder.observe(result("validate_workflow", { ok: false, issues: [] }));
    recorder.observe(call);
    recorder.observe(result("validate_workflow", { result: '{"ok":false}' }));
    recorder.observe(call);
    recorder.observe(result("validate_workflow", {}, true));
    // A call whose capability threw answers with no result at all.
    recorder.observe(call);
    recorder.observe(call);
    recorder.observe(result("validate_workflow", { ok: true }));
    recorder.observe(result("search_nodes", { ok: false }));
    recorder.observe({
      type: "tool_call_update",
      node_id: "s",
      name: "search_examples"
    } as unknown as ProcessingMessage);
    totals.inputTokens += 500;
    totals.outputTokens += 40;
    totals.cachedTokens += 7;

    const metrics = recorder.finish();
    expect(metrics).toEqual({
      inputTokens: 500,
      outputTokens: 40,
      cachedTokens: 7,
      validationCalls: 5,
      validationFailures: 4,
      exampleSearches: 1,
      discoveryCalls: 0,
      findModelCalls: 0,
      skillCalls: 0
    });
    expect(recorder.firstValidationPassed).toBe(false);
  });

  it("counts node lookups, model and skill calls, and keeps the last action's code", () => {
    const recorder = new AuthoringMetricsRecorder({} as BaseProvider);
    const call = (name: string, args?: Record<string, unknown>): ProcessingMessage =>
      ({ type: "tool_call_update", node_id: "s", name, args }) as unknown as ProcessingMessage;
    recorder.observe(call("execute_code", { code: "first()" }));
    recorder.observe(call("search_nodes"));
    recorder.observe(call("get_node_info"));
    recorder.observe(call("list_nodes"));
    recorder.observe(call("find_model"));
    recorder.observe(call("load_skill"));
    recorder.observe(call("execute_code", { code: "await finish(graph)" }));
    const metrics = recorder.finish();
    expect(metrics.discoveryCalls).toBe(3);
    expect(metrics.findModelCalls).toBe(1);
    expect(metrics.skillCalls).toBe(1);
    expect(recorder.lastActionCode).toBe("await finish(graph)");
  });

  it("reads zero tokens from a provider without usage accounting", () => {
    const recorder = new AuthoringMetricsRecorder({} as BaseProvider);
    recorder.observe(result("validate_workflow", { ok: true }));
    expect(recorder.finish().inputTokens).toBe(0);
    expect(recorder.firstValidationPassed).toBe(true);
  });
});

describe("summarizeAuthoringMetrics", () => {
  const ran = (
    success: boolean,
    tokens: number,
    validations: number,
    first?: boolean
  ): AuthoringCaseLike => ({
    skipped: false,
    success,
    authoringRounds: 2,
    costUsd: 0.01,
    firstValidationPassed: first,
    metrics: {
      ...emptyAuthoringMetrics(),
      inputTokens: tokens,
      outputTokens: 0,
      validationCalls: validations,
      validationFailures: validations - 1
    }
  });

  it("divides every ran case's tokens by the successes", () => {
    const summary = summarizeAuthoringMetrics([
      ran(true, 1000, 1, true),
      ran(true, 3000, 3, false),
      ran(false, 2000, 2),
      { ...ran(false, 9999, 9), skipped: true }
    ]);
    expect(summary.cases).toBe(3);
    expect(summary.successes).toBe(2);
    expect(summary.passRate).toBeCloseTo(2 / 3);
    expect(summary.tokensPerSuccess).toBe(3000);
    expect(summary.avgValidationCalls).toBe(2);
    expect(summary.avgValidationFailures).toBe(1);
    expect(summary.firstValidationPassRate).toBe(0.5);
    expect(summary.costPerSuccessUsd).toBeCloseTo(0.015);
  });

  it("reports no per-success figures when nothing succeeded", () => {
    const summary = summarizeAuthoringMetrics([ran(false, 10, 1)]);
    expect(summary.tokensPerSuccess).toBeNull();
    expect(summary.costPerSuccessUsd).toBeNull();
    expect(formatAuthoringMetricsLine(summary)).toContain("tokens/success -");
  });

  it("renders a comparison table with one row per run", () => {
    const summary = summarizeAuthoringMetrics([ran(true, 1200, 1, true)]);
    const table = formatAuthoringMetricsMarkdown([
      { label: "baseline", suite: "graph-e2e", provider: "p", model: "m", summary },
      { label: "examples", suite: "graph-e2e", provider: "p", model: "m", summary }
    ]);
    const lines = table.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[2]).toBe(
      "| baseline | graph-e2e | p/m | 1/1 (100%) | 2.0 | 1.0 (0.0) | 100% | 1.2k | $0.0100 |"
    );
  });
});
