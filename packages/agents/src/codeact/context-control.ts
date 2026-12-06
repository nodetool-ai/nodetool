/**
 * What a CodeAct model controls about its own run, after Microsoft Research's
 * FreeHand harness (https://microsoft.github.io/FreeHand/): the timeout of
 * each action, an `edit_context` tool that drops, rewrites or summarizes
 * earlier tool results, and a meter line before every request that shows the
 * context size, tokens, cost and elapsed time.
 *
 * The step executor and the chat turn both use it. Edits apply through the
 * provider loop's `rewriteMessages` hook, so they change what is sent and
 * nothing that was stored. A provider that keeps the conversation on its
 * backend (Claude Agent SDK, OpenAI Responses) does not run that hook, so
 * there the edits and the meter do nothing.
 */

import {
  estimatePromptTokens,
  type BaseProvider,
  type Message,
  type MessageContent,
  type ProviderToolResult
} from "@nodetool-ai/runtime";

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

const REMOVED_STUB = "[result removed by edit_context]";

/**
 * The provider's running usage and cost. Test doubles and wrapped providers do
 * not always carry the counters, and a missing one reads as zero rather than
 * failing the loop.
 */
function usageOf(provider: BaseProvider): {
  input: number;
  cached: number;
  output: number;
  cost: number;
} {
  const totals = (provider as Partial<BaseProvider>).usageTotals;
  const cost =
    typeof provider.getTotalCost === "function" ? provider.getTotalCost() : 0;
  return {
    input: totals?.inputTokens ?? 0,
    cached: totals?.cachedTokens ?? 0,
    output: totals?.outputTokens ?? 0,
    cost: Number.isFinite(cost) ? cost : 0
  };
}

interface PendingEdit {
  remove: string[];
  replace: Array<{ id: string; text: string }>;
  summarizeThrough: string;
  summary: string;
}

function appendText(
  content: string | MessageContent[],
  line: string
): string | MessageContent[] {
  if (isString(content)) return content ? `${content}\n${line}` : line;
  return [...content, { type: "text", text: line } as MessageContent];
}

/**
 * A tool result with the meter added. A JSON object result (the CodeAct
 * observation envelope, most tool results) gets it as a trailing `meter`
 * field, so it still parses. Other text gets it as a last line or a last
 * text block.
 */
function withMeter(
  content: string | MessageContent[],
  line: string
): string | MessageContent[] {
  if (isString(content) && content.trimStart().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(content);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return JSON.stringify({ ...(parsed as Record<string, unknown>), meter: line });
      }
    } catch {
      // Not JSON after all: it takes the meter as a line below.
    }
  }
  // A result carrying pixels is split by the provider loop into a tool
  // message and an image message, and the chat stores and replays that pair
  // in a fixed shape. A meter block would change the replay and break the
  // provider's cached prefix, so such a result goes unmetered.
  if (!isString(content) && content.some((block) => block.type !== "text")) {
    return content;
  }
  return appendText(content, line);
}

/**
 * The model-edited context of one provider loop: queues `edit_context`
 * calls and applies them before the next request, and stamps the meter on
 * each tool result.
 *
 * Owns no transcript. {@link rewrite} is handed the loop's messages before
 * each request and answers the list to send, which the loop then carries
 * forward, so an edit holds for the rest of the loop. The meter goes on the
 * result itself ({@link stamp}), so the stored transcript carries it and the
 * next turn's request still starts with the bytes the provider cached.
 */
export class ContextEditor {
  private readonly provider: BaseProvider;
  private readonly startedAt: number;
  private readonly now: () => number;
  private readonly atStart: ReturnType<typeof usageOf>;
  private pending: PendingEdit[] = [];
  private turn = 0;
  private lastRequestTokens = 0;

  constructor(opts: { provider: BaseProvider; now?: () => number }) {
    this.provider = opts.provider;
    this.now = opts.now ?? Date.now;
    this.startedAt = this.now();
    this.atStart = usageOf(this.provider);
  }

