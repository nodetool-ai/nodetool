/**
 * An in-memory daemon for the unit tests. It answers the requests of the
 * store with the rules of the real daemon that the store depends on. The
 * generic rows of the four generation kinds have owner, link and unique
 * checks, `expect`, the `row_version` write count and atomic batches.
 * Documents save by compare and set. Staged imports, the files of assets,
 * stored secrets and settings are also served. It records every call.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type { DaemonCall, DaemonCallOptions, DaemonReply } from "../src/index.js";

const FAKE_SQL_DDL = `
CREATE TABLE IF NOT EXISTS nodetool_memories (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  thread_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'note',
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  resources TEXT,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, name)
);
CREATE TABLE IF NOT EXISTS nodetool_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  job_type TEXT NOT NULL DEFAULT '',
  workflow_id TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT 'default',
  status TEXT NOT NULL DEFAULT 'scheduled',
  name TEXT DEFAULT '',
  graph TEXT,
  params TEXT,
  worker_id TEXT,
  heartbeat_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  completed_at TEXT,
  failed_at TEXT,
  error TEXT,
  error_message TEXT,
  cost REAL,
  logs TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  version INTEGER NOT NULL DEFAULT 0,
  execution_strategy TEXT,
  execution_id TEXT,
  runner_instance TEXT,
  metadata_json TEXT,
  has_run_trace INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nodetool_messages (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  content TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nodetool_workflows (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS nodetool_threads (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  workspace_id TEXT,
  archived_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nodetool_workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'created',
  is_default INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS timeline_sequences (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS timeline_sequence_versions (
  id TEXT PRIMARY KEY NOT NULL,
  timeline_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS access_epochs (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  object_id TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS application_invocations (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT,
  application_id TEXT,
  instance_id TEXT,
  origin TEXT,
  content_expired INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS nodetool_run_traces (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  parent_run_id TEXT,
  canonical_root_id TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  root_span_id TEXT,
  origin TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  started_at TEXT NOT NULL,
  ended_at TEXT,
  cost_usd REAL,
  error TEXT,
  content_expired INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  incomplete INTEGER NOT NULL DEFAULT 0,
  parents TEXT NOT NULL,
  next_cursor INTEGER NOT NULL DEFAULT 0,
  span_count INTEGER NOT NULL DEFAULT 0,
  event_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, kind, source_id)
);
`;

export type Row = Record<string, unknown>;

export interface RecordedCall {
  method: string;
  params: Row;
  payload: unknown;
}

export const OWNER = "1";

export function refusal(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

const GENERIC_KINDS = ["prediction", "generation_attempt", "generation_output", "generation_attachment"] as const;
type Kind = (typeof GENERIC_KINDS)[number];

const FALLBACKS: Record<Kind, Row> = {
  prediction: {
    node_id: "",
    node_type: "",
    provider: "",
    model: "",
    status: "pending",
    lifecycle_owner: "legacy",
    submission_status: "accepted",
    provider_status: "unknown",
    output_status: "pending",
    attachment_status: "pending",
    lease_version: 0,
    attempt_count: 0,
    reconcile_attempts: 0,
    row_version: 0
  },
  generation_attempt: {
    attempt_number: 1,
    submission_status: "accepted",
    provider_status: "unknown",
    lease_version: 0,
    check_attempts: 0,
    row_version: 0
  },
  generation_output: { output_index: 0, output_type: "media", status: "pending", row_version: 0 },
  generation_attachment: { status: "pending", selected: false, row_version: 0 }
};

const UNIQUE: Record<Kind, string[][]> = {
  prediction: [["user_id", "idempotency_key"]],
  generation_attempt: [["generation_id", "attempt_number"]],
  generation_output: [["generation_id", "attempt_id", "output_key", "output_index"]],
  generation_attachment: [["generation_id", "output_id", "target_type", "target_id"]]
};

/** The sibling a child row names, which must belong to the same generation. */
const LINKS: Partial<Record<Kind, [string, Kind]>> = {
  generation_output: ["attempt_id", "generation_attempt"],
  generation_attachment: ["output_id", "generation_output"]
};

function isKind(value: unknown): value is Kind {
  return typeof value === "string" && (GENERIC_KINDS as readonly string[]).includes(value);
}

function record(value: unknown): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** SQLite order: NULL is the least value, then numbers and text by value. */
function compare(a: unknown, b: unknown): number {
  const left = a ?? null;
  const right = b ?? null;
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  if (typeof left === "number" && typeof right === "number") return left < right ? -1 : 1;
  return String(left) < String(right) ? -1 : 1;
}

