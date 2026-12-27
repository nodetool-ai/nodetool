/**
 * `nodetool eval <suite>` — run a registered evaluation suite against any
 * provider and print/save a metrics report.
 *
 * Suites are data, not code: each entry in `EVAL_SUITES` describes one suite
 * (its subcommand name, how to list its cases, and how to run it). The shared
 * runner wires up a provider from the runtime registry, the full TS node
 * registry, and (when available) configured model providers for `find_model`,
 * then hands them to the suite. Adding a suite means pushing an `EvalSuite`
 * entry — not another hand-wired command block.
 *
 * The suites live in `@nodetool-ai/agents`: graph authoring
 * (`GRAPH_PLANNER_EVAL_CASES`, typed-DSL CodeAct) and the frontend tool-loop
 * (`TOOL_LOOP_EVAL_CASES`, multi-turn `ui_*` tool calling). Heavy deps are
 * imported lazily so command registration stays light.
 */
import type { Command } from "commander";
import type { BaseProvider } from "@nodetool-ai/runtime";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import type { ToolLoopEvalCase } from "@nodetool-ai/agents";
import { parseNumericOption } from "@nodetool-ai/cli-common/numeric-options";

interface EvalCliOptions {
  provider?: string;
  model?: string;
  cases?: string;
  list?: boolean;
  json?: boolean;
  out?: string;
  maxIterations?: string;
  timeout?: string;
  minSuccess?: string;
  /** Gate on the mean expectation score, for suites that compute one. */
  minScore?: string;
  /** `provider/model` for the suites that judge their own output. */
  judgeModel?: string;
  /** Exit non-zero when fewer cases than this actually ran. */
  minCases?: string;
  /** Run only the cases the suite declares keyless (no API key, no network). */
  keyless?: boolean;
  /** commander negated flag: `--no-find-model` sets this to false. */
  findModel?: boolean;
  /** `--model-providers a,b`: keep only these configured providers for `find_model`. */
  modelProviders?: string;
  /** `--allow-unset-models`: an unselected model does not fail the authoring verdict. */
  allowUnsetModels?: boolean;
  /** `--fake-media`: serve image, video and audio generation from a no-cost fake provider. */
  fakeMedia?: boolean;
  /** Caller preamble for the planner suites; `--bare-prompt` clears it. */
  systemPrompt?: string;
  /** commander negated flag: `--no-agent-prompt` sets this to false. */
  agentPrompt?: boolean;
  /** Exit non-zero when the run's total provider spend (USD) exceeds this. */
  maxCostUsd?: string;
  /** Exit non-zero when the p95 case duration (ms) exceeds this. */
  maxP95DurationMs?: string;
  /** Give the graph author `search_examples` over the shipped examples. */
  examples?: boolean;
  /** Which `graph-examples` cases to run: dev, held-out or all. */
  split?: string;
}

/** Metadata for one eval case, shown by `--list`. */
interface EvalCaseMeta {
  id: string;
  description: string;
  /** Case needs configured model providers (`find_model`) to be solvable. */
  needsModelProviders?: boolean;
  /** Case runs with no API key and no network — the set `--keyless` runs. */
  keyless?: boolean;
}

/** Runtime deps handed to a suite's `run`, built once by the shared runner. */
interface EvalRunDeps {
  /** Provider constructed from `--provider`. */
  provider: BaseProvider;
  /** The raw `--provider` id (for display). */
  providerId: string;
  model: string;
  registry: NodeRegistry;
  /** Configured providers for `find_model`; undefined when `--no-find-model`. */
  providers?: Record<string, BaseProvider>;
  /** Case ids to run; undefined runs the whole suite. */
  caseIds?: string[];
  /** Turn cap per case, for loop-style suites (tool-loop). */
  maxIterations?: number;
  /** Per-case execution timeout (ms), for suites that run what they plan. */
  timeoutMs?: number;
  /**
   * Judge provider/model for the suites that grade their own output
   * (`graph-e2e`, `app-build`), from `--judge-model`. Undefined leaves each
   * suite's own default in place.
   */
  judge?: { provider: BaseProvider; model: string };
  /**
   * Human-facing line (suite preamble). A no-op under `--json`, so stdout
   * carries exactly one JSON document.
   */
  log: (line: string) => void;
  /** Progress callback (one line per event, for CLI display). */
  onEvent: (line: string) => void;
  /**
   * Caller system prompt the planner suites plan behind. Undefined keeps the
   * suite's own default (the AgentNode's prompt — what the product sends);
   * `""` scores the bare planner contract.
   */
  systemPrompt?: string;
  /**
   * The shipped examples for `search_examples`, from `--examples`. Held-out
   * `graph-examples` references are already hidden. Undefined runs the graph
   * suites without retrieval, the baseline.
   */
  examples?: ExampleSearchDeps;
  /** `--split` for `graph-examples`. */
  split?: "dev" | "held-out" | "all";
  /** `--allow-unset-models` for `graph-e2e` and `graph-examples`. */
  allowUnsetModels?: boolean;
  /** `--fake-media`: the fake provider, also in {@link providers}. */
  fakeProvider?: BaseProvider;
  /**
   * With `--fake-media`, the provider ids a run still calls for real: the
   * `--model-providers` list, else the authoring provider. The fake serves
   * every other provider a graph selects.
   */
  realProviderIds?: string[];
}

/** What the graph suites hand `authorGraph` to enable example retrieval. */
interface ExampleSearchDeps {
  examples: import("@nodetool-ai/agents").ExampleWorkflowCatalog;
  exportDsl: NonNullable<
    import("@nodetool-ai/agents").GetAllMcpToolsOptions["exportDsl"]
  >;
}

/**
 * Threshold gates for one suite run: the reasons it should exit non-zero.
 * Extracted from the command action so both gates — including the failing
 * paths, which otherwise only a paid model run reaches — are unit-testable.
 */
