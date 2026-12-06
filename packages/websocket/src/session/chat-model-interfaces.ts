/**
 * The Drizzle side of the store port methods that a chat turn adds to the
 * thread, message and project methods (docs/plans/native-apps/sidecar.md,
 * section 5). Each method's contract and its daemon mapping are on the port,
 * in `@nodetool-ai/runtime-core`. The daemon side is `packages/daemon-store`.
 */
import {
  COMPACTION_EVENT_TYPE,
  Job,
  Memory,
  Message,
  Prediction,
  Project,
  Skill,
  Thread,
  Workflow,
  registerRunTraceParents,
  settleRunTrace,
  threadHasTraceContentTools
} from "@nodetool-ai/models";
import { isFullResourceId } from "@nodetool-ai/protocol";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

type ChatModelInterfaces = Pick<
  ProcessingContextModelInterfaces,
  | "getThreadProject"
  | "ownsProject"
  | "createChatMessage"
  | "createCompactionRecord"
  | "setMessageTurnContext"
  | "threadUsesTools"
  | "listMemories"
  | "listSkills"
  | "listThreadGenerations"
  | "getRunnableWorkflow"
  | "createJob"
  | "updateJob"
  | "registerRunTraceParents"
  | "settleRunTrace"
>;

type StoredMessage = Awaited<
  ReturnType<NonNullable<ProcessingContextModelInterfaces["createChatMessage"]>>
>;

/**
 * Refuse a thread that another user owns. Its history loads by thread id
 * alone, so a message in it would reach that user's model context.
 */
async function requireOwnThread(userId: string, threadId: string): Promise<void> {
  const thread = await Thread.get<Thread>(threadId);
  if (thread && thread.user_id !== userId) {
    throw new Error("Thread not found");
  }
}

function chatMessageRecord(message: Message): StoredMessage {
  return {
    id: message.id,
    user_id: message.user_id,
    thread_id: message.thread_id,
    role: message.role,
    name: message.name,
    content: message.content,
    tool_calls: message.tool_calls,
    tool_call_id: message.tool_call_id,
    input_files: message.input_files,
    output_files: message.output_files,
    provider: message.provider,
    model: message.model,
    cost: message.cost,
    workflow_id: message.workflow_id,
    graph: message.graph,
    tools: message.tools,
    collections: message.collections,
    agent_mode: message.agent_mode,
    help_mode: message.help_mode,
    agent_execution_id: message.agent_execution_id,
    execution_event_type: message.execution_event_type,
    workflow_target: message.workflow_target,
    media_generation: message.media_generation,
    provider_session: message.provider_session,
    turn_context: message.turn_context,
    created_at: message.created_at
  };
}

export function chatModelInterfaces(): ChatModelInterfaces {
  return {
    getThreadProject: async ({ userId, threadId }) => {
      const project = await Project.findByThread(userId, threadId);
      return project ? project.toResponse() : null;
    },
    ownsProject: async ({ userId, projectId }) => {
      // Personal is created lazily, so a client that names it before
      // anything saved to it still owns it.
      if (projectId === `personal:${userId}`) {
        await Project.ensurePersonal(userId);
        return true;
      }
      return (await Project.findOwned(userId, projectId)) !== null;
    },
    createChatMessage: async ({ userId, message }) => {
      await requireOwnThread(userId, message.thread_id);
      const { id, ...columns } = message;
      // `create` upserts on the primary key, so an id that any user's
      // message holds is replaced rather than overwriting that message.
      const keep =
        id !== undefined && isFullResourceId(id) && !(await Message.find(id));
      const created = await Message.create<Message>({
        ...columns,
        ...(keep && { id }),
        user_id: userId
      });
      return chatMessageRecord(created);
    },
    createCompactionRecord: async ({ userId, threadId, content, tools, createdAt }) => {
      await requireOwnThread(userId, threadId);
      const created = await Message.create<Message>({
        thread_id: threadId,
        user_id: userId,
        role: "user",
        execution_event_type: COMPACTION_EVENT_TYPE,
        content,
        tools,
        ...(createdAt !== undefined && { created_at: createdAt })
      });
      return chatMessageRecord(created);
    },
    setMessageTurnContext: async ({ userId, id, turnContext }) => {
      const message = await Message.find(id);
      if (!message || message.user_id !== userId) return false;
      message.turn_context = turnContext;
      await message.save();
      return true;
    },
    threadUsesTools: ({ userId, threadId, toolNames }) =>
      threadHasTraceContentTools(userId, threadId, toolNames),
    listMemories: async ({ userId, limit }) =>
      (await Memory.list(userId, { limit })).map((memory) => ({
        id: memory.id,
        thread_id: memory.thread_id,
        kind: memory.kind,
        title: memory.title,
        content: memory.content,
        resources: memory.resources,
        created_at: memory.created_at
      })),
    listSkills: async ({ userId, limit }) =>
      (await Skill.listByUser(userId, limit)).map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        content: skill.content,
        updated_at: skill.updated_at
      })),
    listThreadGenerations: async ({ userId, threadId, limit }) => {
      const [rows, next] = await Prediction.listGenerations(userId, {
        threadId,
        limit
      });
      return {
        generations: rows.map((row) => ({
          id: row.id,
          status: row.status,
          model: row.model,
          capability: row.capability ?? null,
          tool_call_id: row.tool_call_id ?? null,
          asset_ids: row.asset_ids ?? null,
          created_at: row.created_at ?? null
        })),
        hasMore: next !== ""
      };
    },
    getRunnableWorkflow: async ({ userId, id }) => {
      const workflow = await Workflow.find(userId, id);
      if (!workflow) return null;
      const { nodes, edges } = workflow.getGraph();
      return {
        id: workflow.id,
        name: workflow.name,
        run_mode: workflow.run_mode ?? null,
        graph: { nodes, edges }
      };
    },
    createJob: async ({ userId, job }) => {
      await Job.create({ ...job, user_id: userId });
    },
    updateJob: async ({ userId, id, set, unlessStatus }) => {
      const job = await Job.find(userId, id);
      if (!job) return { ok: false, error: "not_found" };
      if (unlessStatus?.includes(job.status)) {
        return { ok: false, error: "conflict" };
      }
      Object.assign(job, set);
      await job.save();
      return { ok: true };
    },
    registerRunTraceParents: ({ userId, runId, parents }) =>
      registerRunTraceParents(userId, runId, [...parents]),
    settleRunTrace: ({ userId, runId, outcome }) =>
      settleRunTrace(userId, runId, outcome)
  };
}
