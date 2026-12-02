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
  assetUpdateMeta,
  assertHostNotCancelled,
  combineHostSignals,
  createHostChangeEmitter,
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
  jobQuery,
  messageCreate,
  messageQuery,
  normalizeHostAssetRow,
  normalizeHostEntityRow,
  normalizeHostImageDocumentRow,
  normalizeHostJobRow,
  normalizeHostMessageRow,
  normalizeHostProjectRow,
  normalizeHostScriptRow,
  normalizeHostSettingRow,
  normalizeHostStoryboardRow,
  normalizeHostThreadRow,
  normalizeHostTimelineSequenceRow,
  normalizeHostWorkflowRow,
  notGrantedError,
  paginateHostRows,
  parseHostFetchAuth,
  parseHostFetchUrl,
  parseHostId,
  parseHostProgramName,
  parseHostSchema,
  projectCreate,
  projectPatch,
  projectQuery,
  runHostOp,
  scriptCreate,
  scriptPatch,
  scriptQuery,
  settingQuery,
  storyboardCreate,
  storyboardPatch,
  storyboardQuery,
  threadCreate,
  threadPatch,
  threadQuery,
  timelineClipsDurationMs,
  timelineSequenceCreate,
  timelineSequencePatch,
  timelineSequenceQuery,
  toPlainJson,
  validateHostExecOptions,
  workflowCreate,
  workflowPatch,
  workflowQuery,
  type AssetPut,
  type AssetQuery,
  type AssetRow,
  type AssetUpdateMeta,
  type CollectionChange,
  type EntityCreate,
  type EntityPatch,
  type EntityQuery,
  type EntityRow,
  type Host,
  type HostBackend,
  type HostExecOptions,
  type HostExecResult,
  type HostFetchInit,
  type HostFileRoot,
  type HostWatchOptions,
  type ImageDocumentCreate,
  type ImageDocumentPatch,
  type ImageDocumentQuery,
  type ImageDocumentRow,
  type JobQuery,
  type JobRow,
  type MessageCreate,
  type MessageQuery,
  type MessageRow,
  type Page,
  type ProjectCreate,
  type ProjectPatch,
  type ProjectQuery,
  type ProjectRow,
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
  type ThreadCreate,
  type ThreadPatch,
  type ThreadQuery,
  type ThreadRow,
  type TimelineSequenceCreate,
  type TimelineSequencePatch,
  type TimelineSequenceQuery,
  type TimelineSequenceRow,
  type WorkflowCreate,
  type WorkflowPatch,
  type WorkflowQuery,
  type WorkflowRow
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
  readonly exec?: (
    program: string,
    args: readonly string[],
    options: HostExecOptions
  ) => Promise<HostExecResult>;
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
  readonly updateAssetBytes?: (
    id: string,
    bytes: Uint8Array,
    meta?: AssetUpdateMeta
  ) => Promise<RawAssetRecord | null>;
  readonly getAssetUrl?: (id: string) => Promise<string | null>;
  readonly resolveAssetBytes?: (id: string) => Promise<Uint8Array | null>;
  readonly putTempBytes?: (
    key: string,
    bytes: Uint8Array,
    contentType?: string
  ) => Promise<string>;
  readonly readTempBytes?: (keyOrUri: string) => Promise<Uint8Array | null>;
  readonly deleteTempBytes?: (keyOrUri: string) => Promise<boolean>;
  readonly cacheGet?: <T>(key: string) => Promise<T | null>;
  readonly cacheSet?: <T>(
    key: string,
    value: T,
    ttlMs?: number
  ) => Promise<void>;
  readonly cacheDelete?: (key: string) => Promise<boolean>;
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
  readonly getWorkflow?: (id: string) => Promise<WorkflowRow | null>;
  readonly listWorkflows?: (
    query: WorkflowQuery,
    cursor: string | null
  ) => Promise<Page<WorkflowRow>>;
  readonly createWorkflow?: (input: WorkflowCreate) => Promise<WorkflowRow>;
  readonly updateWorkflow?: (
    id: string,
    patch: WorkflowPatch
  ) => Promise<WorkflowRow | null>;
  readonly deleteWorkflow?: (id: string) => Promise<boolean>;
  readonly getJob?: (id: string) => Promise<JobRow | null>;
  readonly listJobs?: (
    query: JobQuery,
    cursor: string | null
  ) => Promise<Page<JobRow>>;
  readonly getThread?: (id: string) => Promise<ThreadRow | null>;
  readonly listThreads?: (
    query: ThreadQuery,
    cursor: string | null
  ) => Promise<Page<ThreadRow>>;
  readonly createThread?: (input: ThreadCreate) => Promise<ThreadRow>;
  readonly updateThread?: (
    id: string,
    patch: ThreadPatch
  ) => Promise<ThreadRow | null>;
  readonly deleteThread?: (id: string) => Promise<boolean>;
  readonly getMessage?: (id: string) => Promise<MessageRow | null>;
  readonly listMessages?: (
    query: MessageQuery,
    cursor: string | null
  ) => Promise<Page<MessageRow>>;
  readonly createMessage?: (input: MessageCreate) => Promise<MessageRow>;
  readonly getProject?: (id: string) => Promise<ProjectRow | null>;
  readonly listProjects?: (query: ProjectQuery) => Promise<ProjectRow[]>;
  readonly createProject?: (input: ProjectCreate) => Promise<ProjectRow>;
  readonly updateProject?: (
    id: string,
    patch: ProjectPatch
  ) => Promise<ProjectRow | null>;
  readonly deleteProject?: (id: string) => Promise<boolean>;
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

  const assetsEmitter = createHostChangeEmitter<AssetRow>();
  const workflowsEmitter = createHostChangeEmitter<WorkflowRow>();
  const jobsEmitter = createHostChangeEmitter<JobRow>();
  const threadsEmitter = createHostChangeEmitter<ThreadRow>();
  const messagesEmitter = createHostChangeEmitter<MessageRow>();
  const storyboardsEmitter = createHostChangeEmitter<StoryboardRow>();
  const scriptsEmitter = createHostChangeEmitter<ScriptRow>();
  const timelinesEmitter = createHostChangeEmitter<TimelineSequenceRow>();
  const imageDocsEmitter = createHostChangeEmitter<ImageDocumentRow>();
  const entitiesEmitter = createHostChangeEmitter<EntityRow>();
  const projectsEmitter = createHostChangeEmitter<ProjectRow>();
  const settingsEmitter = createHostChangeEmitter<SettingRow>();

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
      },
      async exec(
        program: string,
        args: readonly string[],
        options?: HostExecOptions
      ): Promise<HostExecResult> {
        const runSignal = signal();
        const callSignal = options?.signal;
        assertHostNotCancelled(runSignal, backend);
        assertHostNotCancelled(callSignal, backend);
        const validProgram = parseHostProgramName(program, backend);
        validateHostExecOptions(options, backend);
        if (!adapter.exec) {
          throw notGrantedError(`io.exec("${validProgram}")`, backend);
        }
        const combinedSignal = combineHostSignals(runSignal, callSignal);
        const nextOptions: HostExecOptions = {
          ...options,
          signal: combinedSignal
        };
        try {
          const result = await adapter.exec(validProgram, [...args], nextOptions);
          assertHostNotCancelled(runSignal, backend);
          assertHostNotCancelled(callSignal, backend);
          const outputs: Record<string, Uint8Array> = {};
          for (const [relPath, bytes] of Object.entries(result.outputs)) {
            outputs[relPath] = new Uint8Array(bytes);
          }
          return {
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            outputs
          };
        } catch (err) {
          if (isHostError(err)) throw err;
          if (
            runSignal?.aborted ||
            callSignal?.aborted ||
            (err instanceof Error && err.name === "AbortError")
          ) {
            throw new HostError(
              "cancelled",
              `Host exec cancelled (${backend})`,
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
        },
        watch(
          query?: AssetQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<AssetRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(assetQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return assetsEmitter.watch((change) => {
            if (!change.row) return true;
            if (
              parsed.parent_id !== undefined &&
              change.row.parent_id !== parsed.parent_id
            ) {
              return false;
            }
            if (
              parsed.content_type !== undefined &&
              !change.row.content_type.startsWith(parsed.content_type)
            ) {
              return false;
            }
            if (
              parsed.workflow_id !== undefined &&
              change.row.workflow_id !== parsed.workflow_id
            ) {
              return false;
            }
            if (
              parsed.job_id !== undefined &&
              change.row.job_id !== parsed.job_id
            ) {
              return false;
            }
            return true;
          }, watchSignal);
        }
      },
      workflows: {
        async get(id: string): Promise<WorkflowRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getWorkflow) {
              throw notGrantedError("db.workflows", backend);
            }
            const raw = await adapter.getWorkflow(validId);
            if (!raw) return null;
            return normalizeHostWorkflowRow(raw, backend);
          });
        },
        async list(
          query?: WorkflowQuery,
          cursor?: string | null
        ): Promise<Page<WorkflowRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(workflowQuery, query, backend)
                : {};
            if (!adapter.listWorkflows) {
              throw notGrantedError("db.workflows", backend);
            }
            const page = await adapter.listWorkflows(parsed, cursor ?? null);
            return {
              rows: page.rows.map((row) =>
                normalizeHostWorkflowRow(row, backend)
              ),
              next: page.next
            };
          });
        },
        async create(input: WorkflowCreate): Promise<WorkflowRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(workflowCreate, input, backend);
            if (!adapter.createWorkflow) {
              throw notGrantedError("db.workflows", backend);
            }
            const created = await adapter.createWorkflow(parsed);
            const row = normalizeHostWorkflowRow(created, backend);
            workflowsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updated_at ?? undefined
            });
            return row;
          });
        },
        async update(id: string, patch: WorkflowPatch): Promise<WorkflowRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(workflowPatch, patch, backend);
            if (!adapter.updateWorkflow || !adapter.getWorkflow) {
              throw notGrantedError("db.workflows", backend);
            }
            const existing = await adapter.getWorkflow(validId);
            if (!existing) {
              throw new HostError(
                "not_found",
                `Workflow not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              (existing.updated_at ?? "") !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Workflow ${validId} was modified concurrently`,
                backend
              );
            }
            const updated = await adapter.updateWorkflow(validId, parsed);
            if (!updated) {
              const stillThere = await adapter.getWorkflow(validId);
              if (stillThere) {
                throw new HostError(
                  "conflict",
                  `Workflow ${validId} was modified concurrently`,
                  backend
                );
              }
              throw new HostError(
                "not_found",
                `Workflow not found: ${validId}`,
                backend
              );
            }
            const row = normalizeHostWorkflowRow(updated, backend);
            workflowsEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updated_at ?? undefined
            });
            return row;
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteWorkflow) {
              throw notGrantedError("db.workflows", backend);
            }
            const deleted = await adapter.deleteWorkflow(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Workflow not found: ${validId}`,
                backend
              );
            }
            workflowsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: WorkflowQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<WorkflowRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(workflowQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return workflowsEmitter.watch((change) => {
            if (!change.row) return true;
            if (
              parsed.run_mode !== undefined &&
              change.row.run_mode !== parsed.run_mode
            ) {
              return false;
            }
            if (
              parsed.tag !== undefined &&
              !(change.row.tags ?? []).includes(parsed.tag)
            ) {
              return false;
            }
            return true;
          }, watchSignal);
        }
      },
      jobs: {
        async get(id: string): Promise<JobRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getJob) {
              throw notGrantedError("db.jobs", backend);
            }
            const raw = await adapter.getJob(validId);
            if (!raw) return null;
            return normalizeHostJobRow(raw, backend);
          });
        },
        async list(
          query?: JobQuery,
          cursor?: string | null
        ): Promise<Page<JobRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(jobQuery, query, backend)
                : {};
            if (!adapter.listJobs) {
              throw notGrantedError("db.jobs", backend);
            }
            try {
              const page = await adapter.listJobs(parsed, cursor ?? null);
              return {
                rows: page.rows.map((row) => normalizeHostJobRow(row, backend)),
                next: page.next
              };
            } catch (err) {
              if (err instanceof RangeError) {
                throw new HostError("invalid", err.message, backend);
              }
              throw err;
            }
          });
        },
        watch(
          query?: JobQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<JobRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(jobQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return jobsEmitter.watch((change) => {
            if (!change.row) return true;
            if (
              parsed.workflow_id !== undefined &&
              change.row.workflow_id !== parsed.workflow_id
            ) {
              return false;
            }
            if (
              parsed.status !== undefined &&
              change.row.status !== parsed.status
            ) {
              return false;
            }
            return true;
          }, watchSignal);
        }
      },
      threads: {
        async get(id: string): Promise<ThreadRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getThread) {
              throw notGrantedError("db.threads", backend);
            }
            const raw = await adapter.getThread(validId);
            if (!raw) return null;
            return normalizeHostThreadRow(raw, backend);
          });
        },
        async list(
          query?: ThreadQuery,
          cursor?: string | null
        ): Promise<Page<ThreadRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(threadQuery, query, backend)
                : {};
            if (!adapter.listThreads) {
              throw notGrantedError("db.threads", backend);
            }
            const page = await adapter.listThreads(parsed, cursor ?? null);
            return {
              rows: page.rows.map((row) =>
                normalizeHostThreadRow(row, backend)
              ),
              next: page.next
            };
          });
        },
        async create(input: ThreadCreate): Promise<ThreadRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(threadCreate, input, backend);
            if (!adapter.createThread) {
              throw notGrantedError("db.threads", backend);
            }
            const created = await adapter.createThread(parsed);
            const row = normalizeHostThreadRow(created, backend);
            threadsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updated_at
            });
            return row;
          });
        },
        async update(id: string, patch: ThreadPatch): Promise<ThreadRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(threadPatch, patch, backend);
            if (!adapter.updateThread) {
              throw notGrantedError("db.threads", backend);
            }
            const updated = await adapter.updateThread(validId, parsed);
            if (!updated) {
              throw new HostError(
                "not_found",
                `Thread not found: ${validId}`,
                backend
              );
            }
            const row = normalizeHostThreadRow(updated, backend);
            threadsEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updated_at
            });
            return row;
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteThread) {
              throw notGrantedError("db.threads", backend);
            }
            const deleted = await adapter.deleteThread(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Thread not found: ${validId}`,
                backend
              );
            }
            threadsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ThreadQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ThreadRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(threadQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return threadsEmitter.watch((change) => {
            if (!change.row) return true;
            if (
              parsed.workflow_id !== undefined &&
              change.row.workflow_id !== parsed.workflow_id
            ) {
              return false;
            }
            return true;
          }, watchSignal);
        }
      },
      messages: {
        async get(id: string): Promise<MessageRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getMessage) {
              throw notGrantedError("db.messages", backend);
            }
            const raw = await adapter.getMessage(validId);
            if (!raw) return null;
            return normalizeHostMessageRow(raw, backend);
          });
        },
        async list(
          query?: MessageQuery,
          cursor?: string | null
        ): Promise<Page<MessageRow>> {
          return runHostOp(signal(), backend, async () => {
            if (!query) {
              throw new HostError(
                "invalid",
                "thread_id is required to list messages",
                backend
              );
            }
            const parsed = parseHostSchema(messageQuery, query, backend);
            if (!adapter.listMessages) {
              throw notGrantedError("db.messages", backend);
            }
            const page = await adapter.listMessages(parsed, cursor ?? null);
            return {
              rows: page.rows.map((row) =>
                normalizeHostMessageRow(row, backend)
              ),
              next: page.next
            };
          });
        },
        async create(input: MessageCreate): Promise<MessageRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(messageCreate, input, backend);
            if (!adapter.createMessage) {
              throw notGrantedError("db.messages", backend);
            }
            try {
              const created = await adapter.createMessage(parsed);
              const row = normalizeHostMessageRow(created, backend);
              messagesEmitter.emit({
                kind: "created",
                id: row.id,
                row,
                updatedAt: row.updated_at
              });
              return row;
            } catch (err) {
              if (
                err instanceof Error &&
                !isHostError(err) &&
                err.message.includes("not found")
              ) {
                throw new HostError("not_found", err.message, backend);
              }
              throw err;
            }
          });
        },
        watch(
          query?: MessageQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<MessageRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(messageQuery, query, backend)
              : undefined;
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return messagesEmitter.watch((change) => {
            if (!change.row || !parsed) return true;
            return change.row.thread_id === parsed.thread_id;
          }, watchSignal);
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
            const row = coerceStoryboardRow(raw, adapter.getProjectId(), backend);
            storyboardsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
              (existing.updatedAt ?? "") !== parsed.baseUpdatedAt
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
            const row = coerceStoryboardRow(
              updated,
              adapter.getProjectId(),
              backend
            );
            storyboardsEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
            storyboardsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: StoryboardQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<StoryboardRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(storyboardQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return storyboardsEmitter.watch((change) => {
            if (!change.row || !parsed.recastOf) return true;
            return (
              change.row.document.templateId === parsed.recastOf.templateId &&
              change.row.document.recastKey === parsed.recastOf.recastKey
            );
          }, watchSignal);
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
            const row = coerceScriptRow(raw, adapter.getProjectId(), backend);
            scriptsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
              (existing.updatedAt ?? "") !== parsed.baseUpdatedAt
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
            const row = coerceScriptRow(updated, adapter.getProjectId(), backend);
            scriptsEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
            scriptsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ScriptQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ScriptRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(scriptQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return scriptsEmitter.watch((change) => {
            if (!change.row || parsed.timelineId === undefined) return true;
            return change.row.timelineId === parsed.timelineId;
          }, watchSignal);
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
            const row = coerceTimelineSequenceRow(
              raw,
              adapter.getProjectId(),
              backend
            );
            timelinesEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
            const row = coerceTimelineSequenceRow(
              updated,
              adapter.getProjectId(),
              backend
            );
            timelinesEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
            timelinesEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: TimelineSequenceQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<TimelineSequenceRow>> {
          if (query !== undefined) {
            parseHostSchema(timelineSequenceQuery, query, backend);
          }
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return timelinesEmitter.watch(undefined, watchSignal);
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
            const row = coerceImageDocumentRow(
              raw,
              adapter.getProjectId(),
              backend
            );
            imageDocsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
              (existing.updatedAt ?? "") !== parsed.baseUpdatedAt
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
            const row = coerceImageDocumentRow(
              updated,
              adapter.getProjectId(),
              backend
            );
            imageDocsEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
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
            imageDocsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ImageDocumentQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ImageDocumentRow>> {
          if (query !== undefined) {
            parseHostSchema(imageDocumentQuery, query, backend);
          }
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return imageDocsEmitter.watch(undefined, watchSignal);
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
              const row = coerceEntityRow(raw, adapter.getProjectId(), backend);
              entitiesEmitter.emit({
                kind: "created",
                id: row.id,
                row,
                updatedAt: row.updated_at
              });
              return row;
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
              const row = coerceEntityRow(
                updated,
                adapter.getProjectId(),
                backend
              );
              entitiesEmitter.emit({
                kind: "updated",
                id: row.id,
                row,
                updatedAt: row.updated_at
              });
              return row;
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
            entitiesEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: EntityQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<EntityRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(entityQuery, query, backend)
              : {};
          const wantedName = parsed.nameContains
            ? parsed.nameContains.trim().toLowerCase()
            : "";
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return entitiesEmitter.watch((change) => {
            if (!change.row) return true;
            if (parsed.kind && change.row.kind !== parsed.kind) return false;
            if (
              wantedName &&
              !change.row.name.trim().toLowerCase().includes(wantedName)
            ) {
              return false;
            }
            if (parsed.tags && parsed.tags.length > 0) {
              const own = change.row.tags ?? [];
              if (!parsed.tags.every((tag) => own.includes(tag))) return false;
            }
            return true;
          }, watchSignal);
        }
      },
      projects: {
        async get(id: string): Promise<ProjectRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getProject) {
              throw notGrantedError("db.projects", backend);
            }
            const raw = await adapter.getProject(validId);
            if (!raw) return null;
            return normalizeHostProjectRow(raw, backend);
          });
        },
        async list(
          query?: ProjectQuery,
          cursor?: string | null
        ): Promise<Page<ProjectRow>> {
          return runHostOp(signal(), backend, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(projectQuery, query, backend)
                : {};
            if (!adapter.listProjects) {
              throw notGrantedError("db.projects", backend);
            }
            const all = (await adapter.listProjects(parsed)).map((row) =>
              normalizeHostProjectRow(row, backend)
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
        async create(input: ProjectCreate): Promise<ProjectRow> {
          return runHostOp(signal(), backend, async () => {
            const parsed = parseHostSchema(projectCreate, input, backend);
            if (!adapter.createProject) {
              throw notGrantedError("db.projects", backend);
            }
            const created = await adapter.createProject(parsed);
            const row = normalizeHostProjectRow(created, backend);
            projectsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
          });
        },
        async update(id: string, patch: ProjectPatch): Promise<ProjectRow> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(projectPatch, patch, backend);
            if (!adapter.updateProject) {
              throw notGrantedError("db.projects", backend);
            }
            const updated = await adapter.updateProject(validId, parsed);
            if (!updated) {
              throw new HostError(
                "not_found",
                `Project not found: ${validId}`,
                backend
              );
            }
            const row = normalizeHostProjectRow(updated, backend);
            projectsEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return row;
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.deleteProject) {
              throw notGrantedError("db.projects", backend);
            }
            const deleted = await adapter.deleteProject(validId);
            if (!deleted) {
              throw new HostError(
                "not_found",
                `Project not found: ${validId}`,
                backend
              );
            }
            projectsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ProjectQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ProjectRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(projectQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return projectsEmitter.watch((change) => {
            if (!change.row || parsed.archived === undefined) return true;
            const isArchived = change.row.archivedAt !== null;
            return isArchived === parsed.archived;
          }, watchSignal);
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
        },
        watch(
          query?: SettingQuery,
          options?: HostWatchOptions
        ): AsyncIterable<CollectionChange<SettingRow>> {
          const parsed =
            query !== undefined
              ? parseHostSchema(settingQuery, query, backend)
              : {};
          const wanted = parsed.keys ? new Set(parsed.keys) : null;
          const watchSignal = combineHostSignals(signal(), options?.signal);
          return settingsEmitter.watch((change) => {
            if (!change.row || !wanted) return true;
            return wanted.has(change.row.key);
          }, watchSignal);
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
            const row = coerceAssetRow(
              created,
              adapter.getUserId(),
              adapter.getProjectId(),
              backend
            );
            assetsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updated_at
            });
            return row;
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
        },
        async update(
          id: string,
          bytes: Uint8Array,
          meta?: AssetUpdateMeta
        ): Promise<AssetRow | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!(bytes instanceof Uint8Array)) {
              throw new HostError(
                "invalid",
                "Asset bytes must be a Uint8Array",
                backend
              );
            }
            const parsedMeta =
              meta !== undefined
                ? parseHostSchema(assetUpdateMeta, meta, backend)
                : undefined;
            if (!adapter.updateAssetBytes) {
              throw notGrantedError("storage.assets.update", backend);
            }
            const updated = await adapter.updateAssetBytes(
              validId,
              bytes,
              parsedMeta
            );
            if (!updated) return null;
            const row = coerceAssetRow(
              updated,
              adapter.getUserId(),
              adapter.getProjectId(),
              backend
            );
            assetsEmitter.emit({
              kind: "updated",
              id: row.id,
              row,
              updatedAt: row.updated_at
            });
            return row;
          });
        },
        async url(id: string): Promise<string | null> {
          return runHostOp(signal(), backend, async () => {
            const validId = parseHostId(id, backend);
            if (!adapter.getAssetUrl) {
              throw notGrantedError("storage.assets.url", backend);
            }
            return adapter.getAssetUrl(validId);
          });
        }
      },
      temp: {
        async put(
          key: string,
          bytes: Uint8Array,
          contentType?: string
        ): Promise<string> {
          return runHostOp(signal(), backend, async () => {
            const validKey = parseHostId(key, backend);
            if (!(bytes instanceof Uint8Array)) {
              throw new HostError(
                "invalid",
                "Temp bytes must be a Uint8Array",
                backend
              );
            }
            if (!adapter.putTempBytes) {
              throw notGrantedError("storage.temp", backend);
            }
            return adapter.putTempBytes(validKey, bytes, contentType);
          });
        },
        async read(keyOrUri: string): Promise<Uint8Array | null> {
          return runHostOp(signal(), backend, async () => {
            const validKey = parseHostId(keyOrUri, backend);
            if (!adapter.readTempBytes) {
              throw notGrantedError("storage.temp", backend);
            }
            const bytes = await adapter.readTempBytes(validKey);
            return bytes ? new Uint8Array(bytes) : null;
          });
        },
        async delete(keyOrUri: string): Promise<boolean> {
          return runHostOp(signal(), backend, async () => {
            const validKey = parseHostId(keyOrUri, backend);
            if (!adapter.deleteTempBytes) {
              throw notGrantedError("storage.temp", backend);
            }
            return adapter.deleteTempBytes(validKey);
          });
        }
      },
      cache: {
        async get<T>(key: string): Promise<T | null> {
          return runHostOp(signal(), backend, async () => {
            const validKey = parseHostId(key, backend);
            if (!adapter.cacheGet) {
              throw notGrantedError("storage.cache", backend);
            }
            const value = await adapter.cacheGet<T>(validKey);
            return value === null || value === undefined
              ? null
              : toPlainJson(value);
          });
        },
        async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
          return runHostOp(signal(), backend, async () => {
            const validKey = parseHostId(key, backend);
            if (
              ttlMs !== undefined &&
              (!Number.isFinite(ttlMs) || ttlMs <= 0)
            ) {
              throw new HostError(
                "invalid",
                "Cache ttlMs must be a positive finite number",
                backend
              );
            }
            if (value === undefined) {
              throw new HostError(
                "invalid",
                "Cache value must be JSON-serializable",
                backend
              );
            }
            if (!adapter.cacheSet) {
              throw notGrantedError("storage.cache", backend);
            }
            await adapter.cacheSet(validKey, toPlainJson(value), ttlMs);
          });
        },
        async delete(key: string): Promise<boolean> {
          return runHostOp(signal(), backend, async () => {
            const validKey = parseHostId(key, backend);
            if (!adapter.cacheDelete) {
              throw notGrantedError("storage.cache", backend);
            }
            return adapter.cacheDelete(validKey);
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
