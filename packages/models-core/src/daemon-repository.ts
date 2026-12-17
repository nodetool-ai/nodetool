function randomHex16(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { assets } from "./schema/assets.js";
import { jobs } from "./schema/jobs.js";
import { workflows } from "./schema/workflows.js";
import {
  resolveResourceId,
  type Repository,
  type ResourceDocument,
  type ResourceKind
} from "./repository.js";
import {
  drizzleDaemon,
  normalizeDaemonSqlParams,
  type DaemonSqlClient,
  type DaemonSqlWriteEvent
} from "./daemon-sqlite-driver.js";

/** Non-secret SQL fallback tables (`nodetool_secrets` is NEVER accessed over SQL). */
const sqlTables = { workflows, assets, jobs } as const;
type NonSecretResourceKind = keyof typeof sqlTables;
type GenericWriteKind = "workflow" | "asset";
type DaemonRowKind = "workflow" | "asset" | "job";

function genericWriteKindFor(kind: NonSecretResourceKind): GenericWriteKind | undefined {
  if (kind === "workflows") {
    return "workflow";
  }
  if (kind === "assets") {
    return "asset";
  }
  return undefined;
}

const REVISIONED_GENERIC_KINDS = new Set<GenericWriteKind>(["workflow"]);

const DAEMON_ROW_KINDS = {
  workflows: "workflow",
  assets: "asset",
  jobs: "job"
} as const satisfies Readonly<Record<NonSecretResourceKind, DaemonRowKind>>;

const GENERIC_FIXED_COLUMNS = new Set(["id", "user_id"]);
const GENERIC_JSON_COLUMNS = {
  workflow: new Set(["tags", "graph", "settings", "app_doc"]),
  asset: new Set(["metadata"])
} satisfies Readonly<Record<GenericWriteKind, ReadonlySet<string>>>;
const GENERIC_BOOLEAN_COLUMNS = {
  workflow: new Set(["receive_clipboard"]),
  asset: new Set(["favorite"])
} satisfies Readonly<Record<GenericWriteKind, ReadonlySet<string>>>;

const STORE_GENERIC_CAPABILITY = "store.generic.v1";
const ROWS_READ_CAPABILITY = "rows.read.v1";
const GENERIC_PAGE_LIMIT = 1000;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

interface DaemonRpcReply {
  result: unknown;
  payload?: Uint8Array;
}

type DecodedRpcBody = Record<string, unknown> | unknown[];

interface EncodedGenericWriteValues {
  [column: string]: unknown;
}

interface RowsListDescriptorParams extends Record<string, unknown> {
  kind: DaemonRowKind;
  where: unknown[];
  limit: number;
  cursor?: string;
}

interface RowsListLegacyQuery {
  limit: number;
  cursor?: string;
}

interface RowsListLegacyParams extends Record<string, unknown> {
  kind: DaemonRowKind;
  query: RowsListLegacyQuery;
}

interface GenericRevisionExpectation {
  updated_at: string;
}

interface GenericPatchOp {
  patch: GenericWriteKind;
  id: string;
  expect?: GenericRevisionExpectation;
  set: EncodedGenericWriteValues;
}

interface GenericPutOp {
  put: GenericWriteKind;
  values: EncodedGenericWriteValues;
}

interface GenericDeleteOp {
  delete: GenericWriteKind;
  id: string;
  expect?: GenericRevisionExpectation;
}

export type RepositoryConflictDetails = Record<string, unknown>;

export interface DaemonRepositoryClient extends DaemonSqlClient {
  /** Required RPC bridge used for `secrets.*` and generic `rows.*` operations. */
  call(
    method: string,
    params?: Record<string, unknown>,
    payload?: Uint8Array
  ): Promise<DaemonRpcReply>;
  /** Capabilities advertised by the connected daemon (e.g. `store.generic.v1`, `rows.read.v1`). */
  readonly capabilities?: ReadonlySet<string>;
  close?(): Promise<void> | void;
}

export interface DaemonRepositoryOptions {
  /** Whether `repository.close()` also closes `client`. Defaults to `false`. */
  readonly ownsClient?: boolean;
  /** Local owner ID served by the daemon (`secrets.*` and `rows.*`). Defaults to `"1"`. */
  readonly secretUserId?: string;
}

function isString(cause: unknown): cause is string {
  return typeof cause === "string";
}

function isBoolean(cause: unknown): cause is boolean {
  return typeof cause === "boolean";
}

function isFunction(cause: unknown): cause is (...args: never[]) => void {
  return typeof cause === "function";
}

function isRecord(cause: unknown): cause is Record<string, unknown> {
  return cause !== null && typeof cause === "object" && !Array.isArray(cause);
}

function errorCodeOf(cause: unknown): string | null {
  return isRecord(cause) && isString(cause.code) ? cause.code : null;
}

function isNotFoundError(cause: unknown): boolean {
  return errorCodeOf(cause) === "not_found";
}

/**
 * Raised when a repository input violates a validation constraint (such as a
 * malformed or overflowing ISO-8601 revision timestamp). Carries HTTP
 * `statusCode = 400` and `code = "VALIDATION"`.
 */
export class RepositoryValidationError extends Error {
  readonly statusCode = 400;
  readonly code = "VALIDATION";

  constructor(message: string) {
    super(message);
    this.name = "RepositoryValidationError";
  }
}

/**
 * Raised when an explicit revisioned update targets a workflow that no longer
 * exists (e.g. concurrently deleted between read and write). Carries HTTP
 * `statusCode = 404` and `code = "NOT_FOUND"`.
 */
export class RepositoryNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code = "NOT_FOUND";

  constructor(message = "Resource not found") {
    super(message);
    this.name = "RepositoryNotFoundError";
  }
}

