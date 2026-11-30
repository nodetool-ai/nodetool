/**
 * Shared authoring metrics for the graph suites (`graph-planner`,
 * `graph-e2e`, `graph-examples`).
 *
 * Every graph suite already reports a pass rate. Comparing two authoring setups
 * (a prompt change, a type check in the loop, example retrieval) also needs the
 * cost of getting there: how many `validate_workflow` calls a run spent, how
 * many of them refused the graph, and how many tokens one success costs. This
 * module captures those per case from the authoring message stream and the
 * provider's usage totals, and summarizes them the same way for every suite,
 * so a baseline and a candidate read off one table.
 */

import type { BaseProvider, ProviderUsageTotals } from "@nodetool-ai/runtime";
import type { ProcessingMessage } from "@nodetool-ai/protocol";
import { isObjectLike, isString } from "../utils/type-guards.js";

/** The validation capability a graph author calls to check its graph. */
export const VALIDATE_WORKFLOW_TOOL = "validate_workflow";

const EXECUTE_CODE_TOOL = "execute_code";
const DISCOVERY_TOOLS = new Set(["search_nodes", "get_node_info", "list_nodes"]);
const SKILL_TOOLS = new Set(["list_skills", "load_skill"]);

/** What one authoring run spent, beside its pass/fail. */
export interface AuthoringMetrics {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** `validate_workflow` calls the run made. */
  validationCalls: number;
  /** Of those, the calls whose report refused the graph (`ok: false`) or errored. */
  validationFailures: number;
  /** `search_examples` calls the run made. */
  exampleSearches: number;
  /** `search_nodes`, `get_node_info` and `list_nodes` calls: the agent looking up nodes. */
  discoveryCalls: number;
  /** `find_model` calls. */
  findModelCalls: number;
  /** `list_skills` and `load_skill` calls. */
  skillCalls: number;
}

/** Aggregate over the cases a suite ran (skipped cases excluded). */
export interface AuthoringMetricsSummary {
  cases: number;
  successes: number;
  /** successes / cases. */
  passRate: number;
  avgAuthoringRounds: number;
  avgValidationCalls: number;
  avgValidationFailures: number;
  /** Fraction of successes whose first `validate_workflow` call passed. */
  firstValidationPassRate: number;
  inputTokens: number;
  outputTokens: number;
  /** (input + output tokens over every ran case) / successes; null with no success. */
  tokensPerSuccess: number | null;
  totalCostUsd: number;
  /** Total cost / successes; null with no success. */
  costPerSuccessUsd: number | null;
  /** Mean node lookups (`search_nodes`, `get_node_info`, `list_nodes`) per case. */
  avgDiscoveryCalls: number;
  /** Fraction of cases with at least one node lookup. */
  discoveryRate: number;
  /** Fraction of cases that called `search_examples`. */
  exampleSearchRate: number;
  /** Fraction of cases that called `list_skills` or `load_skill`. */
  skillRate: number;
}

/** The per-case fields {@link summarizeAuthoringMetrics} reads. */
export interface AuthoringCaseLike {
  skipped: boolean;
  success: boolean;
  authoringRounds: number;
  costUsd: number;
  metrics: AuthoringMetrics;
  /** True when the first validation call of the run passed. */
  firstValidationPassed?: boolean;
}

export function emptyAuthoringMetrics(): AuthoringMetrics {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    validationCalls: 0,
    validationFailures: 0,
    exampleSearches: 0,
    discoveryCalls: 0,
    findModelCalls: 0,
    skillCalls: 0
  };
}

/**
 * Counts what one authoring run does as its messages stream past. Feed every
 * `ProcessingMessage` through {@link observe}, then read {@link finish} with the
 * provider whose usage the run spent.
 */
export class AuthoringMetricsRecorder {
  private readonly metrics = emptyAuthoringMetrics();
  private readonly usageBefore: ProviderUsageTotals;
  /**
   * One entry per `validate_workflow` call, in call order: true once its
   * result passed, false once it refused, null while no result has arrived.
   * A call whose capability threw never answers, so it stays null and counts
   * as a refusal.
   */
  private readonly validations: (boolean | null)[] = [];
  /**
   * The code of the last `execute_code` action: the program that built and
   * finished the graph, which the suites type-check against the DSL pack.
   */
  lastActionCode: string | undefined;

