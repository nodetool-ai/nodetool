/**
 * Centralized lazy Drizzle fallback for `packages/agents` capability modules.
 *
 * Only loaded by `store-port.ts` when a caller runs capabilities without
 * supplying `run.store` or installing `setDefaultModelInterfaces(...)` (for
 * example standalone unit tests calling `initTestDb()`). Production hosts
 * (`packages/websocket`, `packages/sidecar`, `packages/cli-local`) install
 * their store port and never load this module.
 */
import {
  Application,
  Asset,
  Job,
  JsScript,
  Memory,
  Message,
  Prediction,
  Project,
  Script,
  Secret,
  Setting,
  Skill,
  Storyboard,
  Thread,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  clearSecretCache,
  entityFromAsset,
  getErrorTrace as findErrorTrace,
  isErrorTraceSource,
  listDeletedDocuments as listDeletedDocs,
  listErrorTraces as queryErrorTraces,
  restoreDeletedDocument as restoreDeletedDoc,
  saveAssetInProject,
  summarizeErrorTraces as summarizeTraces,
  type MemoryKind
} from "@nodetool-ai/models";
import { ENTITY_METADATA_KEY, type Entity } from "@nodetool-ai/protocol";
import type {
  AssetRow,
  JobRow,
  MessageRow,
  ThreadRow,
  WorkflowRow
} from "@nodetool-ai/protocol/api-schemas/host.js";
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
type GenerationRecordRow = NonNullable<
  Awaited<
    ReturnType<NonNullable<ProcessingContextModelInterfaces["getGeneration"]>>
  >
>;

