/**
 * Asset references inside stored documents, and keeping them inside one
 * project (PRD D10).
 *
 * Document formats evolve independently, but stored asset locators
 * (`asset://<id>.<ext>`) and the fields that hold asset ids share stable
 * names. Discovery reads those, never arbitrary nested `id` fields.
 */
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, sep } from "node:path";
import { Asset, executeRawQuery, getDbType } from "@nodetool-ai/models";
import {
  ENTITY_METADATA_KEY,
  isRecord,
  isShortResourceId,
  isString,
  refsOf
} from "@nodetool-ai/protocol";
import { getProjectFolderResolver, type Workspace } from "@nodetool-ai/runtime";
import { copyAssetToProject } from "./copy-asset-to-project.js";
import {
  ProjectFolderUnavailableError,
  requireProjectAssetFile,
  requireProjectFolder
} from "./project-asset-file.js";

/** A document as JSON: what is stored, and what discovery walks. */
export type DocumentJson =
  | string
  | number
  | boolean
  | null
  | DocumentJson[]
  | { [key: string]: DocumentJson };

type DocumentJsonObject = { [key: string]: DocumentJson };

function isJsonString(value: DocumentJson): value is string {
  return typeof value === "string";
}

function isJsonObject(value: DocumentJson): value is DocumentJsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Field names, lowercased, whose string or string-array value is asset ids. */
export const ASSET_REFERENCE_KEYS: ReadonlySet<string> = new Set([
  "assetid",
  "asset_id",
  "assetids",
  "asset_ids",
  "currentassetid",
  "current_asset_id",
  "waveformassetid",
  "waveform_asset_id",
  "entityid",
  "entity_id",
  "entityids",
  "entity_ids",
  "thumbnailassetid",
  "thumbnail_asset_id",
  "referenceassetid",
  "reference_asset_id",
  "referenceassetids",
  "reference_asset_ids",
  "locationid",
  "location_id",
  "styleentityid",
  "style_entity_id",
  "sourceassetid",
  "source_asset_id",
  "maskassetid",
  "mask_asset_id"
]);

/** The asset id an `asset://` locator names, or null for any other string. */
export function assetIdFromLocator(locator: string): string | null {
  if (!locator.startsWith("asset://")) return null;
  const rest = locator.slice("asset://".length).split(/[?#]/)[0];
  const last = rest.includes("/")
    ? rest.slice(rest.lastIndexOf("/") + 1)
    : rest;
  const id = last.replace(/\.[^.]+$/, "");
  return id || null;
}

/** `locator` with its asset id replaced when `ids` maps it. */
export function remapAssetLocator(
  locator: string,
  ids: ReadonlyMap<string, string>
): string {
  const assetId = assetIdFromLocator(locator);
  if (!assetId) return locator;
  const copiedId = ids.get(assetId);
  if (!copiedId) return locator;
  const prefix = locator.slice(0, locator.lastIndexOf(assetId));
  return `${prefix}${copiedId}${locator.slice(prefix.length + assetId.length)}`;
}

function addIds(value: DocumentJson, target: Set<string>): void {
  if (isJsonString(value) && value.length > 0) {
    target.add(assetIdFromLocator(value) ?? value);
  } else if (Array.isArray(value)) {
    for (const item of value) addIds(item, target);
  }
}

/**
 * Every asset id `value` references: each `asset://` locator, and each
 * string under an {@link ASSET_REFERENCE_KEYS} field or one of `extraKeys`
 * (lowercased field names a format adds, such as a sketch layer's `image`).
 */
export function findAssetReferences(
  value: DocumentJson,
  extraKeys: readonly string[] = []
): Set<string> {
  const keys = new Set([...ASSET_REFERENCE_KEYS, ...extraKeys]);
  const found = new Set<string>();
  const pending: DocumentJson[] = [value];
  while (pending.length > 0) {
    const current = pending.pop() ?? null;
    if (isJsonString(current)) {
      const id = assetIdFromLocator(current);
      if (id) found.add(id);
    } else if (Array.isArray(current)) {
      pending.push(...current);
    } else if (isJsonObject(current)) {
      for (const [key, child] of Object.entries(current)) {
        if (keys.has(key.toLowerCase())) addIds(child, found);
        pending.push(child);
      }
    }
  }
  return found;
}

/**
 * A copy of `value` with every asset id in `ids` replaced: inside `asset://`
 * locators, and as a whole string anywhere. Asset ids are unique opaque
 * tokens, so a string equal to one is a reference to it.
 */
export function remapAssetReferences(
  value: DocumentJson,
  ids: ReadonlyMap<string, string>
): DocumentJson {
  if (isJsonString(value)) {
    return ids.get(value) ?? remapAssetLocator(value, ids);
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapAssetReferences(item, ids));
  }
  if (!isJsonObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      remapAssetReferences(child, ids)
    ])
  );
}

/** An asset of another project that a document now references as a copy. */
export interface AssetReferenceCopy {
  /** The asset the document referenced. */
  source_asset_id: string;
  /** The copy in the document's project that it references now. */
  asset_id: string;
}

export interface LocalizeAssetReferencesArgs<T> {
  userId: string;
  /** The project the document belongs to. */
  projectId: string;
  /**
   * The document, or any value about to be stored with it. It must survive
   * a JSON round trip, as everything stored as document text does.
   */
  value: T;
  /** Lowercased field names this format adds to {@link ASSET_REFERENCE_KEYS}. */
  extraKeys?: readonly string[];
}

/**
 * `value` with every reference to an asset of another project replaced by a
 * reference to its copy in `projectId`, made with {@link copyAssetToProject}.
 * After this, the value references no asset whose `project_id` is not the
 * document's project. References to unknown ids are left for the caller's
 * validation to report. A value that needed no copy is returned as it is.
 *
 * A host with no project folder resolver keeps no project files to copy, and
 * the value is returned unchanged.
 *
 * Throws what `copyAssetToProject` throws, before anything is stored, so a
 * caller reports the error instead of storing a reference across projects.
 */
export async function localizeAssetReferences<T>(
  args: LocalizeAssetReferencesArgs<T>
): Promise<{ value: T; copies: AssetReferenceCopy[] }> {
  if (!getProjectFolderResolver()) return { value: args.value, copies: [] };
  // SAFETY: JSON.parse of JSON.stringify output is JSON by construction.
  const tree = JSON.parse(JSON.stringify(args.value) ?? "null") as DocumentJson;
  const referenced = [...findAssetReferences(tree, args.extraKeys)];

  const ids = new Map<string, string>();
  const copies: AssetReferenceCopy[] = [];
  for (let start = 0; start < referenced.length; start += 900) {
    const assets = await Asset.findMany(
      args.userId,
      referenced.slice(start, start + 900)
    );
    for (const asset of assets) {
      if (asset.project_id === args.projectId) continue;
      const { asset: used } = await copyAssetToProject({
        userId: args.userId,
        assetId: asset.id,
        projectId: args.projectId
      });
      if (used.id === asset.id) continue;
      ids.set(asset.id, used.id);
      copies.push({ source_asset_id: asset.id, asset_id: used.id });
    }
  }
  if (ids.size === 0) return { value: args.value, copies };
  // SAFETY: the tree is the JSON form of a T, the documented contract of
  // `value`, with only asset id strings replaced by other asset id strings.
  const value = remapAssetReferences(tree, ids) as T;
  return { value, copies };
}

// ── Saved-document reference scanning (Q1) ──────────────────────────────────

/** The kind of saved resource holding a reference to an asset. */
export type AssetReferenceSourceKind =
  | "storyboard"
  | "script"
  | "timeline"
  | "timeline_version"
  | "sketch"
  | "sketch_version"
  | "js_script"
  | "js_script_version"
  | "application"
  | "application_version"
  | "workflow"
  | "workflow_version"
  | "text_document_version"
  | "markdown_file"
  | "entity"
  | "game"
  | "draft"
  | "saved_document"
  | "document_undo_entry";

/** One surviving saved resource that references one or more target assets. */
export interface AssetReferenceHit {
  readonly kind: AssetReferenceSourceKind;
  readonly sourceId: string;
  readonly sourceName: string | null;
  readonly assetIds: readonly string[];
  /** For `document_undo_entry` hits, the document kind stored in `document_undo_entries.kind`. */
  readonly documentKind?: string;
}

/**
 * Aggregated `document_undo_entries` reference summary for one `(kind, documentId)`
 * (D3 §3, Testing Decisions §6). Carries the contiguous range bounds used when
 * `clearUndoReferences: true` prunes unreachable undo/redo history with zero holes.
 */
export interface UndoAssetReferenceDocument {
  readonly kind: string;
  readonly documentId: string;
  readonly documentName: string | null;
  readonly assetIds: readonly string[];
  /** Highest `seq` among referencing `state = 'applied'` rows, or `null` if none. */
  readonly maxReferencingAppliedSeq: number | null;
  /** Lowest `seq` among referencing `state = 'undone'` rows, or `null` if none. */
  readonly minReferencingUndoneSeq: number | null;
  /** Project owning the referencing document, when resolved from its table row. */
  readonly projectId?: string | null;
}

/** Document kinds whose `document_id` IS an `nodetool_assets.id` row (D3 §3). */
const SELF_OWNED_ASSET_DOCUMENT_KINDS: ReadonlySet<string> = new Set([
  "model3d",
  "text-document"
]);