export function evalGateFailures(
  result: Pick<
    EvalRunResult,
    "successRate" | "meanScore" | "casesRan" | "costUsd" | "durationsMs"
  >,
  suiteId: string,
  opts: Pick<
    EvalCliOptions,
    "minScore" | "minSuccess" | "minCases" | "maxCostUsd" | "maxP95DurationMs"
  >
): string[] {
  const failures: string[] = [];

  // Checked first, and reported in its own words: every suite reports a rate of
  // 0 over an empty set, so a run whose cases were all skipped otherwise fails
  // as if the cases had run and lost. It is also the one failure a rate cannot
  // express — a suite that ran half its cases and passed them reports 1.0.
  if (opts.minCases !== undefined) {
    const floor = parseNumericOption(opts.minCases, "--min-cases", {
      integer: true,
      min: 0
    });
    if (result.casesRan < floor) {
      failures.push(
        `Suite "${suiteId}" ran ${result.casesRan} case(s), below --min-cases ` +
          `${floor} — a rate over that many cases says nothing`
      );
    }
  }

  if (opts.minScore !== undefined) {
    const threshold = parseNumericOption(opts.minScore, "--min-score", {
      min: 0,
      max: 1
    });
    if (result.meanScore === undefined) {
      failures.push(`--min-score: suite "${suiteId}" reports no score`);
    } else if (result.meanScore < threshold) {
      failures.push(
        `Mean score ${result.meanScore.toFixed(2)} below threshold ${threshold}`
      );
    }
  }

  if (opts.minSuccess !== undefined) {
    const threshold = parseNumericOption(opts.minSuccess, "--min-success", {
      min: 0,
      max: 1
    });
    if (result.successRate < threshold) {
      failures.push(
        `Success rate ${result.successRate.toFixed(2)} below threshold ${threshold}`
      );
    }
  }

  // Spend is summed over every case, skipped ones included (they cost 0), so
  // the number gated is what the run billed.
  if (opts.maxCostUsd !== undefined) {
    const cap = parseNumericOption(opts.maxCostUsd, "--max-cost-usd", {
      min: 0
    });
    if (result.costUsd > cap) {
      failures.push(
        `Total cost $${result.costUsd.toFixed(4)} above --max-cost-usd ${cap}`
      );
    }
  }

  // p95 over the cases that ran: a skipped case records 0 ms and would pull
  // the percentile down. Nearest-rank, so the number is a duration one case
  // actually took. A run with no timings fails the gate outright — the same
  // rule --min-score applies when a suite reports no score.
  if (opts.maxP95DurationMs !== undefined) {
    const cap = parseNumericOption(
      opts.maxP95DurationMs,
      "--max-p95-duration-ms",
      { integer: true, min: 0 }
    );
    const p95 = percentile95(result.durationsMs);
    if (p95 === undefined) {
      failures.push(
        `--max-p95-duration-ms: suite "${suiteId}" ran no case, nothing to time`
      );
    } else if (p95 > cap) {
      failures.push(
        `p95 case duration ${p95}ms above --max-p95-duration-ms ${cap}`
      );
    }
  }

  return failures;
}

/** Nearest-rank p95; undefined over an empty sample. */
function percentile95(samples: readonly number[]): number | undefined {
  if (samples.length === 0) return undefined;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

/**
 * What every suite records per case and the cost/duration gates read. A
 * skipped case (`skipped` set, or a non-empty reason string) cost nothing and
 * took no time, so it stays in the sum and leaves the timings.
 */
function runMetrics(
  cases: readonly {
    costUsd: number;
    durationMs: number;
    skipped?: boolean | string;
  }[]
): Pick<EvalRunResult, "costUsd" | "durationsMs"> {
  return {
    costUsd: cases.reduce((sum, c) => sum + c.costUsd, 0),
    durationsMs: cases.filter((c) => !c.skipped).map((c) => c.durationMs)
  };
}

/** Outcome of a suite run, consumed by the shared runner. */
interface EvalRunResult {
  /** Opaque report object; written verbatim when `--out`/`--json` are set. */
  report: unknown;
  /** Human-readable report for the default (non-JSON) output. */
  formatted: string;
  /** Overall success rate (0..1) for the `--min-success` gate. */
  successRate: number;
  /**
   * Mean expectation score (0..1), where the suite computes one, for the
   * `--min-score` gate. `successRate` alone cannot gate quality: the planner
   * suites count a *committed* plan as a success, so a plan that lost half its
   * parallelism still reports pass. Both gates apply when both are given.
   */
  meanScore?: number;
  /**
   * Cases that actually ran, skipped ones excluded. `--min-cases` reads it, so
   * a gate can assert what it examined instead of trusting a rate computed
   * over whatever survived.
   */
  casesRan: number;
  /** Provider spend over the whole run, for `--max-cost-usd`. */
  costUsd: number;
  /** Wall clock per case that ran, for `--max-p95-duration-ms`. */
  durationsMs: readonly number[];
}

/**
 * A registered evaluation suite. Adding a suite is data — push an entry to
 * `EVAL_SUITES` — not another hand-wired command block.
 */
interface EvalSuite {
  /** Subcommand name, e.g. `graph-planner` (`nodetool eval graph-planner`). */
  id: string;
  description: string;
  /** Case metadata for `--list`. */
  listCases(): Promise<EvalCaseMeta[]>;
  /** Run the suite against the built deps. */
  run(deps: EvalRunDeps): Promise<EvalRunResult>;
  /**
   * The case ids that need neither credentials nor network — what `--keyless`
   * runs. A suite with none omits the hook, and the flag is refused by name
   * rather than running the whole suite against a provider nobody configured.
   */
  keylessCaseIds?(): Promise<readonly string[]>;
}

/**
 * Filter a suite's cases down to `--cases`, rejecting ids the suite doesn't
 * have. Undefined ids run the whole suite.
 */
function selectCases<T extends { id: string }>(
  all: readonly T[],
  caseIds: string[] | undefined
): readonly T[] {
  if (!caseIds) return all;
  const wanted = new Set(caseIds);
  const picked = all.filter((c) => wanted.has(c.id));
  const pickedIds = new Set(picked.map((c) => c.id));
  const missing = [...wanted].filter((id) => !pickedIds.has(id));
  if (missing.length > 0) {
    throw new Error(`Unknown case ids: ${missing.join(", ")} (see --list)`);
  }
  return picked;
}

/** Graph authoring suite — `authorGraph` over the typed DSL pack. */
const graphPlannerSuite: EvalSuite = {
  id: "graph-planner",
  description:
    "Run the graph authoring eval suite (authorGraph, typed DSL pack) against a provider/model and report metrics",
  async listCases() {
    const { GRAPH_PLANNER_EVAL_CASES } = await import("@nodetool-ai/agents");
    return GRAPH_PLANNER_EVAL_CASES.map((c) => ({
      id: c.id,
      description: c.description,
      needsModelProviders: c.needsModelProviders
    }));
  },
  async run(deps) {
    const { GRAPH_PLANNER_EVAL_CASES, runGraphPlannerEval, formatEvalReport } =
      await import("@nodetool-ai/agents");

    const cases = selectCases(GRAPH_PLANNER_EVAL_CASES, deps.caseIds);

    deps.log(
      `Running ${cases.length} case(s) with ${deps.providerId}/${deps.model}` +
        (deps.providers && Object.keys(deps.providers).length > 0
          ? ` (find_model: ${Object.keys(deps.providers).join(", ")})`
          : " (no model providers — model-dependent cases skipped)")
    );

    const evalOptions: Parameters<typeof runGraphPlannerEval>[0] = {
      provider: deps.provider,
      model: deps.model,
      registry: deps.registry,
      providers: deps.providers,
      cases,
      onEvent: deps.onEvent
    };
    if (deps.maxIterations) {
      evalOptions.maxIterations = deps.maxIterations;
    }
    if (deps.examples) {
      evalOptions.examples = deps.examples.examples;
      evalOptions.exportDsl = deps.examples.exportDsl;
    }
    const report = await runGraphPlannerEval(evalOptions);

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatEvalReport(report),
      successRate: report.summary.successRate,
      meanScore: report.summary.meanScore,
      casesRan: report.summary.total - report.summary.skipped
    };
  }
};

