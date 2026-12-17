/**
 * The Drizzle side of the store port methods that a chat turn adds to the
 * thread, message and project methods (docs/plans/native-apps/sidecar.md,
 * section 5). Each method's contract and its daemon mapping are on the port,
 * in `@nodetool-ai/runtime-core`. The daemon side is `packages/daemon-store`.
 * The run trace methods are in `@nodetool-ai/execution`.
 */
import { and, eq, notInArray } from "drizzle-orm";
import {
  Application,
  Asset,
  COMPACTION_EVENT_TYPE,
  Job,
  JsScript,
  Memory,
  Message,
  ModelChangeEvent,
  ModelObserver,
  Prediction,
  Project,
  Skill,
  Thread,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  getErrorTrace as findErrorTrace,
  getPortableDb,
  isErrorTraceSource,
  jobs,
  listDeletedDocuments as listDeletedDocs,
  listErrorTraces as queryErrorTraces,
  restoreDeletedDocument as restoreDeletedDoc,
  saveAssetInProject,
  summarizeErrorTraces as summarizeTraces,
  threadHasTraceContentTools,
  type MemoryKind
} from "@nodetool-ai/models";
import { isFullResourceId } from "@nodetool-ai/protocol";
import type { AssetRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

type PersistedRecordLike = NonNullable<
  Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getScript"]>>>
>;

type MemoryRecord = Awaited<
  ReturnType<NonNullable<ProcessingContextModelInterfaces["listMemories"]>>
>[number];
type SkillRecord = Awaited<
  ReturnType<NonNullable<ProcessingContextModelInterfaces["listSkills"]>>
>[number];
type TimelineVersionRow = Awaited<
  ReturnType<NonNullable<ProcessingContextModelInterfaces["listTimelineVersions"]>>
>[number];

type ChatModelInterfaces = Pick<
  ProcessingContextModelInterfaces,
  | "getThreadProject"
  | "ownsProject"
  | "archiveProject"
  | "restoreProject"
  | "updateAsset"
  | "searchAssets"
  | "getJsScript"
  | "listJsScripts"
  | "createJsScript"
  | "updateJsScript"
  | "deleteJsScript"
  | "getApplication"
  | "listApplications"
  | "createApplication"
  | "updateApplication"
  | "deleteApplication"
  | "listTimelineVersions"
  | "getTimelineVersion"
  | "createTimelineVersion"
  | "restoreTimelineVersion"
  | "deleteTimelineVersion"
  | "getCostSummary"
  | "listDeletedDocuments"
  | "restoreDeletedDocument"
  | "listErrorTraces"
  | "summarizeErrorTraces"
  | "getErrorTrace"
  | "createChatMessage"
  | "createCompactionRecord"
  | "setMessageTurnContext"
  | "threadUsesTools"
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
  | "listGenerations"
  | "listThreadGenerations"
  | "getRunnableWorkflow"
  | "createJob"
  | "updateJob"
>;

type GenerationRecordRow = NonNullable<
  Awaited<
    ReturnType<NonNullable<ProcessingContextModelInterfaces["getGeneration"]>>
  >
>;

type StoredMessage = Awaited<
  ReturnType<NonNullable<ProcessingContextModelInterfaces["createChatMessage"]>>
>;

const JS_SCRIPT_DIFF_FIELDS = [
  { field: "code", tool: "set_code" },
  { field: "inputs", tool: "set_ports" },
  { field: "outputs", tool: "set_ports" },
  { field: "tests", tool: "set_tests" },
  { field: "description", tool: "set_meta" },
  { field: "secrets", tool: "set_meta" },
  { field: "timeoutSeconds", tool: "set_meta" },
  { field: "name", tool: "set_meta" }
] as const;

function computeJsScriptDiffOps(
  prevDocument: unknown,
  nextSerialized: string,
  names?: { prev: string; next?: string }
): Array<{ tool: string; input: unknown }> {
  let prev: Record<string, unknown> | null = null;
  if (typeof prevDocument === "string") {
    try {
      prev = JSON.parse(prevDocument) as Record<string, unknown>;
    } catch {
      prev = null;
    }
  } else if (prevDocument && typeof prevDocument === "object") {
    prev = prevDocument as Record<string, unknown>;
  }
  if (!prev) return [];
  let next: Record<string, unknown>;
  try {
    next = JSON.parse(nextSerialized) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (names?.next !== undefined) {
    prev = { ...prev, name: names.prev };
    next = { ...next, name: names.next };
  }
  const tools = new Set<string>();
  for (const { field, tool } of JS_SCRIPT_DIFF_FIELDS) {
    if (
      JSON.stringify(prev[field] ?? null) !== JSON.stringify(next[field] ?? null)
    ) {
      tools.add(tool);
    }
  }
  return [...tools].map((tool) => ({ tool, input: {} }));
}

function toTimelineVersionRow(
  version: TimelineSequenceVersion,
  includeDocument = false
): TimelineVersionRow {
  const row: TimelineVersionRow = {
    id: version.id,
    version: version.version,
    name: version.name,
    saveType: version.save_type,
    createdAt: version.created_at,
    fps: version.fps,
    width: version.width,
    height: version.height,
    durationMs: version.duration_ms
  };
  if (includeDocument) {
    if (typeof version.document === "string") {
      try {
        row.document = JSON.parse(version.document);
      } catch {
        row.document = version.document;
      }
    } else {
      row.document = version.document;
    }
  }
  return row;
}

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

function memoryRecord(memory: Memory): MemoryRecord {
  return {
    id: memory.id,
    thread_id: memory.thread_id,
    kind: memory.kind,
    title: memory.title,
    content: memory.content,
    resources: memory.resources,
    created_at: memory.created_at
  };
}

function skillRecord(skill: Skill): SkillRecord {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    content: skill.content,
    updated_at: skill.updated_at
  };
}

function toAssetRow(asset: Asset): AssetRow {
  const row: AssetRow = {
    id: asset.id,
    user_id: asset.user_id,
    workflow_id: asset.workflow_id ?? null,
    parent_id: asset.parent_id ?? null,
    name: asset.name,
    content_type: asset.content_type,
    size: asset.size ?? null,
    metadata:
      asset.metadata && typeof asset.metadata === "object"
        ? (asset.metadata as Record<string, unknown>)
        : null,
    sketch_document_id: asset.sketch_document_id ?? null,
    created_at: asset.created_at,
    duration: asset.duration ?? null,
    node_id: asset.node_id ?? null,
    job_id: asset.job_id ?? null,
    project_id: asset.project_id ?? "default"
  };
  if (asset.updated_at) row.updated_at = asset.updated_at;
  if (asset.timeline_id !== undefined) row.timeline_id = asset.timeline_id;
  if (asset.favorite !== undefined) row.favorite = Boolean(asset.favorite);
  if (asset.workspace_path) row.workspace_path = asset.workspace_path;
  return row;
}

function generationRecordRow(row: Prediction): GenerationRecordRow {
  return {
    id: row.id,
    user_id: row.user_id,
    provider: row.provider,
    model: row.model,
    node_id: row.node_id,
    capability: row.capability ?? null,
    workflow_id: row.workflow_id ?? null,
    project_id: row.project_id ?? null,
    document_id: row.document_id ?? null,
    surface: row.surface ?? null,
    thread_id: row.thread_id ?? null,
    tool_call_id: row.tool_call_id ?? null,
    request_id: row.request_id ?? null,
    job_id: row.job_id ?? null,
    metadata: row.metadata ?? null,
    status: row.status,
    error: row.error ?? null,
    asset_ids: row.asset_ids ?? null,
    provider_request_id: row.provider_request_id ?? null,
    idempotency_key: row.idempotency_key ?? null,
    input_fingerprint: row.input_fingerprint ?? null,
    lifecycle_owner: row.lifecycle_owner,
    submission_status: row.submission_status,
    provider_status: row.provider_status,
    output_status: row.output_status,
    attachment_status: row.attachment_status,
    accepted_at: row.accepted_at ?? null,
    lease_owner: row.lease_owner ?? null,
    lease_expires_at: row.lease_expires_at ?? null,
    lease_version: row.lease_version,
    next_check_at: row.next_check_at ?? null,
    cancel_requested_at: row.cancel_requested_at ?? null,
    created_at: row.created_at ?? null,
    completed_at: row.completed_at ?? null,
    node_type: row.node_type ?? "",
    cost: row.cost ?? null,
    currency: row.currency ?? null,
    billing_unit: row.billing_unit ?? null,
    quantity: row.quantity ?? null,
    unit_price: row.unit_price ?? null,
    duration: row.duration ?? null,
    started_at: row.started_at ?? null,
    reconciled_at: row.reconciled_at ?? null,
    reconcile_attempts: row.reconcile_attempts ?? 0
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
        await Project.preparePersonal(userId);
        return true;
      }
      return (await Project.findOwned(userId, projectId)) !== null;
    },
    archiveProject: async ({ userId, id }) => {
      const archived = await Project.archiveOwned(userId, id);
      return archived ? archived.toResponse() : null;
    },
    restoreProject: async ({ userId, id }) => {
      const restored = await Project.restoreOwned(userId, id);
      return restored ? restored.toResponse() : null;
    },
    updateAsset: async ({ userId, id, name, metadata, parentId, projectId }) => {
      const asset = await Asset.find(userId, id);
      if (!asset) return null;
      const refusal = Asset.systemEntityRefusal(asset);
      if (refusal) throw new Error(refusal);
      let renamed: { commit: () => Promise<void>; undo: () => Promise<void> } | null =
        null;
      try {
        if (name !== undefined) {
          if (asset.workspace_path) {
            const { renameProjectAssetFile } = await import(
              "@nodetool-ai/asset-services/project-asset"
            );
            renamed = await renameProjectAssetFile(asset, name);
          }
          asset.name = name;
        }
        if (metadata !== undefined) asset.metadata = metadata;
        if (parentId !== undefined) asset.parent_id = parentId;
        if (projectId !== undefined && projectId !== null) {
          await saveAssetInProject(asset, projectId);
        } else {
          await asset.save();
        }
      } catch (error) {
        await renamed?.undo();
        throw error;
      }
      await renamed?.commit();
      return toAssetRow(asset);
    },
    searchAssets: async ({ userId, query, projectId, contentType, limit, cursor }) => {
      const { searchAssets } = await import("@nodetool-ai/search-services");
      const result = await searchAssets(userId, query, {
        ...(projectId !== undefined && { projectId }),
        ...(contentType !== undefined && { contentType }),
        ...(limit !== undefined && { limit }),
        ...(cursor !== undefined && { cursor })
      });
      const matchedFields: Record<string, string> = {};
      for (const asset of result.assets) {
        const field = result.hits.get(asset.id)?.matches[0]?.field;
        if (field) matchedFields[asset.id] = field;
      }
      return {
        assets: result.assets.map(toAssetRow),
        total: result.total,
        matchedFields,
        nextCursor: result.nextCursor
      };
    },
    getJsScript: async ({ userId, id }) => {
      const script = await JsScript.findById(id);
      if (!script || script.user_id !== userId) return null;
      return script.toResponse() as unknown as PersistedRecordLike;
    },
    listJsScripts: async ({ userId, projectId, limit }) => {
      const rows =
        projectId && projectId !== "default"
          ? await JsScript.listByProject(userId, projectId, limit ?? 50)
          : await JsScript.listByUser(userId, limit ?? 50);
      return rows.map((row) => row.toResponse() as unknown as PersistedRecordLike);
    },
    createJsScript: async ({ userId, id, projectId, name, description, code, document }) => {
      const created = await JsScript.insertNew({
        ...(id !== undefined && { id }),
        user_id: userId,
        project_id: projectId ?? "default",
        name,
        ...(description !== undefined && { description }),
        ...(code !== undefined && { code }),
        document: JSON.stringify(document)
      });
      if (!created) throw new Error("Failed to create JS script");
      return created.toResponse() as unknown as PersistedRecordLike;
    },
    updateJsScript: async ({
      userId,
      id,
      name,
      description,
      code,
      document,
      baseUpdatedAt
    }) => {
      const existing = await JsScript.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Record<string, unknown> = {};
      if (name !== undefined) fields.name = name;
      if (description !== undefined) fields.description = description;
      if (code !== undefined) fields.code = code;
      const serialized =
        document !== undefined ? JSON.stringify(document) : undefined;
      if (serialized !== undefined) fields.document = serialized;
      const ops = computeJsScriptDiffOps(
        existing.document,
        serialized ?? existing.document,
        { prev: existing.name, next: name ?? existing.name }
      );
      const saved = await JsScript.updateFieldsIfUnchanged(
        existing.id,
        baseUpdatedAt ?? existing.updated_at,
        fields,
        ops.length > 0 ? { ops } : undefined
      );
      return saved ? (saved.toResponse() as unknown as PersistedRecordLike) : null;
    },
    deleteJsScript: ({ userId, id }) => JsScript.deleteOwned(userId, id),
    getApplication: async ({ userId, id }) => {
      const app = await Application.findById(id);
      if (!app || app.user_id !== userId) return null;
      return app.toResponse() as unknown as PersistedRecordLike;
    },
    listApplications: async ({ userId, projectId, limit }) => {
      const rows =
        projectId && projectId !== "default"
          ? await Application.listByProject(userId, projectId, limit ?? 50)
          : await Application.listByUser(userId, limit ?? 50);
      return rows.map((row) => row.toResponse() as unknown as PersistedRecordLike);
    },
    createApplication: async ({ userId, id, projectId, name, description, document }) => {
      const created =
        id !== undefined
          ? await Application.insertNew({
              id,
              user_id: userId,
              project_id: projectId ?? "default",
              name,
              description: description ?? "",
              document: JSON.stringify(document)
            })
          : await Application.createUnique({
              user_id: userId,
              project_id: projectId ?? "default",
              name,
              description: description ?? "",
              document: JSON.stringify(document)
            });
      if (!created) throw new Error("Failed to create application");
      return created.toResponse() as unknown as PersistedRecordLike;
    },
    updateApplication: async ({
      userId,
      id,
      name,
      description,
      document,
      baseUpdatedAt
    }) => {
      const existing = await Application.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Record<string, unknown> = {};
      if (name !== undefined) fields.name = name;
      if (description !== undefined) fields.description = description;
      if (document !== undefined) fields.document = JSON.stringify(document);
      const saved = await Application.updateFieldsIfUnchanged(
        existing.id,
        baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return saved ? (saved.toResponse() as unknown as PersistedRecordLike) : null;
    },
    deleteApplication: async ({ userId, id }) => {
      const app = await Application.findById(id);
      if (!app || app.user_id !== userId) return false;
      await app.delete();
      return true;
    },
    listTimelineVersions: async ({ userId, timelineId, limit, saveType }) => {
      const seq = await TimelineSequence.findById(timelineId);
      if (!seq || seq.user_id !== userId) return [];
      const versions = await TimelineSequenceVersion.listForTimeline(seq.id, {
        limit,
        saveType
      });
      return versions.map((v) => toTimelineVersionRow(v, false));
    },
    getTimelineVersion: async ({ userId, timelineId, version }) => {
      const seq = await TimelineSequence.findById(timelineId);
      if (!seq || seq.user_id !== userId) return null;
      const found = await TimelineSequenceVersion.findByVersion(seq.id, version);
      return found ? toTimelineVersionRow(found, true) : null;
    },
    createTimelineVersion: async ({ userId, timelineId, name, saveType }) => {
      const seq = await TimelineSequence.findById(timelineId);
      if (!seq || seq.user_id !== userId) return null;
      const created = await TimelineSequenceVersion.snapshot(seq, {
        saveType: (saveType ?? "manual") as Parameters<
          typeof TimelineSequenceVersion.snapshot
        >[1]["saveType"],
        name: name ?? null
      });
      return toTimelineVersionRow(created, false);
    },
    restoreTimelineVersion: async ({ userId, timelineId, version }) => {
      const seq = await TimelineSequence.findById(timelineId);
      if (!seq || seq.user_id !== userId) {
        return { ok: false, error: `Timeline ${timelineId} was not found.` };
      }
      const found = await TimelineSequenceVersion.findByVersion(seq.id, version);
      if (!found) {
        return {
          ok: false,
          error: `Timeline ${seq.id} has no version ${version}. Call list_timeline_versions to see the available ones.`
        };
      }
      let document: unknown = found.document;
      if (typeof document === "string") {
        try {
          document = JSON.parse(document);
        } catch {
          return {
            ok: false,
            error: "The stored version document is not valid JSON."
          };
        }
      }
      const undo = await TimelineSequenceVersion.snapshot(seq, {
        saveType: "restore",
        name: `Before restore to v${version}`
      });
      let updated: TimelineSequence | null;
      try {
        updated = await TimelineSequence.updateFieldsIfUnchanged(
          seq.id,
          seq.updated_at,
          {
            document: JSON.stringify(document),
            fps: found.fps,
            width: found.width,
            height: found.height,
            duration_ms: found.duration_ms
          }
        );
      } catch (error) {
        return {
          ok: false as const,
          error: `Version ${version} of timeline ${seq.id} cannot be restored: ${
            error instanceof Error ? error.message : String(error)
          }`,
          undoVersion: undo.version
        };
      }
      if (!updated) {
        return {
          ok: false as const,
          error: `Timeline ${seq.id} was modified since it was read (optimistic concurrency conflict); nothing was restored. Retry the call.`,
          undoVersion: undo.version
        };
      }
      return {
        ok: true,
        undoVersion: undo.version,
        updatedAt: updated.updated_at,
        revision: updated.revision
      };
    },
    deleteTimelineVersion: async ({ userId, timelineId, version }) => {
      const seq = await TimelineSequence.findById(timelineId);
      if (!seq || seq.user_id !== userId) return false;
      const found = await TimelineSequenceVersion.findByVersion(seq.id, version);
      if (!found) return false;
      await found.delete();
      return true;
    },
    getCostSummary: async ({ userId, days, executionsLimit }) =>
      (await Prediction.aggregateDashboard(userId, {
        days,
        executionsLimit
      })) as unknown as Record<string, unknown>,
    listDeletedDocuments: async ({ userId, projectId }) =>
      listDeletedDocs(userId, projectId ? { projectId } : {}),
    restoreDeletedDocument: async ({ userId, kind, documentId }) =>
      restoreDeletedDoc(
        userId,
        kind as Parameters<typeof restoreDeletedDoc>[1],
        documentId
      ),
    listErrorTraces: async ({ userId, since, limit, fingerprint, source }) =>
      (await queryErrorTraces(userId, {
        since,
        limit,
        fingerprint,
        source: source && isErrorTraceSource(source) ? source : undefined
      })) as unknown as Array<Record<string, unknown>>,
    summarizeErrorTraces: async ({ userId, since, limit }) =>
      (await summarizeTraces(userId, { since, limit })) as unknown as Array<
        Record<string, unknown>
      >,
    getErrorTrace: async ({ userId, id }) => {
      const res = await findErrorTrace(userId, id);
      if (!res.ok) return { ok: false, reason: res.reason };
      return {
        ok: true,
        trace: res.trace as unknown as Record<string, unknown>
      };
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
    listMemories: async ({ userId, limit, threadId, kind }) =>
      (
        await Memory.list(userId, {
          limit,
          ...(threadId !== undefined && { threadId }),
          ...(kind !== undefined && { kinds: [kind as MemoryKind] })
        })
      ).map(memoryRecord),
    getMemory: async ({ userId, id }) => {
      const memory = await Memory.find(userId, id);
      return memory ? memoryRecord(memory) : null;
    },
    createMemory: async ({ userId, threadId, kind, title, content, resources }) => {
      const memory = await Memory.create<Memory>({
        user_id: userId,
        thread_id: threadId ?? "",
        kind: kind as MemoryKind,
        title,
        content,
        resources: resources && resources.length > 0 ? resources : null
      });
      return memoryRecord(memory);
    },
    updateMemory: async ({ userId, id, kind, title, content, resources }) => {
      const memory = await Memory.find(userId, id);
      if (!memory) return null;
      if (kind !== undefined) memory.kind = kind as MemoryKind;
      if (title !== undefined) memory.title = title;
      if (content !== undefined) memory.content = content;
      if (resources !== undefined) {
        memory.resources = resources && resources.length > 0 ? resources : null;
      }
      await memory.save();
      return memoryRecord(memory);
    },
    deleteMemory: async ({ userId, id }) => {
      const memory = await Memory.find(userId, id);
      if (!memory) return false;
      await memory.delete();
      return true;
    },
    searchMemories: async ({ userId, query, threadId, kind, limit }) =>
      (
        await Memory.search(userId, query, {
          limit: limit ?? 50,
          ...(threadId !== undefined && { threadId }),
          ...(kind !== undefined && { kinds: [kind as MemoryKind] })
        })
      ).map(memoryRecord),
    listSkills: async ({ userId, limit }) =>
      (await Skill.listByUser(userId, limit)).map(skillRecord),
    getSkillByName: async ({ userId, name }) => {
      const skill = await Skill.findByName(userId, name);
      return skill ? skillRecord(skill) : null;
    },
    createSkill: async ({ userId, name, description, content }) => {
      const skill = await Skill.create<Skill>({
        user_id: userId,
        name,
        description,
        content
      });
      return skillRecord(skill);
    },
    updateSkill: async ({ userId, id, name, description, content }) => {
      const skill = await Skill.getForUser<Skill>(userId, id);
      if (!skill) return null;
      if (name !== undefined) skill.name = name;
      if (description !== undefined) skill.description = description;
      if (content !== undefined) skill.content = content;
      await skill.save();
      return skillRecord(skill);
    },
    deleteSkill: ({ userId, id }) => Skill.deleteOwned(userId, id),
    listGenerations: async ({
      userId,
      status,
      provider,
      capability,
      threadId,
      jobId,
      since,
      limit,
      cursor
    }) => {
      const [rows, next] = await Prediction.listGenerations(userId, {
        ...(status !== undefined && { status }),
        ...(provider !== undefined && { provider }),
        ...(capability !== undefined && { capability }),
        ...(threadId !== undefined && { threadId }),
        ...(jobId !== undefined && { jobId }),
        ...(since !== undefined && { since }),
        ...(limit !== undefined && { limit }),
        ...(cursor !== undefined && { startKey: cursor })
      });
      return {
        generations: rows.map(generationRecordRow),
        next: next || null
      };
    },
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
      const now = new Date().toISOString();
      const patch: Partial<typeof jobs.$inferInsert> = { updated_at: now };
      if (set.status !== undefined) patch.status = set.status;
      if (set.started_at !== undefined) patch.started_at = set.started_at;
      if (set.finished_at !== undefined) patch.finished_at = set.finished_at;
      if (set.completed_at !== undefined) patch.completed_at = set.completed_at;
      if (set.failed_at !== undefined) patch.failed_at = set.failed_at;
      if (set.error !== undefined) patch.error = set.error;
      if (set.error_message !== undefined) patch.error_message = set.error_message;
      if (set.cost !== undefined) patch.cost = set.cost;

      const conditions = [eq(jobs.id, id), eq(jobs.user_id, userId)];
      if (unlessStatus && unlessStatus.length > 0) {
        conditions.push(notInArray(jobs.status, [...unlessStatus]));
      }
      const updated = await getPortableDb()
        .update(jobs)
        .set(patch)
        .where(and(...conditions))
        .returning();
      if (updated.length > 0) {
        ModelObserver.notify(
          new Job(updated[0] as Record<string, unknown>),
          ModelChangeEvent.UPDATED
        );
        return { ok: true };
      }
      const existing = await Job.find(userId, id);
      return { ok: false, error: existing ? "conflict" : "not_found" };
    }
  };
}