/** Table/name lookup for resolving human-readable names of undo-referencing documents. */
const UNDO_DOCUMENT_NAME_TABLES: Readonly<
  Record<string, { readonly table: string; readonly nameCol: string }>
> = {
  workflow: { table: "nodetool_workflows", nameCol: "name" },
  timeline: { table: "timeline_sequences", nameCol: "name" },
  script: { table: "scripts", nameCol: "name" },
  storyboard: { table: "storyboards", nameCol: "name" },
  image_document: { table: "image_documents", nameCol: "name" },
  sketch: { table: "image_documents", nameCol: "name" },
  application: { table: "applications", nameCol: "name" },
  jsscript: { table: "js_scripts", nameCol: "name" },
  game: { table: "games", nameCol: "name" },
  model3d: { table: "nodetool_assets", nameCol: "name" },
  "text-document": { table: "nodetool_assets", nameCol: "name" }
};

const ENTITY_KINDS: ReadonlySet<string> = new Set([
  "character",
  "location",
  "style",
  "prop"
]);

const STORYBOARD_EXTRA_KEYS: readonly string[] = [
  "look_preset_ids",
  "lookpresetids"
];

const SKETCH_EXTRA_KEYS: readonly string[] = [
  "image",
  "mask"
];

const NORMALIZED_UNDO_REF_COLUMNS: readonly string[] = [
  "asset_refs",
  "before_asset_refs",
  "after_asset_refs",
  "referenced_asset_ids"
];

/** Maximum Markdown / game document size scanned for asset references (matches C++ daemon 16 MiB cap). */
const MAX_MARKDOWN_REFERENCE_BYTES = 16 * 1024 * 1024;
const MAX_GAME_REFERENCE_BYTES = 16 * 1024 * 1024;
const MAX_UNDO_BLOB_REFERENCE_BYTES = 64 * 1024 * 1024;
const UNDO_BLOB_SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SNAPSHOT_REF_HASH_KEYS = [
  "sha256",
  "blobSha256",
  "blobHash",
  "hash"
] as const;

function extractSnapshotRefBlobHash(payload: string): string | null {
  const trimmed = payload.trim();
  if (UNDO_BLOB_SHA256_PATTERN.test(trimmed)) {
    return trimmed;
  }
  if (!trimmed.startsWith("{")) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed)) {
      return null;
    }
    for (const key of SNAPSHOT_REF_HASH_KEYS) {
      const value = parsed[key];
      if (isString(value) && UNDO_BLOB_SHA256_PATTERN.test(value)) {
        return value;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Thrown when a surviving Markdown or saved game document cannot be read or
 * exceeds the reference-scan limit during guarded asset deletion (TS-7).
 */
export class AssetReferenceCheckUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssetReferenceCheckUnavailableError";
  }
}

const markdownDecoder = new TextDecoder();

const ASSET_LOCATOR_IN_TEXT = /asset:\/\/([^\s"'()<>[\]\\,;?#]+)/g;

/**
 * Extract every asset id named by an `asset://` locator anywhere inside
 * free-form text (Markdown, HTML, descriptions).
 */
export function findAssetLocatorsInText(text: string): Set<string> {
  const found = new Set<string>();
  if (!text.includes("asset://")) {
    return found;
  }
  for (const match of text.matchAll(ASSET_LOCATOR_IN_TEXT)) {
    const start = match.index ?? 0;
    if (
      start > 0 &&
      !" \t\r\n\"'(<[=,:".includes(text[start - 1] ?? "")
    ) {
      continue;
    }
    const id = assetIdFromLocator(`asset://${match[1]}`);
    if (id) {
      found.add(id);
    }
  }
  return found;
}

/** Accepted input shapes for saved-document asset reference extraction. */
export type DocumentReferenceInput =
  | DocumentJson
  | Record<string, unknown>
  | readonly unknown[]
  | null
  | undefined;

function addJsonValueStrings(
  value: DocumentReferenceInput,
  target: Set<string>
): void {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (isString(current)) {
      if (current.includes("asset://")) {
        for (const id of findAssetLocatorsInText(current)) {
          target.add(id);
        }
      }
    } else if (Array.isArray(current)) {
      for (const item of current) {
        pending.push(item);
      }
    } else if (isRecord(current)) {
      for (const child of Object.values(current)) {
        pending.push(child);
      }
    }
  }
}

/**
 * Extract every asset id referenced by a saved document payload (JSON text,
 * parsed JSON object, or free-form Markdown/HTML text). Mirrors C++
 * `assetmanage::documentAssetReferences` and `@nodetool-ai/protocol` `refsOf`.
 */
export function findDocumentAssetReferences(
  payload: DocumentReferenceInput,
  options: { storyboard?: boolean } = {}
): Set<string> {
  const found = new Set<string>();
  if (payload === null || payload === undefined || payload === "") {
    return found;
  }
  // `refsOf` handles 32-hex ids, /api/storage/ URLs, sketch ntlayer: envelopes,
  // *asset_id* / *entity_id* keys, and *by_asset_id* maps.
  for (const id of refsOf("workflow", payload)) {
    found.add(id);
  }

  let parsed: unknown = payload;
  if (isString(payload)) {
    for (const id of findAssetLocatorsInText(payload)) {
      found.add(id);
    }
    try {
      parsed = JSON.parse(payload);
    } catch {
      // Plain text (e.g. Markdown or HTML) — locator scan above already ran.
      return found;
    }
  }

  const extraKeys = options.storyboard ? STORYBOARD_EXTRA_KEYS : [];
  if (isRecord(parsed) || Array.isArray(parsed)) {
    // SAFETY: parsed came from DocumentReferenceInput or JSON.parse and was
    // narrowed to a record or array, which matches findAssetReferences' JSON walk.
    for (const id of findAssetReferences(parsed as DocumentJson, extraKeys)) {
      found.add(id);
    }
    addJsonValueStrings(parsed, found);
  } else if (isString(parsed)) {
    for (const id of findAssetLocatorsInText(parsed)) {
      found.add(id);
    }
  }
  return found;
}

function isAssetReferenceFieldKey(
  lowerKey: string,
  keys: ReadonlySet<string>
): boolean {
  return (
    keys.has(lowerKey) ||
    lowerKey.endsWith("_asset_id") ||
    lowerKey.endsWith("_asset_ids") ||
    lowerKey.endsWith("assetid") ||
    lowerKey.endsWith("assetids") ||
    lowerKey.endsWith("_entity_id") ||
    lowerKey.endsWith("_entity_ids") ||
    lowerKey.endsWith("entityid") ||
    lowerKey.endsWith("entityids")
  );
}

function isByAssetIdMapKey(lowerKey: string): boolean {
  return (
    lowerKey === "by_asset_id" ||
    lowerKey === "byassetid" ||
    lowerKey.endsWith("_by_asset_id") ||
    lowerKey.endsWith("byassetid")
  );
}

function parseJsonPointerSegments(pointer: string): string[] {
  if (!pointer.startsWith("/")) {
    return [];
  }
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function extractPointerAssetReferences(
  pointer: string,
  value: DocumentJson | undefined,
  hasValue: boolean,
  keys: ReadonlySet<string>,
  target: Set<string>
): void {
  const segments = parseJsonPointerSegments(pointer);
  if (segments.length === 0) {
    return;
  }
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i]!;
    const next = segments[i + 1]!;
    if (isByAssetIdMapKey(seg.toLowerCase()) && next.length > 0 && next !== "-") {
      target.add(assetIdFromLocator(next) ?? next);
    }
  }
  if (!hasValue) {
    return;
  }
  const last = segments[segments.length - 1]!;
  const lastLower = last.toLowerCase();
  const matchesTargetKey =
    isAssetReferenceFieldKey(lastLower, keys) ||
    (segments.length >= 2 &&
      (last === "-" || /^\d+$/.test(last)) &&
      isAssetReferenceFieldKey(segments[segments.length - 2]!.toLowerCase(), keys));
  if (matchesTargetKey && value !== undefined) {
    addIds(value, target);
  }
}

function extractJsonPatchAssetReferences(
  parsed: DocumentJson,
  keys: ReadonlySet<string>,
  target: Set<string>
): void {
  const ops = Array.isArray(parsed)
    ? parsed
    : isJsonObject(parsed) && Array.isArray(parsed["ops"])
      ? parsed["ops"]
      : null;
  if (!ops) {
    return;
  }
  for (const item of ops) {
    if (!isJsonObject(item) || !isJsonString(item["op"])) {
      continue;
    }
    const path = item["path"];
    if (isJsonString(path)) {
      const hasValue = Object.prototype.hasOwnProperty.call(item, "value");
      extractPointerAssetReferences(path, item["value"], hasValue, keys, target);
    }
    const from = item["from"];
    if (isJsonString(from)) {
      extractPointerAssetReferences(from, undefined, false, keys, target);
    }
  }
}

function extractUnifiedDiffAssetReferences(
  text: string,
  target: Set<string>
): void {
  if (!text.includes("asset://")) {
    return;
  }
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (
      line.length === 0 ||
      line.startsWith("@@") ||
      line.startsWith("+++ ") ||
      line.startsWith("--- ")
    ) {
      continue;
    }
    const first = line[0];
    const content =
      first === "+" || first === "-" || first === " " ? line.slice(1) : line;
    if (content.includes("asset://")) {
      for (const id of findAssetLocatorsInText(content)) {
        target.add(id);
      }
    }
  }
}

