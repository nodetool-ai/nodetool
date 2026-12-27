/**
 * Message reads shared by the tRPC router and the read guest. They answer
 * model rows: the response resolves media URLs in the content, which is the
 * host's work.
 */

import { Message, Thread } from "@nodetool-ai/models/reads";
import type { ListInput } from "@nodetool-ai/protocol/api-schemas/messages.js";
import { inIdOrder } from "./scope.js";

/** One of the caller's messages. Another user's message reads as missing. */
export async function getMessage(userId: string, id: string): Promise<Message | null> {
  const message = await Message.find(id);
  return message && message.user_id === userId ? message : null;
}

/** The caller's messages with these full ids. */
export async function getMessages(
  userId: string,
  ids: readonly string[]
): Promise<Message[]> {
  const rows = (await Message.getMany<Message>(ids)).filter(
    (message) => message.user_id === userId
  );
  return inIdOrder(ids, rows);
}

/**
 * One page of a thread's live messages, or null when the thread or a message
 * on the page is another user's. An empty page then tells nothing either.
 */
export async function listMessages(
  userId: string,
  input: ListInput
): Promise<{ messages: Message[]; next: string | null } | null> {
  const thread = await Thread.get<Thread>(input.thread_id);
  if (thread && thread.user_id !== userId) return null;
  const [messages, cursor] = await Message.paginate(thread?.id ?? input.thread_id, {
    limit: input.limit,
    startKey: input.cursor,
    reverse: input.reverse
  });
  if (messages.some((message) => message.user_id !== userId)) return null;
  return { messages, next: cursor || null };
}
