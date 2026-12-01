/**
 * End-to-end graph eval: plan a workflow with the agent, run it, judge the
 * result against the goal.
 *
 * The `graph-planner` suite stops at the graph — it scores structure, which is
 * everything a static check can see and nothing about whether the workflow
 * does what was asked. This suite closes that loop. Each case runs three
 * phases:
 *
 *   1. **plan** — `authorGraph()` produces a graph (scored structurally,
 *      reusing `checkExpectations` from the graph-planner suite).
 *   2. **execute** — the run policy is stamped onto the planned graph (the
 *      planner leaves Agent nodes model-less on purpose; the run picks the
 *      model), then the graph runs for real with the case's inputs as run
 *      params, through a caller-supplied {@link GraphRunner}. Injecting the
 *      runner keeps this package free of an execution dependency and lets the
 *      harness tests drive scripted runs with no kernel.
 *   3. **judge** — deterministic output checks, plus an LLM judge that reads
 *      the goal and the actual outputs and says whether the goal was met.
 *
 * A case only counts as a success when all three hold: a graph was accepted,
 * the run completed, and the judge says the goal was achieved. That is the
 * rate `--min-success` gates on — the claim the product actually makes.
 */

import { randomUUID } from "node:crypto";
import type { BaseProvider } from "@nodetool-ai/runtime";
import { ProcessingContext } from "@nodetool-ai/runtime";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import type { GraphData } from "@nodetool-ai/protocol";
import { authorGraph, type AuthorGraphOptions } from "../author-graph.js";
import { catalogWithout } from "../examples/example-search.js";
import type { ExampleWorkflowCatalog } from "../tools/mcp-tool-support.js";
import type { WorkflowDslExporter } from "../tools/mcp-tools.js";
import { EXECUTE_CODE_TOOL_NAME } from "../codeact/codeact-executor.js";
import {
  checkExpectations,
  type EvalCheck,
  type GraphPlannerEvalExpectations
} from "./graph-planner-eval.js";
import { applyRunPolicy } from "../run-policy.js";
import {
  contextSecretAvailability,
  createCapabilityRun,
  gateFromContext
} from "../capabilities/index.js";
import { judgeGoalAchievement, type GoalJudgeVerdict } from "./goal-judge.js";
import {
  judgeGraph,
  type GraphIssueCategory,
  type GraphJudgeVerdict
} from "./graph-judge.js";
import { GRAPH_E2E_EVAL_CASES } from "./graph-e2e-cases.js";
import {
  AuthoringMetricsRecorder,
  emptyAuthoringMetrics,
  formatAuthoringMetricsLine,
  summarizeAuthoringMetrics,
  type AuthoringMetrics,
  type AuthoringMetricsSummary
} from "./authoring-metrics.js";
import { isNumber, isObjectLike, isString } from "../utils/type-guards.js";

/** One value the run surfaced through an output node. */
export interface GraphRunOutput {
  /** Output node `name` (falls back to the node id when unnamed). */
  name: string;
  nodeId?: string;
  value: unknown;
}

/** What a {@link GraphRunner} reports back about one execution. */
export interface GraphRunResult {
  /** The run reached a terminal `completed` state. */
  ok: boolean;
  /** Terminal job status, e.g. `completed` / `failed` / `cancelled`. */
  status: string;
  error?: string;
  outputs: GraphRunOutput[];
  /** Per-node failures, for the report's failure detail. */
  nodeErrors?: { nodeId: string | null; message: string }[];
  durationMs?: number;
}

/**
 * Runs a planned graph. Supplied by the caller (the CLI wires one over
 * `@nodetool-ai/execution`); harness tests pass a scripted one.
 */
export type GraphRunner = (input: {
  graph: GraphData;
  params: Record<string, unknown>;
  /** Wakes the graph's trigger node (see {@link GraphE2eCase.triggerPayload}). */
  triggerPayload?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
}) => Promise<GraphRunResult>;

export interface GraphE2eExpectations {
  /** Output names the run must produce (one output each). */
  requiredOutputNames?: string[];
  /**
   * Groups of outputs on exclusive branches (an `If` or `Decision`'s
   * `if_true` / `if_false`). A run takes one branch, so each group needs at
   * least one of its outputs, non-empty.
   */
  oneOfOutputNames?: string[][];
  minOutputs?: number;
  /**
   * No output may be null/undefined/empty-string. With
   * `requiredOutputNames`, only those outputs are checked.
   */
  requireNonEmptyOutputs?: boolean;
  /**
   * Exact value a named output must carry. `requiredOutputPatterns` matches
   * case-insensitively against *any* output, which cannot pin a formatting
   * result character for character or tell one deterministic output from
   * another. A fully deterministic case states its answers here.
   */
  expectedOutputs?: Record<string, unknown>;
  /** Regex sources; each must match at least one output rendered as text. */
  requiredOutputPatterns?: string[];
  /** Regex sources; none may match any output rendered as text. */
  forbiddenOutputPatterns?: string[];
}

