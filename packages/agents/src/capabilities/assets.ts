/**
 * The `assets` capability module — everything an agent does with stored media.
 *
 * Eight capabilities that used to be eight `Tool` subclasses spread over four
 * files: `list_assets` / `get_asset`, `save_asset` / `read_asset`,
 * `asset_search` / `asset_list`, and `list_images` / `view_image`. The
 * design's mapping table folds the library and image tools in here rather
 * than leaving them beside the file tools.
 *
 * Wire names, descriptions and schemas are unchanged. `view_image` keeps its
 * result shape to the byte: the executors strip `image_content` out of the
 * result and forward the pixels as provider image blocks (`image-injection.ts`),
 * so anything that reshapes it silently blinds the model.
 *
 * `list_images` and `view_image` are the two capabilities whose identity is a
 * Zod schema rather than a hand-written JSON one. Their `inputSchema` is
 * derived with `zodToJsonSchema` from the `zodSchema` their spec carries, and
 * the argument check runs once per entrance in `validateCapabilityArgs`
 * (`./args.ts`) — never here.
 */

import { Buffer } from "node:buffer";
import {
  extractImageRegion,
  type ImageRegion,
  type ProcessingContext
} from "@nodetool-ai/runtime";
import type { AssetRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import { isSystemEntityMetadata } from "@nodetool-ai/protocol";
import {
  requireCapabilityMethod,
  resolveCapabilityMethod
} from "./store-port.js";
import {
  SVG_MIME,
  detectImageMime as sniffImageMime,
  isSafePublicHttpsUrl,
  isSvgBytes,
  loadMediaRefBytes,
  rasterizeSvg,
  safeFetch
} from "@nodetool-ai/runtime";
import { filesystemPathForUri, mimeForPath } from "../sandbox-media-ref.js";
import { MIME_TO_EXT } from "../tools/asset-persist.js";
import { userIdOf } from "../tools/mcp-tool-support.js";
import type {
  CapabilityExport,
  CapabilityImpl,
  CapabilityModule
} from "./types.js";
import {
  listAssetsSpec,
  getAssetSpec,
  saveAssetSpec,
  readAssetSpec,
  assetSearchSpec,
  assetListSpec,
  listImagesSpec,
  viewImageSpec,
  updateAssetSpec,
  DEFAULT_LIMIT,
  MAX_LIMIT
} from "./assets.specs.js";
import {
  isNonBlankString,
  isNumber,
  isObjectLike,
  isRecord,
  isString
} from "../utils/type-guards.js";
import {
  parseOptionalDirectoryParam,
  resolveOwnedProjectIdParam,
  resolveProjectId,
  resolveReadProjectId
} from "./project-scope.js";
import {
  isSandboxStorageKey,
  isStorageReference,
  ownedStorageReference,
  storageKeyOf,
  storageRoutePathOfUrl
} from "./storage-reference.js";
import { hasTemporaryImageHandle } from "../tools/image-injection.js";

// ---------------------------------------------------------------------------
// Shared projections
// ---------------------------------------------------------------------------

function fileExtensionOf(asset: { name: string }): string {
  const dot = asset.name.lastIndexOf(".");
  return dot >= 0 ? asset.name.slice(dot + 1).toLowerCase() : "";
}

/**
 * An asset row as `list_assets` / `get_asset` report it. Deliberately metadata
 * only: the signed download URLs on the HTTP response come from the server's
 * storage adapter, and an agent that wants the bytes calls `read_asset`.
 */
function assetRecord(asset: AssetRow) {
  const ext = fileExtensionOf(asset);
  return {
    id: asset.id,
    user_id: asset.user_id,
    project_id: asset.project_id ?? null,
    workflow_id: asset.workflow_id ?? null,
    parent_id: asset.parent_id ?? null,
    name: asset.name,
    content_type: asset.content_type,
    // The canonical reference an agent can paste into a workflow property or
    // pass to media tools.
    uri: ext ? `asset://${asset.id}.${ext}` : `asset://${asset.id}`,
    size: asset.size ?? null,
    duration: asset.duration ?? null,
    created_at: asset.created_at,
    metadata: asset.metadata ?? null
  };
}

type AssetHandleSource = {
  id: string;
  name: string;
  content_type: string;
  size?: number | null;
  duration?: number | null;
  created_at: string;
  metadata?: Record<string, unknown> | null;
};

/** Build the canonical `asset://<id>.<ext>` uri for an asset. */
function assetUri(asset: { id: string; name: string }): string {
  const ext = fileExtensionOf(asset);
  return ext ? `asset://${asset.id}.${ext}` : `asset://${asset.id}`;
}

/** The lightweight handle the library capabilities return — no bytes. */
function toHandle(asset: AssetHandleSource) {
  const metadata = asset.metadata ?? {};
  return {
    asset_id: asset.id,
    name: asset.name,
    content_type: asset.content_type,
    uri: assetUri(asset),
    size: asset.size ?? null,
    duration: asset.duration ?? null,
    width: isNumber(metadata.width) ? metadata.width : null,
    height: isNumber(metadata.height) ? metadata.height : null,
    created_at: asset.created_at
  };
}

function resolveLimit(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0
    ? Math.min(Math.floor(n), MAX_LIMIT)
    : DEFAULT_LIMIT;
}

async function resolveAssetReadScope(
  run: Parameters<CapabilityImpl>[0],
  params: Record<string, unknown>
): Promise<{ projectId: string } | { error: string }> {
  const named = await resolveOwnedProjectIdParam(run, params);
  if ("error" in named) return named;
  if (named.projectId !== undefined) {
    return { projectId: named.projectId };
  }
  return { projectId: await resolveReadProjectId(run, {}) };
}

function assetMatchesProject(
  asset: AssetRow,
  projectId: string,
  userId: string
): boolean {
  if (asset.project_id === projectId) return true;
  if (
    projectId === `personal:${userId}` &&
    (!asset.project_id || asset.project_id === "default")
  ) {
    return true;
  }
  return false;
}

async function findRunAsset(
  run: Parameters<CapabilityImpl>[0],
  assetId: string,
  overrideProjectId?: string
): Promise<AssetRow | null> {
  // Resolve first: it may move the row into Personal before it is read.
  const userId = userIdOf(run.context);
  const projectId =
    overrideProjectId ?? (await resolveReadProjectId(run, {}));
  const getAssetFn = await requireCapabilityMethod(run, "getAsset");
  const asset = await getAssetFn({ userId, id: assetId });
  if (!asset) {
    return null;
  }
  return assetMatchesProject(asset, projectId, userId) ? asset : null;
}

function assetIdFromReference(value: string): string | null {
  const routePath = storageRoutePathOfUrl(value);
  let path: string;
  if (value.startsWith("asset://")) {
    path = value.slice("asset://".length);
  } else if (value.startsWith("/api/storage/")) {
    path = value.slice("/api/storage/".length);
  } else if (value.startsWith("api/storage/")) {
    path = value.slice("api/storage/".length);
  } else if (routePath !== null) {
    path = routePath.slice("/api/storage/".length);
  } else if (/^(?:memory|file|s3|supabase):\/\//i.test(value)) {
    path = value.slice(value.indexOf("://") + 3);
  } else if (!value.includes("://") && !value.startsWith("/api/")) {
    path = value;
  } else {
    return null;
  }
  const withoutQuery = path.split(/[?#]/)[0] ?? "";
  const base = withoutQuery.slice(withoutQuery.lastIndexOf("/") + 1);
  return base.replace(/_thumb(?=\.[^.]+$)/, "").replace(/\.[^.]+$/, "") || null;
}

function sanitizeFallbackDirectory(directory: string): string | null {
  if (!directory) return "";
  if (
    directory.startsWith("/") ||
    directory.includes("\\") ||
    /[\u0000-\u001f]/.test(directory)
  ) {
    return null;
  }
  const segments = directory.split("/").filter((part) => part.length > 0);
  if (segments.length === 0) return "";
  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg === ".nodetool") {
      return null;
    }
  }
  return segments.join("/");
}

function sanitizeFallbackAssetName(name: string): string | null {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    [...name].some((ch) => ch.charCodeAt(0) < 0x20)
  ) {
    return null;
  }
  return name;
}

