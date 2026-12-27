/**
 * The `chat` service module: the writes of chat threads and their messages.
 * The Host's write instance bundles it beside `documents` and `settings`, so
 * a chat with no server stores the rows a server stores. The rules are the
 * rules of the server's `threads` and `messages` routers and of its chat
 * turn (`saveMessageToDb`).
 */

import { z } from "zod";
import { Memory, Message, Project, Thread } from "@nodetool-ai/models/documents";
import { isFullResourceId } from "@nodetool-ai/protocol";
import { defineModule, type NodeClient } from "@nodetool-ai/service-module";
import {
  createInput as threadCreateInput,
  deleteInput as threadDeleteInput,
  updateInput as threadUpdateInput,
  type ThreadResponse
} from "@nodetool-ai/protocol/api-schemas/threads.js";
import {
  createInput as messageCreateInput,
  type MessageResponse
} from "@nodetool-ai/protocol/api-schemas/messages.js";
import { toThreadResponse } from "./reads/threads.js";
import { ScopeDenied, scopeField, writeScope, type WriteScope } from "./write-scope.js";

/** A write the caller may not make. A row of another user reads as missing. */
export class ChatWriteRefusal extends Error {
  readonly status = 404;
}

/**
 * The input of the `messages` router, and the fields a chat turn stores with
 * a message: the id the client made for a user message, and the provider and
 * model that answered. With `ensure_thread`, a `thread_id` that no thread
 * holds gets a thread of the caller, as the first message of a chat turn does.
 */
export const chatMessageCreateInput = messageCreateInput.extend({
  ...scopeField,
  id: z.string().optional(),
  ensure_thread: z.boolean().optional(),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional()
});
export type ChatMessageCreateInput = z.infer<typeof chatMessageCreateInput>;

/** The thread inputs of the server's router with the `scope` of a limited session. */
export const chatThreadCreateInput = threadCreateInput.extend(scopeField);
export const chatThreadUpdateInput = threadUpdateInput.extend(scopeField);
export const chatThreadDeleteInput = threadDeleteInput.extend(scopeField);

/** A stored message with the project of its thread, which the change event names. */
export type ChatMessageRow = MessageResponse & { project_id: string };

/**
 * A stored message in the shape `messages.list` of the server answers. The
 * content is the stored value: media URLs are the host's work.
 */
export function toMessageRow(message: Message): MessageResponse {
  return {
    type: "message",
    id: message.id,
    user_id: message.user_id,
    thread_id: message.thread_id,
    role: message.role,
    name: message.name ?? null,
    content: message.content,
    tool_calls: message.tool_calls,
    tool_call_id: message.tool_call_id ?? null,
    provider: message.provider ?? null,
    model: message.model ?? null,
    cost: message.cost ?? null,
    workflow_id: message.workflow_id ?? null,
    agent_execution_id: message.agent_execution_id ?? null,
    execution_event_type: message.execution_event_type ?? null,
    workflow_target: message.workflow_target ?? null,
    media_generation: message.media_generation ?? null,
    created_at: message.created_at,
    // A message is never edited, so its creation time is its last change.
    updated_at: message.created_at
  };
}

async function ownedThread(userId: string, id: string, scope: WriteScope): Promise<Thread> {
  const thread = await Thread.find(userId, id);
  if (!thread) throw new ChatWriteRefusal("Thread not found");
  scope.require(thread.project_id, "the thread");
  return thread;
}

/**
 * The caller's thread with this id, made when no thread holds the id. An id
 * of another user's thread is refused: making it again would hand that
 * thread and its history to the caller.
 */
async function ensureThread(
  userId: string,
  id: string,
  workflowId: string | null,
  scope: WriteScope
): Promise<Thread> {
  const existing = await Thread.find(userId, id);
  if (existing) {
    scope.require(existing.project_id, "the thread");
    return existing;
  }
  if (!isFullResourceId(id)) {
    throw new ChatWriteRefusal("Thread not found");
  }
  scope.require("default", "the new thread");
  const candidate = new Thread({
    id,
    user_id: userId,
    workflow_id: workflowId,
    project_id: "default",
    title: ""
  });
  if (await candidate.insertIfAbsent()) {
    return candidate;
  }
  // Another writer took this id before our insert landed; only return it if
  // it belongs to the caller.
  const raced = await Thread.find(userId, id);
  if (!raced) {
    throw new ChatWriteRefusal("Thread not found");
  }
  scope.require(raced.project_id, "the thread");
  return raced;
}