export interface GraphE2eEvalCase {
  id: string;
  /**
   * `<package>/<name>` of the shipped example this case was written from.
   * Hidden from `search_examples` while the case runs, so retrieval cannot
   * hand the agent the answer.
   */
  referenceExample?: string;
  description: string;
  /** What the planner is asked to build. */
  objective: string;
  /** What a successful run must produce — the judge grades against this. */
  goal: string;
  /** Declared to the planner as inputs, and used as run params by default. */
  inputs?: Record<string, unknown>;
  /** Run params, when they should differ from `inputs`. */
  params?: Record<string, unknown>;
  /**
   * Case needs configured model providers (`find_model`) to be planned or run —
   * skipped when the harness runs without any.
   */
  needsModelProviders?: boolean;
  /** Per-case execution timeout; defaults to the harness option. */
  timeoutMs?: number;
  /** Structural expectations on the planned graph (scored, not gating). */
  expectGraph?: GraphPlannerEvalExpectations;
  /** Expectations on what the run produced. */
  expect: GraphE2eExpectations;
  /**
   * Node types of the reference graph. The graph judge reads them as one
   * known-good design; the author never sees them.
   */
  referenceNodeTypes?: string[];
  /**
   * Model kinds the reference graph asks for (`image_model`, `video_model`,
   * `language_model`, ...). Decides the case's capability class in the report,
   * so a run can tell an authoring failure from a missing provider.
   */
  modelKinds?: string[];
  /** Inputs whose value is a media file (`package://`, `file://`, `asset://`). */
  mediaInputs?: string[];
  /**
   * The event that wakes the graph's trigger node, for a trigger-driven
   * case. The runner delivers it to the first trigger node it finds.
   */
  triggerPayload?: unknown;
  /**
   * Skip the LLM judge — for cases whose outputs are fully pinned down by
   * `requiredOutputPatterns` (pure string mechanics, exact arithmetic).
   * `goalAchieved` then follows the output checks, and no separate
   * `goal-achieved` check is scored: it would count those same checks twice.
   */
  skipJudge?: boolean;
}

export interface GraphE2eCaseResult {
  caseId: string;
  description: string;
  skipped: boolean;
  /** A graph was accepted by the planner. */
  planned: boolean;
  /** `validate_workflow` found no error in the planned graph. */
  validated: boolean;
  /** The run reached `completed`. */
  executed: boolean;
  /** The judge (or, for judge-free cases, the output checks) says goal met. */
  goalAchieved: boolean;
  /** All three phases passed. */
  success: boolean;
  /**
   * The authoring verdict, independent of whether the run could happen:
   * planned, validated without errors, no type issues, every structural
   * expectation met, and the graph judge calls the design sound.
   */
  authored: boolean;
  /** No type issue: no type warning from validation, no compiler error in the program. */
  typeClean: boolean;
  /** Type issues found in the graph or in the program that built it. */
  typeIssues: string[];
  /** The graph judge's review of the design. */
  graphJudge?: GraphJudgeVerdict;
  /** Why the run did not complete, when it did not. */
  runFailure?: RunFailureKind;
  /** Capability class of the case, from its reference graph's model kinds. */
  capabilityClass: CapabilityClass;
  /** Fraction of checks passed across all phases. */
  score: number;
  checks: EvalCheck[];
  judge?: GoalJudgeVerdict;
  /** Outputs the run produced, keyed by name (values previewed). */
  outputs: Record<string, unknown>;
  /**
   * The graph that ran — policy already stamped on. Carried in the JSON report
   * (never the text table) because a failing e2e case is triaged by reading the
   * graph next to the outputs it produced.
   */
  graph?: GraphData;
  toolCalls: Record<string, number>;
  /** `execute_code` actions the authoring run spent (was `submit_graph` calls). */
  authoringRounds: number;
  nodes: number;
  edges: number;
  planMs: number;
  runMs: number;
  durationMs: number;
  costUsd: number;
  /** Tokens and validation calls the authoring run spent (plan phase only). */
  metrics: AuthoringMetrics;
  /** The run's first `validate_workflow` call passed; undefined when none ran. */
  firstValidationPassed?: boolean;
  error?: string;
}

/**
 * Why a planned graph did not run to completion.
 *
 * - `provider`: no key, no model, or the provider refused. The machine, not the graph.
 * - `media`: an input file is missing on disk (`npm run media:pull` not run).
 * - `gpu`: no WebGPU adapter (no Vulkan driver on a headless machine).
 * - `network`: an outbound fetch the sandbox blocked.
 * - `harness`: the eval's runner lacks a host service the node needs
 *   (subgraph executor, script model interface).
 * - `timeout`: the run hit its time limit.
 * - `graph`: anything else — the graph itself failed.
 */
export type RunFailureKind =
  | "provider"
  | "media"
  | "gpu"
  | "network"
  | "harness"
  | "timeout"
  | "graph";

/**
 * What a case needs to run: the most demanding model kind its reference graph
 * uses. `deterministic` runs anywhere; `llm` needs a text model; the rest need
 * a media generation provider.
 */
export type CapabilityClass =
  | "deterministic"
  | "llm"
  | "image"
  | "audio"
  | "video";

const PROVIDER_FAILURE =
  /api[ _-]?key|secret|credential|no provider|provider .*not (configured|available|found)|unknown provider|select a model|no model|model .*not (found|available|supported)|unauthori[sz]ed|\b40[13]\b|quota|insufficient|billing|credits?\b|rate.?limit|missing_secret|not downloaded|download it from|leaves model properties unselected|requires an? \w+_model to be selected/i;
const GPU_FAILURE = /webgpu|vulkan|gpu adapter/i;
const NETWORK_FAILURE = /fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|getaddrinfo/i;
const HARNESS_FAILURE =
  /resolveExecutor|model interface '[^']+' is not configured/i;
