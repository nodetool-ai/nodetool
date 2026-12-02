import { TRPCClientError } from "@trpc/client";
import { isString } from "@nodetool-ai/protocol";
import {
  assetResponse,
  type AssetResponse
} from "@nodetool-ai/protocol/api-schemas/assets.js";
import type { SettingWithValue } from "@nodetool-ai/protocol/api-schemas/settings.js";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import {
  HostError,
  isHostError,
  assetPut,
  assetQuery,
  assertHostNotCancelled,
  normalizeHostAssetRow,
  normalizeHostSettingRow,
  normalizeHostStoryboardRow,
  notGrantedError,
  paginateHostRows,
  parseHostId,
  parseHostSchema,
  runHostOp,
  settingQuery,
  storyboardCreate,
  storyboardPatch,
  storyboardQuery,
  type AssetPut,
  type AssetQuery,
  type AssetRow,
  type Host,
  type HostErrorCode,
  type HostFileRoot,
  type Page,
  type SettingQuery,
  type SettingRow,
  type StoryboardCreate,
  type StoryboardPatch,
  type StoryboardQuery,
  type StoryboardRow
} from "@nodetool-ai/runtime-core";
import type { NodetoolClient } from "./client.js";

export interface CreateServerHostOptions {
  /** Optional abort signal checked before and after every Host call. */
  signal?: AbortSignal;
  /** Optional project id for project-scoped creates and listings. */
  projectId?: string;
}

const BACKEND = "server-client" as const;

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
                throw new HostError("invalid", bodyText || "Invalid upload", BACKEND);
              }
              if (response.status === 401 || response.status === 403) {
                throw new HostError("not_granted", bodyText || "Unauthorized", BACKEND);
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
