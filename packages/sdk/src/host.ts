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
import type { ScriptDocumentSchema } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { SettingWithValue } from "@nodetool-ai/protocol/api-schemas/settings.js";
import type { ImageDocumentData } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import {
  HostError,
  isHostError,
  assetPut,
  assetQuery,
  assertHostNotCancelled,
  entityCreate,
  entityPatch,
  entityQuery,
  imageDocumentCreate,
  imageDocumentPatch,
  imageDocumentQuery,
  normalizeHostAssetRow,
  normalizeHostEntityRow,
  normalizeHostImageDocumentRow,
  normalizeHostScriptRow,
  normalizeHostSettingRow,
  normalizeHostStoryboardRow,
  normalizeHostTimelineSequenceRow,
  notGrantedError,
  paginateHostRows,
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
  type HostErrorCode,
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

function mapServerError(err: Error | TRPCClientError<never>): Error {
  if (isHostError(err)) return err;
  if (err.name === "AbortError") {
    return new HostError("cancelled", err.message, BACKEND);
  }
  if (err instanceof TRPCClientError) {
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
  if (
    pathOrUrl.startsWith("http://") ||
    pathOrUrl.startsWith("https://")
  ) {
    return pathOrUrl;
  }
  const suffix = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${baseUrl}${suffix}`;
}

function authHeaders(client: NodetoolClient): Record<string, string> {
  return client.authToken
    ? { Authorization: `Bearer ${client.authToken}` }
    : {};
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
            const response = await client.fetch(
              resolveServerUrl(client.baseUrl, asset.get_url),
              {
                method: "GET",
                headers: authHeaders(client),
                signal
              }
            );
            if (response.status === 404) return null;
            if (!response.ok) {
              throw new Error(
                `Asset read failed with HTTP ${response.status}`
              );
            }
            return new Uint8Array(await response.arrayBuffer());
          });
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