const scopedAssetStorageKey = (
  run: Parameters<CapabilityImpl>[0],
  name: string,
  projectId?: string,
  directory?: string
): string => {
  const scope = projectId ?? resolveProjectId(run, {});
  const prefix = directory ? `${directory}/` : "";
  return `projects/${scope}/assets/${prefix}${name}`;
};

const requiresStoredAssetOwnership = (value: string): boolean =>
  value.startsWith("asset://") ||
  isStorageReference(value) ||
  /^file:\/\//i.test(value);

/**
 * Whether a reference names a key under the run's own project. Only the path
 * counts: a query or fragment is not part of the key a storage adapter reads,
 * so `<another user's key>?projects/<pid>/` must not pass. A `..` segment
 * could climb out of the project, so it never passes either.
 */
const isRunProjectStorageReference = (
  run: Parameters<CapabilityImpl>[0],
  value: string,
  projectId?: string
): boolean => {
  if (!isStorageReference(value) && !/^file:\/\//i.test(value)) {
    return false;
  }
  // An http(s) URL is read by its parsed pathname, where `%2e%2e` is already a
  // dot segment. A storage adapter decodes the key, so check it decoded too.
  let key = storageKeyOf(value);
  try {
    key = decodeURIComponent(key);
  } catch {
    return false;
  }
  if (key.split(/[\\/]/).some((segment) => segment === ".." || segment === ".")) {
    return false;
  }
  const scope = projectId ?? resolveProjectId(run, {});
  return key.startsWith(`projects/${scope}/`);
};

/**
 * Validate caller-supplied asset/storage references against tenant & project
 * ownership and rewrite validated storage references to `asset://<id>` so
 * unrewritten bucket keys never reach `loadMediaRefBytes`.
 */
async function resolveOwnedAssetReference(
  run: Parameters<CapabilityImpl>[0],
  rawRef: string,
  projectId?: string
): Promise<{ ok: true; ref: string } | { ok: false; error: string }> {
  const ref = rawRef.trim();
  const effectiveProjectId = projectId ?? resolveProjectId(run, {});
  if (isStorageReference(ref)) {
    const owned = await ownedStorageReference(
      run.context,
      ref,
      effectiveProjectId
    );
    if (!owned.ok) {
      return { ok: false, error: owned.error };
    }
    if (owned.ref.startsWith("asset://")) {
      const assetId = assetIdFromReference(owned.ref);
      const asset = assetId
        ? await findRunAsset(run, assetId, projectId)
        : null;
      if (!asset) {
        return { ok: false, error: `Asset ${assetId ?? ref} was not found.` };
      }
      return { ok: true, ref: `asset://${asset.id}` };
    }
    let decodedKey = storageKeyOf(ref);
    try {
      decodedKey = decodeURIComponent(decodedKey);
    } catch {
      return { ok: false, error: `Asset ${ref} was not found.` };
    }
    if (
      isRunProjectStorageReference(run, ref, projectId) ||
      isSandboxStorageKey(decodedKey)
    ) {
      return { ok: true, ref: owned.ref };
    }
    const assetId = assetIdFromReference(ref);
    const asset = assetId ? await findRunAsset(run, assetId, projectId) : null;
    if (!asset) {
      return { ok: false, error: `Asset ${assetId ?? ref} was not found.` };
    }
    if (
      /^(?:memory|s3|supabase):\/\//i.test(ref) ||
      storageRoutePathOfUrl(ref) !== null
    ) {
      return { ok: true, ref: `asset://${asset.id}` };
    }
    return { ok: true, ref };
  }
  if (ref.startsWith("asset://") || /^file:\/\//i.test(ref)) {
    if (
      /^file:\/\//i.test(ref) &&
      isRunProjectStorageReference(run, ref, projectId)
    ) {
      return { ok: true, ref };
    }
    const assetId = assetIdFromReference(ref);
    const asset = assetId ? await findRunAsset(run, assetId, projectId) : null;
    if (!asset) {
      return { ok: false, error: `Asset ${assetId ?? ref} was not found.` };
    }
    return {
      ok: true,
      ref: ref.startsWith("asset://") ? ref : `asset://${asset.id}`
    };
  }
  return { ok: true, ref };
}

/**
 * Bytes for an agent-supplied reference, without ever reading the host disk.
 * `loadMediaRefBytes` falls back to reading `file://` URIs and absolute paths
 * directly, which on a remote MCP session or a cloud chat is any file the
 * server process can open. A filesystem-shaped reference is answered by the
 * storage adapter alone, which confines it to the storage root.
 */
async function loadReferenceBytes(
  context: ProcessingContext,
  ref: { uri: string; asset_id?: string }
): Promise<Uint8Array | null> {
  if (filesystemPathForUri(ref.uri) !== null) {
    return (await context.storage?.retrieve(ref.uri)) ?? null;
  }
  return loadMediaRefBytes(ref, context);
}

/** What `read_asset` answers with when it found the bytes. */
interface ReadAssetResult {
  success: true;
  name: string;
  content: string;
  content_base64?: string;
  binary: boolean;
  uri: string | null;
  size: number;
}

/** The crop/downscale bag `extractImageRegion` takes. */
interface ImageExtractOptions {
  region?: ImageRegion;
  maxSide?: number;
  sourceMime?: string;
}

/** What `view_image` answers with once it has the image in hand. */
interface ViewImageResult {
  ok: true;
  image_id: string;
  /** The stored asset the image came from, when it came from one. */
  asset_id?: string;
  mimeType: string | undefined;
  detail: "low" | "high";
  width?: number;
  height?: number;
  note: string;
  image_content: { uri: string | undefined; mimeType: string | undefined };
}