function matches(row: Row, filter: Row): boolean {
  const cell = row[str(filter.column)] ?? null;
  const value = filter.value;
  switch (filter.op) {
    case "=":
      return cell !== null && cell === value;
    case "in":
      return cell !== null && Array.isArray(value) && value.includes(cell);
    case "<":
      return cell !== null && (typeof cell === "number" ? cell < Number(value) : String(cell) < String(value));
    case ">":
      return cell !== null && (typeof cell === "number" ? cell > Number(value) : String(cell) > String(value));
    case "is null":
      return cell === null;
    default:
      throw refusal("validation", `unknown op ${String(filter.op)}`);
  }
}

export class FakeDaemon {
  readonly calls: RecordedCall[] = [];
  readonly tables: Record<Kind, Row[]> = {
    prediction: [],
    generation_attempt: [],
    generation_output: [],
    generation_attachment: []
  };
  /** Rows of `rows.get` by "kind:id". */
  readonly objects = new Map<string, Row>();
  /** Documents by "kind:id", each with its `updatedAt`. */
  readonly documents = new Map<string, Row>();
  readonly secrets = new Map<string, string>();
  /** Secret names that should fail `secrets.get` with `corrupt`. */
  readonly corruptSecrets = new Set<string>();
  readonly staged = new Map<string, { assetId: string; name: string; contentType: string; asset?: Row }>();
  /** The files of assets.localPath, by asset id. */
  readonly localPaths = new Map<string, string>();
  /** Known file hashes on disk for `rows.write` `files[].expectHash` checks, by absolute path. */
  readonly fileHashes = new Map<string, string>();
  /** Published file operations committed by `rows.write`. */
  readonly publishedFiles: Row[] = [];
  /** Removed file operations committed by `rows.write`. */
  readonly removedFiles: Row[] = [];
  /** Moved file operations committed by `rows.write`. */
  readonly movedFiles: Row[] = [];
  /** `replaceRefs` operations committed by `rows.write`. */
  readonly replacedRefs: Row[] = [];
  /** `keepPrevious` clauses committed by `rows.write`. */
  readonly keptPrevious: Row[] = [];
  /** Events emitted by committed `rows.write`, `sql.exec`, or `sql.tx.commit` calls. */
  readonly emittedEvents: Row[] = [];
  /** Committed `rows.write` replies by `mutationId`. */
  readonly writeMutations = new Map<string, Row[]>();
  /** Tool names always allowed by `settings.toolRules` / `settings.setToolRule`. */
  readonly alwaysAllowTools = new Set<string>();
  /** Optional capability set enforced against `options.requireCapabilities`. */
  capabilities?: Set<string>;
  settings: Row[] = [];
  /** The stored values `settings.get` reads by key, in the catalog or not. */
  readonly settingValues = new Map<string, string>();
  /** Runs before each generic write, so a test can change a row between a read and a write. */
  beforeWrite?: (method: string, body: Row) => void;
  private saves = 0;
  private stages = 0;
  private nextTxId = 0;
  private activeTxId: string | null = null;
  private sqlDb: DatabaseSync | null = null;

  private ensureSqlDb(): DatabaseSync {
    if (!this.sqlDb) {
      this.sqlDb = new DatabaseSync(":memory:");
      this.sqlDb.exec(FAKE_SQL_DDL);
    }
    return this.sqlDb;
  }

  /** Seed or inspect the in-memory SQLite database in unit tests. */
  seedSql(sql: string, params: readonly SQLInputValue[] = []): void {
    this.ensureSqlDb().prepare(sql).run(...params);
  }

  readonly call: DaemonCall = async (method, params = {}, payload, options?: DaemonCallOptions) => {
    this.calls.push({ method, params, payload });
    if (this.capabilities && options?.requireCapabilities) {
      for (const cap of options.requireCapabilities) {
        if (!this.capabilities.has(cap)) {
          throw Object.assign(refusal("missing_capability", `this daemon lacks ${cap}`), {
            details: { capability: cap }
          });
        }
      }
    }
    return this.answer(method, params, payload);
  };

  /** The calls of one method. */
  sent(method: string): RecordedCall[] {
    return this.calls.filter((entry) => entry.method === method);
  }

  row(kind: Kind, id: string): Row | undefined {
    return this.tables[kind].find((row) => row.id === id);
  }

