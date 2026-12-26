import { z } from "zod";
import { SearchField, SearchKind } from "../search-metadata.js";
import { LOCAL_PATHS_MAX_REFS } from "./storage.js";

// ── Asset response ───────────────────────────────────────────────
// Mirrors `toAssetResponse` in the legacy http-api.ts handler. `get_url`
// and `thumb_url` are resolved server-side; `duration` is only set for
// audio/video assets.

/** The states of a video asset's preview proxy. */
export const videoProxyStatus = z.enum([
  "none",
  "queued",
  "running",
  "ready",
  "failed"
]);
export type VideoProxyStatus = z.infer<typeof videoProxyStatus>;

export const assetResponse = z.object({
  id: z.string(),
  user_id: z.string(),
  workflow_id: z.string().nullable(),
  parent_id: z.string().nullable(),
  name: z.string(),
  content_type: z.string(),
  size: z.number().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  sketch_document_id: z.string().nullable(),
  created_at: z.string(),
  /**
   * When the row last changed, a content overwrite included. An open editor
   * compares it with the value it loaded to notice a write from elsewhere.
   */
  updated_at: z.string().optional(),
  get_url: z.string().nullable(),
  thumb_url: z.string().nullable(),
  duration: z.number().nullable(),
  node_id: z.string().nullable(),
  job_id: z.string().nullable(),
  timeline_id: z.string().nullable().optional(),
  /** The project the asset belongs to; `"default"` for none. */
  project_id: z.string().optional(),
  /** The user starred this asset. */
  favorite: z.boolean().optional(),
  /**
   * Present on an asset that references a local file in place: true when
   * that file is missing or has changed since import or relink. Also true on
   * an asset whose file is missing from its project folder. An offline
   * asset's `get_url` answers 404 until `relinkExternal` points it at a file.
   */
  offline: z.boolean().optional(),
  /**
   * True on an asset that references a file outside its project folder in
   * place (linked media). Absent on every other asset.
   */
  linked: z.boolean().optional(),
  /**
   * The project-relative path of the asset's file in its project folder.
   * Absent on an asset with no file there.
   */
  workspace_path: z.string().optional(),
  /**
   * Present only on a video asset on a local server: the state of its
   * all-intra preview proxy. `ready` means `proxy_url` plays it. A proxy made
   * from an earlier version of the file is not ready.
   */
  proxy_status: videoProxyStatus.optional(),
  /**
   * The preview proxy's URL while `proxy_status` is `ready`, else null. For
   * the timeline preview only: export and every other reader use `get_url`.
   */
  proxy_url: z.string().nullable().optional(),
  /**
   * The absolute path of the file that holds the asset's bytes, for a native
   * client on the same machine that reads it in place. Present only when the
   * request sent {@link LOCAL_PATHS_HEADER} to a local server with file
   * storage; null when no file holds the bytes, as for an offline asset.
   */
  local_path: z.string().nullable().optional()
});
export type AssetResponse = z.infer<typeof assetResponse>;

/**
 * The request header (value `1`) that asks `assets.get`, `assets.list` and
 * `assets.recursive` for each asset's `local_path`. Other servers ignore it.
 */
export const LOCAL_PATHS_HEADER = "x-nodetool-local-paths";

// ── list (GET /api/assets) ───────────────────────────────────────
// All filter parameters are optional; legacy defaults to the user's
// home folder if none are specified.
export const listInput = z.object({
  parent_id: z.string().optional(),
  /** Restrict browsing to one project; omitted keeps the explicit global view. */
  project_id: z.string().optional(),
  content_type: z.string().optional(),
  workflow_id: z.string().optional(),
  node_id: z.string().optional(),
  job_id: z.string().optional(),
  timeline_id: z.string().optional(),
  /** Only starred assets, from every folder. */
  favorite: z.boolean().optional(),
  cursor: z.string().optional(),
  page_size: z.number().int().min(1).max(10000).default(10000)
});
export type ListInput = z.infer<typeof listInput>;

export const listOutput = z.object({
  assets: z.array(assetResponse),
  next: z.string().nullable()
});
export type ListOutput = z.infer<typeof listOutput>;