/**
 * End-to-end graph suite: plan a workflow, run it on the kernel, judge the
 * outputs against the case's goal.
 *
 * This is the one suite that executes what the planner produced, so it needs a
 * `GraphRunner` — built here over `ExecutionSession` — and it costs real
 * inference twice per case (the run, then the judge). Its success rate is the
 * end-to-end claim: planned AND ran AND achieved the goal.
 */
const graphE2eSuite: EvalSuite = {
  id: "graph-e2e",
  description:
    "Plan a workflow with the agent, execute it, and judge whether the outputs achieve the goal",
  async listCases() {
    const { GRAPH_E2E_EVAL_CASES } = await import("@nodetool-ai/agents");
    return GRAPH_E2E_EVAL_CASES.map((c) => ({
      id: c.id,
      description: c.description,
      needsModelProviders: c.needsModelProviders
    }));
  },
  async run(deps) {
    const { GRAPH_E2E_EVAL_CASES, runGraphE2eEval, formatGraphE2eReport } =
      await import("@nodetool-ai/agents");
    const { createEvalGraphRunner } = await import("../evals/graph-runner.js");

    const cases = selectCases(GRAPH_E2E_EVAL_CASES, deps.caseIds);

    deps.log(
      `Running ${cases.length} graph-e2e case(s) with ${deps.providerId}/${deps.model}` +
        (deps.providers && Object.keys(deps.providers).length > 0
          ? ` (find_model: ${Object.keys(deps.providers).join(", ")})`
          : " (no model providers — model-dependent cases skipped)")
    );

    const evalOptions: Parameters<typeof runGraphE2eEval>[0] = {
      provider: deps.provider,
      model: deps.model,
      registry: deps.registry,
      providers: deps.providers,
      runGraph: await createEvalGraphRunner({
        fakeProvider: deps.fakeProvider,
        realProviderIds: deps.realProviderIds,
        languageModel: { providerId: deps.providerId, modelId: deps.model }
      }),
      cases,
      timeoutMs: deps.timeoutMs,
      systemPrompt: deps.systemPrompt,
      allowUnsetModels: deps.allowUnsetModels,
      fakeMedia: deps.fakeProvider !== undefined,
      onEvent: deps.onEvent
    };
    // Without this the judge is the run's own provider/model grading itself.
    if (deps.judge) {
      evalOptions.judgeProvider = deps.judge.provider;
      evalOptions.judgeModel = deps.judge.model;
    }
    if (deps.maxIterations) {
      evalOptions.maxIterations = deps.maxIterations;
    }
    if (deps.examples) {
      evalOptions.examples = deps.examples.examples;
      evalOptions.exportDsl = deps.examples.exportDsl;
    }
    const report = await runGraphE2eEval(evalOptions);

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatGraphE2eReport(report),
      successRate: report.summary.successRate,
      casesRan: report.summary.total - report.summary.skipped
    };
  }
};

/**
 * The benchmark generated from the shipped examples: about a hundred
 * `graph-e2e` cases, each asking for what one example does. Scored the same
 * way — validate, run, judge — never by similarity to the example graph.
 * `--split held-out` is the set nobody tunes on.
 */
