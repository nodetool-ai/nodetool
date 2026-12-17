/**
 * The host-independent part of `context-control.ts`: action timeouts, the
 * `edit_context` contract, the prompt section and the meter line. The chat
 * loop in the provider guest imports this file, so it must not load
 * `@nodetool-ai/runtime`.
 */

import { isFiniteNumber, isString } from "../utils/type-guards.js";

/** Shortest action timeout the model may pick. */
export const MIN_ACTION_TIMEOUT_SECONDS = 1;
/** Longest action timeout the model may pick: one hour. */
export const MAX_ACTION_TIMEOUT_SECONDS = 3_600;

/**
 * The action timeout a call asked for through `timeout_seconds`, clamped to
 * {@link MIN_ACTION_TIMEOUT_SECONDS}..{@link MAX_ACTION_TIMEOUT_SECONDS}, in
 * milliseconds. `fallbackMs` when the call names none.
 */
export function actionTimeoutMs(
  args: Record<string, unknown> | null | undefined,
  fallbackMs: number
): number {
  const raw = args?.["timeout_seconds"];
  const seconds = isFiniteNumber(raw)
    ? raw
    : isString(raw) && raw.trim() !== "" && Number.isFinite(Number(raw))
      ? Number(raw)
      : null;
  if (seconds === null || seconds <= 0) return fallbackMs;
  const clamped = Math.min(
    MAX_ACTION_TIMEOUT_SECONDS,
    Math.max(MIN_ACTION_TIMEOUT_SECONDS, Math.round(seconds))
  );
  return clamped * 1_000;
}

export const EDIT_CONTEXT_TOOL_NAME = "edit_context";

/** Input schema for `edit_context`. Every property is required for strict schemas. */
export const EDIT_CONTEXT_INPUT_SCHEMA = {
  type: "object",
  properties: {
    remove: {
      type: "array",
      items: { type: "string" },
      description:
        "Call ids whose results to drop. The call stays, its result becomes a one-line stub."
    },
    replace: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Call id." },
          text: { type: "string", description: "New result text." }
        },
        required: ["id", "text"],
        additionalProperties: false
      },
      description: "Results to rewrite, usually to the part still needed."
    },
    summarize_through: {
      type: "string",
      description:
        'Call id. Everything after the task message up to and including that call\'s round is replaced by `summary`. "" to keep it all.'
    },
    summary: {
      type: "string",
      description:
        'What the dropped part established, in your words. "" unless summarize_through is set.'
    }
  },
  required: ["remove", "replace", "summarize_through", "summary"],
  additionalProperties: false
} as const;

export const EDIT_CONTEXT_TOOL_DESCRIPTION =
  "Edit this conversation: drop or rewrite earlier tool results by call id, " +
  "or replace everything before a call with your own summary. Applies " +
  "before the next request.";

/**
 * The prompt section on action timeouts and, where the host offers
 * `edit_context` and stamps the meter (`editing`), on both of those. A host
 * that offers neither, such as the MCP server and the CLI chat tool, gets the
 * timeout line alone.
 */
export function contextControlPromptSection(editing: boolean): string {
  const lines = [
    `- Each \`execute_code\` call sets \`timeout_seconds\` ` +
      `(${MIN_ACTION_TIMEOUT_SECONDS}-${MAX_ACTION_TIMEOUT_SECONDS}). Give a ` +
      `program that waits on a long job enough time to finish in one action ` +
      `instead of polling across actions.`
  ];
  if (editing) {
    lines.push(
      "- `edit_context` edits this conversation before the next request. " +
        "Drop or shorten tool results you no longer need by call id, or " +
        "replace everything before a call with a summary you write. A " +
        "smaller context keeps you focused and costs less.",
      "- Each tool result ends with a meter (a `meter` field in a JSON " +
        "result): its call id, the turn, the size of the last request, " +
        "tokens (cached share) and cost so far, and elapsed time."
    );
  }
  return `# Timeouts and context\n\n${lines.join("\n")}`;
}

/** What the meter reports. */
export interface MeterSnapshot {
  /** The tool call whose result carries the line. */
  callId: string;
  /** Model turns so far. */
  turn: number;
  /** Size of the last request sent. */
  contextTokens: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  elapsedMs: number;
}

function compactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function elapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1_000));
  const h = Math.floor(total / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

/**
 * One meter line, for example
 * `[meter] call toolu_1 · turn 7 · context 41k · tokens 312k in (280k cached), 9.1k out · $0.8400 · 3m12s`.
 */
export function formatMeterLine(s: MeterSnapshot): string {
  const cached =
    s.cachedTokens > 0 ? ` (${compactCount(s.cachedTokens)} cached)` : "";
  return (
    `[meter] call ${s.callId} · turn ${s.turn} · ` +
    `context ${compactCount(s.contextTokens)} · ` +
    `tokens ${compactCount(s.inputTokens)} in${cached}, ` +
    `${compactCount(s.outputTokens)} out · ` +
    `$${s.costUsd.toFixed(4)} · ${elapsed(s.elapsedMs)}`
  );
}
