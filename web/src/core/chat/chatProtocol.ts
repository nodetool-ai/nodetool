/**
 * Global chat protocol reducer.
 *
 * The chat WebSocket streams mixed message types: user/assistant Messages,
 * Chunk streams for assistant text, Job/Node updates, ToolCall/ToolResult,
 * Planning/Task updates, workflow graph create/update events, and generation
 * stop notices. Ordering is preserved per thread; updates are merged into the
 * GlobalChatStore via pure reducer helpers here so connection logic stays in
 * the store while message handling remains testable.
 */

import type { AccountSpendNotice } from "@nodetool-ai/protocol";
import { useDocumentProposalStore } from "../../stores/DocumentProposalStore";
import { useGenerationBatchStore } from "../../stores/GenerationBatchStore";
import { noteFirstResult } from "../../lib/firstResult";
import { visibleToolArgs } from "./toolCallFields";
import {
  appendSubAgentChunk,
  appendSubAgentMessage,
  appendSubAgentToolResult,
  subAgentCallId
} from "./subAgentMessages";

// NOTE: There is deliberately no content-based chunk deduplication here.
// The old cache keyed a chunk by (content, message-length-before-append) with a
// 100ms TTL. That collided on genuinely-repeated consecutive tokens — two "\n"
// deltas, repeated spaces, a "- " list bullet — silently dropping the second and
// corrupting the streamed text. The Chunk protocol type carries no id/sequence
// to distinguish a real repeat from an accidental double-delivery, so no
// content heuristic can tell them apart without false positives.
// True double-delivery is already prevented upstream: GlobalWebSocketManager
// routes each message to every handler at most once (see its `calledHandlers`
// set), and the store keeps exactly one subscription per thread, so a chunk can
// never reach applyChunk twice. Appending every chunk verbatim is therefore
// correct.

import {
  Chunk,
  EdgeUpdate,
  ErrorMessage,
  JobUpdate,
  Message,
  MessageContent,
  MessageTextContent,
  NodeProgress,
  NodeUpdate,
  OutputUpdate,
  LogUpdate,
  PlanningUpdate,
  Prediction,
  TaskUpdate,
  ToolCallUpdate,
  ToolResultUpdate
} from "../../stores/ApiTypes";
import { FrontendToolRegistry } from "../../lib/tools/frontendTools";
import { getFrontendToolRuntimeState } from "../../lib/tools/frontendToolRuntimeState";
import type {
  GlobalChatState,
  ProposedPlan,
  StepToolCall
} from "../../stores/GlobalChatStore";
import {
  globalWebSocketManager,
  type WebSocketMessage
} from "../../lib/websocket/GlobalWebSocketManager";
import {
  applyThreadRunUpdate,
  type MsgpackData as WorkflowMsgpackData
} from "../../stores/workflowUpdates";
import { getWorkflowRunnerStore } from "../../stores/WorkflowRunner";
import useWorkflowRunsStore from "../../stores/WorkflowRunsStore";
import type { Graph } from "../../stores/ApiTypes";
import {
  getThreadRuntime,
  threadRuntimeUpdate,
  type ThreadRuntime
} from "./threadRuntime";
import { applyMediaPrediction } from "./mediaPrediction";
import { isNumber, isString } from "../../utils/typePredicates";
import { notifySystem } from "../../utils/systemNotification";
import {
  THOUGHT_CLOSE,
  hasOpenThought,
  streamedChunkText,
  stripThoughtContent,
  thoughtBlocks
} from "./thoughtContent";

export interface WorkflowCreatedUpdate {
  type: "workflow_created";
  workflow_id: string;
  graph: Graph;
}

export interface WorkflowUpdatedUpdate {
  type: "workflow_updated";
  workflow_id: string;
  graph: Graph;
}

interface GenerationStoppedUpdate {
  type: "generation_stopped";
  message: string;
}

/**
 * Server → client request to approve a gated tool call. Routed to the
 * GlobalChatStore as a pending approval; the user resolves it via the inline
 * ToolApprovalCard, which sends a `tool_approval_response` back.
 */
interface ToolApprovalRequestMessage {
  type: "tool_approval_request";
  thread_id: string;
  approval_id: string;
  tool_name: string;
  category: "write" | "execute" | "external";
  message: string;
  /**
   * What the call will do, in plain sentences — what the card asks about. A
   * high-risk code action carries one; most calls leave it empty and the card
   * asks about `message` instead.
   */
  description?: string;
  args: Record<string, unknown>;
  /**
   * The call asks even in Auto (an escalation, or a tool that always asks),
   * so switching to Auto leaves it for the user to answer.
   */
  asks_in_auto?: boolean;
  /** An Always allow answer is not saved for this call; the card hides it. */
  always_ask?: boolean;
  /** Account-billed spend details for external-account generations (D7). */
  spend_notice?: AccountSpendNotice;
  account_spend_notice?: AccountSpendNotice;
}

/**
 * Server → client request to approve a proposed agent plan. Routed to the
 * GlobalChatStore as a pending plan approval; the user resolves it via the
 * inline PlanApprovalCard, which sends a `plan_approval_response` back.
 */
interface PlanApprovalRequestMessage {
  type: "plan_approval_request";
  thread_id: string | null;
  approval_id: string;
  plan: ProposedPlan;
}

/**
 * Server → client request for a credential the install does not hold. Routed
 * to the GlobalChatStore as a pending secret request and resolved by the
 * inline SecretRequestCard, which saves the value itself and sends back only
 * `secret_request_response` — the value never travels over this socket.
 */
interface SecretRequestMessage {
  type: "secret_request";
  thread_id: string;
  approval_id: string;
  key: string;
  description: string | null;
  reason: string | null;
  help_url: string | null;
}

/**
 * Server → client staged document edit proposal emitted when
 * `document_edit_mode` is `"staged"`. Stored per asset in
 * `DocumentProposalStore` for review in the document editor.
 */
interface DocumentProposalMessage {
  type: "document_proposal";
  proposal_id: string;
  asset_id: string;
  thread_id: string;
  turn_id: string;
  base_content: string;
  proposed_content: string;
}

interface ToolCallMessage {
  type: "tool_call";
  tool_call_id: string;
  name: string;
  args: Record<string, unknown>;
  thread_id: string;
}

/**
 * Reply to a `resume_chat` command, sent before any replayed frames. See
 * `chatResumedMessageOutSchema` in @nodetool-ai/protocol for the contract.
 */
interface ChatResumedUpdate {
  type: "chat_resumed";
  thread_id: string;
  status: "running" | "finished" | "unknown";
  last_seq: number;
  replay_count: number;
  replay_incomplete: boolean;
}

/**
 * Reply to a `list_chat_turns` command: this thread's agent turn is still
 * running on the server. Sent once per running turn so a client that starts
 * with no local state (a page reload) can reattach with `resume_chat`.
 */
interface ChatTurnActiveUpdate {
  type: "chat_turn_active";
  thread_id: string;
  status: "running";
  last_seq: number;
}

