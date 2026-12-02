import { isRecord, isString } from "@nodetool-ai/protocol";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { Workspace } from "./workspace.js";
import {
  HostError,
  assetPut,
  assetQuery,
  assertHostNotCancelled,
  emptyHostStoryboardDocument,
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
  type HostBackend,
  type HostFileRoot,
  type Page,
  type SettingQuery,
  type SettingRow,
  type StoryboardCreate,
  type StoryboardPatch,
  type StoryboardQuery,
  type StoryboardRow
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
          if (!adapter.getSetting) {
            throw notGrantedError("secrets", backend);
          }
          return adapter.getSetting(validKey);
        });
      }
    }
  };
}