// ── get (GET /api/assets/:id) ────────────────────────────────────
export const getInput = z.object({
  id: z.string().min(1),
  /** Restrict a folder lookup to one project when it is used for navigation. */
  project_id: z.string().optional()
});
export type GetInput = z.infer<typeof getInput>;

// ── create (POST /api/assets, JSON-only) ─────────────────────────
// Multipart/file uploads stay on REST — only the JSON-creation path
// (e.g. folder creation, metadata-only asset registration) is exposed here.
export const createInput = z.object({
  name: z.string().min(1),
  content_type: z.string().min(1),
  parent_id: z.string().min(1),
  workflow_id: z.string().nullable().optional(),
  node_id: z.string().nullable().optional(),
  job_id: z.string().nullable().optional(),
  timeline_id: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  project_id: z.string().min(1).optional(),
  sketch_document_id: z.string().nullable().optional(),
  size: z.number().nullable().optional()
});
export type CreateInput = z.infer<typeof createInput>;

// ── createUpload / finalizeUpload (client-direct upload) ─────────
//
// Two-step upload that keeps object bytes out of the API process. The server
// creates the row, picks the storage key, and hands back a short-lived target
// scoped to that one key; the client PUTs the bytes straight to the storage
// backend and then calls `finalizeUpload`, which verifies what actually
// landed. `upload` is null on backends with no direct-upload concept (the
// local file store) — the client falls back to the multipart POST.

export const uploadTarget = z.object({
  url: z.string(),
  method: z.enum(["PUT", "POST"]),
  headers: z.record(z.string(), z.string()),
  expires_at: z.number()
});
export type UploadTarget = z.infer<typeof uploadTarget>;

export const createUploadInput = z.object({
  name: z.string().min(1),
  content_type: z.string().min(1),
  /** Empty or omitted means the user's root folder, as on `POST /api/assets/`. */
  parent_id: z.string().optional(),
  /** Declared byte size, checked against the upload cap before minting. */
  size: z.number().int().nonnegative(),
  workflow_id: z.string().nullable().optional(),
  node_id: z.string().nullable().optional(),
  job_id: z.string().nullable().optional(),
  timeline_id: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  project_id: z.string().min(1).optional()
});
export type CreateUploadInput = z.infer<typeof createUploadInput>;

export const createUploadOutput = z.object({
  asset_id: z.string(),
  /** Storage key the server assigned. Never chosen by the client. */
  key: z.string(),
  upload: uploadTarget.nullable()
});
export type CreateUploadOutput = z.infer<typeof createUploadOutput>;

export const finalizeUploadInput = z.object({
  asset_id: z.string().min(1),
  /**
   * Directory in the project folder the file was dropped on, relative to the
   * folder. Omitted, the upload goes to `Imported/`.
   */
  directory: z.string().optional()
});
export type FinalizeUploadInput = z.infer<typeof finalizeUploadInput>;

export const finalizeUploadOutput = assetResponse;
export type FinalizeUploadOutput = z.infer<typeof finalizeUploadOutput>;

// ── createExternal (reference a local file in place) ─────────────
// Desktop only. The server validates `path` against the local file roots and
// records it on the row; no bytes are copied. The response never carries the
// path, and `get_url` stays the id-based `/api/storage/...` URL.

export const externalImportConfigOutput = z.object({
  /** False in the cloud, in production, and on any non-file asset store. */
  enabled: z.boolean(),
  /** Files at or above this size are referenced in place. */
  threshold_bytes: z.number().int().positive()
});
export type ExternalImportConfigOutput = z.infer<
  typeof externalImportConfigOutput
>;

export const createExternalInput = z.object({
  /** Absolute path of the file on the server's disk. */
  path: z.string().min(1),
  /** Defaults to the file's base name. */
  name: z.string().min(1).optional(),
  /** Inferred from the name when omitted or generic. */
  content_type: z.string().optional(),
  /** Empty or omitted means the user's root folder. */
  parent_id: z.string().optional(),
  project_id: z.string().min(1).optional(),
  workflow_id: z.string().nullable().optional()
});
export type CreateExternalInput = z.infer<typeof createExternalInput>;

export const createExternalOutput = assetResponse;
export type CreateExternalOutput = z.infer<typeof createExternalOutput>;