  /**
   * Validate and queue one `edit_context` call. Answers the tool result. An
   * id the transcript does not hold is reported when the edit is applied,
   * above the meter line of the next request.
   */
  queue(args: Record<string, unknown> | null | undefined): string {
    const remove = Array.isArray(args?.["remove"])
      ? (args["remove"] as unknown[]).filter(isString)
      : [];
    const replace = Array.isArray(args?.["replace"])
      ? (args["replace"] as unknown[]).flatMap((entry) => {
          if (typeof entry !== "object" || entry === null) return [];
          const rec = entry as Record<string, unknown>;
          return isString(rec["id"]) && isString(rec["text"])
            ? [{ id: rec["id"], text: rec["text"] }]
            : [];
        })
      : [];
    const summarizeThrough = isString(args?.["summarize_through"])
      ? args["summarize_through"].trim()
      : "";
    const summary = isString(args?.["summary"]) ? args["summary"].trim() : "";
    if (summarizeThrough && !summary) {
      return "edit_context: summarize_through needs a non-empty summary. Nothing changed.";
    }
    if (remove.length === 0 && replace.length === 0 && !summarizeThrough) {
      return "edit_context: nothing to do.";
    }
    this.pending.push({ remove, replace, summarizeThrough, summary });
    const parts: string[] = [];
    if (remove.length > 0) parts.push(`remove ${remove.length}`);
    if (replace.length > 0) parts.push(`rewrite ${replace.length}`);
    if (summarizeThrough) parts.push(`summarize through ${summarizeThrough}`);
    return `edit_context queued (${parts.join(", ")}); applies before the next request.`;
  }

  /**
   * The messages to send next, with the queued edits applied. Answers
   * `undefined` when there was nothing to apply. An edit naming an id the
   * transcript does not hold adds a note to the newest tool result.
   */
  rewrite(messages: readonly Message[]): Message[] | undefined {
    this.turn++;
    if (this.pending.length === 0) {
      this.lastRequestTokens = estimatePromptTokens(messages);
      return undefined;
    }
    let out = [...messages];
    const notes: string[] = [];
    for (const edit of this.pending) {
      out = applyEdit(out, edit, notes);
    }
    this.pending = [];
    const last = out[out.length - 1];
    if (notes.length > 0 && last?.role === "tool") {
      const content = last.content ?? "";
      out[out.length - 1] = {
        ...last,
        content: appendText(content, notes.join("\n"))
      };
    }
    this.lastRequestTokens = estimatePromptTokens(out);
    return out;
  }

  /** `result` with the meter line for `callId` appended. */
  stamp<T extends ProviderToolResult>(result: T, callId: string): T {
    const usage = usageOf(this.provider);
    const line = formatMeterLine({
      callId,
      turn: this.turn,
      contextTokens: Math.max(
        this.lastRequestTokens,
        (this.provider as Partial<BaseProvider>).lastCallTokens ?? 0
      ),
      inputTokens: usage.input - this.atStart.input,
      cachedTokens: usage.cached - this.atStart.cached,
      outputTokens: usage.output - this.atStart.output,
      costUsd: usage.cost - this.atStart.cost,
      elapsedMs: this.now() - this.startedAt
    });
    // Checked by shape: the native guest bundle has no runtime helper for it.
    if (typeof result === "object" && !Array.isArray(result)) {
      const error: ProviderToolResult = {
        content: withMeter(result.content, line),
        isError: true
      };
      return error as T;
    }
    return withMeter(result as string | MessageContent[], line) as T;
  }
}

/** Index of the tool message answering `callId`, or -1. */
function toolResultIndex(messages: readonly Message[], callId: string): number {
  return messages.findIndex(
    (m) => m.role === "tool" && m.toolCallId === callId
  );
}

function applyEdit(
  messages: Message[],
  edit: PendingEdit,
  notes: string[]
): Message[] {
  let out = messages;
  const rewriteResult = (id: string, text: string): void => {
    const i = toolResultIndex(out, id);
    if (i < 0) {
      notes.push(`[edit_context] no result with call id ${id}; skipped.`);
      return;
    }
    out[i] = { ...out[i], content: text };
  };
  for (const id of edit.remove) rewriteResult(id, REMOVED_STUB);
  for (const { id, text } of edit.replace) rewriteResult(id, text);

  if (edit.summarizeThrough) {
    const at = toolResultIndex(out, edit.summarizeThrough);
    if (at < 0) {
      notes.push(
        `[edit_context] no result with call id ${edit.summarizeThrough}; summary not applied.`
      );
      return out;
    }
    // The cut ends after the whole round: every result answering the
    // assistant turn that made the call, so no tool call is left without its
    // result and no result without its call.
    let end = at;
    while (end + 1 < out.length && out[end + 1].role === "tool") end++;
    // Keep the system prompt and the task message, the first user message.
    const firstUser = out.findIndex((m) => m.role === "user");
    const keepHead = firstUser >= 0 && firstUser < at ? firstUser + 1 : 0;
    const summaryMessage: Message = {
      role: "user",
      content: `[Context summary you wrote with edit_context]\n${edit.summary}`
    };
    out = [...out.slice(0, keepHead), summaryMessage, ...out.slice(end + 1)];
  }
  return out;
}