/**
 * Everything the chat socket can deliver: the shared run frames (declared once,
 * in the editor's run reducer) plus the frames only a chat turn produces.
 */
type MsgpackData =
  | WorkflowMsgpackData
  | WorkflowCreatedUpdate
  | WorkflowUpdatedUpdate
  | GenerationStoppedUpdate
  | ToolCallMessage
  | ToolResultMessage
  | ToolApprovalRequestMessage
  | PlanApprovalRequestMessage
  | SecretRequestMessage
  | DocumentProposalMessage
  | ChatResumedUpdate
  | ChatTurnActiveUpdate
  | ErrorMessage;

/** A run frame the editor's reducer understands, as chat receives it. */
type RunFrame = Extract<
  WorkflowMsgpackData,
  { workflow_id?: string | null }
>;

interface ToolResultMessage {
  type: "tool_result";
  tool_call_id: string;
  result: unknown;
  ok: boolean;
}

/**
 * What a replay-status reconciliation writes: a run still going keeps whatever
 * predictions it has, one that ended drops them.
 */
/** The plan-approval reply; `feedback` only when the user wrote some. */
type PlanApprovalResponse = {
  type: string;
  approval_id: string;
  decision: "approve" | "reject";
  feedback?: string;
};

type ReplayResetPatch = {
  status: "loading" | "idle";
  statusMessage: null;
  progress: { current: number; total: number };
  activePredictions?: never[];
};

const replayResetPatch = (stillRunning: boolean): ReplayResetPatch => {
  const patch: ReplayResetPatch = {
    status: stillRunning ? "loading" : "idle",
    statusMessage: null,
    progress: { current: 0, total: 0 }
  };
  if (!stillRunning) patch.activePredictions = [];
  return patch;
};

const makeMessageContent = (type: string, data: Uint8Array): MessageContent => {
  // Hand the raw bytes to the renderer rather than minting an object URL here.
  // MessageContentRenderer (via ImageView / AudioPlayer, and its own <video>
  // blob) creates AND revokes its own object URL, tied to component lifecycle.
  // A URL created in this reducer could never be revoked — nothing tracks it —
  // so it would leak for every streamed image/audio/video output. An empty
  // `uri` makes the renderer take its `data` path.
  if (type === "image") {
    return {
      type: "image_url" as const,
      image: { type: "image" as const, uri: "", data }
    };
  } else if (type === "audio") {
    return {
      type: "audio" as const,
      audio: { type: "audio" as const, uri: "", data }
    };
  } else if (type === "video") {
    return {
      type: "video" as const,
      video: { type: "video" as const, uri: "", data }
    };
  }
  throw new Error(`Unknown message content type: ${type}`);
};

export type ChatStateSetter = (
  state:
    | Partial<GlobalChatState>
    | ((state: GlobalChatState) => Partial<GlobalChatState>)
) => void;

type ChatStateGetter = () => GlobalChatState;

type ReducerResult = {
  update: Partial<GlobalChatState>;
  postAction?: (get: ChatStateGetter) => void;
};

const noopUpdate: ReducerResult = { update: {} };

const updateThreadTimestamp = (
  threadId: string,
  threads: GlobalChatState["threads"]
) => ({
  ...threads,
  [threadId]: {
    ...threads[threadId],
    updated_at: new Date().toISOString()
  }
});

const generateTitleFromFirstUserMessage = (
  threadId: string,
  state: GlobalChatState
): string | null => {
  const thread = state.threads[threadId];
  if (!thread) {
    return null;
  }
  if (thread.title) {
    return null;
  }

  const messages = state.messageCache[threadId] || [];
  const firstUserMessage = messages.find((msg) => msg.role === "user");
  if (!firstUserMessage) {
    return null;
  }

  let contentText = "";
  if (isString(firstUserMessage.content)) {
    contentText = firstUserMessage.content;
  } else if (Array.isArray(firstUserMessage.content)) {
    const firstText = firstUserMessage.content.find(
      (c): c is MessageTextContent =>
        c?.type === "text" && typeof c.text === "string"
    );
    contentText = firstText?.text || "";
  }

  const titleBase = contentText || "New conversation";
  return titleBase.substring(0, 50) + (titleBase.length > 50 ? "..." : "");
};

const applyJobUpdate = (
  state: GlobalChatState,
  update: JobUpdate,
  threadId: string | null
): ReducerResult => {
  if (!threadId) {
    return noopUpdate;
  }
  if (update.status === "completed") {
    return {
      update: threadRuntimeUpdate(state, threadId, {
        status: "idle",
        progress: { current: 0, total: 0 },
        statusMessage: null,
        activePredictions: []
      })
    };
  }
  if (update.status === "failed" || update.status === "error") {
    return {
      update: threadRuntimeUpdate(state, threadId, {
        status: "error",
        error: update.error ?? null,
        progress: { current: 0, total: 0 },
        statusMessage: update.error || null,
        activePredictions: []
      })
    };
  }
  return noopUpdate;
};

/**
 * Hand a run frame that arrived on the thread subscription to the editor's run
 * reducer. `applyThreadRunUpdate` drops the frames the editor's own workflow
 * subscription already receives, so a run on an open canvas is not processed
 * twice.
 */
/**
 * The job a run frame belongs to. Several members of the union (`log_update`,
 * `notification`) carry no job id at all, so this reads the field only where it
 * is present rather than asserting a shape the union does not have.
 */
const frameJobId = (update: RunFrame): string | null =>
  "job_id" in update && isString(update.job_id) ? update.job_id : null;

const applyRunFrame = (
  state: GlobalChatState,
  update: RunFrame,
  threadId: string | null
): void => {
  const workflowId =
    update.workflow_id ?? state.threadWorkflowId[threadId ?? ""];
  if (!workflowId) {
    return;
  }
  const taken = applyThreadRunUpdate(
    workflowId,
    update,
    getWorkflowRunnerStore(workflowId)
  );
  if (!taken) {
    return;
  }
  // A run streamed over a chat thread does not reach the editor's job_update
  // path, so nothing else puts it in the run registry. Without an entry the
  // workflow has no focused job and every per-node footer the canvas reads
  // through it (cost, timing, progress) stays empty.
  const jobId = frameJobId(update);
  if (!jobId) {
    return;
  }
  const runsStore = useWorkflowRunsStore.getState();
  if (!runsStore.hasRun(workflowId, jobId)) {
    runsStore.recordRun({
      jobId,
      workflowId,
      state: "running",
      startedAt: Date.now(),
      label: jobId
    });
  }
};

const applyEdgeUpdate = (
  state: GlobalChatState,
  update: EdgeUpdate,
  threadId: string | null
): ReducerResult => {
  applyRunFrame(state, update, threadId);
  return noopUpdate;
};

