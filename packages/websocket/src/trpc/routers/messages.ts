/**
 * Messages router — migrated from REST `/api/messages*`.
 *
 * User ownership is enforced in every procedure — a message whose `user_id`
 * doesn't match `ctx.userId` is indistinguishable from a missing one (both
 * throw NOT_FOUND) to avoid leaking existence.
 */

import { Message, Thread } from "@nodetool-ai/models";
import type { Message as MessageModel } from "@nodetool-ai/models";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import { resolveContentUrls } from "../../resolve-media-urls.js";
import {
  listInput,
  getInput,
  createInput,
  rewindInput,
  rewindOutput,
  versionsInput,
  versionsOutput,
  switchVersionInput,
  switchVersionOutput,
  type MessageResponse
} from "@nodetool-ai/protocol/api-schemas/messages.js";
import {
  listOutput,
  messageResponse
} from "@nodetool-ai/protocol/schema-checks/messages.js";

async function toMessageResponse(
  msg: MessageModel
): Promise<MessageResponse> {
  return {
    type: "message" as const,
    id: msg.id,
    user_id: msg.user_id,
    thread_id: msg.thread_id,
    role: msg.role,
    name: msg.name ?? null,
    content: await resolveContentUrls(
      msg.content,
      msg.user_id
    ),
    tool_calls: msg.tool_calls,
    tool_call_id: msg.tool_call_id ?? null,
    provider: msg.provider ?? null,
    model: msg.model ?? null,
    cost: msg.cost ?? null,
    workflow_id: msg.workflow_id ?? null,
    agent_execution_id: msg.agent_execution_id ?? null,
    execution_event_type: msg.execution_event_type ?? null,
    workflow_target: msg.workflow_target ?? null,
    media_generation: msg.media_generation ?? null,
    created_at: msg.created_at,
    // A message is never edited, and `nodetool_messages` has carried no
    // `updated_at` column since it was created, so the response reports the
    // creation time as the last-modified time.
    updated_at: msg.created_at
  };
}

export const messagesRouter = router({
  list: protectedProcedure
    .input(listInput)
    .output(listOutput)
    .query(async ({ ctx, input }) => {
      const [msgs, cursor] = await Message.paginate(input.thread_id, {
        limit: input.limit,
        startKey: input.cursor,
        reverse: input.reverse
      });
      // Verify user ownership — legacy handler short-circuits on the first
      // mismatch and returns 404. Mirror that exactly.
      for (const msg of msgs) {
        if (msg.user_id !== ctx.userId) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Message not found");
        }
      }
      return {
        messages: await Promise.all(msgs.map((m) => toMessageResponse(m))),
        next: cursor || null
      };
    }),

  get: protectedProcedure
    .input(getInput)
    .output(messageResponse)
    .query(async ({ ctx, input }) => {
      const msg = await Message.find(input.id);
      if (!msg || msg.user_id !== ctx.userId) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Message not found");
      }
      return toMessageResponse(msg);
    }),

  create: protectedProcedure
    .input(createInput)
    .output(messageResponse)
    .mutation(async ({ ctx, input }) => {
      let threadId = input.thread_id;
      if (threadId) {
        const thread = await Thread.find(ctx.userId, threadId);
        if (!thread) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
        }
        threadId = thread.id;
      } else {
        const thread = await Thread.create({
          user_id: ctx.userId,
          project_id: "default",
          workflow_id: input.workflow_id ?? null,
          title: "New Thread",
          kind: "chat"
        });
        threadId = thread.id;
      }
      const msg = await Message.create<MessageModel>({
        user_id: ctx.userId,
        thread_id: threadId,
        role: input.role,
        name: input.name ?? null,
        content: input.content ?? null,
        tool_calls: input.tool_calls ?? null,
        tool_call_id: input.tool_call_id ?? null,
        workflow_id: input.workflow_id ?? null
      });
      return toMessageResponse(msg);
    }),

  rewind: protectedProcedure
    .input(rewindInput)
    .output(rewindOutput)
    .mutation(async ({ ctx, input }) => {
      const thread = await Thread.find(ctx.userId, input.thread_id);
      if (!thread) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
      }
      const deleted = await Message.rewind(input.thread_id, input.message_id);
      if (deleted === null) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Message not found");
      }
      return { deleted_ids: deleted };
    }),

  versions: protectedProcedure
    .input(versionsInput)
    .output(versionsOutput)
    .query(async ({ ctx, input }) => {
      const thread = await Thread.find(ctx.userId, input.thread_id);
      if (!thread) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
      }
      return { forks: await Message.versions(input.thread_id) };
    }),

  switchVersion: protectedProcedure
    .input(switchVersionInput)
    .output(switchVersionOutput)
    .mutation(async ({ ctx, input }) => {
      const thread = await Thread.find(ctx.userId, input.thread_id);
      if (!thread) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
      }
      const switched = await Message.switchVersion(
        input.thread_id,
        input.after,
        input.branch_id
      );
      if (!switched) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Version not found");
      }
      return { ok: true as const };
    })
});
