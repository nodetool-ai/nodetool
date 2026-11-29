/**
 * Graph programs — evaluate an authored workflow program into GraphData.
 *
 * There is one authoring form: a program that imports node factories from
 * `@nodetool-ai/sandbox-dsl` and ends with `return workflow(...terminals)`
 * ({@link evaluateDslProgram}). It runs in the QuickJS sandbox with only that
 * pack mounted, and every node it builds remembers the line of its factory
 * call (`graph-dsl-source-lines.ts`), so an issue can name the line to fix.
 *
 * The older free-form program — `node(type, properties)`, `ref.output(slot?)`,
 * `return graph()` ({@link evaluateGraphDsl}) — is deprecated. It still
 * evaluates, so a caller holding one is not broken, but
 * {@link evaluateGraphProgram} marks the result deprecated and the caller
 * returns a warning with it.
 */

import type { GraphData, NodeDescriptor, Edge } from "@nodetool-ai/protocol";
import type { SandboxModuleCatalog } from "@nodetool-ai/runtime";
import { parseCodeBody, staticImportSpecifiers } from "@nodetool-ai/node-sdk";
import { runInSandbox } from "./js-sandbox.js";
import { GRAPH_DSL_CORE_PRELUDE } from "./graph-dsl-core.js";
import {
  DSL_NODE_LINES_GLOBAL,
  DSL_SOURCE_LINES_PRELUDE,
  dslSourceLineGlobals,
  readNodeSourceLines,
  type NodeSourceLines
} from "./graph-dsl-source-lines.js";
import { GRAPH_DSL_PACKAGE } from "./codeact/graph-dsl-package.js";
import { mountActionModules } from "./codeact/sandbox-packages.js";
import {
  actionLineOffset,
  annotateActionStack,
  reparseSyntaxError
} from "./codeact/action-stack.js";
import { isRecord, isString } from "./utils/type-guards.js";

/** Wall-clock budget for a graph program. Pure graph building is fast. */
export const GRAPH_DSL_TIMEOUT_MS = 10_000;

/**
 * Guest-side prelude defining the DSL surface: the graph DSL core
 * (`graph-dsl-core.ts` — the wiring, validation, and handle guards) plus the
 * planner's free-function
 * form. `node()` registers a node on one implicit builder and returns a ref
 * whose `.output(slot?)` produces a wiring handle; `graph()` collects the
 * result (mirroring how `workflow()` in @nodetool-ai/dsl derives edges from
 * OutputHandle inputs). All created nodes are included — an orphan node is a
 * validation finding for the planner to fix, not something to silently prune.
 */
const GRAPH_DSL_PRELUDE = `${GRAPH_DSL_CORE_PRELUDE}
const __g = __graphDslBuilder();
function node(type, properties, id) {
  return __g.node(
    type,
    properties,
    typeof id === "string" && id.length > 0 ? { id: id } : undefined
  );
}
function graph() {
  const j = __g.toJSON();
  return { __graph: true, nodes: j.nodes, edges: j.edges };
}
`;