  private answer(method: string, params: Row, payload: unknown): DaemonReply {
    switch (method) {
      case "rows.list":
        return isKind(params.kind) ? { result: {}, payload: this.list(params.kind, params) } : this.legacyList(params);
      case "rows.get": {
        const kind = str(params.kind);
        const requestedId = str(params.id);
        let found = this.objects.get(`${kind}:${requestedId}`) ?? null;
        if (!found && !Array.isArray(params.columns) && /^[0-9a-f]{12}$/.test(requestedId)) {
          const matches = [...this.objects.entries()]
            .filter(([key]) => key.startsWith(`${kind}:${requestedId}`))
            .map(([, row]) => row);
          if (matches.length === 1) found = matches[0]!;
        }
        if (!found) return { result: {}, payload: null };
        if (Array.isArray(params.columns)) {
          const projected: Row = {};
          for (const col of params.columns) {
            if (typeof col === "string") projected[col] = found[col] ?? null;
          }
          return { result: {}, payload: projected };
        }
        return { result: {}, payload: { ...found } };
      }
      case "rows.write":
        return this.rowsWrite(payload !== undefined ? record(payload) : params);
      case "rows.put":
        return { result: {}, payload: this.write("rows.put", record(payload), () => this.put(record(payload))) };
      case "rows.patch":
        return { result: {}, payload: this.write("rows.patch", record(payload), () => this.patch(record(payload), false)) };
      case "rows.batch":
        return { result: {}, payload: this.write("rows.batch", record(payload), () => this.batch(record(payload))) };
      case "documents.load":
        return this.load(params);
      case "documents.save":
        return this.save(params, record(payload));
      case "documents.create":
        return { result: {}, payload: { id: "created", ...record(payload) } };
      case "documents.remove":
        if (!this.documents.delete(`${str(params.kind)}:${str(params.id)}`)) throw refusal("not_found");
        return { result: {} };
      case "assets.stage":
        return this.stage(params);
      case "assets.import":
        return this.import(params);
      case "assets.discard":
        return this.discard(params);
      case "assets.localPath": {
        const path = this.localPaths.get(str(params.id));
        if (path === undefined) throw refusal("not_found");
        return { result: { path } };
      }
      case "assets.updateMetadata": {
        const id = str(params.id);
        const key = `asset:${id}`;
        const existing = this.objects.get(key);
        if (!existing) throw refusal("not_found");
        const next: Row = { ...existing };
        if (typeof params.name === "string") {
          next.name = params.name;
        }
        if (typeof params.parentId === "string") {
          next.parent_id = params.parentId;
        }
        if (typeof params.favorite === "boolean") {
          next.favorite = params.favorite;
        }
        if (params.metadata !== undefined) {
          if (!params.metadata || typeof params.metadata !== "object" || Array.isArray(params.metadata)) {
            throw refusal("validation", "assets.updateMetadata needs a metadata object");
          }
          const currentMeta = record(existing.metadata);
          if (JSON.stringify(currentMeta) !== JSON.stringify(record(params.expectedMetadata))) {
            throw refusal("conflict", "Asset metadata changed");
          }
          next.metadata = structuredClone(params.metadata);
        }
        this.objects.set(key, next);
        return { result: {}, payload: next };
      }
      case "assets.moveToProject": {
        const id = str(params.assetId ?? params.id);
        const key = `asset:${id}`;
        const existing = this.objects.get(key);
        if (!existing) throw refusal("not_found");
        const next: Row = { ...existing, project_id: str(params.projectId) };
        this.objects.set(key, next);
        return { result: {}, payload: next };
      }
      case "secrets.get": {
        const name = str(params.name);
        if (this.corruptSecrets.has(name)) throw refusal("corrupt");
        const value = this.secrets.get(name);
        if (value === undefined) throw refusal("not_found");
        return { result: { value } };
      }
      case "secrets.list": {
        const secrets = [...this.secrets.keys()].sort().map((name) => ({ name, configured: true }));
        return { result: { secrets } };
      }
      case "settings.list":
        return { result: {}, payload: { settings: this.settings } };
      case "settings.get": {
        const keys = record(payload).keys;
        if (!Array.isArray(keys)) throw refusal("validation", "settings.get takes keys");
        const secret = (key: string): boolean => this.settings.some((entry) => entry.env_var === key && entry.is_secret === true);
        const values = keys.map((key) => [str(key), secret(str(key)) ? null : (this.settingValues.get(str(key)) ?? null)]);
        return { result: {}, payload: { settings: Object.fromEntries(values) } };
      }
      case "settings.update": {
        const updates = record(record(payload).settings);
        for (const [k, v] of Object.entries(updates)) {
          if (v === null || v === undefined) {
            this.settingValues.delete(k);
          } else {
            this.settingValues.set(k, String(v));
          }
        }
        return { result: {} };
      }
      case "settings.toolRules":
        return { result: {}, payload: { alwaysAllow: [...this.alwaysAllowTools].sort() } };
      case "settings.setToolRule": {
        const body = record(payload);
        const name = str(body.name);
        const rule = str(body.rule);
        if (!name || (rule !== "always_allow" && rule !== "ask")) {
          throw refusal("validation", "invalid setToolRule input");
        }
        if (rule === "always_allow") {
          this.alwaysAllowTools.add(name);
        } else {
          this.alwaysAllowTools.delete(name);
        }
        return { result: {}, payload: { alwaysAllow: [...this.alwaysAllowTools].sort() } };
      }
      case "projects.disposeFolder": {
        const id = str(params.id);
        if (this.sqlDb && id) {
          const row = this.sqlDb
            .prepare("SELECT deleted_at, workspace_id FROM projects WHERE id = ?")
            .get(id) as { deleted_at?: string | null; workspace_id?: string | null } | undefined;
          if (row?.deleted_at) {
            this.sqlDb.prepare("DELETE FROM nodetool_workspaces WHERE project_id = ?").run(id);
            this.sqlDb.prepare("UPDATE projects SET workspace_id = NULL WHERE id = ?").run(id);
          }
        }
        return { result: { folder: { action: "none", path: null } } };
      }
      case "sql.query":
        return this.sqlQuery(params);
      case "sql.exec":
        return this.sqlExec(params);
      case "sql.tx.begin":
        return this.sqlTxBegin();
      case "sql.tx.commit":
        return this.sqlTxCommit(params);
      case "sql.tx.rollback":
        return this.sqlTxRollback(params);
      default:
        return this.rowWrite(method, params, payload);
    }
  }

