import {
  isRecord,
  isString,
  type Entity,
  type EntityKind,
  type EntitySource
} from "@nodetool-ai/protocol";
import type { ScriptDocumentSchema } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { ImageDocumentData } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type { Workspace } from "./workspace.js";
import {
  HostError,
  assetPut,
  assetQuery,
  assertHostNotCancelled,
  combineHostSignals,
  emptyHostImageDocumentData,
  emptyHostScriptDocument,
  emptyHostStoryboardDocument,
  emptyHostTimelineDocument,
  entityCreate,
  entityPatch,
  entityQuery,
  imageDocumentCreate,
  imageDocumentPatch,
  imageDocumentQuery,
  isHostError,
  normalizeHostAssetRow,
  normalizeHostEntityRow,
  normalizeHostImageDocumentRow,
  normalizeHostScriptRow,
  normalizeHostSettingRow,
  normalizeHostStoryboardRow,
  normalizeHostTimelineSequenceRow,
  notGrantedError,
  paginateHostRows,
  parseHostFetchAuth,
  parseHostFetchUrl,
  parseHostId,
  parseHostSchema,
  runHostOp,
  scriptCreate,
  scriptPatch,
  scriptQuery,
  settingQuery,
  storyboardCreate,
  storyboardPatch,
  storyboardQuery,
  timelineClipsDurationMs,
  timelineSequenceCreate,
  timelineSequencePatch,
  timelineSequenceQuery,
  type AssetPut,
  type AssetQuery,
  type AssetRow,
  type EntityCreate,
  type EntityPatch,
  type EntityQuery,
  type EntityRow,
  type Host,
  type HostBackend,
  type HostFetchInit,
  type HostFileRoot,
  type ImageDocumentCreate,
  type ImageDocumentPatch,
  type ImageDocumentQuery,
  type ImageDocumentRow,
  type Page,
  type ScriptCreate,
  type ScriptPatch,
  type ScriptQuery,
  type ScriptRow,
  type SettingQuery,
  type SettingRow,
  type StoryboardCreate,
  type StoryboardPatch,
  type StoryboardQuery,
  type StoryboardRow,
  type TimelineSequenceCreate,
  type TimelineSequencePatch,
  type TimelineSequenceQuery,
  type TimelineSequenceRow
} from "./host.js";

