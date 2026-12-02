import { isString } from "@nodetool-ai/protocol";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { StorageWorkspace } from "./storage-workspace.js";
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

export type FakeHostNamespace = "io" | "db" | "storage" | "secrets";

export interface FakeSettingEntry {
  value: string | null;
  description?: string;
  updated_at?: string | null;
}

export type FakeFetchHandler = (
  url: string,
  init: HostFetchInit
) => Promise<Response> | Response;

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
  fetchHandler?: FakeFetchHandler;
  initialAssets?: readonly { row: AssetRow; bytes?: Uint8Array }[];
  initialStoryboards?: readonly StoryboardRow[];
  initialScripts?: readonly ScriptRow[];
  initialTimelineSequences?: readonly TimelineSequenceRow[];
  initialImageDocuments?: readonly ImageDocumentRow[];
  initialEntities?: readonly EntityRow[];
}

const normEntityName = (value: string): string => value.trim().toLowerCase();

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

  const scriptsMap = new Map<string, { owner: string; row: ScriptRow }>();
  for (const seed of options.initialScripts ?? []) {
    const row = normalizeHostScriptRow(seed, backend);
    scriptsMap.set(row.id, { owner: userId, row });
  }

  const timelinesMap = new Map<
    string,
    { owner: string; row: TimelineSequenceRow }
  >();
  for (const seed of options.initialTimelineSequences ?? []) {
    const row = normalizeHostTimelineSequenceRow(seed, backend);
    timelinesMap.set(row.id, { owner: userId, row });
  }

  const imageDocsMap = new Map<
    string,
    { owner: string; row: ImageDocumentRow }
  >();
  for (const seed of options.initialImageDocuments ?? []) {
    const row = normalizeHostImageDocumentRow(seed, backend);
    imageDocsMap.set(row.id, { owner: userId, row });
  }

  const entitiesMap = new Map<string, { owner: string; row: EntityRow }>();
  for (const seed of options.initialEntities ?? []) {
    const row = normalizeHostEntityRow(seed, backend);
    entitiesMap.set(row.id, { owner: userId, row });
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
      },
      async fetch(
        input: string | URL,
        init?: HostFetchInit
      ): Promise<Response> {
        const callSignal = init?.signal;
        assertHostNotCancelled(signal, backend);
        assertHostNotCancelled(callSignal, backend);
        requireNamespace("io");
        if (!options.fetchHandler) {
          throw notGrantedError("io.fetch", backend);
        }
        const url = parseHostFetchUrl(input, backend);
        parseHostFetchAuth(init?.auth, backend);
        const combinedSignal = combineHostSignals(signal, callSignal);
        const nextInit: HostFetchInit = {
          ...init,
          signal: combinedSignal
        };
        try {
          const response = await options.fetchHandler(url, nextInit);
          assertHostNotCancelled(signal, backend);
          assertHostNotCancelled(callSignal, backend);
          return response;
        } catch (err) {
          if (isHostError(err)) throw err;
          if (
            signal?.aborted ||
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
      scripts: {
        async get(id: string): Promise<ScriptRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = scriptsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostScriptRow(entry.row, backend);
          });
        },
        async list(
          query?: ScriptQuery,
          cursor?: string | null
        ): Promise<Page<ScriptRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(scriptQuery, query, backend)
                : {};
            const rows = [...scriptsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .filter(
                (row) =>
                  parsed.timelineId === undefined ||
                  row.timelineId === parsed.timelineId
              )
              .sort((a, b) => {
                const byTime = b.updatedAt.localeCompare(a.updatedAt);
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) => normalizeHostScriptRow(row, backend));
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: ScriptCreate): Promise<ScriptRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(scriptCreate, input, backend);
            const id = parsed.id ?? nextId();
            const existing = scriptsMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Script not found: ${id}`,
                  backend
                );
              }
              return normalizeHostScriptRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const row = normalizeHostScriptRow(
              {
                id,
                projectId,
                name: parsed.name,
                document: parsed.document ?? emptyHostScriptDocument(),
                createdAt: now,
                updatedAt: now
              },
              backend
            );
            scriptsMap.set(id, { owner: userId, row });
            return normalizeHostScriptRow(row, backend);
          });
        },
        async update(id: string, patch: ScriptPatch): Promise<ScriptRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(scriptPatch, patch, backend);
            const entry = scriptsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Script not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              entry.row.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Script ${validId} was modified concurrently`,
                backend
              );
            }
            const nextRow: ScriptRow = {
              id: entry.row.id,
              projectId: entry.row.projectId,
              name: parsed.name ?? entry.row.name,
              document: parsed.document ?? entry.row.document,
              createdAt: entry.row.createdAt,
              updatedAt: nextTimestamp(entry.row.updatedAt)
            };
            const timelineId =
              parsed.timelineId !== undefined
                ? (parsed.timelineId ?? undefined)
                : entry.row.timelineId;
            if (timelineId !== undefined) {
              nextRow.timelineId = timelineId;
            }
            const storyboardId =
              parsed.storyboardId !== undefined
                ? (parsed.storyboardId ?? undefined)
                : entry.row.storyboardId;
            if (storyboardId !== undefined) {
              nextRow.storyboardId = storyboardId;
            }
            const normalized = normalizeHostScriptRow(nextRow, backend);
            scriptsMap.set(validId, { owner: userId, row: normalized });
            return normalizeHostScriptRow(normalized, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = scriptsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Script not found: ${validId}`,
                backend
              );
            }
            scriptsMap.delete(validId);
          });
        }
      },
      timelineSequences: {
        async get(id: string): Promise<TimelineSequenceRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = timelinesMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostTimelineSequenceRow(entry.row, backend);
          });
        },
        async list(
          query?: TimelineSequenceQuery,
          cursor?: string | null
        ): Promise<Page<TimelineSequenceRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(timelineSequenceQuery, query, backend)
                : {};
            const rows = [...timelinesMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .sort((a, b) => {
                const byTime = b.updatedAt.localeCompare(a.updatedAt);
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) => normalizeHostTimelineSequenceRow(row, backend));
            return paginateHostRows(
              rows,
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
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(
              timelineSequenceCreate,
              input,
              backend
            );
            const id = parsed.id ?? nextId();
            const existing = timelinesMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Timeline sequence not found: ${id}`,
                  backend
                );
              }
              return normalizeHostTimelineSequenceRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const doc = parsed.document ?? emptyHostTimelineDocument();
            const candidate: TimelineSequenceRow = {
              ...doc,
              id,
              projectId,
              name: parsed.name,
              fps: parsed.fps,
              width: parsed.width,
              height: parsed.height,
              durationMs: timelineClipsDurationMs(doc.clips),
              createdAt: now,
              updatedAt: now
            };
            if (parsed.templateId !== undefined) {
              candidate.templateId = parsed.templateId;
            }
            const row = normalizeHostTimelineSequenceRow(candidate, backend);
            timelinesMap.set(id, { owner: userId, row });
            return normalizeHostTimelineSequenceRow(row, backend);
          });
        },
        async update(
          id: string,
          patch: TimelineSequencePatch
        ): Promise<TimelineSequenceRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(
              timelineSequencePatch,
              patch,
              backend
            );
            const entry = timelinesMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Timeline sequence not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              entry.row.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Timeline sequence ${validId} was modified concurrently`,
                backend
              );
            }
            const nextRow: TimelineSequenceRow = {
              ...entry.row,
              ...(parsed.document ?? {}),
              id: entry.row.id,
              projectId: entry.row.projectId,
              name: parsed.name ?? entry.row.name,
              fps: parsed.fps ?? entry.row.fps,
              width: parsed.width ?? entry.row.width,
              height: parsed.height ?? entry.row.height,
              durationMs:
                parsed.durationMs !== undefined
                  ? parsed.durationMs
                  : parsed.document !== undefined
                    ? timelineClipsDurationMs(parsed.document.clips)
                    : entry.row.durationMs,
              createdAt: entry.row.createdAt,
              updatedAt: nextTimestamp(entry.row.updatedAt)
            };
            const normalized = normalizeHostTimelineSequenceRow(
              nextRow,
              backend
            );
            timelinesMap.set(validId, { owner: userId, row: normalized });
            return normalizeHostTimelineSequenceRow(normalized, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = timelinesMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Timeline sequence not found: ${validId}`,
                backend
              );
            }
            timelinesMap.delete(validId);
          });
        }
      },
      imageDocuments: {
        async get(id: string): Promise<ImageDocumentRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = imageDocsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostImageDocumentRow(entry.row, backend);
          });
        },
        async list(
          query?: ImageDocumentQuery,
          cursor?: string | null
        ): Promise<Page<ImageDocumentRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(imageDocumentQuery, query, backend)
                : {};
            const rows = [...imageDocsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .sort((a, b) => {
                const byTime = b.updatedAt.localeCompare(a.updatedAt);
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) => normalizeHostImageDocumentRow(row, backend));
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: ImageDocumentCreate): Promise<ImageDocumentRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(imageDocumentCreate, input, backend);
            const id = parsed.id ?? nextId();
            const existing = imageDocsMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Image document not found: ${id}`,
                  backend
                );
              }
              return normalizeHostImageDocumentRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const row = normalizeHostImageDocumentRow(
              {
                id,
                projectId,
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
                  ),
                createdAt: now,
                updatedAt: now
              },
              backend
            );
            imageDocsMap.set(id, { owner: userId, row });
            return normalizeHostImageDocumentRow(row, backend);
          });
        },
        async update(
          id: string,
          patch: ImageDocumentPatch
        ): Promise<ImageDocumentRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(imageDocumentPatch, patch, backend);
            const entry = imageDocsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Image document not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              entry.row.updatedAt !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Image document ${validId} was modified concurrently`,
                backend
              );
            }
            const nextRow: ImageDocumentRow = {
              id: entry.row.id,
              projectId: entry.row.projectId,
              name: parsed.name ?? entry.row.name,
              width: parsed.width ?? entry.row.width,
              height: parsed.height ?? entry.row.height,
              backgroundColor:
                parsed.backgroundColor ?? entry.row.backgroundColor,
              document: parsed.document ?? entry.row.document,
              createdAt: entry.row.createdAt,
              updatedAt: nextTimestamp(entry.row.updatedAt)
            };
            if (entry.row.workflowId !== undefined) {
              nextRow.workflowId = entry.row.workflowId;
            }
            const thumbnailAssetId =
              parsed.thumbnailAssetId !== undefined
                ? (parsed.thumbnailAssetId ?? undefined)
                : entry.row.thumbnailAssetId;
            if (thumbnailAssetId !== undefined) {
              nextRow.thumbnailAssetId = thumbnailAssetId;
            }
            const normalized = normalizeHostImageDocumentRow(nextRow, backend);
            imageDocsMap.set(validId, { owner: userId, row: normalized });
            return normalizeHostImageDocumentRow(normalized, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = imageDocsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Image document not found: ${validId}`,
                backend
              );
            }
            imageDocsMap.delete(validId);
          });
        }
      },
      entities: {
        async get(id: string): Promise<EntityRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = entitiesMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostEntityRow(entry.row, backend);
          });
        },
        async list(
          query?: EntityQuery,
          cursor?: string | null
        ): Promise<Page<EntityRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(entityQuery, query, backend)
                : {};
            const wanted = parsed.nameContains
              ? normEntityName(parsed.nameContains)
              : "";
            const rows = [...entitiesMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .filter((row) => {
                if (parsed.kind && row.kind !== parsed.kind) return false;
                if (wanted && !normEntityName(row.name).includes(wanted)) {
                  return false;
                }
                if (parsed.tags && parsed.tags.length > 0) {
                  const own = row.tags ?? [];
                  if (!parsed.tags.every((tag) => own.includes(tag))) {
                    return false;
                  }
                }
                return true;
              })
              .sort((a, b) => {
                const byTime = (b.created_at ?? "").localeCompare(
                  a.created_at ?? ""
                );
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) => normalizeHostEntityRow(row, backend));
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: EntityCreate): Promise<EntityRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(entityCreate, input, backend);
            const assetEntry = assetsMap.get(parsed.imageAssetId);
            if (!assetEntry || assetEntry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Asset ${parsed.imageAssetId} was not found`,
                backend
              );
            }
            if (!assetEntry.row.content_type.startsWith("image/")) {
              throw new HostError(
                "invalid",
                `${assetEntry.row.name || assetEntry.row.id} is a ${assetEntry.row.content_type} asset; entities are image assets`,
                backend
              );
            }
            const sourceKey = parsed.source?.key?.trim();
            const owned = [...entitiesMap.values()].filter(
              (entry) =>
                entry.owner === userId &&
                (entry.row.project_id ?? "default") === projectId
            );
            const existingByKey = sourceKey
              ? owned.find((entry) => entry.row.source?.key === sourceKey)
              : undefined;
            const existingByName = !existingByKey
              ? owned.find(
                  (entry) =>
                    entry.row.kind === parsed.kind &&
                    normEntityName(entry.row.name) ===
                      normEntityName(parsed.name) &&
                    (!sourceKey || !entry.row.source?.key?.trim())
                )
              : undefined;
            const existing = existingByKey ?? existingByName;

            const id = existing ? existing.row.id : assetEntry.row.id;
            const refUri =
              id === assetEntry.row.id
                ? `asset://${assetEntry.row.id}`
                : `asset://${assetEntry.row.id}`;
            const candidate: EntityRow = {
              ...(existing?.row ?? {}),
              type: "entity",
              id,
              kind: parsed.kind,
              name: parsed.name,
              descriptor: parsed.descriptor,
              project_id: projectId,
              reference_images: [
                {
                  type: "image",
                  asset_id: assetEntry.row.id,
                  uri: refUri
                }
              ],
              created_at:
                existing?.row.created_at ??
                assetEntry.row.created_at ??
                nextTimestamp()
            };
            if (parsed.description !== undefined) {
              candidate.description = parsed.description;
            }
            if (parsed.tags !== undefined) {
              candidate.tags = [...parsed.tags];
            }
            if (parsed.voiceId !== undefined) {
              candidate.voice_id = parsed.voiceId;
            }
            if (parsed.source !== undefined) {
              candidate.source = { ...parsed.source };
            }
            const normalized = normalizeHostEntityRow(candidate, backend);
            entitiesMap.set(id, { owner: userId, row: normalized });
            return normalizeHostEntityRow(normalized, backend);
          });
        },
        async update(id: string, patch: EntityPatch): Promise<EntityRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(entityPatch, patch, backend);
            const entry = entitiesMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Entity not found: ${validId}`,
                backend
              );
            }
            let referenceImages = entry.row.reference_images;
            if (parsed.imageAssetId !== undefined) {
              const assetEntry = assetsMap.get(parsed.imageAssetId);
              if (!assetEntry || assetEntry.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Asset ${parsed.imageAssetId} was not found`,
                  backend
                );
              }
              if (!assetEntry.row.content_type.startsWith("image/")) {
                throw new HostError(
                  "invalid",
                  `${assetEntry.row.name || assetEntry.row.id} is a ${assetEntry.row.content_type} asset; entities are image assets`,
                  backend
                );
              }
              referenceImages = [
                {
                  type: "image",
                  asset_id: assetEntry.row.id,
                  uri: `asset://${assetEntry.row.id}`
                }
              ];
            }
            const candidate: EntityRow = {
              ...entry.row,
              type: "entity",
              id: entry.row.id,
              kind: parsed.kind ?? entry.row.kind,
              name: parsed.name ?? entry.row.name,
              descriptor: parsed.descriptor ?? entry.row.descriptor,
              reference_images: referenceImages,
              updated_at: nextTimestamp(entry.row.updated_at)
            };
            if (parsed.description !== undefined) {
              candidate.description = parsed.description;
            }
            if (parsed.tags !== undefined) {
              candidate.tags = [...parsed.tags];
            }
            if (parsed.voiceId !== undefined) {
              candidate.voice_id = parsed.voiceId;
            }
            if (parsed.source !== undefined) {
              candidate.source = { ...parsed.source };
            }
            const normalized = normalizeHostEntityRow(candidate, backend);
            entitiesMap.set(validId, { owner: userId, row: normalized });
            return normalizeHostEntityRow(normalized, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = entitiesMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Entity not found: ${validId}`,
                backend
              );
            }
            entitiesMap.delete(validId);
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