function looksLikeUnifiedDiff(text: string): boolean {
  return (
    text.includes("@@ ") ||
    text.startsWith("+") ||
    text.startsWith("-") ||
    text.includes("\n+") ||
    text.includes("\n-")
  );
}

function extraKeysForDocumentKind(documentKind?: string): readonly string[] {
  if (documentKind === "storyboard") {
    return STORYBOARD_EXTRA_KEYS;
  }
  if (documentKind === "image_document" || documentKind === "sketch") {
    return SKETCH_EXTRA_KEYS;
  }
  return [];
}

/**
 * Extract asset ids referenced by a `document_undo_entries` payload using its
 * `payloadFormat` and `documentKind` (`ASTRA-DOC-BE-17`). Handles:
 * - ordinary document JSON fields, `asset://` locators, and `refsOf`
 * - RFC 6902 JSON patch ops whose asset-id field is encoded in `path` with a
 *   bare id (or id array) in `value`, or in `by_asset_id/<id>` segments
 * - unified-diff records whose lines begin with `+asset://`, `-asset://`, or
 *   ` asset://`
 */
export function findUndoPayloadAssetReferences(
  payload: DocumentReferenceInput,
  options: {
    readonly documentKind?: string;
    readonly payloadFormat?: string;
  } = {}
): Set<string> {
  const found = findDocumentAssetReferences(payload, {
    storyboard: options.documentKind === "storyboard"
  });
  if (payload === null || payload === undefined || payload === "") {
    return found;
  }

  const extraKeys = extraKeysForDocumentKind(options.documentKind);
  const refKeys = new Set<string>([...ASSET_REFERENCE_KEYS, ...extraKeys]);
  const format = options.payloadFormat;

  if (isString(payload)) {
    if (
      format === "unified_diff" ||
      format === "text_diff" ||
      format === "patch" ||
      options.documentKind === "text-document" ||
      looksLikeUnifiedDiff(payload)
    ) {
      extractUnifiedDiffAssetReferences(payload, found);
    }
    try {
      const parsed: unknown = JSON.parse(payload);
      if (extraKeys.length > 0 && (isRecord(parsed) || Array.isArray(parsed))) {
        // SAFETY: parsed was narrowed to a record or array of JSON values.
        for (const id of findAssetReferences(parsed as DocumentJson, extraKeys)) {
          found.add(id);
        }
      }
      if (format === "patch" || format === undefined || format === "delta") {
        if (isRecord(parsed) || Array.isArray(parsed)) {
          // SAFETY: parsed was narrowed to a record or array of JSON values.
          extractJsonPatchAssetReferences(parsed as DocumentJson, refKeys, found);
        }
      }
    } catch {
      // Plain text / unified diff payload — already scanned above.
    }
    return found;
  }

  if (extraKeys.length > 0 && (isRecord(payload) || Array.isArray(payload))) {
    // SAFETY: payload was narrowed to a record or array of JSON values.
    for (const id of findAssetReferences(payload as DocumentJson, extraKeys)) {
      found.add(id);
    }
  }
  if (format === "patch" || format === undefined || format === "delta") {
    if (isRecord(payload) || Array.isArray(payload)) {
      // SAFETY: payload was narrowed to a record or array of JSON values.
      extractJsonPatchAssetReferences(payload as DocumentJson, refKeys, found);
    }
  }
  return found;
}

function addNormalizedRefSetColumnValues(
  raw: string | readonly string[],
  target: Set<string>
): void {
  if (!isString(raw)) {
    for (const item of raw) {
      if (item.length > 0) {
        target.add(assetIdFromLocator(item) ?? item);
      }
    }
    return;
  }
  if (raw.length === 0) {
    return;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (isString(item) && item.length > 0) {
          target.add(assetIdFromLocator(item) ?? item);
        }
      }
    }
  } catch {
    // Ignore malformed optional ref-set column values.
  }
}

function isMarkdownAssetRow(row: {
  content_type: string;
  name: string;
}): boolean {
  return (
    row.content_type === "text/markdown" ||
    row.content_type === "text/x-markdown" ||
    /\.(md|markdown)$/i.test(row.name)
  );
}

interface DocumentTableScan {
  readonly table: string;
  readonly kind: AssetReferenceSourceKind;
  readonly idColumn: string;
  readonly nameColumn: string | null;
  readonly payloadColumns: readonly string[];
  readonly directIdColumns?: readonly string[];
  readonly skipWhenAssetIdDeleting?: boolean;
  readonly storyboard?: boolean;
}

/**
 * Every saved document and version table checked before deleting an asset,
 * matching `native/daemon/server/asset_reference_store.cpp`.
 */
const DOCUMENT_REFERENCE_TABLES: readonly DocumentTableScan[] = [
  {
    table: "storyboards",
    kind: "storyboard",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"],
    storyboard: true
  },
  {
    table: "scripts",
    kind: "script",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"]
  },
  {
    table: "timeline_sequences",
    kind: "timeline",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"]
  },
  {
    table: "image_documents",
    kind: "sketch",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"],
    directIdColumns: ["thumbnail_asset_id"]
  },
  {
    table: "js_scripts",
    kind: "js_script",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"]
  },
  {
    table: "applications",
    kind: "application",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"]
  },
  {
    table: "nodetool_workflows",
    kind: "workflow",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: [
      "graph",
      "settings",
      "thumbnail",
      "thumbnail_url",
      "html_app",
      "app_doc"
    ]
  },
  {
    table: "nodetool_workflow_versions",
    kind: "workflow_version",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["graph"]
  },
  {
    table: "timeline_sequence_versions",
    kind: "timeline_version",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"]
  },
  {
    table: "image_document_versions",
    kind: "sketch_version",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"]
  },
  {
    table: "js_script_versions",
    kind: "js_script_version",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["document"]
  },
  {
    table: "application_versions",
    kind: "application_version",
    idColumn: "id",
    nameColumn: null,
    payloadColumns: ["document", "workflow_graphs"]
  },
  {
    table: "text_document_versions",
    kind: "text_document_version",
    idColumn: "id",
    nameColumn: "name",
    payloadColumns: ["content"],
    skipWhenAssetIdDeleting: true
  }
];

function bindParam(index: number): string {
  return getDbType() === "postgres" ? `$${index}` : "?";
}

async function tableExists(tableName: string): Promise<boolean> {
  const isPg = getDbType() === "postgres";
  const query = isPg
    ? "SELECT 1 AS found FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1 LIMIT 1"
    : "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1";
  const { rows } = await executeRawQuery(query, [tableName]);
  return rows.length > 0;
}

async function tableColumns(tableName: string): Promise<Set<string>> {
  const isPg = getDbType() === "postgres";
  if (isPg) {
    const { rows } = await executeRawQuery(
      "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [tableName]
    );
    const cols = new Set<string>();
    for (const row of rows) {
      if (isString(row["name"])) {
        cols.add(row["name"]);
      }
    }
    return cols;
  }
  const { rows } = await executeRawQuery(`PRAGMA table_info(${tableName})`, []);
  const cols = new Set<string>();
  for (const row of rows) {
    if (isString(row["name"])) {
      cols.add(row["name"]);
    }
  }
  return cols;
}

function errnoCode(cause: unknown): string | undefined {
  return isRecord(cause) && isString(cause["code"]) ? cause["code"] : undefined;
}

function safeRelativeSegments(relativePath: string): string[] | null {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("\0")) {
    return null;
  }
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return null;
    }
  }
  return segments;
}

/**
 * Read a confined regular file under a local directory without following
 * symlinks, skipping ONLY confirmed missing (`ENOENT` / `ENOTDIR`) or
 * directories, and failing closed on I/O, symlink, or size-limit errors.
 */
