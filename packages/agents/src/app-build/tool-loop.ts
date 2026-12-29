/**
 * The generic provider-driving tool loop.
 *
 * A model is handed a set of {@link HeadlessTool}s and an objective, each tool
 * it calls runs against whatever in-memory surface the tools close over, and
 * the result is fed back — until the model stops calling tools or the turn cap
 * trips. Every call is recorded, so the caller can score the transcript
 * (`runToolLoopEval`) or read the surface's final state (the app-build Author
 * stage).
 *
 * The loop knows nothing about scoring, expectations, or app documents: it
 * dispatches tools, counts calls, and reports what happened.
 */

import type {
  BaseProvider,
  Message,
  ProviderStop,
  TurnBudget
} from "@nodetool-ai/runtime";
import {
  isProviderMessageEvent,
  isProviderStop,
  zodToJsonSchema
} from "@nodetool-ai/runtime";
import type { HeadlessTool } from "../evals/tool-loop-bridge.js";
import { isString } from "../utils/type-guards.js";

/** Turn cap when the caller names none. */
export const DEFAULT_MAX_ITERATIONS = 12;

/** One tool call the model made, with its result and whether it errored. */
/**
 * True for a tool result that reports a failure: an `error` field, or
 * `ok: false` (a tool that answers a call it could not do without throwing).
 * The no-error check lets a later success clear an error, so a failure must
 * never count as that success.
 */
export function isFailedToolResult(result: unknown): boolean {
  if (typeof result !== "object" || result === null) return false;
  const { error, ok } = result as { error?: unknown; ok?: unknown };
  return (error !== undefined && error !== null) || ok === false;
}

export interface ToolLoopCallRecord {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  /** 0-based position in the run, so a transcript reader can order calls. */
  index: number;
  /** Wall clock the tool itself took, in ms. */
  durationMs: number;
}

export interface RunToolLoopOptions {
  provider: BaseProvider;
  model: string;
  tools: HeadlessTool[];
  systemPrompt: string;
  userPrompt: string;
  /** Turn cap — max tool-calling rounds. Defaults to {@link DEFAULT_MAX_ITERATIONS}. */
  maxIterations?: number;
  signal?: AbortSignal;
  /**
   * Spend admission, consulted before every model turn. A refusal ends the
   * loop without making the call, so the caller sees a short transcript rather
   * than an overrun.
   */
  turnBudget?: TurnBudget;
  /** Called after each tool call resolves, for progress display. */
  onToolCall?: (record: ToolLoopCallRecord) => void;
  /**
   * Stop the loop as soon as this returns true for a completed call — how a
   * termination tool (`ui_app_finish`) ends the run without waiting for the
   * model to fall silent.
   */
  stopOn?: (record: ToolLoopCallRecord) => boolean;
}

/** Terminal reason why {@link runToolLoop} ended. */
export type ToolLoopOutcome =
  | "completed"
  | "stopped_on_tool"
  | "iterations"
  | "budget"
  | "deadline"
  | "aborted"
  | "error";

export interface ToolLoopRun {
  /** Every tool call in order. */
  calls: ToolLoopCallRecord[];
  /**
   * The whole conversation: the system prompt and opening user message the
   * loop was given, then every message the provider finalized — assistant
   * turns (including the text the model wrote between calls) and tool results.
   *
   * `generateLoop` emits a `ProviderMessageEvent` per finalized message and
   * this loop used to drop them on the floor, which left every caller able to
   * see *which* tools ran but never what the model was told or what it said
   * about them. Scoring never needed that; diagnosing a bad run is impossible
   * without it.
   */
  transcript: Message[];
  /** Call counts by tool name. */
  countsByName: Record<string, number>;
  totalCalls: number;
  durationMs: number;
  costUsd: number;
  /** The loop ran to a natural stop or intentional `stopOn` without error or limit exhaustion. */
  completed: boolean;
  /** Why the loop ended. */
  outcome: ToolLoopOutcome;
  /** Provider stop reason when the loop ended on a `ProviderStop` or external abort. */
  stopReason?: ProviderStop["reason"];
  /** Human-readable detail from the `ProviderStop` or external abort. */
  stopDetail?: string;
  /** Message of the provider error or stop condition that ended the loop, when one did. */
  error?: string;
}

/**
 * Drive `provider.generateLoop` over `tools` until the model stops or the turn
 * cap trips. A provider failure is captured, not thrown: the caller still gets
 * the calls made up to that point.
 */