// ── relinkExternal (point an asset at another file) ──────────────
// Keeps the asset id and `get_url`. An absolute path is validated again
// against the local file roots, and the file's size and mtime are recorded
// anew. An asset whose file is in its project folder is pointed at a file in
// that folder, or at a file outside it, which is copied in.

export const relinkExternalInput = z.object({
  id: z.string().min(1),
  /**
   * Absolute path of the replacement file on the server's disk. For an asset
   * in a project folder, a relative path names a file in that folder.
   */
  path: z.string().min(1)
});
export type RelinkExternalInput = z.infer<typeof relinkExternalInput>;

export const relinkExternalOutput = assetResponse;
export type RelinkExternalOutput = z.infer<typeof relinkExternalOutput>;

// ── collect (copy a project's linked files into its folder) ──────
// Each linked file is copied into `Imported/`, verified, and its row pointed
// at the copy. Asset ids stay. A linked file that is offline is skipped.

export const collectInput = z.object({
  project_id: z.string().min(1)
});
export type CollectInput = z.infer<typeof collectInput>;

const uncollectedAsset = z.object({
  id: z.string(),
  name: z.string(),
  reason: z.string()
});

export const collectOutput = z.object({
  copied: z.array(
    z.object({ id: z.string(), name: z.string(), workspace_path: z.string() })
  ),
  /** Linked files that are missing or changed since they were linked. */
  skipped: z.array(uncollectedAsset),
  /** Linked files whose copy could not be written or verified. */
  failed: z.array(uncollectedAsset),
  /** The request was cancelled before every linked file was tried. */
  interrupted: z.boolean()
});
export type CollectOutput = z.infer<typeof collectOutput>;

// ── ensureProxy (preview proxy for a video asset) ─────────────────
// Queues an all-intra preview proxy for a video asset at any size and answers
// the current state. Local server only.

export const ensureProxyInput = z.object({
  id: z.string().min(1)
});
export type EnsureProxyInput = z.infer<typeof ensureProxyInput>;

export const ensureProxyOutput = z.object({
  status: videoProxyStatus,
  proxy_url: z.string().nullable()
});
export type EnsureProxyOutput = z.infer<typeof ensureProxyOutput>;

// ── ensureThumbnail (background thumbnail repair for media assets) ─
// Checks whether a raster-thumbnailed asset (video, audio, image, PDF) has its
// stored thumbnail, enqueues a deduplicated background repair when missing,
// and answers the current state.

export const thumbnailStatus = z.enum([
  "none",
  "queued",
  "running",
  "ready",
  "failed"
]);
export type ThumbnailStatus = z.infer<typeof thumbnailStatus>;

export const ensureThumbnailInput = z.object({
  id: z.string().min(1)
});
export type EnsureThumbnailInput = z.infer<typeof ensureThumbnailInput>;

export const ensureThumbnailOutput = z.object({
  status: thumbnailStatus,
  thumb_url: z.string().nullable()
});
export type EnsureThumbnailOutput = z.infer<typeof ensureThumbnailOutput>;

// ── storeThumbnail (a thumbnail the client drew) ─────────────────
// The server has no renderer for a 3D model, so the first browser that shows
// one draws it and stores the picture as the asset's thumbnail. `updated_at`
// is the version the picture was drawn from: a model saved since then keeps
// no picture of its previous contents.
/** Longest base64 picture accepted: about 1.5 MB of image bytes. */
export const DRAWN_THUMBNAIL_MAX_BASE64 = 2_000_000;

export const storeThumbnailInput = z.object({
  id: z.string().min(1),
  updated_at: z.string().min(1),
  /** The picture's bytes, base64, without a `data:` prefix. */
  image: z.string().min(1).max(DRAWN_THUMBNAIL_MAX_BASE64)
});
export type StoreThumbnailInput = z.infer<typeof storeThumbnailInput>;

export const storeThumbnailOutput = z.object({
  thumb_url: z.string().nullable()
});
export type StoreThumbnailOutput = z.infer<typeof storeThumbnailOutput>;