async function readLocalReferenceFileChecked(
  rootDir: string,
  relPath: string,
  maxBytes: number,
  label: string
): Promise<Uint8Array | null> {
  const segments = safeRelativeSegments(relPath);
  if (!segments) {
    return null;
  }
  const realRoot = await realpath(rootDir).catch((error) => {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new AssetReferenceCheckUnavailableError(
        `${label} could not be checked for asset references`
      );
    }
    throw new AssetReferenceCheckUnavailableError(
      `${label} could not be checked for asset references: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  });

  let cursor = realRoot;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (!segment) {
      return null;
    }
    cursor = join(cursor, segment);
    let info;
    try {
      info = await lstat(cursor);
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") {
        return null;
      }
      throw new AssetReferenceCheckUnavailableError(
        `${label} could not be checked for asset references: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    if (info.isSymbolicLink()) {
      throw new AssetReferenceCheckUnavailableError(
        `${label} could not be checked for asset references`
      );
    }
    if (i < segments.length - 1) {
      if (!info.isDirectory()) {
        return null;
      }
    } else {
      if (info.isDirectory()) {
        return null;
      }
      if (!info.isFile()) {
        throw new AssetReferenceCheckUnavailableError(
          `${label} could not be checked for asset references`
        );
      }
      if (info.size > maxBytes) {
        throw new AssetReferenceCheckUnavailableError(
          `${label} exceeds the ${maxBytes} byte reference scan limit`
        );
      }
    }
  }

  const noFollowFlag = constants.O_NOFOLLOW ?? 0;
  let handle;
  try {
    handle = await open(cursor, constants.O_RDONLY | noFollowFlag);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw new AssetReferenceCheckUnavailableError(
      `${label} could not be checked for asset references: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) {
      throw new AssetReferenceCheckUnavailableError(
        `${label} could not be checked for asset references`
      );
    }
    if (st.size > maxBytes) {
      throw new AssetReferenceCheckUnavailableError(
        `${label} exceeds the ${maxBytes} byte reference scan limit`
      );
    }
    const parentReal = await realpath(dirname(cursor));
    const expectedPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
    if (parentReal !== realRoot && !parentReal.startsWith(expectedPrefix)) {
      throw new AssetReferenceCheckUnavailableError(
        `${label} could not be checked for asset references`
      );
    }
    const buf = await handle.readFile();
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch (error) {
    if (error instanceof AssetReferenceCheckUnavailableError) {
      throw error;
    }
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw new AssetReferenceCheckUnavailableError(
      `${label} could not be checked for asset references: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  } finally {
    await handle.close();
  }
}

async function readWorkspaceReferenceFileChecked(
  workspace: Workspace,
  relPath: string,
  maxBytes: number,
  label: string
): Promise<Uint8Array | null> {
  if (workspace.localDir) {
    return readLocalReferenceFileChecked(
      workspace.localDir,
      relPath,
      maxBytes,
      label
    );
  }
  let key: string;
  try {
    key = workspace.key(relPath);
  } catch {
    return null;
  }
  let info: Awaited<ReturnType<Workspace["stat"]>>;
  try {
    info = await workspace.stat(key);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw new AssetReferenceCheckUnavailableError(
      `${label} could not be checked for asset references: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  if (!info || info.isDirectory) {
    return null;
  }
  if (info.size > maxBytes) {
    throw new AssetReferenceCheckUnavailableError(
      `${label} exceeds the ${maxBytes} byte reference scan limit`
    );
  }
  try {
    return await workspace.read(key);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw new AssetReferenceCheckUnavailableError(
      `${label} could not be checked for asset references: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

function parseMetadataRecord(
  raw: string | Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (isRecord(raw)) {
    return raw;
  }
  if (!isString(raw) || raw.length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractEntityReferences(
  entityId: string,
  metadata: Record<string, unknown>
): Set<string> {
  const marker = metadata[ENTITY_METADATA_KEY];
  if (!isRecord(marker)) {
    return new Set();
  }
  const kind = marker["kind"];
  if (!isString(kind) || !ENTITY_KINDS.has(kind)) {
    return new Set();
  }
  const refs = findDocumentAssetReferences(marker);
  const reference = marker["reference_asset_id"];
  if (isString(reference)) {
    const trimmed = reference.trim();
    if (trimmed.length > 0) {
      refs.add(trimmed);
    }
  }
  const lora = marker["lora"];
  if (isRecord(lora) && isString(lora["asset_id"])) {
    const loraId = lora["asset_id"].trim();
    if (loraId.length > 0) {
      refs.add(loraId);
    }
  }
  refs.delete(entityId);
  return refs;
}

interface MarkdownScanSource {
  readonly id: string;
  readonly name: string;
  readonly project_id: string;
  readonly workspace_path: string;
  readonly metadata: Record<string, unknown> | null;
}

interface GameScanSource {
  readonly id: string;
  readonly name: string | null;
  readonly projectId: string;
  readonly workspaceId: string | null;
  readonly workspacePath: string | null;
  readonly candidatePaths: readonly string[];
}

/**
 * Host resolver that opens a dedicated game `Workspace` by `(userId, workspaceId)`
 * (local or cloud/virtual, backed by `Workspace.find` + `workspaceFromRow`).
 */
export type GameWorkspaceResolver = (
  userId: string,
  workspaceId: string
) => Promise<Workspace | null>;

let gameWorkspaceResolver: GameWorkspaceResolver | null = null;

/**
 * Install the process-wide resolver used by `scanSavedFilesystemAssetReferences`
 * to open dedicated cloud/virtual game workspaces (`CARBON-ASSET-TS-2`).
 */
export function setGameWorkspaceResolver(
  resolver: GameWorkspaceResolver | null
): void {
  gameWorkspaceResolver = resolver;
}

export function getGameWorkspaceResolver(): GameWorkspaceResolver | null {
  return gameWorkspaceResolver;
}

export interface UndoSnapshotBlobScanSource {
  readonly kind: string;
  readonly documentId: string;
  readonly documentName: string | null;
  readonly projectId: string;
  readonly blobSha256: string;
  /** Highest referencing `applied` seq for this `(kind, documentId, blobSha256)`. */
  readonly maxReferencingAppliedSeq?: number | null;
  /** Lowest referencing `undone` seq for this `(kind, documentId, blobSha256)`. */
  readonly minReferencingUndoneSeq?: number | null;
}

export interface FilesystemReferenceScanResult {
  /** Hard blocking filesystem hits (Markdown files, saved games). */
  readonly hits: AssetReferenceHit[];
  /** Undo-only hits found inside retained `snapshot_ref` undo blobs. */
  readonly undoHits: UndoAssetReferenceDocument[];
}

/** Merge two lists of `UndoAssetReferenceDocument` entries by `(kind, documentId)`. */
export function mergeUndoAssetReferenceDocuments(
  base: readonly UndoAssetReferenceDocument[],
  extra: readonly UndoAssetReferenceDocument[]
): UndoAssetReferenceDocument[] {
  if (extra.length === 0) {
    return [...base];
  }
  const byDoc = new Map<
    string,
    {
      kind: string;
      documentId: string;
      documentName: string | null;
      projectId: string | null;
      assetIds: Set<string>;
      maxApplied: number | null;
      minUndone: number | null;
    }
  >();
  const addEntry = (entry: UndoAssetReferenceDocument): void => {
    const key = `${entry.kind}\u0000${entry.documentId}`;
    let agg = byDoc.get(key);
    if (!agg) {
      agg = {
        kind: entry.kind,
        documentId: entry.documentId,
        documentName: entry.documentName,
        projectId: entry.projectId ?? null,
        assetIds: new Set<string>(),
        maxApplied: null,
        minUndone: null
      };
      byDoc.set(key, agg);
    } else {
      if (!agg.documentName && entry.documentName) {
        agg.documentName = entry.documentName;
      }
      if (!agg.projectId && entry.projectId) {
        agg.projectId = entry.projectId;
      }
    }
    for (const id of entry.assetIds) {
      agg.assetIds.add(id);
    }
    if (entry.maxReferencingAppliedSeq !== null) {
      agg.maxApplied =
        agg.maxApplied === null
          ? entry.maxReferencingAppliedSeq
          : Math.max(agg.maxApplied, entry.maxReferencingAppliedSeq);
    }
    if (entry.minReferencingUndoneSeq !== null) {
      agg.minUndone =
        agg.minUndone === null
          ? entry.minReferencingUndoneSeq
          : Math.min(agg.minUndone, entry.minReferencingUndoneSeq);
    }
  };
  for (const entry of base) {
    addEntry(entry);
  }
  for (const entry of extra) {
    addEntry(entry);
  }
  return [...byDoc.values()]
    .sort((a, b) =>
      a.kind === b.kind
        ? a.documentId.localeCompare(b.documentId)
        : a.kind.localeCompare(b.kind)
    )
    .map((entry) => ({
      kind: entry.kind,
      documentId: entry.documentId,
      documentName: entry.documentName,
      projectId: entry.projectId,
      assetIds: [...entry.assetIds].sort(),
      maxReferencingAppliedSeq: entry.maxApplied,
      minReferencingUndoneSeq: entry.minUndone
    }));
}

export interface SavedDbReferenceScanResult {
  readonly hits: AssetReferenceHit[];
  readonly undoHits: readonly UndoAssetReferenceDocument[];
  readonly deleting: ReadonlySet<string>;
  readonly entities: ReadonlyMap<
    string,
    { readonly name: string | null; readonly refs: ReadonlySet<string> }
  >;
  readonly markdownSources: readonly MarkdownScanSource[];
  readonly gameSources: readonly GameScanSource[];
  readonly undoSnapshotSources?: readonly UndoSnapshotBlobScanSource[];
}

/** Convert aggregated undo-entry references to `AssetReferenceHit` entries. */
export function undoHitsToAssetReferenceHits(
  undoHits: readonly UndoAssetReferenceDocument[]
): AssetReferenceHit[] {
  return undoHits.map((entry) => ({
    kind: "document_undo_entry",
    sourceId: entry.documentId,
    sourceName: entry.documentName,
    documentKind: entry.kind,
    assetIds: entry.assetIds
  }));
}

async function resolveUndoDocumentInfo(
  kind: string,
  documentId: string
): Promise<{ readonly name: string | null; readonly projectId: string | null }> {
  const spec = UNDO_DOCUMENT_NAME_TABLES[kind];
  if (!spec || !(await tableExists(spec.table))) {
    return { name: null, projectId: null };
  }
  const cols = await tableColumns(spec.table);
  const hasProjectId = cols.has("project_id");
  const select = hasProjectId
    ? `${spec.nameCol} AS name, project_id`
    : `${spec.nameCol} AS name`;
  const p1 = bindParam(1);
  const { rows } = await executeRawQuery(
    `SELECT ${select} FROM ${spec.table} WHERE id = ${p1} LIMIT 1`,
    [documentId]
  );
  const rawName = rows[0]?.["name"];
  const rawProjectId = hasProjectId ? rows[0]?.["project_id"] : null;
  return {
    name: isString(rawName) && rawName.length > 0 ? rawName : null,
    projectId:
      isString(rawProjectId) && rawProjectId.length > 0 ? rawProjectId : null
  };
}

export interface UndoEntriesRemovedEvent {
  readonly userId: string;
  readonly removed: ReadonlyArray<{
    readonly kind: string;
    readonly documentId: string;
    readonly projectId?: string;
  }>;
}

/**
 * Callback invoked after undo entries are deleted so the host can schedule
 * project-scoped `document-undo-blobs` garbage collection (`ASTRA-DOC-BE-35`).
 */
export type UndoEntriesRemovedHook = (
  event: UndoEntriesRemovedEvent
) => void | Promise<void>;

export interface PruneDocumentUndoReferencesOptions {
  /**
   * Optional per-call callback invoked after undo entries are removed. When
   * supplied, it overrides the module-level hook for this call (allowing
   * transactional callers to capture removed entries and notify post-commit).
   */
  readonly onUndoEntriesRemoved?: UndoEntriesRemovedHook;
}

let undoEntriesRemovedHook: UndoEntriesRemovedHook | null = null;
const undoEntriesRemovedHooks = new Set<UndoEntriesRemovedHook>();

/**
 * Install the legacy single-slot process-wide hook called when asset-reference
 * pruning or self-owned asset-history deletion removes `document_undo_entries`
 * rows (`ASTRA-DOC-BE-35`).
 */
export function setUndoEntriesRemovedHook(
  hook: UndoEntriesRemovedHook | null
): void {
  undoEntriesRemovedHook = hook;
}

/**
 * Subscribe a hook called when asset-reference pruning or self-owned asset-history
 * deletion removes `document_undo_entries` rows. Returns an unsubscribe function
 * so multiple backend instances do not clobber each other.
 */
export function addUndoEntriesRemovedHook(
  hook: UndoEntriesRemovedHook
): () => void {
  undoEntriesRemovedHooks.add(hook);
  return () => {
    undoEntriesRemovedHooks.delete(hook);
  };
}

export function getUndoEntriesRemovedHook(): UndoEntriesRemovedHook | null {
  return undoEntriesRemovedHook;
}

/**
 * Notify either `overrideHook` or the installed module-level hooks. Errors
 * from GC scheduling are swallowed so cleanup failures never abort committed
 * asset deletions.
 */
export async function notifyUndoEntriesRemoved(
  event: UndoEntriesRemovedEvent,
  overrideHook?: UndoEntriesRemovedHook
): Promise<void> {
  if (event.removed.length === 0) {
    return;
  }
  if (overrideHook) {
    try {
      await overrideHook(event);
    } catch {
      // GC scheduling must not abort or fail a completed deletion.
    }
    return;
  }
  const targets: UndoEntriesRemovedHook[] = [];
  if (undoEntriesRemovedHook) {
    targets.push(undoEntriesRemovedHook);
  }
  for (const hook of undoEntriesRemovedHooks) {
    targets.push(hook);
  }
  for (const hook of targets) {
    try {
      await hook(event);
    } catch {
      // GC scheduling must not abort or fail a completed deletion.
    }
  }
}

/**
 * Contiguous prefix/suffix range pruning on `document_undo_entries` (D1 §2,
 * D3 §3, Testing Decisions §6). Must run inside the same delete transaction
 * when `clearUndoReferences: true` and zero live/version references exist.
 *
 * For each affected `(kind, documentId)`:
 * - Deletes `state = 'applied' AND seq <= maxReferencingAppliedSeq`
 * - Deletes `state = 'undone' AND seq >= minReferencingUndoneSeq`
 * Preserves strictly newer `'applied'` and strictly earlier `'undone'` entries
 * with zero holes.
 *
 * Invokes `options.onUndoEntriesRemoved` (or the installed module-level hook)
 * with the affected `(kind, documentId)` entries so `document-undo-blobs` GC
 * can be scheduled (`ASTRA-DOC-BE-35`).
 */
export async function pruneDocumentUndoReferences(
  userId: string,
  undoHits: readonly UndoAssetReferenceDocument[],
  options: PruneDocumentUndoReferencesOptions = {}
): Promise<void> {
  if (undoHits.length === 0 || !(await tableExists("document_undo_entries"))) {
    return;
  }
  const p1 = bindParam(1);
  const p2 = bindParam(2);
  const p3 = bindParam(3);
  const p4 = bindParam(4);
  const removed: Array<{
    kind: string;
    documentId: string;
    projectId?: string;
  }> = [];
  for (const hit of undoHits) {
    let touched = false;
    if (hit.maxReferencingAppliedSeq !== null) {
      await executeRawQuery(
        `DELETE FROM document_undo_entries WHERE user_id = ${p1} AND kind = ${p2} AND document_id = ${p3} AND state = 'applied' AND seq <= ${p4}`,
        [userId, hit.kind, hit.documentId, hit.maxReferencingAppliedSeq]
      );
      touched = true;
    }
    if (hit.minReferencingUndoneSeq !== null) {
      await executeRawQuery(
        `DELETE FROM document_undo_entries WHERE user_id = ${p1} AND kind = ${p2} AND document_id = ${p3} AND state = 'undone' AND seq >= ${p4}`,
        [userId, hit.kind, hit.documentId, hit.minReferencingUndoneSeq]
      );
      touched = true;
    }
    if (touched) {
      const removedEntry: {
        kind: string;
        documentId: string;
        projectId?: string;
      } = {
        kind: hit.kind,
        documentId: hit.documentId
      };
      if (hit.projectId) {
        removedEntry.projectId = hit.projectId;
      }
      removed.push(removedEntry);
    }
  }
  await notifyUndoEntriesRemoved(
    { userId, removed },
    options.onUndoEntriesRemoved
  );
}

/**
 * Cascade-delete self-owned live document history (`document_undo_entries`,
 * `document_revision_deltas`, and `document_mutations`) when deleting an
 * asset-backed `model3d` or `text-document` asset (D1 §2, D3 §3, Testing Decisions §6).
 */
export async function deleteSelfOwnedAssetDocumentHistory(
  assetIds: readonly string[]
): Promise<void> {
  if (assetIds.length === 0) {
    return;
  }
  const tables = [
    "document_undo_entries",
    "document_revision_deltas",
    "document_mutations"
  ] as const;
  const p1 = bindParam(1);
  for (const table of tables) {
    if (!(await tableExists(table))) {
      continue;
    }
    for (const assetId of assetIds) {
      await executeRawQuery(
        `DELETE FROM ${table} WHERE kind IN ('model3d', 'text-document') AND document_id = ${p1}`,
        [assetId]
      );
    }
  }
}

function matchDeletingIds(
  deleting: ReadonlySet<string>,
  entities: ReadonlyMap<
    string,
    { readonly name: string | null; readonly refs: ReadonlySet<string> }
  >,
  refs: Iterable<string>,
  expandEntities: boolean
): string[] {
  const matched = new Set<string>();
  const checkId = (candidate: string): void => {
    if (deleting.has(candidate)) {
      matched.add(candidate);
      return;
    }
    if (isShortResourceId(candidate)) {
      for (const id of deleting) {
        if (id.startsWith(candidate)) {
          matched.add(id);
        }
      }
    }
  };
  for (const ref of refs) {
    checkId(ref);
    if (expandEntities) {
      const entity = entities.get(ref);
      if (entity) {
        for (const nested of entity.refs) {
          checkId(nested);
        }
      }
    }
  }
  return [...matched].sort();
}

/**
 * Pure-database reference scan (zero filesystem I/O): safe to run inside
 * `withTransaction(...)` on both SQLite and PostgreSQL (`TS-8`). Also returns
 * the discovered Markdown and saved-game filesystem sources to scan outside the
 * SQLite transaction boundary.
 */
export async function findSavedDbAssetReferences(
  userId: string,
  assetIds: Iterable<string>
): Promise<SavedDbReferenceScanResult> {
  const deleting = new Set<string>();
  for (const id of assetIds) {
    if (id.length > 0) {
      deleting.add(id);
    }
  }
  if (deleting.size === 0) {
    return {
      hits: [],
      undoHits: [],
      deleting,
      entities: new Map(),
      markdownSources: [],
      gameSources: []
    };
  }

  const p1 = bindParam(1);
  const entities = new Map<string, { name: string | null; refs: Set<string> }>();
  const { rows: assetRows } = await executeRawQuery(
    `SELECT id, name, project_id, content_type, workspace_path, metadata FROM nodetool_assets WHERE user_id = ${p1}`,
    [userId]
  );

  const markdownSources: MarkdownScanSource[] = [];

  for (const row of assetRows) {
    const id = isString(row["id"]) ? row["id"] : "";
    if (!id) {
      continue;
    }
    const name = isString(row["name"]) ? row["name"] : "";
    const rawMeta = row["metadata"];
    const metadata =
      isString(rawMeta) || isRecord(rawMeta)
        ? parseMetadataRecord(rawMeta)
        : null;
    if (metadata) {
      const refs = extractEntityReferences(id, metadata);
      if (refs.size > 0) {
        entities.set(id, { name: name || null, refs });
      }
    }
    const workspacePath = isString(row["workspace_path"])
      ? row["workspace_path"]
      : "";
    const contentType = isString(row["content_type"])
      ? row["content_type"]
      : "";
    if (
      !deleting.has(id) &&
      workspacePath.length > 0 &&
      isMarkdownAssetRow({ content_type: contentType, name })
    ) {
      markdownSources.push({
        id,
        name,
        project_id: isString(row["project_id"]) ? row["project_id"] : "default",
        workspace_path: workspacePath,
        metadata
      });
    }
  }

  const hits: AssetReferenceHit[] = [];

  for (const spec of DOCUMENT_REFERENCE_TABLES) {
    if (!(await tableExists(spec.table))) {
      continue;
    }
    const columns = [
      spec.idColumn,
      ...(spec.nameColumn ? [spec.nameColumn] : []),
      ...(spec.skipWhenAssetIdDeleting ? ["asset_id"] : []),
      ...(spec.directIdColumns ?? []),
      ...spec.payloadColumns
    ];
    const { rows } = await executeRawQuery(
      `SELECT ${columns.join(", ")} FROM ${spec.table} WHERE user_id = ${p1}`,
      [userId]
    );
    for (const row of rows) {
      if (spec.skipWhenAssetIdDeleting) {
        const ownerAssetId = isString(row["asset_id"]) ? row["asset_id"] : "";
        if (deleting.has(ownerAssetId)) {
          continue;
        }
      }
      const foundRefs = new Set<string>();
      for (const directCol of spec.directIdColumns ?? []) {
        const rawDirect = row[directCol];
        if (isString(rawDirect) && rawDirect.length > 0) {
          foundRefs.add(rawDirect);
        }
      }
      for (const col of spec.payloadColumns) {
        const value = row[col];
        if (value === null || value === undefined || value === "") {
          continue;
        }
        if (isString(value) || isRecord(value) || Array.isArray(value)) {
          for (const id of findDocumentAssetReferences(value, {
            storyboard: spec.storyboard
          })) {
            foundRefs.add(id);
          }
        }
      }
      const matched = matchDeletingIds(deleting, entities, foundRefs, true);
      if (matched.length > 0) {
        const rawSourceId = row[spec.idColumn];
        const rawSourceName = spec.nameColumn ? row[spec.nameColumn] : null;
        hits.push({
          kind: spec.kind,
          sourceId: isString(rawSourceId) ? rawSourceId : "",
          sourceName: isString(rawSourceName) ? rawSourceName : null,
          assetIds: matched
        });
      }
    }
  }

  // Saved games (`TS-6`): check inline `document` column when present and collect
  // persisted revision/draft/undo workspace paths for filesystem scanning.
  const gameSources: GameScanSource[] = [];
  if (await tableExists("games")) {
    const gameCols = await tableColumns("games");
    if (gameCols.has("document")) {
      const cols = gameCols.has("name") ? "id, name, document" : "id, document";
      const { rows } = await executeRawQuery(
        `SELECT ${cols} FROM games WHERE user_id = ${p1}`,
        [userId]
      );
      for (const row of rows) {
        const docVal = row["document"];
        if (docVal === null || docVal === undefined || docVal === "") {
          continue;
        }
        if (isString(docVal) || isRecord(docVal) || Array.isArray(docVal)) {
          const matched = matchDeletingIds(
            deleting,
            entities,
            findDocumentAssetReferences(docVal),
            true
          );
          if (matched.length > 0) {
            hits.push({
              kind: "game",
              sourceId: isString(row["id"]) ? row["id"] : "",
              sourceName: isString(row["name"]) ? row["name"] : null,
              assetIds: matched
            });
          }
        }
      }
    }

    if (gameCols.has("source_root")) {
      const selectCols = ["id", "project_id", "source_root"];
      if (gameCols.has("name")) selectCols.push("name");
      if (gameCols.has("workspace_id")) selectCols.push("workspace_id");
      if (gameCols.has("current_revision")) selectCols.push("current_revision");
      if (gameCols.has("draft_version_id")) selectCols.push("draft_version_id");

      const { rows: gameRows } = await executeRawQuery(
        `SELECT ${selectCols.join(", ")} FROM games WHERE user_id = ${p1}`,
        [userId]
      );

      // Load retained undo draft digests from `game_draft_changes` when present.
      const undoDigestsByGame = new Map<string, Set<string>>();
      if (gameRows.length > 0 && (await tableExists("game_draft_changes"))) {
        const changeCols = await tableColumns("game_draft_changes");
        if (changeCols.has("game_id") && changeCols.has("before_digest")) {
          const { rows: changeRows } = await executeRawQuery(
            `SELECT c.game_id AS game_id, c.before_digest AS before_digest FROM game_draft_changes c INNER JOIN games g ON g.id = c.game_id WHERE g.user_id = ${p1}`,
            [userId]
          );
          for (const change of changeRows) {
            const gid = isString(change["game_id"]) ? change["game_id"] : "";
            const digest = isString(change["before_digest"])
              ? change["before_digest"]
              : "";
            if (gid && digest) {
              let set = undoDigestsByGame.get(gid);
              if (!set) {
                set = new Set<string>();
                undoDigestsByGame.set(gid, set);
              }
              set.add(digest);
            }
          }
        }
      }

      // Resolve `nodetool_workspaces` paths owned by `userId` in one query when available.
      const workspacePaths = new Map<string, string>();
      if (
        gameCols.has("workspace_id") &&
        (await tableExists("nodetool_workspaces"))
      ) {
        const { rows: wsRows } = await executeRawQuery(
          `SELECT id, path FROM nodetool_workspaces WHERE user_id = ${p1}`,
          [userId]
        );
        for (const ws of wsRows) {
          if (isString(ws["id"]) && isString(ws["path"]) && ws["path"].length > 0) {
            workspacePaths.set(ws["id"], ws["path"]);
          }
        }
      }

      for (const row of gameRows) {
        const gameId = isString(row["id"]) ? row["id"] : "";
        const sourceRoot = isString(row["source_root"])
          ? row["source_root"].replace(/\/+$/, "")
          : "";
        if (!gameId || !sourceRoot) {
          continue;
        }
        const gameName = isString(row["name"]) && row["name"].length > 0
          ? row["name"]
          : null;
        const projectId = isString(row["project_id"])
          ? row["project_id"]
          : "default";
        const wsId = isString(row["workspace_id"]) ? row["workspace_id"] : "";
        const wsPath = wsId ? (workspacePaths.get(wsId) ?? null) : null;
        const rev = isString(row["current_revision"])
          ? row["current_revision"]
          : "";
        const draftVer = isString(row["draft_version_id"])
          ? row["draft_version_id"]
          : "";

        const candidates = new Set<string>();
        if (rev) {
          candidates.add(`${sourceRoot}/revisions/${rev}/game.json`);
        }
        candidates.add(`${sourceRoot}/draft.json`);
        if (draftVer) {
          candidates.add(`${sourceRoot}/drafts/${draftVer}.json`);
          const dot = draftVer.indexOf(".");
          if (dot > 0) {
            candidates.add(`${sourceRoot}/drafts/${draftVer.slice(0, dot)}.json`);
          }
        }
        candidates.add(
          `${sourceRoot}/native/${draftVer || "initial"}.json`
        );
        for (const beforeDigest of undoDigestsByGame.get(gameId) ?? []) {
          candidates.add(`${sourceRoot}/drafts/${beforeDigest}.json`);
          const dot = beforeDigest.indexOf(".");
          if (dot > 0) {
            candidates.add(
              `${sourceRoot}/drafts/${beforeDigest.slice(0, dot)}.json`
            );
          }
        }

        gameSources.push({
          id: gameId,
          name: gameName,
          projectId,
          workspaceId: wsId || null,
          workspacePath: wsPath,
          candidatePaths: [...candidates]
        });
      }
    }
  }

  for (const [entityId, entity] of entities) {
    if (deleting.has(entityId)) {
      continue;
    }
    const matched = matchDeletingIds(deleting, entities, entity.refs, false);
    if (matched.length > 0) {
      hits.push({
        kind: "entity",
        sourceId: entityId,
        sourceName: entity.name,
        assetIds: matched
      });
    }
  }

  // Scan `document_undo_entries` (`forward_payload` / `inverse_payload`),
  // skipping self-owned rows where `kind IN ('model3d', 'text-document') AND
  // document_id IN (deletedAssetIds)` (D3 §3, Testing Decisions §6).
  // Also collect `snapshot_ref` blob hashes for filesystem scanning (`CARBON-CRIT-10` / `CPP-66`).
  const undoHits: UndoAssetReferenceDocument[] = [];
  const snapshotSourcesByKey = new Map<
    string,
    {
      kind: string;
      documentId: string;
      documentName: string | null;
      projectId: string;
      blobSha256: string;
      maxApplied: number | null;
      minUndone: number | null;
    }
  >();
  const docInfoCache = new Map<
    string,
    { readonly name: string | null; readonly projectId: string | null }
  >();
  const getDocInfo = async (docKind: string, docId: string) => {
    const key = `${docKind}\u0000${docId}`;
    let info = docInfoCache.get(key);
    if (!info) {
      info = await resolveUndoDocumentInfo(docKind, docId);
      docInfoCache.set(key, info);
    }
    return info;
  };
  if (await tableExists("document_undo_entries")) {
    const undoCols = await tableColumns("document_undo_entries");
    const hasPayloadFormat = undoCols.has("payload_format");
    const refSetCols = NORMALIZED_UNDO_REF_COLUMNS.filter((col) =>
      undoCols.has(col)
    );
    const selectCols = [
      "kind",
      "document_id",
      "seq",
      "state",
      ...(hasPayloadFormat ? ["payload_format"] : []),
      "forward_payload",
      "inverse_payload",
      ...refSetCols
    ];
    const { rows: undoRows } = await executeRawQuery(
      `SELECT ${selectCols.join(", ")} FROM document_undo_entries WHERE user_id = ${p1}`,
      [userId]
    );
    const byDoc = new Map<
      string,
      {
        kind: string;
        documentId: string;
        assetIds: Set<string>;
        maxApplied: number | null;
        minUndone: number | null;
      }
    >();

    for (const row of undoRows) {
      const docKind = isString(row["kind"]) ? row["kind"] : "";
      const docId = isString(row["document_id"]) ? row["document_id"] : "";
      if (!docKind || !docId) {
        continue;
      }
      if (SELF_OWNED_ASSET_DOCUMENT_KINDS.has(docKind) && deleting.has(docId)) {
        continue;
      }
      const seq = Number(row["seq"]);
      const state = isString(row["state"]) ? row["state"] : "";
      if (!Number.isFinite(seq) || (state !== "applied" && state !== "undone")) {
        continue;
      }
      const payloadFormat =
        hasPayloadFormat && isString(row["payload_format"])
          ? row["payload_format"]
          : undefined;
      const foundRefs = new Set<string>();
      for (const refCol of refSetCols) {
        const rawRefSet = row[refCol];
        if (isString(rawRefSet)) {
          addNormalizedRefSetColumnValues(rawRefSet, foundRefs);
        } else if (Array.isArray(rawRefSet)) {
          addNormalizedRefSetColumnValues(
            rawRefSet.filter((item): item is string => isString(item)),
            foundRefs
          );
        }
      }
      for (const col of ["forward_payload", "inverse_payload"] as const) {
        const value = row[col];
        if (value === null || value === undefined || value === "") {
          continue;
        }
        if (isString(value) || isRecord(value) || Array.isArray(value)) {
          for (const id of findUndoPayloadAssetReferences(value, {
            documentKind: docKind,
            payloadFormat
          })) {
            foundRefs.add(id);
          }
        }
        if (payloadFormat === "snapshot_ref" && isString(value)) {
          const blobSha256 = extractSnapshotRefBlobHash(value);
          if (blobSha256) {
            const snapKey = `${docKind}\u0000${docId}\u0000${blobSha256}`;
            let src = snapshotSourcesByKey.get(snapKey);
            if (!src) {
              const info = await getDocInfo(docKind, docId);
              src = {
                kind: docKind,
                documentId: docId,
                documentName: info.name,
                projectId: info.projectId ?? "default",
                blobSha256,
                maxApplied: null,
                minUndone: null
              };
              snapshotSourcesByKey.set(snapKey, src);
            }
            if (state === "applied") {
              src.maxApplied =
                src.maxApplied === null ? seq : Math.max(src.maxApplied, seq);
            } else {
              src.minUndone =
                src.minUndone === null ? seq : Math.min(src.minUndone, seq);
            }
          }
        }
      }
      const matched = matchDeletingIds(deleting, entities, foundRefs, true);
      if (matched.length === 0) {
        continue;
      }
      const key = `${docKind}\u0000${docId}`;
      let agg = byDoc.get(key);
      if (!agg) {
        agg = {
          kind: docKind,
          documentId: docId,
          assetIds: new Set<string>(),
          maxApplied: null,
          minUndone: null
        };
        byDoc.set(key, agg);
      }
      for (const id of matched) {
        agg.assetIds.add(id);
      }
      if (state === "applied") {
        agg.maxApplied =
          agg.maxApplied === null ? seq : Math.max(agg.maxApplied, seq);
      } else {
        agg.minUndone =
          agg.minUndone === null ? seq : Math.min(agg.minUndone, seq);
      }
    }

    const sortedEntries = [...byDoc.values()].sort((a, b) =>
      a.kind === b.kind
        ? a.documentId.localeCompare(b.documentId)
        : a.kind.localeCompare(b.kind)
    );
    for (const entry of sortedEntries) {
      const info = await getDocInfo(entry.kind, entry.documentId);
      undoHits.push({
        kind: entry.kind,
        documentId: entry.documentId,
        documentName: info.name,
        projectId: info.projectId,
        assetIds: [...entry.assetIds].sort(),
        maxReferencingAppliedSeq: entry.maxApplied,
        minReferencingUndoneSeq: entry.minUndone
      });
    }
  }

  const undoSnapshotSources: UndoSnapshotBlobScanSource[] = [
    ...snapshotSourcesByKey.values()
  ].map((src) => ({
    kind: src.kind,
    documentId: src.documentId,
    documentName: src.documentName,
    projectId: src.projectId,
    blobSha256: src.blobSha256,
    maxReferencingAppliedSeq: src.maxApplied,
    minReferencingUndoneSeq: src.minUndone
  }));

  return {
    hits,
    undoHits,
    deleting,
    entities,
    markdownSources,
    gameSources,
    undoSnapshotSources
  };
}

/**
 * Scan retained `snapshot_ref` undo blobs (`CARBON-CRIT-10` / `CPP-66` /
 * `SOL-FINAL-3`) and aggregate matches into `UndoAssetReferenceDocument`
 * entries preserving contiguous applied-prefix / undone-suffix bounds.
 */
export async function scanUndoSnapshotBlobAssetReferences(
  userId: string,
  scan: Pick<
    SavedDbReferenceScanResult,
    "deleting" | "entities" | "undoSnapshotSources"
  >,
  options: {
    /** Optional per-delete cache mapping `(projectId, blobSha256, isStoryboard)` to matched asset IDs. */
    readonly blobRefsCache?: Map<string, readonly string[]>;
  } = {}
): Promise<UndoAssetReferenceDocument[]> {
  const undoSnapshotSources = scan.undoSnapshotSources ?? [];
  if (scan.deleting.size === 0 || undoSnapshotSources.length === 0) {
    return [];
  }
  const folderCache = new Map<
    string,
    Awaited<ReturnType<typeof requireProjectFolder>>
  >();
  const blobMatchesByDoc = new Map<
    string,
    {
      kind: string;
      documentId: string;
      documentName: string | null;
      projectId: string | null;
      assetIds: Set<string>;
      maxApplied: number | null;
      minUndone: number | null;
    }
  >();
  for (const src of undoSnapshotSources) {
    const isStoryboard = src.kind === "storyboard";
    const cacheKey = `${src.projectId}\u0000${src.blobSha256}\u0000${isStoryboard ? "1" : "0"}`;
    let matched = options.blobRefsCache?.get(cacheKey);
    if (!matched) {
      const label = `Undo snapshot blob ${src.blobSha256} for ${src.kind} "${src.documentName || src.documentId}"`;
      let folder = folderCache.get(src.projectId);
      if (!folder) {
        try {
          folder = await requireProjectFolder(src.projectId, userId);
          folderCache.set(src.projectId, folder);
        } catch (error) {
          throw new AssetReferenceCheckUnavailableError(
            `${label} could not be checked for asset references: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
      const bytes = folder.nodetoolDir
        ? await readWorkspaceReferenceFileChecked(
            folder.nodetoolDir,
            `undo-blobs/${src.blobSha256}`,
            MAX_UNDO_BLOB_REFERENCE_BYTES,
            label
          )
        : await readWorkspaceReferenceFileChecked(
            folder.workspace,
            `.nodetool/undo-blobs/${src.blobSha256}`,
            MAX_UNDO_BLOB_REFERENCE_BYTES,
            label
          );
      if (!bytes) {
        throw new AssetReferenceCheckUnavailableError(
          `Cannot verify asset references in missing or corrupt undo snapshot blob ${src.blobSha256}`
        );
      }
      const text = markdownDecoder.decode(bytes);
      matched = matchDeletingIds(
        scan.deleting,
        scan.entities,
        findDocumentAssetReferences(text, {
          storyboard: isStoryboard
        }),
        true
      );
      options.blobRefsCache?.set(cacheKey, matched);
    }
    if (matched.length === 0) {
      continue;
    }
    const docKey = `${src.kind}\u0000${src.documentId}`;
    let agg = blobMatchesByDoc.get(docKey);
    if (!agg) {
      agg = {
        kind: src.kind,
        documentId: src.documentId,
        documentName: src.documentName,
        projectId: src.projectId,
        assetIds: new Set<string>(),
        maxApplied: null,
        minUndone: null
      };
      blobMatchesByDoc.set(docKey, agg);
    }
    for (const id of matched) {
      agg.assetIds.add(id);
    }
    const maxApp = src.maxReferencingAppliedSeq ?? null;
    const minUnd = src.minReferencingUndoneSeq ?? null;
    if (maxApp !== null) {
      agg.maxApplied =
        agg.maxApplied === null ? maxApp : Math.max(agg.maxApplied, maxApp);
    }
    if (minUnd !== null) {
      agg.minUndone =
        agg.minUndone === null ? minUnd : Math.min(agg.minUndone, minUnd);
    }
  }
  return [...blobMatchesByDoc.values()]
    .sort((a, b) =>
      a.kind === b.kind
        ? a.documentId.localeCompare(b.documentId)
        : a.kind.localeCompare(b.kind)
    )
    .map((agg) => ({
      kind: agg.kind,
      documentId: agg.documentId,
      documentName: agg.documentName,
      projectId: agg.projectId,
      assetIds: [...agg.assetIds].sort(),
      maxReferencingAppliedSeq: agg.maxApplied,
      minReferencingUndoneSeq: agg.minUndone
    }));
}

/**
 * Scan filesystem-backed Markdown documents (`TS-7`), saved game workspace
 * JSON files (`TS-6`), and retained `snapshot_ref` undo blobs (`CARBON-CRIT-10`
 * / `CPP-66` / `SOL-FINAL-3`), returning hard blocking hits separately from
 * undo-only `snapshot_ref` hits. Fails closed with
 * `AssetReferenceCheckUnavailableError` whenever a referenced project/game
 * folder, undo blob, or file cannot be checked or exceeds the scan size cap;
 * skips ONLY confirmed missing or intentionally excluded (nested-project) files.
 */
export async function scanSavedFilesystemAssetReferencesDetailed(
  userId: string,
  scan: Pick<
    SavedDbReferenceScanResult,
    | "deleting"
    | "entities"
    | "markdownSources"
    | "gameSources"
    | "undoSnapshotSources"
  >,
  options: {
    resolveGameWorkspace?: GameWorkspaceResolver | null;
    blobRefsCache?: Map<string, readonly string[]>;
  } = {}
): Promise<FilesystemReferenceScanResult> {
  const undoSnapshotSources = scan.undoSnapshotSources ?? [];
  if (
    scan.deleting.size === 0 ||
    (scan.markdownSources.length === 0 &&
      scan.gameSources.length === 0 &&
      undoSnapshotSources.length === 0)
  ) {
    return { hits: [], undoHits: [] };
  }

  const hits: AssetReferenceHit[] = [];

  for (const md of scan.markdownSources) {
    const label = `Saved Markdown document "${md.name || md.id}"`;
    let file: Awaited<ReturnType<typeof requireProjectAssetFile>>;
    try {
      file = await requireProjectAssetFile({
        user_id: userId,
        project_id: md.project_id,
        workspace_path: md.workspace_path
      });
    } catch (error) {
      if (error instanceof ProjectFolderUnavailableError) {
        throw new AssetReferenceCheckUnavailableError(
          `${label} could not be checked for asset references: ${error.message}`
        );
      }
      throw new AssetReferenceCheckUnavailableError(
        `${label} could not be checked for asset references: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    if (!file) {
      // No workspace_path or path belongs to a nested child project folder.
      continue;
    }
    const bytes = await readWorkspaceReferenceFileChecked(
      file.workspace,
      file.path,
      MAX_MARKDOWN_REFERENCE_BYTES,
      label
    );
    if (!bytes) {
      continue;
    }
    const text = markdownDecoder.decode(bytes);
    const matched = matchDeletingIds(
      scan.deleting,
      scan.entities,
      findDocumentAssetReferences(text),
      true
    );
    if (matched.length > 0) {
      hits.push({
        kind: "markdown_file",
        sourceId: md.id,
        sourceName: md.name || null,
        assetIds: matched
      });
    }
  }

  const projectFolders = new Map<string, Workspace>();
  const gameWorkspaces = new Map<string, Workspace>();
  const resolveGameWs =
    options.resolveGameWorkspace !== undefined
      ? options.resolveGameWorkspace
      : gameWorkspaceResolver;

  for (const game of scan.gameSources) {
    const label = `Saved game document "${game.name || game.id}"`;
    let localWsPath: string | null = null;
    let targetWorkspace: Workspace | null = null;

    if (game.workspaceId) {
      if (resolveGameWs) {
        const cached = gameWorkspaces.get(game.workspaceId);
        if (cached) {
          targetWorkspace = cached;
        } else {
          let resolved: Workspace | null;
          try {
            resolved = await resolveGameWs(userId, game.workspaceId);
          } catch (error) {
            throw new AssetReferenceCheckUnavailableError(
              `${label} could not be checked for asset references: ${
                error instanceof Error ? error.message : String(error)
              }`
            );
          }
          if (!resolved) {
            throw new AssetReferenceCheckUnavailableError(
              `${label} could not be checked for asset references: game workspace ${game.workspaceId} is unavailable`
            );
          }
          gameWorkspaces.set(game.workspaceId, resolved);
          targetWorkspace = resolved;
        }
      } else if (game.workspacePath && isAbsolute(game.workspacePath)) {
        localWsPath = game.workspacePath;
      } else {
        throw new AssetReferenceCheckUnavailableError(
          `${label} could not be checked for asset references: game workspace ${game.workspaceId} cannot be resolved`
        );
      }
    } else {
      const cached = projectFolders.get(game.projectId);
      if (cached) {
        targetWorkspace = cached;
      } else {
        try {
          const resolved = await requireProjectFolder(game.projectId, userId);
          projectFolders.set(game.projectId, resolved.workspace);
          targetWorkspace = resolved.workspace;
        } catch (error) {
          throw new AssetReferenceCheckUnavailableError(
            `${label} could not be checked for asset references: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
    }

    const matchedIds = new Set<string>();
    for (const rel of game.candidatePaths) {
      let bytes: Uint8Array | null;
      if (localWsPath) {
        bytes = await readLocalReferenceFileChecked(
          localWsPath,
          rel,
          MAX_GAME_REFERENCE_BYTES,
          label
        );
      } else if (targetWorkspace) {
        bytes = await readWorkspaceReferenceFileChecked(
          targetWorkspace,
          rel,
          MAX_GAME_REFERENCE_BYTES,
          label
        );
      } else {
        throw new AssetReferenceCheckUnavailableError(
          `${label} could not be checked for asset references`
        );
      }
      if (!bytes) {
        continue;
      }
      const text = markdownDecoder.decode(bytes);
      for (const id of matchDeletingIds(
        scan.deleting,
        scan.entities,
        findDocumentAssetReferences(text),
        true
      )) {
        matchedIds.add(id);
      }
    }
    if (matchedIds.size > 0) {
      hits.push({
        kind: "game",
        sourceId: game.id,
        sourceName: game.name,
        assetIds: [...matchedIds].sort()
      });
    }
  }

  const undoHits = await scanUndoSnapshotBlobAssetReferences(userId, scan, {
    blobRefsCache: options.blobRefsCache
  });

  return { hits, undoHits };
}

/**
 * Scan filesystem-backed Markdown documents (`TS-7`), saved game workspace
 * JSON files (`TS-6`), and retained `snapshot_ref` undo blobs (`CARBON-CRIT-10`
 * / `CPP-66`). Fails closed with `AssetReferenceCheckUnavailableError` whenever
 * a referenced project/game folder, undo blob, or file cannot be checked or
 * exceeds the scan size cap; skips ONLY confirmed missing or intentionally
 * excluded (nested-project) files.
 */
export async function scanSavedFilesystemAssetReferences(
  userId: string,
  scan: Pick<
    SavedDbReferenceScanResult,
    | "deleting"
    | "entities"
    | "markdownSources"
    | "gameSources"
    | "undoSnapshotSources"
  >,
  options: { resolveGameWorkspace?: GameWorkspaceResolver | null } = {}
): Promise<AssetReferenceHit[]> {
  const result = await scanSavedFilesystemAssetReferencesDetailed(
    userId,
    scan,
    options
  );
  return [...result.hits, ...undoHitsToAssetReferenceHits(result.undoHits)];
}

/**
 * Find every surviving saved document, version, saved game, Markdown project
 * file, or entity owned by `userId` that references any asset id in `assetIds`.
 *
 * A resource that is itself part of `assetIds` (such as a Markdown file or
 * entity deleted together with the referenced asset inside one folder) is not
 * reported as a surviving reference.
 */
export async function findSavedAssetReferences(
  userId: string,
  assetIds: Iterable<string>
): Promise<AssetReferenceHit[]> {
  const dbScan = await findSavedDbAssetReferences(userId, assetIds);
  const fsScan = await scanSavedFilesystemAssetReferencesDetailed(
    userId,
    dbScan
  );
  const mergedUndo = mergeUndoAssetReferenceDocuments(
    dbScan.undoHits,
    fsScan.undoHits
  );
  return [
    ...dbScan.hits,
    ...fsScan.hits,
    ...undoHitsToAssetReferenceHits(mergedUndo)
  ];
}

/** Human-readable summary describing why deleting one or more assets was refused. */
export function formatAssetInUseMessage(
  hits: readonly AssetReferenceHit[]
): string {
  if (hits.length === 0) {
    return "An asset is referenced by a saved document";
  }
  const summary = hits
    .slice(0, 3)
    .map((hit) => {
      const label = hit.sourceName ? `${hit.kind} "${hit.sourceName}"` : `${hit.kind} ${hit.sourceId}`;
      return label;
    })
    .join(", ");
  const extra = hits.length > 3 ? ` (+${hits.length - 3} more)` : "";
  return `Asset is in use and cannot be deleted (referenced by ${summary}${extra})`;
}