const applyNodeUpdate = (
  state: GlobalChatState,
  update: NodeUpdate,
  threadId: string | null
): ReducerResult => {
  applyRunFrame(state, update, threadId);

  if (!threadId) {
    return noopUpdate;
  }
  if (update.status === "completed") {
    return {
      update: threadRuntimeUpdate(state, threadId, {
        status: "idle",
        progress: { current: 0, total: 0 },
        statusMessage: null
      })
    };
  }
  return {
    update: threadRuntimeUpdate(state, threadId, {
      statusMessage: update.node_name ?? null
    })
  };
};

/**
 * Append streamed text to an assistant message's content. Content can already
 * be an array (an image, audio or video block, or a workflow's response), and
 * `array + string` would coerce it to "[object Object]", so text goes into a
 * trailing text block there. Empty text, as on a done chunk, changes nothing.
 */
const appendTextContent = (
  existing: Message["content"],
  text: string
): Message["content"] => {
  if (Array.isArray(existing)) {
    if (text.length === 0) {
      return existing;
    }
    const lastBlock = existing[existing.length - 1];
    return lastBlock && lastBlock.type === "text"
      ? [...existing.slice(0, -1), { type: "text", text: lastBlock.text + text }]
      : [...existing, { type: "text", text }];
  }
  if (isString(existing) || existing == null) {
    return (existing ?? "") + text;
  }
  // Record-shaped content shouldn't occur for a streaming assistant text
  // message; leave it untouched rather than coerce it into a string.
  return existing;
};

/** The text a message's content ends with, where the next chunk is appended. */
const trailingText = (content: Message["content"]): string => {
  if (isString(content)) {
    return content;
  }
  if (Array.isArray(content)) {
    const lastBlock = content[content.length - 1];
    return lastBlock && lastBlock.type === "text" ? lastBlock.text : "";
  }
  return "";
};

/** A finished turn that ends in visible text is the person's first result. */
const noteFirstReply = (state: GlobalChatState, threadId: string): void => {
  const messages = state.messageCache[threadId] || [];
  const lastMessage = messages[messages.length - 1];
  if (
    lastMessage?.role === "assistant" &&
    stripThoughtContent(trailingText(lastMessage.content)).trim().length > 0
  ) {
    noteFirstResult("chat");
  }
};

/** Characters of the reply a desktop notification previews. */
const REPLY_PREVIEW_LENGTH = 140;

/**
 * Tell a user who looked away that a chat turn finished, with the start of
 * the reply. `notifySystem` stays silent while the app is focused.
 */
const announceTurnFinished = (state: GlobalChatState, threadId: string): void => {
  const messages = state.messageCache[threadId] || [];
  const lastMessage = messages[messages.length - 1];
  const reply =
    lastMessage?.role === "assistant"
      ? stripThoughtContent(trailingText(lastMessage.content))
          .replace(/\s+/g, " ")
          .trim()
      : "";
  const preview =
    reply.length > REPLY_PREVIEW_LENGTH
      ? `${reply.slice(0, REPLY_PREVIEW_LENGTH - 1)}…`
      : reply;
  notifySystem({
    title: state.threads[threadId]?.title || "Chat",
    body: preview || "Chat reply finished.",
    tag: `chat-turn-finished-${threadId}`
  });
};

/**
 * Close a reasoning block the last message left open. Chunks close it only
 * when answer text or `done` follows in the same message, so reasoning that
 * leads straight into a tool call stayed "Thinking" until the turn ended.
 */
const closeTrailingThought = (messages: Message[]): Message[] => {
  const lastMessage = messages[messages.length - 1];
  if (
    lastMessage?.role !== "assistant" ||
    !hasOpenThought(trailingText(lastMessage.content))
  ) {
    return messages;
  }
  return [
    ...messages.slice(0, -1),
    {
      ...lastMessage,
      content: appendTextContent(lastMessage.content, THOUGHT_CLOSE)
    }
  ];
};

const applyChunk = (
  state: GlobalChatState,
  chunk: Chunk,
  routedThreadId: string | null
): ReducerResult => {
  const threadId = chunk.thread_id ?? routedThreadId ?? state.currentThreadId;
  if (!threadId) {
    console.warn("applyChunk: No thread_id or currentThreadId, dropping chunk");
    return noopUpdate;
  }

  const thread = state.threads[threadId];
  if (!thread) {
    console.warn(`applyChunk: Thread ${threadId} not found, dropping chunk`);
    return noopUpdate;
  }

  // A sub-agent's text belongs to its own transcript, not to the parent's
  // reply — and its `done` marks the child settling, not the turn.
  const subAgentCall = subAgentCallId(chunk);
  if (subAgentCall) {
    // A sub-agent's transcript shows its answers and tool rows only.
    if (chunk.thinking) {
      return noopUpdate;
    }
    const text = isString(chunk.content) ? chunk.content : "";
    return {
      update: {
        subAgentMessages: appendSubAgentChunk(
          state.subAgentMessages,
          threadId,
          subAgentCall,
          text
        )
      }
    };
  }

  const messages = state.messageCache[threadId] || [];
  const lastMessage = messages[messages.length - 1];

  // Audio chunks carry binary payloads (native Float32Array or base64);
  // only text contributes to the assistant message stream.
  const rawChunkText = isString(chunk.content) ? chunk.content : "";
  const streamsIntoLast = lastMessage?.role === "assistant";
  // Reasoning rides in a `<think>` block so it renders as its own row
  // instead of running into the answer.
  const chunkText = streamedChunkText(
    streamsIntoLast ? trailingText(lastMessage.content) : "",
    rawChunkText,
    chunk.thinking === true,
    chunk.done === true
  );

  let updatedMessages: Message[];

  if (streamsIntoLast) {
    const updatedMessage: Message = {
      ...lastMessage,
      content: appendTextContent(lastMessage.content, chunkText)
    };
    updatedMessages = [...messages.slice(0, -1), updatedMessage];
  } else if (!chunkText && !chunk.done) {
    // A media turn's progress chunk has no text. A placeholder here would
    // separate the user message from the result that follows it.
    updatedMessages = messages;
  } else {
    const localStreamId = `local-stream-${Date.now()}-${Math.random()
      .toString(16)
      .slice(2)}`;
    const message: Message = {
      id: localStreamId,
      role: "assistant",
      type: "message",
      content: chunkText
    };
    updatedMessages = [...messages, message];
  }

  // Preserve statusMessage during media generation (it's set from
  // content_metadata.media_generation in the chunk handler above).
  // Only clear it when the stream finishes (done=true) or when the
  // chunk carries actual text content (regular LLM streaming).
  const runtime = getThreadRuntime(state, threadId);
  const keepStatusMessage =
    !chunk.done && !chunk.content && runtime.statusMessage;

  const runtimePatch: Partial<ThreadRuntime> = {
    status: chunk.done ? "idle" : "streaming",
    statusMessage: keepStatusMessage ? runtime.statusMessage : null
  };
  if (chunk.done) {
    runtimePatch.planningUpdate = null;
    runtimePatch.taskUpdate = null;
    runtimePatch.logUpdate = null;
  }

  const baseUpdate: Partial<GlobalChatState> = {
    ...threadRuntimeUpdate(state, threadId, runtimePatch),
    messageCache: {
      ...state.messageCache,
      [threadId]: updatedMessages
    },
    threads: updateThreadTimestamp(threadId, state.threads)
  };

  if (!chunk.done) {
    return { update: baseUpdate };
  }

  const postAction = (get: ChatStateGetter) => {
    const { summarizeThread, updateThreadTitle } = get();
    // The server titles a thread from its first message, so only an untitled
    // thread needs it. Asking again would overwrite a title the user set.
    const currentTitle = get().threads[threadId]?.title;
    const needsTitle = !currentTitle || currentTitle === "New conversation" || currentTitle === "New Thread";
    const messagesAfterUpdate = get().messageCache[threadId] || [];
    const assistantMessages = messagesAfterUpdate.filter(
      (msg) => msg.role === "assistant"
    );
    if (assistantMessages.length === 1 && !get().threads[threadId]?.title) {
      const newTitle = generateTitleFromFirstUserMessage(threadId, get());
      if (newTitle) {
        updateThreadTitle(threadId, newTitle);
      }
    }

    if (needsTitle) {
      summarizeThread(threadId);
    }
  };

  return {
    update: baseUpdate,
    postAction
  };
};

