/**
 * The methods of the store port that the graph-runner guest served first
 * (daemon.md section 10): settings, jobs, assets, messages, threads,
 * workflows, projects, entities and the four document kinds. Reads are
 * `rows.*` and `documents.load`. Document writes use `rows.write` +
 * `replaceRefs` + staged project files when the daemon advertises both
 * `store.generic.v1` and `rows.replace_refs.v1`, falling back cleanly to
 * `documents.save` on older daemons or mid-save reconnect downgrades.
 */
import { isRecord, readEntityMarker } from "@nodetool-ai/protocol";
import type { Entity, ImageRef } from "@nodetool-ai/protocol";
import type {
  AssetInfoEntry,
  FolderAssetEntry,
  PersistedRecordLike,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime-core";
import type { WorkflowRow } from "@nodetool-ai/protocol/api-schemas/host.js";

import type { DaemonStoreFiles } from "./assets.js";
import {
  createDocumentWriters,
  type GenericDocumentWriters,
  type SketchFileCodec
} from "./document-writer.js";
import { createGenericRowOps } from "./generic-row-ops.js";
import {
  orNull,
  resultOf,
  text,
  textOrNull,
  trusted,
  type DaemonCall,
  type DaemonReply,
  type Row
} from "./wire.js";

/** A page of a `rows.list` answer. */
export interface Page {
  rows: Row[];
  next: string | null;
}

/** The rows and the next cursor of a rows.list answer, whatever the kind names its array. */
export function pageOf(reply: DaemonReply): Page {
  const body = reply.payload;
  if (Array.isArray(body)) return { rows: body.filter(isRecord), next: null };
  const found = isRecord(body) ? Object.values(body).find((value) => Array.isArray(value)) : undefined;
  const rows = Array.isArray(found) ? found.filter(isRecord) : [];
  const cursor = resultOf(reply).nextCursor;
  const fromBody = isRecord(body) ? body.next ?? body.next_start_key ?? body.next_cursor ?? body.nextCursor : undefined;
  const next = typeof cursor === "string" && cursor ? cursor : typeof fromBody === "string" && fromBody ? fromBody : null;
  return { rows, next };
}

/** The kinds whose list query names the project as `projectId`. */
const CAMEL_PROJECT_KINDS = new Set([
  "image_document",
  "timeline",
  "script",
  "storyboard",
  "jsscript",
  "application"
]);

const ENTITY_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
  "audio/ogg": "ogg",
  "application/octet-stream": "bin"
};

/**
 * The entity an asset row carries, or null when it has no marker. The rules
 * of `entityFromAsset` in the models: the asset's own bytes are the primary
 * reference image unless the marker names a swapped one.
 */
export function entityFromRow(asset: unknown): Entity | null {
  if (!isRecord(asset)) return null;
  const marker = readEntityMarker(isRecord(asset.metadata) ? asset.metadata : null);
  if (!marker) return null;
  const { reference_asset_id: swapped, thumbnail, ...fields } = marker;
  const id = text(asset, "id");
  const reference: ImageRef =
    swapped && swapped !== id
      ? { type: "image", asset_id: swapped, uri: `asset://${swapped}` }
      : thumbnail
        ? { type: "image", uri: thumbnail }
        : { type: "image", asset_id: id, uri: `asset://${id}.${ENTITY_EXTENSIONS[text(asset, "content_type")] ?? "png"}` };
  const entity: Entity = {
    ...fields,
    type: "entity",
    id,
    project_id: text(asset, "project_id") || "default",
    reference_images: [reference]
  };
  const createdAt = textOrNull(asset, "created_at");
  if (createdAt) entity.created_at = createdAt;
  return entity;
}

/** The identity and metadata of an asset row, as `getAssetInfo` answers it. */
export function assetInfoOf(asset: Row): AssetInfoEntry {
  return {
    id: text(asset, "id"),
    name: text(asset, "name"),
    content_type: text(asset, "content_type"),
    metadata: isRecord(asset.metadata) ? asset.metadata : null
  };
}

const norm = (value: unknown): string => String(value ?? "").trim().toLowerCase();

