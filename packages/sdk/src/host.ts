import { TRPCClientError } from "@trpc/client";
import {
  ENTITY_METADATA_KEY,
  isRecord,
  isString,
  readEntityMarker,
  type EntityMarker
} from "@nodetool-ai/protocol";
import {
  assetResponse,
  type AssetResponse
} from "@nodetool-ai/protocol/api-schemas/assets.js";
import type { ProjectResponse } from "@nodetool-ai/protocol/api-schemas/projects.js";
import type { ScriptDocumentSchema } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { SettingWithValue } from "@nodetool-ai/protocol/api-schemas/settings.js";
import type { ImageDocumentData } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { ThreadKind } from "@nodetool-ai/protocol/api-schemas/threads.js";
import type { TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type { Graph as WorkflowGraph } from "@nodetool-ai/protocol/api-schemas/workflows.js";
import {
  HostError,
  isHostError,
  assetPut,
  assetQuery,
  assetUpdateMeta,
  assertHostNotCancelled,
  entityCreate,
  entityPatch,
  entityQuery,
  imageDocumentCreate,
  imageDocumentPatch,
  imageDocumentQuery,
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
  parseHostId,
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
  unservedWatch,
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
  type HostErrorCode,
  type HostFileRoot,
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
} from "@nodetool-ai/runtime-core";
import type { NodetoolClient } from "./client.js";

export interface CreateServerHostOptions {
  /** Optional abort signal checked before and after every Host call. */
  signal?: AbortSignal;
  /** Optional project id for project-scoped creates and listings. */
  projectId?: string;
}

const BACKEND = "server-client" as const;
const ENTITY_ASSET_PAGE_SIZE = 1000;

function entityMimeExt(contentType: string): string {
  switch (contentType) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/bmp":
      return "bmp";
    default:
      return "png";
  }
}

function normEntityName(value: string): string {
  return value.trim().toLowerCase();
}

function trpcCodeToHostCode(code: string | undefined): HostErrorCode | null {
  switch (code) {
    case "NOT_FOUND":
      return "not_found";
    case "CONFLICT":
      return "conflict";
    case "BAD_REQUEST":
      return "invalid";
    case "FORBIDDEN":
    case "UNAUTHORIZED":
      return "not_granted";
    default:
      return null;
  }
}

function isCancellationError(err: Error): boolean {
  return err.name === "AbortError" || err.name === "TimeoutError";
}

function mapServerError(err: Error | TRPCClientError<never>): Error {
  if (isHostError(err)) return err;
  if (isCancellationError(err)) {
    return new HostError("cancelled", err.message, BACKEND);
  }
  if (err instanceof TRPCClientError) {
    if (err.cause instanceof Error && isCancellationError(err.cause)) {
      return new HostError(
        "cancelled",
        err.cause.message || err.message,
        BACKEND
      );
    }
    const trpcCode =
      err.data && isString(err.data.code) ? err.data.code : undefined;
    const mapped = trpcCodeToHostCode(trpcCode);
    if (mapped) {
      return new HostError(mapped, err.message, BACKEND);
    }
  }
  return err;
}

function isTrpcNotFound(err: Error | TRPCClientError<never>): boolean {
  return (
    err instanceof TRPCClientError &&
    Boolean(err.data) &&
    err.data.code === "NOT_FOUND"
  );
}

async function callServer<T>(
  signal: AbortSignal | undefined,
  fn: () => Promise<T>
): Promise<T> {
  return runHostOp(signal, BACKEND, async () => {
    try {
      return await fn();
    } catch (err) {
      if (signal?.aborted) {
        if (isHostError(err) && err.code === "cancelled") {
          throw err;
        }
        const message =
          err instanceof Error && err.message
            ? err.message
            : isString(err) && err.length > 0
              ? err
              : signal.reason instanceof Error && signal.reason.message
                ? signal.reason.message
                : isString(signal.reason) && signal.reason.length > 0
                  ? signal.reason
                  : `Host operation cancelled (${BACKEND})`;
        throw new HostError("cancelled", message, BACKEND);
      }
      if (err instanceof Error) {
        throw mapServerError(err);
      }
      throw err;
    }
  });
}

function toAssetRowFromApi(res: AssetResponse): AssetRow {
  const { get_url, thumb_url, proxy_url, proxy_status, ...rest } = res;
  void get_url;
  void thumb_url;
  void proxy_url;
  void proxy_status;
  return normalizeHostAssetRow(rest, BACKEND);
}

function toProjectRowFromApi(res: ProjectResponse): ProjectRow {
  const { folder, ...rest } = res;
  void folder;
  return normalizeHostProjectRow(rest, BACKEND);
}

type ApiWorkflowResponse = Awaited<
  ReturnType<NodetoolClient["trpc"]["workflows"]["get"]["query"]>
>;