const MEDIA_FAILURE =
  /package:\/\/|ENOENT|no such file|file not found|media .*(missing|not found)|could not (read|load|fetch) (the )?(image|audio|video|media)/i;
const TIMEOUT_FAILURE = /time(d)? ?out|deadline/i;
/** A validation error for a model property nobody selected. */
const UNSET_MODEL_ERROR = /requires an? \w+_model to be selected/i;

/** Sort a run failure into the machine's fault or the graph's. */
export function classifyRunFailure(message: string): RunFailureKind {
  if (TIMEOUT_FAILURE.test(message)) return "timeout";
  if (MEDIA_FAILURE.test(message)) return "media";
  if (GPU_FAILURE.test(message)) return "gpu";
  if (HARNESS_FAILURE.test(message)) return "harness";
  if (PROVIDER_FAILURE.test(message)) return "provider";
  if (NETWORK_FAILURE.test(message)) return "network";
  return "graph";
}

/**
 * The case's params with every unselected language model filled with the
 * run's. An example's `LanguageModelInput` ships empty because its user picks
 * the model; a case has no user, and the run refuses an unselected model.
 */
export function withRunLanguageModel(
  params: Record<string, unknown>,
  run: { providerId: string; modelId: string }
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    const ref = isObjectLike(value) ? (value as Record<string, unknown>) : null;
    out[name] =
      ref && ref["type"] === "language_model" && !ref["id"]
        ? { ...ref, provider: run.providerId, id: run.modelId, name: run.modelId }
        : value;
  }
  return out;
}

function isMediaClass(cls: CapabilityClass): boolean {
  return cls === "image" || cls === "audio" || cls === "video";
}

/** The capability class a case falls in; see {@link CapabilityClass}. */
export function capabilityClassOf(evalCase: GraphE2eEvalCase): CapabilityClass {
  const kinds = evalCase.modelKinds ?? [];
  if (kinds.some((k) => k.includes("video"))) return "video";
  if (kinds.some((k) => k.includes("image"))) return "image";
  if (kinds.some((k) => /tts|asr|audio|speech|music/.test(k))) return "audio";
  if (kinds.length > 0 || evalCase.needsModelProviders) return "llm";
  return "deterministic";
}

/**
 * Validation codes that are type problems. `validate_workflow` reports some of
 * them as warnings (an untyped dynamic slot, a choice outside the enum), so a
 * graph can validate and still be mistyped.
 */
const TYPE_ISSUE_CODES = new Set([
  "type_mismatch",
  "dynamic_type_mismatch",
  "property_type_mismatch",
  "invalid_choice",
  "unknown_property",
  "unknown_handle",
  "slot_type_alias",
  "type_error"
]);

/** Per capability class: how many ran, authored, and succeeded end to end. */
export interface CapabilityClassSummary {
  ran: number;
  authored: number;
  executed: number;
  success: number;
}

export interface GraphE2eEvalReport {
  provider: string;
  model: string;
  startedAt: string;
  cases: GraphE2eCaseResult[];
  summary: {
    total: number;
    skipped: number;
    planned: number;
    /** Planned graphs `validate_workflow` accepted. */
    validated: number;
    executed: number;
    goalAchieved: number;
    /** goalAchieved / ran — the end-to-end success rate the gate reads. */
    successRate: number;
    /** Cases whose graph passed every authoring check (see `authored`). */
    authored: number;
    /** authored / ran — the authoring pass rate, independent of providers. */
    authoredRate: number;
    /** Planned graphs with no type issue. */
    typeClean: number;
    /** Planned graphs the graph judge called sound. */
    graphSound: number;
    /** Graph judge issue tags, counted over every judged graph. */
    graphIssues: Partial<Record<GraphIssueCategory, number>>;
    /** Run failures by cause. */
    runFailures: Partial<Record<RunFailureKind, number>>;
    /** Results split by what the case needs to run. */
    byCapability: Partial<Record<CapabilityClass, CapabilityClassSummary>>;
    /** planned / ran. */
    planRate: number;
    /** executed / planned. */
    executionRate: number;
    meanScore: number;
    avgPlanMs: number;
    avgRunMs: number;
    totalCostUsd: number;
    /** Pass rate (end to end), validation rounds and tokens per success. */
    metrics: AuthoringMetricsSummary;
  };
}

