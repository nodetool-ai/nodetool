/**
 * The model interfaces a graph uses to reach the documents a director approves:
 * storyboards and the entity library.
 *
 * They live here rather than in `session/model-interfaces.ts` so the CLI's
 * local (no-server) runs get the same implementations — a `nodetool debug` run
 * of a graph that recasts a board has to write the same rows the server does,
 * or the harness proves nothing about the server.
 */

import {
  Asset,
  ImageDocument,
  Job,
  Message,
  Project,
  Script,
  Setting,
  Storyboard,
  Thread,
  TimelineSequence,
  Workflow,
  entityFromAsset,
  saveAssetInProject,
  type JobStatus,
  type WorkflowGraph
} from "@nodetool-ai/models/documents";
import {
  ENTITY_METADATA_KEY,
  isRecord,
  isString,
  readEntityMarker,
  type Entity,
  type EntityMarker
} from "@nodetool-ai/protocol";
import type {
  AssetRow as HostAssetRow,
  JobRow as HostJobRow,
  MessageRow as HostMessageRow,
  ProjectRow as HostProjectRow,
  SettingRow as HostSettingRow,
  ThreadRow as HostThreadRow,
  WorkflowRow as HostWorkflowRow
} from "@nodetool-ai/protocol/api-schemas/host.js";
import { z } from "zod";
import { sceneClipClaim } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type {
  EntityUpsertArgs,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime/context";
import { mergedStoryboardDocument } from "./document-kinds.js";

const storyboardShotMergeSchema = z.looseObject({
  id: z.string(),
  status: z.string().optional(),
  clip: z
    .looseObject({
      asset_id: z.string().nullable().optional(),
      uri: z.string().nullable().optional(),
      temp_id: z.string().nullable().optional()
    })
    .nullish()
});

const storyboardDocumentMergeSchema = z.looseObject({
  shots: z.array(storyboardShotMergeSchema),
  screenplay: z
    .looseObject({
      shots: z.array(storyboardShotMergeSchema).optional()
    })
    .nullish(),
  scene_clip_claims: z.array(sceneClipClaim).optional()
});

/** Image assets scanned per database page when walking the entity library. */
const ENTITY_ASSET_PAGE_SIZE = 1000;

const norm = (value: string): string => value.trim().toLowerCase();

/**
 * The entity row an upsert writes to: the one a previous run of the same graph
 * made (`source.key`), else the one with the same kind and name in the same
 * project. Null when neither exists and the entity is new.
 *
 * A caller that gives a key never lands on a row carrying a *different* key.
 * Two SKUs of one product share a display name, so name matching would make the
 * second SKU overwrite the first's descriptor, picture and key — and inherit
 * its recast mapping. A row carrying no key of its own is still fair game: that
 * is how an entity a person made by hand becomes the graph's on the first keyed
 * run, instead of gaining a duplicate beside it.
 */
async function findUpsertTarget(args: EntityUpsertArgs): Promise<Asset | null> {
  const key = args.source?.key?.trim();
  const name = norm(args.name);
  const seenCursors = new Set<string>();
  let startKey: string | undefined;
  let nameFallback: Asset | null = null;

  for (;;) {
    const paginateOptions: Parameters<typeof Asset.paginate>[1] = {
      contentType: "image",
      projectId: args.projectId,
      limit: ENTITY_ASSET_PAGE_SIZE
    };
    if (startKey) {
      paginateOptions.startKey = startKey;
    }
    const [assets, nextKey] = await Asset.paginate(args.userId, paginateOptions);
    for (const asset of assets) {
      const marker = readEntityMarker(asset.metadata);
      if (!marker) continue;
      if (key) {
        if (marker.source?.key === key) {
          return asset;
        }
        if (
          !nameFallback &&
          marker.kind === args.kind &&
          norm(marker.name) === name &&
          !marker.source?.key?.trim()
        ) {
          nameFallback = asset;
        }
      } else if (marker.kind === args.kind && norm(marker.name) === name) {
        return asset;
      }
    }
    if (!nextKey || seenCursors.has(nextKey)) {
      break;
    }
    seenCursors.add(nextKey);
    startKey = nextKey;
  }

  return nameFallback;
}

/**
 * Write the marker fields onto an asset's metadata and save it. Optional
 * fields are left alone when the caller did not pass them, so a re-run that
 * only knows the name and descriptor does not wipe a hand-written description.
 */
async function writeEntityMarker(
  asset: Asset,
  args: EntityUpsertArgs
): Promise<Entity> {
  const refusal = Asset.systemEntityRefusal(asset);
  if (refusal) {
    throw new Error(refusal);
  }
  const raw = asset.metadata?.[ENTITY_METADATA_KEY];
  // SAFETY: a stored marker is a JSON object whose keys follow EntityMarker.
  // Unknown keys are kept, and kind, name and descriptor are overwritten below.
  const marker = (isRecord(raw) ? { ...raw } : {}) as Partial<EntityMarker>;
  marker["kind"] = args.kind;
  marker["name"] = args.name;
  marker["descriptor"] = args.descriptor;
  if (args.description !== undefined) marker["description"] = args.description;
  if (args.tags !== undefined) marker["tags"] = args.tags;
  if (args.voiceId !== undefined) {
    if (args.voiceId === null) delete marker["voice_id"];
    else marker["voice_id"] = args.voiceId;
  }
  if (args.source !== undefined) marker["source"] = { ...args.source };
  // A swap points the entity's picture at another asset rather than moving the
  // marker: the id boards and scripts store is the marker asset's, and moving
  // it would leave every one of those references dangling.
  if (args.imageAssetId && args.imageAssetId !== asset.id) {
    marker["reference_asset_id"] = args.imageAssetId;
  } else {
    delete marker["reference_asset_id"];
  }

  asset.metadata = { ...(asset.metadata ?? {}), [ENTITY_METADATA_KEY]: marker };
  if (args.projectId) {
    // Takes the asset's file along when it is a file in its project folder.
    await saveAssetInProject(asset, args.projectId);
  } else {
    await asset.save();
  }

  const entity = entityFromAsset(asset);
  if (!entity) {
    throw new Error(`Entity marker on asset ${asset.id} was not readable`);
  }
  return entity;
}

/** Storyboards, mirroring the script trio: owner-scoped reads, CAS updates. */
export function storyboardModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  | "getStoryboard"
  | "listStoryboards"
  | "findRecastStoryboard"
  | "createStoryboard"
  | "updateStoryboard"
  | "deleteStoryboard"
> {
  return {
    getStoryboard: async ({ userId, id }) => {
      const board = await Storyboard.findById(id);
      if (!board || board.user_id !== userId) return null;
      return board.toResponse();
    },
    listStoryboards: async ({ userId, projectId, limit }) => {
      const boards = projectId
        ? await Storyboard.listByProject(projectId, userId, limit)
        : await Storyboard.listByUser(userId, limit);
      return boards.map((board) => board.toResponse());
    },
    // Scoped, not listed: `listStoryboards` answers with a window of the most
    // recently updated rows, and a catalog batch bigger than that window would
    // stop finding the copies it made and re-render them every pass.
    findRecastStoryboard: async ({
      userId,
      projectId,
      templateId,
      recastKey
    }) => {
      const board = await Storyboard.findRecast({
        userId,
        projectId,
        templateId,
        recastKey
      });
      return board ? board.toResponse() : null;
    },
    createStoryboard: async ({ userId, id, name, projectId, document }) => {
      if (id) {
        const existing = await Storyboard.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Storyboard not found: ${id}`);
          }
          return existing.toResponse();
        }
      }
      const board = new Storyboard({
        id,
        user_id: userId,
        name: name ?? "Untitled storyboard",
        project_id: projectId ?? "default",
        document: JSON.stringify(document)
      });
      await board.save();
      return board.toResponse();
    },
    updateStoryboard: async ({
      userId,
      id,
      name,
      document,
      timelineId,
      baseUpdatedAt,
      ops
    }) => {
      const existing = await Storyboard.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Parameters<typeof Storyboard.updateFieldsIfUnchanged>[2] =
        {};
      if (name !== undefined) fields.name = name;
      if (document !== undefined) {
        const parsed = storyboardDocumentMergeSchema.safeParse(document);
        const merged = parsed.success
          ? mergedStoryboardDocument(existing.toDocument(), parsed.data)
          : document;
        fields.document = JSON.stringify(merged);
      }
      if (timelineId !== undefined) fields.timeline_id = timelineId;
      const updated = await Storyboard.updateFieldsIfUnchanged(
        existing.id,
        baseUpdatedAt ?? existing.updated_at,
        fields,
        ops ? { ops: [...ops] } : undefined
      );
      return updated ? updated.toResponse() : null;
    },
    deleteStoryboard: async ({ userId, id }) => {
      return Storyboard.deleteOwned(userId, id);
    }
  };
}

/**
 * The entity library. An entity is an image asset carrying a marker, so every
 * read here is an owner-scoped asset read and every write is a metadata write —
 * the same path the `entities` agent capability takes.
 */
function normalizeEntityLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) {
    return undefined;
  }
  if (!Number.isFinite(limit)) {
    return limit > 0 ? undefined : 0;
  }
  return Math.max(Math.trunc(limit), 0);
}

export function entityModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  "listEntities" | "getEntity" | "upsertEntity" | "updateEntity" | "deleteEntity"
> {
  return {
    listEntities: async ({
      userId,
      projectId,
      kind,
      tags,
      nameContains,
      limit
    }) => {
      const maxResults = normalizeEntityLimit(limit);
      if (maxResults === 0) return [];
      const wanted = nameContains ? norm(nameContains) : "";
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
          if (wanted && !norm(entity.name).includes(wanted)) continue;
          if (tags && tags.length > 0) {
            const own = entity.tags ?? [];
            if (!tags.every((tag) => own.includes(tag))) continue;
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
      // An asset owned by someone else reads as missing, and an untagged one is
      // not an entity — the library only sees assets carrying the marker.
      const asset = await Asset.find(userId, id);
      return asset ? entityFromAsset(asset) : null;
    },
    upsertEntity: async (args) => {
      const asset = await Asset.find(args.userId, args.imageAssetId);
      if (!asset) {
        throw new Error(`Asset ${args.imageAssetId} was not found`);
      }
      if (!asset.content_type.startsWith("image/")) {
        throw new Error(
          `${asset.name || asset.id} is a ${asset.content_type} asset; entities are image assets`
        );
      }
      const validatedArgs = { ...args, imageAssetId: asset.id };
      const existing = await findUpsertTarget(validatedArgs);
      if (existing) {
        return {
          entity: await writeEntityMarker(existing, validatedArgs),
          created: false
        };
      }
      return {
        entity: await writeEntityMarker(asset, validatedArgs),
        created: true
      };
    },
    updateEntity: async (args) => {
      const asset = await Asset.find(args.userId, args.id);
      if (!asset) return null;
      const existing = entityFromAsset(asset);
      if (!existing) return null;
      const existingMarker = readEntityMarker(asset.metadata);
      let nextImageAssetId = existingMarker?.reference_asset_id ?? asset.id;
      if (args.imageAssetId !== undefined) {
        const imgAsset = await Asset.find(args.userId, args.imageAssetId);
        if (!imgAsset) {
          throw new Error(`Asset ${args.imageAssetId} was not found`);
        }
        if (!imgAsset.content_type.startsWith("image/")) {
          throw new Error(
            `${imgAsset.name || imgAsset.id} is a ${imgAsset.content_type} asset; entities are image assets`
          );
        }
        nextImageAssetId = imgAsset.id;
      }
      return writeEntityMarker(asset, {
        userId: args.userId,
        projectId: args.projectId ?? existing.project_id,
        kind: args.kind ?? existing.kind,
        name: args.name ?? existing.name,
        descriptor: args.descriptor ?? existing.descriptor,
        imageAssetId: nextImageAssetId,
        description: args.description,
        tags: args.tags,
        voiceId: args.voiceId,
        source: args.source
      });
    },
    deleteEntity: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      if (!asset || !entityFromAsset(asset)) return false;
      const refusal = Asset.systemEntityRefusal(asset);
      if (refusal) {
        throw new Error(refusal);
      }
      const nextMetadata = { ...(asset.metadata ?? {}) };
      delete nextMetadata[ENTITY_METADATA_KEY];
      asset.metadata = nextMetadata;
      await asset.save();
      return true;
    }
  };
}

type SequenceDoc = Parameters<typeof TimelineSequence.fromTimelineSequence>[1];

/** All three groups, for a host installing the whole document surface. */
/**
 * Scripts and timeline sequences, owner-scoped with CAS updates.
 *
 * These live here rather than beside the server session because the CLI
 * installs this module: without them `nodetool debug` cannot run a single
 * `nodetool.script.*` or `nodetool.timeline.*` node, which is most of what the
 * graph-resource fixtures do.
 */
export function scriptModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  | "getTimelineSequence"
  | "listTimelineSequences"
  | "createTimelineSequence"
  | "updateTimelineSequence"
  | "deleteTimelineSequence"
  | "getScript"
  | "listScripts"
  | "createScript"
  | "updateScript"
  | "deleteScript"
> {
  return {
    getTimelineSequence: async ({ userId, id }) => {
      const seq = await TimelineSequence.findById(id);
      if (!seq || seq.user_id !== userId) return null;
      return seq.toTimelineSequence();
    },
    listTimelineSequences: async ({ userId, projectId, limit }) => {
      const sequences = projectId
        ? await TimelineSequence.listByProject(projectId, userId, limit)
        : await TimelineSequence.listByUser(userId, limit);
      return sequences.map((seq) => seq.toTimelineSequence());
    },
    createTimelineSequence: async ({ userId, sequence }) => {
      // SAFETY: the context contract says nodes pass a TimelineSequence
      // document, and fromTimelineSequence reads its fields defensively.
      const seqDoc = sequence as SequenceDoc;
      if (seqDoc && isString(seqDoc.id) && seqDoc.id.length > 0) {
        const existing = await TimelineSequence.findById(seqDoc.id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Timeline sequence not found: ${seqDoc.id}`);
          }
          return existing.toTimelineSequence();
        }
      }
      const seq = TimelineSequence.fromTimelineSequence(userId, seqDoc);
      await seq.save();
      return seq.toTimelineSequence();
    },
    updateTimelineSequence: async ({ userId, id, sequence, baseUpdatedAt }) => {
      const existing = await TimelineSequence.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      // SAFETY: the context contract says nodes pass a TimelineSequence
      // document, and fromTimelineSequence reads its fields defensively.
      const seqDoc = sequence as SequenceDoc;
      const next = TimelineSequence.fromTimelineSequence(userId, seqDoc);
      const expectedUpdatedAt =
        baseUpdatedAt ??
        (isString(seqDoc?.updatedAt) && seqDoc.updatedAt.length > 0
          ? seqDoc.updatedAt
          : existing.updated_at);
      const updated = await TimelineSequence.updateFieldsIfUnchanged(
        existing.id,
        expectedUpdatedAt,
        {
          name: next.name,
          fps: next.fps,
          width: next.width,
          height: next.height,
          duration_ms: next.duration_ms,
          document: next.document
        }
      );
      return updated ? updated.toTimelineSequence() : null;
    },
    deleteTimelineSequence: async ({ userId, id }) => {
      return TimelineSequence.deleteOwned(userId, id);
    },
    getScript: async ({ userId, id }) => {
      const script = await Script.findById(id);
      if (!script || script.user_id !== userId) return null;
      return script.toResponse();
    },
    listScripts: async ({ userId, projectId, timelineId, limit }) => {
      const items = projectId
        ? await Script.listByProject(projectId, userId, limit)
        : await Script.listByUser(userId, limit);
      return items
        .filter(
          (script) =>
            timelineId === undefined || script.timeline_id === timelineId
        )
        .map((script) => script.toResponse());
    },
    createScript: async ({ userId, id, name, projectId, document }) => {
      if (id) {
        const existing = await Script.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Script not found: ${id}`);
          }
          return existing.toResponse();
        }
      }
      const script = new Script({
        id,
        user_id: userId,
        name: name ?? "Untitled script",
        project_id: projectId ?? "default",
        document: JSON.stringify(document)
      });
      await script.save();
      return script.toResponse();
    },
    updateScript: async ({
      userId,
      id,
      name,
      document,
      timelineId,
      storyboardId,
      baseUpdatedAt
    }) => {
      const existing = await Script.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Parameters<typeof Script.updateFieldsIfUnchanged>[2] = {};
      if (name !== undefined) fields.name = name;
      if (document !== undefined) fields.document = JSON.stringify(document);
      if (timelineId !== undefined) fields.timeline_id = timelineId;
      if (storyboardId !== undefined) fields.storyboard_id = storyboardId;
      const updated = await Script.updateFieldsIfUnchanged(
        existing.id,
        baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return updated ? updated.toResponse() : null;
    },
    deleteScript: async ({ userId, id }) => {
      return Script.deleteOwned(userId, id);
    }
  };
}

function toHostAssetRow(asset: Asset): HostAssetRow {
  const row: HostAssetRow = {
    id: asset.id,
    user_id: asset.user_id,
    workflow_id: asset.workflow_id ?? null,
    parent_id: asset.parent_id ?? null,
    name: asset.name,
    content_type: asset.content_type,
    size: asset.size ?? null,
    metadata: isRecord(asset.metadata) ? asset.metadata : null,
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

type HostWorkflowGraph = NonNullable<HostWorkflowRow["graph"]>;
type HostWorkflowNode = HostWorkflowGraph["nodes"][number];
type HostWorkflowEdge = HostWorkflowGraph["edges"][number];
type RawWorkflowNode = WorkflowGraph["nodes"][number];
type RawWorkflowEdge = WorkflowGraph["edges"][number];

function isHostWorkflowNode(value: RawWorkflowNode): value is HostWorkflowNode {
  return isRecord(value) && isString(value["id"]) && isString(value["type"]);
}

function isHostWorkflowEdge(value: RawWorkflowEdge): value is HostWorkflowEdge {
  return (
    isRecord(value) &&
    isString(value["source"]) &&
    isString(value["sourceHandle"]) &&
    isString(value["target"]) &&
    isString(value["targetHandle"])
  );
}

function toHostWorkflowRow(wf: Workflow): HostWorkflowRow {
  const rawGraph = wf.getGraph();
  const nodes = Array.isArray(rawGraph.nodes)
    ? rawGraph.nodes.filter(isHostWorkflowNode)
    : [];
  const edges = Array.isArray(rawGraph.edges)
    ? rawGraph.edges.filter(isHostWorkflowEdge)
    : [];
  const graph: HostWorkflowGraph = rawGraph.links
    ? { nodes, edges, links: rawGraph.links }
    : { nodes, edges };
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
    settings: isRecord(wf.settings) ? wf.settings : null,
    package_name: wf.package_name ?? null,
    path: wf.path ?? null,
    run_mode: wf.run_mode ?? null,
    workspace_id: wf.workspace_id ?? null,
    required_providers: null,
    required_models: null,
    html_app: wf.html_app ?? null,
    app_doc: isRecord(wf.app_doc) ? wf.app_doc : null,
    etag: wf.getEtag() ?? null,
    schema_version: wf.schema_version
  };
}

function toJobStatus(value: string | undefined): JobStatus | undefined {
  switch (value) {
    case "scheduled":
    case "queued":
    case "running":
    case "completed":
    case "failed":
    case "cancelled":
      return value;
    default:
      return undefined;
  }
}

function toHostJobRow(job: Job, includeOutputs = false): HostJobRow {
  return {
    id: job.id,
    user_id: job.user_id,
    project_id: job.project_id,
    job_type: "workflow",
    status: job.status,
    name: job.name ?? null,
    workflow_id: job.workflow_id,
    started_at: job.started_at ?? null,
    finished_at: job.finished_at ?? null,
    error: job.error ?? null,
    cost: job.cost ?? null,
    outputs: includeOutputs ? job.runOutputs() : null
  };
}

function toHostThreadRow(thread: Thread): HostThreadRow {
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

function toHostMessageRow(msg: Message): HostMessageRow {
  return {
    type: "message",
    id: msg.id,
    user_id: msg.user_id,
    thread_id: msg.thread_id,
    role: msg.role,
    name: msg.name ?? null,
    content: msg.content ?? null,
    tool_calls: msg.tool_calls ?? null,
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
    updated_at: msg.created_at
  };
}

function toHostProjectRow(project: Project): HostProjectRow {
  return project.toResponse();
}

export function hostDbModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  | "getAsset"
  | "listAssets"
  | "listSettings"
  | "getWorkflow"
  | "listWorkflows"
  | "createWorkflow"
  | "updateWorkflow"
  | "deleteWorkflow"
  | "getHostJob"
  | "listJobs"
  | "getThread"
  | "listThreads"
  | "createThread"
  | "updateThread"
  | "deleteThread"
  | "getMessage"
  | "listMessages"
  | "createHostMessage"
  | "getProject"
  | "listProjects"
  | "createProject"
  | "updateProject"
  | "deleteProject"
> {
  return {
    getAsset: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      return asset ? toHostAssetRow(asset) : null;
    },
    listAssets: async ({ userId, projectId, query, cursor }) => {
      const paginateOptions: Parameters<typeof Asset.paginate>[1] = {
        parentId: query?.parent_id,
        contentType: query?.content_type,
        workflowId: query?.workflow_id,
        jobId: query?.job_id,
        limit: query?.page_size ?? 10000,
        startKey: cursor ?? undefined
      };
      if (projectId && projectId !== "default") {
        paginateOptions.projectId = projectId;
      }
      const [items, nextCursor] = await Asset.paginate(userId, paginateOptions);
      return {
        rows: items.map(toHostAssetRow),
        next: nextCursor || null
      };
    },
    listSettings: async ({ userId, keys }) => {
      const rows = await Setting.listForUser(userId);
      const wanted = keys ? new Set(keys) : null;
      return rows
        .filter((setting) => !wanted || wanted.has(setting.key))
        .map(
          (setting): HostSettingRow => ({
            key: setting.key,
            value: setting.value,
            description: setting.description ?? "",
            updated_at: setting.updated_at ?? null
          })
        );
    },
    getWorkflow: async ({ userId, id }) => {
      const wf = await Workflow.getForUser<Workflow>(userId, id);
      return wf ? toHostWorkflowRow(wf) : null;
    },
    listWorkflows: async ({ userId, projectId, query, cursor }) => {
      const paginateOptions: Parameters<typeof Workflow.paginate>[1] = {
        limit: query?.limit ?? 50,
        runMode: query?.run_mode,
        tag: query?.tag,
        startKey: cursor ?? undefined
      };
      if (projectId && projectId !== "default") {
        paginateOptions.projectId = projectId;
      }
      const [items, nextCursor] = await Workflow.paginate(
        userId,
        paginateOptions
      );
      return {
        rows: items.map(toHostWorkflowRow),
        next: nextCursor || null
      };
    },
    createWorkflow: async ({ userId, projectId, input }) => {
      if (input.id) {
        const existing = await Workflow.get<Workflow>(input.id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Workflow not found: ${input.id}`);
          }
          return toHostWorkflowRow(existing);
        }
      }
      const wf = new Workflow({
        id: input.id,
        user_id: userId,
        project_id: projectId ?? "default",
        name: input.name,
        tool_name: input.tool_name ?? null,
        package_name: input.package_name ?? null,
        path: input.path ?? null,
        tags: input.tags ?? [],
        description: input.description ?? "",
        thumbnail: input.thumbnail ?? null,
        thumbnail_url: input.thumbnail_url ?? null,
        access: input.access === "public" ? "public" : "private",
        graph: input.graph ?? { nodes: [], edges: [] },
        settings: input.settings ?? null,
        run_mode: input.run_mode ?? "workflow",
        workspace_id: input.workspace_id ?? null,
        html_app: input.html_app ?? null,
        app_doc: input.app_doc ?? null
      });
      await wf.save();
      return toHostWorkflowRow(wf);
    },
    updateWorkflow: async ({ userId, id, patch }) => {
      const existing = await Workflow.getForUser<Workflow>(userId, id);
      if (!existing) return null;
      const fields: Parameters<typeof Workflow.updateFieldsIfUnchanged>[2] = {};
      if (patch.name !== undefined) fields.name = patch.name;
      if (patch.tool_name !== undefined) fields.tool_name = patch.tool_name;
      if (patch.package_name !== undefined) {
        fields.package_name = patch.package_name;
      }
      if (patch.path !== undefined) fields.path = patch.path;
      if (patch.tags !== undefined) fields.tags = patch.tags ?? [];
      if (patch.description !== undefined) {
        fields.description = patch.description ?? "";
      }
      if (patch.thumbnail !== undefined) fields.thumbnail = patch.thumbnail;
      if (patch.thumbnail_url !== undefined) {
        fields.thumbnail_url = patch.thumbnail_url;
      }
      if (patch.access !== undefined) {
        fields.access = patch.access === "public" ? "public" : "private";
      }
      if (patch.graph !== undefined && patch.graph !== null) {
        fields.graph = patch.graph;
      }
      if (patch.settings !== undefined) fields.settings = patch.settings;
      if (patch.run_mode !== undefined) fields.run_mode = patch.run_mode;
      if (patch.workspace_id !== undefined) {
        fields.workspace_id = patch.workspace_id;
      }
      if (patch.html_app !== undefined) fields.html_app = patch.html_app;
      if (patch.app_doc !== undefined) fields.app_doc = patch.app_doc;
      const updated = await Workflow.updateFieldsIfUnchanged(
        existing.id,
        patch.baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return updated ? toHostWorkflowRow(updated) : null;
    },
    deleteWorkflow: async ({ userId, id }) => {
      return Workflow.deleteOwned(userId, id);
    },
    getHostJob: async ({ userId, id }) => {
      const job = await Job.find(userId, id);
      return job ? toHostJobRow(job, true) : null;
    },
    listJobs: async ({ userId, projectId, query, cursor }) => {
      const statusFilter =
        query?.status !== undefined ? toJobStatus(query.status) : undefined;
      if (query?.status !== undefined && statusFilter === undefined) {
        return { rows: [], next: null };
      }
      const paginateOptions: Parameters<typeof Job.paginate>[1] = {
        limit: query?.limit ?? 50,
        workflowId: query?.workflow_id,
        status: statusFilter,
        startKey: cursor ?? undefined
      };
      if (projectId && projectId !== "default") {
        paginateOptions.projectId = projectId;
      }
      const [items, nextCursor] = await Job.paginate(userId, paginateOptions);
      const includeOutputs = Boolean(query?.include_outputs);
      return {
        rows: items.map((job) => toHostJobRow(job, includeOutputs)),
        next: nextCursor || null
      };
    },
    getThread: async ({ userId, id }) => {
      const thread = await Thread.find(userId, id);
      return thread ? toHostThreadRow(thread) : null;
    },
    listThreads: async ({ userId, projectId, query, cursor }) => {
      const paginateOptions: Parameters<typeof Thread.paginate>[1] = {
        limit: query?.limit ?? 50,
        reverse: query?.reverse,
        workflowId: query?.workflow_id,
        startKey: cursor ?? undefined
      };
      if (projectId && projectId !== "default") {
        paginateOptions.projectId = projectId;
      }
      const [items, nextCursor] = await Thread.paginate(
        userId,
        paginateOptions
      );
      return {
        rows: items.map(toHostThreadRow),
        next: nextCursor || null
      };
    },
    createThread: async ({ userId, projectId, input }) => {
      if (input.id) {
        const existing = await Thread.get<Thread>(input.id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Thread not found: ${input.id}`);
          }
          return toHostThreadRow(existing);
        }
      }
      const thread = new Thread({
        id: input.id,
        user_id: userId,
        project_id: projectId ?? "default",
        workflow_id: input.workflow_id ?? null,
        title: input.title ?? "New Thread",
        kind: input.kind ?? "chat"
      });
      await thread.save();
      return toHostThreadRow(thread);
    },
    updateThread: async ({ userId, id, patch }) => {
      const existing = await Thread.find(userId, id);
      if (!existing) return null;
      if (patch.title !== undefined) {
        existing.title = patch.title;
      }
      await existing.save();
      return toHostThreadRow(existing);
    },
    deleteThread: async ({ userId, id }) => {
      const existing = await Thread.find(userId, id);
      if (!existing) return false;
      await Message.deleteByThread(existing.id);
      await existing.delete();
      return true;
    },
    getMessage: async ({ userId, id }) => {
      const msg = await Message.find(id);
      if (!msg || msg.user_id !== userId) return null;
      return toHostMessageRow(msg);
    },
    listMessages: async ({ userId, query, cursor }) => {
      const thread = await Thread.find(userId, query.thread_id);
      if (!thread) {
        return { rows: [], next: null };
      }
      const [items, nextCursor] = await Message.paginate(thread.id, {
        limit: query.limit ?? 100,
        startKey: cursor ?? undefined,
        reverse: query.reverse
      });
      return {
        rows: items
          .filter((msg) => msg.user_id === userId)
          .map(toHostMessageRow),
        next: nextCursor || null
      };
    },
    createHostMessage: async ({ userId, input }) => {
      const thread = await Thread.find(userId, input.thread_id);
      if (!thread) {
        throw new Error(`Thread not found: ${input.thread_id}`);
      }
      if (input.id) {
        const existing = await Message.find(input.id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Message not found: ${input.id}`);
          }
          return toHostMessageRow(existing);
        }
      }
      const msg = new Message({
        id: input.id,
        user_id: userId,
        thread_id: thread.id,
        role: input.role,
        name: input.name ?? null,
        content: input.content ?? null,
        tool_calls: input.tool_calls ?? null,
        tool_call_id: input.tool_call_id ?? null,
        workflow_id: input.workflow_id ?? null
      });
      await msg.save();
      return toHostMessageRow(msg);
    },
    getProject: async ({ userId, id }) => {
      const project = await Project.findOwned(userId, id);
      return project ? toHostProjectRow(project) : null;
    },
    listProjects: async ({ userId, query }) => {
      const items = await Project.listByUser(
        userId,
        1000,
        query?.archived ?? false
      );
      return items.map(toHostProjectRow);
    },
    createProject: async ({ userId, input }) => {
      if (input.id) {
        const existingOwned = await Project.findOwned(userId, input.id);
        if (existingOwned) {
          return toHostProjectRow(existingOwned);
        }
        const existingAny = await Project.findById(input.id);
        if (existingAny) {
          throw new Error(`Project not found: ${input.id}`);
        }
      }
      const created = await Project.insertNew({
        id: input.id,
        user_id: userId,
        name: input.name,
        kind: input.kind ?? ""
      });
      if (!created) {
        if (input.id) {
          const existing = await Project.findOwned(userId, input.id);
          if (existing) return toHostProjectRow(existing);
        }
        throw new Error("Could not create project");
      }
      return toHostProjectRow(created);
    },
    updateProject: async ({ userId, id, patch }) => {
      const updated = await Project.updateOwned(userId, id, {
        name: patch.name,
        kind: patch.kind
      });
      return updated ? toHostProjectRow(updated) : null;
    },
    deleteProject: async ({ userId, id }) => {
      return Project.deleteOwned(userId, id);
    }
  };
}

