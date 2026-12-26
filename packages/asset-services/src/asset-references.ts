/**
 * Asset references inside stored documents, and keeping them inside one
 * project (PRD D10).
 *
 * Document formats evolve independently, but stored asset locators
 * (`asset://<id>.<ext>`) and the fields that hold asset ids share stable
 * names. Discovery reads those, never arbitrary nested `id` fields.
 */
import { Asset, executeRawQuery, getDbType } from "@nodetool-ai/models";
import {
  ENTITY_METADATA_KEY,
  isRecord,
  isShortResourceId,
  isString,
  refsOf
} from "@nodetool-ai/protocol";
import { getProjectFolderResolver } from "@nodetool-ai/runtime";
import { copyAssetToProject } from "./copy-asset-to-project.js";
import { projectAssetFile } from "./project-asset-file.js";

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
  | "saved_document";

/** One surviving saved resource that references one or more target assets. */
export interface AssetReferenceHit {
  readonly kind: AssetReferenceSourceKind;
  readonly sourceId: string;
  readonly sourceName: string | null;
  readonly assetIds: readonly string[];
}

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

/** Maximum Markdown file size scanned for asset references (matches C++ daemon 16 MiB cap). */
const MAX_MARKDOWN_REFERENCE_BYTES = 16 * 1024 * 1024;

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

/**
 * Find every surviving saved document, version, Markdown project file, or
 * entity owned by `userId` that references any asset id in `assetIds`.
 *
 * A resource that is itself part of `assetIds` (such as a Markdown file or
 * entity deleted together with the referenced asset inside one folder) is not
 * reported as a surviving reference.
 */
export async function findSavedAssetReferences(
  userId: string,
  assetIds: Iterable<string>
): Promise<AssetReferenceHit[]> {
  const deleting = new Set<string>();
  for (const id of assetIds) {
    if (id.length > 0) {
      deleting.add(id);
    }
  }
  if (deleting.size === 0) {
    return [];
  }

  const p1 = bindParam(1);
  const entities = new Map<string, { name: string | null; refs: Set<string> }>();
  const { rows: assetRows } = await executeRawQuery(
    `SELECT id, name, project_id, content_type, workspace_path, metadata FROM nodetool_assets WHERE user_id = ${p1}`,
    [userId]
  );

  const markdownRows: Array<{
    id: string;
    name: string;
    project_id: string;
    workspace_path: string;
    metadata: Record<string, unknown> | null;
  }> = [];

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
      markdownRows.push({
        id,
        name,
        project_id: isString(row["project_id"]) ? row["project_id"] : "default",
        workspace_path: workspacePath,
        metadata
      });
    }
  }

  const matchDeleting = (refs: Iterable<string>, expandEntities: boolean): string[] => {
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
  };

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
      const matched = matchDeleting(foundRefs, true);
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

  for (const md of markdownRows) {
    const file = await projectAssetFile({
      user_id: userId,
      project_id: md.project_id,
      workspace_path: md.workspace_path,
      metadata: md.metadata
    });
    if (!file) {
      continue;
    }
    const info = await file.workspace.stat(file.path).catch(() => null);
    if (!info || info.isDirectory) {
      continue;
    }
    if (info.size > MAX_MARKDOWN_REFERENCE_BYTES) {
      throw new Error(
        `Saved Markdown document "${md.name || md.id}" exceeds the ${MAX_MARKDOWN_REFERENCE_BYTES} byte reference scan limit`
      );
    }
    const bytes = await file.workspace.read(file.path);
    if (!bytes) {
      continue;
    }
    const text = markdownDecoder.decode(bytes);
    const matched = matchDeleting(findDocumentAssetReferences(text), true);
    if (matched.length > 0) {
      hits.push({
        kind: "markdown_file",
        sourceId: md.id,
        sourceName: md.name || null,
        assetIds: matched
      });
    }
  }

  for (const [entityId, entity] of entities) {
    if (deleting.has(entityId)) {
      continue;
    }
    const matched = matchDeleting(entity.refs, false);
    if (matched.length > 0) {
      hits.push({
        kind: "entity",
        sourceId: entityId,
        sourceName: entity.name,
        assetIds: matched
      });
    }
  }

  return hits;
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
