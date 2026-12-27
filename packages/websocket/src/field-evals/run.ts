/**
 * Runners for the field-failure evals (see `types.ts`).
 *
 * Every phase is a real product chat turn through {@link runChatJob}. Seed and
 * grade phases use a {@link ScriptedProvider} that submits fixed
 * `execute_code` actions, so they reach the world the same way the model
 * does: through the prelude and the capability modules, as the same user.
 */
import type { ErasedJob } from "@nodetool-ai/agents";
import { listCapabilitySpecs } from "@nodetool-ai/agents";
import {
  ScriptedProvider,
  type BaseProvider,
  type Message,
  type ScriptFn
} from "@nodetool-ai/runtime";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import { runChatJob } from "../chat-jtbd.js";
import { bootstrapNodeRegistry } from "../node-registry-setup.js";
import type {
  ActionResult,
  FailureCode,
  FieldCase,
  FrictionCounts,
  LiveReport,
  ReplayReport
} from "./types.js";

/** The user every phase of a case runs as, so seeded state is visible. */
export const FIELD_EVAL_USER_ID = "1";

const SCRIPTED_MODEL = "scripted";

let serverToolNames: ReadonlySet<string> | undefined;

function capabilityNames(): ReadonlySet<string> {
  serverToolNames ??= new Set(listCapabilitySpecs().map((spec) => spec.name));
  return serverToolNames;
}

let registry: Promise<NodeRegistry> | undefined;

/** The built-in node types, as a server has them, without user packs. */
function nodeRegistry(): Promise<NodeRegistry> {
  registry ??= bootstrapNodeRegistry({ loadPacks: false });
  return registry;
}

/** A job with no browser tools: the case's world lives on the server. */
function serverJob(id: string, objective: string): ErasedJob {
  return {
    id,
    statement: objective,
    surfaces: [],
    difficulty: "standard",
    objective,
    outcomes: [],
    start: async () => ({
      tools: [],
      grade: () => [],
      userId: FIELD_EVAL_USER_ID
    })
  } as unknown as ErasedJob;
}

/** Parse an `execute_code` tool message into its guest contract fields. */
export function parseActionResult(raw: string): ActionResult {
  let value: unknown = raw;
  // The session may hand the result back JSON-encoded more than once.
  for (let i = 0; i < 3 && typeof value === "string"; i++) {
    try {
      value = JSON.parse(value);
    } catch {
      break;
    }
  }
  if (value === null || typeof value !== "object") {
    return { ok: false, error: String(raw), raw };
  }
  const record = value as Record<string, unknown>;
  const result: ActionResult = { ok: record.ok === true, raw };
  if ("result" in record) result.result = record.result;
  if (typeof record.error === "string") result.error = record.error;
  return result;
}