export interface RunGraphE2eEvalOptions {
  /**
   * Shipped examples for `search_examples`. Omitted, the author works without
   * retrieval — the baseline.
   */
  examples?: ExampleWorkflowCatalog;
  /** Renders a retrieved example as a sandbox DSL program. */
  exportDsl?: WorkflowDslExporter;
  provider: BaseProvider;
  model: string;
  registry: NodeRegistry;
  /** Executes the planned graph. Required — there is no default runner here. */
  runGraph: GraphRunner;
  /** Configured providers for `find_model`; enables model-dependent cases. */
  providers?: Record<string, BaseProvider>;
  /**
   * Provider/model stamped onto authored Agent nodes before the run
   * (see {@link applyRunPolicy}). Defaults to the planner's own.
   */
  executionProviderId?: string;
  executionModel?: string;
  /**
   * Checks a planned graph and returns its error messages (empty = valid).
   * Defaults to `validate_workflow` against {@link registry}; harness tests
   * with a stub registry pass their own.
   */
  validateGraph?: (graph: GraphData) => Promise<string[]>;
  /** Judge provider/model; defaults to the primary provider and model. */
  judgeProvider?: BaseProvider;
  judgeModel?: string;
  cases?: readonly GraphE2eEvalCase[];
  /**
   * Review each planned graph with the graph judge (default true). The review
   * is what scores authoring when the run cannot happen on this machine.
   */
  judgeGraphs?: boolean;
  /**
   * Type-checks the program that built the graph; returns its compiler
   * errors. Defaults to the sandbox-dsl check; harness tests pass a stub.
   */
  typecheckProgram?: (code: string) => Promise<string[]>;
  /**
   * Do not hold an unselected model against the authoring verdict. For a
   * machine with no provider for that model kind (no image or video key), the
   * author has nothing to pick, so the error says nothing about the graph. It
   * still fails `validated` and the end-to-end success.
   */
  allowUnsetModels?: boolean;
  /**
   * The run's media came from a fake provider (`--fake-media`): tiny valid
   * files, not real generations. An image, video or audio case then cannot be
   * judged on its outputs, so its goal is decided by the output checks plus
   * the graph judge's review of the design. So is a case whose media inputs
   * were replaced by fake files. Text cases are judged as usual.
   */
  fakeMedia?: boolean;
  /**
   * Preamble placed before the authoring knowledge (`authorGraph`'s
   * `systemPrompt`). An A/B of a skill or a prompt change passes it here.
   */
  systemPrompt?: string;
  /** Provider rounds one authoring run may spend; `authorGraph`'s default otherwise. */
  maxIterations?: number;
  /** Default per-case execution timeout (ms). */
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (line: string) => void;
}

const DEFAULT_RUN_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_PREVIEW_CHARS = 4000;

/** Collapse an output value to something a JSON report can carry. */
export function previewOutputValue(value: unknown): unknown {
  if (isString(value)) {
    return value.length > MAX_OUTPUT_PREVIEW_CHARS
      ? `${value.slice(0, MAX_OUTPUT_PREVIEW_CHARS)}…[${value.length} chars]`
      : value;
  }
  if (value instanceof Uint8Array) return `<binary ${value.byteLength} bytes>`;
  if (Array.isArray(value)) return value.map(previewOutputValue);
  if (isObjectLike(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = previewOutputValue(v);
    }
    return out;
  }
  return value;
}

/** Render an output for regex matching and emptiness checks. */
function outputText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (isString(value)) return value;
  if (value instanceof Uint8Array) return `<binary ${value.byteLength} bytes>`;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

/**
 * Compare one output against the value a case pinned. Structural equality on
 * the text rendering, with one tolerance: a number may arrive as its decimal
 * string, because a value carried through a text output node comes back as
 * text. Strings are compared exactly — case and punctuation included.
 */
function matchesExactly(actual: unknown, expected: unknown): boolean {
  if (isNumber(expected) && isString(actual)) {
    return actual.trim() !== "" && Number(actual) === expected;
  }
  return outputText(actual) === outputText(expected);
}

/** Last write wins, so a streaming output reports its final value. */
export function outputsByName(
  outputs: readonly GraphRunOutput[]
) {
  const byName: Record<string, unknown> = {};
  for (const o of outputs) {
    byName[o.name || o.nodeId || "output"] = o.value;
  }
  return byName;
}

/** Score what a run produced against the case's output expectations. */
export function checkRunOutputs(
  run: GraphRunResult,
  expect: GraphE2eExpectations
): EvalCheck[] {
  const checks: EvalCheck[] = [];
  const byName = outputsByName(run.outputs);
  const texts = Object.values(byName).map(outputText);

  for (const name of expect.requiredOutputNames ?? []) {
    const found = Object.prototype.hasOwnProperty.call(byName, name);
    checks.push({
      name: `output:${name}`,
      pass: found,
      detail: found
        ? undefined
        : `run produced no output named "${name}" (got: ${
            Object.keys(byName).join(", ") || "none"
          })`
    });
  }

  for (const group of expect.oneOfOutputNames ?? []) {
    const hit = group.find(
      (name) =>
        Object.prototype.hasOwnProperty.call(byName, name) &&
        outputText(byName[name]).trim().length > 0
    );
    checks.push({
      name: `output:${group.join("|")}`,
      pass: hit !== undefined,
      detail: hit
        ? undefined
        : `run produced none of the branch outputs ${group.join(", ")} (got: ${
            Object.keys(byName).join(", ") || "none"
          })`
    });
  }

  for (const [name, expected] of Object.entries(expect.expectedOutputs ?? {})) {
    const present = Object.prototype.hasOwnProperty.call(byName, name);
    const pass = present && matchesExactly(byName[name], expected);
    checks.push({
      name: `equals:${name}`,
      pass,
      detail: pass
        ? undefined
        : `expected ${outputText(expected)}, got ${
            present ? outputText(byName[name]) : "no such output"
          }`
    });
  }

  if (expect.minOutputs !== undefined) {
    const count = Object.keys(byName).length;
    checks.push({
      name: `outputs>=${expect.minOutputs}`,
      pass: count >= expect.minOutputs,
      detail: `found ${count}`
    });
  }

  if (expect.requireNonEmptyOutputs) {
    // With named outputs, only those count. A run also reports the unwired
    // slots of its leaf nodes (a Director's `narration`, a trigger's `path`),
    // and an empty one of those is not a result the case asked for.
    const named = expect.requiredOutputNames;
    const empty = Object.entries(byName)
      .filter(([name]) => !named || named.includes(name))
      .filter(([, v]) => outputText(v).trim().length === 0)
      .map(([name]) => name);
    checks.push({
      name: "outputs-non-empty",
      pass: empty.length === 0 && Object.keys(byName).length > 0,
      detail:
        Object.keys(byName).length === 0
          ? "no outputs at all"
          : empty.length > 0
            ? `empty: ${empty.join(", ")}`
            : undefined
    });
  }

  for (const pattern of expect.requiredOutputPatterns ?? []) {
    const re = new RegExp(pattern, "i");
    const found = texts.some((t) => re.test(t));
    checks.push({
      name: `match:${pattern}`,
      pass: found,
      detail: found ? undefined : `no output matches /${pattern}/i`
    });
  }

  for (const pattern of expect.forbiddenOutputPatterns ?? []) {
    const re = new RegExp(pattern, "i");
    const offender = texts.find((t) => re.test(t));
    checks.push({
      name: `no-match:${pattern}`,
      pass: !offender,
      detail: offender ? `output matches forbidden /${pattern}/i` : undefined
    });
  }

  return checks;
}

