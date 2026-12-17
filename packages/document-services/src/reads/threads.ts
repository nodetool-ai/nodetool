/** Thread reads shared by the tRPC router and the read guest. */

import { Thread } from "@nodetool-ai/models/reads";
import type {
  ListInput,
  ListOutput,
  ThreadResponse
} from "@nodetool-ai/protocol/api-schemas/threads.js";
import { inIdOrder, underPersonal } from "./scope.js";

export function toThreadResponse(thread: Thread): ThreadResponse {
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

/** One of the caller's threads, by full id or 12-character prefix. */
export async function getThread(
  userId: string,
  id: string
): Promise<ThreadResponse | null> {
  const thread = await Thread.find(userId, id);
  return thread ? toThreadResponse(underPersonal(thread)) : null;
}

/** The caller's threads with these full ids. */
export async function getThreads(
  userId: string,
  ids: readonly string[]
): Promise<ThreadResponse[]> {
  const rows = (await Thread.getMany<Thread>(ids)).filter(
    (thread) => thread.user_id === userId
  );
  return inIdOrder(ids, rows).map((thread) => toThreadResponse(underPersonal(thread)));
}

/** One page of the caller's threads. */
export async function listThreads(
  userId: string,
  input: ListInput
): Promise<ListOutput> {
  const page: Parameters<typeof Thread.paginate>[1] = {
    limit: input.limit,
    startKey: input.cursor,
    reverse: input.reverse
  };
  if (input.project_id !== undefined) page.projectId = input.project_id;
  if (input.workflow_id !== undefined) page.workflowId = input.workflow_id;
  const [threads, cursor] = await Thread.paginate(userId, page);
  return {
    threads: threads.map((thread) => toThreadResponse(underPersonal(thread))),
    next: cursor || null
  };
}