async function createThread(
  userId: string,
  input: z.infer<typeof chatThreadCreateInput>
): Promise<ThreadResponse> {
  const scope = writeScope(userId, input.scope);
  scope.require(input.project_id, "the new thread");
  if (input.project_id === `personal:${userId}`) {
    await Project.ensurePersonal(userId);
  } else if (input.project_id !== "default" && !(await Project.findOwned(userId, input.project_id))) {
    throw new ChatWriteRefusal("Project not found");
  }
  const thread = await Thread.create<Thread>({
    user_id: userId,
    project_id: input.project_id,
    workflow_id: input.workflow_id ?? null,
    title: input.title ?? "",
    kind: input.kind
  });
  return toThreadResponse(thread);
}

async function createMessage(
  userId: string,
  input: ChatMessageCreateInput
): Promise<ChatMessageRow> {
  const scope = writeScope(userId, input.scope);
  let thread: Thread;
  if (input.thread_id) {
    thread = input.ensure_thread
      ? await ensureThread(userId, input.thread_id, input.workflow_id ?? null, scope)
      : await ownedThread(userId, input.thread_id, scope);
  } else {
    scope.require("default", "the new thread");
    thread = await Thread.create<Thread>({
      user_id: userId,
      project_id: "default",
      workflow_id: input.workflow_id ?? null,
      title: "New Thread",
      kind: "chat"
    });
  }
  const threadId = thread.id;
  // A user message keeps the id its client made when unused, via insertIfAbsent
  // so a concurrent or foreign row with that id can never be overwritten.
  const messageData = {
    user_id: userId,
    thread_id: threadId,
    role: input.role,
    name: input.name ?? null,
    content: input.content ?? null,
    tool_calls: input.tool_calls ?? null,
    tool_call_id: input.tool_call_id ?? null,
    workflow_id: input.workflow_id ?? null,
    provider: input.provider ?? null,
    model: input.model ?? null
  };
  let message: Message | null = null;
  if (input.id !== undefined && isFullResourceId(input.id)) {
    const candidate = new Message({ id: input.id, ...messageData });
    if (await candidate.insertIfAbsent()) {
      message = candidate;
    }
  }
  if (!message) {
    message = await Message.create<Message>(messageData);
  }
  // A message has no project column: its project is the project of its thread.
  return { ...toMessageRow(message), project_id: scope.projectOf(thread.project_id) };
}

export const chat = defineModule({
  name: "chat",
  version: 1,
  hostApi: 1,
  concurrency: "serial",
  needs: { db: "write" },
  procedures: {
    "threads.create": {
      shape: "call",
      effect: "write",
      input: chatThreadCreateInput,
      output: { trusted: true },
      run: (input: z.infer<typeof chatThreadCreateInput>, ctx): Promise<ThreadResponse> =>
        createThread(ctx.caller.userId, input)
    },
    "threads.update": {
      shape: "call",
      effect: "write",
      input: chatThreadUpdateInput,
      output: { trusted: true },
      async run(input: z.infer<typeof chatThreadUpdateInput>, ctx): Promise<ThreadResponse> {
        const scope = writeScope(ctx.caller.userId, input.scope);
        const thread = await ownedThread(ctx.caller.userId, input.id, scope);
        thread.title = input.title;
        await thread.save();
        return toThreadResponse(thread);
      }
    },
    /** Removes the thread with its messages and its memories. Answers its project for the change event. */
    "threads.delete": {
      shape: "call",
      effect: "write",
      input: chatThreadDeleteInput,
      output: { trusted: true },
      async run(
        input: z.infer<typeof chatThreadDeleteInput>,
        ctx
      ): Promise<{ ok: true; id: string; project_id: string }> {
        const userId = ctx.caller.userId;
        const scope = writeScope(userId, input.scope);
        // `input.id` may be a 12-character prefix. The deletes take the full id.
        const thread = await ownedThread(userId, input.id, scope);
        await Message.deleteByThread(thread.id);
        await Memory.deleteByThread(userId, thread.id);
        await thread.delete();
        return { ok: true, id: thread.id, project_id: scope.projectOf(thread.project_id) };
      }
    },
    "messages.create": {
      shape: "call",
      effect: "write",
      input: chatMessageCreateInput,
      output: { trusted: true },
      run: (input: ChatMessageCreateInput, ctx): Promise<ChatMessageRow> =>
        createMessage(ctx.caller.userId, input)
    }
  },
  errorOf(error) {
    if (error instanceof ScopeDenied) return { code: "NotGranted", message: error.message };
    if (!(error instanceof ChatWriteRefusal)) return undefined;
    return { code: "NotFound", message: error.message, status: error.status };
  }
});

export type ChatClient = NodeClient<typeof chat.procedures>;