const applyOutputUpdate = (
  state: GlobalChatState,
  update: OutputUpdate,
  routedThreadId: string | null
): ReducerResult => {
  const threadId = routedThreadId ?? state.currentThreadId;
  if (!threadId) {
    return noopUpdate;
  }

  const thread = state.threads[threadId];
  if (!thread) {
    return noopUpdate;
  }

  applyRunFrame(state, update, threadId);

  if (update.output_type === "string" && isString(update.value)) {
    const messages = state.messageCache[threadId] || [];
    const lastMessage = messages[messages.length - 1];

    if (lastMessage && lastMessage.role === "assistant") {
      if (update.value === "<nodetool_end_of_stream>") {
        return noopUpdate;
      }
      const updatedMessage: Message = {
        ...lastMessage,
        content: appendTextContent(lastMessage.content, update.value)
      };
      return {
        update: {
          ...threadRuntimeUpdate(state, threadId, {
            status: "streaming",
            statusMessage: null
          }),
          messageCache: {
            ...state.messageCache,
            [threadId]: [...messages.slice(0, -1), updatedMessage]
          },
          threads: updateThreadTimestamp(threadId, state.threads)
        }
      };
    }

    const message: Message = {
      role: "assistant",
      type: "message",
      content: update.value
    };
    return {
      update: {
        ...threadRuntimeUpdate(state, threadId, { status: "streaming" }),
        messageCache: {
          ...state.messageCache,
          [threadId]: [...messages, message]
        },
        threads: updateThreadTimestamp(threadId, state.threads)
      }
    };
  }

  if (["image", "audio", "video"].includes(update.output_type)) {
    const message: Message = {
      role: "assistant",
      type: "message",
      content: [
        makeMessageContent(
          update.output_type,
          (update.value as { data: Uint8Array }).data
        )
      ],
      name: "assistant"
    } as Message;
    const messages = state.messageCache[threadId] || [];
    return {
      update: {
        ...threadRuntimeUpdate(state, threadId, { statusMessage: null }),
        messageCache: {
          ...state.messageCache,
          [threadId]: [...messages, message]
        },
        threads: updateThreadTimestamp(threadId, state.threads)
      }
    };
  }

  return noopUpdate;
};

const applyToolCallUpdate = (
  state: GlobalChatState,
  update: ToolCallUpdate,
  threadId: string | null
): ReducerResult => {
  const toolCallId =
    update.tool_call_id != null ? String(update.tool_call_id) : null;
  const agentExecutionId = update.agent_execution_id ?? null;
  const stepId = update.step_id ?? null;

  // The LLM-authored status lives in args._message and is mirrored onto
  // `update.message`. Strip it from the args we display so the user doesn't
  // see the status field duplicated under "Arguments".
  const displayArgs = visibleToolArgs(update.args);

  let agentExecutionToolCalls:
    | GlobalChatState["agentExecutionToolCalls"]
    | undefined;

  if (toolCallId && agentExecutionId && stepId) {
    const existingExecution =
      state.agentExecutionToolCalls[agentExecutionId] || {};
    const existingCalls = existingExecution[stepId] || [];
    const existingIndex = existingCalls.findIndex(
      (call) => call.id === toolCallId
    );
    const nextCall: StepToolCall = {
      id: toolCallId,
      name: update.name || "Tool",
      args: displayArgs ?? null,
      message: update.message ?? null,
      startedAt:
        existingIndex >= 0 ? existingCalls[existingIndex].startedAt : Date.now()
    };
    const nextCalls =
      existingIndex >= 0
        ? existingCalls.map((call, index) =>
            index === existingIndex ? { ...call, ...nextCall } : call
          )
        : [...existingCalls, nextCall];

    agentExecutionToolCalls = {
      ...state.agentExecutionToolCalls,
      [agentExecutionId]: {
        ...existingExecution,
        [stepId]: nextCalls
      }
    };
  }

  const patch: Partial<GlobalChatState> = threadId
    ? threadRuntimeUpdate(state, threadId, {
        statusMessage: update.message ?? null,
        runningToolCallId: toolCallId || null,
        toolMessage: update.message || null
      })
    : {};
  if (agentExecutionToolCalls) {
    patch.agentExecutionToolCalls = agentExecutionToolCalls;
  }
  return { update: patch };
};

/**
 * Tool results from inside a sub-agent. The main thread gets its results as
 * persisted `tool` messages, so only the child's transient
 * `tool_result_update` events are recorded here — without them a nested tool
 * row in a sub-agent card would never show what the call returned.
 */
const applyToolResultUpdate = (
  state: GlobalChatState,
  update: ToolResultUpdate,
  routedThreadId: string | null
): ReducerResult => {
  const threadId = update.thread_id ?? routedThreadId ?? state.currentThreadId;
  const subAgentCall = subAgentCallId(update);
  if (!threadId || !subAgentCall) {
    return noopUpdate;
  }
  return {
    update: {
      subAgentMessages: appendSubAgentToolResult(
        state.subAgentMessages,
        threadId,
        subAgentCall,
        update
      )
    }
  };
};

interface AgentExecutionMessage extends Message {
  execution_event_type?: string;
}

function isAgentExecutionMessage(msg: Message): msg is AgentExecutionMessage {
  return msg.role === "agent_execution";
}

function isPlanningUpdateContent(content: unknown): content is PlanningUpdate {
  return (
    typeof content === "object" &&
    content !== null &&
    !Array.isArray(content) &&
    "type" in content &&
    content.type === "planning_update"
  );
}

function isTaskUpdateContent(content: unknown): content is TaskUpdate {
  return (
    typeof content === "object" &&
    content !== null &&
    !Array.isArray(content) &&
    "type" in content &&
    content.type === "task_update"
  );
}