/**
 * Raised when a revisioned generic write (`rows.write` patch/delete) fails a
 * daemon compare-and-set revision check (`code: "conflict"`). Carries HTTP
 * `statusCode = 409`, `code = "CONFLICT"`, and the daemon's revision details
 * in `data` (and `details`).
 */
export class RepositoryConflictError extends Error {
  readonly statusCode = 409;
  readonly code = "CONFLICT";
  readonly data?: RepositoryConflictDetails;
  readonly details?: RepositoryConflictDetails;

  constructor(message: string, data?: RepositoryConflictDetails) {
    super(message);
    this.name = "RepositoryConflictError";
    if (data !== undefined) {
      this.data = data;
      this.details = data;
    }
  }
}

function conflictDetailsOf(cause: unknown): RepositoryConflictDetails | undefined {
  if (!isRecord(cause)) {
    return undefined;
  }
  if (isRecord(cause.details)) {
    return cause.details;
  }
  if (isRecord(cause.data)) {
    return cause.data;
  }
  return undefined;
}

function toRepositoryConflictError(cause: unknown): RepositoryConflictError {
  const message =
    cause instanceof Error && cause.message.length > 0
      ? cause.message
      : "Resource revision conflict";
  return new RepositoryConflictError(message, conflictDetailsOf(cause));
}

function isConflictError(cause: unknown): boolean {
  return errorCodeOf(cause) === "conflict";
}

function decodeReplyBody(reply: DaemonRpcReply): DecodedRpcBody | null {
  if (reply.payload !== undefined && reply.payload.byteLength > 0) {
    const parsed: unknown = JSON.parse(utf8Decoder.decode(reply.payload));
    if (Array.isArray(parsed) || isRecord(parsed)) {
      return parsed;
    }
    return null;
  }
  if (Array.isArray(reply.result) || isRecord(reply.result)) {
    return reply.result;
  }
  return null;
}

function normalizeGenericRow(
  kind: NonSecretResourceKind,
  raw: Record<string, unknown>
): ResourceDocument {
  const table = sqlTables[kind];
  const columns = getTableColumns(table);
  const out = { ...raw };
  const daemonKind = genericWriteKindFor(kind);
  const jsonCols = daemonKind ? GENERIC_JSON_COLUMNS[daemonKind] : undefined;
  const boolCols = daemonKind ? GENERIC_BOOLEAN_COLUMNS[daemonKind] : undefined;

  for (const [key, column] of Object.entries(columns)) {
    const colName = column.name;
    if (!(colName in out)) {
      continue;
    }
    const value = out[colName];
    if (value === null || value === undefined) {
      out[key] = value ?? null;
      continue;
    }
    if (jsonCols?.has(colName)) {
      if (isString(value)) {
        try {
          out[key] = JSON.parse(value);
        } catch {
          out[key] = value;
        }
      } else {
        out[key] = value;
      }
      continue;
    }
    if (boolCols?.has(colName)) {
      out[key] = isBoolean(value) ? value : Boolean(value);
      continue;
    }
    out[key] = value;
  }
  return out as ResourceDocument;
}

