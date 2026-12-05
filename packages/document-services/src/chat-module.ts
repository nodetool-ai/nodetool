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
  id: z.string().optional(),
  ensure_thread: z.boolean().optional(),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional()
});
export type ChatMessageCreateInput = z.infer<typeof chatMessageCreateInput>;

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

async function ownedThread(userId: string, id: string): Promise<Thread> {
  const thread = await Thread.find(userId, id);
  if (!thread) throw new ChatWriteRefusal("Thread not found");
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
  workflowId: string | null
): Promise<Thread> {
  const existing = await Thread.find(userId, id);
  if (existing) return existing;
  if (!isFullResourceId(id) || (await Thread.get<Thread>(id))) {
    throw new ChatWriteRefusal("Thread not found");
  }
  return Thread.create<Thread>({
    id,
    user_id: userId,
    workflow_id: workflowId,
    project_id: "default",
    title: ""
  });
}

async function createThread(
  userId: string,
  input: z.infer<typeof threadCreateInput>
): Promise<ThreadResponse> {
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
): Promise<MessageResponse> {
  let threadId = input.thread_id;
  if (threadId) {
    const thread = input.ensure_thread
      ? await ensureThread(userId, threadId, input.workflow_id ?? null)
      : await ownedThread(userId, threadId);
    threadId = thread.id;
  } else {
    const thread = await Thread.create<Thread>({
      user_id: userId,
      project_id: "default",
      workflow_id: input.workflow_id ?? null,
      title: "New Thread",
      kind: "chat"
    });
    threadId = thread.id;
  }
  // A user message keeps the id its client made, so the client can name the
  // turn later. An id that is not a full unused id is replaced.
  const keepId =
    input.id !== undefined && isFullResourceId(input.id) && !(await Message.find(input.id));
  const message = await Message.create<Message>({
    ...(keepId && { id: input.id }),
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
  });
  return toMessageRow(message);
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
      input: threadCreateInput,
      output: { trusted: true },
      run: (input: z.infer<typeof threadCreateInput>, ctx): Promise<ThreadResponse> =>
        createThread(ctx.caller.userId, input)
    },
    "threads.update": {
      shape: "call",
      effect: "write",
      input: threadUpdateInput,
      output: { trusted: true },
      async run(input: z.infer<typeof threadUpdateInput>, ctx): Promise<ThreadResponse> {
        const thread = await ownedThread(ctx.caller.userId, input.id);
        thread.title = input.title;
        await thread.save();
        return toThreadResponse(thread);
      }
    },
    /** Removes the thread with its messages and its memories. */
    "threads.delete": {
      shape: "call",
      effect: "write",
      input: threadDeleteInput,
      output: { trusted: true },
      async run(input: z.infer<typeof threadDeleteInput>, ctx): Promise<{ ok: true }> {
        const userId = ctx.caller.userId;
        // `input.id` may be a 12-character prefix. The deletes take the full id.
        const thread = await ownedThread(userId, input.id);
        await Message.deleteByThread(thread.id);
        await Memory.deleteByThread(userId, thread.id);
        await thread.delete();
        return { ok: true };
      }
    },
    "messages.create": {
      shape: "call",
      effect: "write",
      input: chatMessageCreateInput,
      output: { trusted: true },
      run: (input: ChatMessageCreateInput, ctx): Promise<MessageResponse> =>
        createMessage(ctx.caller.userId, input)
    }
  },
  errorOf(error) {
    if (!(error instanceof ChatWriteRefusal)) return undefined;
    return { code: "NotFound", message: error.message, status: error.status };
  }
});

export type ChatClient = NodeClient<typeof chat.procedures>;