export function documentModelInterfaces(): ProcessingContextModelInterfaces {
  return {
    getImageDocument: async ({ userId, id }) => {
      const doc = await ImageDocument.findById(id);
      if (!doc || doc.user_id !== userId) return null;
      return doc.toResponse();
    },
    listImageDocuments: async ({ userId, projectId, limit }) => {
      const docs = projectId
        ? await ImageDocument.listByProject(projectId, userId, limit)
        : await ImageDocument.listByUser(userId, limit);
      return docs.map((doc) => doc.toResponse());
    },
    createImageDocument: async ({
      userId,
      id,
      name,
      projectId,
      width,
      height,
      backgroundColor,
      document
    }) => {
      if (id) {
        const existing = await ImageDocument.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Image document not found: ${id}`);
          }
          return existing.toResponse();
        }
      }
      const doc = new ImageDocument({
        id,
        user_id: userId,
        project_id: projectId ?? "default",
        name,
        width,
        height,
        background_color: backgroundColor ?? "#ffffff",
        document: JSON.stringify(document)
      });
      await doc.save();
      return doc.toResponse();
    },
    updateImageDocument: async ({
      userId,
      id,
      name,
      width,
      height,
      backgroundColor,
      document,
      thumbnailAssetId,
      baseUpdatedAt
    }) => {
      const existing = await ImageDocument.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Parameters<typeof ImageDocument.updateFieldsIfUnchanged>[2] =
        {};
      if (name !== undefined) fields.name = name;
      if (width !== undefined) fields.width = width;
      if (height !== undefined) fields.height = height;
      if (backgroundColor !== undefined) {
        fields.background_color = backgroundColor;
      }
      if (document !== undefined) fields.document = JSON.stringify(document);
      if (thumbnailAssetId !== undefined) {
        fields.thumbnail_asset_id = thumbnailAssetId;
      }
      const updated = await ImageDocument.updateFieldsIfUnchanged(
        existing.id,
        baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return updated ? updated.toResponse() : null;
    },
    deleteImageDocument: async ({ userId, id }) => {
      return ImageDocument.deleteOwned(userId, id);
    },
    ...scriptModelInterfaces(),
    ...storyboardModelInterfaces(),
    ...entityModelInterfaces(),
    ...hostDbModelInterfaces()
  };
}

export * from "./backend/index.js";
export * from "./optimistic/index.js";