function isLogUpdateContent(content: unknown): content is LogUpdate {
  return (
    typeof content === "object" &&
    content !== null &&
    !Array.isArray(content) &&
    "type" in content &&
    content.type === "log_update"
  );
}

const applyAgentExecutionMessage = (
  state: GlobalChatState,
  threadId: string,
  messages: Message[],
  msg: AgentExecutionMessage
): ReducerResult => {
  const update: Partial<GlobalChatState> = {
    messageCache: {
      ...state.messageCache,
      [threadId]: [...messages, msg]
    },
    threads: state.threads[threadId]
      ? updateThreadTimestamp(threadId, state.threads)
      : state.threads
  };

  console.debug("applyAgentExecutionMessage:", {
    execution_event_type: msg.execution_event_type,
    content_type: typeof msg.content,
    content_is_array: Array.isArray(msg.content),
    has_content: !!msg.content
  });

  const content = msg.content;

  if (msg.execution_event_type === "planning_update") {
    console.debug("PlanningUpdate content:", content);
    if (isPlanningUpdateContent(content)) {
      Object.assign(
        update,
        threadRuntimeUpdate(state, threadId, { planningUpdate: content })
      );
    } else {
      console.warn("PlanningUpdate content is invalid:", content);
    }
  } else if (msg.execution_event_type === "task_update") {
    if (isTaskUpdateContent(content)) {
      Object.assign(
        update,
        threadRuntimeUpdate(state, threadId, { taskUpdate: content })
      );
    }
  } else if (msg.execution_event_type === "log_update") {
    if (isLogUpdateContent(content)) {
      Object.assign(
        update,
        threadRuntimeUpdate(state, threadId, { logUpdate: content })
      );
    }
  }

  return { update };
};

const normalizeTextForComparison = (text: string) =>
  text.replace(/\r\n/g, "\n").replace(/\s+$/g, "");

const rawTextContent = (message: Message): string => {
  if (isString(message.content)) {
    return message.content;
  }
  if (Array.isArray(message.content)) {
    return message.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("");
  }
  return "";
};

/**
 * The answer text, without reasoning: the server's finalized message carries
 * no reasoning, so the placeholder it replaces is compared without it too.
 */
const extractTextContent = (message: Message): string =>
  stripThoughtContent(rawTextContent(message));

const isLocalStreamId = (id: string | null | undefined): boolean =>
  id?.startsWith("local-stream-") ?? false;

/** Finalized by the server: it stamped a timestamp, or an id we did not mint. */
const isServerAuthored = (msg: Message): boolean =>
  !!msg.created_at || (!!msg.id && !isLocalStreamId(msg.id));

/**
 * Locate the trailing local streaming placeholder (the `local-stream-*`
 * assistant message that applyChunk builds from streamed text) that an incoming
 * server-authored assistant message should replace rather than sit beside.
 *
 * The server re-sends the streamed text as a finalized assistant message — both
 * when it completes a plain reply and when it attaches tool_calls. Without this
 * reconciliation the placeholder and the finalized message both render, so the
 * same text appears twice. Returns -1 when the incoming message is genuinely new.
 *
 * Only the last un-finalized placeholder is considered. In multi-tool turns
 * there can be several, and a short finalized message must not overwrite an
 * older longer one by matching via the reverse startsWith direction.
 */
const findStreamPlaceholderIndex = (
  messages: Message[],
  msg: Message,
  status: GlobalChatState["status"]
): number => {
  const index = messages.findLastIndex(
    (candidate) =>
      candidate?.role === "assistant" &&
      candidate.type === "message" &&
      !isServerAuthored(candidate)
  );
  if (index < 0) {
    return -1;
  }
  const candidate = messages[index];

  const candidateText = extractTextContent(candidate);
  const incomingText = extractTextContent(msg);
  const candidateNormalized = normalizeTextForComparison(candidateText);
  const incomingNormalized = normalizeTextForComparison(incomingText);
  // A placeholder that only holds reasoning becomes the reply the server
  // finalizes after it. A tool-call message is not that reply: the reasoning
  // stays its own row above the calls.
  const isReplyText =
    !!incomingNormalized &&
    !(Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0);
  if (
    !candidateNormalized &&
    isReplyText &&
    thoughtBlocks(rawTextContent(candidate))
  ) {
    return index;
  }
  if (!candidateNormalized || !incomingNormalized) {
    return -1;
  }
  if (
    candidateNormalized === incomingNormalized ||
    incomingNormalized.startsWith(candidateNormalized)
  ) {
    return index;
  }

  // Prefer replacing the trailing local placeholder even if trailing
  // whitespace differs (streaming may not have flushed the final space).
  const allowLooseMatch =
    status === "streaming" || isLocalStreamId(candidate.id);
  if (!allowLooseMatch || !candidateText || !incomingText) {
    return -1;
  }
  const candidateTrimmed = candidateText.trimEnd();
  const incomingTrimmed = incomingText.trimEnd();
  const looselyMatches =
    candidateTrimmed === incomingTrimmed ||
    incomingTrimmed.startsWith(candidateTrimmed);
  return looselyMatches ? index : -1;
};

/**
 * The server's finalized content with the reasoning the placeholder streamed
 * put back in front of it, so the Reasoning row survives the replacement.
 */
const withStreamedThought = (
  placeholder: Message,
  content: Message["content"]
): Message["content"] => {
  const thought = thoughtBlocks(rawTextContent(placeholder));
  if (!thought || content === placeholder.content) {
    return content;
  }
  if (isString(content)) {
    return content.includes(thought) ? content : thought + content;
  }
  if (Array.isArray(content)) {
    return [{ type: "text", text: thought }, ...content];
  }
  return content;
};

/**
 * Replace the message at `index` with the incoming server message (merging so
 * server fields like id/created_at/tool_calls win while keeping content when the
 * server omits it), or append when no placeholder matched.
 */
const replaceStreamPlaceholderOrAppend = (
  messages: Message[],
  index: number,
  msg: Message
): Message[] => {
  if (index < 0) {
    return [...messages, msg];
  }
  const existing = messages[index];
  // Keep the accumulated content when the server omits it (null/undefined) or
  // sends an empty string — an empty content frame must not wipe streamed text.
  const incomingContent =
    msg.content === null || msg.content === undefined || msg.content === ""
      ? existing.content
      : msg.content;
  const replacement: Message = {
    ...existing,
    ...msg,
    content: withStreamedThought(existing, incomingContent)
  };
  return [
    ...messages.slice(0, index),
    replacement,
    ...messages.slice(index + 1)
  ];
};

