/**
 * The `threads` capability module — the chat history, read-only.
 *
 * Every other surface an agent can inspect headlessly (workflows, jobs,
 * scripts, timelines, sketches) had a capability; the conversations themselves
 * had none, so "what did we say last time" was unanswerable without opening the
 * database by hand. These three read `Thread` and `Message` from
 * `@nodetool-ai/models` in-process — no server, no HTTP.
 *
 * Read-only on purpose. Chat history is written by the runners that own a turn
 * (the websocket chat runner, the CLI turn); a tool that let an agent rewrite
 * what was said would make the transcript untrustworthy as evidence.
 *
 * Ownership is the same rule the REST routes apply: a thread or message
 * belonging to someone else reads as missing rather than as forbidden.
 */

import type { ProcessingContext } from "@nodetool-ai/runtime";
import type {
  MessageRow,
  ThreadRow
} from "@nodetool-ai/protocol/api-schemas/host.js";
import type {
  CapabilityExport,
  CapabilityModule,
  CapabilityRun
} from "./types.js";
import {
  requireCapabilityMethod,
  resolveCapabilityMethod
} from "./store-port.js";
import {
  listThreadsSpec,
  getThreadSpec,
  getMessageSpec,
  MAX_THREADS_PER_CALL,
  MAX_MESSAGES_PER_CALL,
  DEFAULT_MAX_CHARS
} from "./threads.specs.js";
import { mapWithConcurrency } from "./concurrency.js";
import { isObjectLike, isString } from "../utils/type-guards.js";

type ToolError = { error: string };

/** Threads whose previews are fetched at once. */
const PREVIEW_CONCURRENCY = 8;

function userOf(run: CapabilityRun): string | ToolError {
  const userId = (run.context as ProcessingContext).userId;
  if (!userId) return { error: "No user is bound to this session." };
  return userId;
}

const isError = (value: unknown): value is ToolError =>
  !!value &&
  typeof value === "object" &&
  typeof (value as ToolError).error === "string";

function clamp(value: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

/**
 * The readable text of a message's content.
 *
 * `content` is a string on the older rows and an array of typed parts on the
 * rest, where only `text` and `thought` parts carry words — an image or audio
 * part is a ref. Non-text parts are named rather than dropped, so a message
 * that is only an image does not read as an empty one.
 */
function messageText(content: unknown): string {
  if (isString(content)) return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (isString(part)) return part;
        if (!isObjectLike(part)) return "";
        const typed = part as { type?: string; text?: string };
        if (isString(typed.text)) return typed.text;
        return typed.type ? `[${typed.type}]` : "";
      })
      .filter((piece) => piece !== "")
      .join("\n");
  }
  if (isObjectLike(content)) return JSON.stringify(content);
  return "";
}

function truncate(text: string, maxChars: number): [string, boolean] {
  if (maxChars <= 0 || text.length <= maxChars) return [text, false];
  return [text.slice(0, maxChars), true];
}

/** Tool calls without their arguments — `get_message` carries the full ones. */
function toolCallNames(
  toolCalls: unknown[] | null
): { id: string; name: string }[] {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls.map((call) => {
    const typed = (call ?? {}) as { id?: unknown; name?: unknown };
    return {
      id: isString(typed.id) ? typed.id : "",
      name: isString(typed.name) ? typed.name : ""
    };
  });
}

type MessageFields = Partial<MessageRow> & Record<string, unknown>;

function optString(value: unknown): string | undefined {
  return isString(value) ? value : undefined;
}

function optNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/** One message, summarized: everything but the payloads a caller must ask for. */
function summarizeMessage(message: MessageFields, maxChars: number) {
  const [text, truncated] = truncate(messageText(message.content), maxChars);
  const calls = toolCallNames(
    Array.isArray(message.tool_calls) ? message.tool_calls : null
  );
  const graph = message["graph"];
  const inputFiles = message["input_files"];
  const outputFiles = message["output_files"];
  return {
    id: String(message.id ?? ""),
    role: String(message.role ?? ""),
    name: optString(message.name),
    created_at: String(message.created_at ?? ""),
    text,
    truncated,
    tool_calls: calls.length > 0 ? calls : undefined,
    tool_call_id: optString(message.tool_call_id),
    provider: optString(message.provider),
    model: optString(message.model),
    cost: optNumber(message.cost),
    workflow_id: optString(message.workflow_id),
    agent_execution_id: optString(message.agent_execution_id),
    execution_event_type: optString(message.execution_event_type),
    has_graph: graph !== null && graph !== undefined,
    input_files: Array.isArray(inputFiles) ? inputFiles.length : 0,
    output_files: Array.isArray(outputFiles) ? outputFiles.length : 0
  };
}

async function listThreadMessages(
  run: CapabilityRun,
  userId: string,
  threadId: string,
  options: { limit: number; reverse: boolean; cursor?: string | null }
): Promise<{ rows: MessageFields[]; next: string | null }> {
  const getMessagesFn = await resolveCapabilityMethod(run, "getMessages");
  if (getMessagesFn) {
    const page = await getMessagesFn({
      userId,
      threadId,
      limit: options.limit,
      reverse: options.reverse,
      startKey: options.cursor ?? null
    });
    return { rows: page.messages as MessageFields[], next: page.next };
  }
  const listMessagesFn = await requireCapabilityMethod(run, "listMessages");
  const page = await listMessagesFn({
    userId,
    query: {
      thread_id: threadId,
      limit: options.limit,
      reverse: options.reverse
    },
    cursor: options.cursor ?? null
  });
  return { rows: page.rows as MessageFields[], next: page.next };
}