/** Raw storyboard record shape returned by legacy model interfaces. */
export interface RawStoryboardRecord {
  id: string;
  projectId?: string;
  name?: string;
  document?: StoryboardDocumentSchema;
  timelineId?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Raw script record shape returned by legacy model interfaces. */
export interface RawScriptRecord {
  id: string;
  projectId?: string;
  name?: string;
  document?: ScriptDocumentSchema;
  timelineId?: string;
  storyboardId?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Raw timeline sequence record shape returned by legacy model interfaces. */
export type RawTimelineSequenceRecord = Partial<TimelineSequenceRow> & {
  id: string;
};

/** Input shape passed to `ContextHostAdapter.createTimelineSequence`. */
export type TimelineSequenceCreateRecord = Omit<
  TimelineSequenceRow,
  "id" | "createdAt" | "updatedAt"
> & {
  id?: string;
  createdAt?: string;
  updatedAt?: string;
};

/** Raw image document record shape returned by legacy model interfaces. */
export interface RawImageDocumentRecord {
  id: string;
  projectId?: string;
  workflowId?: string;
  name?: string;
  width?: number;
  height?: number;
  backgroundColor?: string;
  document?: ImageDocumentData;
  thumbnailAssetId?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Raw asset record shape returned by `createAsset` / `getAsset`. */
export interface RawAssetRecord {
  id: string;
  user_id?: string;
  workflow_id?: string | null;
  parent_id?: string | null;
  name: string;
  content_type: string;
  size?: number | null;
  metadata?: AssetRow["metadata"];
  sketch_document_id?: string | null;
  created_at?: string;
  updated_at?: string;
  duration?: number | null;
  node_id?: string | null;
  job_id?: string | null;
  timeline_id?: string | null;
  project_id?: string;
  favorite?: boolean;
  offline?: boolean;
  linked?: boolean;
  workspace_path?: string | null;
  local_path?: string | null;
}

export interface ContextHostAdapter {
  readonly backend: HostBackend;
  readonly getSignal: () => AbortSignal | undefined;
  readonly getUserId: () => string;
  readonly getProjectId: () => string;
  readonly getProjectWorkspace: () => Workspace | null;
  readonly getScratchWorkspace: () => Workspace | null;
  readonly fetch?: (url: string, init: HostFetchInit) => Promise<Response>;
  readonly getSecret?: (key: string) => Promise<string | null>;
  readonly getSetting?: (key: string) => Promise<string | null>;
  readonly listSettings?: (keys?: string[]) => Promise<SettingRow[]>;
  readonly getAsset?: (id: string) => Promise<RawAssetRecord | null>;
  readonly listAssets?: (
    query: AssetQuery,
    cursor: string | null
  ) => Promise<Page<RawAssetRecord>>;
  readonly createAsset?: (
    bytes: Uint8Array,
    meta: AssetPut
  ) => Promise<RawAssetRecord>;
  readonly resolveAssetBytes?: (id: string) => Promise<Uint8Array | null>;
  readonly getStoryboard?: (id: string) => Promise<RawStoryboardRecord | null>;
  readonly listStoryboards?: (args: {
    limit?: number;
  }) => Promise<RawStoryboardRecord[]>;
  readonly findRecastStoryboard?: (args: {
    templateId: string;
    recastKey: string;
  }) => Promise<RawStoryboardRecord | null>;
  readonly createStoryboard?: (args: {
    id?: string;
    name: string;
    document: StoryboardDocumentSchema;
  }) => Promise<RawStoryboardRecord>;
  readonly updateStoryboard?: (
    id: string,
    args: {
      name?: string;
      document?: StoryboardDocumentSchema;
      timelineId?: string | null;
      baseUpdatedAt?: string;
    }
  ) => Promise<RawStoryboardRecord | null>;
  readonly deleteStoryboard?: (id: string) => Promise<boolean>;
  readonly getScript?: (id: string) => Promise<RawScriptRecord | null>;
  readonly listScripts?: (args: {
    timelineId?: string;
    limit?: number;
  }) => Promise<RawScriptRecord[]>;
  readonly createScript?: (args: {
    id?: string;
    name: string;
    document: ScriptDocumentSchema;
  }) => Promise<RawScriptRecord>;
  readonly updateScript?: (
    id: string,
    args: {
      name?: string;
      document?: ScriptDocumentSchema;
      timelineId?: string | null;
      storyboardId?: string | null;
      baseUpdatedAt?: string;
    }
  ) => Promise<RawScriptRecord | null>;
  readonly deleteScript?: (id: string) => Promise<boolean>;
  readonly getTimelineSequence?: (
    id: string
  ) => Promise<RawTimelineSequenceRecord | null>;
  readonly listTimelineSequences?: (args: {
    limit?: number;
  }) => Promise<RawTimelineSequenceRecord[]>;
  readonly createTimelineSequence?: (
    sequence: TimelineSequenceCreateRecord
  ) => Promise<RawTimelineSequenceRecord>;
  readonly updateTimelineSequence?: (
    id: string,
    sequence: TimelineSequenceRow,
    baseUpdatedAt?: string
  ) => Promise<RawTimelineSequenceRecord | null>;
  readonly deleteTimelineSequence?: (id: string) => Promise<boolean>;
  readonly getImageDocument?: (
    id: string
  ) => Promise<RawImageDocumentRecord | null>;
  readonly listImageDocuments?: (args: {
    limit?: number;
  }) => Promise<RawImageDocumentRecord[]>;
  readonly createImageDocument?: (args: {
    id?: string;
    name: string;
    width: number;
    height: number;
    backgroundColor: string;
    document: ImageDocumentData;
  }) => Promise<RawImageDocumentRecord>;
  readonly updateImageDocument?: (
    id: string,
    args: {
      name?: string;
      width?: number;
      height?: number;
      backgroundColor?: string;
      document?: ImageDocumentData;
      thumbnailAssetId?: string | null;
      baseUpdatedAt?: string;
    }
  ) => Promise<RawImageDocumentRecord | null>;
  readonly deleteImageDocument?: (id: string) => Promise<boolean>;
  readonly getEntity?: (id: string) => Promise<Entity | null>;
  readonly listEntities?: (args: {
    kind?: EntityKind;
    tags?: string[];
    nameContains?: string;
    limit?: number;
  }) => Promise<Entity[]>;
  readonly createEntity?: (args: {
    kind: EntityKind;
    name: string;
    descriptor: string;
    imageAssetId: string;
    description?: string;
    tags?: string[];
    voiceId?: string | null;
    source?: EntitySource;
  }) => Promise<Entity>;
  readonly updateEntity?: (
    id: string,
    args: {
      kind?: EntityKind;
      name?: string;
      descriptor?: string;
      imageAssetId?: string;
      description?: string;
      tags?: string[];
      voiceId?: string | null;
      source?: EntitySource;
    }
  ) => Promise<Entity | null>;
  readonly deleteEntity?: (id: string) => Promise<boolean>;
}

function coerceStoryboardRow(
  raw: RawStoryboardRecord,
  fallbackProjectId: string,
  backend: HostBackend
): StoryboardRow {
  const updatedAt = raw.updatedAt ?? "";
  const createdAt = raw.createdAt ?? updatedAt;
  const candidate: StoryboardRow = {
    id: raw.id,
    projectId: raw.projectId ?? fallbackProjectId,
    name: raw.name ?? "",
    document: raw.document ?? emptyHostStoryboardDocument(),
    createdAt,
    updatedAt
  };
  if (raw.timelineId !== undefined) {
    candidate.timelineId = raw.timelineId;
  }
  return normalizeHostStoryboardRow(candidate, backend);
}

function coerceScriptRow(
  raw: RawScriptRecord,
  fallbackProjectId: string,
  backend: HostBackend
): ScriptRow {
  const updatedAt = raw.updatedAt ?? "";
  const createdAt = raw.createdAt ?? updatedAt;
  const candidate: ScriptRow = {
    id: raw.id,
    projectId: raw.projectId ?? fallbackProjectId,
    name: raw.name ?? "",
    document: raw.document ?? emptyHostScriptDocument(),
    createdAt,
    updatedAt
  };
  if (raw.timelineId !== undefined) {
    candidate.timelineId = raw.timelineId;
  }
  if (raw.storyboardId !== undefined) {
    candidate.storyboardId = raw.storyboardId;
  }
  return normalizeHostScriptRow(candidate, backend);
}

function coerceTimelineSequenceRow(
  raw: RawTimelineSequenceRecord,
  fallbackProjectId: string,
  backend: HostBackend
): TimelineSequenceRow {
  const updatedAt = raw.updatedAt ?? "";
  const createdAt = raw.createdAt ?? updatedAt;
  const clips = raw.clips ?? [];
  const candidate: TimelineSequenceRow = {
    ...raw,
    id: raw.id,
    projectId: raw.projectId ?? fallbackProjectId,
    name: raw.name ?? "",
    fps: raw.fps ?? 30,
    width: raw.width ?? 1920,
    height: raw.height ?? 1080,
    durationMs: raw.durationMs ?? timelineClipsDurationMs(clips),
    tracks: raw.tracks ?? [],
    clips,
    markers: raw.markers ?? [],
    createdAt,
    updatedAt
  };
  return normalizeHostTimelineSequenceRow(candidate, backend);
}

function coerceImageDocumentRow(
  raw: RawImageDocumentRecord,
  fallbackProjectId: string,
  backend: HostBackend
): ImageDocumentRow {
  const updatedAt = raw.updatedAt ?? "";
  const createdAt = raw.createdAt ?? updatedAt;
  const width = raw.width ?? 1024;
  const height = raw.height ?? 1024;
  const backgroundColor = raw.backgroundColor ?? "#ffffff";
  const candidate: ImageDocumentRow = {
    id: raw.id,
    projectId: raw.projectId ?? fallbackProjectId,
    name: raw.name ?? "",
    width,
    height,
    backgroundColor,
    document:
      raw.document ??
      emptyHostImageDocumentData(width, height, backgroundColor),
    createdAt,
    updatedAt
  };
  if (raw.workflowId !== undefined) {
    candidate.workflowId = raw.workflowId;
  }
  if (raw.thumbnailAssetId !== undefined) {
    candidate.thumbnailAssetId = raw.thumbnailAssetId;
  }
  return normalizeHostImageDocumentRow(candidate, backend);
}

function coerceEntityRow(
  raw: Entity,
  fallbackProjectId: string,
  backend: HostBackend
): EntityRow {
  const candidate: EntityRow = {
    ...raw,
    type: "entity",
    project_id: raw.project_id ?? fallbackProjectId
  };
  return normalizeHostEntityRow(candidate, backend);
}

function mapEntityError(err: Error, backend: HostBackend): Error {
  if (isHostError(err)) return err;
  if (err.message.includes("was not found")) {
    return new HostError("not_found", err.message, backend);
  }
  if (err.message.includes("entities are image assets")) {
    return new HostError("invalid", err.message, backend);
  }
  return err;
}

function coerceAssetRow(
  raw: RawAssetRecord,
  fallbackUserId: string,
  fallbackProjectId: string,
  backend: HostBackend
): AssetRow {
  const candidate: AssetRow = {
    id: raw.id,
    user_id: raw.user_id ?? fallbackUserId,
    workflow_id: raw.workflow_id ?? null,
    parent_id: raw.parent_id ?? null,
    name: raw.name,
    content_type: raw.content_type,
    size: raw.size ?? null,
    metadata: isRecord(raw.metadata) ? raw.metadata : null,
    sketch_document_id: raw.sketch_document_id ?? null,
    created_at: raw.created_at ?? "",
    duration: raw.duration ?? null,
    node_id: raw.node_id ?? null,
    job_id: raw.job_id ?? null
  };
  if (isString(raw.updated_at)) candidate.updated_at = raw.updated_at;
  if (raw.timeline_id !== undefined) candidate.timeline_id = raw.timeline_id;
  candidate.project_id = raw.project_id ?? fallbackProjectId;
  if (raw.favorite !== undefined) candidate.favorite = raw.favorite;
  if (raw.offline !== undefined) candidate.offline = raw.offline;
  if (raw.linked !== undefined) candidate.linked = raw.linked;
  if (isString(raw.workspace_path)) {
    candidate.workspace_path = raw.workspace_path;
  }
  if (raw.local_path !== undefined) candidate.local_path = raw.local_path;
  return normalizeHostAssetRow(candidate, backend);
}

/**
 * Build a {@link Host} facade over a context's own members and persistence
 * ports. Shared by `ProcessingContext` (`server-context`) and the native graph
 * runner's `GuestContext` (`native`).
 */
export function createContextHost(adapter: ContextHostAdapter): Host {
  const { backend } = adapter;
  const signal = (): AbortSignal | undefined => adapter.getSignal();

  return {
    backend,
    io: {
      files(root: HostFileRoot): Workspace {
        assertHostNotCancelled(signal(), backend);
        const ws =
          root === "project"
            ? adapter.getProjectWorkspace()
            : adapter.getScratchWorkspace();
        if (!ws) {
          throw notGrantedError(`io.files("${root}")`, backend);
        }
        return ws;
      },
      async fetch(
        input: string | URL,
        init?: HostFetchInit
      ): Promise<Response> {
        const runSignal = signal();
        const callSignal = init?.signal;
        assertHostNotCancelled(runSignal, backend);
        assertHostNotCancelled(callSignal, backend);
        if (!adapter.fetch) {
          throw notGrantedError("io.fetch", backend);
        }
        const url = parseHostFetchUrl(input, backend);
        parseHostFetchAuth(init?.auth, backend);
        const combinedSignal = combineHostSignals(runSignal, callSignal);
        const nextInit: HostFetchInit = {
          ...init,
          signal: combinedSignal
        };
        try {
          const response = await adapter.fetch(url, nextInit);
          assertHostNotCancelled(runSignal, backend);
          assertHostNotCancelled(callSignal, backend);
          return response;
        } catch (err) {
          if (isHostError(err)) throw err;
          if (
            runSignal?.aborted ||
            callSignal?.aborted ||
            (err instanceof Error && err.name === "AbortError")
          ) {
            throw new HostError(
              "cancelled",
              `Host fetch cancelled (${backend})`,
              backend
            );
          }
          throw err;
        }
      }
    },
    db: {
      assets: {
        async get(id: string): Promise<AssetRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getAsset) {
              throw notGrantedError("db.assets", backend);
            }
            const raw = await adapter.getAsset(validId);
            if (!raw) return null;
            return coerceAssetRow(
              raw,
              adapter.getUserId(),
              adapter.getProjectId(),
              backend
            );
          });
        },
        async list(
          query?: AssetQuery,
          cursor?: string | null
        ): Promise<Page<AssetRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(assetQuery, query, backend)
                : {};
            if (!adapter.listAssets) {
              throw notGrantedError("db.assets", backend);
            }
            const page = await adapter.listAssets(parsed, cursor ?? null);
            const userId = adapter.getUserId();
            const projectId = adapter.getProjectId();
            return {
              rows: page.rows.map((row) =>
                coerceAssetRow(row, userId, projectId, backend)
              ),
              next: page.next
            };
          });
        }
      },
      storyboards: {
        async get(id: string): Promise<StoryboardRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getStoryboard) {
              throw notGrantedError("db.storyboards", backend);
            }
            const raw = await adapter.getStoryboard(validId);
            if (!raw) return null;
            return coerceStoryboardRow(raw, adapter.getProjectId(), backend);
          });
        },
        async list(
          query?: StoryboardQuery,
          cursor?: string | null
        ): Promise<Page<StoryboardRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(storyboardQuery, query, backend)
                : {};
            const projectId = adapter.getProjectId();
            if (parsed.recastOf) {
              if (adapter.findRecastStoryboard) {
                const found = await adapter.findRecastStoryboard(
                  parsed.recastOf
                );
                const rows = found
                  ? [coerceStoryboardRow(found, projectId, backend)]
                  : [];
                return paginateHostRows(
                  rows,
                  (row) => row.id,
                  parsed.limit ?? 50,
                  cursor,
                  backend
                );
              }
              if (!adapter.listStoryboards) {
                throw notGrantedError("db.storyboards", backend);
              }
              const all = (await adapter.listStoryboards({ limit: 1000 })).map(
                (raw) => coerceStoryboardRow(raw, projectId, backend)
              );
              const match = all.find(
                (row) =>
                  row.document.templateId === parsed.recastOf?.templateId &&
                  row.document.recastKey === parsed.recastOf?.recastKey
              );
              const rows = match ? [match] : [];
              return paginateHostRows(
                rows,
                (row) => row.id,
                parsed.limit ?? 50,
                cursor,
                backend
              );
            }
            if (!adapter.listStoryboards) {
              throw notGrantedError("db.storyboards", backend);
            }
            const all = (await adapter.listStoryboards({ limit: 1000 })).map(
              (raw) => coerceStoryboardRow(raw, projectId, backend)
            );
            return paginateHostRows(
              all,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: StoryboardCreate): Promise<StoryboardRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(storyboardCreate, input, backend);
            if (!adapter.createStoryboard) {
              throw notGrantedError("db.storyboards", backend);
            }
            const createArgs: {
              id?: string;
              name: string;
              document: StoryboardDocumentSchema;
            } = {
              name: parsed.name,
              document: parsed.document ?? emptyHostStoryboardDocument()
            };
            if (parsed.id !== undefined) {
              createArgs.id = parsed.id;
            }
            const raw = await adapter.createStoryboard(createArgs);
            return coerceStoryboardRow(raw, adapter.getProjectId(), backend);
          });
        },
        async update(
          id: string,
          patch: StoryboardPatch
        ): Promise<StoryboardRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(storyboardPatch, patch, backend);
            if (!adapter.updateStoryboard || !adapter.getStoryboard) {
              throw notGrantedError("db.storyboards", backend);
            }
            const existing = await adapter.getStoryboard(validId);
            if (!existing) {
              throw new HostError(
                "not_found",
                `Storyboard not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              existing.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Storyboard ${validId} was modified concurrently`,
                backend
              );
            }
            const updateArgs: {
              name?: string;
              document?: StoryboardDocumentSchema;
              timelineId?: string | null;
              baseUpdatedAt?: string;
            } = {};
            if (parsed.name !== undefined) updateArgs.name = parsed.name;
            if (parsed.document !== undefined) {
              updateArgs.document = parsed.document;
            }
            if (parsed.timelineId !== undefined) {
              updateArgs.timelineId = parsed.timelineId;
            }
            if (parsed.baseUpdatedAt !== undefined) {
              updateArgs.baseUpdatedAt = parsed.baseUpdatedAt;
            }
            const updated = await adapter.updateStoryboard(validId, updateArgs);
            if (!updated) {
              const stillThere = await adapter.getStoryboard(validId);
              if (stillThere) {
                throw new HostError(
                  "conflict",
                  `Storyboard ${validId} was modified concurrently`,
                  backend
                );
              }
              throw new HostError(
                "not_found",
                `Storyboard not found: ${validId}`,
                backend
              );
            }
            return coerceStoryboardRow(
              updated,
              adapter.getProjectId(),
              backend
            );
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteStoryboard) {
              throw notGrantedError("db.storyboards", backend);
            }
            const deleted = await adapter.deleteStoryboard(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Storyboard not found: ${validId}`,
                backend
              );
            }
          });
        }
      },
      scripts: {
        async get(id: string): Promise<ScriptRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getScript) {
              throw notGrantedError("db.scripts", backend);
            }
            const raw = await adapter.getScript(validId);
            if (!raw) return null;
            return coerceScriptRow(raw, adapter.getProjectId(), backend);
          });
        },
        async list(
          query?: ScriptQuery,
          cursor?: string | null
        ): Promise<Page<ScriptRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(scriptQuery, query, backend)
                : {};
            if (!adapter.listScripts) {
              throw notGrantedError("db.scripts", backend);
            }
            const projectId = adapter.getProjectId();
            const listArgs: { timelineId?: string; limit?: number } = {
              limit: 1000
            };
            if (parsed.timelineId !== undefined) {
              listArgs.timelineId = parsed.timelineId;
            }
            const all = (await adapter.listScripts(listArgs))
              .map((raw) => coerceScriptRow(raw, projectId, backend))
              .filter(
                (row) =>
                  parsed.timelineId === undefined ||
                  row.timelineId === parsed.timelineId
              );
            return paginateHostRows(
              all,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: ScriptCreate): Promise<ScriptRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(scriptCreate, input, backend);
            if (!adapter.createScript) {
              throw notGrantedError("db.scripts", backend);
            }
            const createArgs: {
              id?: string;
              name: string;
              document: ScriptDocumentSchema;
            } = {
              name: parsed.name,
              document: parsed.document ?? emptyHostScriptDocument()
            };
            if (parsed.id !== undefined) {
              createArgs.id = parsed.id;
            }
            const raw = await adapter.createScript(createArgs);
            return coerceScriptRow(raw, adapter.getProjectId(), backend);
          });
        },
        async update(id: string, patch: ScriptPatch): Promise<ScriptRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(scriptPatch, patch, backend);
            if (!adapter.updateScript || !adapter.getScript) {
              throw notGrantedError("db.scripts", backend);
            }
            const existing = await adapter.getScript(validId);
            if (!existing) {
              throw new HostError(
                "not_found",
                `Script not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              existing.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Script ${validId} was modified concurrently`,
                backend
              );
            }
            const updateArgs: {
              name?: string;
              document?: ScriptDocumentSchema;
              timelineId?: string | null;
              storyboardId?: string | null;
              baseUpdatedAt?: string;
            } = {};
            if (parsed.name !== undefined) updateArgs.name = parsed.name;
            if (parsed.document !== undefined) {
              updateArgs.document = parsed.document;
            }
            if (parsed.timelineId !== undefined) {
              updateArgs.timelineId = parsed.timelineId;
            }
            if (parsed.storyboardId !== undefined) {
              updateArgs.storyboardId = parsed.storyboardId;
            }
            if (parsed.baseUpdatedAt !== undefined) {
              updateArgs.baseUpdatedAt = parsed.baseUpdatedAt;
            }
            const updated = await adapter.updateScript(validId, updateArgs);
            if (!updated) {
              const stillThere = await adapter.getScript(validId);
              if (stillThere) {
                throw new HostError(
                  "conflict",
                  `Script ${validId} was modified concurrently`,
                  backend
                );
              }
              throw new HostError(
                "not_found",
                `Script not found: ${validId}`,
                backend
              );
            }
            return coerceScriptRow(updated, adapter.getProjectId(), backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteScript) {
              throw notGrantedError("db.scripts", backend);
            }
            const deleted = await adapter.deleteScript(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Script not found: ${validId}`,
                backend
              );
            }
          });
        }
      },
      timelineSequences: {
        async get(id: string): Promise<TimelineSequenceRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getTimelineSequence) {
              throw notGrantedError("db.timelineSequences", backend);
            }
            const raw = await adapter.getTimelineSequence(validId);
            if (!raw) return null;
            return coerceTimelineSequenceRow(
              raw,
              adapter.getProjectId(),
              backend
            );
          });
        },
        async list(
          query?: TimelineSequenceQuery,
          cursor?: string | null
        ): Promise<Page<TimelineSequenceRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(timelineSequenceQuery, query, backend)
                : {};
            if (!adapter.listTimelineSequences) {
              throw notGrantedError("db.timelineSequences", backend);
            }
            const projectId = adapter.getProjectId();
            const all = (
              await adapter.listTimelineSequences({ limit: 1000 })
            ).map((raw) => coerceTimelineSequenceRow(raw, projectId, backend));
            return paginateHostRows(
              all,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(
          input: TimelineSequenceCreate
        ): Promise<TimelineSequenceRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(
              timelineSequenceCreate,
              input,
              backend
            );
            if (!adapter.createTimelineSequence) {
              throw notGrantedError("db.timelineSequences", backend);
            }
            const doc: TimelineDocument =
              parsed.document ?? emptyHostTimelineDocument();
            const createRecord: TimelineSequenceCreateRecord = {
              ...doc,
              projectId: adapter.getProjectId(),
              name: parsed.name,
              fps: parsed.fps,
              width: parsed.width,
              height: parsed.height,
              durationMs: timelineClipsDurationMs(doc.clips)
            };
            if (parsed.id !== undefined) {
              createRecord.id = parsed.id;
            }
            if (parsed.templateId !== undefined) {
              createRecord.templateId = parsed.templateId;
            }
            const raw = await adapter.createTimelineSequence(createRecord);
            return coerceTimelineSequenceRow(
              raw,
              adapter.getProjectId(),
              backend
            );
          });
        },
        async update(
          id: string,
          patch: TimelineSequencePatch
        ): Promise<TimelineSequenceRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(
              timelineSequencePatch,
              patch,
              backend
            );
            if (
              !adapter.updateTimelineSequence ||
              !adapter.getTimelineSequence
            ) {
              throw notGrantedError("db.timelineSequences", backend);
            }
            const existingRaw = await adapter.getTimelineSequence(validId);
            if (!existingRaw) {
              throw new HostError(
                "not_found",
                `Timeline sequence not found: ${validId}`,
                backend
              );
            }
            const existing = coerceTimelineSequenceRow(
              existingRaw,
              adapter.getProjectId(),
              backend
            );
            if (
              parsed.baseUpdatedAt !== undefined &&
              existing.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Timeline sequence ${validId} was modified concurrently`,
                backend
              );
            }
            const expectedUpdatedAt =
              parsed.baseUpdatedAt ?? existing.updatedAt;
            const merged: TimelineSequenceRow = {
              ...existing,
              ...(parsed.document ?? {}),
              id: existing.id,
              projectId: existing.projectId,
              name: parsed.name ?? existing.name,
              fps: parsed.fps ?? existing.fps,
              width: parsed.width ?? existing.width,
              height: parsed.height ?? existing.height,
              durationMs:
                parsed.durationMs !== undefined
                  ? parsed.durationMs
                  : parsed.document !== undefined
                    ? timelineClipsDurationMs(parsed.document.clips)
                    : existing.durationMs,
              createdAt: existing.createdAt,
              updatedAt: expectedUpdatedAt
            };
            const updated = await adapter.updateTimelineSequence(
              validId,
              merged,
              expectedUpdatedAt
            );
            if (!updated) {
              const stillThere = await adapter.getTimelineSequence(validId);
              if (stillThere) {
                throw new HostError(
                  "conflict",
                  `Timeline sequence ${validId} was modified concurrently`,
                  backend
                );
              }
              throw new HostError(
                "not_found",
                `Timeline sequence not found: ${validId}`,
                backend
              );
            }
            return coerceTimelineSequenceRow(
              updated,
              adapter.getProjectId(),
              backend
            );
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteTimelineSequence) {
              throw notGrantedError("db.timelineSequences", backend);
            }
            const deleted = await adapter.deleteTimelineSequence(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Timeline sequence not found: ${validId}`,
                backend
              );
            }
          });
        }
      },
      imageDocuments: {
        async get(id: string): Promise<ImageDocumentRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getImageDocument) {
              throw notGrantedError("db.imageDocuments", backend);
            }
            const raw = await adapter.getImageDocument(validId);
            if (!raw) return null;
            return coerceImageDocumentRow(raw, adapter.getProjectId(), backend);
          });
        },
        async list(
          query?: ImageDocumentQuery,
          cursor?: string | null
        ): Promise<Page<ImageDocumentRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(imageDocumentQuery, query, backend)
                : {};
            if (!adapter.listImageDocuments) {
              throw notGrantedError("db.imageDocuments", backend);
            }
            const projectId = adapter.getProjectId();
            const all = (
              await adapter.listImageDocuments({ limit: 1000 })
            ).map((raw) => coerceImageDocumentRow(raw, projectId, backend));
            return paginateHostRows(
              all,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: ImageDocumentCreate): Promise<ImageDocumentRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(imageDocumentCreate, input, backend);
            if (!adapter.createImageDocument) {
              throw notGrantedError("db.imageDocuments", backend);
            }
            const createArgs: {
              id?: string;
              name: string;
              width: number;
              height: number;
              backgroundColor: string;
              document: ImageDocumentData;
            } = {
              name: parsed.name,
              width: parsed.width,
              height: parsed.height,
              backgroundColor: parsed.backgroundColor,
              document:
                parsed.document ??
                emptyHostImageDocumentData(
                  parsed.width,
                  parsed.height,
                  parsed.backgroundColor
                )
            };
            if (parsed.id !== undefined) {
              createArgs.id = parsed.id;
            }
            const raw = await adapter.createImageDocument(createArgs);
            return coerceImageDocumentRow(raw, adapter.getProjectId(), backend);
          });
        },
        async update(
          id: string,
          patch: ImageDocumentPatch
        ): Promise<ImageDocumentRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(imageDocumentPatch, patch, backend);
            if (!adapter.updateImageDocument || !adapter.getImageDocument) {
              throw notGrantedError("db.imageDocuments", backend);
            }
            const existing = await adapter.getImageDocument(validId);
            if (!existing) {
              throw new HostError(
                "not_found",
                `Image document not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              existing.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Image document ${validId} was modified concurrently`,
                backend
              );
            }
            const updateArgs: {
              name?: string;
              width?: number;
              height?: number;
              backgroundColor?: string;
              document?: ImageDocumentData;
              thumbnailAssetId?: string | null;
              baseUpdatedAt?: string;
            } = {};
            if (parsed.name !== undefined) updateArgs.name = parsed.name;
            if (parsed.width !== undefined) updateArgs.width = parsed.width;
            if (parsed.height !== undefined) updateArgs.height = parsed.height;
            if (parsed.backgroundColor !== undefined) {
              updateArgs.backgroundColor = parsed.backgroundColor;
            }
            if (parsed.document !== undefined) {
              updateArgs.document = parsed.document;
            }
            if (parsed.thumbnailAssetId !== undefined) {
              updateArgs.thumbnailAssetId = parsed.thumbnailAssetId;
            }
            if (parsed.baseUpdatedAt !== undefined) {
              updateArgs.baseUpdatedAt = parsed.baseUpdatedAt;
            }
            const updated = await adapter.updateImageDocument(
              validId,
              updateArgs
            );
            if (!updated) {
              const stillThere = await adapter.getImageDocument(validId);
              if (stillThere) {
                throw new HostError(
                  "conflict",
                  `Image document ${validId} was modified concurrently`,
                  backend
                );
              }
              throw new HostError(
                "not_found",
                `Image document not found: ${validId}`,
                backend
              );
            }
            return coerceImageDocumentRow(
              updated,
              adapter.getProjectId(),
              backend
            );
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteImageDocument) {
              throw notGrantedError("db.imageDocuments", backend);
            }
            const deleted = await adapter.deleteImageDocument(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Image document not found: ${validId}`,
                backend
              );
            }
          });
        }
      },
      entities: {
        async get(id: string): Promise<EntityRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getEntity) {
              throw notGrantedError("db.entities", backend);
            }
            const raw = await adapter.getEntity(validId);
            if (!raw) return null;
            return coerceEntityRow(raw, adapter.getProjectId(), backend);
          });
        },
        async list(
          query?: EntityQuery,
          cursor?: string | null
        ): Promise<Page<EntityRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(entityQuery, query, backend)
                : {};
            if (!adapter.listEntities) {
              throw notGrantedError("db.entities", backend);
            }
            const listArgs: {
              kind?: EntityKind;
              tags?: string[];
              nameContains?: string;
              limit?: number;
            } = { limit: 1000 };
            if (parsed.kind !== undefined) listArgs.kind = parsed.kind;
            if (parsed.tags !== undefined) listArgs.tags = parsed.tags;
            if (parsed.nameContains !== undefined) {
              listArgs.nameContains = parsed.nameContains;
            }
            const projectId = adapter.getProjectId();
            const all = (await adapter.listEntities(listArgs)).map((raw) =>
              coerceEntityRow(raw, projectId, backend)
            );
            return paginateHostRows(
              all,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: EntityCreate): Promise<EntityRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(entityCreate, input, backend);
            if (!adapter.createEntity) {
              throw notGrantedError("db.entities", backend);
            }
            const createArgs: {
              kind: EntityKind;
              name: string;
              descriptor: string;
              imageAssetId: string;
              description?: string;
              tags?: string[];
              voiceId?: string | null;
              source?: EntitySource;
            } = {
              kind: parsed.kind,
              name: parsed.name,
              descriptor: parsed.descriptor,
              imageAssetId: parsed.imageAssetId
            };
            if (parsed.description !== undefined) {
              createArgs.description = parsed.description;
            }
            if (parsed.tags !== undefined) createArgs.tags = parsed.tags;
            if (parsed.voiceId !== undefined) {
              createArgs.voiceId = parsed.voiceId;
            }
            if (parsed.source !== undefined) createArgs.source = parsed.source;
            try {
              const raw = await adapter.createEntity(createArgs);
              return coerceEntityRow(raw, adapter.getProjectId(), backend);
            } catch (err) {
              if (err instanceof Error) {
                throw mapEntityError(err, backend);
              }
              throw err;
            }
          });
        },
        async update(id: string, patch: EntityPatch): Promise<EntityRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(entityPatch, patch, backend);
            if (!adapter.updateEntity) {
              throw notGrantedError("db.entities", backend);
            }
            const updateArgs: {
              kind?: EntityKind;
              name?: string;
              descriptor?: string;
              imageAssetId?: string;
              description?: string;
              tags?: string[];
              voiceId?: string | null;
              source?: EntitySource;
            } = {};
            if (parsed.kind !== undefined) updateArgs.kind = parsed.kind;
            if (parsed.name !== undefined) updateArgs.name = parsed.name;
            if (parsed.descriptor !== undefined) {
              updateArgs.descriptor = parsed.descriptor;
            }
            if (parsed.imageAssetId !== undefined) {
              updateArgs.imageAssetId = parsed.imageAssetId;
            }
            if (parsed.description !== undefined) {
              updateArgs.description = parsed.description;
            }
            if (parsed.tags !== undefined) updateArgs.tags = parsed.tags;
            if (parsed.voiceId !== undefined) {
              updateArgs.voiceId = parsed.voiceId;
            }
            if (parsed.source !== undefined) updateArgs.source = parsed.source;
            try {
              const updated = await adapter.updateEntity(validId, updateArgs);
              if (!updated) {
                throw new HostError(
                  "not_found",
                  `Entity not found: ${validId}`,
                  backend
                );
              }
              return coerceEntityRow(updated, adapter.getProjectId(), backend);
            } catch (err) {
              if (err instanceof Error) {
                throw mapEntityError(err, backend);
              }
              throw err;
            }
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteEntity) {
              throw notGrantedError("db.entities", backend);
            }
            const deleted = await adapter.deleteEntity(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Entity not found: ${validId}`,
                backend
              );
            }
          });
        }
      },
      settings: {
        async get(id: string): Promise<SettingRow | null> {
          return runHostOp(signal(), backend, async () => {
            const key = parseHostId(id, backend);
            if (adapter.listSettings) {
              const rows = await adapter.listSettings([key]);
              const match = rows.find((row) => row.key === key);
              return match ? normalizeHostSettingRow(match, backend) : null;
            }
            if (adapter.getSetting) {
              const value = await adapter.getSetting(key);
              if (value === null) return null;
              return normalizeHostSettingRow(
                { key, value, description: "", updated_at: null },
                backend
              );
            }
            throw notGrantedError("db.settings", backend);
          });
        },
        async list(
          query?: SettingQuery,
          cursor?: string | null
        ): Promise<Page<SettingRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(settingQuery, query, backend)
                : {};
            if (!adapter.listSettings) {
              throw notGrantedError("db.settings", backend);
            }
            const rows = (await adapter.listSettings(parsed.keys))
              .map((row) => normalizeHostSettingRow(row, backend))
              .sort((a, b) => a.key.localeCompare(b.key));
            return paginateHostRows(
              rows,
              (row) => row.key,
              rows.length || 1,
              cursor,
              backend
            );
          });
        }
      }
    },
    storage: {
      assets: {
        async put(bytes: Uint8Array, meta: AssetPut): Promise<AssetRow> {
          return runHostOp(signal(), backend, async () => {
            if (!(bytes instanceof Uint8Array)) {
              throw new HostError(
                "invalid",
                "Asset bytes must be a Uint8Array",
                backend
              );
            }
            const parsed = parseHostSchema(assetPut, meta, backend);
            if (!adapter.createAsset) {
              throw notGrantedError("storage.assets", backend);
            }
            const created = await adapter.createAsset(bytes, parsed);
            return coerceAssetRow(
              created,
              adapter.getUserId(),
              adapter.getProjectId(),
              backend
            );
          });
        },
        async read(id: string): Promise<Uint8Array | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.resolveAssetBytes) {
              throw notGrantedError("storage.assets", backend);
            }
            const bytes = await adapter.resolveAssetBytes(validId);
            return bytes ? new Uint8Array(bytes) : null;
          });
        }
      }
    },
    secrets: {
      async get(key: string): Promise<string | null> {
        return runHostOp(signal(), backend, async () => {
          const validKey = parseHostId(key, backend);
          if (!adapter.getSecret) {
            throw notGrantedError("secrets", backend);
          }
          return adapter.getSecret(validKey);
        });
      },
      async setting(key: string): Promise<string | null> {
        return runHostOp(signal(), backend, async () => {
          const validKey = parseHostId(key, backend);
          if (adapter.getSetting) {
            return adapter.getSetting(validKey);
          }
          if (adapter.listSettings) {
            const rows = await adapter.listSettings([validKey]);
            return rows.find((row) => row.key === validKey)?.value ?? null;
          }
          throw notGrantedError("secrets", backend);
        });
      }
    }
  };
}
