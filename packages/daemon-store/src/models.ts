/**
 * The methods of the store port that the graph-runner guest served first
 * (daemon.md section 10): settings, jobs, assets, messages, threads,
 * workflows, projects, entities and the four document kinds. Reads are
 * `rows.*` and `documents.load`. A document write is `documents.save` with a
 * fresh mutationId and the caller's base revision, so a caller gets the save
 * rules of the server. Row writes are the methods of `rows.write.v1`.
 */
import { isRecord, readEntityMarker } from "@nodetool-ai/protocol";
import type { Entity, ImageRef } from "@nodetool-ai/protocol";
import type {
  AssetInfoEntry,
  FolderAssetEntry,
  PersistedRecordLike,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime-core";
import type { SettingRow, WorkflowRow } from "@nodetool-ai/protocol/api-schemas/host.js";

import {
  orNull,
  removed,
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
  const fromBody = isRecord(body) ? body.next ?? body.next_cursor : undefined;
  const next = typeof cursor === "string" && cursor ? cursor : typeof fromBody === "string" && fromBody ? fromBody : null;
  return { rows, next };
}

/** The kinds whose list query names the project as `projectId`. */
const CAMEL_PROJECT_KINDS = new Set(["image_document", "timeline", "script", "storyboard"]);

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

type RowMethods = Pick<
  ProcessingContextModelInterfaces,
  | "getSetting"
  | "listSettings"
  | "getJob"
  | "getHostJob"
  | "listJobs"
  | "getAssetInfo"
  | "getAsset"
  | "listAssets"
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
>;

export function rowMethods(call: DaemonCall, newId: () => string): RowMethods {
  const row = async (kind: string, id: string | null | undefined): Promise<Row | null> => {
    if (!id) return null;
    const reply = await call("rows.get", { kind, id });
    return isRecord(reply.payload) ? reply.payload : null;
  };
  const list = async (kind: string, query: Record<string, unknown>, cursor?: string | null): Promise<Page> => {
    const paged: Record<string, unknown> = { ...query };
    if (cursor) paged.cursor = cursor;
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
  // A save answers the revision. The stored document is read again, as the
  // local repository answers the row it wrote.
  const save = async (kind: string, id: string, baseUpdatedAt: string | undefined, body: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const base = baseUpdatedAt ?? resultOf(await call("documents.load", { kind, id })).revision;
    const updatedAt = typeof base === "string" ? base : isRecord(base) ? base.updatedAt : undefined;
    await call("documents.save", { kind, id, mutationId: newId(), base: { updatedAt } }, body);
    return load(kind, id);
  };
  // An update of a sketch, script or storyboard. A caller that names the
  // base as `expectedUpdatedAt` gets the same save, and the name stays out of
  // the body. documents.save takes no `ops` and refuses an unknown field, so
  // `ops` stay out of the body too.
  const update = (kind: string) => (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const { userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ops: _ops, ...body } = args;
    const base = typeof baseUpdatedAt === "string" ? baseUpdatedAt : typeof expectedUpdatedAt === "string" ? expectedUpdatedAt : undefined;
    return save(kind, String(id), base, body);
  };
  const create = async (kind: string, projectId: string | undefined, body: Record<string, unknown>): Promise<PersistedRecordLike> =>
    trusted<PersistedRecordLike>((await call("documents.create", { kind, projectId }, body)).payload);
  const listDocuments = async (kind: string, projectId: string | undefined, limit: number | undefined, timelineId?: string): Promise<PersistedRecordLike[]> => {
    const query: Record<string, unknown> = { limit: limit ?? 50 };
    if (timelineId) query.timeline_id = timelineId;
    return trusted<PersistedRecordLike[]>((await list(kind, scoped(kind, projectId, query))).rows);
  };

  /**
   * The stored values of named keys, in the catalog or not. A secret key of
   * the catalog and a key with no row answer null.
   */
  const settingValues = async (keys: readonly string[]): Promise<Map<string, string | null>> => {
    const body = (await call("settings.get", {}, { keys })).payload;
    const values = isRecord(body) && isRecord(body.settings) ? body.settings : {};
    return new Map(keys.map((key) => [key, textOrNull(values, key) || null]));
  };

  return {
    async getSetting({ key }) {
      return (await settingValues([key])).get(key) ?? null;
    },
    async listSettings({ keys }) {
      if (keys) {
        // settings.list holds only the catalog, so a named key is read by
        // settings.get. A key with no value is left out, as on a Drizzle host.
        const values = await settingValues([...new Set(keys)]);
        return [...values]
          .filter((entry): entry is [string, string] => entry[1] !== null)
          .map(([key, value]): SettingRow => ({ key, value, description: "", updated_at: null }));
      }
      const body = (await call("settings.list", {})).payload;
      const settings = isRecord(body) && Array.isArray(body.settings) ? body.settings.filter(isRecord) : [];
      return settings.map((entry): SettingRow => ({
        key: text(entry, "env_var"),
        value: entry.is_secret ? null : textOrNull(entry, "value"),
        description: text(entry, "description"),
        updated_at: textOrNull(entry, "updated_at")
      }));
    },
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

    async createMessage({ req }) {
      const body: Record<string, unknown> = { ...req };
      if (req.thread_id) body.ensure_thread = true;
      return trusted<PersistedRecordLike>((await call("messages.create", {}, body)).payload);
    },
    async createHostMessage({ input }) {
      return trusted((await call("messages.create", {}, input)).payload);
    },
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
    async createThread({ projectId, input }) {
      if (input.id) {
        const existing = await row("thread", input.id);
        if (existing) return trusted(existing);
      }
      const body = {
        project_id: projectId ?? "default",
        workflow_id: input.workflow_id ?? null,
        title: input.title ?? "New Thread",
        kind: input.kind ?? "chat"
      };
      return trusted((await call("threads.create", {}, body)).payload);
    },
    async updateThread({ id, patch }) {
      if (patch.title === undefined) return trusted(await row("thread", id));
      return trusted(await orNull(call("threads.update", {}, { id, title: patch.title }).then((reply) => reply.payload)));
    },
    async deleteThread({ id }) {
      return removed(call("threads.remove", {}, { id }));
    },

    async getWorkflow({ id }) {
      return workflowRow(id);
    },
    async listWorkflows({ projectId, query = {}, cursor }) {
      return trusted(await list("workflow", scoped("workflow", projectId, query), cursor));
    },
    async createWorkflow({ projectId, input }) {
      const given = "project_id" in input && typeof input.project_id === "string" ? input.project_id : undefined;
      const body = { ...input, project_id: projectId ?? given ?? "default" };
      return trusted((await call("workflows.create", {}, body)).payload);
    },
    async updateWorkflow({ id, patch }) {
      const current = await workflowRow(id);
      if (!current) return null;
      await call(
        "documents.save",
        { kind: "workflow", id, mutationId: newId(), base: { updatedAt: current.updated_at } },
        { name: current.name, graph: current.graph, ...patch }
      );
      return workflowRow(id);
    },
    async deleteWorkflow({ id }) {
      return removed(call("workflows.remove", {}, { id }));
    },

    async getProject({ id }) {
      return trusted(await row("project", id));
    },
    async listProjects({ query = {} }) {
      return trusted((await list("project", { ...query })).rows);
    },
    // The projects.* methods take their input as params and no payload.
    async createProject({ input }) {
      return trusted((await call("projects.create", { ...input })).payload);
    },
    async updateProject({ id, patch }) {
      return trusted(await orNull(call("projects.update", { id, patch }).then((reply) => reply.payload)));
    },
    async deleteProject({ id }) {
      return removed(call("projects.remove", { id }));
    },

    async findRecastStoryboard({ projectId, templateId, recastKey }) {
      const page = await list("storyboard", scoped("storyboard", projectId, { limit: 1000 }));
      const found = page.rows.find((board) => {
        const document = isRecord(board.document) ? board.document : {};
        return document.templateId === templateId && document.recastKey === recastKey;
      });
      return trusted<PersistedRecordLike | null>(found ?? null);
    },

    async getEntity({ id }) {
      return entityFromRow(await row("asset", id));
    },
    async listEntities({ projectId, kind, tags, nameContains, limit }) {
      const wanted = nameContains ? norm(nameContains) : "";
      const page = await list("asset", scoped("asset", projectId, { content_type: "image", page_size: 1000 }));
      const matched = page.rows
        .map(entityFromRow)
        .filter((entity): entity is Entity => entity !== null)
        .filter(
          (entity) =>
            (!kind || entity.kind === kind) &&
            (!wanted || norm(entity.name).includes(wanted)) &&
            (!tags?.length || tags.every((tag) => (entity.tags ?? []).includes(tag)))
        );
      return limit !== undefined ? matched.slice(0, Math.max(limit, 0)) : matched;
    },
    async upsertEntity({ userId: _owner, ...args }) {
      return trusted((await call("entities.upsert", {}, args)).payload);
    },
    async updateEntity({ userId: _owner, ...args }) {
      return trusted(await orNull(call("entities.update", {}, args).then((reply) => reply.payload)));
    },
    async deleteEntity({ id }) {
      return removed(call("entities.remove", {}, { id }));
    },

    // The four document kinds share load, list, create and remove.
    getImageDocument: ({ id }) => load("image_document", id),
    listImageDocuments: ({ projectId, limit }) => listDocuments("image_document", projectId, limit),
    createImageDocument: ({ userId: _owner, ...args }) => create("image_document", args.projectId, args),
    updateImageDocument: update("image_document"),
    deleteImageDocument: ({ id }) => removed(call("documents.remove", { kind: "image_document", id })),

    getTimelineSequence: ({ id }) => load("timeline", id),
    listTimelineSequences: ({ projectId, limit }) => listDocuments("timeline", projectId, limit),
    createTimelineSequence: ({ sequence }) => {
      const body = isRecord(sequence) ? sequence : {};
      return create("timeline", typeof body.projectId === "string" ? body.projectId : undefined, body);
    },
    updateTimelineSequence: ({ id, sequence, baseUpdatedAt }) =>
      save("timeline", id, baseUpdatedAt, isRecord(sequence) ? sequence : {}),
    deleteTimelineSequence: ({ id }) => removed(call("documents.remove", { kind: "timeline", id })),

    getScript: ({ id }) => load("script", id),
    listScripts: ({ projectId, timelineId, limit }) => listDocuments("script", projectId, limit, timelineId),
    createScript: ({ userId: _owner, ...args }) => create("script", args.projectId, args),
    updateScript: update("script"),
    deleteScript: ({ id }) => removed(call("documents.remove", { kind: "script", id })),

    getStoryboard: ({ id }) => load("storyboard", id),
    listStoryboards: ({ projectId, limit }) => listDocuments("storyboard", projectId, limit),
    createStoryboard: ({ userId: _owner, ...args }) => create("storyboard", args.projectId, args),
    updateStoryboard: update("storyboard"),
    deleteStoryboard: ({ id }) => removed(call("documents.remove", { kind: "storyboard", id }))
  };
}