const listAssets: CapabilityExport = {
  spec: listAssetsSpec,
  impl: async (run, params) => {
    const source = String(params["source"] ?? "user");
    const query = params["query"] as string | undefined;
    const contentType = params["content_type"] as string | undefined;
    const rawLimit = Number(params["limit"] ?? 100);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 100;
    const cursor =
      isString(params["cursor"]) && params["cursor"].trim()
        ? params["cursor"].trim()
        : undefined;
    const userId = userIdOf(run.context);

    // Package assets are files shipped with a node package, not database rows;
    // they stay on the REST route that serves them.
    if (source === "package") {
      // Package assets are files inside the installed node packages, served
      // by the server from its own install — there is no row to read.
      return run.listPackageAssets
        ? { assets: await run.listPackageAssets({ limit }), next: null }
        : {
            error:
              "Package assets are not available in this process — they are " +
              "read from the installed node packages by the server."
          };
    }
    // Resolved after the package branch: package assets are files, and
    // resolving the read project touches the database.
    const scope = await resolveAssetReadScope(run, params);
    if ("error" in scope) return { error: scope.error };
    const { projectId } = scope;

    if (query) {
      const result = await searchRunAssets(run, userId, {
        query,
        projectId,
        ...(contentType !== undefined && { contentType }),
        limit,
        ...(cursor !== undefined && { cursor })
      });
      if (!result.ok) {
        return { error: result.error };
      }
      const response = {
        assets: result.assets.map(assetRecord),
        next: result.nextCursor
      };
      if (result.truncated) {
        return {
          ...response,
          truncated: true,
          warning: result.warning
        };
      }
      return response;
    }

    const listAssetsFn = await requireCapabilityMethod(run, "listAssets");
    const listQuery: NonNullable<Parameters<typeof listAssetsFn>[0]["query"]> = {
      page_size: limit
    };
    if (contentType) {
      listQuery.content_type = contentType;
    }
    const listed = await listAssetsFn({
      userId,
      projectId,
      query: listQuery,
      ...(cursor !== undefined && { cursor })
    });
    return { assets: listed.rows.map(assetRecord), next: listed.next };
  }
};

// ---------------------------------------------------------------------------
// get_asset
// ---------------------------------------------------------------------------

const getAsset: CapabilityExport = {
  spec: getAssetSpec,
  impl: async (run, params) => {
    const scope = await resolveAssetReadScope(run, params);
    if ("error" in scope) return { error: scope.error };
    const assetId = String(params["asset_id"]);
    const asset = await findRunAsset(run, assetId, scope.projectId);
    return asset
      ? assetRecord(asset)
      : { error: `Asset ${assetId} was not found.` };
  }
};

/** Largest file `save_asset` copies from a `source`, in bytes. */
const MAX_SOURCE_BYTES = 100 * 1024 * 1024;

/**
 * Read the bytes behind a `save_asset` source. An http(s) URL goes through
 * `safeFetch` (SSRF-screened, capped); everything else — a `/api/storage/`
 * key, an `asset://` URI, a data URI — is what `loadMediaRefBytes` already
 * resolves for `read_asset`, so the two agree on what a ref means.
 */
async function readSourceBytes(
  context: ProcessingContext,
  source: string
): Promise<{ bytes: Uint8Array; contentType?: string } | { error: string }> {
  if (source.startsWith("http://") || source.startsWith("https://")) {
    const response = await safeFetch(source);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return {
        error: `Fetching ${source} failed with HTTP ${response.status}.`
      };
    }
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_SOURCE_BYTES) {
      await response.body?.cancel().catch(() => {});
      return {
        error: `${source} is ${declared} bytes, past the ${MAX_SOURCE_BYTES}-byte limit.`
      };
    }
    let bytes: Uint8Array;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > MAX_SOURCE_BYTES) {
            await reader.cancel().catch(() => {});
            return {
              error: `${source} exceeds the ${MAX_SOURCE_BYTES}-byte limit.`
            };
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_SOURCE_BYTES) {
        return {
          error: `${source} is ${bytes.byteLength} bytes, past the ${MAX_SOURCE_BYTES}-byte limit.`
        };
      }
    }
    if (bytes.byteLength === 0) {
      return { error: `${source} returned an empty body — nothing to save.` };
    }
    const header = response.headers.get("content-type");
    const contentType = header?.split(";")[0]?.trim();
    return contentType ? { bytes, contentType } : { bytes };
  }
  let bytes: Uint8Array | null = null;
  try {
    bytes = await loadReferenceBytes(context, { uri: source });
  } catch {
    // Reported below as not found; the message names the forms that work.
  }
  if (!bytes) {
    return {
      error:
        `Source not found: ${source}. Pass the asset_url or /api/storage/ ` +
        `key a tool returned, an asset:// URI, or an http(s) URL.`
    };
  }
  // A resolver that finds the key but reads nothing back — a bucket the
  // adapter is not configured for, an object still being written — hands back
  // an empty buffer rather than null. Saving it produced a 0-byte asset the
  // caller was told was fine, and a chat that answered with a video nobody
  // could play. Zero bytes is never a successful copy.
  if (bytes.byteLength === 0) {
    return {
      error:
        `${source} resolved to 0 bytes — nothing was copied. Check that the ` +
        `source still exists and that this server can read its storage.`
    };
  }
  return { bytes };
}

/**
 * The `.<ext>` an `asset://` URI carries, from the saved name or its MIME
 * type. Empty when neither names one — a suffix guessed wrong is worse than
 * none, since it is what a renderer types the media by.
 */
function assetUriSuffix(name: string, mime: string): string {
  const fromName = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  if (fromName) return `.${fromName[1].toLowerCase()}`;
  const ext = MIME_TO_EXT[mime];
  return ext ? `.${ext}` : "";
}