  constructor(private readonly provider: BaseProvider) {
    this.usageBefore = readUsage(provider);
  }

  observe(message: ProcessingMessage): void {
    if (message.type === "tool_call_update") {
      const name = String(message.name ?? "");
      if (name === "search_examples") this.metrics.exampleSearches += 1;
      if (DISCOVERY_TOOLS.has(name)) this.metrics.discoveryCalls += 1;
      if (name === "find_model") this.metrics.findModelCalls += 1;
      if (SKILL_TOOLS.has(name)) this.metrics.skillCalls += 1;
      if (name === EXECUTE_CODE_TOOL) {
        const code = isObjectLike(message.args)
          ? (message.args as Record<string, unknown>)["code"]
          : undefined;
        if (isString(code)) this.lastActionCode = code;
      }
      if (message.name === VALIDATE_WORKFLOW_TOOL) this.validations.push(null);
      return;
    }
    if (message.type !== "tool_result_update") return;
    if (message.name !== VALIDATE_WORKFLOW_TOOL) return;
    const passed = message.is_error !== true && !validationRefused(message.result);
    const open = this.validations.indexOf(null);
    if (open >= 0) this.validations[open] = passed;
    else this.validations.push(passed);
  }

  /** True when the first validation call passed; undefined when none ran. */
  get firstValidationPassed(): boolean | undefined {
    if (this.validations.length === 0) return undefined;
    return this.validations[0] === true;
  }

  finish(): AuthoringMetrics {
    const after = readUsage(this.provider);
    return {
      ...this.metrics,
      validationCalls: this.validations.length,
      validationFailures: this.validations.filter((v) => v !== true).length,
      inputTokens: Math.max(0, after.inputTokens - this.usageBefore.inputTokens),
      outputTokens: Math.max(
        0,
        after.outputTokens - this.usageBefore.outputTokens
      ),
      cachedTokens: Math.max(
        0,
        after.cachedTokens - this.usageBefore.cachedTokens
      )
    };
  }
}

function readUsage(provider: BaseProvider): ProviderUsageTotals {
  // Scripted test providers may not extend BaseProvider's accounting.
  const totals = (provider as { usageTotals?: ProviderUsageTotals }).usageTotals;
  return totals ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
}

/**
 * A `validate_workflow` report refuses the graph when `ok` is false. The
 * executor wraps a non-record result as `{ result }`, and a tool may answer
 * with the report as JSON text, so both shapes are read.
 */
function validationRefused(result: unknown): boolean {
  let value: unknown = result;
  for (let depth = 0; depth < 3; depth++) {
    if (isString(value)) {
      try {
        value = JSON.parse(value);
      } catch {
        return false;
      }
      continue;
    }
    if (!isObjectLike(value)) return false;
    const record = value as Record<string, unknown>;
    if (record["ok"] === false) return true;
    if (record["ok"] === true) return false;
    value = record["result"] ?? record["value"];
  }
  return false;
}

