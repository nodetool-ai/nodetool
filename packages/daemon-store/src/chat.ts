/**
 * The chat turn methods of the store port that the daemon serves today
 * (sidecar.md section 5): the project of a thread, the ownership check of a
 * project, chat messages, the tool check of a thread's history, the
 * generations of a thread and a workflow to run. Memories, skills, jobs,
 * compaction records, turn context and run traces have no daemon rows yet
 * (gaps C3, C8 and C10), so the store leaves those methods unset and a turn
 * runs without them.
 */
import { isRecord, type ProviderSession } from "@nodetool-ai/protocol";
import type { ProjectRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import type {
  ChatMessageRecord,
  ChatTurnContextSection,
  ProcessingContextModelInterfaces,
  ThreadGenerationRecord
} from "@nodetool-ai/runtime-core";

import { pageOf } from "./models.js";
import { eq } from "./rows.js";
import {
  codeOf,
  defined,
  nextIsoAfter,
  numberOrNull,
  payloadRow,
  recordOrNull,
  stringsOrNull,
  text,
  textOrNull,
  trusted,
  type DaemonCall,
  type Row
} from "./wire.js";

const STORE_GENERIC_CAPABILITY = "store.generic.v1";
const HEX_32 = /^[0-9a-f]{32}$/;

function validMessageId(value: unknown): string | undefined {
  return typeof value === "string" && HEX_32.test(value) ? value : undefined;
}

export interface ChatMethodsOptions {
  supports?: (capability: string) => boolean;
  newId?: () => string;
  now?: () => Date;
}

type ChatMethods = Pick<
  ProcessingContextModelInterfaces,
  | "getThreadProject"
  | "ownsProject"
  | "createChatMessage"
  | "threadUsesTools"
  | "listThreadGenerations"
  | "getRunnableWorkflow"
>;

/** The rows of one page of a thread's messages that the tool check reads. */
const MESSAGE_PAGE = 500;
/** The largest page `rows.list` answers for a generic kind. */
const MAX_GENERIC_PAGE = 1000;
/** The prediction columns a chat prompt shows. */
const THREAD_GENERATION_COLUMNS = ["status", "model", "capability", "tool_call_id", "asset_ids", "created_at"];

function turnContextOf(row: Row): ChatTurnContextSection[] | null {
  const value = row.turn_context;
  if (!Array.isArray(value)) return null;
  const sections = value.filter(
    (entry): entry is ChatTurnContextSection => isRecord(entry) && typeof entry.key === "string" && typeof entry.text === "string"
  );
  return sections.length > 0 ? sections : null;
}

/** A message row of the daemon, as the port's record. Absent columns read as null. */
export function chatMessageOf(row: Row): ChatMessageRecord {
  const content = row.content;
  const listOrNull = (key: string): unknown[] | null => {
    const value = row[key];
    return Array.isArray(value) ? value : null;
  };
  const flag = (key: string): boolean | null => {
    const value = row[key];
    return typeof value === "boolean" ? value : null;
  };
  return {
    id: text(row, "id"),
    user_id: text(row, "user_id"),
    thread_id: text(row, "thread_id"),
    role: text(row, "role"),
    name: textOrNull(row, "name"),
    content: typeof content === "string" || Array.isArray(content) || isRecord(content) ? content : null,
    tool_calls: listOrNull("tool_calls"),
    tool_call_id: textOrNull(row, "tool_call_id"),
    input_files: listOrNull("input_files"),
    output_files: listOrNull("output_files"),
    provider: textOrNull(row, "provider"),
    model: textOrNull(row, "model"),
    cost: numberOrNull(row, "cost"),
    workflow_id: textOrNull(row, "workflow_id"),
    graph: recordOrNull(row, "graph"),
    tools: stringsOrNull(row, "tools"),
    collections: stringsOrNull(row, "collections"),
    agent_mode: flag("agent_mode"),
    help_mode: flag("help_mode"),
    agent_execution_id: textOrNull(row, "agent_execution_id"),
    execution_event_type: textOrNull(row, "execution_event_type"),
    workflow_target: textOrNull(row, "workflow_target"),
    media_generation: recordOrNull(row, "media_generation"),
    provider_session: isRecord(row.provider_session) ? trusted<ProviderSession>(row.provider_session) : null,
    turn_context: turnContextOf(row),
    created_at: text(row, "created_at")
  };
}

/**
 * Whether a message names one of `names`: as its own name, as the name or
 * function name of a tool call, or in the tools of a compaction record.
 */
function namesTool(message: Row, names: ReadonlySet<string>): boolean {
  if (names.has(text(message, "name"))) return true;
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls.filter(isRecord) : [];
  for (const call of calls) {
    if (typeof call.name === "string" && names.has(call.name)) return true;
    if (isRecord(call.function) && typeof call.function.name === "string" && names.has(call.function.name)) return true;
  }
  if (message.execution_event_type !== "compaction") return false;
  return (stringsOrNull(message, "tools") ?? []).some((tool) => names.has(tool));
}

function threadGenerationOf(row: Row): ThreadGenerationRecord {
  return {
    id: text(row, "id"),
    status: text(row, "status"),
    model: text(row, "model"),
    capability: textOrNull(row, "capability"),
    tool_call_id: textOrNull(row, "tool_call_id"),
    asset_ids: stringsOrNull(row, "asset_ids"),
    created_at: textOrNull(row, "created_at")
  };
}

export function chatMethods(call: DaemonCall, ownerId: string, options: ChatMethodsOptions = {}): ChatMethods {
  const personal = `personal:${ownerId}`;
  const supports = options.supports ?? (() => false);
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID().replaceAll("-", ""));
  const now = options.now ?? (() => new Date());
  const row = async (kind: string, id: string): Promise<Row | null> => {
    if (!id) return null;
    const reply = await call("rows.get", { kind, id });
    return isRecord(reply.payload) ? reply.payload : null;
  };
  const createChatMessageLegacy = async (
    message: Parameters<NonNullable<ChatMethods["createChatMessage"]>>[0]["message"]
  ): Promise<ChatMessageRecord> => {
    if (message.execution_event_type) {
      throw new Error("The daemon stores no execution_event_type on a message (gap C8)");
    }
    const body = defined({
      id: validMessageId(message.id),
      thread_id: message.thread_id,
      role: message.role,
      name: message.name,
      content: message.content ?? null,
      tool_calls: message.tool_calls,
      tool_call_id: message.tool_call_id,
      workflow_id: message.workflow_id,
      provider: message.provider,
      model: message.model
    });
    const stored = payloadRow(await call("messages.create", {}, body));
    if (!stored) throw new Error("messages.create answered no row");
    return chatMessageOf(stored);
  };
  return {
    async getThreadProject({ threadId }) {
      const thread = await row("thread", threadId);
      if (!thread) return null;
      // The daemon answers a loose thread with the Personal id, so only
      // another id names the thread's own project.
      const projectId = text(thread, "project_id");
      if (projectId && projectId !== personal) {
        return trusted<ProjectRow | null>(await row("project", projectId));
      }
      for (const archived of [false, true]) {
        const page = pageOf(await call("rows.list", { kind: "project", query: { archived } }));
        const owner = page.rows.find((project) => text(project, "thread_id") === threadId);
        if (owner) return trusted<ProjectRow>(owner);
      }
      return null;
    },
    async ownsProject({ projectId }) {
      // The store serves its owner only, so Personal is the owner's.
      if (projectId === personal) return true;
      return (await row("project", projectId)) !== null;
    },
    async createChatMessage({ message }) {
      if (!supports(STORE_GENERIC_CAPABILITY)) {
        return createChatMessageLegacy(message);
      }
      const thread = await row("thread", message.thread_id);
      if (!thread) {
        throw new Error(`Thread not found: ${message.thread_id}`);
      }
      let createdAt = message.created_at ?? now().toISOString();
      if (!message.created_at) {
        try {
          const latestPage = pageOf(
            await call(
              "rows.list",
              {
                kind: "message",
                where: [eq("thread_id", message.thread_id)],
                order: [{ column: "created_at", direction: "desc" }],
                columns: ["created_at"],
                limit: 1
              },
              undefined,
              { requireCapabilities: [STORE_GENERIC_CAPABILITY] }
            )
          );
          const lastCreatedAt = latestPage.rows[0] ? text(latestPage.rows[0], "created_at") : "";
          if (lastCreatedAt) {
            createdAt = nextIsoAfter(lastCreatedAt, now);
          }
        } catch (listError) {
          if (codeOf(listError) === "missing_capability") {
            return createChatMessageLegacy(message);
          }
          throw listError;
        }
      }
      // W2P2-NEW2: Honor caller-supplied `id` only when it is a valid 32-hex resource id
      // and does not collide with an existing message; otherwise mint a fresh id.
      const requestedId = validMessageId(message.id);
      const buildValues = (id: string): Row =>
        defined({
          id,
          user_id: ownerId,
          thread_id: message.thread_id,
          role: message.role,
          name: message.name,
          content: message.content ?? null,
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
          created_at: createdAt
        });
      const attemptPut = async (id: string): Promise<ChatMessageRecord> => {
        const mutationId = newId();
        const values = buildValues(id);
        const reply = await call(
          "rows.write",
          { mutationId },
          {
            mutationId,
            ops: [{ put: "message", values }],
            events: [{ kind: "message", id, change: "created" }]
          },
          { requireCapabilities: [STORE_GENERIC_CAPABILITY] }
        );
        const body = payloadRow(reply);
        const results = body && Array.isArray(body.results) ? body.results : null;
        const written = results && isRecord(results[0]) ? results[0] : values;
        return chatMessageOf(written);
      };

      const initialId = requestedId ?? newId();
      try {
        return await attemptPut(initialId);
      } catch (error) {
        if (codeOf(error) === "missing_capability") {
          return createChatMessageLegacy(message);
        }
        if (codeOf(error) === "conflict" && requestedId !== undefined) {
          const freshId = newId();
          try {
            return await attemptPut(freshId);
          } catch (retryError) {
            if (codeOf(retryError) === "missing_capability") {
              return createChatMessageLegacy({ ...message, id: freshId });
            }
            throw retryError;
          }
        }
        throw error;
      }
    },
    async threadUsesTools({ threadId, toolNames }) {
      if (toolNames.length === 0) return false;
      const names = new Set(toolNames);
      let cursor: string | null = null;
      do {
        const query: Row = { thread_id: threadId, limit: MESSAGE_PAGE };
        if (cursor) query.cursor = cursor;
        const page = pageOf(await call("rows.list", { kind: "message", query }));
        if (page.rows.some((message) => namesTool(message, names))) return true;
        cursor = page.next;
      } while (cursor);
      return false;
    },
    async listThreadGenerations({ threadId, limit }) {
      const wanted = Math.min(Math.max(limit, 0), MAX_GENERIC_PAGE - 1);
      const body = payloadRow(
        await call("rows.list", {
          kind: "prediction",
          where: [eq("thread_id", threadId)],
          order: [{ column: "created_at", direction: "desc" }],
          limit: wanted + 1,
          columns: THREAD_GENERATION_COLUMNS
        })
      );
      const rows = body && Array.isArray(body.rows) ? body.rows.filter(isRecord) : [];
      return { generations: rows.slice(0, wanted).map(threadGenerationOf), hasMore: rows.length > wanted };
    },
    async getRunnableWorkflow({ id }) {
      // rows.get of a workflow answers the row with the caller's role.
      const found = await row("workflow", id);
      const workflow = isRecord(found?.workflow) ? found.workflow : found;
      if (!workflow) return null;
      const graph = recordOrNull(workflow, "graph") ?? {};
      const records = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRecord) : []);
      return {
        id: text(workflow, "id"),
        name: text(workflow, "name"),
        run_mode: textOrNull(workflow, "run_mode"),
        graph: { nodes: records(graph.nodes), edges: records(graph.edges) }
      };
    }
  };
}