const saveAsset: CapabilityExport = {
  spec: saveAssetSpec,
  impl: async (run, params) => {
    const context = run.context;
    try {
      const name = params.name;
      const content = params.content;
      const contentBase64 = params.content_base64;
      const contentTypeArg = params.content_type;

      if (!isString(name) || !name) {
        return {
          success: false,
          error: "name is required and must be a string"
        };
      }

      const scope = await resolveAssetReadScope(run, params);
      if ("error" in scope) {
        return { success: false, error: scope.error };
      }
      const source = params.source;
      const hasText = isString(content);
      const hasBinary = isString(contentBase64) && contentBase64;
      const hasSource = isString(source) && source.trim() !== "";
      const supplied = [hasText, hasBinary, hasSource].filter(Boolean).length;
      if (supplied === 0) {
        return {
          success: false,
          error:
            "One of `content` (text), `content_base64` (binary) or `source` " +
            "(an asset_url, /api/storage/ key, asset:// URI or http(s) URL " +
            "to copy) is required"
        };
      }
      if (supplied > 1) {
        return {
          success: false,
          error:
            "`content`, `content_base64` and `source` are mutually exclusive"
        };
      }

      const resolvedProject = await resolveOwnedProjectIdParam(run, params);
      if ("error" in resolvedProject) {
        return { success: false, error: resolvedProject.error };
      }
      const targetProjectId = resolvedProject.projectId;
      const parsedDir = parseOptionalDirectoryParam(params);
      if ("error" in parsedDir) {
        return { success: false, error: parsedDir.error };
      }
      const targetDirectory = parsedDir.directory;

      let data: Uint8Array;
      let mime: string;
      if (hasSource) {
        // The bytes already exist somewhere the host can read — copy them
        // here instead of having the caller read them to base64 and pass
        // them back, which is what a model does when this path is missing.
        const sourceRef = source.trim();
        let resolvedSourceRef = sourceRef;
        if (requiresStoredAssetOwnership(sourceRef)) {
          let owned = await resolveOwnedAssetReference(run, sourceRef);
          if (!owned.ok && targetProjectId !== undefined) {
            owned = await resolveOwnedAssetReference(
              run,
              sourceRef,
              targetProjectId
            );
          }
          if (!owned.ok) {
            return {
              success: false,
              error: "Source not found in this project."
            };
          }
          resolvedSourceRef = owned.ref;
        }
        const fetched = await readSourceBytes(context, resolvedSourceRef);
        if ("error" in fetched) {
          return { success: false, error: fetched.error };
        }
        data = fetched.bytes;
        mime =
          isString(contentTypeArg) && contentTypeArg
            ? contentTypeArg
            : (fetched.contentType ??
              mimeForPath(source) ??
              "application/octet-stream");
      } else {
        data = hasBinary
          ? new Uint8Array(Buffer.from(contentBase64, "base64"))
          : new TextEncoder().encode(content as string);
        if (hasBinary && data.byteLength === 0) {
          return {
            success: false,
            error: "`content_base64` decoded to 0 bytes — nothing to save."
          };
        }
        // The filename before the generic fallback: an agent that writes
        // `save_asset({name: "logo.svg", content: "<svg…"})` means an SVG, and
        // storing it as text/plain is what made it a file nothing would render.
        // The `source` branch above already infers this way.
        mime =
          (isString(contentTypeArg) && contentTypeArg
            ? contentTypeArg
            : mimeForPath(name)) ??
          (hasBinary ? "application/octet-stream" : "text/plain");
      }

      // Prefer the model interface (DB + storage). This is what the chat
      // UI surfaces in the asset browser and what other tools can reference
      // by `asset://<id>.<ext>` URIs.
      // The interface, not the method — see `persistOutput`. Without this
      // the storage-adapter fallback below was dead code and a run with no
      // asset persistence answered with an error instead of using it.
      if (context.hasModelInterface?.("createAsset")) {
        const asset = (await context.createAsset({
          name,
          contentType: mime,
          content: data,
          ...(targetProjectId !== undefined && { projectId: targetProjectId }),
          ...(targetDirectory !== undefined && { directory: targetDirectory })
        })) as { id?: string; project_id?: string };
        if (asset && isString(asset.id)) {
          // With the extension: a chat embed of `asset://<id>` alone has no
          // way to tell a video from an image and renders it as one, which
          // is how a saved mp4 came back as a broken image. `generate_*`
          // already returns the suffixed form.
          const savedUri = `asset://${asset.id}${assetUriSuffix(name, mime)}`;
          const savedProjectId = isString(asset.project_id)
            ? asset.project_id
            : targetProjectId;
          return {
            success: true,
            name,
            asset_id: asset.id,
            asset_uri: savedUri,
            url: savedUri,
            ...(savedProjectId !== undefined && { project_id: savedProjectId }),
            content_type: mime,
            size: data.byteLength
          };
        }
      }

      // Fallback: write to the storage adapter directly.
      if (!context.storage) {
        return {
          success: false,
          error:
            "No storage adapter or createAsset interface available — cannot persist asset"
        };
      }
      const safeDirectory =
        targetDirectory !== undefined
          ? sanitizeFallbackDirectory(targetDirectory)
          : "";
      if (safeDirectory === null) {
        return {
          success: false,
          error: `Invalid directory path: ${targetDirectory}`
        };
      }
      const safeName = sanitizeFallbackAssetName(name);
      if (safeName === null) {
        return {
          success: false,
          error: `Invalid asset name: ${name}`
        };
      }
      const key = scopedAssetStorageKey(
        run,
        safeName,
        targetProjectId,
        safeDirectory
      );
      const uri = await context.storage.store(key, data, mime);
      return {
        success: true,
        name,
        uri,
        ...(targetProjectId !== undefined && { project_id: targetProjectId }),
        content_type: mime,
        size: data.byteLength
      };
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e)
      };
    }
  }
};

// ---------------------------------------------------------------------------
// read_asset
// ---------------------------------------------------------------------------

const readAsset: CapabilityExport = {
  spec: readAssetSpec,
  impl: async (run, params) => {
    const context = run.context;
    try {
      const name = params.name;

      if (!isString(name) || !name) {
        return {
          success: false,
          error: "name is required and must be a string"
        };
      }

      const scope = await resolveAssetReadScope(run, params);
      if ("error" in scope) {
        return { success: false, error: scope.error };
      }

      let data: Uint8Array | null = null;
      let matchedUri: string | null = null;

      // Storage-only hosts keep their fallback files under the run's project,
      // so a filename can never cross a project boundary.
      const looksLikeUri = name.includes("://") || name.startsWith("/api/");
      const safeFallbackPath = !looksLikeUri
        ? sanitizeFallbackDirectory(name)
        : null;
      if (!looksLikeUri && safeFallbackPath === null) {
        return {
          success: false,
          error: `Invalid asset name: ${name}`
        };
      }
      if (!looksLikeUri && safeFallbackPath && context.storage) {
        const hasExplicitProject =
          params["project_id"] !== undefined && params["project_id"] !== null;
        const candidateKeys = hasExplicitProject
          ? [scopedAssetStorageKey(run, safeFallbackPath, scope.projectId)]
          : [
              scopedAssetStorageKey(run, safeFallbackPath),
              ...(scope.projectId !== resolveProjectId(run, {})
                ? [scopedAssetStorageKey(run, safeFallbackPath, scope.projectId)]
                : [])
            ];
        for (const key of candidateKeys) {
          for (const uri of [`memory://${key}`, `file://${key}`, `s3://${key}`]) {
            const result = await context.storage.retrieve(uri);
            if (result) {
              data = result;
              matchedUri = uri;
              break;
            }
          }
          if (data) break;
        }
      }

      // Everything an agent actually holds: the `asset://<id>` URI a
      // generation returns (with or without an extension), the bare id off
      // `asset_id`, a `/api/storage/` key, a `package://` URI, a data URI.
      // `loadMediaRefBytes` is the one resolver that knows all of them, so
      // this tool and `read_media_bytes` cannot disagree about what a ref means.
      if (!data) {
        // A bare name is tried as an asset id in canonical form:
        // `loadMediaRefBytes` reads `asset_id` only when there is no uri, so
        // handing it both a raw name and the id would resolve neither.
        const lookupInput = looksLikeUri ? name.trim() : `asset://${name}`;
        try {
          const owned = await resolveOwnedAssetReference(
            run,
            lookupInput,
            scope.projectId
          );
          if (!owned.ok) {
            throw new Error(owned.error);
          }
          const ref =
            looksLikeUri || owned.ref !== lookupInput
              ? { uri: owned.ref }
              : { uri: `asset://${name}`, asset_id: name };
          data = await loadReferenceBytes(context, ref);
          if (data) matchedUri = name;
        } catch {
          // A context without an asset resolver or storage cannot answer this
          // form. That is "not found" for the caller, not a different failure
          // to report — the message below names the forms that do work.
        }
      }

      if (!data) {
        return {
          success: false,
          error:
            `Asset not found: ${name}. Pass the asset:// URI a generation ` +
            `returned (its asset_uri), the asset_id itself, or a ` +
            `/api/storage/ key — and use list_assets or asset_search to find ` +
            `one. For a workspace file use read_file instead.`
        };
      }

      // Decode as UTF-8 only when the bytes actually are UTF-8. TextDecoder
      // with fatal:false would silently turn binary (PNG, audio, msgpack) into
      // U+FFFD garbage and still report success; for non-text bytes return
      // base64 the caller can round-trip instead.
      let content: string;
      let contentBase64: string | undefined;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(data);
      } catch {
        contentBase64 = Buffer.from(data).toString("base64");
        content = "";
      }

      const result: ReadAssetResult = {
        success: true,
        name,
        content,
        binary: contentBase64 !== undefined,
        uri: matchedUri,
        size: data.byteLength
      };
      if (contentBase64 !== undefined) result.content_base64 = contentBase64;
      return result;
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e)
      };
    }
  }
};

