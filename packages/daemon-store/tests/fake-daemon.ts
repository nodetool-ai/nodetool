/**
 * An in-memory daemon for the unit tests. It answers the requests of the
 * store with the rules of the real daemon that the store depends on. The
 * generic rows of the four generation kinds have owner, link and unique
 * checks, `expect`, the `row_version` write count and atomic batches.
 * Documents save by compare and set. Staged imports, the files of assets,
 * stored secrets and settings are also served. It records every call.
 */
import type { DaemonCall, DaemonReply } from "../src/index.js";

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
  readonly staged = new Map<string, { assetId: string; name: string; contentType: string; asset?: Row }>();
  /** The files of assets.localPath, by asset id. */
  readonly localPaths = new Map<string, string>();
  settings: Row[] = [];
  /** The stored values `settings.get` reads by key, in the catalog or not. */
  readonly settingValues = new Map<string, string>();
  /** Runs before each generic write, so a test can change a row between a read and a write. */
  beforeWrite?: (method: string, body: Row) => void;
  private saves = 0;
  private stages = 0;

  readonly call: DaemonCall = async (method, params = {}, payload) => {
    this.calls.push({ method, params, payload });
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
      case "rows.get":
        return { result: {}, payload: this.objects.get(`${str(params.kind)}:${str(params.id)}`) ?? null };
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
      case "secrets.get": {
        const value = this.secrets.get(str(params.name));
        if (value === undefined) throw refusal("not_found");
        return { result: { value } };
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
