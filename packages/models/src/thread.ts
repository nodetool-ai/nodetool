/**
 * Thread model – conversation thread container.
 *
 * Port of Python's `nodetool.models.thread`.
 */

import { eq, and, gt, lt, desc, asc } from "drizzle-orm";
import { projectScopeCondition } from "./project-scope.js";
import { DBModel, createTimeOrderedUuid } from "./base-model.js";
import { getPortableDb } from "./db-runtime.js";
import { eraseRunTraceParentForModelDeletion } from "./run-trace.js";
import { threads } from "./schema/threads.js";

/** A conversation, or a Create session whose takes are generations. */
export type ThreadKind = "chat" | "create";

export class Thread extends DBModel {
  static override table = threads;

  declare id: string;
  declare user_id: string;
  declare workflow_id: string | null;
  declare project_id: string;
  declare title: string;
  declare kind: ThreadKind;
  declare created_at: string;
  declare updated_at: string;

  override async delete(): Promise<void> {
    await eraseRunTraceParentForModelDeletion({ kind: "thread", id: this.id });
    await super.delete();
    await eraseRunTraceParentForModelDeletion({ kind: "thread", id: this.id });
  }

  constructor(data: Record<string, unknown>) {
    super(data);
    const now = new Date().toISOString();
    this.id ??= createTimeOrderedUuid();
    this.workflow_id ??= null;
    this.project_id ??= "default";
    this.title ??= "";
    this.kind ??= "chat";
    this.created_at ??= now;
    this.updated_at ??= now;
  }

  override beforeSave(): void {
    this.updated_at = new Date().toISOString();
  }

  /** Find a thread by id, scoped to the user. */
  static async find(userId: string, threadId: string): Promise<Thread | null> {
    return Thread.getForUser<Thread>(userId, threadId);
  }

  /**
   * Paginate threads for a user. When `workflowId` is provided, only threads
   * bound to that workflow are returned (used by the node editor to scope its
   * thread list to the open workflow).
   */
  static async paginate(
    userId: string,
    opts: {
      limit?: number;
      startKey?: string;
      reverse?: boolean;
      workflowId?: string;
      projectId?: string;
    } = {}
  ): Promise<[Thread[], string]> {
    const {
      limit = 50,
      reverse = true,
      workflowId,
      projectId,
      startKey
    } = opts;
    const db = getPortableDb();
    const conditions = [eq(threads.user_id, userId)];
    if (workflowId !== undefined) {
      conditions.push(eq(threads.workflow_id, workflowId));
    }
    if (projectId !== undefined) {
      conditions.push(
        projectScopeCondition(threads.project_id, userId, projectId)
      );
    }
    // Seek past the cursor row so following `next` advances the page. Without
    // this the same first page was returned forever while still advertising a
    // cursor.
    if (startKey) {
      const cursorRow = await Thread.get<Thread>(startKey);
      if (cursorRow && cursorRow.user_id === userId) {
        conditions.push(
          reverse
            ? lt(threads.updated_at, cursorRow.updated_at)
            : gt(threads.updated_at, cursorRow.updated_at)
        );
      }
    }
    const where = conditions.length === 1 ? conditions[0] : and(...conditions);
    const rows = await db
      .select()
      .from(threads)
      .where(where)
      .orderBy(reverse ? desc(threads.updated_at) : asc(threads.updated_at))
      .limit(limit + 1);

    const items = rows.map((r: Record<string, unknown>) => new Thread(r));
    if (items.length <= limit) return [items, ""];
    items.pop();
    const cursor = items[items.length - 1]?.id ?? "";
    return [items, cursor];
  }

  static async listByProject(
    userId: string,
    projectId: string
  ): Promise<Thread[]> {
    const db = getPortableDb();
    const rows = await db
      .select()
      .from(threads)
      .where(
        and(eq(threads.user_id, userId), eq(threads.project_id, projectId))
      );
    return rows.map((row) => new Thread(row));
  }
}