const MAX_LIST_FALLBACK_PAGES = 50;
const LIST_FALLBACK_PAGE_SIZE = 200;
const SEARCH_PAGE_SIZE = 200;
const MAX_SEARCH_PAGES = 50;

function matchAssetQueryField(
  asset: AssetRow,
  needle: string
): { field: string; rank: number } | null {
  if (asset.name.toLowerCase().includes(needle)) {
    return { field: "name", rank: 0 };
  }
  const meta = isRecord(asset.metadata) ? asset.metadata : {};
  const entityMeta = isRecord(meta["nodetool_entity"])
    ? meta["nodetool_entity"]
    : null;
  if (
    (isString(meta["description"]) &&
      meta["description"].toLowerCase().includes(needle)) ||
    (entityMeta &&
      isString(entityMeta["description"]) &&
      entityMeta["description"].toLowerCase().includes(needle)) ||
    (entityMeta &&
      isString(entityMeta["descriptor"]) &&
      entityMeta["descriptor"].toLowerCase().includes(needle))
  ) {
    return { field: "description", rank: 1 };
  }
  if (
    (isString(meta["prompt"]) &&
      meta["prompt"].toLowerCase().includes(needle)) ||
    (isString(meta["generation_prompt"]) &&
      meta["generation_prompt"].toLowerCase().includes(needle))
  ) {
    return { field: "prompt", rank: 2 };
  }
  const tags = [
    ...(Array.isArray(meta["tags"]) ? meta["tags"].filter(isString) : []),
    ...(entityMeta && Array.isArray(entityMeta["tags"])
      ? entityMeta["tags"].filter(isString)
      : [])
  ];
  if (tags.some((t) => t.toLowerCase().includes(needle))) {
    return { field: "tags", rank: 3 };
  }
  if (
    isString(asset.content_type) &&
    asset.content_type.toLowerCase().includes(needle)
  ) {
    return { field: "content_type", rank: 4 };
  }
  for (const [key, value] of Object.entries(meta)) {
    if (
      key === "description" ||
      key === "prompt" ||
      key === "generation_prompt" ||
      key === "tags" ||
      key === "nodetool_entity"
    ) {
      continue;
    }
    if (isString(value) && value.toLowerCase().includes(needle)) {
      return { field: key, rank: 5 };
    }
  }
  return null;
}

async function searchRunAssets(
  run: Parameters<CapabilityImpl>[0],
  userId: string,
  opts: {
    query: string;
    projectId: string;
    contentType?: string;
    limit: number;
    cursor?: string | null;
  }
): Promise<
  | {
      ok: true;
      assets: AssetRow[];
      total: number;
      matchedFields: Record<string, string>;
      nextCursor: string | null;
      truncated?: boolean;
      warning?: string;
    }
  | { ok: false; error: string }
> {
  const searchAssetsFn = await resolveCapabilityMethod(run, "searchAssets");
  if (searchAssetsFn) {
    const collected: AssetRow[] = [];
    const matchedFields: Record<string, string> = {};
    const seenIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | null = opts.cursor ?? null;
    if (cursor) {
      seenCursors.add(cursor);
    }
    let nextCursor: string | null = null;
    let total = 0;
    let pagesRead = 0;
    let truncationReason: "cursor_cycle" | "page_cap" | null = null;
    let repeatedCursor: string | null = null;

    for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
      const remaining = Math.max(opts.limit - collected.length, 1);
      const pageLimit = Math.min(remaining, SEARCH_PAGE_SIZE);
      const result = await searchAssetsFn({
        userId,
        query: opts.query,
        projectId: opts.projectId,
        ...(opts.contentType !== undefined && { contentType: opts.contentType }),
        limit: pageLimit,
        ...(cursor !== null && { cursor })
      });
      pagesRead += 1;
      total = result.total;
      if (result.matchedFields) {
        Object.assign(matchedFields, result.matchedFields);
      }
      for (const asset of result.assets) {
        if (seenIds.has(asset.id)) continue;
        seenIds.add(asset.id);
        collected.push(asset);
        if (collected.length >= opts.limit) break;
      }
      nextCursor = result.nextCursor ?? null;
      if (collected.length >= opts.limit || !nextCursor) {
        break;
      }
      if (seenCursors.has(nextCursor)) {
        truncationReason = "cursor_cycle";
        repeatedCursor = nextCursor;
        nextCursor = null;
        break;
      }
      if (page === MAX_SEARCH_PAGES - 1) {
        truncationReason = "page_cap";
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    const truncationFields =
      truncationReason === "cursor_cycle"
        ? {
            truncated: true,
            warning: `Asset search stopped at page ${pagesRead} (${collected.length} assets collected) because the store repeated cursor "${repeatedCursor}"; results may be incomplete.`
          }
        : truncationReason === "page_cap"
          ? {
              truncated: true,
              warning: `Asset search stopped at the ${MAX_SEARCH_PAGES}-page cap (${collected.length} assets collected); continue with the returned cursor for remaining matches.`
            }
          : {};

    return {
      ok: true,
      assets: collected.slice(0, opts.limit),
      total,
      matchedFields,
      nextCursor,
      ...truncationFields
    };
  }
  const listAssetsFn = await resolveCapabilityMethod(run, "listAssets");
  if (!listAssetsFn) {
    return {
      ok: false,
      error: "Asset search is not available on this store."
    };
  }
  const allRows: AssetRow[] = [];
  const seenCursors = new Set<string>();
  const seenIds = new Set<string>();
  let cursor: string | null = null;
  let pagesRead = 0;
  let assetsInspected = 0;
  let truncationReason: "cursor_cycle" | "page_cap" | null = null;
  let repeatedCursor: string | null = null;
  for (let page = 0; page < MAX_LIST_FALLBACK_PAGES; page += 1) {
    const listed = await listAssetsFn({
      userId,
      projectId: opts.projectId,
      query: {
        page_size: LIST_FALLBACK_PAGE_SIZE,
        ...(opts.contentType !== undefined && { content_type: opts.contentType })
      },
      ...(cursor !== null && { cursor })
    });
    pagesRead += 1;
    assetsInspected += listed.rows.length;
    for (const row of listed.rows) {
      if (seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      if (
        (!opts.contentType ||
          (isString(row.content_type) &&
            row.content_type.startsWith(opts.contentType))) &&
        (!opts.projectId || row.project_id === opts.projectId)
      ) {
        allRows.push(row);
      }
    }
    if (!listed.next) {
      break;
    }
    if (seenCursors.has(listed.next)) {
      truncationReason = "cursor_cycle";
      repeatedCursor = listed.next;
      break;
    }
    if (page === MAX_LIST_FALLBACK_PAGES - 1) {
      truncationReason = "page_cap";
      break;
    }
    seenCursors.add(listed.next);
    cursor = listed.next;
  }

  const truncationFields =
    truncationReason === "cursor_cycle"
      ? {
          truncated: true,
          warning: `Asset scan stopped at page ${pagesRead} (${assetsInspected} assets inspected) because the store repeated cursor "${repeatedCursor}"; results and total may be incomplete.`
        }
      : truncationReason === "page_cap"
        ? {
            truncated: true,
            warning: `Asset scan stopped at the ${MAX_LIST_FALLBACK_PAGES}-page cap (${assetsInspected} assets inspected); results and total may be incomplete.`
          }
        : {};

  const parsedOffset =
    typeof opts.cursor === "string" && /^\d+$/.test(opts.cursor.trim())
      ? Number.parseInt(opts.cursor.trim(), 10)
      : 0;
  const offset =
    Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

  const matchedFields: Record<string, string> = {};
  if (!opts.query) {
    const pageRows = allRows.slice(offset, offset + opts.limit);
    const nextCursor =
      offset + pageRows.length < allRows.length
        ? String(offset + pageRows.length)
        : null;
    return {
      ok: true,
      total: allRows.length,
      assets: pageRows,
      matchedFields,
      nextCursor,
      ...truncationFields
    };
  }

  const needle = opts.query.toLowerCase();
  const scored: Array<{ asset: AssetRow; rank: number; field: string }> = [];
  for (const asset of allRows) {
    const hit = matchAssetQueryField(asset, needle);
    if (hit) {
      scored.push({ asset, rank: hit.rank, field: hit.field });
      matchedFields[asset.id] = hit.field;
    }
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      (b.asset.created_at ?? "").localeCompare(a.asset.created_at ?? "")
  );
  const pageScored = scored.slice(offset, offset + opts.limit);
  const nextCursor =
    offset + pageScored.length < scored.length
      ? String(offset + pageScored.length)
      : null;
  return {
    ok: true,
    total: scored.length,
    assets: pageScored.map((entry) => entry.asset),
    matchedFields,
    nextCursor,
    ...truncationFields
  };
}

const assetSearch: CapabilityExport = {
  spec: assetSearchSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) {
      return {
        success: false,
        error: "No user context; cannot search assets."
      };
    }

    const query = isString(params.query) ? params.query.trim() : "";
    const contentType =
      isString(params.content_type) && params.content_type.trim()
        ? params.content_type.trim()
        : undefined;
    const limit = resolveLimit(params.limit);

    try {
      const scope = await resolveAssetReadScope(run, params);
      if ("error" in scope) {
        return { success: false, error: scope.error };
      }
      const result = await searchRunAssets(run, userId, {
        query,
        projectId: scope.projectId,
        ...(contentType !== undefined && { contentType }),
        limit
      });
      if (!result.ok) {
        return { success: false, error: result.error };
      }
      const assets = result.assets.map((asset) => {
        const field = result.matchedFields[asset.id];
        return field ? { ...toHandle(asset), matched: field } : toHandle(asset);
      });
      const response = {
        success: true,
        count: assets.length,
        total: result.total,
        assets
      };
      if (result.truncated) {
        return { ...response, truncated: true, warning: result.warning };
      }
      return response;
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e)
      };
    }
  }
};