const graphExamplesSuite: EvalSuite = {
  id: "graph-examples",
  description:
    "Run the ~100 graph-e2e cases generated from the shipped examples (validate, run, judge); --split picks dev or held-out",
  async listCases() {
    const { GRAPH_EXAMPLE_EVAL_CASES } = await import("@nodetool-ai/agents");
    return GRAPH_EXAMPLE_EVAL_CASES.map((c) => ({
      id: c.id,
      description: `[${c.split}] ${c.description}`,
      needsModelProviders: c.needsModelProviders
    }));
  },
  async run(deps) {
    const { GRAPH_EXAMPLE_EVAL_CASES, runGraphE2eEval, formatGraphE2eReport } =
      await import("@nodetool-ai/agents");
    const { createEvalGraphRunner } = await import("../evals/graph-runner.js");

    const split = deps.split ?? "dev";
    const inSplit = GRAPH_EXAMPLE_EVAL_CASES.filter(
      (c) => split === "all" || c.split === split
    );
    const cases = selectCases(inSplit, deps.caseIds);

    deps.log(
      `Running ${cases.length} graph-examples case(s) [${split}] with ${deps.providerId}/${deps.model}` +
        (deps.examples ? " with search_examples" : " without retrieval") +
        (deps.providers && Object.keys(deps.providers).length > 0
          ? ` (find_model: ${Object.keys(deps.providers).join(", ")})`
          : " (no model providers — model-dependent cases skipped)")
    );

    const evalOptions: Parameters<typeof runGraphE2eEval>[0] = {
      provider: deps.provider,
      model: deps.model,
      registry: deps.registry,
      providers: deps.providers,
      runGraph: await createEvalGraphRunner({
        fakeProvider: deps.fakeProvider,
        realProviderIds: deps.realProviderIds,
        languageModel: { providerId: deps.providerId, modelId: deps.model }
      }),
      cases,
      timeoutMs: deps.timeoutMs,
      systemPrompt: deps.systemPrompt,
      allowUnsetModels: deps.allowUnsetModels,
      fakeMedia: deps.fakeProvider !== undefined,
      onEvent: deps.onEvent
    };
    if (deps.judge) {
      evalOptions.judgeProvider = deps.judge.provider;
      evalOptions.judgeModel = deps.judge.model;
    }
    if (deps.maxIterations) {
      evalOptions.maxIterations = deps.maxIterations;
    }
    if (deps.examples) {
      evalOptions.examples = deps.examples.examples;
      evalOptions.exportDsl = deps.examples.exportDsl;
    }
    const report = await runGraphE2eEval(evalOptions);

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatGraphE2eReport(report),
      successRate: report.summary.successRate,
      casesRan: report.summary.total - report.summary.skipped
    };
  }
};

/**
 * Narrow the configured providers to the ids `--model-providers` names. An id
 * that is not configured is an error: a run that silently drops it would
 * report numbers for a provider set nobody asked for.
 */
function keepProviders<T>(
  providers: Record<string, T>,
  ids: string | undefined
): Record<string, T> {
  if (!ids) return providers;
  const wanted = ids
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const missing = wanted.filter((id) => !(id in providers));
  if (missing.length > 0) {
    throw new Error(
      `--model-providers: not configured: ${missing.join(", ")} (configured: ${Object.keys(providers).join(", ") || "none"})`
    );
  }
  return Object.fromEntries(wanted.map((id) => [id, providers[id] as T]));
}

/**
 * The shipped example catalog for `--examples`, with every held-out
 * `graph-examples` reference removed: retrieval must never hand an agent the
 * graph a held-out case is graded against. Each case also hides its own
 * reference while it runs (`referenceExample`).
 */
async function loadExampleSearchDeps(): Promise<ExampleSearchDeps> {
  const [{ exampleSearchDeps }, { catalogWithout, heldOutExampleKeys }] =
    await Promise.all([
      import("@nodetool-ai/project-services/mcp-tool-host-deps"),
      import("@nodetool-ai/agents")
    ]);
  const deps = exampleSearchDeps();
  return {
    examples: catalogWithout(deps.examples, heldOutExampleKeys()),
    exportDsl: deps.exportDsl
  };
}

/**
 * Code node authoring suite (`CodePlanner` + `submit_code`).
 *
 * Its gate reads post-repair acceptance — a submission accepted at all within
 * the round cap — while the report also carries first-pass acceptance, which is
 * what the model managed without the tool's feedback.
 */
const codeGenSuite: EvalSuite = {
  id: "code-gen",
  description:
    "Run the Code node authoring eval suite (CodePlanner writes one typed Code node) against a provider/model, reporting first-pass and post-repair acceptance",
  async listCases() {
    const { CODE_GEN_EVAL_CASES } = await import("@nodetool-ai/agents");
    return CODE_GEN_EVAL_CASES.map((c) => ({
      id: c.id,
      description: c.description
    }));
  },
  async run(deps) {
    const { CODE_GEN_EVAL_CASES, runCodeGenEval, formatCodeGenReport } =
      await import("@nodetool-ai/agents");

    const cases = selectCases(CODE_GEN_EVAL_CASES, deps.caseIds);
    deps.log(
      `Running ${cases.length} code-gen case(s) with ${deps.providerId}/${deps.model}`
    );

    const report = await runCodeGenEval({
      provider: deps.provider,
      model: deps.model,
      cases,
      onEvent: deps.onEvent
    });

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatCodeGenReport(report),
      successRate: report.summary.postRepairRate,
      // The suite skips nothing: every case is a Code body the planner writes.
      casesRan: report.summary.total
    };
  }
};

/** Sub-agent execution suite (RunSubtaskTool + inherited toolset). */
const subtaskSuite: EvalSuite = {
  id: "subtask",
  description:
    "Run the sub-agent execution eval suite (run_subtask delegates to a child agent that runs the inherited tools) against a provider/model",
  async listCases() {
    const { SUBTASK_EVAL_CASES } = await import("@nodetool-ai/agents");
    return SUBTASK_EVAL_CASES.map((c) => ({
      id: c.id,
      description: c.description,
      needsModelProviders: c.needsModelProviders
    }));
  },
  async run(deps) {
    const { SUBTASK_EVAL_CASES, runSubtaskEval, formatSubtaskReport } =
      await import("@nodetool-ai/agents");

    const cases = selectCases(SUBTASK_EVAL_CASES, deps.caseIds);

    deps.log(
      `Running ${cases.length} subtask case(s) with ${deps.providerId}/${deps.model}` +
        (deps.providers && Object.keys(deps.providers).length > 0
          ? ""
          : " (no model providers — model-dependent cases skipped)")
    );

    const report = await runSubtaskEval({
      provider: deps.provider,
      model: deps.model,
      providers: deps.providers,
      cases,
      maxIterations: deps.maxIterations,
      onEvent: deps.onEvent
    });

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatSubtaskReport(report),
      successRate: report.summary.successRate,
      casesRan: report.summary.total - report.summary.skipped
    };
  }
};

