/**
 * Capability-gated daemon implementations of the chat-turn and agent store port
 * methods (daemon-generic-store.md T11):
 *
 * - Message compaction records and turn-context updates over `rows.write`
 *   (`store.generic.v1`).
 * - Skills, memories, jobs, and run traces over guarded `sql.v1`
 *   (`sql.query` / `sql.exec`), emitting change-feed events on job writes.
 */
import { isRecord, type RunTraceParent, type RunTraceRegistration } from "@nodetool-ai/protocol";
import type { ProjectRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import type {
  MemoryRecord,
  MemoryResourceRecord,
  ProcessingContextModelInterfaces,
  SkillRecord
} from "@nodetool-ai/runtime-core";

import { chatMessageOf } from "./chat.js";
import { pageOf } from "./models.js";
import { eq, refused } from "./rows.js";
import {
  integer,
  nextIsoAfter,
  numberOrNull,
  payloadRow,
  resultOf,
  text,
  textOrNull,
  trusted,
  type DaemonCall,
  type Row
} from "./wire.js";

const STORE_GENERIC_CAPABILITY = "store.generic.v1";
const SQL_CAPABILITY = "sql.v1";
const COMPACTION_EVENT_TYPE = "compaction";

type MessageGenericMethods = Pick<
  ProcessingContextModelInterfaces,
  "createCompactionRecord" | "setMessageTurnContext" | "archiveProject" | "restoreProject"
>;

type SqlBackedMethods = Pick<
  ProcessingContextModelInterfaces,
  | "listMemories"
  | "getMemory"
  | "createMemory"
  | "updateMemory"
  | "deleteMemory"
  | "searchMemories"
  | "listSkills"
  | "getSkillByName"
  | "createSkill"
  | "updateSkill"
  | "deleteSkill"
  | "createJob"
  | "updateJob"
  | "registerRunTrace"
  | "getRunTrace"
  | "setRunTraceRoot"
  | "registerRunTraceParents"
  | "settleRunTrace"
>;

function parseSqlRows(reply: { result?: unknown; payload?: unknown }): Row[] {
  const resultObj = isRecord(reply.result) ? reply.result : null;
  const payloadObj = isRecord(reply.payload) ? reply.payload : null;
  const rawColumns = Array.isArray(resultObj?.columns)
    ? resultObj.columns
    : Array.isArray(payloadObj?.columns)
      ? payloadObj.columns
      : null;
  const rawRows = Array.isArray(reply.payload)
    ? reply.payload
    : Array.isArray(payloadObj?.rows)
      ? payloadObj.rows
      : Array.isArray(resultObj?.rows)
        ? resultObj.rows
        : null;
  if (!rawColumns || !rawRows) {
    return [];
  }
  const columns = rawColumns.filter((c): c is string => typeof c === "string");
  const out: Row[] = [];
  for (const rawRow of rawRows) {
    if (!Array.isArray(rawRow)) continue;
    const obj: Row = {};
    for (let i = 0; i < columns.length; i += 1) {
      obj[columns[i]!] = rawRow[i] ?? null;
    }
    out.push(obj);
  }
  return out;
}

function sqlChangesOf(reply: { result?: unknown; payload?: unknown }): number {
  const res = resultOf(reply);
  return typeof res.changes === "number" && Number.isFinite(res.changes) ? res.changes : 0;
}

function parseJsonOrNull(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

function memoryOf(row: Row): MemoryRecord {
  const rawResources = parseJsonOrNull(row.resources);
  const resources = Array.isArray(rawResources)
    ? rawResources.filter(
        (item): item is MemoryResourceRecord =>
          isRecord(item) && typeof item.type === "string" && typeof item.id === "string"
      )
    : null;
  return {
    id: text(row, "id"),
    thread_id: text(row, "thread_id"),
    kind: text(row, "kind") || "note",
    title: text(row, "title"),
    content: text(row, "content"),
    resources,
    created_at: text(row, "created_at")
  };
}

function skillOf(row: Row): SkillRecord {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    description: text(row, "description"),
    content: text(row, "content"),
    updated_at: text(row, "updated_at")
  };
}

function runTraceOf(row: Row): RunTraceRegistration {
  const rawParents = parseJsonOrNull(row.parents);
  const parents: RunTraceParent[] = Array.isArray(rawParents)
    ? rawParents.filter(
        (entry): entry is RunTraceParent =>
          isRecord(entry) && typeof entry.kind === "string" && typeof entry.id === "string"
      )
    : [];
  const kind = text(row, "kind");
  const origin = text(row, "origin");
  const status = text(row, "status");
  return {
    id: text(row, "id"),
    user_id: text(row, "user_id"),
    kind: (kind === "app" || kind === "workflow" || kind === "chat" ? kind : "workflow"),
    source_id: text(row, "source_id"),
    parent_run_id: textOrNull(row, "parent_run_id"),
    trace_id: text(row, "trace_id"),
    root_span_id: textOrNull(row, "root_span_id"),
    origin:
      origin === "ui" || origin === "agent" || origin === "cli" || origin === "debug" || origin === "public"
        ? origin
        : "agent",
    status:
      status === "running" || status === "completed" || status === "failed" || status === "cancelled"
        ? status
        : "running",
    started_at: text(row, "started_at"),
    ended_at: textOrNull(row, "ended_at"),
    cost_usd: numberOrNull(row, "cost_usd"),
    error: textOrNull(row, "error"),
    content_expired: integer(row, "content_expired"),
    truncated: integer(row, "truncated"),
    incomplete: integer(row, "incomplete"),
    parents
  };
}

function redactErrorText(
  message: string | undefined,
  secretValues: readonly string[] | ReadonlySet<string> | undefined
): string | null {
  if (!message) return null;
  let out = message;
  if (secretValues) {
    for (const secret of secretValues) {
      if (typeof secret === "string" && secret.length >= 4) {
        out = out.split(secret).join("[REDACTED]");
      }
    }
  }
  return out;
}

const MAX_MEMORY_QUERY_LENGTH = 512;
const MAX_MEMORY_SEARCH_TERMS = 8;
const HEX_32 = /^[0-9a-f]{32}$/;
const ALL_ZEROS_32 = /^0{32}$/;

function memorySearchTerms(query: string): string[] {
  const trimmed = query.slice(0, MAX_MEMORY_QUERY_LENGTH).trim().toLowerCase();
  if (!trimmed) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of trimmed.split(/\s+/)) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    terms.push(part);
    if (terms.length >= MAX_MEMORY_SEARCH_TERMS) break;
  }
  return terms;
}

