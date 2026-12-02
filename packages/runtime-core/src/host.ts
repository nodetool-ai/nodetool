import type { ZodType } from "zod";
import { isObjectLike } from "@nodetool-ai/protocol";
import {
  assetPut,
  assetQuery,
  assetRow,
  entityCreate,
  entityKindSchema,
  entityPatch,
  entityQuery,
  entityRow,
  entitySourceSchema,
  imageDocumentCreate,
  imageDocumentPatch,
  imageDocumentQuery,
  imageDocumentRow,
  scriptCreate,
  scriptPatch,
  scriptQuery,
  scriptRow,
  settingQuery,
  settingRow,
  storyboardCreate,
  storyboardPatch,
  storyboardQuery,
  storyboardRow,
  timelineSequenceCreate,
  timelineSequencePatch,
  timelineSequenceQuery,
  timelineSequenceRow,
  type AssetPut,
  type AssetQuery,
  type AssetRow,
  type EntityCreate,
  type EntityPatch,
  type EntityQuery,
  type EntityRow,
  type ImageDocumentCreate,
  type ImageDocumentPatch,
  type ImageDocumentQuery,
  type ImageDocumentRow,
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
} from "@nodetool-ai/protocol/api-schemas/host.js";
import type { ScriptDocumentSchema } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { ImageDocumentData } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type { Workspace } from "./workspace.js";

