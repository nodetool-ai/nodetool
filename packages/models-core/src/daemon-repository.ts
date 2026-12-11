import { randomBytes } from "node:crypto";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import {
  assets,
  jobs,
  resolveResourceId,
  workflows,
  type Repository,
  type ResourceDocument,
  type ResourceKind
} from "./index.js";
import {
  drizzleDaemon,
  normalizeDaemonSqlParams,
  type DaemonSqlClient,
  type DaemonSqlWriteEvent
} from "./daemon-sqlite.js";

/** Non-secret SQL fallback tables (`nodetool_secrets` is NEVER accessed over SQL). */
const sqlTables = { workflows, assets, jobs } as const;
type NonSecretResourceKind = keyof typeof sqlTables;

const GENERIC_WRITE_KINDS: Readonly<Partial<Record<NonSecretResourceKind, "workflow" | "asset">>> = {
  workflows: "workflow",
  assets: "asset"
};

const REVISIONED_GENERIC_KINDS = new Set<"workflow" | "asset">(["workflow"]);

const DAEMON_ROW_KINDS: Readonly<Record<NonSecretResourceKind, "workflow" | "asset" | "job">> = {
  workflows: "workflow",
  assets: "asset",
  jobs: "job"
};

const GENERIC_FIXED_COLUMNS = new Set(["id", "user_id"]);
const GENERIC_JSON_COLUMNS: Readonly<Record<"workflow" | "asset", ReadonlySet<string>>> = {
  workflow: new Set(["tags", "graph", "settings", "app_doc"]),
  asset: new Set(["metadata"])
};
const GENERIC_BOOLEAN_COLUMNS: Readonly<Record<"workflow" | "asset", ReadonlySet<string>>> = {
  workflow: new Set(["receive_clipboard"]),
  asset: new Set(["favorite"])
};