function runTraceError(code: "not_found" | "conflict" | "invalid_input", message: string): Error {
  return Object.assign(new Error(message), { code, name: "RunTraceError" });
}

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function dedupeParents(
  existing: readonly RunTraceParent[],
  added: readonly RunTraceParent[] | undefined
): RunTraceParent[] {
  const seen = new Set<string>();
  const out: RunTraceParent[] = [];
  for (const parent of [...existing, ...(added ?? [])]) {
    const key = `${parent.kind}:${parent.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: parent.kind, id: parent.id });
  }
  return out;
}

/** Message methods backed by `rows.write` (`store.generic.v1`). */
export function messageGenericMethods(
  call: DaemonCall,
  ownerId: string,
  newId: () => string,
  now: () => Date
): MessageGenericMethods {
  return {
    async createCompactionRecord({ threadId, content, tools, createdAt }) {
      const threadReply = await call("rows.get", { kind: "thread", id: threadId });
      if (!payloadRow(threadReply)) {
        throw new Error(`Thread not found: ${threadId}`);
      }
      const id = newId();
      const mutationId = newId();
      let created = createdAt ?? now().toISOString();
      if (!createdAt) {
        const latestPage = pageOf(
          await call(
            "rows.list",
            {
              kind: "message",
              where: [eq("thread_id", threadId)],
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
          created = nextIsoAfter(lastCreatedAt, now);
        }
      }
      const values: Row = {
        id,
        user_id: ownerId,
        thread_id: threadId,
        role: "user",
        content,
        tools: tools ?? null,
        execution_event_type: COMPACTION_EVENT_TYPE,
        created_at: created
      };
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
    },
    async setMessageTurnContext({ id, turnContext }) {
      const found = payloadRow(await call("rows.get", { kind: "message", id }));
      if (!found) return false;
      const mutationId = newId();
      await call(
        "rows.write",
        { mutationId },
        {
          mutationId,
          ops: [{ patch: "message", id, set: { turn_context: turnContext } }],
          events: [{ kind: "message", id, change: "updated" }]
        },
        { requireCapabilities: [STORE_GENERIC_CAPABILITY] }
      );
      return true;
    },
    async archiveProject({ id }) {
      const existing = payloadRow(await call("rows.get", { kind: "project", id }));
      if (!existing || text(existing, "kind") === "personal" || textOrNull(existing, "deleted_at")) {
        return null;
      }
      const prevUpdatedAt = text(existing, "updated_at");
      const stamp = now().toISOString();
      const updatedAt = prevUpdatedAt && stamp <= prevUpdatedAt
        ? new Date(Math.max(Date.parse(prevUpdatedAt) || 0, Date.now()) + 1).toISOString()
        : stamp;
      const mutationId = newId();
      await call(
        "rows.write",
        { mutationId },
        {
          mutationId,
          ops: [
            {
              patch: "project",
              id,
              expect: { updated_at: prevUpdatedAt },
              set: { archived_at: updatedAt, updated_at: updatedAt }
            }
          ],
          events: [{ kind: "project", id, change: "updated", revision: { updatedAt } }]
        },
        { requireCapabilities: [STORE_GENERIC_CAPABILITY] }
      );
      const updated = payloadRow(await call("rows.get", { kind: "project", id }));
      return updated ? trusted<ProjectRow>(updated) : trusted<ProjectRow>({ ...existing, archived_at: updatedAt, updated_at: updatedAt });
    },
    async restoreProject({ id }) {
      const existing = payloadRow(await call("rows.get", { kind: "project", id }));
      if (!existing || textOrNull(existing, "deleted_at")) {
        return null;
      }
      const prevUpdatedAt = text(existing, "updated_at");
      const stamp = now().toISOString();
      const updatedAt = prevUpdatedAt && stamp <= prevUpdatedAt
        ? new Date(Math.max(Date.parse(prevUpdatedAt) || 0, Date.now()) + 1).toISOString()
        : stamp;
      const mutationId = newId();
      await call(
        "rows.write",
        { mutationId },
        {
          mutationId,
          ops: [
            {
              patch: "project",
              id,
              expect: { updated_at: prevUpdatedAt },
              set: { archived_at: null, updated_at: updatedAt }
            }
          ],
          events: [{ kind: "project", id, change: "updated", revision: { updatedAt } }]
        },
        { requireCapabilities: [STORE_GENERIC_CAPABILITY] }
      );
      const updated = payloadRow(await call("rows.get", { kind: "project", id }));
      return updated ? trusted<ProjectRow>(updated) : trusted<ProjectRow>({ ...existing, archived_at: null, updated_at: updatedAt });
    }
  };
}

/** Chat-turn & agent store methods backed by guarded `sql.v1`. */
export function sqlBackedMethods(
  call: DaemonCall,
  ownerId: string,
  newId: () => string,
  now: () => Date
): SqlBackedMethods {
  const query = async (sql: string, params: readonly unknown[] = []): Promise<Row[]> => {
    const reply = await call(
      "sql.query",
      { sql, params },
      undefined,
      { requireCapabilities: [SQL_CAPABILITY] }
    );
    return parseSqlRows(reply);
  };

  const exec = async (
    sql: string,
    params: readonly unknown[] = [],
    events?: readonly Row[]
  ): Promise<number> => {
    const wireParams: Row = { sql, params };
    if (events && events.length > 0) wireParams.events = [...events];
    const reply = await call("sql.exec", wireParams, undefined, { requireCapabilities: [SQL_CAPABILITY] });
    return sqlChangesOf(reply);
  };

  return {
    // ── Memories ─────────────────────────────────────────────────────────────
    async listMemories({ limit, threadId, kind }) {
      const clauses = ["user_id = ?"];
      const params: unknown[] = [ownerId];
      if (threadId !== undefined) {
        clauses.push("thread_id = ?");
        params.push(threadId);
      }
      if (kind !== undefined) {
        clauses.push("kind = ?");
        params.push(kind);
      }
      const capped = Math.max(0, Math.min(Math.trunc(limit), 1000));
      params.push(capped);
      const rows = await query(
        `SELECT id, thread_id, kind, title, content, resources, created_at FROM nodetool_memories WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
        params
      );
      return rows.map(memoryOf);
    },
    async getMemory({ id }) {
      const rows = await query(
        "SELECT id, thread_id, kind, title, content, resources, created_at FROM nodetool_memories WHERE id = ? AND user_id = ? LIMIT 1",
        [id, ownerId]
      );
      return rows[0] ? memoryOf(rows[0]) : null;
    },
    async createMemory({ threadId, kind, title, content, resources }) {
      const id = newId();
      const stamp = now().toISOString();
      const normalizedThread = threadId ?? "";
      const serializedResources = resources !== undefined && resources !== null ? JSON.stringify(resources) : null;
      await exec(
        "INSERT INTO nodetool_memories (id, user_id, thread_id, kind, title, content, resources, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
        [id, ownerId, normalizedThread, kind, title, content, serializedResources, stamp, stamp]
      );
      return {
        id,
        thread_id: normalizedThread,
        kind,
        title,
        content,
        resources: resources ?? null,
        created_at: stamp
      };
    },
    async updateMemory({ id, kind, title, content, resources }) {
      const existing = await query(
        "SELECT id, thread_id, kind, title, content, resources, created_at FROM nodetool_memories WHERE id = ? AND user_id = ? LIMIT 1",
        [id, ownerId]
      );
      if (!existing[0]) return null;
      const stamp = now().toISOString();
      const sets: string[] = ["updated_at = ?"];
      const params: unknown[] = [stamp];
      if (kind !== undefined) {
        sets.push("kind = ?");
        params.push(kind);
      }
      if (title !== undefined) {
        sets.push("title = ?");
        params.push(title);
      }
      if (content !== undefined) {
        sets.push("content = ?");
        params.push(content);
      }
      if (resources !== undefined) {
        sets.push("resources = ?");
        params.push(resources === null ? null : JSON.stringify(resources));
      }
      params.push(id, ownerId);
      await exec(`UPDATE nodetool_memories SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`, params);
      const updated = await query(
        "SELECT id, thread_id, kind, title, content, resources, created_at FROM nodetool_memories WHERE id = ? AND user_id = ? LIMIT 1",
        [id, ownerId]
      );
      return updated[0] ? memoryOf(updated[0]) : null;
    },
    async deleteMemory({ id }) {
      const changes = await exec("DELETE FROM nodetool_memories WHERE id = ? AND user_id = ?", [id, ownerId]);
      return changes > 0;
    },
    async searchMemories({ query: searchText, threadId, kind, limit = 20 }) {
      const terms = memorySearchTerms(searchText);
      if (terms.length === 0) return [];
      const clauses = ["user_id = ?"];
      const params: unknown[] = [ownerId];
      for (const term of terms) {
        const pattern = `%${escapeLike(term)}%`;
        clauses.push("(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(content) LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern);
      }
      if (threadId !== undefined) {
        clauses.push("thread_id = ?");
        params.push(threadId);
      }
      if (kind !== undefined) {
        clauses.push("kind = ?");
        params.push(kind);
      }
      const capped = Math.max(0, Math.min(Math.trunc(limit), 500));
      params.push(capped);
      const rows = await query(
        `SELECT id, thread_id, kind, title, content, resources, created_at FROM nodetool_memories WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
        params
      );
      return rows.map(memoryOf);
    },

    // ── Skills ───────────────────────────────────────────────────────────────
    async listSkills({ limit = 100 }) {
      const capped = Math.max(0, Math.min(Math.trunc(limit), 1000));
      const rows = await query(
        "SELECT id, name, description, content, updated_at FROM skills WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?",
        [ownerId, capped]
      );
      return rows.map(skillOf);
    },
    async getSkillByName({ name }) {
      const rows = await query(
        "SELECT id, name, description, content, updated_at FROM skills WHERE user_id = ? AND name = ? LIMIT 1",
        [ownerId, name]
      );
      return rows[0] ? skillOf(rows[0]) : null;
    },
    async createSkill({ name, description, content }) {
      const id = newId();
      const stamp = now().toISOString();
      await exec(
        "INSERT INTO skills (id, user_id, name, description, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, ownerId, name, description, content, stamp, stamp]
      );
      return { id, name, description, content, updated_at: stamp };
    },
    async updateSkill({ id, name, description, content }) {
      const existing = await query(
        "SELECT id, name, description, content, updated_at FROM skills WHERE id = ? AND user_id = ? LIMIT 1",
        [id, ownerId]
      );
      if (!existing[0]) return null;
      const stamp = now().toISOString();
      const sets: string[] = ["updated_at = ?"];
      const params: unknown[] = [stamp];
      if (name !== undefined) {
        sets.push("name = ?");
        params.push(name);
      }
      if (description !== undefined) {
        sets.push("description = ?");
        params.push(description);
      }
      if (content !== undefined) {
        sets.push("content = ?");
        params.push(content);
      }
      params.push(id, ownerId);
      await exec(`UPDATE skills SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`, params);
      const updated = await query(
        "SELECT id, name, description, content, updated_at FROM skills WHERE id = ? AND user_id = ? LIMIT 1",
        [id, ownerId]
      );
      return updated[0] ? skillOf(updated[0]) : null;
    },
    async deleteSkill({ id }) {
      const changes = await exec("DELETE FROM skills WHERE id = ? AND user_id = ?", [id, ownerId]);
      return changes > 0;
    },

    // ── Jobs ─────────────────────────────────────────────────────────────────
    async createJob({ job }) {
      const stamp = now().toISOString();
      const projectId = job.project_id ?? "default";
      const event: Row = {
        kind: "job",
        id: job.id,
        change: "created",
        revision: { updatedAt: stamp }
      };
      if (projectId && projectId !== "default") event.projectId = projectId;
      await exec(
        "INSERT INTO nodetool_jobs (id, user_id, job_type, workflow_id, project_id, status, name, graph, params, created_at, updated_at) VALUES (?, ?, '', ?, ?, ?, '', ?, ?, ?, ?)",
        [
          job.id,
          ownerId,
          job.workflow_id,
          projectId,
          job.status,
          job.graph ? JSON.stringify(job.graph) : null,
          job.params ? JSON.stringify(job.params) : null,
          stamp,
          stamp
        ],
        [event]
      );
    },
    async updateJob({ id, set, unlessStatus }) {
      const stamp = now().toISOString();
      const sets: string[] = ["updated_at = ?"];
      const params: unknown[] = [stamp];
      const fields: Array<[keyof typeof set, string]> = [
        ["status", "status"],
        ["started_at", "started_at"],
        ["finished_at", "finished_at"],
        ["completed_at", "completed_at"],
        ["failed_at", "failed_at"],
        ["error", "error"],
        ["error_message", "error_message"],
        ["cost", "cost"]
      ];
      for (const [key, col] of fields) {
        if (set[key] !== undefined) {
          sets.push(`${col} = ?`);
          params.push(set[key]);
        }
      }
      const whereParts = ["id = ?", "user_id = ?"];
      params.push(id, ownerId);
      if (unlessStatus && unlessStatus.length > 0) {
        whereParts.push(`status NOT IN (${unlessStatus.map(() => "?").join(", ")})`);
        params.push(...unlessStatus);
      }
      const event: Row = { kind: "job", id, change: "updated", revision: { updatedAt: stamp } };
      const txReply = await call("sql.tx.begin", {}, undefined, { requireCapabilities: [SQL_CAPABILITY] });
      const txId = text(resultOf(txReply), "txId");
      let settled = false;
      try {
        const execReply = await call(
          "sql.exec",
          { sql: `UPDATE nodetool_jobs SET ${sets.join(", ")} WHERE ${whereParts.join(" AND ")}`, params, txId },
          undefined,
          { requireCapabilities: [SQL_CAPABILITY] }
        );
        const changes = sqlChangesOf(execReply);
        if (changes > 0) {
          await call(
            "sql.tx.commit",
            { txId, events: [event] },
            undefined,
            { requireCapabilities: [SQL_CAPABILITY] }
          );
          settled = true;
          return { ok: true };
        }
        const foundReply = await call(
          "sql.query",
          { sql: "SELECT id FROM nodetool_jobs WHERE id = ? AND user_id = ? LIMIT 1", params: [id, ownerId], txId },
          undefined,
          { requireCapabilities: [SQL_CAPABILITY] }
        );
        const found = parseSqlRows(foundReply);
        await call("sql.tx.rollback", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] });
        settled = true;
        return found.length > 0 ? refused("conflict") : refused("not_found");
      } catch (error) {
        if (!settled && txId) {
          await call("sql.tx.rollback", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] }).catch(
            () => {}
          );
        }
        throw error;
      }
    },

    // ── Run traces ───────────────────────────────────────────────────────────
    async registerRunTrace({ run }) {
      if (run.kind !== "app" && run.kind !== "workflow" && run.kind !== "chat") {
        throw runTraceError("invalid_input", `Unsupported run trace kind: ${String(run.kind)}`);
      }
      const id = run.id ?? (run.kind === "app" ? run.sourceId : newId());
      if (!HEX_32.test(id)) {
        throw runTraceError("invalid_input", "Invalid run id");
      }

      // W2-18: Run source ownership check, existing lookup, parent verification,
      // insert, and persisted read-back atomically inside one `sql.tx.*` transaction
      // so a concurrent delete of the source row can never leave an orphan trace.
      const txReply = await call("sql.tx.begin", {}, undefined, { requireCapabilities: [SQL_CAPABILITY] });
      const txId = text(resultOf(txReply), "txId");
      let settled = false;
      const txQuery = async (sql: string, params: readonly unknown[] = []): Promise<Row[]> =>
        parseSqlRows(await call("sql.query", { sql, params, txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] }));
      const txExec = async (sql: string, params: readonly unknown[] = []): Promise<number> =>
        sqlChangesOf(await call("sql.exec", { sql, params, txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] }));

      try {
        // 1. Verify source row exists and belongs to `ownerId`, deriving source parents.
        let sourceOrigin: RunTraceRegistration["origin"] | undefined;
        let sourceExpired = false;
        const sourceParents: RunTraceParent[] = [];
        if (run.kind === "app") {
          const rows = await txQuery(
            "SELECT id, instance_id, application_id, origin, content_expired FROM application_invocations WHERE id = ? AND user_id = ? LIMIT 1",
            [run.sourceId, ownerId]
          );
          const appRow = rows[0];
          const instanceId = appRow ? textOrNull(appRow, "instance_id") : null;
          if (!appRow || !instanceId) {
            throw runTraceError("not_found", "App run not found");
          }
          if (text(appRow, "origin") === "public") sourceOrigin = "public";
          sourceExpired = integer(appRow, "content_expired") !== 0;
          sourceParents.push({ kind: "instance", id: instanceId });
          const appId = textOrNull(appRow, "application_id");
          if (appId) sourceParents.push({ kind: "app", id: appId });
        } else if (run.kind === "workflow") {
          const rows = await txQuery(
            "SELECT id, workflow_id FROM nodetool_jobs WHERE id = ? AND user_id = ? LIMIT 1",
            [run.sourceId, ownerId]
          );
          if (!rows[0]) {
            throw runTraceError("not_found", "Job not found");
          }
          const workflowId = textOrNull(rows[0], "workflow_id");
          if (workflowId) {
            let frozenInline = false;
            if (run.inlineWorkflow === true) {
              const wfRows = await txQuery("SELECT id FROM nodetool_workflows WHERE id = ? LIMIT 1", [workflowId]);
              frozenInline = wfRows.length === 0;
            }
            if (!frozenInline) {
              sourceParents.push({ kind: "workflow", id: workflowId });
            }
          }
        } else {
          const rows = await txQuery(
            "SELECT id, thread_id FROM nodetool_messages WHERE id = ? AND user_id = ? LIMIT 1",
            [run.sourceId, ownerId]
          );
          if (!rows[0]) {
            throw runTraceError("not_found", "Message not found");
          }
          const threadId = textOrNull(rows[0], "thread_id");
          if (threadId) sourceParents.push({ kind: "thread", id: threadId });
        }

        // 2. Check existing registration for (user_id, kind, source_id) and enforce identity conflicts.
        const existingRows = await txQuery(
          "SELECT * FROM nodetool_run_traces WHERE user_id = ? AND kind = ? AND source_id = ? LIMIT 1",
          [ownerId, run.kind, run.sourceId]
        );
        if (existingRows[0]) {
          const existing = runTraceOf(existingRows[0]);
          if ((run.id && run.id !== existing.id) || (run.traceId && run.traceId !== existing.trace_id)) {
            throw runTraceError("conflict", "Run is already registered under another identity");
          }
          if (run.kind === "workflow") {
            await txExec("UPDATE nodetool_jobs SET has_run_trace = 1 WHERE id = ? AND user_id = ?", [run.sourceId, ownerId]);
          }
          await call("sql.tx.commit", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] });
          settled = true;
          return existing;
        }

        // 3. Verify parentRunId ownership & trace alignment inside the transaction.
        const parentRunId = run.parentRunId ?? null;
        let parentRow: Row | null = null;
        if (parentRunId) {
          const parentRows = await txQuery(
            "SELECT * FROM nodetool_run_traces WHERE id = ? AND user_id = ? LIMIT 1",
            [parentRunId, ownerId]
          );
          if (!parentRows[0]) {
            throw runTraceError("not_found", "Parent run not found");
          }
          parentRow = parentRows[0];
          if (run.traceId && run.traceId !== text(parentRow, "trace_id")) {
            throw runTraceError("conflict", "Child trace must match its parent");
          }
        }

        const traceId = (parentRow ? text(parentRow, "trace_id") : null) ?? run.traceId ?? newId();
        if (!HEX_32.test(traceId) || ALL_ZEROS_32.test(traceId)) {
          throw runTraceError("invalid_input", "Invalid trace id");
        }

        const selfParent: RunTraceParent = {
          kind: run.kind === "app" ? "app_run" : run.kind === "workflow" ? "job" : "message",
          id: run.sourceId
        };
        const baseParents = dedupeParents(dedupeParents(run.parents ?? [], sourceParents), [selfParent]);
        const startedAt = now().toISOString();

        // 4. Verify trace uniqueness, insert & read back persisted row.
        const traceRows = await txQuery("SELECT * FROM nodetool_run_traces WHERE trace_id = ?", [traceId]);
        const winnerInTrace = traceRows.find(
          (row) => text(row, "user_id") === ownerId && text(row, "kind") === run.kind && text(row, "source_id") === run.sourceId
        );
        if (winnerInTrace) {
          const winner = runTraceOf(winnerInTrace);
          if ((run.id && run.id !== winner.id) || (run.traceId && run.traceId !== winner.trace_id)) {
            throw runTraceError("conflict", "Run is already registered under another identity");
          }
          if (run.kind === "workflow") {
            await txExec("UPDATE nodetool_jobs SET has_run_trace = 1 WHERE id = ? AND user_id = ?", [run.sourceId, ownerId]);
          }
          await call("sql.tx.commit", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] });
          settled = true;
          return winner;
        }
        if (traceRows.some((row) => text(row, "user_id") !== ownerId) || (!parentRow && traceRows.length > 0)) {
          throw runTraceError("conflict", "Trace is already registered");
        }

        let canonicalRootId = id;
        let contentExpired = sourceExpired ? 1 : 0;
        let truncated = 0;
        let incomplete = 0;
        let resolvedOrigin: RunTraceRegistration["origin"] = sourceOrigin ?? run.origin;
        if (parentRow) {
          const liveParent = traceRows.find((row) => text(row, "id") === text(parentRow!, "id"));
          const liveRoot = traceRows.find((row) => text(row, "id") === text(row, "canonical_root_id"));
          if (!liveParent || !liveRoot) {
            throw runTraceError("not_found", "Parent trace has been deleted");
          }
          canonicalRootId = text(liveRoot, "id");
          contentExpired = integer(liveRoot, "content_expired");
          truncated = integer(liveRoot, "truncated");
          incomplete = integer(liveRoot, "incomplete");
          resolvedOrigin = runTraceOf(liveParent).origin;
        }

        let mergedParents = baseParents;
        for (const traceRow of traceRows) {
          mergedParents = dedupeParents(runTraceOf(traceRow).parents, mergedParents);
        }

        if (run.kind === "workflow") {
          await txExec("UPDATE nodetool_jobs SET has_run_trace = 1 WHERE id = ? AND user_id = ?", [run.sourceId, ownerId]);
        }

        const inserted = await txExec(
          "INSERT OR IGNORE INTO nodetool_run_traces (id, user_id, kind, source_id, parent_run_id, canonical_root_id, trace_id, root_span_id, origin, status, started_at, ended_at, cost_usd, error, content_expired, truncated, incomplete, parents, next_cursor, span_count, event_count) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'running', ?, NULL, NULL, NULL, ?, ?, ?, ?, 0, 0, 0)",
          [
            id,
            ownerId,
            run.kind,
            run.sourceId,
            parentRunId,
            canonicalRootId,
            traceId,
            resolvedOrigin,
            startedAt,
            contentExpired,
            truncated,
            incomplete,
            JSON.stringify(mergedParents)
          ]
        );

        const persistedRows = await txQuery(
          "SELECT * FROM nodetool_run_traces WHERE user_id = ? AND kind = ? AND source_id = ? LIMIT 1",
          [ownerId, run.kind, run.sourceId]
        );
        if (!persistedRows[0]) {
          throw runTraceError("conflict", "Run registration identity conflicts");
        }
        const persisted = runTraceOf(persistedRows[0]);
        if (inserted === 0) {
          if ((run.id && persisted.id !== run.id) || (run.traceId && persisted.trace_id !== run.traceId)) {
            throw runTraceError("conflict", "Run registration identity conflicts");
          }
        } else {
          await txExec(
            "UPDATE nodetool_run_traces SET parents = ? WHERE trace_id = ? AND user_id = ?",
            [JSON.stringify(mergedParents), traceId, ownerId]
          );
        }

        await call("sql.tx.commit", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] });
        settled = true;
        return inserted > 0 ? { ...persisted, parents: mergedParents } : persisted;
      } catch (error) {
        if (!settled && txId) {
          await call("sql.tx.rollback", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] }).catch(() => {});
        }
        throw error;
      }
    },
    async getRunTrace({ runId }) {
      const rows = await query(
        "SELECT * FROM nodetool_run_traces WHERE id = ? AND user_id = ? LIMIT 1",
        [runId, ownerId]
      );
      return rows[0] ? runTraceOf(rows[0]) : null;
    },
    async setRunTraceRoot({ runId, spanId }) {
      await exec(
        "UPDATE nodetool_run_traces SET root_span_id = ? WHERE id = ? AND user_id = ?",
        [spanId, runId, ownerId]
      );
    },
    async registerRunTraceParents({ runId, parents }) {
      if (parents.length === 0) return;
      const txReply = await call("sql.tx.begin", {}, undefined, { requireCapabilities: [SQL_CAPABILITY] });
      const txId = text(resultOf(txReply), "txId");
      let settled = false;
      const txQuery = async (sql: string, params: readonly unknown[] = []): Promise<Row[]> =>
        parseSqlRows(await call("sql.query", { sql, params, txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] }));
      const txExec = async (sql: string, params: readonly unknown[] = []): Promise<number> =>
        sqlChangesOf(await call("sql.exec", { sql, params, txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] }));

      try {
        const targetRows = await txQuery(
          "SELECT trace_id FROM nodetool_run_traces WHERE id = ? AND user_id = ? LIMIT 1",
          [runId, ownerId]
        );
        if (!targetRows[0]) {
          await call("sql.tx.rollback", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] });
          settled = true;
          return;
        }
        const traceId = text(targetRows[0], "trace_id");
        const traceRows = await txQuery(
          "SELECT parents, parent_run_id FROM nodetool_run_traces WHERE trace_id = ? AND user_id = ?",
          [traceId, ownerId]
        );
        if (!traceRows.some((row) => textOrNull(row, "parent_run_id") === null)) {
          await call("sql.tx.rollback", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] });
          settled = true;
          return;
        }
        let merged: RunTraceParent[] = [];
        for (const row of traceRows) {
          merged = dedupeParents(merged, runTraceOf(row).parents);
        }
        merged = dedupeParents(merged, parents);
        await txExec(
          "UPDATE nodetool_run_traces SET parents = ? WHERE trace_id = ? AND user_id = ?",
          [JSON.stringify(merged), traceId, ownerId]
        );
        await call("sql.tx.commit", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] });
        settled = true;
      } catch (error) {
        if (!settled && txId) {
          await call("sql.tx.rollback", { txId }, undefined, { requireCapabilities: [SQL_CAPABILITY] }).catch(() => {});
        }
        throw error;
      }
    },
    async settleRunTrace({ runId, outcome }) {
      const endedAt = now().toISOString();
      const errorText = outcome.contentSuppressed
        ? null
        : redactErrorText(outcome.error, outcome.secretValues);
      await exec(
        "UPDATE nodetool_run_traces SET status = ?, ended_at = ?, cost_usd = COALESCE(?, cost_usd), error = COALESCE(?, error) WHERE id = ? AND user_id = ? AND status = 'running'",
        [outcome.status, endedAt, outcome.costUsd ?? null, errorText, runId, ownerId]
      );
    }
  };
}