const assetList: CapabilityExport = {
  spec: assetListSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) {
      return { success: false, error: "No user context; cannot list assets." };
    }

    const contentType =
      isString(params.content_type) && params.content_type.trim()
        ? params.content_type.trim()
        : undefined;
    const limit = resolveLimit(params.limit);

    try {
      const scope = await resolveAssetReadScope(run, params);
      if ("error" in scope) {
        return { success: false, error: scope.error };
      }
      const result = await searchRunAssets(run, userId, {
        query: "",
        projectId: scope.projectId,
        ...(contentType !== undefined && { contentType }),
        limit
      });
      if (!result.ok) {
        return { success: false, error: result.error };
      }
      const assets = result.assets.map((a) => toHandle(a));
      const response = {
        success: true,
        count: assets.length,
        assets
      };
      if (result.truncated) {
        return { ...response, truncated: true, warning: result.warning };
      }
      return response;
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e)
      };
    }
  }
};

const DEFAULT_LIST_LIMIT = 25;

const listImagesImpl: CapabilityImpl = async (run, params) => {
  const userId = run.context.userId;
  if (!userId) {
    return { error: "No user context; cannot list assets." };
  }
  const limitParam = Number(params["limit"]);
  const limit =
    Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(Math.floor(limitParam), 100)
      : DEFAULT_LIST_LIMIT;
  const query = isString(params["query"]) ? params["query"].trim() : "";

  try {
    const scope = await resolveAssetReadScope(run, params);
    if ("error" in scope) {
      return { error: scope.error };
    }
    const result = await searchRunAssets(run, userId, {
      query,
      contentType: "image/",
      projectId: scope.projectId,
      limit
    });
    if (!result.ok) {
      return { error: result.error };
    }

    const images = result.assets
      .filter(
        (a) => isString(a.content_type) && a.content_type.startsWith("image/")
      )
      .slice(0, limit)
      .map((a) => {
        const metadata = a.metadata ?? {};
        return {
          image_id: a.id,
          name: a.name,
          content_type: a.content_type,
          size: a.size ?? null,
          width: isNumber(metadata["width"]) ? metadata["width"] : null,
          height: isNumber(metadata["height"]) ? metadata["height"] : null
        };
      });

    const response = {
      images,
      count: images.length,
      hint: "Call view_image({ image_id }) to load the pixels of one."
    };
    if (result.truncated) {
      return { ...response, truncated: true, warning: result.warning };
    }
    return response;
  } catch (e) {
    return {
      error: `Could not list image assets: ${e instanceof Error ? e.message : String(e)}`
    };
  }
};

const listImages: CapabilityExport = {
  spec: listImagesSpec,
  impl: listImagesImpl
};

// ---------------------------------------------------------------------------
// view_image
// ---------------------------------------------------------------------------

/** Parse a `data:<mime>;base64,<payload>` URI into bytes + mime. */
function parseDataUri(
  uri: string
): { bytes: Uint8Array; mimeType: string } | null {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(uri);
  if (!match) return null;
  const mimeType = match[1] || "image/png";
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? "";
  const bytes = isBase64
    ? new Uint8Array(Buffer.from(payload, "base64"))
    : new TextEncoder().encode(decodeURIComponent(payload));
  return { bytes, mimeType };
}

const LOW_DETAIL_MAX_SIDE = 768;

/**
 * Longest side an SVG is rendered at before any crop or downscale. A vector
 * declares whatever size it likes — a 24px icon renders to 24 pixels, which is
 * not something a model can read — so the render is sized for reading, not for
 * the markup's own units.
 */
const SVG_RENDER_MIN_SIDE = 1536;

