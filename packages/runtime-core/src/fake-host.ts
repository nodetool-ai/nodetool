import { isString } from "@nodetool-ai/protocol";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { StorageWorkspace } from "./storage-workspace.js";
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
  type HostFileRoot,
  type Page,
  type SettingQuery,
  type SettingRow,
  type StoryboardCreate,
  type StoryboardPatch,
  type StoryboardQuery,
  type StoryboardRow
} from "./host.js";

export type FakeHostNamespace = "io" | "db" | "storage" | "secrets";

export interface FakeSettingEntry {
  value: string | null;
  description?: string;
  updated_at?: string | null;
}

export interface FakeHostOptions {
  userId?: string;
  projectId?: string;
  workflowId?: string | null;
  jobId?: string | null;
  signal?: AbortSignal;
  settings?: Readonly<Record<string, string | FakeSettingEntry>>;
  secrets?: Readonly<Record<string, string>>;
  deniedNamespaces?: readonly FakeHostNamespace[];
  deniedRoots?: readonly HostFileRoot[];
  projectWorkspace?: Workspace | null;
  scratchWorkspace?: Workspace | null;
  initialAssets?: readonly { row: AssetRow; bytes?: Uint8Array }[];
  initialStoryboards?: readonly StoryboardRow[];
}

/**
 * In-memory {@link Host} implementation for unit and contract tests.
 * Enforces the same schema validation, ownership scoping, cancellation, and
 * optimistic-concurrency rules as the production backends.
 */