/** CodeAct execution suite. */
const codeActSuite: EvalSuite = {
  id: "codeact",
  description:
    "Run the CodeAct execution eval suite (steps act by writing sandboxed JavaScript over the toolbelt — docs/codeact-design.md) against a provider/model",
  async listCases() {
    const {
      CODEACT_EVAL_CASES,
      CODEACT_API_EVAL_CASES,
      CODEACT_SANDBOX_PACK_EVAL_CASES
    } = await import("@nodetool-ai/agents");
    return [
      ...CODEACT_EVAL_CASES,
      ...CODEACT_API_EVAL_CASES,
      ...CODEACT_SANDBOX_PACK_EVAL_CASES
    ].map((c) => ({
      id: c.id,
      description: c.description
    }));
  },
  async run(deps) {
    const {
      CODEACT_EVAL_CASES,
      CODEACT_API_EVAL_CASES,
      CODEACT_SANDBOX_PACK_EVAL_CASES,
      runCodeActEval,
      formatCodeActReport
    } = await import("@nodetool-ai/agents");

    const cases = selectCases(
      [
        ...CODEACT_EVAL_CASES,
        ...CODEACT_API_EVAL_CASES,
        ...CODEACT_SANDBOX_PACK_EVAL_CASES
      ],
      deps.caseIds
    );
    deps.log(
      `Running ${cases.length} codeact case(s) with ${deps.providerId}/${deps.model}`
    );

    const report = await runCodeActEval({
      provider: deps.provider,
      model: deps.model,
      cases,
      maxIterations: deps.maxIterations,
      onEvent: deps.onEvent
    });

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatCodeActReport(report),
      successRate: report.summary.successRate,
      meanScore: report.summary.meanScore,
      // The suite skips nothing: its toolbelt is instrumented, not configured.
      casesRan: report.summary.total
    };
  }
};

/** TaskPlanner multi-task (plan mode) DAG-quality suite. */
const taskPlannerSuite: EvalSuite = {
  id: "task-planner",
  description:
    "Run the TaskPlanner (plan mode) eval suite — multi-task DAG quality: parallelism, decomposition size, tool routing — against a provider/model",
  async listCases() {
    const { TASK_PLANNER_EVAL_CASES } = await import("@nodetool-ai/agents");
    return TASK_PLANNER_EVAL_CASES.map((c) => ({
      id: c.id,
      description: c.description,
      needsModelProviders: c.needsModelProviders
    }));
  },
  async run(deps) {
    const {
      TASK_PLANNER_EVAL_CASES,
      runTaskPlannerEval,
      formatTaskPlanReport
    } = await import("@nodetool-ai/agents");

    const cases = selectCases(TASK_PLANNER_EVAL_CASES, deps.caseIds);
    deps.log(
      `Running ${cases.length} task-planner case(s) with ${deps.providerId}/${deps.model}`
    );

    const report = await runTaskPlannerEval({
      provider: deps.provider,
      model: deps.model,
      providers: deps.providers,
      cases,
      systemPrompt: deps.systemPrompt,
      onEvent: deps.onEvent
    });

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatTaskPlanReport(report),
      successRate: report.summary.successRate,
      meanScore: report.summary.meanScore,
      casesRan: report.summary.total - report.summary.skipped
    };
  }
};

/**
 * Mini-app build suite: prompt in, verified `ApplicationBundle` out.
 *
 * The only suite that both plans workflows and runs them, so it needs the
 * kernel runner (`runOnServer`, the same one `nodetool app debug` uses) and a
 * real `ProcessingContext`. Its deterministic cases author from a script and
 * never touch the provider, which is why it is the one suite that declares a
 * keyless set: `--keyless` runs exactly those, with no API key at all. The gate
 * reads green-within-budget; the report also carries the one-shot rate the PRD
 * calls the north star.
 */
const appBuildSuite: EvalSuite = {
  id: "app-build",
  description:
    "Run the mini-app build eval suite (nodetool app build end to end) against a provider/model, reporting one-shot and green-within-budget rates",
  async listCases() {
    const { APP_BUILD_EVAL_CASES } = await import("@nodetool-ai/agents");
    return APP_BUILD_EVAL_CASES.map((c) => ({
      id: c.id,
      description: c.description,
      needsModelProviders: c.needsModelProviders
    }));
  },
  async keylessCaseIds() {
    // The suite's own marker, not a list a caller copies: a case that gains or
    // loses `deterministic` moves `--keyless` with it.
    const { APP_BUILD_DETERMINISTIC_CASE_IDS } = await import(
      "@nodetool-ai/agents"
    );
    return APP_BUILD_DETERMINISTIC_CASE_IDS;
  },
  async run(deps) {
    const [
      { APP_BUILD_EVAL_CASES, runAppBuildEval, formatAppBuildReport },
      { runOnServer },
      { getDefaultAssetsPath },
      { resolveLocalSecret },
      { ProcessingContext },
    { FileStorageAdapter }
    ] = await Promise.all([
      import("@nodetool-ai/agents"),
        import("@nodetool-ai/cli-execution/debug/server-runner"),
      import("@nodetool-ai/config"),
      import("@nodetool-ai/cli-local/local-secrets"),
      import("@nodetool-ai/runtime"),
      import("@nodetool-ai/storage")
    ]);

    const { setupLocalDb } = await import("@nodetool-ai/cli-local/local-db");
    await setupLocalDb();
    const cases = selectCases(APP_BUILD_EVAL_CASES, deps.caseIds);
    deps.log(
      `Running ${cases.length} app-build case(s) with ${deps.providerId}/${deps.model}` +
        (deps.providers && Object.keys(deps.providers).length > 0
          ? ` (find_model: ${Object.keys(deps.providers).join(", ")})`
          : " (no model providers — prompt cases skipped)")
    );

    const evalOptions: Parameters<typeof runAppBuildEval>[0] = {
      provider: deps.provider,
      model: deps.model,
      registry: deps.registry,
      context: new ProcessingContext({
        jobId: `eval-app-build-${Date.now()}`,
        workflowId: null,
        userId: "1",
        secretResolver: resolveLocalSecret,
        storage: new FileStorageAdapter(getDefaultAssetsPath())
      }),
      runOnServer,
      cases,
      onEvent: deps.onEvent
    };
    if (deps.providers) {
      evalOptions.providers = deps.providers;
    }
    // `--judge-model` overrides `buildApp`'s own judge default.
    if (deps.judge) {
      evalOptions.judge = {
        enabled: true,
        provider: deps.judge.provider,
        model: deps.judge.model
      };
    }
    if (deps.timeoutMs !== undefined) {
      evalOptions.timeoutMs = deps.timeoutMs;
    }
    const report = await runAppBuildEval(evalOptions);

    return {
      report,
      ...runMetrics(report.cases),
      formatted: formatAppBuildReport(report),
      successRate: report.summary.greenWithinBudgetRate,
      meanScore: report.summary.meanScore,
      casesRan: report.summary.ran
    };
  }
};