function toGenerationRecordRow(
  row: Prediction,
  includeParameters = false
): GenerationRecordRow {
  const record: GenerationRecordRow = {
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
  if (includeParameters) {
    record.parameters = row.parameters ?? null;
  }
  return record;
}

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
) {
  const base = {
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
  if (!includeDocument) {
    return base;
  }
  let parsedDoc: unknown;
  if (typeof version.document === "string") {
    try {
      parsedDoc = JSON.parse(version.document);
    } catch {
      parsedDoc = version.document;
    }
  } else {
    parsedDoc = version.document;
  }
  return { ...base, document: parsedDoc };
}

function toWorkflowRow(wf: Workflow): WorkflowRow {
  const rawGraph = wf.getGraph();
  const graphObj: {
    nodes: unknown[];
    edges: unknown[];
    links?: unknown;
  } = {
    nodes: Array.isArray(rawGraph.nodes) ? rawGraph.nodes : [],
    edges: Array.isArray(rawGraph.edges) ? rawGraph.edges : []
  };
  if (rawGraph.links) {
    graphObj.links = rawGraph.links;
  }
  const graph = graphObj as unknown as NonNullable<WorkflowRow["graph"]>;
  return {
    id: wf.id,
    project_id: wf.project_id ?? "default",
    access: wf.access,
    created_at: wf.created_at ?? null,
    updated_at: wf.updated_at ?? null,
    name: wf.name,
    tool_name: wf.tool_name ?? null,
    description: wf.description ?? null,
    tags: Array.isArray(wf.tags) ? wf.tags : [],
    thumbnail: wf.thumbnail ?? null,
    thumbnail_url: wf.thumbnail_url ?? null,
    graph,
    input_schema: null,
    output_schema: null,
    settings:
      wf.settings && typeof wf.settings === "object" && !Array.isArray(wf.settings)
        ? (wf.settings as Record<string, unknown>)
        : null,
    package_name: wf.package_name ?? null,
    path: wf.path ?? null,
    run_mode: wf.run_mode ?? null,
    workspace_id: wf.workspace_id ?? null,
    required_providers: null,
    required_models: null,
    html_app: wf.html_app ?? null,
    app_doc:
      wf.app_doc && typeof wf.app_doc === "object" && !Array.isArray(wf.app_doc)
        ? (wf.app_doc as Record<string, unknown>)
        : null,
    etag: wf.getEtag() ?? null,
    schema_version: wf.schema_version
  };
}

const ENTITY_ASSET_PAGE_SIZE = 1000;

function toMemoryRecord(memory: Memory): MemoryRecord {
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

function toSkillRecord(skill: Skill): SkillRecord {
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

function toThreadRow(thread: Thread): ThreadRow {
  return {
    id: thread.id,
    user_id: thread.user_id,
    project_id: thread.project_id ?? "default",
    title: thread.title ?? "",
    workflow_id: thread.workflow_id ?? null,
    kind: thread.kind,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
    etag: thread.getEtag()
  };
}

function toMessageRow(message: Message): MessageRow & Record<string, unknown> {
  return {
    type: "message",
    id: message.id,
    thread_id: message.thread_id,
    user_id: message.user_id,
    role: message.role,
    name: message.name ?? null,
    content: message.content ?? null,
    tool_calls: message.tool_calls ?? null,
    tool_call_id: message.tool_call_id ?? null,
    input_files: message.input_files ?? null,
    output_files: message.output_files ?? null,
    provider: message.provider ?? null,
    model: message.model ?? null,
    cost: message.cost ?? null,
    workflow_id: message.workflow_id ?? null,
    graph: message.graph ?? null,
    tools: message.tools ?? null,
    collections: message.collections ?? null,
    agent_mode: message.agent_mode ?? null,
    help_mode: message.help_mode ?? null,
    agent_execution_id: message.agent_execution_id ?? null,
    execution_event_type: message.execution_event_type ?? null,
    workflow_target: message.workflow_target ?? null,
    media_generation: message.media_generation ?? null,
    created_at: message.created_at,
    updated_at: message.created_at
  };
}

function toJobRow(job: Job, includeOutputs: boolean): JobRow & Record<string, unknown> {
  return {
    id: job.id,
    workflow_id: job.workflow_id,
    user_id: job.user_id,
    project_id: job.project_id ?? "default",
    job_type: "workflow",
    status: job.status,
    name: job.name ?? null,
    started_at: job.started_at ?? null,
    finished_at: job.finished_at ?? null,
    error: job.error ?? null,
    cost: job.cost ?? null,
    outputs: includeOutputs ? job.runOutputs() : null,
    params: job.params ?? null,
    progress: job.progressRecord()
  };
}

export function drizzleFallbackStore(): ProcessingContextModelInterfaces {
  return {
    getSetting: async ({ userId, key }) => {
      const setting = await Setting.find(userId, key);
      return setting && setting.value.length > 0 ? setting.value : null;
    },
    setSetting: async ({ userId, key, value }) => {
      await Setting.upsert({ userId, key, value });
      clearSecretCache(userId, key);
    },
    listSecretKeys: async ({ userId }) => {
      const [stored] = await Secret.listForUser(userId, 1000);
      return stored.map((row) => row.key);
    },
    getAsset: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      return asset ? toAssetRow(asset) : null;
    },
    listAssets: async ({ userId, projectId, query, cursor }) => {
      const paginateOpts: NonNullable<Parameters<typeof Asset.paginate>[1]> = {};
      if (projectId && projectId !== "default") {
        paginateOpts.projectId = projectId;
      }
      if (query?.content_type) {
        paginateOpts.contentType = query.content_type;
      }
      if (query?.parent_id) {
        paginateOpts.parentId = query.parent_id;
      }
      if (query?.workflow_id) {
        paginateOpts.workflowId = query.workflow_id;
      }
      if (query?.page_size !== undefined) {
        paginateOpts.limit = query.page_size;
      }
      if (cursor) {
        paginateOpts.startKey = cursor;
      }
      const [rows, next] = await Asset.paginate(userId, paginateOpts);
      return { rows: rows.map(toAssetRow), next: next || null };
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
    listThreads: async ({ userId, projectId, query, cursor }) => {
      const paginateOpts: NonNullable<Parameters<typeof Thread.paginate>[1]> = {
        limit: query?.limit ?? 50,
        reverse: query?.reverse,
        workflowId: query?.workflow_id,
        startKey: cursor ?? undefined
      };
      if (projectId && projectId !== "default") {
        paginateOpts.projectId = projectId;
      }
      const [rows, next] = await Thread.paginate(userId, paginateOpts);
      return { rows: rows.map(toThreadRow), next: next || null };
    },
    getThread: async ({ userId, id }) => {
      const thread = await Thread.find(userId, id);
      return thread ? toThreadRow(thread) : null;
    },
    getMessages: async ({ userId, threadId, limit, startKey, reverse }) => {
      const [msgs, cursor] = await Message.paginate(threadId, {
        limit: limit ?? 1000,
        startKey: startKey ?? undefined,
        reverse: reverse ?? false
      });
      return {
        messages: msgs.filter((m) => m.user_id === userId).map((m) => ({ ...m })),
        next: cursor || null
      };
    },
    listMessages: async ({ userId, query, cursor }) => {
      const thread = await Thread.find(userId, query.thread_id);
      if (!thread) return { rows: [], next: null };
      const [items, nextCursor] = await Message.paginate(query.thread_id, {
        limit: query.limit ?? 100,
        startKey: cursor ?? undefined,
        reverse: query.reverse
      });
      return {
        rows: items.filter((m) => m.user_id === userId).map(toMessageRow),
        next: nextCursor || null
      };
    },
    getMessage: async ({ userId, id }) => {
      const message = await Message.find(id);
      if (!message || message.user_id !== userId) return null;
      return toMessageRow(message);
    },
    listSkills: async ({ userId, limit }) =>
      (await Skill.listByUser(userId, limit)).map(toSkillRecord),
    getSkillByName: async ({ userId, name }) => {
      const skill = await Skill.findByName(userId, name);
      return skill ? toSkillRecord(skill) : null;
    },
    createSkill: async ({ userId, name, description, content }) => {
      const skill = await Skill.create<Skill>({
        user_id: userId,
        name,
        description,
        content
      });
      return toSkillRecord(skill);
    },
    updateSkill: async ({ userId, id, name, description, content }) => {
      const skill = await Skill.getForUser<Skill>(userId, id);
      if (!skill) return null;
      if (name !== undefined) skill.name = name;
      if (description !== undefined) skill.description = description;
      if (content !== undefined) skill.content = content;
      await skill.save();
      return toSkillRecord(skill);
    },
    deleteSkill: ({ userId, id }) => Skill.deleteOwned(userId, id),
    listMemories: async ({ userId, limit, threadId, kind }) =>
      (
        await Memory.list(userId, {
          limit,
          ...(threadId !== undefined && { threadId }),
          ...(kind !== undefined && { kinds: [kind as MemoryKind] })
        })
      ).map(toMemoryRecord),
    getMemory: async ({ userId, id }) => {
      const memory = await Memory.find(userId, id);
      return memory ? toMemoryRecord(memory) : null;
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
      return toMemoryRecord(memory);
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
      return toMemoryRecord(memory);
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
      ).map(toMemoryRecord),
    listEntities: async ({ userId, projectId, kind, tags, nameContains, limit }) => {
      const maxResults = limit !== undefined ? Math.max(limit, 0) : undefined;
      if (maxResults === 0) return [];
      const wantedName = nameContains?.trim().toLowerCase() ?? "";
      const matched: Entity[] = [];
      const seenCursors = new Set<string>();
      const seenIds = new Set<string>();
      let startKey: string | undefined;

      for (;;) {
        const paginateOptions: Parameters<typeof Asset.paginate>[1] = {
          contentType: "image",
          projectId,
          limit: ENTITY_ASSET_PAGE_SIZE
        };
        if (startKey) {
          paginateOptions.startKey = startKey;
        }
        const [assets, nextKey] = await Asset.paginate(userId, paginateOptions);
        for (const asset of assets) {
          if (seenIds.has(asset.id)) continue;
          seenIds.add(asset.id);
          const entity = entityFromAsset(asset);
          if (!entity) continue;
          if (kind && entity.kind !== kind) continue;
          if (tags && tags.length > 0) {
            const entityTags = new Set(entity.tags ?? []);
            if (!tags.every((tag) => entityTags.has(tag))) continue;
          }
          if (wantedName && !entity.name.toLowerCase().includes(wantedName)) {
            continue;
          }
          matched.push(entity);
          if (maxResults !== undefined && matched.length >= maxResults) {
            return matched;
          }
        }
        if (!nextKey || seenCursors.has(nextKey)) {
          break;
        }
        seenCursors.add(nextKey);
        startKey = nextKey;
      }
      return matched;
    },
    getEntity: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      return asset ? entityFromAsset(asset) : null;
    },
    upsertEntity: async ({
      userId,
      projectId,
      kind,
      name,
      descriptor,
      imageAssetId,
      description,
      tags,
      voiceId,
      lora,
      palette,
      source
    }) => {
      const asset = await Asset.find(userId, imageAssetId);
      if (!asset) throw new Error(`Asset ${imageAssetId} was not found.`);
      if (!asset.content_type.startsWith("image/")) {
        throw new Error(
          `${asset.name || asset.id} is a ${asset.content_type} asset; entities are image assets. Generate or upload an image first.`
        );
      }
      const refusal = Asset.systemEntityRefusal(asset);
      if (refusal) throw new Error(refusal);
      const created = entityFromAsset(asset) === null;
      const rawMarker = asset.metadata?.[ENTITY_METADATA_KEY];
      const marker: Record<string, unknown> =
        rawMarker && typeof rawMarker === "object" && !Array.isArray(rawMarker)
          ? { ...(rawMarker as Record<string, unknown>) }
          : {};
      marker["kind"] = kind;
      marker["name"] = name;
      marker["descriptor"] = descriptor;
      if (description !== undefined) marker["description"] = description;
      if (tags !== undefined) marker["tags"] = tags;
      if (voiceId !== undefined) {
        if (voiceId === null) delete marker["voice_id"];
        else marker["voice_id"] = voiceId;
      }
      if (lora !== undefined) {
        if (lora === null) delete marker["lora"];
        else marker["lora"] = lora;
      }
      if (palette !== undefined) {
        if (palette === null) delete marker["palette"];
        else marker["palette"] = palette;
      }
      if (source !== undefined) marker["source"] = source;
      asset.metadata = {
        ...(asset.metadata ?? {}),
        [ENTITY_METADATA_KEY]: marker
      };
      if (projectId !== undefined) {
        await saveAssetInProject(asset, projectId);
      } else {
        await asset.save();
      }
      const entity = entityFromAsset(asset);
      if (!entity) throw new Error("The entity marker was not readable after saving.");
      return { entity, created };
    },
    updateEntity: async ({
      userId,
      id,
      projectId,
      kind,
      name,
      descriptor,
      imageAssetId,
      description,
      tags,
      voiceId,
      lora,
      palette,
      source
    }) => {
      const asset = await Asset.find(userId, id);
      if (!asset) return null;
      if (!entityFromAsset(asset)) return null;
      const refusal = Asset.systemEntityRefusal(asset);
      if (refusal) throw new Error(refusal);
      const rawMarker = asset.metadata?.[ENTITY_METADATA_KEY];
      const marker: Record<string, unknown> =
        rawMarker && typeof rawMarker === "object" && !Array.isArray(rawMarker)
          ? { ...(rawMarker as Record<string, unknown>) }
          : {};
      if (kind !== undefined) marker["kind"] = kind;
      if (name !== undefined) marker["name"] = name;
      if (descriptor !== undefined) marker["descriptor"] = descriptor;
      if (description !== undefined) marker["description"] = description;
      if (tags !== undefined) marker["tags"] = tags;
      if (voiceId !== undefined) {
        if (voiceId === null) delete marker["voice_id"];
        else marker["voice_id"] = voiceId;
      }
      if (lora !== undefined) {
        if (lora === null) delete marker["lora"];
        else marker["lora"] = lora;
      }
      if (palette !== undefined) {
        if (palette === null) delete marker["palette"];
        else marker["palette"] = palette;
      }
      if (source !== undefined) marker["source"] = source;
      if (imageAssetId !== undefined) {
        if (imageAssetId === asset.id) {
          delete marker["reference_asset_id"];
        } else {
          marker["reference_asset_id"] = imageAssetId;
        }
      }
      asset.metadata = {
        ...(asset.metadata ?? {}),
        [ENTITY_METADATA_KEY]: marker
      };
      if (projectId !== undefined) {
        await saveAssetInProject(asset, projectId);
      } else {
        await asset.save();
      }
      return entityFromAsset(asset);
    },
    deleteEntity: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      if (!asset || !entityFromAsset(asset)) return false;
      const refusal = Asset.systemEntityRefusal(asset);
      if (refusal) throw new Error(refusal);
      const nextMetadata = { ...(asset.metadata ?? {}) };
      delete nextMetadata[ENTITY_METADATA_KEY];
      asset.metadata = nextMetadata;
      await asset.save();
      return true;
    },
    listJobs: async ({ userId, projectId, query, cursor }) => {
      const paginateOpts: NonNullable<Parameters<typeof Job.paginate>[1]> = {
        limit: query?.limit ?? 50,
        workflowId: query?.workflow_id,
        startKey: cursor ?? undefined
      };
      if (projectId && projectId !== "default") {
        paginateOpts.projectId = projectId;
      }
      const [items, nextCursor] = await Job.paginate(userId, paginateOpts);
      const includeOutputs = Boolean(query?.include_outputs);
      return {
        rows: items.map((job) => toJobRow(job, includeOutputs)),
        next: nextCursor || null
      };
    },
    getHostJob: async ({ userId, id }) => {
      const job = await Job.find(userId, id);
      return job ? toJobRow(job, true) : null;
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
    ownsProject: async ({ userId, projectId }) => {
      if (projectId === `personal:${userId}`) {
        await Project.preparePersonal(userId);
        return true;
      }
      return (await Project.findOwned(userId, projectId)) !== null;
    },
    listProjects: async ({ userId, query }) => {
      await Project.preparePersonal(userId);
      const rows = await Project.listByUser(
        userId,
        query?.limit ?? 50,
        query?.archived === true
      );
      return rows.map((p) => p.toResponse());
    },
    getProject: async ({ userId, id }) => {
      const project = await Project.findOwned(userId, id);
      return project ? project.toResponse() : null;
    },
    createProject: async ({ userId, input }) => {
      const created = await Project.insertNew({
        user_id: userId,
        name: input.name.trim(),
        kind: input.kind ?? ""
      });
      if (!created) throw new Error("The project could not be created.");
      return created.toResponse();
    },
    updateProject: async ({ userId, id, patch }) => {
      const existing = await Project.findOwned(userId, id);
      if (!existing) return null;
      const fields: { name?: string; kind?: string } = {};
      if (patch.name !== undefined) fields.name = patch.name;
      if (patch.kind !== undefined) fields.kind = patch.kind;
      const updated =
        Object.keys(fields).length > 0
          ? await Project.updateOwned(userId, existing.id, fields)
          : existing;
      return updated ? updated.toResponse() : null;
    },
    archiveProject: async ({ userId, id }) => {
      const toggled = await Project.archiveOwned(userId, id);
      return toggled ? toggled.toResponse() : null;
    },
    restoreProject: async ({ userId, id }) => {
      const toggled = await Project.restoreOwned(userId, id);
      return toggled ? toggled.toResponse() : null;
    },
    deleteProject: async ({ userId, id }) => Project.deleteOwned(userId, id),
    getWorkflow: async ({ userId, id, forEdit }) => {
      const wf = forEdit
        ? await Workflow.findForEdit(userId, id)
        : await Workflow.find(userId, id);
      return wf ? toWorkflowRow(wf) : null;
    },
    updateWorkflow: async ({ userId, id, patch }) => {
      const wf = await Workflow.findForEdit(userId, id);
      if (!wf) return null;
      const fields: Record<string, unknown> = {};
      if (patch.name !== undefined) fields.name = patch.name;
      if (patch.description !== undefined) fields.description = patch.description;
      if (patch.tags !== undefined) fields.tags = patch.tags;
      if (patch.graph !== undefined) fields.graph = patch.graph;
      if (patch.settings !== undefined) fields.settings = patch.settings;
      if (patch.run_mode !== undefined) fields.run_mode = patch.run_mode;
      const persisted = await Workflow.updateFieldsIfUnchanged(
        wf.id,
        patch.baseUpdatedAt ?? wf.updated_at,
        fields
      );
      return persisted ? toWorkflowRow(persisted) : null;
    },
    getScript: async ({ userId, id }) => {
      const row = await Script.findById(id);
      if (!row || row.user_id !== userId) return null;
      return row.toResponse() as unknown as PersistedRecordLike;
    },
    listScripts: async ({ userId, projectId, limit }) => {
      const rows =
        projectId && projectId !== "default"
          ? await Script.listByProject(userId, projectId, limit ?? 50)
          : await Script.listByUser(userId, limit ?? 50);
      return rows.map((row) => row.toResponse() as unknown as PersistedRecordLike);
    },
    createScript: async ({ userId, id, projectId, name, document }) => {
      if (id) {
        const existing = await Script.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`A script with id ${id} already exists.`);
          }
          return existing.toResponse() as unknown as PersistedRecordLike;
        }
      }
      const created = await Script.insertNew({
        ...(id !== undefined && { id }),
        user_id: userId,
        project_id: projectId ?? "default",
        name: name ?? "Untitled script",
        document: JSON.stringify(document)
      });
      if (!created) throw new Error("Failed to create script");
      return created.toResponse() as unknown as PersistedRecordLike;
    },
    updateScript: async ({ userId, id, name, document, timelineId, storyboardId, baseUpdatedAt }) => {
      const existing = await Script.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Record<string, unknown> = {};
      if (name !== undefined) fields.name = name;
      if (document !== undefined) fields.document = JSON.stringify(document);
      if (timelineId !== undefined) fields.timeline_id = timelineId;
      if (storyboardId !== undefined) fields.storyboard_id = storyboardId;
      const saved = await Script.updateFieldsIfUnchanged(
        existing.id,
        baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return saved ? (saved.toResponse() as unknown as PersistedRecordLike) : null;
    },
    deleteScript: ({ userId, id }) => Script.deleteOwned(userId, id),
    getStoryboard: async ({ userId, id }) => {
      const board = await Storyboard.findById(id);
      if (!board || board.user_id !== userId) return null;
      return board.toResponse() as unknown as PersistedRecordLike;
    },
    createStoryboard: async ({ userId, id, name, projectId, document }) => {
      if (id) {
        const existing = await Storyboard.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Storyboard not found: ${id}`);
          }
          return existing.toResponse() as unknown as PersistedRecordLike;
        }
      }
      const board = new Storyboard({
        ...(id !== undefined && { id }),
        user_id: userId,
        name: name ?? "Untitled storyboard",
        project_id: projectId ?? "default",
        document: JSON.stringify(document)
      });
      await board.save();
      return board.toResponse() as unknown as PersistedRecordLike;
    },
    getTimelineSequence: async ({ userId, id }) => {
      const seq = await TimelineSequence.findById(id);
      if (!seq || seq.user_id !== userId) return null;
      return seq.toTimelineSequence() as unknown as PersistedRecordLike;
    },
    createTimelineSequence: async ({ userId, sequence }) => {
      const seq = TimelineSequence.fromTimelineSequence(
        userId,
        sequence as Parameters<typeof TimelineSequence.fromTimelineSequence>[1]
      );
      await seq.save();
      return seq.toTimelineSequence() as unknown as PersistedRecordLike;
    },
    updateTimelineSequence: async ({ userId, id, sequence, baseUpdatedAt }) => {
      const existing = await TimelineSequence.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const next = TimelineSequence.fromTimelineSequence(
        userId,
        sequence as Parameters<typeof TimelineSequence.fromTimelineSequence>[1]
      );
      const updated = await TimelineSequence.updateFieldsIfUnchanged(
        id,
        baseUpdatedAt ?? existing.updated_at,
        {
          name: next.name,
          fps: next.fps,
          width: next.width,
          height: next.height,
          duration_ms: next.duration_ms,
          document: next.document
        }
      );
      return updated
        ? (updated.toTimelineSequence() as unknown as PersistedRecordLike)
        : null;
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
    getGeneration: async ({ userId, id, includeParameters }) => {
      const row = await Prediction.findForUser(userId, id);
      return row ? toGenerationRecordRow(row, includeParameters) : null;
    },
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
        generations: rows.map((r) => toGenerationRecordRow(r)),
        next: next || null
      };
    },
    requestGenerationCancellation: async ({ userId, id }) => {
      const ok = await Prediction.requestCancellation(id, userId);
      return ok ? { ok: true } : { ok: false, error: "conflict" };
    },
    updateGenerationRecord: async ({ userId, id, expect, set }) => {
      if (expect?.status === "running" && set?.status === "cancelled") {
        const ok = await Prediction.markCancelledIfRunning(id, userId);
        if (!ok) return { ok: false, error: "conflict" };
        const updated = await Prediction.findForUser(userId, id);
        return updated
          ? { ok: true, row: toGenerationRecordRow(updated) }
          : { ok: false, error: "not_found" };
      }
      const row = await Prediction.findForUser(userId, id);
      if (!row) return { ok: false, error: "not_found" };
      if (expect?.status !== undefined && row.status !== expect.status) {
        return { ok: false, error: "conflict" };
      }
      Object.assign(row, set);
      await row.save();
      return { ok: true, row: toGenerationRecordRow(row) };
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
    updateJsScript: async ({ userId, id, name, description, code, document, baseUpdatedAt }) => {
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
    updateApplication: async ({ userId, id, name, description, document, baseUpdatedAt }) => {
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
    }
  };
}