function summarizeThread(thread: ThreadRow) {
  return {
    id: thread.id,
    title: thread.title,
    workflow_id: thread.workflow_id ?? undefined,
    created_at: thread.created_at,
    updated_at: thread.updated_at
  };
}

const listThreads: CapabilityExport = {
  spec: listThreadsSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const listThreadsFn = await requireCapabilityMethod(run, "listThreads");
    const limit = clamp(params["limit"], 20, MAX_THREADS_PER_CALL);
    const workflowId = params["workflow_id"];
    const listQuery: NonNullable<Parameters<typeof listThreadsFn>[0]["query"]> = {
      limit,
      reverse: true
    };
    if (isString(workflowId)) {
      listQuery.workflow_id = workflowId;
    }
    const { rows, next } = await listThreadsFn({
      userId,
      query: listQuery,
      cursor: isString(params["cursor"]) ? params["cursor"] : null
    });

    const wantPreview = params["preview"] !== false;
    const previews = wantPreview
      ? await mapWithConcurrency(rows, PREVIEW_CONCURRENCY, async (thread) => {
          const { rows: last } = await listThreadMessages(
            run,
            userId,
            thread.id,
            { limit: 1, reverse: true }
          );
          return last[0]
            ? summarizeMessage(last[0], 300)
            : undefined;
        })
      : [];

    return {
      threads: rows.map((thread, index) => ({
        ...summarizeThread(thread),
        last_message: wantPreview ? previews[index] : undefined
      })),
      next: next || undefined
    };
  }
};

const getThread: CapabilityExport = {
  spec: getThreadSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const threadId = params["thread_id"];
    if (!isString(threadId) || !threadId) {
      return { error: "thread_id is required (use list_threads to find one)." };
    }
    const getThreadFn = await requireCapabilityMethod(run, "getThread");
    const thread = await getThreadFn({ userId, id: threadId });
    if (!thread) return { error: `Thread ${threadId} was not found.` };

    const limit = clamp(params["limit"], 50, MAX_MESSAGES_PER_CALL);
    const maxCharsRaw = params["max_chars"];
    const maxChars =
      maxCharsRaw === undefined ? DEFAULT_MAX_CHARS : Number(maxCharsRaw);
    const { rows, next } = await listThreadMessages(run, userId, thread.id, {
      limit,
      reverse: params["newest_first"] === true,
      cursor: isString(params["cursor"]) ? params["cursor"] : null
    });

    return {
      ...summarizeThread(thread),
      messages: rows.map((message) =>
        summarizeMessage(message, Number.isFinite(maxChars) ? maxChars : DEFAULT_MAX_CHARS)
      ),
      next: next || undefined
    };
  }
};

const getMessage: CapabilityExport = {
  spec: getMessageSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const messageId = params["message_id"];
    if (!isString(messageId) || !messageId) {
      return { error: "message_id is required (use get_thread to find one)." };
    }
    const getMessageFn = await requireCapabilityMethod(run, "getMessage");
    const rawMessage = await getMessageFn({ userId, id: messageId });
    // A message owned by someone else reads as missing — the rule every other
    // read capability here applies.
    if (!rawMessage || rawMessage.user_id !== userId) {
      return { error: `Message ${messageId} was not found.` };
    }
    const message = rawMessage as MessageFields;
    return {
      id: rawMessage.id,
      thread_id: rawMessage.thread_id,
      role: rawMessage.role,
      name: rawMessage.name ?? undefined,
      created_at: rawMessage.created_at,
      text: messageText(rawMessage.content),
      content: rawMessage.content,
      tool_calls: rawMessage.tool_calls ?? undefined,
      tool_call_id: rawMessage.tool_call_id ?? undefined,
      input_files: message["input_files"] ?? undefined,
      output_files: message["output_files"] ?? undefined,
      provider: rawMessage.provider ?? undefined,
      model: rawMessage.model ?? undefined,
      cost: rawMessage.cost ?? undefined,
      workflow_id: rawMessage.workflow_id ?? undefined,
      graph: message["graph"] ?? undefined,
      tools: message["tools"] ?? undefined,
      collections: message["collections"] ?? undefined,
      agent_execution_id: rawMessage.agent_execution_id ?? undefined,
      execution_event_type: rawMessage.execution_event_type ?? undefined,
      workflow_target: rawMessage.workflow_target ?? undefined,
      media_generation: rawMessage.media_generation ?? undefined
    };
  }
};

/** Every thread capability, in declaration order. */
export const THREAD_CAPABILITIES: readonly CapabilityExport[] = [
  listThreads,
  getThread,
  getMessage
];

export const module: CapabilityModule = {
  module: "threads",
  exports: THREAD_CAPABILITIES
};

export { listThreads, getThread, getMessage };