// ── update (PUT /api/assets/:id) ─────────────────────────────────
// The `data` field (base64 or utf-8 content) is supported here for
// small text/data writes; large binary uploads should go through the
// multipart REST endpoint instead.
export const updateInput = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  content_type: z.string().optional(),
  parent_id: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Reject the update if metadata changed since the caller read the asset. */
  expected_metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  /**
   * Reject the update if the row's `updated_at` changed since the caller read
   * it. Document editors autosave with this compare-and-swap token.
   */
  expected_updated_at: z.string().optional(),
  sketch_document_id: z.string().nullable().optional(),
  timeline_id: z.string().nullable().optional(),
  favorite: z.boolean().optional(),
  /**
   * Replace the asset's tags, stored as `metadata.tags`. Tags are lower-cased
   * and deduplicated, and library search indexes them as text and a filter.
   */
  tags: z.array(z.string()).optional(),
  size: z.number().optional(),
  data: z.string().nullable().optional(),
  data_encoding: z.enum(["base64", "utf-8"]).nullable().optional()
});
export type UpdateInput = z.infer<typeof updateInput>;

// ── copyToProject ────────────────────────────────────────────────
// Use an asset of another project, Personal included, in `project_id`. The
// file is copied into the project's `Imported/` directory and the copy is
// returned; the same unchanged source returns the same copy. An asset of the
// project itself comes back as it is, with `copied: false`.
export const copyToProjectInput = z.object({
  asset_id: z.string().min(1),
  project_id: z.string().min(1)
});
export type CopyToProjectInput = z.infer<typeof copyToProjectInput>;

export const copyToProjectOutput = z.object({
  asset: assetResponse,
  copied: z.boolean()
});
export type CopyToProjectOutput = z.infer<typeof copyToProjectOutput>;

// ── delete (DELETE /api/assets/:id) ──────────────────────────────
// Cascading delete: folders remove all contents recursively. Response
// carries every id that was deleted so clients can invalidate caches.
export const deleteInput = z.object({
  id: z.string().min(1),
  clearUndoReferences: z.boolean().optional()
});
export type DeleteInput = z.infer<typeof deleteInput>;

export const deleteOutput = z.object({
  deleted_asset_ids: z.array(z.string())
});
export type DeleteOutput = z.infer<typeof deleteOutput>;

// ── children (GET /api/assets/:id/children) ──────────────────────
// Returns a trimmed list of direct children (just id/name/content_type).
export const childrenInput = z.object({
  id: z.string().min(1),
  limit: z.number().int().min(1).max(10000).default(100)
});
export type ChildrenInput = z.infer<typeof childrenInput>;

export const childAsset = z.object({
  id: z.string(),
  name: z.string(),
  content_type: z.string()
});
export type ChildAsset = z.infer<typeof childAsset>;

export const childrenOutput = z.object({
  assets: z.array(childAsset),
  next: z.string().nullable()
});
export type ChildrenOutput = z.infer<typeof childrenOutput>;

// ── recursive (GET /api/assets/:id/recursive) ────────────────────
// Flat list of every asset under the folder, including nested sub-folders.
export const recursiveInput = z.object({
  id: z.string().min(1),
  /** Restrict the recursive folder walk to one project. */
  project_id: z.string().optional(),
  /**
   * Page the walk. With `page_size` the first page holds every folder and the
   * newest files; later pages hold older files only. Without it the whole
   * tree comes back in one response.
   */
  page_size: z.number().int().min(1).max(10000).optional(),
  /** The `next` of the previous page. */
  cursor: z.string().optional()
});
export type RecursiveInput = z.infer<typeof recursiveInput>;

export const recursiveOutput = z.object({
  assets: z.array(assetResponse),
  /** Cursor of the next page, or null on the last one. Paged calls only. */
  next: z.string().nullable().optional()
});
export type RecursiveOutput = z.infer<typeof recursiveOutput>;