/** The lazily-imported suite module every tool-loop suite reads its cases from. */
type AgentsModule = typeof import("@nodetool-ai/agents");

/**
 * Build a tool-loop suite (multi-turn `ui_*` tool calling) from a named export
 * in `@nodetool-ai/agents`. The graph-editor suite and the five editor-surface
 * suites (script/sketch/timeline/storyboard/3D) all share the generic runner
 * and report shape — only the case array differs — so each is data, not code.
 */
function makeToolLoopSuite<TFinal>(
  id: string,
  description: string,
  casesOf: (mod: AgentsModule) => readonly ToolLoopEvalCase<TFinal>[]
): EvalSuite {
  const pickCases = (mod: AgentsModule): readonly ToolLoopEvalCase<TFinal>[] => {
    // The declaration says this is an array; a stale packages/*/dist can still
    // hand back nothing, so say which suite lost its cases rather than failing
    // later on `.map` of undefined.
    const picked: readonly ToolLoopEvalCase<TFinal>[] | undefined = casesOf(mod);
    if (!Array.isArray(picked)) {
      throw new Error(
        `Eval suite "${id}" found no case array in @nodetool-ai/agents. ` +
          `A stale packages/*/dist is the usual cause — rebuild with ` +
          `npm run build:packages.`
      );
    }
    return picked;
  };

  return {
    id,
    description,
    async listCases() {
      const mod = await import("@nodetool-ai/agents");
      return pickCases(mod).map((c) => ({
        id: c.id,
        description: c.description,
        needsModelProviders: c.needsModelProviders
      }));
    },
    async run(deps) {
      const mod = await import("@nodetool-ai/agents");
      const { runToolLoopEval, formatToolLoopReport } = mod;
      const cases = selectCases(pickCases(mod), deps.caseIds);

      deps.log(
        `Running ${cases.length} ${id} case(s) with ${deps.providerId}/${deps.model}`
      );

      const report = await runToolLoopEval({
        provider: deps.provider,
        model: deps.model,
        cases,
        maxIterations: deps.maxIterations,
        onEvent: deps.onEvent
      });

      return {
        report,
        ...runMetrics(report.cases),
        formatted: formatToolLoopReport(report),
        successRate: report.summary.successRate,
        meanScore: report.summary.meanScore,
        casesRan: report.summary.total - report.summary.skipped
      };
    }
  };
}

/** All evaluation suites exposed under `nodetool eval <suite>`. */
export const EVAL_SUITES: readonly EvalSuite[] = [
  graphPlannerSuite,
  graphE2eSuite,
  graphExamplesSuite,
  codeGenSuite,
  taskPlannerSuite,
  subtaskSuite,
  codeActSuite,
  appBuildSuite,
  makeToolLoopSuite(
    "tool-loop",
    "Run the frontend graph-editor tool-loop eval suite (ui_* graph tools) against a provider/model and report metrics",
    (mod) => mod.TOOL_LOOP_EVAL_CASES
  ),
  makeToolLoopSuite(
    "workflow-escalation",
    "Run the workflow-tool escalation eval suite (ui_* graph tools plus an ask_user channel to a scripted user) against a provider/model",
    (mod) => mod.WORKFLOW_ESCALATION_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "script-tools",
    "Run the Script surface tool-loop eval suite (ui_script_* tools) against a provider/model",
    (mod) => mod.SCRIPT_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "jsscript-tools",
    "Run the JS-script surface tool-loop eval suite (ui_jsscript_* tools, real sandbox execution) against a provider/model",
    (mod) => mod.JS_SCRIPT_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "sketch-tools",
    "Run the Sketch/image-editor surface tool-loop eval suite (ui_sketch_* tools) against a provider/model",
    (mod) => mod.SKETCH_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "timeline-tools",
    "Run the Timeline/video-editor surface tool-loop eval suite (ui_timeline_* tools) against a provider/model",
    (mod) => mod.TIMELINE_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "storyboard-tools",
    "Run the Storyboard surface tool-loop eval suite (ui_storyboard_* tools) against a provider/model",
    (mod) => mod.STORYBOARD_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "model3d-tools",
    "Run the 3D model-editor surface tool-loop eval suite (ui_3d_* tools) against a provider/model",
    (mod) => mod.MODEL3D_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "svg-tools",
    "Run the SVG editor surface tool-loop eval suite (ui_svg_* tools) against a provider/model",
    (mod) => mod.SVG_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "audio-tools",
    "Run the audio editor surface tool-loop eval suite (ui_audio_* tools) against a provider/model",
    (mod) => mod.AUDIO_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "app-tools",
    "Run the App Builder surface tool-loop eval suite (ui_app_* tools) against a provider/model",
    (mod) => mod.APP_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "memory-tools",
    "Run the memory tool-loop eval suite (memory_*/asset tools, real DB) against a provider/model",
    (mod) => mod.MEMORY_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "text-document-tools",
    "Run the text-documents tool-loop eval suite (create, read, edit and restore Markdown documents, real DB and project folder) against a provider/model",
    (mod) => mod.TEXT_DOCUMENTS_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "creative-pipeline",
    "Run the long-horizon creative eval: one commission carried through brief, ideation, sketch, storyboard, cut and review across the composed ui_sketch_*/ui_storyboard_*/ui_timeline_* surfaces",
    (mod) => mod.CREATIVE_PIPELINE_TOOL_LOOP_CASES
  ),
  makeToolLoopSuite(
    "game-tools",
    "Run the native game metadata authoring eval through public game edit operations",
    (mod) => mod.GAME_TOOL_LOOP_CASES
  )
];