function parseRegion(value: unknown): ImageRegion | undefined {
  if (!isObjectLike(value)) return undefined;
  const r = value as Record<string, unknown>;
  const x = Number(r["x"]);
  const y = Number(r["y"]);
  const width = Number(r["width"]);
  const height = Number(r["height"]);
  if (
    ![x, y, width, height].every((n) => Number.isFinite(n)) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  return { x, y, width, height };
}

/**
 * Put pixels in the temp store and answer the reference that goes in the
 * message.
 *
 * `view_image` answers with a reference, never with base64. The bytes of one
 * screenshot serialize to ~270k characters, and the message they ride in is
 * re-sent on every following round of the tool loop — which is how a three-look
 * turn reached 439k estimated prompt tokens and was refused by the budget. The
 * provider boundary inlines the bytes for the one request that needs them
 * (`generateLoop`'s `resolveMedia`), so the conversation carries a URI.
 *
 * Answers null when this run has no temp store; the caller then falls back to a
 * data URI, because a run with nowhere to put the bytes must still be able to
 * look at the image.
 */
async function storeViewedImage(
  run: Parameters<CapabilityImpl>[0],
  context: ProcessingContext,
  bytes: Uint8Array,
  mimeType: string
): Promise<string | null> {
  if (!context.storage) return null;
  const ext = MIME_TO_EXT[mimeType] ?? "png";
  const key = scopedAssetStorageKey(run, `view-${crypto.randomUUID()}.${ext}`);
  try {
    await context.storage.store(key, bytes, mimeType);
    return `/api/storage/${key}`;
  } catch {
    // Storing is an optimization over shipping base64; a failure is not one the
    // caller has to handle, and the data-URI fallback still shows the image.
    return null;
  }
}

const viewImageImpl: CapabilityImpl = async (run, params) => {
  const context = run.context;
  const imageId = String(params["image_id"] ?? "").trim();
  if (!imageId) {
    return { error: "image_id is required" };
  }

  const region = parseRegion(params["region"]);
  const detail = params["detail"] === "low" ? "low" : "high";
  const maxSide = detail === "low" ? LOW_DETAIL_MAX_SIDE : undefined;

  // Resolve the source to bytes when we can (so region/detail actually apply);
  // fall back to letting the provider fetch a remote URL.
  let sourceBytes: Uint8Array | null = null;
  let sourceMime = "image/png";
  let passthroughUri: string | undefined;
  let resolveError: string | undefined;
  // The stored reference to hand back when nothing re-encodes the bytes: the
  // asset is already in storage, so the message can name it instead of
  // carrying it.
  let sourceRef: string | undefined;
  let storedAssetId: string | undefined;

  // Screen a URL before the ownership check, so an unsafe storage-route URL is
  // refused at the URL rather than looked up as an asset. The URL goes to the
  // vision provider, not this host, but `save_asset` refuses the same URLs
  // through `safeFetch`, and the two tools should agree.
  if (/^https?:\/\//i.test(imageId) && !isSafePublicHttpsUrl(imageId)) {
    return {
      error:
        `Refused to load image from "${imageId}". ` +
        `Only public https:// URLs are handed to the vision provider — ` +
        `plain http, localhost, and private or link-local addresses are refused. ` +
        `Pass an asset id, an asset:// URI, or a data: URI instead.`
    };
  }

  if (
    requiresStoredAssetOwnership(imageId) &&
    !isRunProjectStorageReference(run, imageId)
  ) {
    const assetId = assetIdFromReference(imageId);
    const asset = assetId ? await findRunAsset(run, assetId) : null;
    if (!asset) {
      return { error: `Asset ${assetId ?? imageId} was not found.` };
    }
    storedAssetId = asset.id;
  }

  if (imageId.startsWith("data:")) {
    const parsed = parseDataUri(imageId);
    if (!parsed) return { error: "Malformed data: URI for image_id" };
    sourceBytes = parsed.bytes;
    sourceMime = parsed.mimeType;
  } else if (/^https?:\/\//i.test(imageId)) {
    // Screened above. This uri goes out as `image_content.uri` for the
    // provider to fetch.
    passthroughUri = imageId;
  } else {
    try {
      const temporary = hasTemporaryImageHandle(context, imageId);
      const assetId = assetIdFromReference(imageId);
      if (assetId && !requiresStoredAssetOwnership(imageId) && !temporary) {
        const asset = await findRunAsset(run, assetId);
        if (!asset) return { error: `Asset ${assetId} was not found.` };
        storedAssetId = asset.id;
      }
      const suffix = imageId.startsWith("asset://")
        ? imageId.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? ""
        : "";
      const bytes = temporary
        ? await context.storage?.retrieve(context.storage.uriForKey(imageId))
        : (await context.resolveAssetBytes(
            storedAssetId ? `asset://${storedAssetId}${suffix}` : imageId
          )).bytes;
      if (bytes && bytes.length > 0) {
        sourceBytes = bytes;
        // `sniffImageMime` falls back to PNG for anything it does not
        // recognize, and SVG has no magic number — so an SVG asset arrived
        // labeled `image/png`, passed the provider-safe check below, and was
        // shipped to the model as markup wearing a PNG label.
        sourceMime = isSvgBytes(bytes) ? SVG_MIME : sniffImageMime(bytes);
        sourceRef = storedAssetId
          ? `asset://${storedAssetId}${suffix}`
          : temporary
          ? `/api/storage/${imageId}`
          : imageId.startsWith("asset://")
            ? imageId
            : imageId.startsWith("/api/storage/")
              ? imageId
              : `asset://${imageId}`;
      }
    } catch (e) {
      // Keep why. A caller that passed a perfectly good asset id — one
      // `save_asset` just minted — gets this same branch when the row exists
      // but its bytes do not resolve (no configured storage, an unreachable
      // bucket, a revoked credential). Told only "pass an asset id", an agent
      // re-passes the id it already has, then guesses URL shapes; the reason
      // is the one thing that stops that loop.
      resolveError = e instanceof Error ? e.message : String(e);
    }
  }

  if (!sourceBytes && !passthroughUri) {
    return {
      error:
        `Could not load image "${imageId}". ` +
        (resolveError
          ? `Resolving it failed: ${resolveError}. `
          : "Nothing resolved for it. ") +
        `Accepted: an asset id, an asset:// URI, a public https:// URL, or a ` +
        `data: URI. A localhost or private-address URL is refused, so guessing ` +
        `a local server URL will not work — if you already hold the bytes, ` +
        `pass them as a data: URI.`
    };
  }

  let outUri = passthroughUri;
  let outMime = sourceMime;
  let width = 0;
  let height = 0;
  const notes: string[] = [];

  if (sourceBytes && sourceMime === SVG_MIME) {
    // A vector has no pixels until something renders it, and no vision provider
    // renders one. Rasterize here so an agent can look at the SVG it just
    // wrote; a crop or a downscale then applies to the render, exactly as for
    // any other source.
    try {
      const raster = await rasterizeSvg(sourceBytes, {
        minSide: maxSide ?? SVG_RENDER_MIN_SIDE
      });
      sourceBytes = raster.data;
      sourceMime = "image/png";
      // The stored asset is the markup; what the model looks at is this render.
      sourceRef = undefined;
      // Carry the render's size into the result even when nothing downstream
      // re-encodes: "how big is what I am looking at" is the SVG's own answer
      // only until it is rasterized.
      width = raster.width;
      height = raster.height;
      notes.push(`Rendered SVG at ${raster.width}×${raster.height}.`);
    } catch (e) {
      return {
        error:
          `Could not render the SVG "${imageId}": ` +
          `${e instanceof Error ? e.message : String(e)}`
      };
    }
  }

  if (sourceBytes) {
    // Vision providers only accept these formats; anything else must be
    // re-encoded to PNG before it can be shown to the model.
    const PROVIDER_SAFE_MIMES = new Set([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp"
    ]);
    const needsTransform =
      Boolean(region) ||
      maxSide !== undefined ||
      !PROVIDER_SAFE_MIMES.has(sourceMime);
    if (!needsTransform) {
      // No crop or downscale requested and the source is a provider-safe
      // format: show the original bytes unchanged. Re-encoding a
      // well-compressed source through the codec can bloat it many-fold (a
      // 44KB screenshot PNG re-encoded to >1MB) for no gain.
      outUri =
        sourceRef ??
        (await storeViewedImage(run, context, sourceBytes, sourceMime)) ??
        `data:${sourceMime};base64,${Buffer.from(sourceBytes).toString("base64")}`;
      outMime = sourceMime;
    } else {
      try {
        const extract: ImageExtractOptions = { sourceMime };
        if (region) extract.region = region;
        if (maxSide) extract.maxSide = maxSide;
        const prepared = await extractImageRegion(sourceBytes, extract);
        // width/height 0 signals the no-sharp pass-through: the bytes were
        // NOT re-encoded, so keep the true source mime rather than a
        // fabricated one (mislabeling makes the provider reject the image).
        outMime =
          prepared.width === 0 && prepared.height === 0
            ? sourceMime
            : prepared.mimeType;
        outUri =
          (await storeViewedImage(run, context, prepared.data, outMime)) ??
          `data:${outMime};base64,${Buffer.from(prepared.data).toString("base64")}`;
        width = prepared.width;
        height = prepared.height;
      } catch (e) {
        // Codec failed unexpectedly: ship the original bytes uncropped.
        outUri =
          sourceRef ??
          (await storeViewedImage(run, context, sourceBytes, sourceMime)) ??
          `data:${sourceMime};base64,${Buffer.from(sourceBytes).toString("base64")}`;
        notes.push(
          `Could not crop/resize (${e instanceof Error ? e.message : String(e)}); showing full image.`
        );
      }
    }
  } else if (region) {
    notes.push(
      "Region crop is not applied to remote URLs; showing the full image."
    );
  }

  const question = isString(params["question"])
    ? params["question"].trim()
    : "";
  const dims = width && height ? ` (${width}×${height})` : "";
  const regionNote = region
    ? ` region ${region.x},${region.y} ${region.width}×${region.height}`
    : "";
  const note =
    question ||
    `Image ${imageId}${regionNote}${dims}:` +
      (notes.length ? ` ${notes.join(" ")}` : "");

  const result: ViewImageResult = {
    ok: true,
    image_id: imageId,
    mimeType: outMime,
    detail,
    note,
    image_content: { uri: outUri, mimeType: outMime }
  };
  if (storedAssetId) result.asset_id = storedAssetId;
  if (width) result.width = width;
  if (height) result.height = height;
  return result;
};

const viewImage: CapabilityExport = {
  spec: viewImageSpec,
  impl: viewImageImpl
};

/** Every asset capability, in the order `getAllMcpTools` offered them. */
/**
 * Rename, re-file or tag one of the caller's own assets.
 *
 * Deliberately narrow. `Asset.find` is user-scoped, so another user's asset
 * reads as missing; a move goes through `Asset.validateParent`, the same rule
 * the tRPC route applies, so a run cannot detach a subtree by moving a folder
 * under its own descendant. Content type is not settable: the stored file name
 * is derived from it, so changing it without re-uploading the bytes would
 * leave the asset pointing at a file nobody wrote.
 */
const updateAsset: CapabilityExport = {
  spec: updateAssetSpec,
  impl: async (run, params) => {
    const userId = userIdOf(run.context);
    const assetId = String(params["asset_id"]);
    // A run bound to a project (a project's chat panel) can only mutate assets
    // inside that project. An unbound session (e.g. MCP) owns all of the
    // caller's projects, so `getAsset` (which enforces user ownership) allows
    // updating or moving an owned asset from Personal or any owned project.
    const getAssetFn = await requireCapabilityMethod(run, "getAsset");
    const asset = isNonBlankString(run.projectId)
      ? await findRunAsset(run, assetId)
      : await getAssetFn({ userId, id: assetId });
    if (!asset) return { error: `Asset ${assetId} was not found.` };
    if (isSystemEntityMetadata(asset.metadata)) {
      return {
        error: `"${asset.name || asset.id}" is a shipped style preset and cannot be changed. Use "Add your own style" to make an editable copy.`
      };
    }

    let touched = false;
    const nextName =
      isString(params["name"]) && params["name"] ? params["name"] : undefined;
    if (nextName !== undefined) {
      touched = true;
    }

    let nextProjectId: string | undefined;
    if (params["project_id"] !== undefined && params["project_id"] !== null) {
      const resolvedProject = await resolveOwnedProjectIdParam(run, params);
      if ("error" in resolvedProject) return resolvedProject;
      nextProjectId = resolvedProject.projectId;
      if (
        nextProjectId !== undefined &&
        nextProjectId !== asset.project_id &&
        asset.content_type === "folder"
      ) {
        return {
          error:
            "Folders cannot be moved to another project directly — move their assets instead."
        };
      }
      if (nextProjectId !== undefined) touched = true;
    }

    let nextParentId: string | undefined;
    if (isString(params["parent_id"]) && params["parent_id"]) {
      let parentId = params["parent_id"];
      const parentProjectId = nextProjectId ?? asset.project_id ?? undefined;
      if (parentId !== userId) {
        if (parentId === asset.id) {
          return { error: "An asset cannot be its own parent" };
        }
        const parent =
          isNonBlankString(run.projectId) && nextProjectId === undefined
            ? await findRunAsset(run, parentId)
            : await findRunAsset(run, parentId, parentProjectId);
        if (!parent) return { error: "Parent folder not found" };
        if (parent.id === asset.id) {
          return { error: "An asset cannot be its own parent" };
        }
        if (parent.content_type !== "folder") {
          return { error: "Parent must be a folder" };
        }
        const seen = new Set<string>([parent.id]);
        let currentId: string | null = parent.parent_id ?? null;
        while (currentId && currentId !== userId) {
          if (currentId === asset.id) {
            return { error: "Cannot move an asset into one of its own descendants" };
          }
          if (seen.has(currentId)) break;
          seen.add(currentId);
          const ancestor = await getAssetFn({ userId, id: currentId });
          currentId = ancestor?.parent_id ?? null;
        }
        parentId = parent.id;
      }
      nextParentId = parentId;
      touched = true;
    } else if (
      nextProjectId !== undefined &&
      nextProjectId !== asset.project_id
    ) {
      // Moving an asset across projects resets its folder parent to the
      // destination project's Home root so it is never left attached to a
      // folder in its previous project.
      nextParentId = userId;
    }

    let nextMetadata: Record<string, unknown> | undefined;
    if (Array.isArray(params["tags"])) {
      const { normalizeSearchTags } = await import("@nodetool-ai/protocol");
      nextMetadata = {
        ...(asset.metadata ?? {}),
        tags: normalizeSearchTags(params["tags"])
      };
      touched = true;
    }
    if (!touched) {
      return {
        error: "Nothing to update — pass name, parent_id, project_id or tags."
      };
    }

    const updateAssetFn = await requireCapabilityMethod(run, "updateAsset");
    try {
      const updated = await updateAssetFn({
        userId,
        id: asset.id,
        ...(nextName !== undefined && { name: nextName }),
        ...(nextParentId !== undefined && { parentId: nextParentId }),
        ...(nextProjectId !== undefined && { projectId: nextProjectId }),
        ...(nextMetadata !== undefined && { metadata: nextMetadata })
      });
      if (!updated) return { error: `Asset ${assetId} was not found.` };
      return assetRecord(updated);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
};

export const ASSET_CAPABILITIES: readonly CapabilityExport[] = [
  listAssets,
  getAsset,
  saveAsset,
  readAsset,
  assetSearch,
  assetList,
  listImages,
  viewImage,
  updateAsset
];

export const module: CapabilityModule = {
  module: "assets",
  exports: ASSET_CAPABILITIES
};

export {
  listAssets,
  getAsset,
  saveAsset,
  readAsset,
  assetSearch,
  assetList,
  listImages,
  viewImage,
  updateAsset
};