export interface EvaluateGraphDslOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface GraphDslResult {
  graph?: GraphData;
  error?: string;
  /** The guest stack, rewound to the program's own lines. */
  stack?: string;
  logs?: string[];
  /** Factory call-site line per node id (sandbox-dsl programs only). */
  lines?: NodeSourceLines;
  /** Set when the program used the deprecated `node(type)` form. */
  deprecated?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Convert the sandbox return value into GraphData, or explain why it isn't
 * one. The prelude guarantees the shape for programs that end in
 * `return graph()`; anything else (returning a node ref, a string, nothing)
 * gets an actionable message instead of a crash downstream.
 */
function toGraphData(result: unknown) {
  const record = asRecord(result);
  if (
    !record ||
    record.__graph !== true ||
    !Array.isArray(record.nodes) ||
    !Array.isArray(record.edges)
  ) {
    return {
      error:
        "The program must end with `return graph();` — it returned something else."
    };
  }
  return graphDataFrom(record);
}

/** Copy `{nodes, edges}` arrays into GraphData, refusing malformed entries. */
function graphDataFrom(record: Record<string, unknown>): GraphDslResult {
  if (!Array.isArray(record.nodes) || !Array.isArray(record.edges)) {
    return { error: "Malformed graph: nodes and edges must be arrays." };
  }

  const nodes: NodeDescriptor[] = [];
  for (const raw of record.nodes) {
    const n = asRecord(raw);
    if (!n || !isString(n.id) || !isString(n.type)) {
      return { error: "Malformed node in graph() result." };
    }
    // The DSL pack also emits execution fields (`is_streaming_output`,
    // `dynamic_outputs`, …) the validator and the runner read; keep them.
    const { id, type, properties, ...rest } = n;
    nodes.push({
      ...(rest as Partial<NodeDescriptor>),
      id: id as string,
      type: type as string,
      name: id as string,
      properties: asRecord(properties) ?? {}
    });
  }

  const edges: Edge[] = [];
  for (const raw of record.edges) {
    const e = asRecord(raw);
    if (
      !e ||
      !isString(e.source) ||
      !isString(e.sourceHandle) ||
      !isString(e.target) ||
      !isString(e.targetHandle)
    ) {
      return { error: "Malformed edge in graph() result." };
    }
    edges.push({
      source: e.source,
      sourceHandle: e.sourceHandle,
      target: e.target,
      targetHandle: e.targetHandle
    });
  }

  return { graph: { nodes, edges } };
}

/**
 * Run a graph DSL program in the sandbox and return the graph it builds.
 * Errors (syntax, runtime, wrong return shape) come back as `error` text the
 * planner can feed to the model for the next round.
 */
export async function evaluateGraphDsl(
  code: string,
  options: EvaluateGraphDslOptions = {}
): Promise<GraphDslResult> {
  if (!code.trim()) {
    return { error: "Program is empty." };
  }

  const run = await runInSandbox({
    code: `${GRAPH_DSL_PRELUDE}\n${code}`,
    timeoutMs: options.timeoutMs ?? GRAPH_DSL_TIMEOUT_MS,
    signal: options.signal
  });

  if (!run.success) {
    return {
      error: run.error ?? "Program execution failed.",
      logs: run.logs
    };
  }

  return { ...toGraphData(run.result), logs: run.logs };
}

/** Whether a program imports the DSL pack (root or a namespace subpath). */
export function isDslPackProgram(code: string): boolean {
  const parsed = parseCodeBody(code);
  if ("error" in parsed) {
    // An unparsable program is reported by the sandbox, against the dialect
    // it was written in; an import line is enough to tell which that is.
    return new RegExp(`from\\s*["']${GRAPH_DSL_PACKAGE}(?:/|["'])`).test(code);
  }
  return staticImportSpecifiers(parsed.statements).some(
    (specifier) =>
      specifier === GRAPH_DSL_PACKAGE ||
      specifier.startsWith(`${GRAPH_DSL_PACKAGE}/`)
  );
}

export interface EvaluateDslProgramOptions extends EvaluateGraphDslOptions {
  /** Catalog serving `@nodetool-ai/sandbox-dsl`. */
  catalog: SandboxModuleCatalog | null | undefined;
}

/** The return value of a DSL program, reduced to `{nodes, edges}` or an error. */
function dslResultToGraph(result: unknown): GraphDslResult {
  const record = asRecord(result);
  if (record && Array.isArray(record.nodes)) {
    return graphDataFrom({ nodes: record.nodes, edges: record.edges ?? [] });
  }
  const nested = record ? asRecord(record.graph) : null;
  if (nested && Array.isArray(nested.nodes)) {
    return graphDataFrom({ nodes: nested.nodes, edges: nested.edges ?? [] });
  }
  return {
    error:
      "The program must end with `return workflow(...terminals);` — " +
      (result === undefined || result === null
        ? "it returned nothing."
        : "it returned something that is not a graph.")
  };
}

/**
 * Explain a guest failure that comes from running a CodeAct action here:
 * validate_workflow evaluates the program, it does not give it the action
 * globals.
 */
function evaluationHint(error: string): string {
  if (/'?\bnodetool'? is not defined/.test(error)) {
    return (
      `${error}\nvalidate_workflow only evaluates the graph program: drop ` +
      "the nodetool.* calls and end it with `return workflow(...terminals);`."
    );
  }
  if (/could not be cloned/.test(error)) {
    return (
      `${error}\nA typed workflow(schema, builder) definition is a function. ` +
      "Return its graph: `return definition.toJSON();`."
    );
  }
  return error;
}

/**
 * Run a `@nodetool-ai/sandbox-dsl` program and return the graph it builds,
 * plus the factory line of every node. The program may import only the pack:
 * it describes a graph, so it needs nothing else, and evaluating it must not
 * reach a capability.
 */
export async function evaluateDslProgram(
  code: string,
  options: EvaluateDslProgramOptions
): Promise<GraphDslResult> {
  if (!code.trim()) return { error: "Program is empty." };

  const mount = mountActionModules(code, [GRAPH_DSL_PACKAGE], options.catalog);
  if (!mount.ok) return { error: mount.error };

  const prelude = DSL_SOURCE_LINES_PRELUDE;
  const lineState: Record<string, unknown> = {};
  const run = await runInSandbox({
    code: `${prelude}\n${code}`,
    timeoutMs: options.timeoutMs ?? GRAPH_DSL_TIMEOUT_MS,
    signal: options.signal,
    modules: mount.modules,
    limits: { maxFetchCalls: 0 },
    globals: {
      ...dslSourceLineGlobals(actionLineOffset(prelude, code), code),
      [DSL_NODE_LINES_GLOBAL]: lineState
    }
  });
  const lines = readNodeSourceLines(lineState);

  if (!run.success) {
    // No CodeAct prelude runs here, so its reserved-binding checks do not apply.
    const failure: { error?: string; stack?: string } =
      reparseSyntaxError(run.error, code) ??
      (run.stack
        ? {
            error: run.error,
            stack: annotateActionStack(run.stack, prelude, code).stack
          }
        : { error: run.error });
    const result: GraphDslResult = {
      error: evaluationHint(failure.error ?? "Program execution failed."),
      lines
    };
    if (failure.stack) result.stack = failure.stack;
    if (run.logs?.length) result.logs = run.logs;
    return result;
  }

  const converted = dslResultToGraph(run.result);
  const result: GraphDslResult = { ...converted, lines };
  if (run.logs?.length) result.logs = run.logs;
  return result;
}

/**
 * Evaluate a graph program in whichever form it was written. A program that
 * imports the DSL pack takes {@link evaluateDslProgram}; anything else is the
 * deprecated `node(type)` form, evaluated as before and marked `deprecated`.
 */
export async function evaluateGraphProgram(
  code: string,
  options: EvaluateDslProgramOptions
): Promise<GraphDslResult> {
  if (isDslPackProgram(code)) return evaluateDslProgram(code, options);
  const legacyOptions: EvaluateGraphDslOptions = {};
  if (options.timeoutMs !== undefined)
    legacyOptions.timeoutMs = options.timeoutMs;
  if (options.signal !== undefined) legacyOptions.signal = options.signal;
  return { ...(await evaluateGraphDsl(code, legacyOptions)), deprecated: true };
}

/** The warning a deprecated-form result carries. */
export const LEGACY_GRAPH_PROGRAM_WARNING =
  "This program uses the deprecated node(type, properties) form. Write it " +
  `with ${GRAPH_DSL_PACKAGE} instead: import each node's factory from its ` +
  `namespace (\`import { concat } from "${GRAPH_DSL_PACKAGE}/nodetool.text"\`) ` +
  `and end with \`return workflow(...terminals);\`, imported from ` +
  `"${GRAPH_DSL_PACKAGE}". Issues then name the line of each node.`;
