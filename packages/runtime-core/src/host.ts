import type { ZodType } from "zod";
import { isObjectLike } from "@nodetool-ai/protocol";
import {
  assetPut,
  assetQuery,
  assetRow,
  settingQuery,
  settingRow,
  storyboardCreate,
  storyboardPatch,
  storyboardQuery,
  storyboardRow,
  type AssetPut,
  type AssetQuery,
  type AssetRow,
  type SettingQuery,
  type SettingRow,
  type StoryboardCreate,
  type StoryboardPatch,
  type StoryboardQuery,
  type StoryboardRow
} from "@nodetool-ai/protocol/api-schemas/host.js";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { Workspace } from "./workspace.js";

export {
  assetPut,
  assetQuery,
  assetRow,
  settingQuery,
  settingRow,
  storyboardCreate,
  storyboardPatch,
  storyboardQuery,
  storyboardRow
};
export type {
  AssetPut,
  AssetQuery,
  AssetRow,
  SettingQuery,
  SettingRow,
  StoryboardCreate,
  StoryboardPatch,
  StoryboardQuery,
  StoryboardRow
};

export type HostErrorCode =
  | "not_found" // update or delete of a missing or foreign row
  | "not_granted" // the backend does not serve this namespace or root
  | "conflict" // baseUpdatedAt is behind the stored row
  | "invalid" // input failed its schema
  | "cancelled"; // the run's signal fired

export type HostBackend =
  | "server-context"
  | "native"
  | "server-client"
  | "fake";

const HOST_ERROR_BRAND = Symbol.for("nodetool.HostError");

export class HostError extends Error {
  readonly [HOST_ERROR_BRAND] = true;

  constructor(
    readonly code: HostErrorCode,
    message: string,
    readonly backend: HostBackend
  ) {
    super(message);
    this.name = "HostError";
  }
}

/**
 * Type guard recognizing {@link HostError} instances even across separate
 * module realms (such as Vitest loading `src` alongside built `dist`).
 */
export function isHostError(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Type guards intentionally narrow caught unknown errors.
  value: unknown
): value is HostError {
  return isObjectLike(value) && HOST_ERROR_BRAND in value;
}

export interface Page<Row> {
  rows: Row[];
  next: string | null;
}

export interface Collection<Row, Create, Patch, Query> {
  get(id: string): Promise<Row | null>;
  list(query?: Query, cursor?: string | null): Promise<Page<Row>>;
  create(input: Create): Promise<Row>;
  update(id: string, patch: Patch): Promise<Row>;
  delete(id: string): Promise<void>;
}

export interface ReadOnlyCollection<Row, Query> {
  get(id: string): Promise<Row | null>;
  list(query?: Query, cursor?: string | null): Promise<Page<Row>>;
}

export interface Host {
  readonly backend: HostBackend;
  readonly io: HostIo;
  readonly db: HostDb;
  readonly storage: HostStorage;
  readonly secrets: HostSecrets;
}

export type HostFileRoot = "project" | "scratch";

export interface HostIo {
  /**
   * A root of files. "project" is the run's project folder, "scratch" a
   * folder that exists for the run and is removed when it ends.
   */
  files(root: HostFileRoot): Workspace;
}

export interface HostDb {
  readonly assets: ReadOnlyCollection<AssetRow, AssetQuery>;
  readonly storyboards: Collection<
    StoryboardRow,
    StoryboardCreate,
    StoryboardPatch,
    StoryboardQuery
  >;
  readonly settings: ReadOnlyCollection<SettingRow, SettingQuery>;
}

export interface HostStorage {
  readonly assets: {
    put(bytes: Uint8Array, meta: AssetPut): Promise<AssetRow>;
    read(id: string): Promise<Uint8Array | null>;
  };
}

export interface HostSecrets {
  get(key: string): Promise<string | null>;
  setting(key: string): Promise<string | null>;
}

/** Throw `HostError("cancelled")` when `signal` has aborted. */
export function assertHostNotCancelled(
  signal: AbortSignal | undefined,
  backend: HostBackend
): void {
  if (signal?.aborted) {
    throw new HostError(
      "cancelled",
      `Host operation cancelled (${backend})`,
      backend
    );
  }
}