function encodeGenericWriteValues(
  kind: "workflows" | "assets",
  daemonKind: GenericWriteKind,
  data: ResourceDocument,
  mode: "put" | "patch"
): EncodedGenericWriteValues {
  const table = sqlTables[kind];
  const columns = getTableColumns(table);
  const jsonCols = GENERIC_JSON_COLUMNS[daemonKind];
  const boolCols = GENERIC_BOOLEAN_COLUMNS[daemonKind];
  const out: EncodedGenericWriteValues = {};

  for (const [key, column] of Object.entries(columns)) {
    const colName = column.name;
    if (mode === "patch" && (GENERIC_FIXED_COLUMNS.has(colName) || colName === "created_at")) {
      continue;
    }
    if (!(key in data)) {
      continue;
    }
    const value = data[key];
    if (value === undefined) {
      continue;
    }
    if (value === null) {
      out[colName] = null;
      continue;
    }
    if (jsonCols.has(colName)) {
      if (isString(value)) {
        try {
          out[colName] = JSON.parse(value);
        } catch {
          out[colName] = value;
        }
      } else {
        out[colName] = value;
      }
      continue;
    }
    if (boolCols.has(colName)) {
      out[colName] = Boolean(value);
      continue;
    }
    out[colName] = column.mapToDriverValue(value);
  }
  return out;
}

// Supports canonical ISO-8601 as well as legacy space-separated ISO/SQLite UTC timestamps
// (e.g. "2024-06-03 04:05:06Z" or "2024-06-03 04:05:06"), matching native store_common.cpp.
const ISO_8601_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?$/;
const MAX_ISO_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

function parseBoundedIsoMs(value: string): number {
  const match = ISO_8601_RE.exec(value);
  if (!match) {
    throw new RepositoryValidationError(`Invalid ISO-8601 updated_at timestamp: ${value}`);
  }
  const [, yearStr, monthStr, dayStr, hourStr, minuteStr, secondStr, frac, tz] = match;
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const hour = Number(hourStr);
  const minute = Number(minuteStr);
  const second = Number(secondStr);
  const millis = frac ? Number(frac.slice(0, 3).padEnd(3, "0")) : 0;
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new RepositoryValidationError(`Invalid calendar date in updated_at timestamp: ${value}`);
  }
  const localUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const check = new Date(localUtcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    throw new RepositoryValidationError(`Invalid calendar date in updated_at timestamp: ${value}`);
  }
  let offsetMs = 0;
  if (tz && tz !== "Z") {
    const sign = tz[0] === "-" ? -1 : 1;
    const tzHour = Number(tz.slice(1, 3));
    const tzMin = Number(tz.slice(4, 6));
    if (tzHour > 23 || tzMin > 59) {
      throw new RepositoryValidationError(`Invalid timezone offset in updated_at timestamp: ${value}`);
    }
    offsetMs = sign * (tzHour * 60 + tzMin) * 60_000;
  }
  const ms = localUtcMs - offsetMs;
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_ISO_MS) {
    throw new RepositoryValidationError(`Out-of-range ISO-8601 updated_at timestamp: ${value}`);
  }
  return ms;
}

/**
 * O(1) bounded monotonic revision generator (P3-NEW2).
 * Validates every non-empty base timestamp as a bounded ISO-8601 string and
 * computes a `YYYY-MM-DDTHH:mm:ss.SSSZ` timestamp strictly greater both
 * chronologically and lexicographically with zero unbounded loops.
 */