// ── search (GET /api/assets/search) ──────────────────────────────
// Searches the library index: name, generation prompt, description and tags,
// case-insensitive, best match first. An empty query lists every asset,
// newest first, which lets the `@`-mention typeahead show a list of assets
// before the user narrows it.
export const searchInput = z.object({
  query: z.string(),
  /** Restrict search results to one project; omitted is the explicit global search. */
  project_id: z.string().optional(),
  content_type: z.string().optional(),
  page_size: z.number().int().min(1).max(10000).default(200),
  cursor: z.string().optional(),
  /** Only assets a run of this workflow produced. */
  workflow_id: z.string().optional(),
  /** Only starred assets. */
  favorite: z.boolean().optional(),
  /** Every tag must be present. */
  tags: z.array(z.string()).optional(),
  /** Only assets generated by this model. */
  model: z.string().optional(),
  /** Only assets indexed as this kind, such as `entity` for References. */
  kind: SearchKind.optional(),
  /** ISO dates bounding when the asset was created. */
  created_after: z.string().optional(),
  created_before: z.string().optional()
});
export type SearchInput = z.infer<typeof searchInput>;

export const searchOutput = z.object({
  assets: z.array(
    assetResponse.extend({
      /** The folder the asset is shown under, such as `Home / Renders`. */
      folder_path: z.string().nullable().optional(),
      /** The best passage that matched, such as the prompt or a page of the text. */
      match: z
        .object({
          field: SearchField,
          snippet: z.string(),
          locator: z.record(z.string(), z.unknown()).nullable()
        })
        .nullable()
        .optional()
    })
  ),
  next_cursor: z.string().nullable(),
  /** Every asset that matches, across pages. */
  total_count: z.number(),
  is_global_search: z.boolean()
});
export type SearchOutput = z.infer<typeof searchOutput>;

// ── byFilename (GET /api/assets/by-filename/:filename) ───────────
export const byFilenameInput = z.object({
  filename: z.string().min(1)
});
export type ByFilenameInput = z.infer<typeof byFilenameInput>;

// ── resolve ──────────────────────────────────────────────────────
// The files behind a batch of assets, for a native client that resolves the
// media of a document before it plays: the original, the proxy and the
// thumbnail of each asset. Local paths follow the rules of storage.localPaths.

/** Most asset ids one resolve call answers: the storage.localPaths batch limit. */
export const RESOLVE_MAX_ASSET_IDS = LOCAL_PATHS_MAX_REFS;

export const resolveInput = z.object({
  asset_ids: z.array(z.string().min(1)).min(1).max(RESOLVE_MAX_ASSET_IDS)
});
export type ResolveInput = z.infer<typeof resolveInput>;

/** One file of an asset. */
export const resolvedAssetFile = z.object({
  /** The URL that serves the file, or null when the server cannot build one. */
  url: z.string().nullable(),
  content_type: z.string(),
  /** Bytes: the local file's size when `path` is set, else the stored size, else null. */
  size: z.number().nullable(),
  /** The asset row's `updated_at`, which versions every file of the asset. */
  updated_at: z.string(),
  /** The local file, on a local server with file storage only. */
  path: z.string().nullable(),
  /** The local file's modification time in epoch milliseconds, or null without `path`. */
  modified_at: z.number().nullable()
});
export type ResolvedAssetFile = z.infer<typeof resolvedAssetFile>;

export const resolvedAsset = z.object({
  /** The id as the caller sent it. */
  asset_id: z.string(),
  /** Null when `error` is set. */
  original: resolvedAssetFile.nullable(),
  /** A video's preview proxy. `url` and `path` are null until `status` is `ready`. */
  proxy: resolvedAssetFile.extend({ status: videoProxyStatus }).nullable(),
  /** Null for an asset kind without a thumbnail. */
  thumbnail: resolvedAssetFile.nullable(),
  /**
   * Why this id has no files. `NOT_FOUND` covers an unknown id and one the
   * caller may not read. `INVALID_INPUT` is a folder or an ambiguous short
   * id. `OFFLINE` is an asset whose original file is missing: a linked file
   * that cannot be read, or a project file the reconciler found missing.
   */
  error: z
    .object({
      code: z.enum(["NOT_FOUND", "INVALID_INPUT", "OFFLINE"]),
      message: z.string()
    })
    .nullable()
});
export type ResolvedAsset = z.infer<typeof resolvedAsset>;

export const resolveOutput = z.object({
  /** One entry per input id, in input order. */
  assets: z.array(resolvedAsset)
});
export type ResolveOutput = z.infer<typeof resolveOutput>;