const applyToolMessage = (
  state: GlobalChatState,
  threadId: string,
  cachedMessages: Message[],
  msg: Message
) => {
  const messages = closeTrailingThought(cachedMessages);
  // An assistant message carrying tool_calls finalizes the text the server just
  // streamed, so replace the streaming placeholder instead of appending a second
  // copy. Plain tool-result messages (role === "tool") never have a placeholder
  // and are always appended.
  const placeholderIndex =
    msg.role === "assistant"
      ? findStreamPlaceholderIndex(messages, msg, state.status)
      : -1;
  const updatedMessages = replaceStreamPlaceholderOrAppend(
    messages,
    placeholderIndex,
    msg
  );
  const patch: Partial<GlobalChatState> = {
    messageCache: {
      ...state.messageCache,
      [threadId]: updatedMessages
    },
    threads: state.threads[threadId]
      ? updateThreadTimestamp(threadId, state.threads)
      : state.threads
  };
  if (msg.role === "tool") {
    Object.assign(
      patch,
      threadRuntimeUpdate(state, threadId, {
        runningToolCallId: null,
        toolMessage: null,
        statusMessage: null
      })
    );
  }
  return { update: patch };
};

const applyAssistantMessage = (
  state: GlobalChatState,
  threadId: string,
  messages: Message[],
  msg: Message
) => {
  const runtimeStatus = getThreadRuntime(state, threadId).status;
  const shouldResetStatusOnAssistantMessage =
    runtimeStatus === "loading" ||
    runtimeStatus === "streaming" ||
    runtimeStatus === "stopping";

  const incomingNormalized = normalizeTextForComparison(
    extractTextContent(msg)
  );

  const streamPlaceholderIndex = findStreamPlaceholderIndex(
    messages,
    msg,
    state.status
  );

  const isNewAssistantMessage =
    streamPlaceholderIndex < 0 &&
    (messages.length === 0 ||
      messages[messages.length - 1]?.role !== "assistant");

  const updatedMessages = (() => {
    if (streamPlaceholderIndex >= 0) {
      return replaceStreamPlaceholderOrAppend(
        messages,
        streamPlaceholderIndex,
        msg
      );
    }

    const currentLast = messages[messages.length - 1];
    if (currentLast?.role === "assistant") {
      const currentLastNormalized = normalizeTextForComparison(
        extractTextContent(currentLast)
      );
      if (
        currentLastNormalized &&
        currentLastNormalized === incomingNormalized
      ) {
        return messages;
      }
    }

    return [...messages, msg];
  })();

  const postAction = isNewAssistantMessage
    ? (get: ChatStateGetter) => {
        const { updateThreadTitle } = get();
        if (!get().threads[threadId]?.title) {
          const newTitle = generateTitleFromFirstUserMessage(threadId, get());
          if (newTitle) {
            updateThreadTitle(threadId, newTitle);
          }
        }
      }
    : undefined;

  const patch: Partial<GlobalChatState> = {
    messageCache: {
      ...state.messageCache,
      [threadId]: updatedMessages
    },
    threads: state.threads[threadId]
      ? updateThreadTimestamp(threadId, state.threads)
      : state.threads
  };
  if (shouldResetStatusOnAssistantMessage) {
    Object.assign(
      patch,
      threadRuntimeUpdate(state, threadId, {
        status: "idle",
        progress: { current: 0, total: 0 },
        statusMessage: null,
        planningUpdate: null,
        taskUpdate: null,
        logUpdate: null
      })
    );
  }
  return { update: patch, postAction };
};

const applyMessage = (
  state: GlobalChatState,
  msg: Message,
  routedThreadId: string | null
): ReducerResult => {
  const threadId = msg.thread_id ?? routedThreadId ?? state.currentThreadId;
  if (!threadId) {
    return noopUpdate;
  }
  const subAgentCall = subAgentCallId(msg);
  if (subAgentCall) {
    return {
      update: {
        subAgentMessages: appendSubAgentMessage(
          state.subAgentMessages,
          threadId,
          subAgentCall,
          msg
        )
      }
    };
  }

  const messages = state.messageCache[threadId] || [];

  if (isAgentExecutionMessage(msg)) {
    return applyAgentExecutionMessage(state, threadId, messages, msg);
  }

  const isAssistantToolCall =
    msg.role === "assistant" &&
    Array.isArray(msg.tool_calls) &&
    msg.tool_calls.length > 0;
  if (msg.role === "tool" || isAssistantToolCall) {
    return applyToolMessage(state, threadId, messages, msg);
  }

  if (msg.role === "assistant") {
    return applyAssistantMessage(state, threadId, messages, msg);
  }

  return {
    update: {
      messageCache: {
        ...state.messageCache,
        [threadId]: [...messages, msg]
      },
      threads: updateThreadTimestamp(threadId, state.threads)
    }
  };
};

const applyNodeProgress = (
  state: GlobalChatState,
  progress: NodeProgress,
  threadId: string | null
): ReducerResult => {
  applyRunFrame(state, progress, threadId);

  if (!threadId) {
    return noopUpdate;
  }
  // Keep the existing statusMessage for heartbeat ticks (empty chunk, total=0)
  // so the "Generating image…" label set from the chunk metadata stays visible.
  const statusMessage = progress.chunk
    ? progress.chunk
    : getThreadRuntime(state, threadId).statusMessage;
  return {
    update: threadRuntimeUpdate(state, threadId, {
      status: "loading",
      progress: { current: progress.progress, total: progress.total },
      statusMessage
    })
  };
};

const applyGenerationStopped = (
  state: GlobalChatState,
  threadId: string | null
): ReducerResult => {
  if (!threadId) {
    return noopUpdate;
  }
  return {
    update: threadRuntimeUpdate(state, threadId, {
      status: "idle",
      progress: { current: 0, total: 0 },
      statusMessage: null,
      planningUpdate: null,
      taskUpdate: null,
      logUpdate: null,
      activePredictions: []
    })
  };
};

const applyPrediction = (
  state: GlobalChatState,
  update: Prediction,
  threadId: string | null
): ReducerResult => {
  if (!threadId) {
    return noopUpdate;
  }
  const next = applyMediaPrediction(
    getThreadRuntime(state, threadId).activePredictions,
    {
      id: update.id,
      status: update.status,
      provider: update.provider,
      model: update.model,
      capability: update.capability
    }
  );
  if (next == null) {
    return noopUpdate;
  }
  return {
    update: threadRuntimeUpdate(state, threadId, { activePredictions: next })
  };
};

const applyError = (
  state: GlobalChatState,
  message: string,
  threadId: string | null
): ReducerResult => ({
  update: {
    // The top-level error banner also covers thread-less protocol errors.
    error: message || "An error occurred",
    ...(threadId
      ? threadRuntimeUpdate(state, threadId, {
          error: message || "An error occurred",
          status: "error",
          statusMessage: message,
          activePredictions: []
        })
      : { status: "error" as const, statusMessage: message })
  }
});

