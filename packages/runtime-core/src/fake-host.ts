import { isString } from "@nodetool-ai/protocol";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { StorageWorkspace } from "./storage-workspace.js";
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
  unservedWatch,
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

export type FakeExecHandler = (
  program: string,
  args: readonly string[],
  options: HostExecOptions
) => Promise<HostExecResult> | HostExecResult;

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
  execHandler?: FakeExecHandler;
  allowedPrograms?: readonly string[];
  assetUrlResolver?: (row: AssetRow) => Promise<string | null> | string | null;
  initialAssets?: readonly { row: AssetRow; bytes?: Uint8Array }[];
  initialWorkflows?: readonly WorkflowRow[];
  initialJobs?: readonly JobRow[];
  initialThreads?: readonly ThreadRow[];
  initialMessages?: readonly MessageRow[];
  initialStoryboards?: readonly StoryboardRow[];
  initialScripts?: readonly ScriptRow[];
  initialTimelineSequences?: readonly TimelineSequenceRow[];
  initialImageDocuments?: readonly ImageDocumentRow[];
  initialEntities?: readonly EntityRow[];
  initialProjects?: readonly ProjectRow[];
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

  const workflowsMap = new Map<string, { owner: string; row: WorkflowRow }>();
  for (const seed of options.initialWorkflows ?? []) {
    const row = normalizeHostWorkflowRow(seed, backend);
    workflowsMap.set(row.id, { owner: userId, row });
  }

  const jobsMap = new Map<string, { owner: string; row: JobRow }>();
  for (const seed of options.initialJobs ?? []) {
    const row = normalizeHostJobRow(seed, backend);
    jobsMap.set(row.id, { owner: row.user_id, row });
  }

  const threadsMap = new Map<string, { owner: string; row: ThreadRow }>();
  for (const seed of options.initialThreads ?? []) {
    const row = normalizeHostThreadRow(seed, backend);
    threadsMap.set(row.id, { owner: row.user_id, row });
  }

  const messagesMap = new Map<string, { owner: string; row: MessageRow }>();
  for (const seed of options.initialMessages ?? []) {
    const row = normalizeHostMessageRow(seed, backend);
    messagesMap.set(row.id, { owner: row.user_id, row });
  }

  const projectsMap = new Map<string, { owner: string; row: ProjectRow }>();
  for (const seed of options.initialProjects ?? []) {
    const row = normalizeHostProjectRow(seed, backend);
    projectsMap.set(row.id, { owner: userId, row });
  }

  const tempMap = new Map<string, Uint8Array>();
  const cacheMap = new Map<
    string,
    { json: string; expiresAt: number | null }
  >();
  const allowedPrograms = options.allowedPrograms
    ? new Set(options.allowedPrograms)
    : null;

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

  const normalizeTempKey = (keyOrUri: string): string =>
    keyOrUri.startsWith("memory://")
      ? keyOrUri.slice("memory://".length)
      : keyOrUri;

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
      },
      async exec(
        program: string,
        args: readonly string[],
        execOptions?: HostExecOptions
      ): Promise<HostExecResult> {
        const callSignal = execOptions?.signal;
        assertHostNotCancelled(signal, backend);
        assertHostNotCancelled(callSignal, backend);
        requireNamespace("io");
        const validProgram = parseHostProgramName(program, backend);
        validateHostExecOptions(execOptions, backend);
        if (
          !options.execHandler ||
          (allowedPrograms !== null && !allowedPrograms.has(validProgram))
        ) {
          throw notGrantedError(`io.exec("${validProgram}")`, backend);
        }
        const combinedSignal = combineHostSignals(signal, callSignal);
        const nextOptions: HostExecOptions = {
          ...execOptions,
          signal: combinedSignal
        };
        try {
          const result = await options.execHandler(
            validProgram,
            [...args],
            nextOptions
          );
          assertHostNotCancelled(signal, backend);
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
            signal?.aborted ||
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
        },
        watch(
          query?: AssetQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<AssetRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(assetQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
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
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = workflowsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostWorkflowRow(entry.row, backend);
          });
        },
        async list(
          query?: WorkflowQuery,
          cursor?: string | null
        ): Promise<Page<WorkflowRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(workflowQuery, query, backend)
                : {};
            const rows = [...workflowsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .filter((row) => {
                if (
                  parsed.run_mode !== undefined &&
                  row.run_mode !== parsed.run_mode
                ) {
                  return false;
                }
                if (
                  parsed.tag !== undefined &&
                  !(row.tags ?? []).includes(parsed.tag)
                ) {
                  return false;
                }
                return true;
              })
              .sort((a, b) => {
                const byTime = (b.updated_at ?? "").localeCompare(
                  a.updated_at ?? ""
                );
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) => normalizeHostWorkflowRow(row, backend));
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: WorkflowCreate): Promise<WorkflowRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(workflowCreate, input, backend);
            const id = parsed.id ?? nextId();
            const existing = workflowsMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Workflow not found: ${id}`,
                  backend
                );
              }
              return normalizeHostWorkflowRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const row = normalizeHostWorkflowRow(
              {
                id,
                project_id: projectId,
                access: parsed.access,
                created_at: now,
                updated_at: now,
                name: parsed.name,
                tool_name: parsed.tool_name ?? null,
                description: parsed.description ?? null,
                tags: parsed.tags ?? [],
                thumbnail: parsed.thumbnail ?? null,
                thumbnail_url: parsed.thumbnail_url ?? null,
                graph: parsed.graph ?? { nodes: [], edges: [] },
                input_schema: null,
                output_schema: null,
                settings: parsed.settings ?? null,
                package_name: parsed.package_name ?? null,
                path: parsed.path ?? null,
                run_mode: parsed.run_mode ?? "workflow",
                workspace_id: parsed.workspace_id ?? null,
                required_providers: null,
                required_models: null,
                html_app: parsed.html_app ?? null,
                app_doc: parsed.app_doc ?? null,
                etag: null,
                schema_version: 1
              },
              backend
            );
            workflowsMap.set(id, { owner: userId, row });
            workflowsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updated_at ?? undefined
            });
            return normalizeHostWorkflowRow(row, backend);
          });
        },
        async update(id: string, patch: WorkflowPatch): Promise<WorkflowRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(workflowPatch, patch, backend);
            const entry = workflowsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Workflow not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.baseUpdatedAt !== undefined &&
              entry.row.updated_at !== parsed.baseUpdatedAt
            ) {
              throw new HostError(
                "conflict",
                `Workflow ${validId} was modified concurrently`,
                backend
              );
            }
            const nextRow: WorkflowRow = {
              ...entry.row,
              name: parsed.name ?? entry.row.name,
              tool_name:
                parsed.tool_name !== undefined
                  ? parsed.tool_name
                  : entry.row.tool_name,
              package_name:
                parsed.package_name !== undefined
                  ? parsed.package_name
                  : entry.row.package_name,
              path: parsed.path !== undefined ? parsed.path : entry.row.path,
              tags: parsed.tags !== undefined ? parsed.tags : entry.row.tags,
              description:
                parsed.description !== undefined
                  ? parsed.description
                  : entry.row.description,
              thumbnail:
                parsed.thumbnail !== undefined
                  ? parsed.thumbnail
                  : entry.row.thumbnail,
              thumbnail_url:
                parsed.thumbnail_url !== undefined
                  ? parsed.thumbnail_url
                  : entry.row.thumbnail_url,
              access: parsed.access ?? entry.row.access,
              graph:
                parsed.graph !== undefined ? parsed.graph : entry.row.graph,
              settings:
                parsed.settings !== undefined
                  ? parsed.settings
                  : entry.row.settings,
              run_mode:
                parsed.run_mode !== undefined
                  ? parsed.run_mode
                  : entry.row.run_mode,
              workspace_id:
                parsed.workspace_id !== undefined
                  ? parsed.workspace_id
                  : entry.row.workspace_id,
              html_app:
                parsed.html_app !== undefined
                  ? parsed.html_app
                  : entry.row.html_app,
              app_doc:
                parsed.app_doc !== undefined
                  ? parsed.app_doc
                  : entry.row.app_doc,
              updated_at: nextTimestamp(entry.row.updated_at ?? undefined)
            };
            const normalized = normalizeHostWorkflowRow(nextRow, backend);
            workflowsMap.set(validId, { owner: userId, row: normalized });
            workflowsEmitter.emit({
              kind: "updated",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updated_at ?? undefined
            });
            return normalizeHostWorkflowRow(normalized, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = workflowsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Workflow not found: ${validId}`,
                backend
              );
            }
            workflowsMap.delete(validId);
            workflowsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: WorkflowQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<WorkflowRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(workflowQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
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
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = jobsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostJobRow(entry.row, backend);
          });
        },
        async list(
          query?: JobQuery,
          cursor?: string | null
        ): Promise<Page<JobRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(jobQuery, query, backend)
                : {};
            const rows = [...jobsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .filter((row) => {
                if (
                  parsed.workflow_id !== undefined &&
                  row.workflow_id !== parsed.workflow_id
                ) {
                  return false;
                }
                if (
                  parsed.status !== undefined &&
                  row.status !== parsed.status
                ) {
                  return false;
                }
                return true;
              })
              .sort((a, b) => {
                const byTime = (b.started_at ?? "").localeCompare(
                  a.started_at ?? ""
                );
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) =>
                normalizeHostJobRow(
                  parsed.include_outputs ? row : { ...row, outputs: null },
                  backend
                )
              );
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        watch(
          query?: JobQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<JobRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(jobQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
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
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = threadsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostThreadRow(entry.row, backend);
          });
        },
        async list(
          query?: ThreadQuery,
          cursor?: string | null
        ): Promise<Page<ThreadRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(threadQuery, query, backend)
                : {};
            const reverse = parsed.reverse ?? true;
            const rows = [...threadsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .filter(
                (row) =>
                  parsed.workflow_id === undefined ||
                  row.workflow_id === parsed.workflow_id
              )
              .sort((a, b) => {
                const byTime = reverse
                  ? b.updated_at.localeCompare(a.updated_at)
                  : a.updated_at.localeCompare(b.updated_at);
                return byTime !== 0
                  ? byTime
                  : reverse
                    ? b.id.localeCompare(a.id)
                    : a.id.localeCompare(b.id);
              })
              .map((row) => normalizeHostThreadRow(row, backend));
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: ThreadCreate): Promise<ThreadRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(threadCreate, input, backend);
            const id = parsed.id ?? nextId();
            const existing = threadsMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Thread not found: ${id}`,
                  backend
                );
              }
              return normalizeHostThreadRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const row = normalizeHostThreadRow(
              {
                id,
                user_id: userId,
                project_id: projectId,
                workflow_id: parsed.workflow_id ?? null,
                title: parsed.title ?? "New Thread",
                kind: parsed.kind,
                created_at: now,
                updated_at: now,
                etag: null
              },
              backend
            );
            threadsMap.set(id, { owner: userId, row });
            threadsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updated_at
            });
            return normalizeHostThreadRow(row, backend);
          });
        },
        async update(id: string, patch: ThreadPatch): Promise<ThreadRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(threadPatch, patch, backend);
            const entry = threadsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Thread not found: ${validId}`,
                backend
              );
            }
            const nextRow = normalizeHostThreadRow(
              {
                ...entry.row,
                title: parsed.title ?? entry.row.title,
                updated_at: nextTimestamp(entry.row.updated_at)
              },
              backend
            );
            threadsMap.set(validId, { owner: userId, row: nextRow });
            threadsEmitter.emit({
              kind: "updated",
              id: nextRow.id,
              row: nextRow,
              updatedAt: nextRow.updated_at
            });
            return normalizeHostThreadRow(nextRow, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = threadsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Thread not found: ${validId}`,
                backend
              );
            }
            threadsMap.delete(validId);
            for (const [msgId, msgEntry] of messagesMap.entries()) {
              if (msgEntry.row.thread_id === validId) {
                messagesMap.delete(msgId);
              }
            }
            threadsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ThreadQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ThreadRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(threadQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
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
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = messagesMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostMessageRow(entry.row, backend);
          });
        },
        async list(
          query?: MessageQuery,
          cursor?: string | null
        ): Promise<Page<MessageRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            if (!query) {
              throw new HostError(
                "invalid",
                "thread_id is required to list messages",
                backend
              );
            }
            const parsed = parseHostSchema(messageQuery, query, backend);
            const thread = threadsMap.get(parsed.thread_id);
            if (!thread || thread.owner !== userId) {
              return { rows: [], next: null };
            }
            const reverse = parsed.reverse ?? false;
            const rows = [...messagesMap.values()]
              .filter(
                (entry) =>
                  entry.owner === userId &&
                  entry.row.thread_id === parsed.thread_id
              )
              .map((entry) => entry.row)
              .sort((a, b) => {
                const byTime = reverse
                  ? b.created_at.localeCompare(a.created_at)
                  : a.created_at.localeCompare(b.created_at);
                return byTime !== 0
                  ? byTime
                  : reverse
                    ? b.id.localeCompare(a.id)
                    : a.id.localeCompare(b.id);
              })
              .map((row) => normalizeHostMessageRow(row, backend));
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 100,
              cursor,
              backend
            );
          });
        },
        async create(input: MessageCreate): Promise<MessageRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(messageCreate, input, backend);
            const thread = threadsMap.get(parsed.thread_id);
            if (!thread || thread.owner !== userId) {
              throw new HostError(
                "not_found",
                `Thread not found: ${parsed.thread_id}`,
                backend
              );
            }
            const id = parsed.id ?? nextId();
            const existing = messagesMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Message not found: ${id}`,
                  backend
                );
              }
              return normalizeHostMessageRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const row = normalizeHostMessageRow(
              {
                type: "message",
                id,
                user_id: userId,
                thread_id: parsed.thread_id,
                role: parsed.role,
                name: parsed.name ?? null,
                content: parsed.content ?? null,
                tool_calls: parsed.tool_calls ?? null,
                tool_call_id: parsed.tool_call_id ?? null,
                provider: null,
                model: null,
                cost: null,
                workflow_id: parsed.workflow_id ?? null,
                agent_execution_id: null,
                execution_event_type: null,
                workflow_target: null,
                media_generation: null,
                created_at: now,
                updated_at: now
              },
              backend
            );
            messagesMap.set(id, { owner: userId, row });
            messagesEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updated_at
            });
            return normalizeHostMessageRow(row, backend);
          });
        },
        watch(
          query?: MessageQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<MessageRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(messageQuery, query, backend)
              : undefined;
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
          return messagesEmitter.watch((change) => {
            if (!change.row || !parsed) return true;
            return change.row.thread_id === parsed.thread_id;
          }, watchSignal);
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
            storyboardsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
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
            storyboardsEmitter.emit({
              kind: "updated",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updatedAt
            });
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
            storyboardsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: StoryboardQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<StoryboardRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(storyboardQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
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
            scriptsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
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
            scriptsEmitter.emit({
              kind: "updated",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updatedAt
            });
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
            scriptsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ScriptQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ScriptRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(scriptQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
          return scriptsEmitter.watch((change) => {
            if (!change.row || parsed.timelineId === undefined) return true;
            return change.row.timelineId === parsed.timelineId;
          }, watchSignal);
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
            timelinesEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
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
            timelinesEmitter.emit({
              kind: "updated",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updatedAt
            });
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
            timelinesEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: TimelineSequenceQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<TimelineSequenceRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          if (query !== undefined) {
            parseHostSchema(timelineSequenceQuery, query, backend);
          }
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
          return timelinesEmitter.watch(undefined, watchSignal);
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
            imageDocsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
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
            imageDocsEmitter.emit({
              kind: "updated",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updatedAt
            });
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
            imageDocsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ImageDocumentQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ImageDocumentRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          if (query !== undefined) {
            parseHostSchema(imageDocumentQuery, query, backend);
          }
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
          return imageDocsEmitter.watch(undefined, watchSignal);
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
            entitiesEmitter.emit({
              kind: existing ? "updated" : "created",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updated_at
            });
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
            entitiesEmitter.emit({
              kind: "updated",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updated_at
            });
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
            entitiesEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: EntityQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<EntityRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(entityQuery, query, backend)
              : {};
          const wanted = parsed.nameContains
            ? normEntityName(parsed.nameContains)
            : "";
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
          return entitiesEmitter.watch((change) => {
            if (!change.row) return true;
            if (parsed.kind && change.row.kind !== parsed.kind) return false;
            if (wanted && !normEntityName(change.row.name).includes(wanted)) {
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
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = projectsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            return normalizeHostProjectRow(entry.row, backend);
          });
        },
        async list(
          query?: ProjectQuery,
          cursor?: string | null
        ): Promise<Page<ProjectRow>> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed =
              query !== undefined
                ? parseHostSchema(projectQuery, query, backend)
                : {};
            const wantArchived = parsed.archived ?? false;
            const rows = [...projectsMap.values()]
              .filter((entry) => entry.owner === userId)
              .map((entry) => entry.row)
              .filter((row) =>
                wantArchived
                  ? row.archivedAt !== null
                  : row.archivedAt === null
              )
              .sort((a, b) => {
                const byTime = b.updatedAt.localeCompare(a.updatedAt);
                return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
              })
              .map((row) => normalizeHostProjectRow(row, backend));
            return paginateHostRows(
              rows,
              (row) => row.id,
              parsed.limit ?? 50,
              cursor,
              backend
            );
          });
        },
        async create(input: ProjectCreate): Promise<ProjectRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const parsed = parseHostSchema(projectCreate, input, backend);
            const id = parsed.id ?? nextId();
            const existing = projectsMap.get(id);
            if (existing) {
              if (existing.owner !== userId) {
                throw new HostError(
                  "not_found",
                  `Project not found: ${id}`,
                  backend
                );
              }
              return normalizeHostProjectRow(existing.row, backend);
            }
            const now = nextTimestamp();
            const row = normalizeHostProjectRow(
              {
                id,
                name: parsed.name,
                kind: parsed.kind,
                isPersonal: parsed.kind === "personal",
                archivedAt: null,
                threadId: null,
                createdAt: now,
                updatedAt: now
              },
              backend
            );
            projectsMap.set(id, { owner: userId, row });
            projectsEmitter.emit({
              kind: "created",
              id: row.id,
              row,
              updatedAt: row.updatedAt
            });
            return normalizeHostProjectRow(row, backend);
          });
        },
        async update(id: string, patch: ProjectPatch): Promise<ProjectRow> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const parsed = parseHostSchema(projectPatch, patch, backend);
            const entry = projectsMap.get(validId);
            if (!entry || entry.owner !== userId) {
              throw new HostError(
                "not_found",
                `Project not found: ${validId}`,
                backend
              );
            }
            if (
              parsed.kind !== undefined &&
              parsed.kind !== entry.row.kind &&
              (entry.row.kind === "personal" || parsed.kind === "personal")
            ) {
              throw new HostError(
                "not_found",
                `Project not found: ${validId}`,
                backend
              );
            }
            const nextKind = parsed.kind ?? entry.row.kind;
            const nextRow = normalizeHostProjectRow(
              {
                ...entry.row,
                name: parsed.name ?? entry.row.name,
                kind: nextKind,
                isPersonal: nextKind === "personal",
                updatedAt: nextTimestamp(entry.row.updatedAt)
              },
              backend
            );
            projectsMap.set(validId, { owner: userId, row: nextRow });
            projectsEmitter.emit({
              kind: "updated",
              id: nextRow.id,
              row: nextRow,
              updatedAt: nextRow.updatedAt
            });
            return normalizeHostProjectRow(nextRow, backend);
          });
        },
        async delete(id: string): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("db");
            const validId = parseHostId(id, backend);
            const entry = projectsMap.get(validId);
            if (!entry || entry.owner !== userId || entry.row.isPersonal) {
              throw new HostError(
                "not_found",
                `Project not found: ${validId}`,
                backend
              );
            }
            projectsMap.delete(validId);
            projectsEmitter.emit({ kind: "deleted", id: validId });
          });
        },
        watch(
          query?: ProjectQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<ProjectRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(projectQuery, query, backend)
              : {};
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
          return projectsEmitter.watch((change) => {
            if (!change.row || parsed.archived === undefined) return true;
            return (change.row.archivedAt !== null) === parsed.archived;
          }, watchSignal);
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
        },
        watch(
          query?: SettingQuery,
          watchOptions?: HostWatchOptions
        ): AsyncIterable<CollectionChange<SettingRow>> {
          if (deniedNamespaces.has("db")) {
            return unservedWatch("db", backend);
          }
          const parsed =
            query !== undefined
              ? parseHostSchema(settingQuery, query, backend)
              : {};
          const wanted = parsed.keys ? new Set(parsed.keys) : null;
          const watchSignal = combineHostSignals(signal, watchOptions?.signal);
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
            assetsEmitter.emit({
              kind: "created",
              id: normalized.id,
              row: normalized,
              updatedAt: normalized.updated_at
            });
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
        },
        async update(
          id: string,
          bytes: Uint8Array,
          meta?: AssetUpdateMeta
        ): Promise<AssetRow | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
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
            const entry = assetsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            const nextRow = normalizeHostAssetRow(
              {
                ...entry.row,
                name: parsedMeta?.name ?? entry.row.name,
                content_type: parsedMeta?.contentType ?? entry.row.content_type,
                size: bytes.byteLength,
                updated_at: nextTimestamp(entry.row.updated_at)
              },
              backend
            );
            assetsMap.set(validId, { owner: userId, row: nextRow });
            assetBytesMap.set(validId, new Uint8Array(bytes));
            assetsEmitter.emit({
              kind: "updated",
              id: nextRow.id,
              row: nextRow,
              updatedAt: nextRow.updated_at
            });
            return normalizeHostAssetRow(nextRow, backend);
          });
        },
        async url(id: string): Promise<string | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            const validId = parseHostId(id, backend);
            const entry = assetsMap.get(validId);
            if (!entry || entry.owner !== userId) return null;
            if (options.assetUrlResolver) {
              return options.assetUrlResolver(
                normalizeHostAssetRow(entry.row, backend)
              );
            }
            return `asset://${entry.row.id}`;
          });
        }
      },
      temp: {
        async put(
          key: string,
          bytes: Uint8Array,
          _contentType?: string
        ): Promise<string> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            const validKey = parseHostId(key, backend);
            if (!(bytes instanceof Uint8Array)) {
              throw new HostError(
                "invalid",
                "Temp bytes must be a Uint8Array",
                backend
              );
            }
            const normalizedKey = normalizeTempKey(validKey);
            tempMap.set(normalizedKey, new Uint8Array(bytes));
            return `memory://${normalizedKey}`;
          });
        },
        async read(keyOrUri: string): Promise<Uint8Array | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            const validKey = parseHostId(keyOrUri, backend);
            const bytes = tempMap.get(normalizeTempKey(validKey));
            return bytes ? new Uint8Array(bytes) : null;
          });
        },
        async delete(keyOrUri: string): Promise<boolean> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            const validKey = parseHostId(keyOrUri, backend);
            return tempMap.delete(normalizeTempKey(validKey));
          });
        }
      },
      cache: {
        async get<T>(key: string): Promise<T | null> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            const validKey = parseHostId(key, backend);
            const entry = cacheMap.get(validKey);
            if (!entry) return null;
            if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
              cacheMap.delete(validKey);
              return null;
            }
            // SAFETY: Cache values are stored as JSON strings and returned to
            // the caller under the key's expected type `T`.
            return JSON.parse(entry.json) as T;
          });
        },
        async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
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
            const json = JSON.stringify(toPlainJson(value));
            const expiresAt = ttlMs !== undefined ? Date.now() + ttlMs : null;
            cacheMap.set(validKey, { json, expiresAt });
          });
        },
        async delete(key: string): Promise<boolean> {
          return runHostOp(signal, backend, async () => {
            requireNamespace("storage");
            const validKey = parseHostId(key, backend);
            const entry = cacheMap.get(validKey);
            if (!entry) return false;
            cacheMap.delete(validKey);
            if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
              return false;
            }
            return true;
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
