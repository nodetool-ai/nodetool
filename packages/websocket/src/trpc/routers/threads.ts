/**
 * Threads router — migrated from REST `/api/threads*`.
 *
 * Handlers previously lived inline in http-api.ts (`handleThreadsRoot`,
 * `handleThreadById`, `handleThreadSummarize`). The delete path cascades
 * to Message.delete() in batches of 100, mirroring the legacy behavior.
 */

import { Thread, Message, Memory, Project } from "@nodetool-ai/models";
import type { Thread as ThreadModel } from "@nodetool-ai/models";
import { ApiErrorCode } from "../../error-codes.js";
import { chatTurnRegistry } from "../../chat-turn-registry.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import {
  listInput,
  createInput,
  getInput,
  updateInput,
  deleteInput,
  deleteOutput,
  summarizeInput,
  summarizeOutput,
  type ThreadResponse
} from "@nodetool-ai/protocol/api-schemas/threads.js";
import {
  listOutput,
  threadResponse
} from "@nodetool-ai/protocol/schema-checks/threads.js";
import {
  isNonBlankString,
  isObjectLike,
  isString
} from "../../lib/wire-values.js";

/** Maximum length of a derived thread title before truncation. */
const THREAD_TITLE_MAX_LEN = 60;
/** Length of visible text when a title is truncated (max - "...".length). */
const THREAD_TITLE_TRUNC_LEN = THREAD_TITLE_MAX_LEN - 3;

function toThreadResponse(thread: ThreadModel): ThreadResponse {
  return {
    id: thread.id,
    user_id: thread.user_id,
    project_id: thread.project_id,
    workflow_id: thread.workflow_id ?? null,
    title: thread.title,
    kind: thread.kind,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
    etag: thread.getEtag()
  };
}

/**
 * Derive a short title from a thread's messages. Port of the legacy
 * `deriveThreadTitle` — scans up to 10 messages, pulls the first non-empty
 * user-visible text, truncates to THREAD_TITLE_MAX_LEN with "..." suffix,
 * falls back to "New Thread".
 */
async function deriveThreadTitle(threadId: string): Promise<string> {
  const [messages] = await Message.paginate(threadId, { limit: 10 });
  for (const msg of messages) {
    const content = msg.content;
    if (isNonBlankString(content)) {
      const text = content.trim().replace(/\s+/g, " ");
      return text.length > THREAD_TITLE_MAX_LEN
        ? text.slice(0, THREAD_TITLE_TRUNC_LEN) + "..."
        : text;
    }
    if (Array.isArray(content)) {
      for (const part of content) {
        if (
          isObjectLike(part) &&
          "type" in part &&
          part.type === "text" &&
          "text" in part &&
          isString(part.text)
        ) {
          const text = (part.text as string)
            .trim()
            .replace(/\s+/g, " ");
          if (text.length > 0) {
            return text.length > THREAD_TITLE_MAX_LEN
              ? text.slice(0, THREAD_TITLE_TRUNC_LEN) + "..."
              : text;
          }
        }
      }
    }
  }
  return "New Thread";
}

export const threadsRouter = router({
  create: protectedProcedure
    .input(createInput)
    .output(threadResponse)
    .mutation(async ({ ctx, input }) => {
      if (input.project_id !== "default") {
        await Project.requireOwned(ctx.userId, input.project_id);
      }
      const thread = await Thread.create({
        user_id: ctx.userId,
        project_id: input.project_id,
        workflow_id: input.workflow_id ?? null,
        title: input.title ?? "",
        kind: input.kind
      });
      return toThreadResponse(thread);
    }),

  list: protectedProcedure
    .input(listInput)
    .output(listOutput)
    .query(async ({ ctx, input }) => {
      // The chat list filters by project, and nothing asks for the loose
      // bucket. Claim loose threads for Personal first, as documents.index does.
      await Project.migrateToPersonal(ctx.userId);
      const page: Parameters<typeof Thread.paginate>[1] = {
        limit: input.limit,
        startKey: input.cursor,
        reverse: input.reverse
      };
      if (input.project_id !== undefined) page.projectId = input.project_id;
      if (input.workflow_id !== undefined) {
        page.workflowId = input.workflow_id;
      }
      const [threads, cursor] = await Thread.paginate(ctx.userId, page);
      return {
        threads: threads.map((t) => toThreadResponse(t)),
        next: cursor || null
      };
    }),

  get: protectedProcedure
    .input(getInput)
    .output(threadResponse)
    .query(async ({ ctx, input }) => {
      const thread = await Thread.find(ctx.userId, input.id);
      if (!thread) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
      }
      return toThreadResponse(thread);
    }),

  update: protectedProcedure
    .input(updateInput)
    .output(threadResponse)
    .mutation(async ({ ctx, input }) => {
      const thread = await Thread.find(ctx.userId, input.id);
      if (!thread) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
      }
      thread.title = input.title;
      await thread.save();
      return toThreadResponse(thread);
    }),

  delete: protectedProcedure
    .input(deleteInput)
    .output(deleteOutput)
    .mutation(async ({ ctx, input }) => {
      const thread = await Thread.find(ctx.userId, input.id);
      if (!thread) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
      }
      // A turn still running would keep writing messages and memories into
      // the deleted thread, so it stops first.
      // Everything below keys on the full id: `input.id` may be a 12-character
      // prefix, which these exact matches would miss.
      chatTurnRegistry.abortThreads(ctx.userId, new Set([thread.id]));
      // Delete all messages in the thread
      await Message.deleteByThread(thread.id);
      // Drop the thread's durable memories along with it so per-conversation
      // memory doesn't outlive the conversation.
      await Memory.deleteByThread(ctx.userId, thread.id);
      await thread.delete();
      return { ok: true as const };
    }),

  summarize: protectedProcedure
    .input(summarizeInput)
    .output(summarizeOutput)
    .mutation(async ({ ctx, input }) => {
      const thread = await Thread.find(ctx.userId, input.id);
      if (!thread) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Thread not found");
      }
      const title = await deriveThreadTitle(input.id);
      thread.title = title;
      await thread.save();
      return { title };
    })
});