/** Run an async operation while checking `signal` both before and after. */
export async function runHostOp<T>(
  signal: AbortSignal | undefined,
  backend: HostBackend,
  fn: () => Promise<T>
): Promise<T> {
  assertHostNotCancelled(signal, backend);
  const result = await fn();
  assertHostNotCancelled(signal, backend);
  return result;
}

/** Parse input with a Zod schema, mapping failures to `HostError("invalid")`. */
export function parseHostSchema<Out, In>(
  schema: ZodType<Out, In>,
  value: In,
  backend: HostBackend
): Out {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        return `${path}${issue.message}`;
      })
      .join("; ");
    throw new HostError("invalid", detail || "Invalid input", backend);
  }
  return parsed.data;
}

/** Validate a non-empty resource id, throwing `HostError("invalid")` on failure. */
export function parseHostId(id: string, backend: HostBackend): string {
  if (!id || id.trim().length === 0) {
    throw new HostError("invalid", "id must be a non-empty string", backend);
  }
  return id;
}

/** Deep-clone a row through JSON so no Date, Buffer, or class instance crosses the boundary. */
export function toPlainJson<T>(value: T): T {
  // SAFETY: JSON round-trip preserves the value's structural JSON shape while
  // stripping class prototypes and undefined properties.
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Validate and normalize an asset row, dropping URL/proxy fields. */
export function normalizeHostAssetRow(
  raw: AssetRow,
  backend: HostBackend
): AssetRow {
  const plain = toPlainJson(raw);
  const parsed = assetRow.safeParse(plain);
  if (!parsed.success) {
    throw new HostError(
      "invalid",
      `Asset row failed schema validation: ${parsed.error.message}`,
      backend
    );
  }
  return parsed.data;
}

/** Validate and normalize a storyboard row as plain JSON. */
export function normalizeHostStoryboardRow(
  raw: StoryboardRow,
  backend: HostBackend
): StoryboardRow {
  const plain = toPlainJson(raw);
  const parsed = storyboardRow.safeParse(plain);
  if (!parsed.success) {
    throw new HostError(
      "invalid",
      `Storyboard row failed schema validation: ${parsed.error.message}`,
      backend
    );
  }
  return parsed.data;
}

/** Validate and normalize a setting row as plain JSON. */
export function normalizeHostSettingRow(
  raw: SettingRow,
  backend: HostBackend
): SettingRow {
  const plain = toPlainJson(raw);
  const parsed = settingRow.safeParse(plain);
  if (!parsed.success) {
    throw new HostError(
      "invalid",
      `Setting row failed schema validation: ${parsed.error.message}`,
      backend
    );
  }
  return parsed.data;
}

/** Default empty storyboard document used when `create` omits `document`. */
export function emptyHostStoryboardDocument(): StoryboardDocumentSchema {
  return {
    screenplay: null,
    shots: [],
    brief: "",
    style: "",
    entityIds: [],
    aspectRatio: "16:9",
    setupStage: "done",
    genre: "",
    directorModel: null,
    imageModel: null,
    videoModel: null
  };
}

/**
 * Cursor-paginate an ordered array of rows by row key. `cursor` is the key of
 * the last row returned by the previous page.
 */
export function paginateHostRows<Row>(
  allRows: readonly Row[],
  getKey: (row: Row) => string,
  limit: number,
  cursor: string | null | undefined,
  backend: HostBackend
): Page<Row> {
  let start = 0;
  if (cursor) {
    const index = allRows.findIndex((row) => getKey(row) === cursor);
    if (index < 0) {
      throw new HostError(
        "invalid",
        `Unknown pagination cursor: ${cursor}`,
        backend
      );
    }
    start = index + 1;
  }
  const rows = allRows.slice(start, start + limit);
  const hasMore = start + rows.length < allRows.length;
  const lastRow = rows[rows.length - 1];
  return {
    rows,
    next: hasMore && lastRow ? getKey(lastRow) : null
  };
}

/** Build a standard `not_granted` error naming the backend and resource. */
export function notGrantedError(
  what: string,
  backend: HostBackend
): HostError {
  return new HostError(
    "not_granted",
    `${what} is not granted on backend "${backend}"`,
    backend
  );
}