/**
 * The case ids one invocation should run: `--cases` verbatim, `--keyless` from
 * the suite's own declaration, or undefined for the whole suite.
 */
async function resolveCaseIds(
  suite: EvalSuite,
  opts: EvalCliOptions
): Promise<string[] | undefined> {
  if (opts.keyless) {
    if (opts.cases) {
      throw new Error("--keyless and --cases select cases two ways; pass one");
    }
    const ids = suite.keylessCaseIds ? await suite.keylessCaseIds() : [];
    if (ids.length === 0) {
      const offered = EVAL_SUITES.filter(
        (s) => s.id !== suite.id && s.keylessCaseIds
      ).map((s) => s.id);
      throw new Error(
        `Suite "${suite.id}" has no keyless cases: every case it runs needs a ` +
          `live provider.` +
          (offered.length > 0 ? ` Suites that do: ${offered.join(", ")}.` : "")
      );
    }
    return [...ids];
  }
  if (!opts.cases) return undefined;
  return opts.cases
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface EvalDeps {
  loadProviders: () => Promise<
    Pick<
      typeof import("@nodetool-ai/cli-providers"),
      "createProviderStrict" | "buildConfiguredProviders" | "closePythonProviders"
    >
  >;
  loadRegistry: () => Promise<
    Pick<
      typeof import("@nodetool-ai/cli-execution/node-registry"),
      "buildFullRegistry"
    >
  >;
  loadLocalDb: () => Promise<
    Pick<
      typeof import("@nodetool-ai/cli-local/local-db"),
      "setupCliDb" | "closeLocalDb"
    >
  >;
}

const defaultEvalDeps: EvalDeps = {
  loadProviders: () => import("@nodetool-ai/cli-providers"),
  loadRegistry: () => import("@nodetool-ai/cli-execution/node-registry"),
  loadLocalDb: () => import("@nodetool-ai/cli-local/local-db")
};

/**
 * Shared runner for every suite: handles `--list`, builds the provider/
 * registry/find-model deps, runs the suite, and applies the common
 * `--out`/`--json`/`--min-success` handling.
 */
async function runSuite(
  suite: EvalSuite,
  opts: EvalCliOptions,
  deps: EvalDeps = defaultEvalDeps
): Promise<void> {
  if (opts.list) {
    const keyless = new Set(
      suite.keylessCaseIds ? await suite.keylessCaseIds() : []
    );
    // Marked here rather than described in a doc: which cases run without a key
    // is a property of the suite, and this is the command that reports it.
    const cases = (await suite.listCases()).map((c) => ({
      ...c,
      keyless: keyless.has(c.id)
    }));
    if (opts.json) {
      console.log(JSON.stringify(cases, null, 2));
      return;
    }
    for (const c of cases) {
      console.log(
        `${c.id.padEnd(24)} ${c.description}` +
          (c.keyless ? " (keyless)" : "") +
          (c.needsModelProviders ? " (needs model providers)" : "")
      );
    }
    return;
  }

  if (!opts.provider || !opts.model) {
    const message = "--provider and --model are required (or use --list)";
    console.error(message);
    if (opts.json) console.log(JSON.stringify({ error: message }, null, 2));
    process.exitCode = 1;
    return;
  }

  let closePythonProviders: (() => void) | undefined;
  let closeLocalDb: (() => Promise<void>) | undefined;
  try {
    const [providersMod, registryMod, localDbMod] = await Promise.all([
      deps.loadProviders(),
      deps.loadRegistry(),
      deps.loadLocalDb()
    ]);
    closePythonProviders = providersMod.closePythonProviders;
    closeLocalDb = localDbMod.closeLocalDb;

    await localDbMod.setupCliDb();

    const provider = await providersMod.createProviderStrict(opts.provider);
    const registry = await registryMod.buildFullRegistry();
    const providers =
      opts.findModel === false
        ? undefined
        : keepProviders(
            await providersMod.buildConfiguredProviders(),
            opts.modelProviders
          );

    const caseIds = await resolveCaseIds(suite, opts);

    const judge = opts.judgeModel
      ? await resolveJudge(opts.judgeModel, providersMod.createProviderStrict)
      : undefined;

    const runOptions: Parameters<typeof suite.run>[0] = {
      provider,
      providerId: opts.provider,
      model: opts.model,
      registry,
      providers,
      caseIds,
      maxIterations:
        opts.maxIterations !== undefined
          ? parseNumericOption(opts.maxIterations, "--max-iterations", {
              integer: true,
              min: 1
            })
          : undefined,
      timeoutMs:
        opts.timeout !== undefined
          ? parseNumericOption(opts.timeout, "--timeout", {
              integer: true,
              min: 0
            })
          : undefined,
      log: (line) => {
        if (!opts.json) console.log(line);
      },
      onEvent: (line) => {
        if (!opts.json) console.log(line);
      }
    };
    // `--no-agent-prompt` scores the bare contract; `--system-prompt` swaps in
    // another caller's. Neither given, the suite plans behind the prompt the
    // product actually sends.
    if (opts.agentPrompt === false) {
      runOptions.systemPrompt = "";
    } else if (opts.systemPrompt !== undefined) {
      runOptions.systemPrompt = opts.systemPrompt;
    }
    if (judge) {
      runOptions.judge = judge;
    }
    if (opts.examples) {
      runOptions.examples = await loadExampleSearchDeps();
    }
    if (opts.allowUnsetModels) {
      runOptions.allowUnsetModels = true;
    }
    if (opts.fakeMedia) {
      const { createFakeMediaProvider } = await import(
        "../evals/fake-media-provider.js"
      );
      const fake = createFakeMediaProvider();
      runOptions.fakeProvider = fake;
      runOptions.realProviderIds = opts.modelProviders
        ? opts.modelProviders.split(",").map((id) => id.trim()).filter(Boolean)
        : [opts.provider];
      runOptions.providers = { ...(runOptions.providers ?? {}), [fake.provider]: fake };
    }
    if (opts.split !== undefined) {
      if (opts.split !== "dev" && opts.split !== "held-out" && opts.split !== "all") {
        throw new Error(`--split must be dev, held-out or all (got "${opts.split}")`);
      }
      runOptions.split = opts.split;
    }
    const result = await suite.run(runOptions);

    if (opts.out) {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        opts.out,
        JSON.stringify(result.report, null, 2),
        "utf-8"
      );
      if (!opts.json) console.log(`Report written to ${opts.out}`);
    }

    if (opts.json) {
      console.log(JSON.stringify(result.report, null, 2));
    } else {
      console.log("\n" + result.formatted);
    }

    const gateFailures = evalGateFailures(result, suite.id, opts);
    for (const line of gateFailures) console.error(line);
    if (gateFailures.length > 0) process.exitCode = 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    // An agent reading `--json` gets parseable output on the failure path too.
    if (opts.json) console.log(JSON.stringify({ error: message }, null, 2));
    process.exitCode = 1;
  } finally {
    try {
      closePythonProviders?.();
    } catch {
      // Best-effort cleanup before exit.
    }
    if (closeLocalDb) {
      await closeLocalDb().catch(() => undefined);
    }
  }
}