export function summarizeAuthoringMetrics(
  cases: readonly AuthoringCaseLike[]
): AuthoringMetricsSummary {
  const ran = cases.filter((c) => !c.skipped);
  const successes = ran.filter((c) => c.success);
  const mean = (pick: (c: AuthoringCaseLike) => number): number =>
    ran.length > 0 ? ran.reduce((a, c) => a + pick(c), 0) / ran.length : 0;
  const share = (test: (c: AuthoringCaseLike) => boolean): number =>
    ran.length > 0 ? ran.filter(test).length / ran.length : 0;
  const inputTokens = ran.reduce((a, c) => a + c.metrics.inputTokens, 0);
  const outputTokens = ran.reduce((a, c) => a + c.metrics.outputTokens, 0);
  const totalCostUsd = ran.reduce((a, c) => a + c.costUsd, 0);
  const validatedSuccesses = successes.filter(
    (c) => c.firstValidationPassed !== undefined
  );
  return {
    cases: ran.length,
    successes: successes.length,
    passRate: ran.length > 0 ? successes.length / ran.length : 0,
    avgAuthoringRounds: mean((c) => c.authoringRounds),
    avgValidationCalls: mean((c) => c.metrics.validationCalls),
    avgValidationFailures: mean((c) => c.metrics.validationFailures),
    firstValidationPassRate:
      validatedSuccesses.length > 0
        ? validatedSuccesses.filter((c) => c.firstValidationPassed).length /
          validatedSuccesses.length
        : 0,
    inputTokens,
    outputTokens,
    tokensPerSuccess:
      successes.length > 0
        ? (inputTokens + outputTokens) / successes.length
        : null,
    totalCostUsd,
    costPerSuccessUsd:
      successes.length > 0 ? totalCostUsd / successes.length : null,
    avgDiscoveryCalls: mean((c) => c.metrics.discoveryCalls),
    discoveryRate: share((c) => c.metrics.discoveryCalls > 0),
    exampleSearchRate: share((c) => c.metrics.exampleSearches > 0),
    skillRate: share((c) => c.metrics.skillCalls > 0)
  };
}

/** One line for the terminal summary. */
export function formatAuthoringMetricsLine(s: AuthoringMetricsSummary): string {
  return (
    `metrics: pass ${s.successes}/${s.cases} (${(s.passRate * 100).toFixed(0)}%)` +
    `  avg rounds ${s.avgAuthoringRounds.toFixed(1)}` +
    `  avg validations ${s.avgValidationCalls.toFixed(1)}` +
    ` (${s.avgValidationFailures.toFixed(1)} refused)` +
    `  first-validation pass ${(s.firstValidationPassRate * 100).toFixed(0)}%` +
    `  tokens ${formatTokens(s.inputTokens)} in / ${formatTokens(s.outputTokens)} out` +
    `  tokens/success ${s.tokensPerSuccess === null ? "-" : formatTokens(s.tokensPerSuccess)}` +
    (s.costPerSuccessUsd === null || s.totalCostUsd === 0
      ? ""
      : `  cost/success $${s.costPerSuccessUsd.toFixed(4)}`) +
    `\nlookups: node lookups in ${(s.discoveryRate * 100).toFixed(0)}% of cases` +
    ` (avg ${s.avgDiscoveryCalls.toFixed(1)})` +
    `  example search ${(s.exampleSearchRate * 100).toFixed(0)}%` +
    `  skills ${(s.skillRate * 100).toFixed(0)}%`
  );
}

/** A row of the Markdown comparison table: one suite run. */
export interface AuthoringMetricsRow {
  label: string;
  suite: string;
  provider: string;
  model: string;
  summary: AuthoringMetricsSummary;
}

/**
 * A Markdown table comparing suite runs — the shape a PR body carries when it
 * claims an authoring change moved the numbers.
 */
export function formatAuthoringMetricsMarkdown(
  rows: readonly AuthoringMetricsRow[]
): string {
  const lines = [
    "| run | suite | model | pass | avg rounds | avg validations (refused) | first-validation pass | tokens/success | cost/success |",
    "|---|---|---|---|---|---|---|---|---|"
  ];
  for (const r of rows) {
    const s = r.summary;
    lines.push(
      [
        r.label,
        r.suite,
        `${r.provider}/${r.model}`,
        `${s.successes}/${s.cases} (${(s.passRate * 100).toFixed(0)}%)`,
        s.avgAuthoringRounds.toFixed(1),
        `${s.avgValidationCalls.toFixed(1)} (${s.avgValidationFailures.toFixed(1)})`,
        `${(s.firstValidationPassRate * 100).toFixed(0)}%`,
        s.tokensPerSuccess === null ? "-" : formatTokens(s.tokensPerSuccess),
        s.costPerSuccessUsd === null || s.totalCostUsd === 0
          ? "-"
          : `$${s.costPerSuccessUsd.toFixed(4)}`
      ].join(" | ")
        .replace(/^/, "| ")
        .concat(" |")
    );
  }
  return lines.join("\n");
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}