async function executeToolCall(
  toolCallData: ToolCallMessage,
  get: ChatStateGetter,
  set: ChatStateSetter,
  wsManager: typeof globalWebSocketManager
): Promise<void> {
  const { tool_call_id, name, args, thread_id } = toolCallData;

  // Update UI immediately
  set((state) =>
    threadRuntimeUpdate(state, thread_id, {
      runningToolCallId: tool_call_id,
      toolMessage: `Executing ${name}`,
      statusMessage: `Executing ${name}`
    })
  );

  if (!FrontendToolRegistry.has(name)) {
    console.warn(`Unknown tool: ${name}`);
    try {
      await wsManager.send({
        type: "tool_result",
        tool_call_id,
        thread_id,
        ok: false,
        error: `Unsupported tool: ${name}`,
        result: { error: `Unsupported tool: ${name}` }
      });
    } catch (error) {
      console.error("Failed to send tool_result for unknown tool:", error);
    }
    return;
  }

  const startTime = Date.now();
  try {
    // Resolve the canonical frontend-tool runtime state lazily. It is wired by the workflow editor
    // (PanelRight); when no editor is mounted (e.g. the global /chat route
    // with no open workflow) accessing it throws, which surfaces as a tool
    // error instead of silently mutating a stub.
    const threadWorkflowId =
      get().threadWorkflowId?.[thread_id] ?? get().workflowId ?? null;
    if (threadWorkflowId) {
      try {
        await getFrontendToolRuntimeState().fetchWorkflow(threadWorkflowId);
      } catch (e) {
        console.warn("Failed to fetch workflow for tool call:", e);
      }
    }

    const effectiveArgs =
      threadWorkflowId === null || threadWorkflowId === undefined
        ? args
        : {
            ...(args ?? {}),
            workflow_id: threadWorkflowId,
            w: threadWorkflowId
          };

    const result = await FrontendToolRegistry.call(
      name,
      effectiveArgs,
      tool_call_id,
      {
        getState: () => {
          const runtimeState = getFrontendToolRuntimeState();
          return {
            ...runtimeState,
            currentWorkflowId:
              threadWorkflowId ?? runtimeState.currentWorkflowId
          };
        }
      }
    );

    const elapsedMs = Date.now() - startTime;
    try {
      await wsManager.send({
        type: "tool_result",
        tool_call_id,
        thread_id,
        ok: true,
        result,
        elapsed_ms: elapsedMs
      });
    } catch (error) {
      console.error("Failed to send tool_result:", error);
    }
  } catch (error) {
    const elapsedMs = Date.now() - startTime;
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Tool execution failed for ${name}:`, error);
    try {
      await wsManager.send({
        type: "tool_result",
        tool_call_id,
        thread_id,
        ok: false,
        error: message,
        result: { error: message },
        elapsed_ms: elapsedMs
      });
    } catch (sendError) {
      console.error("Failed to send tool_result after error:", sendError);
    }
  }
}

/**
 * Send the user's decision on a gated tool call back to the server, resuming
 * (or denying) the paused tool execution. Reuses the shared WebSocket
 * connection — never opens a new socket.
 */
export async function sendToolApprovalResponse(
  approvalId: string,
  decision: "allow" | "allow_for_chat" | "allow_always" | "deny"
): Promise<void> {
  try {
    await globalWebSocketManager.send({
      type: "tool_approval_response",
      approval_id: approvalId,
      decision
    });
  } catch (error) {
    console.error("Failed to send tool_approval_response:", error);
  }
}

/**
 * Tell an in-flight chat turn the user changed permission mode, so Auto
 * starts applying to the next gated call instead of waiting for a new
 * message.
 */
export async function sendPermissionMode(
  threadId: string,
  permissionMode: "plan" | "default" | "auto"
): Promise<void> {
  try {
    await globalWebSocketManager.send({
      command: "set_permission_mode",
      data: {
        thread_id: threadId,
        permission_mode: permissionMode
      }
    });
  } catch (error) {
    console.error("Failed to send set_permission_mode:", error);
  }
}

/**
 * Send the user's decision on a proposed agent plan back to the server,
 * resuming the paused agent. An approve starts execution; a reject with
 * feedback triggers a replan; a plain reject aborts the run.
 */
export async function sendPlanApprovalResponse(
  approvalId: string,
  decision: "approve" | "reject",
  feedback?: string
): Promise<void> {
  try {
    const response: PlanApprovalResponse = {
      type: "plan_approval_response",
      approval_id: approvalId,
      decision
    };
    if (feedback) response.feedback = feedback;
    await globalWebSocketManager.send(response);
  } catch (error) {
    console.error("Failed to send plan_approval_response:", error);
  }
}

/**
 * Report what the user did with the secret dialog. `saved` means the client
 * already wrote the value through `settings.secrets.upsert`; this frame is the
 * receipt, and deliberately carries no value.
 */
export async function sendSecretRequestResponse(
  approvalId: string,
  status: "saved" | "declined"
): Promise<void> {
  try {
    await globalWebSocketManager.send({
      type: "secret_request_response",
      approval_id: approvalId,
      status
    });
  } catch (error) {
    console.error("Failed to send secret_request_response:", error);
  }
}

export async function handleChatWebSocketMessage(
  msg: WebSocketMessage,
  set: ChatStateSetter,
  get: ChatStateGetter,
  routedThreadId: string | null = null
) {
  const data = msg as MsgpackData;
  const currentState = get();

  // The thread this message belongs to: an explicit thread_id on the payload
  // wins, else the subscription key it was routed under (every chat handler
  // is registered per thread), else the current thread.
  const tid: string | null =
    msg.thread_id ?? routedThreadId ?? currentState.currentThreadId ?? null;

  // Frames from a resilient chat turn are stamped with a monotonically
  // increasing `chat_seq`. Track the high-water mark per thread so a
  // reconnect can ask the server to replay only what was missed.
  const chatSeq = (msg as Record<string, unknown>).chat_seq;
  if (tid && isNumber(chatSeq)) {
    set((state) => ({
      chatReplayCursors: { ...state.chatReplayCursors, [tid]: chatSeq }
    }));
  }

  // Swallow stragglers for a thread the user is stopping.
  const isStopping =
    getThreadRuntime(currentState, tid).status === "stopping" ||
    (currentState.status === "stopping" &&
      (tid === null || tid === currentState.currentThreadId));
  if (isStopping) {
    if (
      !["generation_stopped", "error", "job_update"].includes(data.type ?? "")
    ) {
      return;
    }
  }

  // Clear the owning thread's safety timeout (generation produced a signal).
  const clearSendTimeout = () => {
    if (!tid) {
      return;
    }
    const timeoutId = getThreadRuntime(get(), tid).sendMessageTimeoutId;
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      set((state) =>
        threadRuntimeUpdate(state, tid, { sendMessageTimeoutId: null })
      );
    }
  };

  const applyReducer = <T>(
    fn: (
      state: GlobalChatState,
      payload: T,
      threadId: string | null
    ) => ReducerResult,
    payload: T
  ) => {
    let postAction: ReducerResult["postAction"];
    set((state) => {
      const result = fn(state, payload, tid);
      postAction = result.postAction;
      return result.update;
    });
    if (postAction) {
      postAction(get);
    }
  };

  if (data.type === "job_update") {
    // Clear timeout on terminal job states
    if (
      data.status === "completed" ||
      data.status === "failed" ||
      data.status === "cancelled"
    ) {
      clearSendTimeout();
    }
    applyReducer(applyJobUpdate, data);
  } else if (data.type === "node_update") {
    applyReducer(applyNodeUpdate, data);
  } else if (data.type === "edge_update") {
    applyReducer(applyEdgeUpdate, data);
  } else if (data.type === "chunk") {
    if (data.done) {
      console.info("Received final chunk (done=true), clearing timeout");
      // Clear the safety timeout when generation completes
      clearSendTimeout();
    }
    // Surface a progress message for media generation chunks so the UI shows
    // "Conjuring image…" / "Conjuring video…" instead of "Thinking…". The
    // "Conjuring" verb doubles as the signal ChatThreadView keys off of to
    // swap in the spellcasting indicator — keep them in sync.
    const mediaMeta = data.content_metadata?.media_generation as
      | Record<string, unknown>
      | undefined;
    if (mediaMeta && !data.done && tid) {
      const mode = String(mediaMeta.mode ?? "");
      const model = mediaMeta.model ? String(mediaMeta.model) : "";
      const label =
        mode === "image" || mode === "image_edit"
          ? "Conjuring image"
          : mode === "video" || mode === "image_to_video"
            ? "Conjuring video"
            : mode === "audio"
              ? "Conjuring sound"
              : "Conjuring";
      set((state) =>
        threadRuntimeUpdate(state, tid, {
          statusMessage: model ? `${label} with ${model}…` : `${label}…`
        })
      );
    }
    applyReducer(applyChunk, data);
    if (data.done && tid) {
      announceTurnFinished(get(), tid);
      noteFirstReply(get(), tid);
    }
  } else if (data.type === "output_update") {
    applyReducer(applyOutputUpdate, data);
  } else if (data.type === "tool_call_update") {
    applyReducer(applyToolCallUpdate, data);
  } else if (data.type === "tool_result_update") {
    applyReducer(applyToolResultUpdate, data);
  } else if (data.type === "planning_update") {
    // Planners forward their progress as bare planning_update events rather
    // than agent_execution messages, so drive the thread runtime directly.
    if (tid) {
      set((state) => threadRuntimeUpdate(state, tid, { planningUpdate: data }));
    }
  } else if (data.type === "task_update") {
    if (tid) {
      const taskUpdate = data;
      set((state) => threadRuntimeUpdate(state, tid, { taskUpdate }));
    }
  } else if (data.type === "log_update") {
    if (tid) {
      set((state) => threadRuntimeUpdate(state, tid, { logUpdate: data }));
    }
  } else if (data.type === "generation_batch_update") {
    useGenerationBatchStore.getState().applyUpdate(data);
  } else if (data.type === "todo_update") {
    if (tid) {
      set((state) => ({
        todosByThread: {
          ...state.todosByThread,
          [tid]: data.todos ?? []
        }
      }));
    }
  } else if (data.type === "message") {
    if (data.role === "assistant") {
      clearSendTimeout();
    }
    applyReducer(applyMessage, data);
    if (data.role === "assistant" && trailingText(data.content).trim().length > 0) {
      noteFirstResult("chat");
    }
  } else if (data.type === "node_progress") {
    applyReducer(applyNodeProgress, data);
  } else if (data.type === "prediction") {
    applyReducer(applyPrediction, data);
  } else if (data.type === "tool_call") {
    void executeToolCall(data, get, set, globalWebSocketManager);
  } else if (data.type === "tool_approval_request") {
    get().addPendingApproval(data);
  } else if (data.type === "plan_approval_request") {
    get().addPendingPlanApproval(data);
  } else if (data.type === "secret_request") {
    get().addPendingSecretRequest(data);
  } else if (data.type === "document_proposal") {
    useDocumentProposalStore.getState().setProposal({
      proposalId: data.proposal_id,
      assetId: data.asset_id,
      threadId: data.thread_id,
      turnId: data.turn_id,
      baseContent: data.base_content,
      proposedContent: data.proposed_content,
      draftContent: data.proposed_content,
      receivedAt: Date.now()
    });
  } else if (data.type === "generation_stopped") {
    // Clear the safety timeout when generation is stopped
    clearSendTimeout();
    applyReducer((state) => applyGenerationStopped(state, tid), data);
    console.info("Generation stopped:", data.message);
  } else if (
    data.type === "workflow_created" ||
    data.type === "workflow_updated"
  ) {
    if (tid && data.workflow_id) {
      set((state) => ({
        threadWorkflowId: {
          ...state.threadWorkflowId,
          [tid]: data.workflow_id
        }
      }));
    }
    console.debug(`${data.type}:`, data.workflow_id);
  } else if (data.type === "chat_turn_active") {
    // Reply to our list_chat_turns: this thread's turn is still running on
    // the server. If the runtime already tracks it (same-page reconnect,
    // resume already sent with a real cursor) there is nothing to do; a
    // fresh page has no runtime state, so mark the thread busy and reattach
    // from scratch — the chat_resumed reply then reconciles history.
    if (tid) {
      const runtimeStatus = getThreadRuntime(get(), tid).status;
      if (
        runtimeStatus !== "loading" &&
        runtimeStatus !== "streaming" &&
        runtimeStatus !== "stopping"
      ) {
        set((state) => threadRuntimeUpdate(state, tid, { status: "loading" }));
        void globalWebSocketManager
          .send({
            command: "resume_chat",
            data: {
              thread_id: tid,
              last_seq: get().chatReplayCursors[tid] ?? 0
            }
          })
          .catch((err) =>
            console.error("Failed to send resume_chat:", tid, err)
          );
      }
    }
  } else if (data.type === "chat_resumed") {
    // Reply to our resume_chat after a reconnect. "running"/"finished" are
    // followed by the replayed frames, which drive the runtime as usual. If
    // the server has nothing to replay ("unknown": no turn survived, or the
    // retention window elapsed) or the replay doesn't reach back to what we
    // last saw (replay_incomplete — the buffer lost our tail, or we are a
    // fresh page with no frame state at all), reconcile from persisted
    // history: reload the thread's messages over REST. The runtime stays
    // busy while the turn is still running so the UI keeps showing the
    // agent at work; otherwise it resets to idle.
    if (tid && (data.status === "unknown" || data.replay_incomplete)) {
      clearSendTimeout();
      const stillRunning = data.status === "running";
      set((state) =>
        threadRuntimeUpdate(state, tid, replayResetPatch(stillRunning))
      );
      void get()
        .loadMessages(tid)
        .catch((err) =>
          console.error("Failed to reload messages after chat resume:", err)
        );
    }
  } else if (data.type === "error") {
    // Clear the safety timeout on error
    clearSendTimeout();
    applyReducer((state) => applyError(state, data.message, tid), data);
  }
}