/**
 * Resolve `--judge-model` (`provider/model`) into a live provider. Model ids
 * carry slashes themselves, so the split is decided by the provider registry,
 * exactly as `--supervisor-model` does.
 */
async function resolveJudge(
  spec: string,
  createProvider: (id: string) => Promise<BaseProvider>
): Promise<{ provider: BaseProvider; model: string }> {
  const { listRegisteredProviderIds } = await import("@nodetool-ai/runtime");
  const registered = listRegisteredProviderIds();
  const cut = spec.indexOf("/");
  const head = cut === -1 ? spec : spec.slice(0, cut).toLowerCase();
  if (cut === -1 || !registered.includes(head)) {
    throw new Error(
      `--judge-model must be "<provider>/<model>" with a registered provider ` +
        `(got "${spec}"). Example: openai/gpt-5.4-mini.`
    );
  }
  return { provider: await createProvider(head), model: spec.slice(cut + 1) };
}

export function registerEvalCommand(
  program: Command,
  deps: EvalDeps = defaultEvalDeps
): void {
  const evalCmd = program
    .command("eval")
    .description("Evaluation suites for the agent system");

  for (const suite of EVAL_SUITES) {
    evalCmd
      .command(suite.id)
      .description(suite.description)
      .option(
        "-p, --provider <id>",
        "Provider id (anthropic, openai, claude_agent_sdk, ollama, ...)"
      )
      .option("-m, --model <id>", "Model id for the provider")
      .option(
        "--cases <ids>",
        "Comma-separated case ids to run (default: all; see --list)"
      )
      .option("--list", "List available cases and exit")
      .option("--json", "Print the full report as JSON")
      .option("--out <path>", "Write the JSON report to a file")
      .option(
        "--max-iterations <n>",
        "Turn cap per case for loop-style suites (tool-loop; default 12)"
      )
      .option(
        "--timeout <ms>",
        "Per-case execution timeout for suites that run what they plan (graph-e2e; default 300000)"
      )
      .option(
        "--judge-model <provider/model>",
        "Model that judges outputs for the self-judging suites (graph-e2e, app-build). Default: the run's own provider/model, which grades its own work"
      )
      .option(
        "--min-success <rate>",
        "Exit non-zero when the success rate is below this threshold (0..1)"
      )
      .option(
        "--min-cases <n>",
        "Exit non-zero when fewer than n cases actually ran (skipped cases do not count)"
      )
      .option(
        "--keyless",
        "Run only the cases that need no API key and no network (see --list)"
      )
      .option(
        "--no-find-model",
        "Run without configured model providers (skips model-dependent cases)"
      )
      .option(
        "--fake-media",
        "graph-e2e, graph-examples: serve image, video, speech and music from a no-cost fake provider so media cases run end to end; their goal is judged on the graph, not the fake outputs"
      )
      .option(
        "--allow-unset-models",
        "graph-e2e, graph-examples: an unselected model does not fail the authoring verdict (for machines with no provider of that kind); it still fails validation and success"
      )
      .option(
        "--model-providers <ids>",
        "Comma-separated provider ids find_model may pick from (default: every configured provider). Keeps a run off local models that are configured but not downloaded"
      )
      .option(
        "--min-score <rate>",
        "Exit non-zero when the mean expectation score is below this threshold (0..1)"
      )
      .option(
        "--system-prompt <text>",
        "Caller preamble the planner suites plan behind (default: the AgentNode's own prompt)"
      )
      .option(
        "--no-agent-prompt",
        "Plan with no caller preamble — scores the bare planner contract"
      )
      .option(
        "--max-cost-usd <usd>",
        "Exit non-zero when the run's total provider spend exceeds this"
      )
      .option(
        "--max-p95-duration-ms <ms>",
        "Exit non-zero when the p95 case duration (skipped cases excluded) exceeds this"
      )
      .option(
        "--examples",
        "Give the graph author search_examples over the shipped examples (graph-planner, graph-e2e, graph-examples). Held-out graph-examples references stay hidden"
      )
      .option(
        "--split <name>",
        "graph-examples only: dev (default), held-out or all"
      )
      .action(async (opts: EvalCliOptions) => {
        await runSuite(suite, opts, deps);
        // A graph run that touched the GPU leaves Dawn's event poller alive,
        // so the loop never drains. Exit once the report is out.
        process.exit(process.exitCode ?? 0);
      });
  }
}