function skippedResult(evalCase: GraphE2eEvalCase): GraphE2eCaseResult {
  return {
    caseId: evalCase.id,
    description: evalCase.description,
    skipped: true,
    planned: false,
    validated: false,
    executed: false,
    goalAchieved: false,
    success: false,
    authored: false,
    typeClean: false,
    typeIssues: [],
    capabilityClass: capabilityClassOf(evalCase),
    score: 0,
    checks: [],
    outputs: {},
    toolCalls: {},
    authoringRounds: 0,
    nodes: 0,
    edges: 0,
    planMs: 0,
    runMs: 0,
    durationMs: 0,
    costUsd: 0,
    metrics: emptyAuthoringMetrics()
  };
}

async function runCase(
  evalCase: GraphE2eEvalCase,
  opts: RunGraphE2eEvalOptions
): Promise<GraphE2eCaseResult> {
  const toolCalls: Record<string, number> = {};
  const costBefore = opts.provider.getTotalCost();
  const recorder = new AuthoringMetricsRecorder(opts.provider);
  const startedAt = Date.now();

  // ---- phase 1: plan -----------------------------------------------------
  const context = new ProcessingContext({
    jobId: `graph-e2e-eval-${randomUUID()}`,
    userId: "eval-user"
  });

  let graph: GraphData | null = null;
  let error: string | undefined;
  try {
    const authorOptions: AuthorGraphOptions = {
      context,
      provider: opts.provider,
      model: opts.model,
      registry: opts.registry
    };
    if (opts.providers) authorOptions.providers = opts.providers;
    if (evalCase.inputs) authorOptions.inputs = evalCase.inputs;
    if (opts.maxIterations) authorOptions.maxIterations = opts.maxIterations;
    if (opts.systemPrompt) authorOptions.systemPrompt = opts.systemPrompt;
    if (opts.examples) {
      authorOptions.examples = evalCase.referenceExample
        ? catalogWithout(opts.examples, new Set([evalCase.referenceExample]))
        : opts.examples;
      if (opts.exportDsl) authorOptions.exportDsl = opts.exportDsl;
    }
    if (opts.signal) authorOptions.signal = opts.signal;
    const gen = authorGraph(evalCase.objective, authorOptions);
    let res = await gen.next();
    while (!res.done) {
      const m = res.value;
      recorder.observe(m);
      if (m.type === "tool_call_update") {
        const name = String(m.name ?? "unknown");
        toolCalls[name] = (toolCalls[name] ?? 0) + 1;
      }
      res = await gen.next();
    }
    graph = res.value;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const planMs = Date.now() - startedAt;
  // Read before the judge runs: the judge spends the same provider's tokens,
  // and these metrics are about authoring.
  const metrics = recorder.finish();

  const checks: EvalCheck[] = [
    { name: "planned", pass: graph !== null, detail: error }
  ];
  if (graph && evalCase.expectGraph) {
    checks.push(...checkExpectations(graph, evalCase.expectGraph));
  }

  // ---- phase 1b: validate -----------------------------------------------
  // The product's own check, not the author's word for it: a graph that runs
  // and pleases the judge but carries validation errors is not a success.
  let validated = false;
  /** Validation errors the authoring verdict counts (see `allowUnsetModels`). */
  let authoringErrors: string[] = [];
  const typeIssues: string[] = [];
  if (graph) {
    const report = opts.validateGraph
      ? { errors: await opts.validateGraph(graph), typeWarnings: [] }
      : await validatePlannedGraph(graph, context, opts.registry);
    validated = report.errors.length === 0;
    authoringErrors = opts.allowUnsetModels
      ? report.errors.filter((e) => !UNSET_MODEL_ERROR.test(e))
      : report.errors;
    checks.push({
      name: "validated",
      pass: validated,
      detail: validated ? undefined : report.errors.slice(0, 5).join("; ")
    });
    typeIssues.push(...report.typeWarnings);
    const code = recorder.lastActionCode;
    if (code) {
      const typecheck = opts.typecheckProgram ?? typecheckAuthoredProgram;
      typeIssues.push(...(await typecheck(code)));
    }
    checks.push({
      name: "type-clean",
      pass: typeIssues.length === 0,
      detail:
        typeIssues.length === 0 ? undefined : typeIssues.slice(0, 5).join("; ")
    });
  }

  // ---- phase 1c: review the design ---------------------------------------
  // Scores authoring when the run cannot happen here (no key, no media, no
  // GPU) and when the outputs are media the goal judge cannot look at.
  let graphJudge: GraphJudgeVerdict | undefined;
  if (graph && opts.judgeGraphs !== false) {
    graphJudge = await judgeGraph({
      provider: opts.judgeProvider ?? opts.provider,
      model: opts.judgeModel ?? opts.model,
      objective: evalCase.objective,
      graph,
      referenceNodeTypes: evalCase.referenceNodeTypes,
      signal: opts.signal
    });
    checks.push({
      name: "graph-sound",
      pass: graphJudge.sound,
      detail:
        graphJudge.error ??
        (graphJudge.issues.length > 0
          ? `[${graphJudge.issues.join(", ")}] ${graphJudge.reasoning}`
          : graphJudge.reasoning)
    });
  }
  const structuralPass = checks
    .filter((c) => c.name !== "graph-sound" && c.name !== "validated")
    .every((c) => c.pass);
  const authored =
    graph !== null &&
    authoringErrors.length === 0 &&
    structuralPass &&
    (graphJudge ? graphJudge.sound : true);

  // ---- phase 2: execute --------------------------------------------------
  let run: GraphRunResult | null = null;
  let outputChecks: EvalCheck[] = [];
  let runnableGraph: GraphData | undefined;
  let runFailure: RunFailureKind | undefined;
  const runStartedAt = Date.now();
  if (graph) {
    opts.onEvent?.(`    [run] ${graph.nodes.length} nodes`);
    // Authoring deliberately leaves Agent nodes model-less — the run owns
    // that choice — so an authored graph is only runnable once the run policy is
    // stamped on, which is what makes a planned graph runnable at all.
    // Without this every LLM step dies on "Select a model".
    const runModel = {
      providerId: opts.executionProviderId ?? opts.provider.provider,
      modelId: opts.executionModel ?? opts.model
    };
    runnableGraph = applyRunPolicy(graph, runModel);
    try {
      const runInput: Parameters<GraphRunner>[0] = {
        graph: runnableGraph,
        params: withRunLanguageModel(
          evalCase.params ?? evalCase.inputs ?? {},
          runModel
        ),
        timeoutMs:
          evalCase.timeoutMs ?? opts.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,
        signal: opts.signal
      };
      if (evalCase.triggerPayload !== undefined) {
        runInput.triggerPayload = evalCase.triggerPayload;
      }
      run = await opts.runGraph(runInput);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      error ??= message;
      run = { ok: false, status: "failed", error: message, outputs: [] };
    }
    const runError =
      run.error ??
      run.nodeErrors
        ?.map((n) => `${n.nodeId ?? "run"}: ${n.message}`)
        .join("; ");
    checks.push({
      name: "executed",
      pass: run.ok,
      detail: run.ok
        ? undefined
        : `status=${run.status} ${runError ?? ""}`.trim()
    });
    if (!run.ok && !error) error = runError ?? `run status ${run.status}`;
    if (!run.ok) {
      runFailure = classifyRunFailure(
        `${run.status} ${runError ?? ""} ${error ?? ""}`
      );
    }
    outputChecks = checkRunOutputs(run, evalCase.expect);
    checks.push(...outputChecks);
  }
  const runMs = run ? Date.now() - runStartedAt : 0;

  // ---- phase 3: judge ----------------------------------------------------
  const byName = run ? outputsByName(run.outputs) : {};
  let judge: GoalJudgeVerdict | undefined;
  let goalAchieved = false;
  let goalDetail: string | undefined;
  if (!run?.ok) {
    goalDetail = graph ? "run did not complete" : "no graph to run";
  } else if (
    opts.fakeMedia &&
    (isMediaClass(capabilityClassOf(evalCase)) ||
      (evalCase.mediaInputs?.length ?? 0) > 0)
  ) {
    const checksPass = outputChecks.every((c) => c.pass);
    goalAchieved = checksPass && graphJudge?.sound === true;
    goalDetail = goalAchieved
      ? "fake media: output checks pass and the graph judge calls the design sound"
      : !checksPass
        ? "output checks failed"
        : "fake media: the graph judge did not call the design sound";
  } else if (evalCase.skipJudge) {
    // Judge-free case: the output checks pin the result down exactly. They are
    // already in `checks` and scored there, so no `goal-achieved` check is
    // pushed below — it would weigh the same failures a second time. A case
    // with no output checks pins nothing, so it cannot claim the goal.
    goalAchieved = outputChecks.length > 0 && outputChecks.every((c) => c.pass);
    goalDetail = goalAchieved
      ? undefined
      : outputChecks.length === 0
        ? "skipJudge case declares no output checks"
        : "output checks failed";
  } else {
    judge = await judgeGoalAchievement({
      provider: opts.judgeProvider ?? opts.provider,
      model: opts.judgeModel ?? opts.model,
      objective: evalCase.objective,
      goal: evalCase.goal,
      inputs: evalCase.params ?? evalCase.inputs,
      outputs: byName,
      signal: opts.signal
    });
    goalAchieved = judge.achieved;
    goalDetail = judge.error ?? judge.reasoning;
  }
  if (!evalCase.skipJudge) {
    checks.push({
      name: "goal-achieved",
      pass: goalAchieved,
      detail: goalDetail
    });
  }

  const score = checks.filter((c) => c.pass).length / checks.length;

  return {
    caseId: evalCase.id,
    description: evalCase.description,
    skipped: false,
    planned: graph !== null,
    validated,
    executed: run?.ok === true,
    goalAchieved,
    success: graph !== null && validated && run?.ok === true && goalAchieved,
    authored,
    typeClean: graph !== null && typeIssues.length === 0,
    typeIssues,
    graphJudge,
    runFailure,
    capabilityClass: capabilityClassOf(evalCase),
    score,
    checks,
    judge,
    outputs: Object.fromEntries(
      Object.entries(byName).map(([k, v]) => [k, previewOutputValue(v)])
    ),
    graph: runnableGraph,
    toolCalls,
    authoringRounds: toolCalls[EXECUTE_CODE_TOOL_NAME] ?? 0,
    nodes: graph?.nodes.length ?? 0,
    edges: graph?.edges.length ?? 0,
    planMs,
    runMs,
    durationMs: Date.now() - startedAt,
    costUsd: opts.provider.getTotalCost() - costBefore,
    metrics,
    firstValidationPassed: recorder.firstValidationPassed,
    error
  };
}

/**
 * Type-check the program that built a graph against the sandbox-dsl
 * declarations. Empty when it type-checks, imports no DSL module, or the host
 * cannot run the check.
 */
async function typecheckAuthoredProgram(code: string): Promise<string[]> {
  const { importsGraphDsl, typecheckDslProgram } = await import(
    "../codeact/typecheck-dsl.js"
  );
  const { parseCodeBody, staticImportSpecifiers } = await import(
    "@nodetool-ai/node-sdk"
  );
  const parsed = parseCodeBody(code);
  if ("error" in parsed) return [];
  if (!importsGraphDsl(staticImportSpecifiers(parsed.statements))) return [];
  const typed = typecheckDslProgram(code);
  if (typed.status !== "errors") return [];
  return typed.diagnostics.map(
    (d) => `type_error line ${d.line}:${d.column} ${d.message} (TS${d.code})`
  );
}

/**
 * Run `validate_workflow` over a planned graph. Returns its error messages
 * (empty when the graph is valid) and its type warnings. A check that cannot
 * run is an error too.
 */
async function validatePlannedGraph(
  graph: GraphData,
  context: ProcessingContext,
  registry: NodeRegistry
): Promise<{ errors: string[]; typeWarnings: string[] }> {
  try {
    const run = createCapabilityRun({
      context,
      gate: gateFromContext(context, "graph-e2e validation"),
      nodeRegistry: registry,
      availableSecrets: contextSecretAvailability(context)
    });
    const report = (await run.invoke("validate_workflow", { graph })) as {
      ok?: boolean;
      error?: string;
      issues?: Array<{ severity?: string; code?: string; message?: string }>;
    };
    if (report.error) return { errors: [report.error], typeWarnings: [] };
    const issues = report.issues ?? [];
    const typeWarnings = issues
      .filter(
        (i) =>
          i.severity === "warning" && i.code && TYPE_ISSUE_CODES.has(i.code)
      )
      .map((i) => `${i.code}: ${i.message ?? ""}`);
    if (report.ok !== false) return { errors: [], typeWarnings };
    const errors = issues
      .filter((i) => i.severity === "error")
      .map((i) => (i.code ? `${i.code}: ` : "") + (i.message ?? "validation error"));
    return {
      errors: errors.length > 0 ? errors : ["validation failed"],
      typeWarnings
    };
  } catch (e) {
    return {
      errors: [e instanceof Error ? e.message : String(e)],
      typeWarnings: []
    };
  }
}

export async function runGraphE2eEval(
  opts: RunGraphE2eEvalOptions
): Promise<GraphE2eEvalReport> {
  const cases = opts.cases ?? GRAPH_E2E_EVAL_CASES;
  const hasModelProviders =
    !!opts.providers && Object.keys(opts.providers).length > 0;
  const results: GraphE2eCaseResult[] = [];

  for (const evalCase of cases) {
    if (opts.signal?.aborted) break;
    if (evalCase.needsModelProviders && !hasModelProviders) {
      opts.onEvent?.(`- ${evalCase.id}: SKIPPED (no model providers)`);
      results.push(skippedResult(evalCase));
      continue;
    }

    opts.onEvent?.(`- ${evalCase.id}: ${evalCase.description}`);
    const result = await runCase(evalCase, opts);
    const failed = result.checks.filter((c) => !c.pass);
    opts.onEvent?.(
      `  ${result.success ? "PASS" : "FAIL"} score=${result.score.toFixed(2)} ` +
        `plan=${result.planned ? "ok" : "no"} authored=${result.authored ? "ok" : "no"} ` +
        `run=${result.executed ? "ok" : result.runFailure ?? "no"} ` +
        `goal=${result.goalAchieved ? "met" : "unmet"} ` +
        `nodes=${result.nodes} ${Math.round(result.durationMs / 1000)}s` +
        (failed.length > 0
          ? ` | failed: ${failed.map((c) => c.name).join(", ")}`
          : "")
    );
    results.push(result);
  }

  const ran = results.filter((r) => !r.skipped);
  const planned = ran.filter((r) => r.planned);
  const executed = ran.filter((r) => r.executed);
  const achieved = ran.filter((r) => r.goalAchieved);
  const authored = ran.filter((r) => r.authored);
  const graphIssues: Partial<Record<GraphIssueCategory, number>> = {};
  const runFailures: Partial<Record<RunFailureKind, number>> = {};
  const byCapability: Partial<Record<CapabilityClass, CapabilityClassSummary>> =
    {};
  for (const r of ran) {
    for (const issue of r.graphJudge?.issues ?? []) {
      graphIssues[issue] = (graphIssues[issue] ?? 0) + 1;
    }
    if (r.runFailure) {
      runFailures[r.runFailure] = (runFailures[r.runFailure] ?? 0) + 1;
    }
    const bucket = (byCapability[r.capabilityClass] ??= {
      ran: 0,
      authored: 0,
      executed: 0,
      success: 0
    });
    bucket.ran += 1;
    if (r.authored) bucket.authored += 1;
    if (r.executed) bucket.executed += 1;
    if (r.success) bucket.success += 1;
  }
  const mean = (pick: (r: GraphE2eCaseResult) => number): number =>
    ran.length > 0 ? ran.reduce((a, r) => a + pick(r), 0) / ran.length : 0;

  return {
    provider: opts.provider.provider,
    model: opts.model,
    startedAt: new Date().toISOString(),
    cases: results,
    summary: {
      total: results.length,
      skipped: results.length - ran.length,
      planned: planned.length,
      validated: ran.filter((r) => r.validated).length,
      executed: executed.length,
      goalAchieved: achieved.length,
      successRate: ran.length > 0 ? achieved.length / ran.length : 0,
      authored: authored.length,
      authoredRate: ran.length > 0 ? authored.length / ran.length : 0,
      typeClean: ran.filter((r) => r.typeClean).length,
      graphSound: ran.filter((r) => r.graphJudge?.sound === true).length,
      graphIssues,
      runFailures,
      byCapability,
      planRate: ran.length > 0 ? planned.length / ran.length : 0,
      executionRate: planned.length > 0 ? executed.length / planned.length : 0,
      meanScore: mean((r) => r.score),
      avgPlanMs: mean((r) => r.planMs),
      avgRunMs: mean((r) => r.runMs),
      totalCostUsd: ran.reduce((a, r) => a + r.costUsd, 0),
      metrics: summarizeAuthoringMetrics(results)
    }
  };
}

/** Text summary table for terminal output. */
export function formatGraphE2eReport(report: GraphE2eEvalReport): string {
  const lines: string[] = [];
  lines.push(
    `Graph e2e eval — provider=${report.provider} model=${report.model}`
  );
  lines.push("");
  const header = [
    "case".padEnd(22),
    "result".padEnd(7),
    "score".padEnd(6),
    "plan".padEnd(6),
    "auth".padEnd(6),
    "run".padEnd(9),
    "goal".padEnd(6),
    "nodes".padEnd(6),
    "time".padEnd(7),
    "cost"
  ].join("");
  lines.push(header);
  lines.push("-".repeat(header.length));
  for (const r of report.cases) {
    lines.push(
      [
        r.caseId.padEnd(22),
        (r.skipped ? "skip" : r.success ? "pass" : "FAIL").padEnd(7),
        (r.skipped ? "-" : r.score.toFixed(2)).padEnd(6),
        (r.skipped ? "-" : r.planned ? "ok" : "no").padEnd(6),
        (r.skipped ? "-" : r.authored ? "ok" : "no").padEnd(6),
        (r.skipped ? "-" : r.executed ? "ok" : r.runFailure ?? "no").padEnd(9),
        (r.skipped ? "-" : r.goalAchieved ? "met" : "unmet").padEnd(6),
        String(r.nodes).padEnd(6),
        `${Math.round(r.durationMs / 1000)}s`.padEnd(7),
        r.costUsd > 0 ? `$${r.costUsd.toFixed(4)}` : "-"
      ].join("")
    );
    for (const c of r.checks.filter((c) => !c.pass)) {
      lines.push(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
    }
    if (r.judge?.reasoning) {
      lines.push(`  judge: ${r.judge.reasoning}`);
    }
  }
  const s = report.summary;
  lines.push("");
  lines.push(
    `goal achieved ${s.goalAchieved}/${s.total - s.skipped} (${(s.successRate * 100).toFixed(0)}%)` +
      `  planned ${(s.planRate * 100).toFixed(0)}%` +
      `  ran ${(s.executionRate * 100).toFixed(0)}%` +
      `  mean score ${s.meanScore.toFixed(2)}` +
      `  avg plan ${(s.avgPlanMs / 1000).toFixed(1)}s` +
      `  avg run ${(s.avgRunMs / 1000).toFixed(1)}s` +
      (s.totalCostUsd > 0 ? `  cost $${s.totalCostUsd.toFixed(4)}` : "") +
      (s.skipped > 0 ? `  (${s.skipped} skipped)` : "")
  );
  lines.push(
    `authored ${s.authored}/${s.total - s.skipped} (${(s.authoredRate * 100).toFixed(0)}%)` +
      `  type-clean ${s.typeClean}/${s.planned}` +
      `  graph sound ${s.graphSound}/${s.planned}`
  );
  const tally = (record: Partial<Record<string, number>>): string =>
    Object.entries(record)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
      .map(([k, v]) => `${k} ${v}`)
      .join(", ") || "none";
  lines.push(`graph issues: ${tally(s.graphIssues)}`);
  lines.push(`run failures: ${tally(s.runFailures)}`);
  for (const [cls, b] of Object.entries(s.byCapability)) {
    if (!b) continue;
    lines.push(
      `  ${cls.padEnd(14)} ran ${b.ran}  authored ${b.authored}  executed ${b.executed}  success ${b.success}`
    );
  }
  lines.push(formatAuthoringMetricsLine(s.metrics));
  return lines.join("\n");
}