export function createFakeHost(options: FakeHostOptions = {}): Host {
  const backend = "fake" as const;
  const userId = options.userId ?? "fake-user";
  const projectId = options.projectId ?? "default";
  const workflowId = options.workflowId ?? null;
  const jobId = options.jobId ?? null;
  const signal = options.signal;
  const deniedNamespaces = new Set<FakeHostNamespace>(
    options.deniedNamespaces ?? []
  );
  const deniedRoots = new Set<HostFileRoot>(options.deniedRoots ?? []);

  let seq = 0;
  let lastTsMs = 0;
  const nextId = (): string => {
    seq += 1;
    return seq.toString(16).padStart(32, "0");
  };
  const nextTimestamp = (after?: string): string => {
    const afterMs = after ? Date.parse(after) : NaN;
    const now = Date.now();
    const next = Math.max(
      now,
      Number.isFinite(afterMs) ? afterMs + 1 : now,
      lastTsMs + 1
    );
    lastTsMs = next;
    return new Date(next).toISOString();
  };

  const assetsMap = new Map<string, { owner: string; row: AssetRow }>();
  const assetBytesMap = new Map<string, Uint8Array>();
  for (const seed of options.initialAssets ?? []) {
    const row = normalizeHostAssetRow(seed.row, backend);
    assetsMap.set(row.id, { owner: row.user_id, row });
    if (seed.bytes) {
      assetBytesMap.set(row.id, new Uint8Array(seed.bytes));
    }
  }

  const boardsMap = new Map<string, { owner: string; row: StoryboardRow }>();
  for (const seed of options.initialStoryboards ?? []) {
    const row = normalizeHostStoryboardRow(seed, backend);
    boardsMap.set(row.id, { owner: userId, row });
  }

  const readSettingRow = (key: string): SettingRow | null => {
    const settingsObj = options.settings;
    if (!settingsObj || !Object.hasOwn(settingsObj, key)) return null;
    const raw = settingsObj[key];
    if (raw === undefined) return null;
    const entry: FakeSettingEntry = isString(raw) ? { value: raw } : raw;
    return normalizeHostSettingRow(
      {
        key,
        value: entry.value,
        description: entry.description ?? "",
        updated_at: entry.updated_at ?? null
      },
      backend
    );
  };

  const listAllSettingRows = (): SettingRow[] => {
    const settingsObj = options.settings;
    if (!settingsObj) return [];
    const out: SettingRow[] = [];
    for (const key of Object.keys(settingsObj)) {
      const row = readSettingRow(key);
      if (row) out.push(row);
    }
    return out;
  };

  const secretsMap = new Map<string, string>(
    Object.entries(options.secrets ?? {})
  );

  const projectWs: Workspace | null =
    options.projectWorkspace === undefined
      ? new StorageWorkspace(new InMemoryStorageAdapter())
      : options.projectWorkspace;
  const scratchWs: Workspace | null =
    options.scratchWorkspace === undefined
      ? new StorageWorkspace(new InMemoryStorageAdapter())
      : options.scratchWorkspace;

  const requireNamespace = (ns: FakeHostNamespace): void => {
    if (deniedNamespaces.has(ns)) {
      throw notGrantedError(ns, backend);
    }
  };

  return {
    backend,
    io: {
      files(root: HostFileRoot): Workspace {
        assertHostNotCancelled(signal, backend);
        requireNamespace("io");
        if (deniedRoots.has(root)) {
          throw notGrantedError(`io.files("${root}")`, backend);
        }
        const ws = root === "project" ? projectWs : scratchWs;
        if (!ws) {
          throw notGrantedError(`io.files("${root}")`, backend);
        }
        return ws;
      }
    },
    db: {
      assets: {
        async get(id: string): Promise<AssetRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = assetsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostAssetRow(entry.row, backend);
          });
        },
        async list(
          query?: AssetQuery,
          cursor?: string | null
        ): Promise<Page<AssetRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(assetQuery, query, backend)
                : {};
            const filtered = [...assetsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .filter((row) => {
                if (
                  parsed.parent_id !== undefined &&
                  row.parent_id !== parsed.parent_id
                ) {
                  return false;
                }
                if (
                  parsed.content_type !== undefined &&
                  !row.content_type.startsWith(parsed.content_type)
                ) {
                  return false;
                }
                if (
                  parsed.workflow_id !== undefined &&
                  row.workflow_id !== parsed.workflow_id
                ) {
                  return false;
                }
                if (
                  parsed.job_id !== undefined &&
                  row.job_id !== parsed.job_id
                ) {
                  return false;
                }
                return true;
              })
              .sort((a, b) => {
                const byTime = b.created_at.localeCompare(a.created_at);
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) => normalizeHostAssetRow(row, backend));
            const limit = parsed.page_size ?? 10000;
            return paginateHostRows(
              filtered,
              (row) => row.id,
              limit,
              cursor,
              backend
            );
          });
        }
      },
      storyboards: {
        async get(id: string): Promise<StoryboardRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = boardsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostStoryboardRow(entry.row, backend);
          });
        },
        async list(
          query?: StoryboardQuery,
          cursor?: string | null
        ): Promise<Page<StoryboardRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(storyboardQuery, query, backend)
                : {};
            let rows = [...boardsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .sort((a, b) => {
                const byTime = b.updatedAt.localeCompare(a.updatedAt);
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              });
            if (parsed.recastOf) {
              const { templateId, recastKey } = parsed.recastOf;
              const match = rows.find(
                (row) =>
                  row.document.templateId === templateId &&
                  row.document.recastKey === recastKey
              );
              rows = match ? [match] : [];
            }
            const normalized = rows.map((row) =>
              normalizeHostStoryboardRow(row, backend)
            );
            const limit = parsed.limit ?? 50;
            return paginateHostRows(
              normalized,
              (row) => row.id,
              limit,
              cursor,
              backend
            );
          });
        },
        async create(input: StoryboardCreate): Promise<StoryboardRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(storyboardCreate, input, backend);
            const id = parsed.id ?? nextId();
            const existing = boardsMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Storyboard not found: ${id}`,
                  backend
                );
              }
              return normalizeHostStoryboardRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const row = normalizeHostStoryboardRow(
              {
                id,
                projectId,
                name: parsed.name,
                document: parsed.document ?? emptyHostStoryboardDocument(),
                createdAt: now,
                updatedAt: now
              },
              backend
            );
            boardsMap.set(id, { owner: userId, row });
            return normalizeHostStoryboardRow(row, backend);
          });
        },
        async update(
          id: string,
          patch: StoryboardPatch
        ): Promise<StoryboardRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(storyboardPatch, patch, backend);
            const entry = boardsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Storyboard not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              entry.row.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Storyboard ${validId} was modified concurrently`,
                backend
              );
            }
            const nextRow: StoryboardRow = {
              id: entry.row.id,
              projectId: entry.row.projectId,
              name: parsed.name ?? entry.row.name,
              document: parsed.document ?? entry.row.document,
              createdAt: entry.row.createdAt,
              updatedAt: nextTimestamp(entry.row.updatedAt)
            };
            const timelineId =
              parsed.timelineId !== undefined
                ? parsed.timelineId ?? undefined
                : entry.row.timelineId;
            if (timelineId !== undefined) {
              nextRow.timelineId = timelineId;
            }
            const normalized = normalizeHostStoryboardRow(nextRow, backend);
            boardsMap.set(validId, { owner: userId, row: normalized });
            return normalizeHostStoryboardRow(normalized, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = boardsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Storyboard not found: ${validId}`,
                backend
              );
            }
            boardsMap.delete(validId);
          });
        }
      },
      settings: {
        async get(id: string): Promise<SettingRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const key = parseHostId(id, backend);
            return readSettingRow(key);
          });
        },
        async list(
          query?: SettingQuery,
          cursor?: string | null
        ): Promise<Page<SettingRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(settingQuery, query, backend)
                : {};
            const wanted = parsed.keys ? new Set(parsed.keys) : null;
            const rows = listAllSettingRows()
              .filter((row) => !wanted || wanted.has(row.key))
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
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            if (!(bytes instanceof Uint8Array)) {
              throw new HostError(
                "invalid",
                "Asset bytes must be a Uint8Array",
                backend
              );
            }
            const parsed = parseHostSchema(assetPut, meta, backend);
            const id = nextId();
            const now = nextTimestamp();
            const row: AssetRow = {
              id,
              user_id: userId,
              workflow_id: workflowId,
              parent_id: parsed.parentId ?? userId,
              name: parsed.name,
              content_type: parsed.contentType,
              size: bytes.byteLength,
              metadata: parsed.metadata ?? null,
              sketch_document_id: null,
              created_at: now,
              updated_at: now,
              duration: null,
              node_id: parsed.nodeId ?? null,
              job_id: jobId,
              timeline_id: null,
              project_id: projectId
            };
            if (parsed.path) {
              row.workspace_path = parsed.path;
            }
            const normalized = normalizeHostAssetRow(row, backend);
            assetsMap.set(id, { owner: userId, row: normalized });
            assetBytesMap.set(id, new Uint8Array(bytes));
            return normalizeHostAssetRow(normalized, backend);
          });
        },
        async read(id: string): Promise<Uint8Array | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            const validId = parseHostId(id, backend);
            const entry = assetsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            const bytes = assetBytesMap.get(validId);
            return bytes ? new Uint8Array(bytes) : null;
          });
        }
      }
    },
    secrets: {
      async get(key: string): Promise<string | null> {
        return runHostOp(signal, backend, async () => {
          requireNamespace("secrets");
          const validKey = parseHostId(key, backend);
          return secretsMap.get(validKey) ?? null;
        });
      },
      async setting(key: string): Promise<string | null> {
        return runHostOp(signal, backend, async () => {
          requireNamespace("secrets");
          const validKey = parseHostId(key, backend);
          return readSettingRow(validKey)?.value ?? null;
        });
      }
    }
  };
}