/** Replace `{{name}}` with the case variable of that name. */
export function substitute(code: string, vars: Readonly<Record<string, unknown>>): string {
  return code.replace(/\{\{\s*([A-Za-z_][\w]*)\s*\}\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match
  );
}

function lastToolContent(messages: readonly Message[]): string {
  const tool = [...messages].reverse().find((m) => m.role === "tool");
  const content = tool?.content;
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

/**
 * Run fixed code actions, one per round, in one chat turn. Each entry is a
 * function of the results so far, so it can read what an earlier action
 * returned.
 */
export async function runScriptedActions(
  label: string,
  actions: ReadonlyArray<(previous: readonly ActionResult[]) => string>,
  timeoutMs = 120_000
): Promise<{ results: ActionResult[]; error?: string }> {
  const results: ActionResult[] = [];
  const scripts: ScriptFn[] = actions.map((code, index) => (messages: Message[]) => {
    if (index > 0) results.push(parseActionResult(lastToolContent(messages)));
    return [
      {
        type: "tool_call" as const,
        name: "execute_code",
        args: { title: `${label} ${index + 1}`, code: code(results) }
      }
    ];
  });
  scripts.push((messages: Message[]) => {
    if (actions.length > 0) results.push(parseActionResult(lastToolContent(messages)));
    return [{ type: "chunk" as const, content: "Done.", done: true }];
  });
  const provider = new ScriptedProvider(scripts);
  const report = await runChatJob(serverJob(label, label), {
    provider,
    model: SCRIPTED_MODEL,
    serverToolNames: capabilityNames(),
    nodeRegistry: await nodeRegistry(),
    timeoutMs
  });
  return report.error === undefined ? { results } : { results, error: report.error };
}

/** Run a case's seed actions and collect the variables they return. */
async function seedCase(fieldCase: FieldCase): Promise<Record<string, unknown>> {
  const vars: Record<string, unknown> = {};
  const seeds = fieldCase.seed ?? [];
  if (seeds.length === 0) return vars;
  let settled = 0;
  const { results, error } = await runScriptedActions(
    `seed-${fieldCase.id}`,
    seeds.map((seed) => (previous) => {
      // Merge what the earlier seeds returned before building this one.
      for (; settled < previous.length; settled++) mergeVars(vars, previous[settled]);
      return substitute(seed.code, vars);
    })
  );
  if (error !== undefined) throw new Error(`seed turn failed: ${error}`);
  for (const [index, result] of results.entries()) {
    if (!result.ok) {
      throw new Error(`seed "${seeds[index]?.describe}" failed: ${result.error ?? result.raw}`);
    }
  }
  for (; settled < results.length; settled++) mergeVars(vars, results[settled]);
  return vars;
}

function mergeVars(vars: Record<string, unknown>, result: ActionResult | undefined): void {
  const value = result?.result;
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    Object.assign(vars, value);
  }
}

/** Replay one case's recorded action through today's harness. */
export async function runReplayCase(fieldCase: FieldCase): Promise<ReplayReport> {
  const started = Date.now();
  const base = { caseId: fieldCase.id, failure: fieldCase.failure };
  const spec = fieldCase.replay;
  if (spec === undefined) {
    return { ...base, verdict: "error", score: 0, error: "case has no replay", durationMs: 0 };
  }
  try {
    const vars = await seedCase(fieldCase);
    const { results, error } = await runScriptedActions(`replay-${fieldCase.id}`, [
      () => substitute(spec.code, vars)
    ]);
    const result = results[0];
    if (result === undefined) {
      return { ...base, verdict: "error", score: 0, error: error ?? "no action result", durationMs: Date.now() - started };
    }
    const passes = spec.passes ?? ((r: ActionResult) => r.ok);
    if (passes(result)) {
      return { ...base, verdict: "pass", score: 1, durationMs: Date.now() - started };
    }
    const text = result.error ?? result.raw;
    const guided = spec.guide !== undefined && spec.guide.test(text);
    return {
      ...base,
      verdict: guided ? "guided" : "fail",
      score: guided ? 0.5 : 0,
      error: text,
      durationMs: Date.now() - started
    };
  } catch (err) {
    return {
      ...base,
      verdict: "error",
      score: 0,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - started
    };
  }
}

/** Which recurring failure a failed action's error belongs to. */
export function classifyActionError(error: string): FailureCode | "other" {
  if (/redefinition of|redeclaration of|is a binding the action prelude declares/.test(error)) {
    return "F4";
  }
  if (/import\(\)|dynamic import|ReferenceError: 'require'/.test(error)) return "F8";
  if (
    /The action imports|Could not find export|is not in this toolbelt|is not defined in this action|ReferenceError: '?[\w.]+'? is not defined/.test(
      error
    )
  ) {
    return "F1";
  }
  if (
    /missing required argument|takes one arguments object|ops\[\d+\] names|unrecognized_keys|Unrecognized key|must be one of|is required \(use|Invalid input|Expected (object|array|string|number)/.test(
      error
    )
  ) {
    return "F2";
  }
  if (/not a function|cannot read propert(y|ies)|is not iterable|undefined is not an object/i.test(error)) {
    return "F3";
  }
  if (/set_timeline_document|The document has \d+ errors/.test(error)) return "F7";
  if (/storyboard|still model|nothing to assemble/i.test(error)) return "F6";
  return "other";
}

/** A check that throws on an unexpected state has not passed. */
function safeTest(test: (state: unknown) => boolean, state: unknown): boolean {
  try {
    return test(state);
  } catch {
    return false;
  }
}

/** Run one case's prompt through a real model, then grade the world. */
export async function runLiveCase(
  fieldCase: FieldCase,
  provider: BaseProvider,
  model: string
): Promise<LiveReport> {
  const started = Date.now();
  const spec = fieldCase.live;
  const base: LiveReport = {
    caseId: fieldCase.id,
    failure: fieldCase.failure,
    provider: provider.provider,
    model,
    completed: false,
    checks: [],
    score: 0,
    actions: 0,
    failedActions: 0,
    friction: {},
    errors: [],
    reply: "",
    durationMs: 0
  };
  if (spec === undefined) return { ...base, error: "case has no live spec" };
  try {
    const vars = await seedCase(fieldCase);
    const results: ActionResult[] = [];
    const report = await runChatJob(serverJob(`live-${fieldCase.id}`, substitute(spec.prompt, vars)), {
      provider,
      model,
      serverToolNames: capabilityNames(),
      nodeRegistry: await nodeRegistry(),
      timeoutMs: spec.timeoutMs ?? 15 * 60_000,
      onFrame: (frame) => {
        if (frame.type !== "message" || frame.role !== "tool") return;
        if (frame.name !== undefined && frame.name !== "execute_code") return;
        if (typeof frame.content === "string") results.push(parseActionResult(frame.content));
      }
    });
    const friction: FrictionCounts = {};
    const errors: string[] = [];
    for (const result of results) {
      if (result.ok) continue;
      const text = result.error ?? result.raw;
      const code = classifyActionError(text);
      friction[code] = (friction[code] ?? 0) + 1;
      errors.push(text.slice(0, 600));
    }
    const graded = await runScriptedActions(
      `grade-${fieldCase.id}`,
      spec.checks.map((check) => () => substitute(check.read, vars))
    );
    const checks = spec.checks.map((check, index) => {
      const state = graded.results[index];
      if (state === undefined || !state.ok) {
        return {
          name: check.name,
          describe: check.describe,
          passed: false,
          error: state?.error ?? graded.error ?? "grade action did not run"
        };
      }
      return {
        name: check.name,
        describe: check.describe,
        passed: safeTest(check.test, state.result)
      };
    });
    const passedCount = checks.filter((c) => c.passed).length;
    const result: LiveReport = {
      ...base,
      completed: report.completed,
      checks,
      score: checks.length === 0 ? 0 : passedCount / checks.length,
      actions: results.length,
      failedActions: results.filter((r) => !r.ok).length,
      friction,
      errors,
      reply: report.reply,
      durationMs: Date.now() - started
    };
    if (report.error !== undefined) result.error = report.error;
    return result;
  } catch (err) {
    return {
      ...base,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - started
    };
  }
}