/** The id of an `asset://` URI or a bare id, without an extension. */
function assetIdOf(uri: unknown): string {
  const path = String(uri ?? "").replace(/^asset:\/\//, "").split(/[?#]/)[0] ?? "";
  return (path.split("/").pop() ?? "").replace(/\.[A-Za-z0-9]+$/, "");
}

export interface RowMethodOptions {
  ownerId?: string;
  now?: () => Date;
  files?: DaemonStoreFiles;
  sketchFile?: SketchFileCodec;
  writerInstance?: string;
  supports?: (capability: string) => boolean;
  secretSettingKeys?: ReadonlySet<string>;
}

type RowMethods = Pick<
  ProcessingContextModelInterfaces,
  | "getSetting"
  | "listSettings"
  | "setSetting"
  | "listToolRules"
  | "setToolRule"
  | "getJob"
  | "getHostJob"
  | "listJobs"
  | "getAssetInfo"
  | "getAsset"
  | "listAssets"
  | "updateAsset"
  | "searchAssets"
  | "listFolderAssets"
  | "createMessage"
  | "createHostMessage"
  | "getMessages"
  | "getMessage"
  | "listMessages"
  | "getThread"
  | "listThreads"
  | "createThread"
  | "updateThread"
  | "deleteThread"
  | "getWorkflow"
  | "listWorkflows"
  | "createWorkflow"
  | "updateWorkflow"
  | "deleteWorkflow"
  | "getProject"
  | "listProjects"
  | "createProject"
  | "updateProject"
  | "deleteProject"
  | "findRecastStoryboard"
  | "getEntity"
  | "listEntities"
  | "upsertEntity"
  | "updateEntity"
  | "deleteEntity"
  | "getImageDocument"
  | "listImageDocuments"
  | "createImageDocument"
  | "updateImageDocument"
  | "deleteImageDocument"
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
  | "getStoryboard"
  | "listStoryboards"
  | "createStoryboard"
  | "updateStoryboard"
  | "deleteStoryboard"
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
>;

export interface RowMethodsBundle {
  methods: RowMethods;
  writers: GenericDocumentWriters;
}

export function rowMethodsWithWriters(
  call: DaemonCall,
  newId: () => string,
  options: RowMethodOptions = {}
): RowMethodsBundle {
  const ownerId = options.ownerId ?? "1";
  const now = options.now ?? (() => new Date());
  const supports = options.supports ?? (() => false);

  const row = async (kind: string, id: string | null | undefined): Promise<Row | null> => {
    if (!id) return null;
    const reply = await call("rows.get", { kind, id });
    return isRecord(reply.payload) ? reply.payload : null;
  };
  const list = async (kind: string, query: Record<string, unknown>, cursor?: string | null): Promise<Page> => {
    const paged: Record<string, unknown> = { ...query };
    if (cursor) paged[kind === "job" ? "start_key" : "cursor"] = cursor;
    return pageOf(await call("rows.list", { kind, query: paged }));
  };
  // The list of a document kind takes the project as `projectId`, and the list of a row kind as `project_id`.
  const scoped = (kind: string, projectId: string | null | undefined, query: Record<string, unknown> = {}): Record<string, unknown> =>
    projectId && projectId !== "default"
      ? { ...query, [CAMEL_PROJECT_KINDS.has(kind) ? "projectId" : "project_id"]: projectId }
      : { ...query };
  // rows.get of a workflow answers the row with the caller's role.
  const workflowRow = async (id: string): Promise<WorkflowRow | null> => {
    const found = await row("workflow", id);
    return trusted<WorkflowRow | null>(isRecord(found?.workflow) ? found.workflow : found);
  };
  const load = (kind: string, id: string): Promise<PersistedRecordLike | null> =>
    orNull(call("documents.load", { kind, id }).then((reply) => trusted<PersistedRecordLike | null>(reply.payload ?? null)));
  const resolveLegacyId = async (kind: string, id: string): Promise<string | null> => {
    if (!/^[0-9a-f]{12}$/.test(id)) return id;
    const found = await row(kind, id);
    if (!found) return null;
    const unwrapped = kind === "workflow" && isRecord(found.workflow) ? found.workflow : found;
    return text(unwrapped, "id") || id;
  };
  // A save answers the revision. The stored document is read again, as the
  // local repository answers the row it wrote.
  const save = async (kind: string, id: string, baseUpdatedAt: string | undefined, body: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const resolvedId = await resolveLegacyId(kind, id);
    if (!resolvedId) return null;
    const base = baseUpdatedAt ?? resultOf(await call("documents.load", { kind, id: resolvedId })).revision;
    const updatedAt = typeof base === "string" ? base : isRecord(base) ? base.updatedAt : undefined;
    await call("documents.save", { kind, id: resolvedId, mutationId: newId(), base: { updatedAt } }, body);
    return load(kind, resolvedId);
  };

  const writers = createDocumentWriters({
    call,
    ownerId,
    newId,
    now,
    files: options.files,
    sketchFile: options.sketchFile,
    writerInstance: options.writerInstance,
    supports,
    pageOf,
    loadLegacy: load,
    saveLegacy: save,
    workflowRow
  });

  const genericOps = createGenericRowOps({
    call,
    ownerId,
    newId,
    now,
    files: options.files,
    supports,
    secretSettingKeys: options.secretSettingKeys,
    row,
    list,
    scoped,
    pageOf,
    entityFromRow
  });

  const listDocuments = async (kind: string, projectId: string | undefined, limit: number | undefined, timelineId?: string): Promise<PersistedRecordLike[]> => {
    const query: Record<string, unknown> = { limit: limit ?? 50 };
    if (timelineId) query.timelineId = timelineId;
    return trusted<PersistedRecordLike[]>((await list(kind, scoped(kind, projectId, query))).rows);
  };

  const methods: RowMethods = {
    getSetting: genericOps.getSetting,
    listSettings: genericOps.listSettings,
    setSetting: genericOps.setSetting,
    listToolRules: genericOps.listToolRules,
    setToolRule: genericOps.setToolRule,
    async getJob({ jobId }) {
      return trusted<PersistedRecordLike | null>(await row("job", jobId));
    },
    async getHostJob({ id }) {
      return trusted(await row("job", id));
    },
    async listJobs({ projectId, query = {}, cursor }) {
      return trusted(await list("job", scoped("job", projectId, query), cursor));
    },

    async getAssetInfo({ assetId }) {
      const found = await row("asset", assetIdOf(assetId));
      return found ? assetInfoOf(found) : null;
    },
    async getAsset({ id }) {
      return trusted(await row("asset", assetIdOf(id)));
    },
    async listAssets({ projectId, query = {}, cursor }) {
      return trusted(await list("asset", scoped("asset", projectId, query), cursor));
    },
    updateAsset: genericOps.updateAsset,
    searchAssets: genericOps.searchAssets,
    async listFolderAssets({ folderId }) {
      const folder = await row("asset", assetIdOf(folderId));
      if (!folder || folder.content_type !== "folder") return null;
      const queue = [text(folder, "id")];
      const seen = new Set<string>();
      const out: FolderAssetEntry[] = [];
      for (let i = 0; i < queue.length; i++) {
        const parent = queue[i] ?? "";
        if (seen.has(parent)) continue;
        seen.add(parent);
        let cursor: string | null = null;
        do {
          const page: Page = await list("asset", { parent_id: parent }, cursor);
          for (const asset of page.rows) {
            if (asset.content_type === "folder") queue.push(text(asset, "id"));
            else out.push({ id: text(asset, "id"), name: text(asset, "name"), content_type: text(asset, "content_type") });
          }
          cursor = page.next;
        } while (cursor);
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },

    createMessage: genericOps.createMessage,
    createHostMessage: genericOps.createHostMessage,
    async getMessages({ threadId, limit, startKey, reverse = false }) {
      const page = await list("message", { thread_id: threadId, limit, reverse }, startKey);
      return { messages: page.rows, next: page.next };
    },
    async getMessage({ id }) {
      return trusted(await row("message", id));
    },
    async listMessages({ query, cursor }) {
      return trusted(await list("message", { ...query }, cursor));
    },

    async getThread({ id }) {
      return trusted(await row("thread", id));
    },
    async listThreads({ projectId, query = {}, cursor }) {
      return trusted(await list("thread", scoped("thread", projectId, query), cursor));
    },
    createThread: genericOps.createThread,
    updateThread: genericOps.updateThread,
    deleteThread: genericOps.deleteThread,

    async getWorkflow({ id }) {
      return workflowRow(id);
    },
    async listWorkflows({ projectId, query = {}, cursor }) {
      return trusted(await list("workflow", scoped("workflow", projectId, query), cursor));
    },
    createWorkflow: ({ projectId, input }) => writers.createWorkflow({ projectId, input }),
    updateWorkflow: ({ id, patch }) => writers.updateWorkflow({ id, patch }),
    deleteWorkflow: ({ id }) => writers.deleteWorkflow({ id }),

    async getProject({ id }) {
      return trusted(await row("project", id));
    },
    async listProjects({ query = {} }) {
      return trusted((await list("project", { ...query })).rows);
    },
    createProject: genericOps.createProject,
    updateProject: genericOps.updateProject,
    deleteProject: genericOps.deleteProject,

    async findRecastStoryboard({ projectId, templateId, recastKey }) {
      const page = await list(
        "storyboard",
        scoped("storyboard", projectId, { recastOf: { templateId, recastKey } })
      );
      const found = page.rows.find((board) => {
        if (!isRecord(board.document)) return true;
        return board.document.templateId === templateId && board.document.recastKey === recastKey;
      });
      if (!found) return null;
      if (isRecord(found.document)) return trusted<PersistedRecordLike>(found);
      const id = text(found, "id");
      if (!id) return null;
      return load("storyboard", id);
    },

    async getEntity({ id }) {
      return entityFromRow(await row("asset", id));
    },
    async listEntities({ projectId, kind, tags, nameContains, limit }) {
      const maxResults = limit !== undefined ? Math.max(limit, 0) : undefined;
      if (maxResults === 0) return [];
      const wanted = nameContains ? norm(nameContains) : "";
      const matched: Entity[] = [];
      const seenCursors = new Set<string>();
      const seenIds = new Set<string>();
      let cursor: string | null = null;

      for (;;) {
        const page = await list(
          "asset",
          scoped("asset", projectId, { content_type: "image", page_size: 1000 }),
          cursor
        );
        for (const asset of page.rows) {
          const entity = entityFromRow(asset);
          if (!entity) continue;
          if (seenIds.has(entity.id)) continue;
          seenIds.add(entity.id);
          if (kind && entity.kind !== kind) continue;
          if (wanted && !norm(entity.name).includes(wanted)) continue;
          if (tags?.length && !tags.every((tag) => (entity.tags ?? []).includes(tag))) {
            continue;
          }
          matched.push(entity);
          if (maxResults !== undefined && matched.length >= maxResults) {
            return matched;
          }
        }
        if (!page.next || seenCursors.has(page.next)) {
          break;
        }
        seenCursors.add(page.next);
        cursor = page.next;
      }
      return matched;
    },
    upsertEntity: genericOps.upsertEntity,
    updateEntity: genericOps.updateEntity,
    deleteEntity: genericOps.deleteEntity,

    // Document kinds: generic `rows.write` + `replaceRefs` + file sync when supported,
    // falling back to `documents.create` / `documents.save` / `documents.remove` on older daemons.
    getImageDocument: ({ id }) => load("image_document", id),
    listImageDocuments: ({ projectId, limit }) => listDocuments("image_document", projectId, limit),
    createImageDocument: (args) => writers.createImageDocument(args),
    updateImageDocument: (args) => writers.updateImageDocument(args),
    deleteImageDocument: ({ id }) => writers.deleteImageDocument({ id }),

    getTimelineSequence: ({ id }) => load("timeline", id),
    listTimelineSequences: ({ projectId, limit }) => listDocuments("timeline", projectId, limit),
    createTimelineSequence: ({ sequence }) => writers.createTimelineSequence({ sequence }),
    updateTimelineSequence: ({ id, sequence, baseUpdatedAt }) =>
      writers.updateTimelineSequence({ id, sequence, baseUpdatedAt }),
    deleteTimelineSequence: ({ id }) => writers.deleteTimelineSequence({ id }),

    getScript: ({ id }) => load("script", id),
    listScripts: ({ projectId, timelineId, limit }) => listDocuments("script", projectId, limit, timelineId),
    createScript: (args) => writers.createScript(args),
    updateScript: (args) => writers.updateScript(args),
    deleteScript: ({ id }) => writers.deleteScript({ id }),

    getStoryboard: ({ id }) => load("storyboard", id),
    listStoryboards: ({ projectId, limit }) => listDocuments("storyboard", projectId, limit),
    createStoryboard: (args) => writers.createStoryboard(args),
    updateStoryboard: (args) => writers.updateStoryboard(args),
    deleteStoryboard: ({ id }) => writers.deleteStoryboard({ id }),

    getJsScript: ({ id }) => load("jsscript", id),
    listJsScripts: ({ projectId, limit }) => listDocuments("jsscript", projectId, limit),
    createJsScript: (args) => writers.createJsScript(args),
    updateJsScript: (args) => writers.updateJsScript(args),
    deleteJsScript: ({ id }) => writers.deleteJsScript({ id }),

    getApplication: ({ id }) => load("application", id),
    listApplications: ({ projectId, limit }) => listDocuments("application", projectId, limit),
    createApplication: (args) => writers.createApplication(args),
    updateApplication: (args) => writers.updateApplication(args),
    deleteApplication: ({ id }) => writers.deleteApplication({ id })
  };

  return { methods, writers };
}

export function rowMethods(
  call: DaemonCall,
  newId: () => string,
  options: RowMethodOptions = {}
): RowMethods {
  return rowMethodsWithWriters(call, newId, options).methods;
}
