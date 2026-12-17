/**
 * Source lines for graph nodes authored with `@nodetool-ai/sandbox-dsl`.
 *
 * A validation issue or a failed node names a node id such as `resize_2`. The
 * program that built it is code, and the model reading the issue fixes code,
 * so the useful pointer is the line of the factory call: "line 7: resize has
 * no image connected". The pack's `createNode` calls
 * `globalThis.__nodetoolDslNodeCreated(nodeId, nodeType)` when a host has
 * installed it; {@link DSL_SOURCE_LINES_PRELUDE} installs it and reads the call
 * site from the stack at that moment.
 *
 * Positions come from QuickJS stack frames in the guest's `user-code` module,
 * which count the prelude and the entry wrapper before the program's first
 * line. The host computes that offset (`actionLineOffset`) and passes it in as
 * {@link DSL_LINE_OFFSET_GLOBAL}; the guest subtracts it. A run without the
 * global records nothing.
 *
 * Ids restart after every `workflow()` call, so a program that builds two
 * graphs keeps the lines of the latest node with each id. An issue on the
 * second graph therefore points at the second graph's call. Nodes built
 * inside a `map`/`choose` body or a `defineWorkflow()` graph belong to a
 * nested graph with its own ids and are not recorded; the `map(...)` or
 * `choose(...)` call itself is, on the nodes it adds to the outer graph.
 */

import * as acorn from "acorn";
import { SANDBOX_CAPABILITY_RESULT_HOOK_GLOBAL } from "@nodetool-ai/protocol/guest";
import { isRecord } from "./utils/type-guards.js";

/** Guest global holding `{ [nodeId]: { line, column } }`. */
export const DSL_NODE_LINES_GLOBAL = "__dslNodeSourceLines";

/** Guest global with the number of module lines before the program's line 1. */
export const DSL_LINE_OFFSET_GLOBAL = "__dslLineOffset";

/** Guest global from {@link callStartLines}: `"line:column"` of a call's end → its first line. */
export const DSL_CALL_STARTS_GLOBAL = "__dslCallStarts";

export interface NodeSourceLine {
  line: number;
  column: number;
}

export type NodeSourceLines = Record<string, NodeSourceLine>;

/**
 * Capabilities whose results describe the graph an action is building or
 * running. Only these are annotated, so a node id that happens to match one
 * in an unrelated workflow's listing gains no line.
 */
export const LINE_ANNOTATED_CAPABILITIES = [
  "validate_workflow",
  "create_workflow",
  "update_workflow",
  "run_workflow",
  "debug_workflow",
  "resolve_workflow_escalation"
] as const;

/** Deepest nesting the annotator walks into a tool result. */
const MAX_ANNOTATE_DEPTH = 8;

/**
 * Guest code: the creation hook, plus `__dslAnnotateNodeLines(value)`, which
 * adds `line` to every object in a tool result that names a recorded node and
 * prefixes its message with `line N: `. The same walk runs host-side in
 * {@link annotateNodeLines}; keep the two in step.
 */
export const DSL_SOURCE_LINES_PRELUDE = `if (!globalThis.${DSL_NODE_LINES_GLOBAL}) globalThis.${DSL_NODE_LINES_GLOBAL} = {};
globalThis.__nodetoolDslNodeCreated = function (nodeId) {
  // Without the offset a frame position names a line of the wrapper, not of
  // the program; record nothing rather than a wrong line.
  if (typeof ${DSL_LINE_OFFSET_GLOBAL} !== "number") return;
  const offset = ${DSL_LINE_OFFSET_GLOBAL};
  const starts = typeof ${DSL_CALL_STARTS_GLOBAL} === "object" && ${DSL_CALL_STARTS_GLOBAL} ? ${DSL_CALL_STARTS_GLOBAL} : {};
  const stack = String(new Error().stack || "");
  // A map/choose body or a defineWorkflow() graph is built in its own scope,
  // where ids restart and name nodes of a nested graph. Recording them would
  // overwrite the top-level node with the same id.
  if (/\\bat withBuildScope \\(/.test(stack)) return;
  const frames = stack.split("\\n");
  // Frame 0 is this hook (user-code), then the pack's own frames, then the
  // program's call site: the first user-code frame after leaving user-code.
  let left = false;
  for (const frame of frames) {
    const match = /user-code:(\\d+):(\\d+)\\)?\\s*$/.exec(frame);
    if (!match) { if (frame.trim()) left = true; continue; }
    if (!left) continue;
    const reported = Number(match[1]) - offset;
    if (reported < 1) continue;
    // QuickJS reports a call at its closing parenthesis; a call written over
    // several lines is reported on its last one. Name the line it starts on.
    const start = starts[reported + ":" + match[2]];
    const line = typeof start === "number" ? start : reported;
    globalThis.${DSL_NODE_LINES_GLOBAL}[nodeId] = { line: line, column: Number(match[2]) };
    return;
  }
};
function __dslAnnotateNodeLines(value) {
  const lines = globalThis.${DSL_NODE_LINES_GLOBAL};
  if (!lines || Object.keys(lines).length === 0) return value;
  const seen = [];
  const visit = (v, depth) => {
    if (v === null || typeof v !== "object" || depth > ${MAX_ANNOTATE_DEPTH} || seen.indexOf(v) !== -1) return;
    seen.push(v);
    if (Array.isArray(v)) { for (const item of v) visit(item, depth + 1); return; }
    const id = typeof v.nodeId === "string" ? v.nodeId : typeof v.node_id === "string" ? v.node_id : undefined;
    const at = id !== undefined ? lines[id] : undefined;
    if (at && typeof v.line !== "number" && !Object.isFrozen(v)) {
      v.line = at.line;
      for (const key of ["message", "error", "content"]) {
        if (typeof v[key] === "string") {
          if (v[key].indexOf("line " + at.line + ":") !== 0) v[key] = "line " + at.line + ": " + v[key];
          break;
        }
      }
    }
    for (const key of Object.keys(v)) visit(v[key], depth + 1);
  };
  visit(value, 0);
  return value;
}
// The same annotation for a verb imported from
// @nodetool-ai/sandbox-nodetool/workflows instead of called on nodetool.*.
globalThis.${SANDBOX_CAPABILITY_RESULT_HOOK_GLOBAL} = function (result, moduleKey, exportName) {
  return ${JSON.stringify(LINE_ANNOTATED_CAPABILITIES)}.indexOf(exportName) !== -1
    ? __dslAnnotateNodeLines(result)
    : result;
};
`;