export {
  assetPut,
  assetQuery,
  assetRow,
  entityCreate,
  entityKindSchema,
  entityPatch,
  entityQuery,
  entityRow,
  entitySourceSchema,
  imageDocumentCreate,
  imageDocumentPatch,
  imageDocumentQuery,
  imageDocumentRow,
  scriptCreate,
  scriptPatch,
  scriptQuery,
  scriptRow,
  settingQuery,
  settingRow,
  storyboardCreate,
  storyboardPatch,
  storyboardQuery,
  storyboardRow,
  timelineSequenceCreate,
  timelineSequencePatch,
  timelineSequenceQuery,
  timelineSequenceRow
};
export type {
  AssetPut,
  AssetQuery,
  AssetRow,
  EntityCreate,
  EntityPatch,
  EntityQuery,
  EntityRow,
  ImageDocumentCreate,
  ImageDocumentPatch,
  ImageDocumentQuery,
  ImageDocumentRow,
  ScriptCreate,
  ScriptPatch,
  ScriptQuery,
  ScriptRow,
  SettingQuery,
  SettingRow,
  StoryboardCreate,
  StoryboardPatch,
  StoryboardQuery,
  StoryboardRow,
  TimelineSequenceCreate,
  TimelineSequencePatch,
  TimelineSequenceQuery,
  TimelineSequenceRow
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

export type HostFetchAuth = `provider:${string}`;

export interface HostFetchInit {
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  redirect?: RequestRedirect;
  signal?: AbortSignal;
  /**
   * Ask the host to inject credentials for a registered provider (`provider:<id>`)
   * so API keys never reach node code.
   */
  auth?: HostFetchAuth;
}

export interface HostIo {
  /**
   * A root of files. "project" is the run's project folder, "scratch" a
   * folder that exists for the run and is removed when it ends.
   */
  files(root: HostFileRoot): Workspace;
  /**
   * WHATWG `fetch` with SSRF protection (`safeFetch` policy) and optional
   * host-injected provider credentials (`auth: "provider:<id>"`).
   */
  readonly fetch: (
    input: string | URL,
    init?: HostFetchInit
  ) => Promise<Response>;
}

export interface HostDb {
  readonly assets: ReadOnlyCollection<AssetRow, AssetQuery>;
  readonly storyboards: Collection<
    StoryboardRow,
    StoryboardCreate,
    StoryboardPatch,
    StoryboardQuery
  >;
  readonly scripts: Collection<
    ScriptRow,
    ScriptCreate,
    ScriptPatch,
    ScriptQuery
  >;
  readonly timelineSequences: Collection<
    TimelineSequenceRow,
    TimelineSequenceCreate,
    TimelineSequencePatch,
    TimelineSequenceQuery
  >;
  readonly imageDocuments: Collection<
    ImageDocumentRow,
    ImageDocumentCreate,
    ImageDocumentPatch,
    ImageDocumentQuery
  >;
  readonly entities: Collection<
    EntityRow,
    EntityCreate,
    EntityPatch,
    EntityQuery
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

interface PartialShotLike {
  type?: string;
  action?: string;
  status?: string;
}

function fillLegacyShotDefaults(shots: readonly PartialShotLike[]): void {
  for (const shot of shots) {
    if (!shot) continue;
    if (shot.type === undefined) shot.type = "shot";
    if (shot.action === undefined) shot.action = "";
    if (shot.status === undefined) shot.status = "planned";
  }
}

/** Validate and normalize a storyboard row as plain JSON. */
export function normalizeHostStoryboardRow(
  raw: StoryboardRow,
  backend: HostBackend
): StoryboardRow {
  const plain = toPlainJson(raw);
  if (plain && plain.document) {
    const doc = plain.document as StoryboardDocumentSchema & {
      brief?: string;
      style?: string;
      aspectRatio?: string;
      directorModel?: StoryboardDocumentSchema["directorModel"];
      imageModel?: StoryboardDocumentSchema["imageModel"];
      videoModel?: StoryboardDocumentSchema["videoModel"];
      screenplay?: {
        type?: string;
        id?: string;
        title?: string;
        shots?: PartialShotLike[];
      } | null;
      shots?: PartialShotLike[];
    };
    if (doc.brief === undefined) doc.brief = "";
    if (doc.style === undefined) doc.style = "";
    if (doc.aspectRatio === undefined) doc.aspectRatio = "16:9";
    if (doc.directorModel === undefined) doc.directorModel = null;
    if (doc.imageModel === undefined) doc.imageModel = null;
    if (doc.videoModel === undefined) doc.videoModel = null;
    if (Array.isArray(doc.shots)) {
      fillLegacyShotDefaults(doc.shots);
    }
    if (doc.screenplay) {
      if (doc.screenplay.type === undefined) doc.screenplay.type = "screenplay";
      if (doc.screenplay.id === undefined) doc.screenplay.id = "";
      if (doc.screenplay.title === undefined) doc.screenplay.title = "";
      if (Array.isArray(doc.screenplay.shots)) {
        fillLegacyShotDefaults(doc.screenplay.shots);
      }
    }
  }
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

/** Validate and normalize a script row as plain JSON. */
export function normalizeHostScriptRow(
  raw: ScriptRow,
  backend: HostBackend
): ScriptRow {
  const plain = toPlainJson(raw);
  if (plain && plain.document && Array.isArray(plain.document.sections)) {
    const fallbackCreatedAt =
      typeof plain.createdAt === "string" ? plain.createdAt : "";
    for (const section of plain.document.sections) {
      if (!section || !Array.isArray(section.lines)) continue;
      for (const line of section.lines) {
        if (!line || !Array.isArray(line.takes)) continue;
        for (const take of line.takes) {
          if (take && (take.createdAt as string | undefined) === undefined) {
            take.createdAt = fallbackCreatedAt;
          }
        }
      }
    }
  }
  const parsed = scriptRow.safeParse(plain);
  if (!parsed.success) {
    throw new HostError(
      "invalid",
      `Script row failed schema validation: ${parsed.error.message}`,
      backend
    );
  }
  return parsed.data;
}

/** Validate and normalize a timeline sequence row as plain JSON. */
export function normalizeHostTimelineSequenceRow(
  raw: TimelineSequenceRow,
  backend: HostBackend
): TimelineSequenceRow {
  const plain = toPlainJson(raw);
  const parsed = timelineSequenceRow.safeParse(plain);
  if (!parsed.success) {
    throw new HostError(
      "invalid",
      `Timeline sequence row failed schema validation: ${parsed.error.message}`,
      backend
    );
  }
  return parsed.data;
}

/** Validate and normalize an image document row as plain JSON. */
export function normalizeHostImageDocumentRow(
  raw: ImageDocumentRow,
  backend: HostBackend
): ImageDocumentRow {
  const plain = toPlainJson(raw);
  if (
    plain &&
    plain.document &&
    plain.document.sketch &&
    (plain.document.sketch.activeLayerId as string | null | undefined) === null
  ) {
    plain.document.sketch.activeLayerId = "";
  }
  const parsed = imageDocumentRow.safeParse(plain);
  if (!parsed.success) {
    throw new HostError(
      "invalid",
      `Image document row failed schema validation: ${parsed.error.message}`,
      backend
    );
  }
  return parsed.data;
}

/** Validate and normalize an entity row as plain JSON. */
export function normalizeHostEntityRow(
  raw: EntityRow,
  backend: HostBackend
): EntityRow {
  const plain = toPlainJson(raw);
  const parsed = entityRow.safeParse(plain);
  if (!parsed.success) {
    throw new HostError(
      "invalid",
      `Entity row failed schema validation: ${parsed.error.message}`,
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

/** Default empty script document used when `create` omits `document`. */
export function emptyHostScriptDocument(): ScriptDocumentSchema {
  return {
    cast: [],
    sections: []
  };
}

/** Default empty timeline document used when `create` omits `document`. */
export function emptyHostTimelineDocument(): TimelineDocument {
  return {
    tracks: [],
    clips: [],
    markers: []
  };
}

/** Default empty image document data used when `create` omits `document`. */
export function emptyHostImageDocumentData(
  width = 1024,
  height = 1024,
  backgroundColor = "#ffffff"
): ImageDocumentData {
  return {
    sketch: {
      version: 3,
      canvas: { width, height, backgroundColor },
      layers: [
        {
          id: "layer-1",
          name: "Layer 1",
          type: "raster",
          visible: true,
          opacity: 1,
          locked: false,
          alphaLock: false,
          blendMode: "normal",
          data: null,
          transform: { x: 0, y: 0 },
          contentBounds: { x: 0, y: 0, width, height },
          effects: []
        }
      ],
      activeLayerId: "layer-1",
      maskLayerId: null,
      activeTool: "brush",
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      history: [],
      historyIndex: -1
    },
    layerBindings: []
  };
}

/** Compute the end timestamp of the furthest clip in a timeline sequence. */
export function timelineClipsDurationMs(
  clips: readonly { startMs?: number; durationMs?: number }[]
): number {
  let maxEnd = 0;
  for (const clip of clips) {
    const start = Number(clip.startMs) || 0;
    const length = Number(clip.durationMs) || 0;
    if (start + length > maxEnd) {
      maxEnd = start + length;
    }
  }
  return maxEnd;
}

/** Validate a URL input for `io.fetch`, returning its string representation. */
export function parseHostFetchUrl(
  input: string | URL,
  backend: HostBackend
): string {
  const raw = input instanceof URL ? input.toString() : input;
  if (!raw || raw.trim().length === 0) {
    throw new HostError("invalid", "Fetch URL must be a non-empty string", backend);
  }
  try {
    return new URL(raw).toString();
  } catch {
    throw new HostError("invalid", `Invalid fetch URL: ${raw}`, backend);
  }
}

/**
 * Validate `init.auth` for `io.fetch`, returning the provider id when set or
 * `undefined` when omitted.
 */
export function parseHostFetchAuth(
  auth: HostFetchAuth | undefined,
  backend: HostBackend
): string | undefined {
  if (auth === undefined) return undefined;
  if (!auth.startsWith("provider:")) {
    throw new HostError(
      "invalid",
      `Unsupported io.fetch auth scheme "${auth}" (expected "provider:<id>")`,
      backend
    );
  }
  const providerId = auth.slice("provider:".length).trim();
  if (providerId.length === 0) {
    throw new HostError(
      "invalid",
      `Invalid io.fetch auth "${auth}": provider id must be non-empty`,
      backend
    );
  }
  return providerId;
}

/**
 * Combine an optional run-level signal and per-call signal into a single
 * `AbortSignal` safe to pass to `fetch`. Works with both native `AbortSignal`
 * and duck-typed signal objects (such as QuickJS guest signals).
 */
export function combineHostSignals(
  runSignal: AbortSignal | undefined,
  callSignal: AbortSignal | undefined
): AbortSignal | undefined {
  if (!runSignal && !callSignal) return undefined;
  const isNativeAbortSignal = (s: AbortSignal | undefined): s is AbortSignal =>
    typeof AbortSignal !== "undefined" && s instanceof AbortSignal;

  if (runSignal && !callSignal && isNativeAbortSignal(runSignal)) {
    return runSignal;
  }
  if (!runSignal && callSignal && isNativeAbortSignal(callSignal)) {
    return callSignal;
  }
  if (
    isNativeAbortSignal(runSignal) &&
    isNativeAbortSignal(callSignal) &&
    typeof AbortSignal.any === "function"
  ) {
    return AbortSignal.any([runSignal, callSignal]);
  }

  const controller = new AbortController();
  const forward = (src: AbortSignal | undefined): void => {
    if (!src) return;
    if (src.aborted) {
      controller.abort(src.reason);
      return;
    }
    if (typeof src.addEventListener === "function") {
      src.addEventListener(
        "abort",
        () => {
          controller.abort(src.reason);
        },
        { once: true }
      );
    }
  };
  forward(runSignal);
  forward(callSignal);
  return controller.signal;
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