const STORE_GENERIC_CAPABILITY = "store.generic.v1";
const ROWS_READ_CAPABILITY = "rows.read.v1";
const GENERIC_PAGE_LIMIT = 1000;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface DaemonRepositoryClient extends DaemonSqlClient {
  /** Required RPC bridge used for `secrets.*` and generic `rows.*` operations. */
  call(
    method: string,
    params?: unknown,
    payload?: Uint8Array
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorCodeOf(error: unknown): string | null {
  return isRecord(error) && typeof error.code === "string" ? error.code : null;
}

function isNotFoundError(error: unknown): boolean {
  return errorCodeOf(error) === "not_found";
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
  readonly data?: unknown;
  readonly details?: unknown;

  constructor(message: string, data?: unknown) {
    super(message);
    this.name = "RepositoryConflictError";
    if (data !== undefined) {
      this.data = data;
      this.details = data;
    }
  }
}

function conflictDetailsOf(error: unknown): unknown {
  if (!isRecord(error)) {
    return undefined;
  }
  if (error.details !== undefined) {
    return error.details;
  }
  if (error.data !== undefined) {
    return error.data;
  }
  return undefined;
}

function toRepositoryConflictError(error: unknown): RepositoryConflictError {
  const message =
    error instanceof Error && error.message.length > 0
      ? error.message
      : "Resource revision conflict";
  return new RepositoryConflictError(message, conflictDetailsOf(error));
}

function isConflictError(error: unknown): boolean {
  return errorCodeOf(error) === "conflict";
}

function decodePayload(reply: { result: unknown; payload?: Uint8Array }): unknown {
  if (reply.payload !== undefined && reply.payload.byteLength > 0) {
    return JSON.parse(utf8Decoder.decode(reply.payload));
  }
  return undefined;
}

function normalizeGenericRow(
  kind: NonSecretResourceKind,
  raw: Record<string, unknown>
): ResourceDocument {
  const table = sqlTables[kind];
  const columns = getTableColumns(table);
  const out: Record<string, unknown> = { ...raw };
  const daemonKind = GENERIC_WRITE_KINDS[kind];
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
      if (typeof value === "string") {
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
      out[key] = typeof value === "boolean" ? value : Boolean(value);
      continue;
    }
    out[key] = value;
  }
  return out as ResourceDocument;
}

function encodeGenericWriteValues(
  kind: "workflows" | "assets",
  daemonKind: "workflow" | "asset",
  data: ResourceDocument,
  mode: "put" | "patch"
): Record<string, unknown> {
  const table = sqlTables[kind];
  const columns = getTableColumns(table);
  const jsonCols = GENERIC_JSON_COLUMNS[daemonKind];
  const boolCols = GENERIC_BOOLEAN_COLUMNS[daemonKind];
  const out: Record<string, unknown> = {};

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
      if (typeof value === "string") {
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
    if (typeof previous !== "string") {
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

function buildWriteEvent(
  daemonKind: "workflow" | "asset" | "job",
  id: string,
  change: "created" | "updated" | "deleted",
  projectId: unknown,
  updatedAt?: string
): DaemonSqlWriteEvent {
  const event: DaemonSqlWriteEvent = { kind: daemonKind, id, change };
  if (typeof projectId === "string" && projectId.length > 0 && projectId !== "default") {
    event.projectId = projectId;
  }
  if (change !== "deleted" && typeof updatedAt === "string" && updatedAt.length > 0) {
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
  if (typeof client?.call !== "function") {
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
      if (!isRecord(entry) || typeof entry.name !== "string") {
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
      typeof document.key === "string" && document.key.length > 0
        ? document.key
        : typeof document.id === "string" && document.id.length > 0
          ? document.id
          : "";
    if (!name) {
      throw new Error("Secret key is required");
    }
    const value =
      typeof document.value === "string"
        ? document.value
        : typeof document.encrypted_value === "string"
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
      description: typeof document.description === "string" ? document.description : "",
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
      const params: Record<string, unknown> = useDescriptorList
        ? { kind: daemonKind, where: [], limit: GENERIC_PAGE_LIMIT, ...(cursor ? { cursor } : {}) }
        : { kind: daemonKind, query: { limit: GENERIC_PAGE_LIMIT, ...(cursor ? { cursor } : {}) } };
      const reply = await client.call("rows.list", params);
      const payload = decodePayload(reply);
      const body = payload !== undefined ? payload : reply.result;
      let pageRows: unknown[] = [];
      let next: string | null = null;
      if (Array.isArray(body)) {
        pageRows = body;
      } else if (isRecord(body)) {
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
        next = typeof rawNext === "string" && rawNext.length > 0 ? rawNext : null;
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
    const payload = decodePayload(reply);
    const body = payload !== undefined ? payload : reply.result;
    if (!isRecord(body)) {
      return null;
    }
    const unwrapped =
      kind === "workflows" && isRecord(body.workflow)
        ? body.workflow
        : body;
    if (typeof unwrapped.id !== "string") {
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
      const id = existing?.id ?? document.id ?? randomBytes(16).toString("hex");
      if (
        document.updated_at !== undefined &&
        document.updated_at !== null &&
        document.updated_at !== "" &&
        typeof document.updated_at !== "string"
      ) {
        throw new RepositoryValidationError("updated_at must be a valid ISO-8601 timestamp string");
      }
      const callerUpdatedAt =
        typeof document.updated_at === "string" && document.updated_at.length > 0
          ? document.updated_at
          : undefined;
      const expectedUpdatedAt =
        callerUpdatedAt ?? (typeof existing?.updated_at === "string" ? existing.updated_at : undefined);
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

      const genericKind = GENERIC_WRITE_KINDS[kind];
      if (userId === localUserId && genericKind && hasGenericWrite()) {
        const mutationId = randomBytes(16).toString("hex");
        const mode = existing ? "patch" : "put";
        const encoded = encodeGenericWriteValues(kind as "workflows" | "assets", genericKind, data, mode);
        const expectRevision =
          mode === "patch" &&
          REVISIONED_GENERIC_KINDS.has(genericKind) &&
          expectedUpdatedAt !== undefined
            ? { updated_at: expectedUpdatedAt }
            : undefined;
        const op =
          mode === "patch"
            ? {
                patch: genericKind,
                id,
                ...(expectRevision ? { expect: expectRevision } : {}),
                set: encoded
              }
            : { put: genericKind, values: encoded };
        const event = buildWriteEvent(
          genericKind,
          id,
          existing ? "updated" : "created",
          data.project_id,
          now
        );
        let reply: { result: unknown; payload?: Uint8Array };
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
        const payload = decodePayload(reply);
        const body = payload !== undefined ? payload : reply.result;
        const results = isRecord(body) && Array.isArray(body.results) ? body.results : null;
        const written = results && isRecord(results[0]) ? results[0] : null;
        if (written && typeof written.id === "string") {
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
            data.project_id,
            now
          );
          const tx = await client.sqlTxBegin();
          let updatedChanges = 0;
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
            data.project_id,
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
      const genericKind = GENERIC_WRITE_KINDS[kind];
      if (userId === localUserId && genericKind && hasGenericWrite()) {
        const mutationId = randomBytes(16).toString("hex");
        const event = buildWriteEvent(genericKind, existing.id, "deleted", existing.project_id);
        const expectRevision =
          REVISIONED_GENERIC_KINDS.has(genericKind) && typeof existing.updated_at === "string"
            ? { updated_at: existing.updated_at }
            : undefined;
        try {
          await client.call("rows.write", {
            mutationId,
            ops: [
              {
                delete: genericKind,
                id: existing.id,
                ...(expectRevision ? { expect: expectRevision } : {})
              }
            ],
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
      const isRevisionedSqlDelete = kind === "workflows" && typeof existing.updated_at === "string";
      if (userId === localUserId) {
        const tableName = quoteSqliteIdentifier(getTableConfig(table).name);
        const event = buildWriteEvent(DAEMON_ROW_KINDS[kind], existing.id, "deleted", existing.project_id);
        if (isRevisionedSqlDelete) {
          const tx = await client.sqlTxBegin();
          let deletedChanges = 0;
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