/**
 * For every call expression in `code` that spans several lines, map the
 * position QuickJS reports for it (at its closing parenthesis, as
 * `"line:column"`) to the line the call starts on. Code that
 * does not parse maps nothing; the sandbox reports its syntax error.
 */
export function callStartLines(code: string): Record<string, number> {
  const starts: Record<string, number> = {};
  let program: acorn.Program;
  try {
    program = acorn.parse(code, {
      ecmaVersion: "latest",
      sourceType: "module",
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      locations: true
    });
  } catch {
    return starts;
  }
  const spans: acorn.SourceLocation[] = [];
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const record = node as { type?: unknown; loc?: acorn.SourceLocation };
    if (typeof record.type !== "string") return;
    if (record.type === "CallExpression" && record.loc) {
      if (record.loc.end.line > record.loc.start.line) spans.push(record.loc);
    }
    for (const [key, child] of Object.entries(record)) {
      if (key !== "loc") visit(child);
    }
  };
  visit(program);
  // QuickJS reports the column of the closing parenthesis, or one past it
  // when the parenthesis opens its line. Register the looser key first so a
  // neighbouring call's exact key wins a collision.
  for (const { start, end } of spans) {
    starts[`${end.line}:${end.column}`] = start.line;
  }
  for (const { start, end } of spans) {
    if (end.column > 0) starts[`${end.line}:${end.column - 1}`] = start.line;
  }
  return starts;
}

/** Read the recorded lines out of a synced guest global, dropping malformed entries. */
export function readNodeSourceLines(value: unknown): NodeSourceLines {
  const lines: NodeSourceLines = {};
  if (!isRecord(value)) return lines;
  for (const [id, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    const { line, column } = entry as { line?: unknown; column?: unknown };
    if (typeof line === "number" && Number.isInteger(line) && line >= 1) {
      lines[id] = { line, column: typeof column === "number" ? column : 0 };
    }
  }
  return lines;
}

/**
 * Host-side twin of the guest `__dslAnnotateNodeLines`: mutate `value` so
 * every object naming a recorded node carries `line` and a `line N: ` message
 * prefix. Returns `value`.
 */
export function annotateNodeLines<T>(value: T, lines: NodeSourceLines): T {
  if (Object.keys(lines).length === 0) return value;
  const seen = new Set<object>();
  const visit = (v: unknown, depth: number): void => {
    if (v === null || typeof v !== "object" || depth > MAX_ANNOTATE_DEPTH) {
      return;
    }
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1);
      return;
    }
    const record = v as Record<string, unknown>;
    const id =
      typeof record.nodeId === "string"
        ? record.nodeId
        : typeof record.node_id === "string"
          ? record.node_id
          : undefined;
    const at = id !== undefined ? lines[id] : undefined;
    if (at && typeof record.line !== "number" && !Object.isFrozen(record)) {
      record.line = at.line;
      for (const key of ["message", "error", "content"]) {
        const text = record[key];
        if (typeof text === "string") {
          const prefix = `line ${at.line}: `;
          if (!text.startsWith(prefix)) record[key] = prefix + text;
          break;
        }
      }
    }
    for (const key of Object.keys(record)) visit(record[key], depth + 1);
  };
  visit(value, 0);
  return value;
}

/**
 * The guest globals one run needs for line recording. `lineOffset` is
 * `actionLineOffset(prelude, code)` for the prelude the program runs behind.
 */
export function dslSourceLineGlobals(
  lineOffset: number,
  code: string
): Record<string, unknown> {
  return {
    [DSL_LINE_OFFSET_GLOBAL]: lineOffset,
    [DSL_CALL_STARTS_GLOBAL]: code.includes("sandbox-dsl")
      ? callStartLines(code)
      : {}
  };
}