function nextMonotonicRevision(...previousValues: unknown[]): string {
  let nextMs = Date.now();
  const prevStrings: string[] = [];
  for (const previous of previousValues) {
    if (previous === undefined || previous === null || previous === "") {
      continue;
    }
    if (!isString(previous)) {
      throw new RepositoryValidationError("updated_at must be a valid ISO-8601 timestamp string");
    }
    const prevMs = parseBoundedIsoMs(previous);
    prevStrings.push(previous);
    let minMs = prevMs + 1;
    // If previous lacked fractional seconds (e.g. "2035-01-01T00:00:00Z"), ".001Z" sorts
    // before "Z"; bump once in O(1) to the start of the next whole second.
    if (minMs <= MAX_ISO_MS && new Date(minMs).toISOString() <= previous) {
      minMs = Math.floor(prevMs / 1000) * 1000 + 1000;
    }
    if (minMs > MAX_ISO_MS) {
      throw new RepositoryValidationError("updated_at timestamp exceeds maximum representable ISO-8601 value");
    }
    if (minMs > nextMs) {
      nextMs = minMs;
    }
  }
  if (nextMs > MAX_ISO_MS) {
    throw new RepositoryValidationError("updated_at timestamp exceeds maximum representable ISO-8601 value");
  }
  const iso = new Date(nextMs).toISOString();
  for (const prev of prevStrings) {
    if (iso <= prev) {
      throw new RepositoryValidationError(`Cannot monotonically advance updated_at past ${prev}`);
    }
  }
  return iso;
}

function readProjectId(document: ResourceDocument): string | undefined {
  const projectId = document.project_id;
  if (isString(projectId) && projectId.length > 0 && projectId !== "default") {
    return projectId;
  }
  return undefined;
}

function buildWriteEvent(
  daemonKind: DaemonRowKind,
  id: string,
  change: "created" | "updated" | "deleted",
  projectId?: string,
  updatedAt?: string
): DaemonSqlWriteEvent {
  const event: DaemonSqlWriteEvent = { kind: daemonKind, id, change };
  if (projectId !== undefined && projectId.length > 0 && projectId !== "default") {
    event.projectId = projectId;
  }
  if (change !== "deleted" && updatedAt !== undefined && updatedAt.length > 0) {
    event.revision = { updatedAt };
  }
  return event;
}

function quoteSqliteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Create a `Repository` backed by `nodetool-daemon`.
 *
 * Requires `client.call()` so `secrets` always route through `secrets.*` RPCs
 * and never touch `nodetool_secrets` over SQL. Uses generic `rows.get`,
 * `rows.list`, and `rows.write` (with change-feed `events`) for supported
 * tables (`workflows`, `assets`, and `jobs` reads) when advertised by the
 * daemon, falling back to `drizzleDaemon` (`sql.v1`) only where generic row
 * operations cannot express the request.
 */