function toWorkflowRowFromApi(res: ApiWorkflowResponse): WorkflowRow {
  return normalizeHostWorkflowRow(
    {
      ...res,
      input_schema: res.input_schema ?? null,
      output_schema: res.output_schema ?? null,
      required_providers: res.required_providers ?? null,
      required_models: res.required_models ?? null
    },
    BACKEND
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function entityRowFromAsset(
  asset: AssetResponse,
  fallbackProjectId: string
): EntityRow | null {
  const marker = readEntityMarker(asset.metadata);
  if (!marker) return null;

  const { reference_asset_id: swapped, thumbnail, ...fields } = marker;
  const ext = entityMimeExt(asset.content_type);
  const referenceImage =
    swapped && swapped !== asset.id
      ? { type: "image" as const, asset_id: swapped, uri: `asset://${swapped}` }
      : thumbnail
        ? { type: "image" as const, uri: thumbnail }
        : {
            type: "image" as const,
            asset_id: asset.id,
            uri: `asset://${asset.id}.${ext}`
          };
  const candidate: EntityRow = {
    ...fields,
    type: "entity",
    id: asset.id,
    project_id: asset.project_id ?? fallbackProjectId,
    reference_images: [referenceImage]
  };
  if (asset.created_at) {
    candidate.created_at = asset.created_at;
  }
  if (asset.updated_at) {
    candidate.updated_at = asset.updated_at;
  }
  return normalizeHostEntityRow(candidate, BACKEND);
}

function resolveServerUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const suffix = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${baseUrl}${suffix}`;
}

function isSameOriginUrl(baseUrl: string, targetUrl: string): boolean {
  try {
    const base = new URL(baseUrl);
    const target = new URL(targetUrl, base);
    return target.origin === base.origin;
  } catch {
    return (
      targetUrl.startsWith("/") &&
      !targetUrl.startsWith("//") &&
      !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)
    );
  }
}

function authHeaders(client: NodetoolClient): Record<string, string> {
  return client.authToken
    ? { Authorization: `Bearer ${client.authToken}` }
    : {};
}

function authHeadersForUrl(
  client: NodetoolClient,
  targetUrl: string
): Record<string, string> {
  return isSameOriginUrl(client.baseUrl, targetUrl) ? authHeaders(client) : {};
}

interface AssetListCallInput {
  parent_id?: string;
  project_id?: string;
  content_type?: string;
  workflow_id?: string;
  job_id?: string;
  page_size?: number;
  cursor?: string;
}

interface StoryboardListCallInput {
  projectId?: string;
  recastOf?: { templateId: string; recastKey: string };
}

interface StoryboardCreateCallInput {
  id?: string;
  name: string;
  projectId?: string;
  document?: StoryboardDocumentSchema;
}

interface StoryboardUpdateCallInput {
  id: string;
  name?: string;
  document?: StoryboardDocumentSchema;
  timelineId?: string | null;
  baseUpdatedAt?: string;
}

interface ScriptListCallInput {
  projectId?: string;
  timelineId?: string;
}

interface ScriptCreateCallInput {
  id?: string;
  name: string;
  projectId?: string;
  document?: ScriptDocumentSchema;
}

interface ScriptUpdateCallInput {
  id: string;
  name?: string;
  document?: ScriptDocumentSchema;
  timelineId?: string | null;
  storyboardId?: string | null;
  baseUpdatedAt?: string;
}

interface ProjectScopedListInput {
  projectId?: string;
}

interface TimelineCreateCallInput {
  id?: string;
  name: string;
  projectId: string;
  fps?: number;
  width?: number;
  height?: number;
  templateId?: string;
  document?: TimelineDocument;
}

interface TimelineUpdateCallInput {
  id: string;
  name?: string;
  fps?: number;
  width?: number;
  height?: number;
  durationMs?: number;
  document?: TimelineDocument;
  baseUpdatedAt?: string;
}

interface ImageDocumentCreateCallInput {
  id?: string;
  name: string;
  projectId: string;
  width?: number;
  height?: number;
  backgroundColor?: string;
  document?: ImageDocumentData;
}

interface ImageDocumentUpdateCallInput {
  id: string;
  name?: string;
  width?: number;
  height?: number;
  backgroundColor?: string;
  document?: ImageDocumentData;
  thumbnailAssetId?: string | null;
  baseUpdatedAt?: string;
}

interface AssetCreateUploadCallInput {
  name: string;
  content_type: string;
  size: number;
  parent_id?: string;
  node_id?: string | null;
  metadata?: AssetPut["metadata"];
  project_id?: string;
}

interface AssetMultipartJsonMeta {
  name: string;
  content_type: string;
  parent_id?: string;
  node_id?: string | null;
  metadata?: AssetPut["metadata"];
  project_id?: string;
}

interface AssetUpdateBytesCallInput {
  id: string;
  name?: string;
  content_type?: string;
  data: string;
  data_encoding: "base64";
}

interface WorkflowListCallInput {
  limit?: number;
  run_mode?: string;
  tag?: string;
  project_id?: string;
  cursor?: string;
}

interface WorkflowCreateCallInput {
  name: string;
  project_id?: string;
  tool_name?: string | null;
  package_name?: string | null;
  path?: string | null;
  tags?: string[] | null;
  description?: string | null;
  thumbnail?: string | null;
  thumbnail_url?: string | null;
  access?: string;
  graph: WorkflowGraph;
  settings?: WorkflowCreate["settings"];
  run_mode?: string | null;
  workspace_id?: string | null;
  html_app?: string | null;
  app_doc?: WorkflowCreate["app_doc"];
}

interface WorkflowUpdateCallInput extends WorkflowCreateCallInput {
  id: string;
  expected_updated_at?: string;
}

interface JobListCallInput {
  limit?: number;
  workflow_id?: string;
  project_id?: string;
  include_outputs?: boolean;
  start_key?: string;
}

interface ThreadListCallInput {
  limit?: number;
  cursor?: string;
  reverse?: boolean;
  workflow_id?: string;
  project_id?: string;
}

interface ThreadCreateCallInput {
  title?: string;
  workflow_id?: string | null;
  project_id?: string;
  kind?: ThreadKind;
}

interface MessageListCallInput {
  thread_id: string;
  limit?: number;
  cursor?: string;
  reverse?: boolean;
}

interface MessageCreateCallInput {
  thread_id: string;
  workflow_id?: string | null;
  role: string;
  name?: string | null;
  content: MessageCreate["content"];
  tool_call_id?: string | null;
  tool_calls?: MessageCreate["tool_calls"];
}

interface ProjectCreateCallInput {
  id?: string;
  name: string;
  kind?: string;
}

interface ProjectUpdateCallInput {
  id: string;
  name?: string;
  kind?: string;
}

function settingValueToString(
  item: Pick<Partial<SettingWithValue>, "value">
): string | null {
  if (item.value === null || item.value === undefined) return null;
  return isString(item.value) ? item.value : String(item.value);
}

/**
 * Serve {@link Host} from a NodeTool server over an existing
 * {@link NodetoolClient}. Works for local desktop, self-hosted, and cloud
 * servers without changing caller code.
 */
export function createServerHost(
  client: NodetoolClient,
  options: CreateServerHostOptions = {}
): Host {
  const signal = options.signal;
  const projectId = options.projectId;
  const defaultProjectId = projectId ?? "default";

  const listNonSecretSettings = async (): Promise<SettingRow[]> => {
    const res = await client.trpc.settings.list.query();
    const out: SettingRow[] = [];
    for (const item of res.settings) {
      if (item.is_secret) continue;
      out.push(
        normalizeHostSettingRow(
          {
            key: item.env_var,
            value: settingValueToString(item),
            description: item.description,
            updated_at: null
          },
          BACKEND
        )
      );
    }
    return out;
  };

  return {
    backend: BACKEND,
    io: {
      files(root: HostFileRoot): never {
        assertHostNotCancelled(signal, BACKEND);
        throw notGrantedError(`io.files("${root}")`, BACKEND);
      },
      async fetch(): Promise<never> {
        assertHostNotCancelled(signal, BACKEND);
        throw notGrantedError("io.fetch", BACKEND);
      },
      async exec(): Promise<never> {
        assertHostNotCancelled(signal, BACKEND);
        throw notGrantedError("io.exec", BACKEND);
      }
    },
    db: {
      assets: {
        async get(id: string): Promise<AssetRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.assets.get.query({ id: validId });
              return toAssetRowFromApi(res);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: AssetQuery,
          cursor?: string | null
        ): Promise<Page<AssetRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(assetQuery, query, BACKEND)
                : {};
            const input: AssetListCallInput = {};
            if (parsed.parent_id !== undefined) {
              input.parent_id = parsed.parent_id;
            }
            if (parsed.content_type !== undefined) {
              input.content_type = parsed.content_type;
            }
            if (parsed.workflow_id !== undefined) {
              input.workflow_id = parsed.workflow_id;
            }
            if (parsed.job_id !== undefined) {
              input.job_id = parsed.job_id;
            }
            if (parsed.page_size !== undefined) {
              input.page_size = parsed.page_size;
            }
            if (cursor) {
              input.cursor = cursor;
            }
            const res = await client.trpc.assets.list.query(input);
            return {
              rows: res.assets.map(toAssetRowFromApi),
              next: res.next
            };
          });
        },
        watch(): AsyncIterable<CollectionChange<AssetRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.assets.watch", BACKEND);
        }
      },
      workflows: {
        async get(id: string): Promise<WorkflowRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.workflows.get.query({
                id: validId
              });
              return toWorkflowRowFromApi(res);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: WorkflowQuery,
          cursor?: string | null
        ): Promise<Page<WorkflowRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(workflowQuery, query, BACKEND)
                : {};
            const input: WorkflowListCallInput = {
              limit: parsed.limit ?? 50
            };
            if (parsed.run_mode !== undefined) input.run_mode = parsed.run_mode;
            if (parsed.tag !== undefined) input.tag = parsed.tag;
            if (projectId !== undefined) input.project_id = projectId;
            if (cursor) input.cursor = cursor;
            const res = await client.trpc.workflows.list.query(input);
            return {
              rows: res.workflows.map(toWorkflowRowFromApi),
              next: res.next
            };
          });
        },
        async create(input: WorkflowCreate): Promise<WorkflowRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(workflowCreate, input, BACKEND);
            const basePayload: WorkflowCreateCallInput = {
              name: parsed.name,
              graph: parsed.graph ?? { nodes: [], edges: [] }
            };
            if (projectId !== undefined) basePayload.project_id = projectId;
            if (parsed.tool_name !== undefined) {
              basePayload.tool_name = parsed.tool_name;
            }
            if (parsed.package_name !== undefined) {
              basePayload.package_name = parsed.package_name;
            }
            if (parsed.path !== undefined) basePayload.path = parsed.path;
            if (parsed.tags !== undefined) basePayload.tags = parsed.tags;
            if (parsed.description !== undefined) {
              basePayload.description = parsed.description;
            }
            if (parsed.thumbnail !== undefined) {
              basePayload.thumbnail = parsed.thumbnail;
            }
            if (parsed.thumbnail_url !== undefined) {
              basePayload.thumbnail_url = parsed.thumbnail_url;
            }
            if (parsed.access !== undefined) basePayload.access = parsed.access;
            if (parsed.settings !== undefined) {
              basePayload.settings = parsed.settings;
            }
            if (parsed.run_mode !== undefined) {
              basePayload.run_mode = parsed.run_mode;
            }
            if (parsed.workspace_id !== undefined) {
              basePayload.workspace_id = parsed.workspace_id;
            }
            if (parsed.html_app !== undefined) {
              basePayload.html_app = parsed.html_app;
            }
            if (parsed.app_doc !== undefined) {
              basePayload.app_doc = parsed.app_doc;
            }
            if (parsed.id !== undefined) {
              try {
                const existing = await client.trpc.workflows.get.query({
                  id: parsed.id
                });
                return toWorkflowRowFromApi(existing);
              } catch (err) {
                if (!(err instanceof Error && isTrpcNotFound(err))) {
                  throw err;
                }
              }
              const created = await client.trpc.workflows.update.mutate({
                id: parsed.id,
                ...basePayload
              });
              return toWorkflowRowFromApi(created);
            }
            const created = await client.trpc.workflows.create.mutate(
              basePayload
            );
            return toWorkflowRowFromApi(created);
          });
        },
        async update(id: string, patch: WorkflowPatch): Promise<WorkflowRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(workflowPatch, patch, BACKEND);
            const existing = await client.trpc.workflows.get.query({
              id: validId
            });
            const payload: WorkflowUpdateCallInput = {
              id: validId,
              name: parsed.name ?? existing.name,
              graph: parsed.graph ?? existing.graph ?? { nodes: [], edges: [] },
              tool_name:
                parsed.tool_name !== undefined
                  ? parsed.tool_name
                  : existing.tool_name,
              package_name:
                parsed.package_name !== undefined
                  ? parsed.package_name
                  : existing.package_name,
              path: parsed.path !== undefined ? parsed.path : existing.path,
              tags:
                parsed.tags !== undefined ? parsed.tags : (existing.tags ?? []),
              description:
                parsed.description !== undefined
                  ? parsed.description
                  : (existing.description ?? ""),
              thumbnail:
                parsed.thumbnail !== undefined
                  ? parsed.thumbnail
                  : existing.thumbnail,
              thumbnail_url:
                parsed.thumbnail_url !== undefined
                  ? parsed.thumbnail_url
                  : existing.thumbnail_url,
              access: parsed.access ?? existing.access,
              settings:
                parsed.settings !== undefined
                  ? parsed.settings
                  : existing.settings,
              run_mode:
                parsed.run_mode !== undefined
                  ? parsed.run_mode
                  : existing.run_mode,
              workspace_id:
                parsed.workspace_id !== undefined
                  ? parsed.workspace_id
                  : existing.workspace_id,
              html_app:
                parsed.html_app !== undefined
                  ? parsed.html_app
                  : existing.html_app,
              app_doc:
                parsed.app_doc !== undefined ? parsed.app_doc : existing.app_doc
            };
            if (parsed.baseUpdatedAt !== undefined) {
              payload.expected_updated_at = parsed.baseUpdatedAt;
            } else if (existing.updated_at) {
              payload.expected_updated_at = existing.updated_at;
            }
            const updated = await client.trpc.workflows.update.mutate(payload);
            return toWorkflowRowFromApi(updated);
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            await client.trpc.workflows.delete.mutate({ id: validId });
          });
        },
        watch(): AsyncIterable<CollectionChange<WorkflowRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.workflows.watch", BACKEND);
        }
      },
      jobs: {
        async get(id: string): Promise<JobRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.jobs.get.query({ id: validId });
              return normalizeHostJobRow(res, BACKEND);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: JobQuery,
          cursor?: string | null
        ): Promise<Page<JobRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(jobQuery, query, BACKEND)
                : {};
            if (parsed.status !== undefined) {
              const matched: JobRow[] = [];
              let pageCursor: string | undefined;
              for (;;) {
                const listArgs: JobListCallInput = {
                  limit: 500,
                  include_outputs: parsed.include_outputs ?? false
                };
                if (parsed.workflow_id !== undefined) {
                  listArgs.workflow_id = parsed.workflow_id;
                }
                if (projectId !== undefined) listArgs.project_id = projectId;
                if (pageCursor !== undefined) listArgs.start_key = pageCursor;
                const res = await client.trpc.jobs.list.query(listArgs);
                for (const job of res.jobs) {
                  if (job.status === parsed.status) {
                    matched.push(normalizeHostJobRow(job, BACKEND));
                  }
                }
                if (!res.next_start_key) break;
                pageCursor = res.next_start_key;
              }
              return paginateHostRows(
                matched,
                (row) => row.id,
                parsed.limit ?? 50,
                cursor,
                BACKEND
              );
            }
            const listArgs: JobListCallInput = {
              limit: parsed.limit ?? 50,
              include_outputs: parsed.include_outputs ?? false
            };
            if (parsed.workflow_id !== undefined) {
              listArgs.workflow_id = parsed.workflow_id;
            }
            if (projectId !== undefined) listArgs.project_id = projectId;
            if (cursor) listArgs.start_key = cursor;
            const res = await client.trpc.jobs.list.query(listArgs);
            return {
              rows: res.jobs.map((job) => normalizeHostJobRow(job, BACKEND)),
              next: res.next_start_key
            };
          });
        },
        watch(): AsyncIterable<CollectionChange<JobRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.jobs.watch", BACKEND);
        }
      },
      threads: {
        async get(id: string): Promise<ThreadRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.threads.get.query({ id: validId });
              return normalizeHostThreadRow(res, BACKEND);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: ThreadQuery,
          cursor?: string | null
        ): Promise<Page<ThreadRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(threadQuery, query, BACKEND)
                : {};
            const input: ThreadListCallInput = {
              limit: parsed.limit ?? 50
            };
            if (parsed.reverse !== undefined) input.reverse = parsed.reverse;
            if (parsed.workflow_id !== undefined) {
              input.workflow_id = parsed.workflow_id;
            }
            if (projectId !== undefined) input.project_id = projectId;
            if (cursor) input.cursor = cursor;
            const res = await client.trpc.threads.list.query(input);
            return {
              rows: res.threads.map((row) =>
                normalizeHostThreadRow(row, BACKEND)
              ),
              next: res.next
            };
          });
        },
        async create(input: ThreadCreate): Promise<ThreadRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(threadCreate, input, BACKEND);
            const payload: ThreadCreateCallInput = {};
            if (parsed.title !== undefined) payload.title = parsed.title;
            if (parsed.workflow_id !== undefined) {
              payload.workflow_id = parsed.workflow_id;
            }
            if (parsed.kind !== undefined) payload.kind = parsed.kind;
            if (projectId !== undefined) payload.project_id = projectId;
            const created = await client.trpc.threads.create.mutate(payload);
            return normalizeHostThreadRow(created, BACKEND);
          });
        },
        async update(id: string, patch: ThreadPatch): Promise<ThreadRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(threadPatch, patch, BACKEND);
            if (parsed.title === undefined) {
              throw new HostError(
                "invalid",
                "At least one field must be provided",
                BACKEND
              );
            }
            const updated = await client.trpc.threads.update.mutate({
              id: validId,
              title: parsed.title
            });
            return normalizeHostThreadRow(updated, BACKEND);
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            await client.trpc.threads.delete.mutate({ id: validId });
          });
        },
        watch(): AsyncIterable<CollectionChange<ThreadRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.threads.watch", BACKEND);
        }
      },
      messages: {
        async get(id: string): Promise<MessageRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.messages.get.query({ id: validId });
              return normalizeHostMessageRow(res, BACKEND);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: MessageQuery,
          cursor?: string | null
        ): Promise<Page<MessageRow>> {
          return callServer(signal, async () => {
            if (!query) {
              throw new HostError(
                "invalid",
                "thread_id is required to list messages",
                BACKEND
              );
            }
            const parsed = parseHostSchema(messageQuery, query, BACKEND);
            const input: MessageListCallInput = {
              thread_id: parsed.thread_id,
              limit: parsed.limit ?? 100
            };
            if (parsed.reverse !== undefined) input.reverse = parsed.reverse;
            if (cursor) input.cursor = cursor;
            const res = await client.trpc.messages.list.query(input);
            return {
              rows: res.messages.map((row) =>
                normalizeHostMessageRow(row, BACKEND)
              ),
              next: res.next
            };
          });
        },
        async create(input: MessageCreate): Promise<MessageRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(messageCreate, input, BACKEND);
            const payload: MessageCreateCallInput = {
              thread_id: parsed.thread_id,
              role: parsed.role,
              content: parsed.content
            };
            if (parsed.workflow_id !== undefined) {
              payload.workflow_id = parsed.workflow_id;
            }
            if (parsed.name !== undefined) payload.name = parsed.name;
            if (parsed.tool_call_id !== undefined) {
              payload.tool_call_id = parsed.tool_call_id;
            }
            if (parsed.tool_calls !== undefined) {
              payload.tool_calls = parsed.tool_calls;
            }
            const created = await client.trpc.messages.create.mutate(payload);
            return normalizeHostMessageRow(created, BACKEND);
          });
        },
        watch(): AsyncIterable<CollectionChange<MessageRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.messages.watch", BACKEND);
        }
      },
      storyboards: {
        async get(id: string): Promise<StoryboardRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.storyboards.get.query({
                id: validId
              });
              return normalizeHostStoryboardRow(res, BACKEND);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: StoryboardQuery,
          cursor?: string | null
        ): Promise<Page<StoryboardRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(storyboardQuery, query, BACKEND)
                : {};
            const listArgs: StoryboardListCallInput = {};
            if (projectId !== undefined) listArgs.projectId = projectId;
            if (parsed.recastOf !== undefined) {
              listArgs.recastOf = parsed.recastOf;
            }
            const summaries =
              await client.trpc.storyboards.list.query(listArgs);
            const page = paginateHostRows(
              summaries,
              (item) => item.id,
              parsed.limit ?? 50,
              cursor,
              BACKEND
            );
            const hydrated = await Promise.all(
              page.rows.map((item) =>
                client.trpc.storyboards.get.query({ id: item.id })
              )
            );
            return {
              rows: hydrated.map((row) =>
                normalizeHostStoryboardRow(row, BACKEND)
              ),
              next: page.next
            };
          });
        },
        async create(input: StoryboardCreate): Promise<StoryboardRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(storyboardCreate, input, BACKEND);
            const payload: StoryboardCreateCallInput = { name: parsed.name };
            if (parsed.id !== undefined) payload.id = parsed.id;
            if (projectId !== undefined) payload.projectId = projectId;
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            const created = await client.trpc.storyboards.create.mutate(
              payload
            );
            return normalizeHostStoryboardRow(created, BACKEND);
          });
        },
        async update(
          id: string,
          patch: StoryboardPatch
        ): Promise<StoryboardRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(storyboardPatch, patch, BACKEND);
            const payload: StoryboardUpdateCallInput = { id: validId };
            if (parsed.name !== undefined) payload.name = parsed.name;
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            if (parsed.timelineId !== undefined) {
              payload.timelineId = parsed.timelineId;
            }
            if (parsed.baseUpdatedAt !== undefined) {
              payload.baseUpdatedAt = parsed.baseUpdatedAt;
            }
            const updated = await client.trpc.storyboards.update.mutate(
              payload
            );
            return normalizeHostStoryboardRow(updated, BACKEND);
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            await client.trpc.storyboards.delete.mutate({ id: validId });
          });
        },
        watch(): AsyncIterable<CollectionChange<StoryboardRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.storyboards.watch", BACKEND);
        }
      },
      scripts: {
        async get(id: string): Promise<ScriptRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.scripts.get.query({ id: validId });
              return normalizeHostScriptRow(res, BACKEND);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: ScriptQuery,
          cursor?: string | null
        ): Promise<Page<ScriptRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(scriptQuery, query, BACKEND)
                : {};
            const listArgs: ScriptListCallInput = {};
            if (projectId !== undefined) listArgs.projectId = projectId;
            if (parsed.timelineId !== undefined) {
              listArgs.timelineId = parsed.timelineId;
            }
            const summaries = await client.trpc.scripts.list.query(listArgs);
            const page = paginateHostRows(
              summaries,
              (item) => item.id,
              parsed.limit ?? 50,
              cursor,
              BACKEND
            );
            const hydrated = await Promise.all(
              page.rows.map((item) =>
                client.trpc.scripts.get.query({ id: item.id })
              )
            );
            return {
              rows: hydrated.map((row) => normalizeHostScriptRow(row, BACKEND)),
              next: page.next
            };
          });
        },
        async create(input: ScriptCreate): Promise<ScriptRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(scriptCreate, input, BACKEND);
            const payload: ScriptCreateCallInput = { name: parsed.name };
            if (parsed.id !== undefined) payload.id = parsed.id;
            if (projectId !== undefined) payload.projectId = projectId;
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            const created = await client.trpc.scripts.create.mutate(payload);
            return normalizeHostScriptRow(created, BACKEND);
          });
        },
        async update(id: string, patch: ScriptPatch): Promise<ScriptRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(scriptPatch, patch, BACKEND);
            const payload: ScriptUpdateCallInput = { id: validId };
            if (parsed.name !== undefined) payload.name = parsed.name;
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            if (parsed.timelineId !== undefined) {
              payload.timelineId = parsed.timelineId;
            }
            if (parsed.storyboardId !== undefined) {
              payload.storyboardId = parsed.storyboardId;
            }
            if (parsed.baseUpdatedAt !== undefined) {
              payload.baseUpdatedAt = parsed.baseUpdatedAt;
            }
            const updated = await client.trpc.scripts.update.mutate(payload);
            return normalizeHostScriptRow(updated, BACKEND);
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            await client.trpc.scripts.delete.mutate({ id: validId });
          });
        },
        watch(): AsyncIterable<CollectionChange<ScriptRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.scripts.watch", BACKEND);
        }
      },
      timelineSequences: {
        async get(id: string): Promise<TimelineSequenceRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.timeline.get.query({ id: validId });
              return normalizeHostTimelineSequenceRow(res, BACKEND);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: TimelineSequenceQuery,
          cursor?: string | null
        ): Promise<Page<TimelineSequenceRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(timelineSequenceQuery, query, BACKEND)
                : {};
            const listArgs: ProjectScopedListInput = {};
            if (projectId !== undefined) listArgs.projectId = projectId;
            const summaries = await client.trpc.timeline.list.query(listArgs);
            const page = paginateHostRows(
              summaries,
              (item) => item.id,
              parsed.limit ?? 50,
              cursor,
              BACKEND
            );
            const hydrated = await Promise.all(
              page.rows.map((item) =>
                client.trpc.timeline.get.query({ id: item.id })
              )
            );
            return {
              rows: hydrated.map((row) =>
                normalizeHostTimelineSequenceRow(row, BACKEND)
              ),
              next: page.next
            };
          });
        },
        async create(
          input: TimelineSequenceCreate
        ): Promise<TimelineSequenceRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(
              timelineSequenceCreate,
              input,
              BACKEND
            );
            const payload: TimelineCreateCallInput = {
              name: parsed.name,
              projectId: defaultProjectId,
              fps: parsed.fps,
              width: parsed.width,
              height: parsed.height
            };
            if (parsed.id !== undefined) payload.id = parsed.id;
            if (parsed.templateId !== undefined) {
              payload.templateId = parsed.templateId;
            }
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            const created = await client.trpc.timeline.create.mutate(payload);
            return normalizeHostTimelineSequenceRow(created, BACKEND);
          });
        },
        async update(
          id: string,
          patch: TimelineSequencePatch
        ): Promise<TimelineSequenceRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(
              timelineSequencePatch,
              patch,
              BACKEND
            );
            const payload: TimelineUpdateCallInput = { id: validId };
            if (parsed.name !== undefined) payload.name = parsed.name;
            if (parsed.fps !== undefined) payload.fps = parsed.fps;
            if (parsed.width !== undefined) payload.width = parsed.width;
            if (parsed.height !== undefined) payload.height = parsed.height;
            if (parsed.durationMs !== undefined) {
              payload.durationMs = parsed.durationMs;
            } else if (parsed.document !== undefined) {
              payload.durationMs = timelineClipsDurationMs(
                parsed.document.clips
              );
            }
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            if (parsed.baseUpdatedAt !== undefined) {
              payload.baseUpdatedAt = parsed.baseUpdatedAt;
            }
            const updated = await client.trpc.timeline.update.mutate(payload);
            return normalizeHostTimelineSequenceRow(updated, BACKEND);
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            await client.trpc.timeline.delete.mutate({ id: validId });
          });
        },
        watch(): AsyncIterable<CollectionChange<TimelineSequenceRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.timelineSequences.watch", BACKEND);
        }
      },
      imageDocuments: {
        async get(id: string): Promise<ImageDocumentRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const res = await client.trpc.sketch.get.query({ id: validId });
              return normalizeHostImageDocumentRow(res, BACKEND);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: ImageDocumentQuery,
          cursor?: string | null
        ): Promise<Page<ImageDocumentRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(imageDocumentQuery, query, BACKEND)
                : {};
            const listArgs: ProjectScopedListInput = {};
            if (projectId !== undefined) listArgs.projectId = projectId;
            const summaries = await client.trpc.sketch.list.query(listArgs);
            const page = paginateHostRows(
              summaries,
              (item) => item.id,
              parsed.limit ?? 50,
              cursor,
              BACKEND
            );
            const hydrated = await Promise.all(
              page.rows.map((item) =>
                client.trpc.sketch.get.query({ id: item.id })
              )
            );
            return {
              rows: hydrated.map((row) =>
                normalizeHostImageDocumentRow(row, BACKEND)
              ),
              next: page.next
            };
          });
        },
        async create(input: ImageDocumentCreate): Promise<ImageDocumentRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(imageDocumentCreate, input, BACKEND);
            const payload: ImageDocumentCreateCallInput = {
              name: parsed.name,
              projectId: defaultProjectId,
              width: parsed.width,
              height: parsed.height,
              backgroundColor: parsed.backgroundColor
            };
            if (parsed.id !== undefined) payload.id = parsed.id;
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            const created = await client.trpc.sketch.create.mutate(payload);
            return normalizeHostImageDocumentRow(created, BACKEND);
          });
        },
        async update(
          id: string,
          patch: ImageDocumentPatch
        ): Promise<ImageDocumentRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(imageDocumentPatch, patch, BACKEND);
            const payload: ImageDocumentUpdateCallInput = { id: validId };
            if (parsed.name !== undefined) payload.name = parsed.name;
            if (parsed.width !== undefined) payload.width = parsed.width;
            if (parsed.height !== undefined) payload.height = parsed.height;
            if (parsed.backgroundColor !== undefined) {
              payload.backgroundColor = parsed.backgroundColor;
            }
            if (parsed.document !== undefined) {
              payload.document = parsed.document;
            }
            if (parsed.thumbnailAssetId !== undefined) {
              payload.thumbnailAssetId = parsed.thumbnailAssetId;
            }
            if (parsed.baseUpdatedAt !== undefined) {
              payload.baseUpdatedAt = parsed.baseUpdatedAt;
            }
            const updated = await client.trpc.sketch.update.mutate(payload);
            return normalizeHostImageDocumentRow(updated, BACKEND);
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            await client.trpc.sketch.delete.mutate({ id: validId });
          });
        },
        watch(): AsyncIterable<CollectionChange<ImageDocumentRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.imageDocuments.watch", BACKEND);
        }
      },
      entities: {
        async get(id: string): Promise<EntityRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const asset = await client.trpc.assets.get.query({ id: validId });
              return entityRowFromAsset(asset, defaultProjectId);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: EntityQuery,
          cursor?: string | null
        ): Promise<Page<EntityRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(entityQuery, query, BACKEND)
                : {};
            const listInput: AssetListCallInput = {
              content_type: "image",
              page_size: ENTITY_ASSET_PAGE_SIZE
            };
            if (projectId !== undefined) {
              listInput.project_id = projectId;
            }
            const res = await client.trpc.assets.list.query(listInput);
            const wantedName = parsed.nameContains
              ? normEntityName(parsed.nameContains)
              : "";
            const rows: EntityRow[] = [];
            for (const asset of res.assets) {
              const row = entityRowFromAsset(asset, defaultProjectId);
              if (!row) continue;
              if (parsed.kind && row.kind !== parsed.kind) continue;
              if (wantedName && !normEntityName(row.name).includes(wantedName)) {
                continue;
              }
              if (parsed.tags && parsed.tags.length > 0) {
                const own = row.tags ?? [];
                if (!parsed.tags.every((tag) => own.includes(tag))) {
                  continue;
                }
              }
              rows.push(row);
            }
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              BACKEND
            );
          });
        },
        async create(input: EntityCreate): Promise<EntityRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(entityCreate, input, BACKEND);
            const imageAsset = await client.trpc.assets.get.query({
              id: parsed.imageAssetId
            });
            if (!imageAsset.content_type.startsWith("image/")) {
              throw new HostError(
                "invalid",
                `${imageAsset.name || imageAsset.id} is a ${imageAsset.content_type} asset; entities are image assets`,
                BACKEND
              );
            }

            const targetProjectId =
              projectId ?? imageAsset.project_id ?? "default";
            const existingList = await client.trpc.assets.list.query({
              content_type: "image",
              project_id: targetProjectId,
              page_size: ENTITY_ASSET_PAGE_SIZE
            });
            const sourceKey = parsed.source?.key?.trim();
            let targetAsset: AssetResponse = imageAsset;
            const markers = existingList.assets.map(
              (asset) => [asset, readEntityMarker(asset.metadata)] as const
            );
            const bySource = sourceKey
              ? markers.find(([, marker]) => marker?.source?.key === sourceKey)
              : undefined;
            const byName = !bySource
              ? markers.find(
                  ([, marker]) =>
                    Boolean(marker) &&
                    marker?.kind === parsed.kind &&
                    normEntityName(marker.name) ===
                      normEntityName(parsed.name) &&
                    (!sourceKey || !marker.source?.key?.trim())
                )
              : undefined;
            if (bySource) {
              targetAsset = bySource[0];
            } else if (byName) {
              targetAsset = byName[0];
            }

            const rawExisting = targetAsset.metadata?.[ENTITY_METADATA_KEY];
            // SAFETY: a stored marker is a JSON object whose keys follow
            // EntityMarker. Unknown keys are preserved while kind, name, and
            // descriptor are overwritten below.
            const nextMarker = (
              isRecord(rawExisting) ? { ...rawExisting } : {}
            ) as Partial<EntityMarker>;
            nextMarker.kind = parsed.kind;
            nextMarker.name = parsed.name;
            nextMarker.descriptor = parsed.descriptor;
            if (parsed.description !== undefined) {
              nextMarker.description = parsed.description;
            }
            if (parsed.tags !== undefined) {
              nextMarker.tags = [...parsed.tags];
            }
            if (parsed.voiceId !== undefined) {
              if (parsed.voiceId === null) {
                delete nextMarker.voice_id;
              } else {
                nextMarker.voice_id = parsed.voiceId;
              }
            }
            if (parsed.source !== undefined) {
              nextMarker.source = { ...parsed.source };
            }
            if (imageAsset.id !== targetAsset.id) {
              nextMarker.reference_asset_id = imageAsset.id;
            } else {
              delete nextMarker.reference_asset_id;
            }

            const updated = await client.trpc.assets.update.mutate({
              id: targetAsset.id,
              metadata: {
                ...(targetAsset.metadata ?? {}),
                [ENTITY_METADATA_KEY]: nextMarker
              }
            });
            let resolvedAsset = updated;
            if (
              projectId !== undefined &&
              updated.project_id !== projectId
            ) {
              await client.trpc.projects.assignDocument.mutate({
                projectId,
                type: "entity",
                ref: targetAsset.id
              });
              resolvedAsset = { ...updated, project_id: projectId };
            }
            const entity = entityRowFromAsset(resolvedAsset, defaultProjectId);
            if (!entity) {
              throw new HostError(
                "invalid",
                `Entity marker on asset ${targetAsset.id} was not readable`,
                BACKEND
              );
            }
            return entity;
          });
        },
        async update(id: string, patch: EntityPatch): Promise<EntityRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(entityPatch, patch, BACKEND);
            const asset = await client.trpc.assets.get.query({ id: validId });
            const existingMarker = readEntityMarker(asset.metadata);
            if (!existingMarker) {
              throw new HostError(
                "not_found",
                `Entity not found: ${validId}`,
                BACKEND
              );
            }

            let nextImageAssetId =
              existingMarker.reference_asset_id ?? asset.id;
            if (parsed.imageAssetId !== undefined) {
              const imgAsset = await client.trpc.assets.get.query({
                id: parsed.imageAssetId
              });
              if (!imgAsset.content_type.startsWith("image/")) {
                throw new HostError(
                  "invalid",
                  `${imgAsset.name || imgAsset.id} is a ${imgAsset.content_type} asset; entities are image assets`,
                  BACKEND
                );
              }
              nextImageAssetId = imgAsset.id;
            }

            const rawExisting = asset.metadata?.[ENTITY_METADATA_KEY];
            // SAFETY: a stored marker is a JSON object whose keys follow
            // EntityMarker. Unknown keys are preserved while patched fields
            // overwrite them below.
            const nextMarker = (
              isRecord(rawExisting) ? { ...rawExisting } : {}
            ) as Partial<EntityMarker>;
            nextMarker.kind = parsed.kind ?? existingMarker.kind;
            nextMarker.name = parsed.name ?? existingMarker.name;
            nextMarker.descriptor =
              parsed.descriptor ?? existingMarker.descriptor;
            if (parsed.description !== undefined) {
              nextMarker.description = parsed.description;
            }
            if (parsed.tags !== undefined) {
              nextMarker.tags = [...parsed.tags];
            }
            if (parsed.voiceId !== undefined) {
              if (parsed.voiceId === null) {
                delete nextMarker.voice_id;
              } else {
                nextMarker.voice_id = parsed.voiceId;
              }
            }
            if (parsed.source !== undefined) {
              nextMarker.source = { ...parsed.source };
            }
            if (nextImageAssetId !== asset.id) {
              nextMarker.reference_asset_id = nextImageAssetId;
            } else {
              delete nextMarker.reference_asset_id;
            }

            const updated = await client.trpc.assets.update.mutate({
              id: asset.id,
              metadata: {
                ...(asset.metadata ?? {}),
                [ENTITY_METADATA_KEY]: nextMarker
              }
            });
            const entity = entityRowFromAsset(updated, defaultProjectId);
            if (!entity) {
              throw new HostError(
                "invalid",
                `Entity marker on asset ${asset.id} was not readable`,
                BACKEND
              );
            }
            return entity;
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const asset = await client.trpc.assets.get.query({ id: validId });
            if (!readEntityMarker(asset.metadata)) {
              throw new HostError(
                "not_found",
                `Entity not found: ${validId}`,
                BACKEND
              );
            }
            const { [ENTITY_METADATA_KEY]: removedMarker, ...nextMetadata } =
              asset.metadata ?? {};
            void removedMarker;
            await client.trpc.assets.update.mutate({
              id: asset.id,
              metadata: nextMetadata
            });
          });
        },
        watch(): AsyncIterable<CollectionChange<EntityRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.entities.watch", BACKEND);
        }
      },
      projects: {
        async get(id: string): Promise<ProjectRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const detail = await client.trpc.projects.get.query({
                id: validId
              });
              return toProjectRowFromApi(detail.project);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async list(
          query?: ProjectQuery,
          cursor?: string | null
        ): Promise<Page<ProjectRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(projectQuery, query, BACKEND)
                : {};
            const items = parsed.archived
              ? await client.trpc.projects.archived.query({})
              : await client.trpc.projects.list.query({});
            const rows = items.map(toProjectRowFromApi);
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              BACKEND
            );
          });
        },
        async create(input: ProjectCreate): Promise<ProjectRow> {
          return callServer(signal, async () => {
            const parsed = parseHostSchema(projectCreate, input, BACKEND);
            const payload: ProjectCreateCallInput = {
              name: parsed.name
            };
            if (parsed.id !== undefined) payload.id = parsed.id;
            if (parsed.kind !== undefined) payload.kind = parsed.kind;
            const created = await client.trpc.projects.create.mutate(payload);
            return toProjectRowFromApi(created);
          });
        },
        async update(id: string, patch: ProjectPatch): Promise<ProjectRow> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            const parsed = parseHostSchema(projectPatch, patch, BACKEND);
            const payload: ProjectUpdateCallInput = { id: validId };
            if (parsed.name !== undefined) payload.name = parsed.name;
            if (parsed.kind !== undefined) payload.kind = parsed.kind;
            const updated = await client.trpc.projects.update.mutate(payload);
            return toProjectRowFromApi(updated);
          });
        },
        async delete(id: string): Promise<void> {
          await callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            await client.trpc.projects.delete.mutate({ id: validId });
          });
        },
        watch(): AsyncIterable<CollectionChange<ProjectRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.projects.watch", BACKEND);
        }
      },
      settings: {
        async get(id: string): Promise<SettingRow | null> {
          return callServer(signal, async () => {
            const key = parseHostId(id, BACKEND);
            const rows = await listNonSecretSettings();
            return rows.find((row) => row.key === key) ?? null;
          });
        },
        async list(
          query?: SettingQuery,
          cursor?: string | null
        ): Promise<Page<SettingRow>> {
          return callServer(signal, async () => {
            const parsed =
              query !== undefined
                ? parseHostSchema(settingQuery, query, BACKEND)
                : {};
            const wanted = parsed.keys ? new Set(parsed.keys) : null;
            const rows = (await listNonSecretSettings())
              .filter((row) => !wanted || wanted.has(row.key))
              .sort((a, b) => a.key.localeCompare(b.key));
            return paginateHostRows(
              rows,
              (row) => row.key,
              rows.length || 1,
              cursor,
              BACKEND
            );
          });
        },
        watch(): AsyncIterable<CollectionChange<SettingRow>> {
          assertHostNotCancelled(signal, BACKEND);
          return unservedWatch("db.settings.watch", BACKEND);
        }
      }
    },
    storage: {
      assets: {
        async put(bytes: Uint8Array, meta: AssetPut): Promise<AssetRow> {
          return callServer(signal, async () => {
            if (!(bytes instanceof Uint8Array)) {
              throw new HostError(
                "invalid",
                "Asset bytes must be a Uint8Array",
                BACKEND
              );
            }
            const parsed = parseHostSchema(assetPut, meta, BACKEND);
            const createInput: AssetCreateUploadCallInput = {
              name: parsed.name,
              content_type: parsed.contentType,
              size: bytes.byteLength
            };
            if (parsed.parentId) createInput.parent_id = parsed.parentId;
            if (parsed.nodeId !== undefined) createInput.node_id = parsed.nodeId;
            if (parsed.metadata !== undefined) {
              createInput.metadata = parsed.metadata;
            }
            if (projectId !== undefined) createInput.project_id = projectId;

            const uploadResult =
              await client.trpc.assets.createUpload.mutate(createInput);
            if (uploadResult.upload) {
              const target = uploadResult.upload;
              const uploadCopy = new Uint8Array(bytes.byteLength);
              uploadCopy.set(bytes);
              const uploadRes = await client.fetch(
                resolveServerUrl(client.baseUrl, target.url),
                {
                  method: target.method,
                  headers: target.headers,
                  body: uploadCopy,
                  signal
                }
              );
              if (!uploadRes.ok) {
                throw new Error(
                  `Asset upload target rejected with HTTP ${uploadRes.status}`
                );
              }
              const finalized =
                await client.trpc.assets.finalizeUpload.mutate({
                  asset_id: uploadResult.asset_id
                });
              return toAssetRowFromApi(finalized);
            }

            // Local file-store backends return upload=null and accept
            // multipart POST /api/assets instead.
            const form = new FormData();
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            form.append(
              "file",
              new Blob([copy], { type: parsed.contentType }),
              parsed.name
            );
            const jsonMeta: AssetMultipartJsonMeta = {
              name: parsed.name,
              content_type: parsed.contentType
            };
            if (parsed.parentId) jsonMeta.parent_id = parsed.parentId;
            if (parsed.nodeId !== undefined) jsonMeta.node_id = parsed.nodeId;
            if (parsed.metadata !== undefined) {
              jsonMeta.metadata = parsed.metadata;
            }
            if (projectId !== undefined) jsonMeta.project_id = projectId;
            form.append("json", JSON.stringify(jsonMeta));

            const response = await client.fetch(
              resolveServerUrl(client.baseUrl, "/api/assets"),
              {
                method: "POST",
                headers: authHeaders(client),
                body: form,
                signal
              }
            );
            if (!response.ok) {
              const bodyText = await response.text().catch(() => "");
              if (response.status === 400) {
                throw new HostError(
                  "invalid",
                  bodyText || "Invalid upload",
                  BACKEND
                );
              }
              if (response.status === 401 || response.status === 403) {
                throw new HostError(
                  "not_granted",
                  bodyText || "Unauthorized",
                  BACKEND
                );
              }
              throw new Error(
                `Multipart asset upload failed with HTTP ${response.status}: ${bodyText}`
              );
            }
            const parsedRes = assetResponse.parse(await response.json());
            return toAssetRowFromApi(parsedRes);
          });
        },
        async read(id: string): Promise<Uint8Array | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            let asset: AssetResponse;
            try {
              asset = await client.trpc.assets.get.query({ id: validId });
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
            if (!asset.get_url) return null;
            const downloadUrl = resolveServerUrl(client.baseUrl, asset.get_url);
            const response = await client.fetch(downloadUrl, {
              method: "GET",
              headers: authHeadersForUrl(client, downloadUrl),
              signal
            });
            if (response.status === 404) return null;
            if (!response.ok) {
              throw new Error(
                `Asset read failed with HTTP ${response.status}`
              );
            }
            return new Uint8Array(await response.arrayBuffer());
          });
        },
        async update(
          id: string,
          bytes: Uint8Array,
          meta?: AssetUpdateMeta
        ): Promise<AssetRow | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            if (!(bytes instanceof Uint8Array)) {
              throw new HostError(
                "invalid",
                "Asset bytes must be a Uint8Array",
                BACKEND
              );
            }
            const parsedMeta =
              meta !== undefined
                ? parseHostSchema(assetUpdateMeta, meta, BACKEND)
                : undefined;
            const payload: AssetUpdateBytesCallInput = {
              id: validId,
              data: bytesToBase64(bytes),
              data_encoding: "base64"
            };
            if (parsedMeta?.name !== undefined) payload.name = parsedMeta.name;
            if (parsedMeta?.contentType !== undefined) {
              payload.content_type = parsedMeta.contentType;
            }
            try {
              const updated = await client.trpc.assets.update.mutate(payload);
              return toAssetRowFromApi(updated);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        },
        async url(id: string): Promise<string | null> {
          return callServer(signal, async () => {
            const validId = parseHostId(id, BACKEND);
            try {
              const asset = await client.trpc.assets.get.query({ id: validId });
              if (!asset.get_url) return null;
              return resolveServerUrl(client.baseUrl, asset.get_url);
            } catch (err) {
              if (err instanceof Error && isTrpcNotFound(err)) {
                return null;
              }
              throw err;
            }
          });
        }
      },
      temp: {
        async put(): Promise<never> {
          assertHostNotCancelled(signal, BACKEND);
          throw notGrantedError("storage.temp", BACKEND);
        },
        async read(): Promise<never> {
          assertHostNotCancelled(signal, BACKEND);
          throw notGrantedError("storage.temp", BACKEND);
        },
        async delete(): Promise<never> {
          assertHostNotCancelled(signal, BACKEND);
          throw notGrantedError("storage.temp", BACKEND);
        }
      },
      cache: {
        async get(): Promise<never> {
          assertHostNotCancelled(signal, BACKEND);
          throw notGrantedError("storage.cache", BACKEND);
        },
        async set(): Promise<never> {
          assertHostNotCancelled(signal, BACKEND);
          throw notGrantedError("storage.cache", BACKEND);
        },
        async delete(): Promise<never> {
          assertHostNotCancelled(signal, BACKEND);
          throw notGrantedError("storage.cache", BACKEND);
        }
      }
    },
    secrets: {
      async get(): Promise<never> {
        assertHostNotCancelled(signal, BACKEND);
        throw notGrantedError("secrets", BACKEND);
      },
      async setting(): Promise<never> {
        assertHostNotCancelled(signal, BACKEND);
        throw notGrantedError("secrets", BACKEND);
      }
    }
  };
}