export async function runToolLoop(
  opts: RunToolLoopOptions
): Promise<ToolLoopRun> {
  const countsByName: Record<string, number> = {};
  const calls: ToolLoopCallRecord[] = [];
  const costBefore = opts.provider.getTotalCost();
  const startedAt = Date.now();
  const stop = new AbortController();
  let stoppedOnTool = false;
  const signals = [opts.signal, stop.signal].filter(
    (s): s is AbortSignal => s !== undefined
  );
  const signal =
    signals.length > 1 ? AbortSignal.any(signals) : (signals[0] ?? undefined);

  // Provider tools carry a self-contained `execute`, so `generateLoop`
  // dispatches directly to the surface and feeds the stringified result back to
  // the model — exactly how the graph planner drives its tools.
  const providerTools = opts.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: zodToJsonSchema(tool.parameters),
    execute: async (args: Record<string, unknown>): Promise<string> => {
      countsByName[tool.name] = (countsByName[tool.name] ?? 0) + 1;
      const calledAt = Date.now();
      let result: unknown;
      let isError = false;
      try {
        result = await tool.execute(args ?? {});
        isError = isFailedToolResult(result);
      } catch (e) {
        isError = true;
        result = { error: e instanceof Error ? e.message : String(e) };
      }
      const record: ToolLoopCallRecord = {
        name: tool.name,
        args: args ?? {},
        result,
        isError,
        index: calls.length,
        durationMs: Date.now() - calledAt
      };
      calls.push(record);
      opts.onToolCall?.(record);
      if (opts.stopOn?.(record)) {
        stoppedOnTool = true;
        stop.abort();
      }
      return isString(result) ? result : JSON.stringify(result);
    }
  }));

  const messages: Message[] = [
    { role: "system", content: opts.systemPrompt },
    { role: "user", content: opts.userPrompt }
  ];
  // Seeded with the prompt pair `generateLoop` never re-emits, then appended to
  // from the stream below.
  const transcript: Message[] = [...messages];

  let error: string | undefined;
  let abortReasonDetail: string | undefined;
  let providerStop: ProviderStop | null = null;
  const isExternalAbortError = (caught: unknown): boolean => {
    const ext = opts.signal;
    if (!ext?.aborted) return false;
    if (ext.reason !== undefined && caught === ext.reason) return true;
    if (caught instanceof Error) {
      if (caught.name === "AbortError" || caught.name === "APIUserAbortError") {
        return true;
      }
      if (ext.reason instanceof Error && caught.message === ext.reason.message) {
        return true;
      }
      if (/\babort(?:ed)?\b/i.test(caught.message)) return true;
    }
    return false;
  };
  try {
    const loopArgs: Parameters<BaseProvider["generateLoop"]>[0] = {
      messages,
      model: opts.model,
      tools: providerTools,
      // Tools mutate shared state and read it back, so calls must be serialized.
      sequentialTools: true,
      maxIterations: opts.maxIterations ?? DEFAULT_MAX_ITERATIONS,
      signal
    };
    if (opts.turnBudget) loopArgs.turnBudget = opts.turnBudget;
    const stream = opts.provider.generateLoop(loopArgs);
    // Tool execution and result feedback happen inside `generateLoop`; what we
    // take off the stream is the transcript. Every finalized message arrives as
    // a `ProviderMessageEvent`, so the assistant's own words survive the run.
    for await (const item of stream) {
      if (isProviderStop(item)) {
        providerStop = item;
      } else if (isProviderMessageEvent(item)) {
        transcript.push(item.message);
      }
      if (signal?.aborted) break;
    }
  } catch (e) {
    // A loop the caller stopped on purpose is a normal end, not a failure.
    if (stop.signal.aborted) {
      // Intentional stopOn termination.
    } else if (isExternalAbortError(e)) {
      abortReasonDetail = e instanceof Error ? e.message : String(e);
    } else {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  let outcome: ToolLoopOutcome;
  let stopReason: ProviderStop["reason"] | undefined;
  let stopDetail: string | undefined;
  if (error !== undefined) {
    outcome = "error";
  } else if (stoppedOnTool) {
    outcome = "stopped_on_tool";
  } else if (opts.signal?.aborted) {
    outcome = "aborted";
    stopReason = providerStop?.reason ?? "aborted";
    stopDetail =
      providerStop?.detail ||
      abortReasonDetail ||
      (opts.signal.reason instanceof Error
        ? opts.signal.reason.message
        : typeof opts.signal.reason === "string" && opts.signal.reason
          ? opts.signal.reason
          : "the run was aborted");
    error = stopDetail;
  } else if (providerStop !== null) {
    outcome = providerStop.reason;
    stopReason = providerStop.reason;
    stopDetail = providerStop.detail;
    error =
      providerStop.detail || `stopped due to ${providerStop.reason}`;
  } else {
    outcome = "completed";
  }

  const completed =
    outcome === "completed" || outcome === "stopped_on_tool";

  return {
    calls,
    transcript,
    countsByName,
    totalCalls: calls.length,
    durationMs: Date.now() - startedAt,
    costUsd: opts.provider.getTotalCost() - costBefore,
    completed,
    outcome,
    ...(stopReason !== undefined && { stopReason }),
    ...(stopDetail !== undefined && { stopDetail }),
    error
  };
}