  /** The row writes of rows.write.v1 and the projects.* methods: echo the input. */
  private rowWrite(method: string, params: Row, payload: unknown): DaemonReply {
    const body = payload === undefined ? params : record(payload);
    if (method.endsWith(".remove")) {
      const kind = method.startsWith("threads") ? "thread" : method.startsWith("workflows") ? "workflow" : method.startsWith("projects") ? "project" : "asset";
      if (!this.objects.delete(`${kind}:${str(body.id)}`)) throw refusal("not_found");
      return { result: {} };
    }
    return { result: {}, payload: { id: str(body.id) || "created", ...body } };
  }

  private legacyList(params: Row): DaemonReply {
    const kind = str(params.kind);
    if (Array.isArray(params.where)) {
      const where = params.where.map(record);
      const order = Array.isArray(params.order) ? params.order.map(record) : [];
      const keys = [...order, { column: "id", direction: order.at(-1)?.direction }];
      const limit = typeof params.limit === "number" ? params.limit : 50;
      const rows = [...this.objects.entries()]
        .filter(([key]) => key.startsWith(`${kind}:`))
        .map(([, row]) => row)
        .filter((row) => where.every((filter) => matches(row, filter)))
        .sort((a, b) => {
          for (const key of keys) {
            const column = str(key.column);
            const sign = key.direction === "desc" ? -1 : 1;
            const by = compare(a[column], b[column]);
            if (by !== 0) return by * sign;
          }
          return 0;
        });
      const start = typeof params.cursor === "string" && params.cursor ? Number(params.cursor) : 0;
      const columns = params.columns ?? null;
      const project = (row: Row): Row =>
        Array.isArray(columns)
          ? Object.fromEntries(Object.entries(row).filter(([col]) => col === "id" || columns.includes(col)))
          : { ...row };
      const page = rows.slice(start, start + limit).map(project);
      const next = start + limit < rows.length ? String(start + limit) : null;
      return { result: { nextCursor: next ?? "" }, payload: { rows: page, next } };
    }
    const query = record(params.query);
    const rows = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(`${kind}:`))
      .map(([, row]) => row)
      .filter((row) => query.parent_id === undefined || row.parent_id === query.parent_id)
      .filter((row) => query.thread_id === undefined || row.thread_id === query.thread_id)
      // A project list answers the archived projects or the others.
      .filter((row) => kind !== "project" || Boolean(row.archived_at) === (query.archived === true));
    return { result: { nextCursor: "" }, payload: { [`${kind}s`]: rows, next: null } };
  }

  private owned(kind: Kind): Row[] {
    if (kind === "prediction") return this.tables.prediction.filter((row) => row.user_id === OWNER);
    return this.tables[kind].filter((row) => this.tables.prediction.some((p) => p.id === row.generation_id && p.user_id === OWNER));
  }

  private list(kind: Kind, params: Row): Row {
    if ("query" in params || "projectId" in params) throw refusal("validation", "rows.list of a generation kind takes where");
    const where = Array.isArray(params.where) ? params.where.map(record) : [];
    const order = Array.isArray(params.order) ? params.order.map(record) : [];
    const keys = [...order, { column: "id", direction: order.at(-1)?.direction }];
    const limit = typeof params.limit === "number" ? params.limit : 50;
    if (limit < 1 || limit > 1000) throw refusal("validation", "limit");
    const rows = this.owned(kind)
      .filter((row) => where.every((filter) => matches(row, filter)))
      .sort((a, b) => {
        for (const key of keys) {
          const column = str(key.column);
          const sign = key.direction === "desc" ? -1 : 1;
          const by = compare(a[column], b[column]);
          if (by !== 0) return by * sign;
        }
        return 0;
      });
    const start = typeof params.cursor === "string" && params.cursor ? Number(params.cursor) : 0;
    const columns = params.columns ?? null;
    if (columns !== null && !Array.isArray(columns)) throw refusal("validation", "columns must be an array");
    // A row holds the id and the listed columns, or every column.
    const project = (row: Row): Row =>
      Array.isArray(columns) ? Object.fromEntries(Object.entries(row).filter(([column]) => column === "id" || columns.includes(column))) : { ...row };
    const page = rows.slice(start, start + limit).map(project);
    const next = start + limit < rows.length ? String(start + limit) : null;
    return { rows: page, next };
  }

  private write(method: string, body: Row, run: () => Row): Row {
    this.beforeWrite?.(method, body);
    return run();
  }

  private put(op: Row): Row {
    const kind = op.kind;
    if (!isKind(kind)) throw refusal("validation", "kind");
    if ("row_version" in record(op.row)) throw refusal("validation", "row_version is kept by the daemon");
    const row: Row = { ...FALLBACKS[kind], ...record(op.row) };
    const id = str(row.id);
    if (!id) throw refusal("validation", "id");
    if (kind === "prediction") {
      if (row.user_id !== OWNER) throw refusal("grant_denied", "a prediction belongs to the session's user");
    } else {
      const generation = this.owned("prediction").find((p) => p.id === row.generation_id);
      if (!generation) throw refusal("not_found", `generation ${str(row.generation_id)} not found`);
      const link = LINKS[kind];
      if (link) {
        const linked = this.tables[link[1]].find((candidate) => candidate.id === row[link[0]]);
        if (!linked || linked.generation_id !== row.generation_id) throw refusal("validation", `${link[0]} names no ${link[1]}`);
      }
    }
    if (this.tables[kind].some((existing) => existing.id === id)) throw Object.assign(refusal("conflict"), { details: { id, current: { id } } });
    for (const columns of UNIQUE[kind]) {
      if (columns.some((column) => (row[column] ?? null) === null)) continue;
      const taken = this.tables[kind].find((existing) => columns.every((column) => existing[column] === row[column]));
      if (taken) throw Object.assign(refusal("conflict"), { details: { unique: columns, current: { id: taken.id } } });
    }
    for (const [column, value] of Object.entries(row)) if (value === undefined) delete row[column];
    this.tables[kind].push(row);
    return { ...row };
  }

  private patch(op: Row, check: boolean): Row {
    const kind = op.kind;
    if (!isKind(kind)) throw refusal("validation", "kind");
    const row = this.owned(kind).find((candidate) => candidate.id === op.id);
    if (!row) throw refusal("not_found", `${kind} ${str(op.id)} not found`);
    const expect = record(op.expect);
    const set = record(op.set);
    if (check && Object.keys(expect).length === 0) throw refusal("validation", "a check needs an expect");
    if (!check && Object.keys(set).length === 0) throw refusal("validation", ".set must be an object with at least one column");
    if ("row_version" in set) throw refusal("validation", ".set cannot change row_version, which the daemon keeps");
    for (const [column, value] of Object.entries(expect)) {
      if ((row[column] ?? null) !== value) throw refusal("conflict", `${kind} ${str(op.id)} does not hold the expected values`);
    }
    // Each patch adds 1 to the write count of the row (contract B).
    if (!check) Object.assign(row, set, { row_version: Number(row.row_version ?? 0) + 1 });
    return { ...row };
  }

  private batch(body: Row): Row {
    const ops = Array.isArray(body.ops) ? body.ops.map(record) : [];
    const saved = structuredClone(this.tables);
    try {
      const rows = ops.map((op) => {
        if (op.op === "put") return this.put(op);
        if (op.op === "patch") return this.patch(op, false);
        if (op.op === "check") return this.patch(op, true);
        throw refusal("validation", "op");
      });
      return { rows };
    } catch (error) {
      for (const kind of GENERIC_KINDS) this.tables[kind] = saved[kind];
      throw error;
    }
  }

  private rowsWrite(body: Row): DaemonReply {
    this.beforeWrite?.("rows.write", body);
    const mutationId = str(body.mutationId);
    if (mutationId) {
      const replayed = this.writeMutations.get(mutationId);
      if (replayed) {
        return { result: { replayed: true }, payload: { results: structuredClone(replayed) } };
      }
    }
    const ops = Array.isArray(body.ops) ? body.ops.map(record) : [];
    const files = Array.isArray(body.files) ? body.files.map(record) : [];
    const events = Array.isArray(body.events) ? body.events.map(record) : [];
    if (ops.length === 0 && files.length === 0) {
      throw refusal("validation", "rows.write requires at least one op or file");
    }

    const stagedUpdates = new Map<string, Row>();
    const stagedDeletes = new Set<string>();
    const stagedRefs: Row[] = [];
    const stagedKept: Row[] = [];
    const results: Row[] = [];
    for (const op of ops) {
      if (typeof op.patch === "string") {
        const kind = op.patch;
        const id = str(op.id);
        const key = `${kind}:${id}`;
        const existing = stagedDeletes.has(key) ? undefined : (stagedUpdates.get(key) ?? this.objects.get(key));
        if (!existing) throw refusal("not_found", `${kind} ${id} not found`);
        const expect = record(op.expect);
        for (const [col, expected] of Object.entries(expect)) {
          if ((existing[col] ?? null) !== expected) {
            throw Object.assign(refusal("conflict", `${kind} ${id} does not hold the expected values`), {
              details: { current: { [col]: existing[col] ?? null } }
            });
          }
        }
        const set = record(op.set);
        if (Object.keys(set).length === 0) throw refusal("validation", "patch.set must be non-empty");
        const next: Row = { ...existing, ...set };
        stagedUpdates.set(key, next);
        if (op.keepPrevious !== undefined && op.keepPrevious !== null && op.keepPrevious !== false) {
          if (op.keepPrevious === "other_writer" || op.keepPrevious === "auto") {
            stagedKept.push({ kind, id, mode: op.keepPrevious });
          } else if (typeof op.keepPrevious === "object" && typeof record(op.keepPrevious).label === "string" && str(record(op.keepPrevious).label).length > 0) {
            stagedKept.push({ kind, id, mode: "labeled", label: str(record(op.keepPrevious).label) });
          } else {
            throw refusal("validation", "keepPrevious must be \"other_writer\", \"auto\", or { label }");
          }
        }
        results.push({ ...next });
      } else if (typeof op.put === "string") {
        const kind = op.put;
        const values = record(op.values);
        const id = str(values.id);
        if (!id) throw refusal("validation", "put.values.id is required");
        const key = `${kind}:${id}`;
        if (!stagedDeletes.has(key) && (stagedUpdates.has(key) || this.objects.has(key))) {
          throw Object.assign(refusal("conflict", `${kind} ${id} already exists`), { details: { id } });
        }
        const next: Row = { ...values };
        stagedDeletes.delete(key);
        stagedUpdates.set(key, next);
        results.push({ ...next });
      } else if (typeof op.delete === "string") {
        const kind = op.delete;
        const id = str(op.id);
        if (!id) throw refusal("validation", "delete.id is required");
        const key = `${kind}:${id}`;
        const existing = stagedDeletes.has(key) ? undefined : (stagedUpdates.get(key) ?? this.objects.get(key));
        if (!existing) throw refusal("not_found", `${kind} ${id} not found`);
        const expect = record(op.expect);
        for (const [col, expected] of Object.entries(expect)) {
          if ((existing[col] ?? null) !== expected) {
            throw Object.assign(refusal("conflict", `${kind} ${id} does not hold the expected values`), {
              details: { current: { [col]: existing[col] ?? null } }
            });
          }
        }
        stagedUpdates.delete(key);
        stagedDeletes.add(key);
        results.push({ deleted: 1, ids: [id] });
      } else if (typeof op.replaceRefs === "string") {
        const kind = op.replaceRefs;
        const documentId = str(op.documentId);
        const versionId = str(op.versionId);
        const contentHash = str(op.contentHash);
        const writtenAt = str(op.writtenAt);
        const refs = Array.isArray(op.refs) ? op.refs : null;
        if (!documentId || !versionId || !contentHash || !writtenAt || !refs) {
          throw refusal("validation", "invalid replaceRefs op");
        }
        stagedRefs.push({ ...op });
        results.push({ replaced: refs.length, kind, documentId });
      } else {
        throw refusal("validation", "unsupported rows.write op in FakeDaemon");
      }
    }

    const consumedHandles: string[] = [];
    const removePaths: string[] = [];
    const movePairs: Array<{ from: string; to: string }> = [];
    for (const fileOp of files) {
      if (typeof fileOp.move === "string" && fileOp.move.length > 0) {
        const from = fileOp.move;
        const to = str(fileOp.to);
        if (!to) throw refusal("validation", "move file op requires move and to");
        const actualHash = this.fileHashes.get(from) ?? null;
        if (actualHash === null) {
          throw refusal("not_found", `move source does not exist: ${from}`);
        }
        if ("expectHash" in fileOp && fileOp.expectHash !== undefined && actualHash !== fileOp.expectHash) {
          throw Object.assign(refusal("file_changed", `move source changed on disk at ${from}`), {
            details: { operand: "source", path: from, actualHash }
          });
        }
        if ("expectDestHash" in fileOp && fileOp.expectDestHash !== undefined) {
          const expectedDest = fileOp.expectDestHash === "" ? null : fileOp.expectDestHash;
          const actualDest = this.fileHashes.get(to) ?? null;
          if (actualDest !== expectedDest) {
            throw Object.assign(refusal("file_changed", `move destination changed on disk at ${to}`), {
              details: { operand: "destination", path: to, actualHash: actualDest }
            });
          }
        }
        movePairs.push({ from, to });
        continue;
      }
      if (typeof fileOp.remove === "string" && fileOp.remove.length > 0) {
        const target = fileOp.remove;
        const actualHash = this.fileHashes.get(target) ?? null;
        if (actualHash === null) {
          throw refusal("not_found", `remove target does not exist: ${target}`);
        }
        if ("expectHash" in fileOp && fileOp.expectHash !== undefined && actualHash !== fileOp.expectHash) {
          throw Object.assign(refusal("file_changed", `file changed on disk at ${target}`), {
            details: { operand: "target", path: target, actualHash }
          });
        }
        removePaths.push(target);
        continue;
      }
      const publish = str(fileOp.publish);
      const staged = str(fileOp.staged);
      if (!publish || !staged) throw refusal("validation", "publish file op requires publish and staged");
      if (!this.staged.has(staged)) throw refusal("not_found", `staged handle ${staged} not found`);
      if ("expectHash" in fileOp && fileOp.expectHash !== undefined) {
        const expectedHash = fileOp.expectHash;
        const actualHash = this.fileHashes.get(publish) ?? null;
        if (actualHash !== expectedHash) {
          throw Object.assign(refusal("file_changed", `file changed on disk at ${publish}`), {
            details: { operand: "target", path: publish, actualHash }
          });
        }
      }
      consumedHandles.push(staged);
    }

    for (const key of stagedDeletes) {
      this.objects.delete(key);
    }
    for (const [key, row] of stagedUpdates) {
      this.objects.set(key, row);
    }
    for (const handle of consumedHandles) {
      this.staged.delete(handle);
    }
    for (const target of removePaths) {
      this.fileHashes.delete(target);
    }
    for (const { from, to } of movePairs) {
      const hash = this.fileHashes.get(from);
      this.fileHashes.delete(from);
      if (hash !== undefined) this.fileHashes.set(to, hash);
    }
    for (const fileOp of files) {
      if (typeof fileOp.move === "string") {
        this.movedFiles.push({ ...fileOp });
      } else if (typeof fileOp.remove === "string") {
        this.removedFiles.push({ ...fileOp });
      } else {
        this.publishedFiles.push({ ...fileOp });
      }
    }
    for (const refOp of stagedRefs) {
      this.replacedRefs.push(refOp);
    }
    for (const kept of stagedKept) {
      this.keptPrevious.push(kept);
    }
    for (const event of events) {
      this.emittedEvents.push({ ...event });
    }
    if (mutationId) {
      this.writeMutations.set(mutationId, structuredClone(results));
    }
    return { result: { replayed: false }, payload: { results } };
  }

  private sqlQuery(params: Row): DaemonReply {
    const db = this.ensureSqlDb();
    const sql = str(params.sql);
    const txId = typeof params.txId === "string" ? params.txId : null;
    if (txId !== null && txId !== this.activeTxId) throw refusal("not_found", `unknown txId ${txId}`);
    const stmt = db.prepare(sql);
    const bindParams = Array.isArray(params.params) ? (params.params as SQLInputValue[]) : [];
    const colInfo = stmt.columns();
    const columns = colInfo.map((c) => c.name);
    const rows = stmt.all(...bindParams).map((row) => columns.map((col) => (row as Row)[col] ?? null));
    return { result: { columns }, payload: rows };
  }

  private sqlExec(params: Row): DaemonReply {
    const db = this.ensureSqlDb();
    const sql = str(params.sql);
    const txId = typeof params.txId === "string" ? params.txId : null;
    if (txId !== null && txId !== this.activeTxId) throw refusal("not_found", `unknown txId ${txId}`);
    if (txId !== null && Array.isArray(params.events) && params.events.length > 0) {
      throw refusal("validation", "sql.exec cannot specify both txId and events");
    }
    const stmt = db.prepare(sql);
    const bindParams = Array.isArray(params.params) ? (params.params as SQLInputValue[]) : [];
    const info = stmt.run(...bindParams);
    if (Array.isArray(params.events)) {
      for (const event of params.events) {
        this.emittedEvents.push(record(event));
      }
    }
    return {
      result: {
        changes: Number(info.changes),
        lastInsertRowid: Number(info.lastInsertRowid)
      }
    };
  }

  private sqlTxBegin(): DaemonReply {
    const db = this.ensureSqlDb();
    if (this.activeTxId !== null) throw refusal("conflict", "transaction already open");
    this.nextTxId += 1;
    const txId = `tx-${this.nextTxId}`;
    db.exec("BEGIN IMMEDIATE");
    this.activeTxId = txId;
    return { result: { txId, idleTimeoutMs: 5000, maxDurationMs: 30000 } };
  }

  private sqlTxCommit(params: Row): DaemonReply {
    const db = this.ensureSqlDb();
    const txId = str(params.txId);
    if (!txId || txId !== this.activeTxId) throw refusal("not_found", `unknown txId ${txId}`);
    db.exec("COMMIT");
    this.activeTxId = null;
    if (Array.isArray(params.events)) {
      for (const event of params.events) {
        this.emittedEvents.push(record(event));
      }
    }
    return { result: {} };
  }

  private sqlTxRollback(params: Row): DaemonReply {
    const db = this.ensureSqlDb();
    const txId = str(params.txId);
    if (!txId || txId !== this.activeTxId) throw refusal("not_found", `unknown txId ${txId}`);
    db.exec("ROLLBACK");
    this.activeTxId = null;
    return { result: {} };
  }

  private load(params: Row): DaemonReply {
    const document = this.documents.get(`${str(params.kind)}:${str(params.id)}`);
    if (!document) throw refusal("not_found");
    return { result: { revision: { updatedAt: document.updatedAt } }, payload: { ...document } };
  }

  private save(params: Row, body: Row): DaemonReply {
    const key = `${str(params.kind)}:${str(params.id)}`;
    const current = this.documents.get(key);
    if (!current) throw refusal("not_found");
    if (record(params.base).updatedAt !== current.updatedAt) throw refusal("conflict");
    this.saves += 1;
    const updatedAt = `2026-01-01T00:00:${String(this.saves).padStart(2, "0")}.000Z`;
    const changes = params.kind === "timeline" ? record(body.document) : body;
    this.documents.set(key, { ...current, ...changes, updatedAt });
    return { result: { revision: { updatedAt } } };
  }

  private stage(params: Row): DaemonReply {
    this.stages += 1;
    const handle = `handle-${this.stages}`;
    const assetId = `asset${String(this.stages).padStart(27, "0")}`;
    this.staged.set(handle, { assetId, name: str(params.name), contentType: str(params.contentType) });
    return { result: { handle, assetId, path: `/staging/${handle}` } };
  }

  private discard(params: Row): DaemonReply {
    const staged = this.staged.get(str(params.handle));
    if (!staged) throw refusal("not_found");
    if (staged.asset) throw refusal("conflict");
    this.staged.delete(str(params.handle));
    return { result: {} };
  }

  private import(params: Row): DaemonReply {
    const staged = this.staged.get(str(params.handle));
    if (!staged) throw refusal("not_found");
    if (staged.asset) return { result: { replayed: true }, payload: staged.asset };
    staged.asset = {
      id: staged.assetId,
      name: staged.name,
      content_type: staged.contentType,
      metadata: params.metadata ?? null,
      parent_id: params.parentId ?? OWNER,
      workspace_path: `assets/${staged.name}`
    };
    this.objects.set(`asset:${staged.assetId}`, staged.asset);
    return { result: { replayed: false }, payload: staged.asset };
  }
}