export function createDaemonRepository(
  client: DaemonRepositoryClient,
  options?: DaemonRepositoryOptions
): Repository {
  if (!isFunction(client?.call)) {
    throw new TypeError("createDaemonRepository requires a daemon client with call()");
  }

  const db = drizzleDaemon(client);
  const ownsClient = options?.ownsClient ?? false;
  const localUserId = options?.secretUserId ?? "1";

  const hasGenericWrite = (): boolean => client.capabilities?.has(STORE_GENERIC_CAPABILITY) === true;
  const hasRowsRead = (): boolean =>
    client.capabilities?.has(ROWS_READ_CAPABILITY) === true || hasGenericWrite();

  async function listSecretsRpc(userId: string): Promise<ResourceDocument[]> {
    if (userId !== localUserId) {
      return [];
    }
    const reply = await client.call("secrets.list", {});
    const body = isRecord(reply.result) ? reply.result : {};
    const entries = Array.isArray(body.secrets) ? body.secrets : [];
    const out: ResourceDocument[] = [];
    for (const entry of entries) {
      if (!isRecord(entry) || !isString(entry.name)) {
        continue;
      }
      out.push({
        id: entry.name,
        user_id: userId,
        key: entry.name,
        encrypted_value: "",
        description: "",
        configured: entry.configured === true,
        created_at: "",
        updated_at: ""
      });
    }
    return out;
  }

  async function getSecretRpc(userId: string, id: string): Promise<ResourceDocument | null> {
    if (userId !== localUserId) {
      return null;
    }
    const reply = await client.call("secrets.get", { name: id });
    const body = isRecord(reply.result) ? reply.result : {};
    if (body.value === null || body.value === undefined) {
      return null;
    }
    return {
      id,
      user_id: userId,
      key: id,
      value: String(body.value),
      encrypted_value: "",
      description: "",
      created_at: "",
      updated_at: ""
    };
  }

  async function putSecretRpc(
    userId: string,
    document: Record<string, unknown> & { id?: string }
  ): Promise<ResourceDocument> {
    if (!userId) {
      throw new Error("A resource owner is required");
    }
    if (userId !== localUserId) {
      throw new Error("Daemon secrets are only available for the local owner");
    }
    const name =
      isString(document.key) && document.key.length > 0
        ? document.key
        : isString(document.id) && document.id.length > 0
          ? document.id
          : "";
    if (!name) {
      throw new Error("Secret key is required");
    }
    const value =
      isString(document.value)
        ? document.value
        : isString(document.encrypted_value)
          ? document.encrypted_value
          : "";
    await client.call("secrets.set", { name, value });
    const now = new Date().toISOString();
    return {
      id: name,
      user_id: userId,
      key: name,
      value,
      encrypted_value: "",
      description: isString(document.description) ? document.description : "",
      created_at: now,
      updated_at: now
    };
  }

  async function deleteSecretRpc(userId: string, id: string): Promise<boolean> {
    if (userId !== localUserId) {
      return false;
    }
    try {
      await client.call("secrets.remove", { name: id });
      return true;
    } catch (error) {
      if (isNotFoundError(error)) {
        return false;
      }
      throw error;
    }
  }

  async function listGenericRows(kind: NonSecretResourceKind): Promise<ResourceDocument[]> {
    const daemonKind = DAEMON_ROW_KINDS[kind];
    const useDescriptorList = kind !== "jobs";
    const out: ResourceDocument[] = [];
    let cursor: string | null = null;
    do {
      let params: RowsListDescriptorParams | RowsListLegacyParams;
      if (useDescriptorList) {
        const descriptorParams: RowsListDescriptorParams = {
          kind: daemonKind,
          where: [],
          limit: GENERIC_PAGE_LIMIT
        };
        if (cursor) {
          descriptorParams.cursor = cursor;
        }
        params = descriptorParams;
      } else {
        const query: RowsListLegacyQuery = { limit: GENERIC_PAGE_LIMIT };
        if (cursor) {
          query.cursor = cursor;
        }
        params = { kind: daemonKind, query };
      }
      const reply = await client.call("rows.list", params);
      const body = decodeReplyBody(reply);
      let pageRows: unknown[] = [];
      let next: string | null = null;
      if (Array.isArray(body)) {
        pageRows = body;
      } else if (body !== null) {
        const candidate = Array.isArray(body.rows)
          ? body.rows
          : Object.values(body).find((v) => Array.isArray(v));
        if (Array.isArray(candidate)) {
          pageRows = candidate;
        }
        const rawNext =
          (isRecord(reply.result) ? reply.result.nextCursor : undefined) ??
          body.next ??
          body.next_cursor;
        next = isString(rawNext) && rawNext.length > 0 ? rawNext : null;
      }
      for (const entry of pageRows) {
        if (isRecord(entry)) {
          out.push(normalizeGenericRow(kind, entry));
        }
      }
      cursor = next;
    } while (cursor !== null);
    return out;
  }

  async function getGenericRow(kind: NonSecretResourceKind, id: string): Promise<ResourceDocument | null> {
    const daemonKind = DAEMON_ROW_KINDS[kind];
    const params: Record<string, unknown> =
      kind === "jobs"
        ? { kind: daemonKind, id }
        : {
            kind: daemonKind,
            id,
            columns: Object.values(getTableColumns(sqlTables[kind])).map((c) => c.name)
          };
    let reply: { result: unknown; payload?: Uint8Array };
    try {
      reply = await client.call("rows.get", params);
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
    const body = decodeReplyBody(reply);
    if (!isRecord(body)) {
      return null;
    }
    const unwrapped =
      kind === "workflows" && isRecord(body.workflow)
        ? body.workflow
        : body;
    if (!isString(unwrapped.id)) {
      return null;
    }
    return normalizeGenericRow(kind, unwrapped);
  }

  async function list(kind: ResourceKind, userId: string): Promise<ResourceDocument[]> {
    if (kind === "secrets") {
      return listSecretsRpc(userId);
    }
    if (userId === localUserId && (kind === "jobs" ? hasRowsRead() : hasGenericWrite())) {
      return listGenericRows(kind);
    }
    const table = sqlTables[kind];
    return db.select().from(table).where(eq(table.user_id, userId)).all();
  }

  async function get(kind: ResourceKind, userId: string, id: string): Promise<ResourceDocument | null> {
    if (kind === "secrets") {
      return getSecretRpc(userId, id);
    }
    if (!/^[0-9a-f]{12}$/.test(id)) {
      if (userId === localUserId && (kind === "jobs" ? hasRowsRead() : hasGenericWrite())) {
        return getGenericRow(kind, id);
      }
      const table = sqlTables[kind];
      const rows = await db
        .select()
        .from(table)
        .where(and(eq(table.user_id, userId), eq(table.id, id)))
        .limit(1)
        .all();
      return rows[0] ?? null;
    }
    return resolveResourceId(await list(kind, userId), id);
  }

  return {
    list,
    get,
    async put(kind, userId, document) {
      if (kind === "secrets") {
        return putSecretRpc(userId, document);
      }
      if (!userId) {
        throw new Error("A resource owner is required");
      }
      const existing = document.id ? await get(kind, userId, document.id) : null;
      const id = existing?.id ?? document.id ?? randomHex16();
      if (
        document.updated_at !== undefined &&
        document.updated_at !== null &&
        document.updated_at !== "" &&
        !isString(document.updated_at)
      ) {
        throw new RepositoryValidationError("updated_at must be a valid ISO-8601 timestamp string");
      }
      const callerUpdatedAt =
        isString(document.updated_at) && document.updated_at.length > 0
          ? document.updated_at
          : undefined;
      const expectedUpdatedAt =
        callerUpdatedAt ?? (isString(existing?.updated_at) ? existing.updated_at : undefined);
      const now = nextMonotonicRevision(callerUpdatedAt, existing?.updated_at);
      // An explicit workflow base revision (from PUT's read snapshot) is strictly an update:
      // if the workflow was concurrently deleted, return 404 rather than resurrecting it.
      if (kind === "workflows" && callerUpdatedAt !== undefined && !existing) {
        throw new RepositoryNotFoundError("Workflow not found");
      }
      const data: ResourceDocument = {
        ...existing,
        ...document,
        id,
        user_id: userId,
        created_at: existing?.created_at ?? now,
        updated_at: now
      };

      const genericKind = genericWriteKindFor(kind);
      if (userId === localUserId && genericKind && hasGenericWrite()) {
        const mutationId = randomHex16();
        const mode = existing ? "patch" : "put";
        const encoded = encodeGenericWriteValues(kind as "workflows" | "assets", genericKind, data, mode);
        const expectRevision =
          mode === "patch" &&
          REVISIONED_GENERIC_KINDS.has(genericKind) &&
          expectedUpdatedAt !== undefined
            ? { updated_at: expectedUpdatedAt }
            : undefined;
        let op: GenericPatchOp | GenericPutOp;
        if (mode === "patch") {
          const patchOp: GenericPatchOp = {
            patch: genericKind,
            id,
            set: encoded
          };
          if (expectRevision) {
            patchOp.expect = expectRevision;
          }
          op = patchOp;
        } else {
          op = { put: genericKind, values: encoded };
        }
        const event = buildWriteEvent(
          genericKind,
          id,
          existing ? "updated" : "created",
          readProjectId(data),
          now
        );
        let reply: DaemonRpcReply;
        try {
          reply = await client.call("rows.write", {
            mutationId,
            ops: [op],
            events: [event]
          });
        } catch (error) {
          // Only map insert PK collisions to owner error; map revision CAS conflicts to 409 CONFLICT
          // and concurrent deletes to 404 NOT_FOUND on revisioned patch.
          if (mode === "put" && isConflictError(error)) {
            throw new Error("Resource ID is already owned by another user");
          }
          if (mode === "patch" && REVISIONED_GENERIC_KINDS.has(genericKind)) {
            if (isConflictError(error)) {
              throw toRepositoryConflictError(error);
            }
            if (isNotFoundError(error)) {
              throw new RepositoryNotFoundError("Workflow not found");
            }
          }
          throw error;
        }
        const body = decodeReplyBody(reply);
        const results = isRecord(body) && Array.isArray(body.results) ? body.results : null;
        const written = results && isRecord(results[0]) ? results[0] : null;
        if (written && isString(written.id)) {
          return normalizeGenericRow(kind, written);
        }
        const saved = await get(kind, userId, id);
        if (!saved) {
          throw new Error("Resource ID is already owned by another user");
        }
        return saved;
      }

      const table = sqlTables[kind];
      const columns = getTableColumns(table);
      const values: Array<{ name: string; value: unknown }> = [];
      for (const [key, column] of Object.entries(columns)) {
        if (!(key in data)) {
          continue;
        }
        const value = data[key];
        values.push({
          name: column.name,
          value: value == null ? null : column.mapToDriverValue(value)
        });
      }
      const tableName = getTableConfig(table).name;
      const isRevisionedSqlUpdate =
        kind === "workflows" && existing !== null && expectedUpdatedAt !== undefined;
      if (isRevisionedSqlUpdate && existing.updated_at !== expectedUpdatedAt) {
        throw new RepositoryConflictError("Workflow revision conflict", {
          current: { updated_at: existing.updated_at }
        });
      }
      if (userId === localUserId) {
        const qTable = quoteSqliteIdentifier(tableName);
        if (isRevisionedSqlUpdate) {
          const updateCols = values.filter(
            ({ name }) => name !== "id" && name !== "user_id" && name !== "created_at"
          );
          const setClause = updateCols
            .map(({ name }) => `${quoteSqliteIdentifier(name)} = ?`)
            .join(", ");
          const statement = `UPDATE ${qTable} SET ${setClause} WHERE id = ? AND user_id = ? AND updated_at = ?`;
          const params = normalizeDaemonSqlParams([
            ...updateCols.map(({ value }) => value),
            id,
            userId,
            expectedUpdatedAt
          ]);
          const event = buildWriteEvent(
            DAEMON_ROW_KINDS[kind],
            id,
            "updated",
            readProjectId(data),
            now
          );
          const tx = await client.sqlTxBegin();
          let updatedChanges: number;
          try {
            const res = await client.sqlExec(statement, params, { txId: tx.txId });
            updatedChanges = res.changes;
            if (updatedChanges === 0) {
              await client.sqlTxRollback(tx.txId);
            } else {
              await client.sqlTxCommit(tx.txId, { events: [event] });
            }
          } catch (error) {
            try {
              await client.sqlTxRollback(tx.txId);
            } catch {
              // Ignore secondary rollback failure if SQLite already closed the tx.
            }
            throw error;
          }
          if (updatedChanges === 0) {
            const current = await get(kind, userId, id);
            if (!current) {
              throw new RepositoryNotFoundError("Workflow not found");
            }
            throw new RepositoryConflictError("Workflow revision conflict", {
              current: { updated_at: current.updated_at }
            });
          }
        } else {
          const colNames = values.map(({ name }) => quoteSqliteIdentifier(name)).join(", ");
          const placeholders = values.map(() => "?").join(", ");
          const updateClauses = values
            .filter(({ name }) => name !== "id" && name !== "created_at")
            .map(({ name }) => `${quoteSqliteIdentifier(name)} = excluded.${quoteSqliteIdentifier(name)}`)
            .join(", ");
          const statement = `INSERT INTO ${qTable} (${colNames}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updateClauses} WHERE ${qTable}.user_id = ?`;
          const params = normalizeDaemonSqlParams([...values.map(({ value }) => value), userId]);
          const event = buildWriteEvent(
            DAEMON_ROW_KINDS[kind],
            id,
            existing ? "updated" : "created",
            readProjectId(data),
            now
          );
          await client.sqlExec(statement, params, { events: [event] });
        }
      } else if (isRevisionedSqlUpdate) {
        const updateCols = values.filter(
          ({ name }) => name !== "id" && name !== "user_id" && name !== "created_at"
        );
        const assignments = sql.join(
          updateCols.map(({ name, value }) => sql`${sql.identifier(name)} = ${value}`),
          sql`, `
        );
        const res = await db.run(
          sql`UPDATE ${sql.identifier(tableName)} SET ${assignments} WHERE id = ${id} AND user_id = ${userId} AND updated_at = ${expectedUpdatedAt}`
        );
        if (res.changes === 0) {
          const current = await get(kind, userId, id);
          if (!current) {
            throw new RepositoryNotFoundError("Workflow not found");
          }
          throw new RepositoryConflictError("Workflow revision conflict", {
            current: { updated_at: current.updated_at }
          });
        }
      } else {
        const names = sql.join(
          values.map(({ name }) => sql.identifier(name)),
          sql`, `
        );
        const parameters = sql.join(
          values.map(({ value }) => sql`${value}`),
          sql`, `
        );
        const updates = sql.join(
          values
            .filter(({ name }) => name !== "id" && name !== "created_at")
            .map(({ name }) => sql`${sql.identifier(name)} = excluded.${sql.identifier(name)}`),
          sql`, `
        );
        await db.run(
          sql`INSERT INTO ${sql.identifier(tableName)} (${names}) VALUES (${parameters}) ON CONFLICT(id) DO UPDATE SET ${updates} WHERE ${sql.identifier(tableName)}.user_id = ${userId}`
        );
      }
      const saved = await get(kind, userId, id);
      if (!saved) {
        throw new Error("Resource ID is already owned by another user");
      }
      return saved;
    },
    async delete(kind, userId, id) {
      if (kind === "secrets") {
        return deleteSecretRpc(userId, id);
      }
      const existing = await get(kind, userId, id);
      if (!existing) {
        return false;
      }
      const genericKind = genericWriteKindFor(kind);
      if (userId === localUserId && genericKind && hasGenericWrite()) {
        const mutationId = randomHex16();
        const event = buildWriteEvent(genericKind, existing.id, "deleted", readProjectId(existing));
        const expectRevision =
          REVISIONED_GENERIC_KINDS.has(genericKind) && isString(existing.updated_at)
            ? { updated_at: existing.updated_at }
            : undefined;
        const deleteOp: GenericDeleteOp = {
          delete: genericKind,
          id: existing.id
        };
        if (expectRevision) {
          deleteOp.expect = expectRevision;
        }
        try {
          await client.call("rows.write", {
            mutationId,
            ops: [deleteOp],
            events: [event]
          });
          return true;
        } catch (error) {
          if (isNotFoundError(error)) {
            return false;
          }
          if (REVISIONED_GENERIC_KINDS.has(genericKind) && isConflictError(error)) {
            throw toRepositoryConflictError(error);
          }
          throw error;
        }
      }
      const table = sqlTables[kind];
      const isRevisionedSqlDelete = kind === "workflows" && isString(existing.updated_at);
      if (userId === localUserId) {
        const tableName = quoteSqliteIdentifier(getTableConfig(table).name);
        const event = buildWriteEvent(
          DAEMON_ROW_KINDS[kind],
          existing.id,
          "deleted",
          readProjectId(existing)
        );
        if (isRevisionedSqlDelete) {
          const tx = await client.sqlTxBegin();
          let deletedChanges: number;
          try {
            const res = await client.sqlExec(
              `DELETE FROM ${tableName} WHERE id = ? AND user_id = ? AND updated_at = ?`,
              [existing.id, userId, existing.updated_at],
              { txId: tx.txId }
            );
            deletedChanges = res.changes;
            if (deletedChanges === 0) {
              await client.sqlTxRollback(tx.txId);
            } else {
              await client.sqlTxCommit(tx.txId, { events: [event] });
            }
          } catch (error) {
            try {
              await client.sqlTxRollback(tx.txId);
            } catch {
              // Ignore secondary rollback failure if SQLite already closed the tx.
            }
            throw error;
          }
          if (deletedChanges === 0) {
            const current = await get(kind, userId, existing.id);
            if (current) {
              throw new RepositoryConflictError("Workflow revision conflict", {
                current: { updated_at: current.updated_at }
              });
            }
            return false;
          }
          return true;
        }
        await client.sqlExec(`DELETE FROM ${tableName} WHERE id = ? AND user_id = ?`, [existing.id, userId], {
          events: [event]
        });
        return true;
      }
      if (isRevisionedSqlDelete) {
        const tableName = getTableConfig(table).name;
        const res = await db.run(
          sql`DELETE FROM ${sql.identifier(tableName)} WHERE id = ${existing.id} AND user_id = ${userId} AND updated_at = ${existing.updated_at}`
        );
        if (res.changes === 0) {
          const current = await get(kind, userId, existing.id);
          if (current) {
            throw new RepositoryConflictError("Workflow revision conflict", {
              current: { updated_at: current.updated_at }
            });
          }
          return false;
        }
        return true;
      }
      await db
        .delete(table)
        .where(and(eq(table.id, existing.id), eq(table.user_id, userId)))
        .run();
      return true;
    },
    async close() {
      if (ownsClient) {
        await client.close?.();
      }
    }
  };
}
