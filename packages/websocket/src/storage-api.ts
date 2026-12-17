/**
 * Storage REST API — binary GET/HEAD only.
 * JSON ops (list, metadata, delete) have moved to the tRPC `storage` router.
 */
import type { BigIntStats } from "node:fs";
import { open, stat, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { getDefaultAssetsPath } from "@nodetool-ai/config";
import {
  INLINE_USER_FILE_MIME_OVERRIDES,
  mimeTypeForPath
} from "@nodetool-ai/protocol";
import { assetKeyOwner } from "@nodetool-ai/storage";
import { resolveAllowedOrigin } from "./cors.js";
import {
  callerOwnsStorageKey,
  canReadStorageKey
} from "./lib/storage-access.js";
import { streamedResponse } from "./lib/bridge.js";
import { scheduleThumbnailRepairForKey } from "./lib/thumbnail-repair.js";
import { lookupExternalAssetPath } from "@nodetool-ai/asset-services/external-asset-lookup";

// ── SVG headers ───────────────────────────────────────────────────

const SVG_MIME = "image/svg+xml";

/**
 * Extra headers for SVG responses. `<img>` and CSS backgrounds never run
 * script; these apply when the URL is navigated to or framed.
 */
const SVG_SAFE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; sandbox"
} satisfies Record<string, string>;

function extraHeadersFor(contentType: string): Record<string, string> {
  return contentType === SVG_MIME ? SVG_SAFE_HEADERS : {};
}

// ── Cross-origin headers ──────────────────────────────────────────
//
// Asset URLs returned by the storage endpoint are designed to be embedded
// from other origins — MCP App iframes (which often set
// `Cross-Origin-Embedder-Policy: require-corp`), the Electron renderer, and
// external preview/MCP clients. `Cross-Origin-Resource-Policy: cross-origin`
// is what actually lets `<img>`/`<video>`/`<audio>` load into COEP-enabled
// documents, so it stays unconditional. The `Access-Control-Allow-Origin`
// header (needed only for `fetch`/XHR reads) is no longer a blanket `*`:
// it reflects the request origin only when that origin is allow-listed
// (see ./cors.ts), so a hostile page can't script-read asset bytes. These
// headers are attached here, in addition to the global `fastifyCors`
// plugin, so they ride every binary response through the Web API → Fastify
// bridge.
const BASE_CORS_HEADERS = {
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Content-Type, Accept-Ranges, Last-Modified, ETag",
  Vary: "Origin"
} satisfies Record<string, string>;

export function corsHeaders(request: Request) {
  const headers: Record<string, string> = { ...BASE_CORS_HEADERS };
  const allowed = resolveAllowedOrigin(request.headers.get("Origin"));
  if (allowed) {
    headers["Access-Control-Allow-Origin"] = allowed;
    headers["Timing-Allow-Origin"] = allowed;
  }
  return headers;
}

// ── Key validation ────────────────────────────────────────────────

function validateStorageKey(key: string): string | null {
  if (!key) return "Key is required";
  if (key.startsWith("/")) return "Key must not be absolute path";
  const parts = key
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".");
  if (parts.some((p) => p === ".."))
    return "Key must not contain path traversal";
  return null; // valid
}

/**
 * The pre-prefix key an owner-prefixed asset key used to live at, or null for
 * a key that already has no prefix.
 */
function legacyKeyFor(key: string): string | null {
  const normalized = key.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash <= 0) return null;
  const base = normalized.slice(slash + 1);
  return base && base !== normalized ? base : null;
}

/**
 * 3D models used to be stored as `.bin`. Swap `.glb`/`.gltf` ↔ `.bin` so a
 * new get_url still finds the old object.
 */
function alternateModel3DKey(key: string): string | null {
  if (key.endsWith(".glb") || key.endsWith(".gltf")) {
    return key.replace(/\.(glb|gltf)$/, ".bin");
  }
  if (key.endsWith(".bin")) {
    return key.slice(0, -4) + ".glb";
  }
  return null;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function resolveStoragePath(rootDir: string, key: string): string {
  const normalized = key
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".")
    .join("/");
  return path.join(rootDir, normalized);
}

// ── Range header parsing ──────────────────────────────────────────

interface ParsedRange {
  start: number;
  end: number;
}

/**
 * Parse a single-range `Range` header per RFC 7233. Returns:
 *  - a `ParsedRange` (end clamped to the last byte) when satisfiable,
 *  - `"unsatisfiable"` when the syntax is valid but the first byte is out of
 *    bounds (caller answers 416),
 *  - `null` when the header is unparseable/unsupported (a non-`bytes=` unit, a
 *    multi-range list, or malformed) — the caller must IGNORE it and serve the
 *    full 200 representation, not answer 416.
 */
export function parseRangeHeader(
  rangeHeader: string,
  fileSize: number
): ParsedRange | "unsatisfiable" | null {
  const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null; // unparseable / multi-range / other unit → ignore
  const startStr = match[1];
  const endStr = match[2];

  let start: number;
  let end: number;

  if (startStr === "" && endStr !== "") {
    // suffix range: bytes=-500
    const suffixLength = Number.parseInt(endStr, 10);
    if (suffixLength === 0) return "unsatisfiable"; // zero-length suffix
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else if (startStr !== "" && endStr === "") {
    // open-ended range: bytes=500-
    start = Number.parseInt(startStr, 10);
    end = fileSize - 1;
  } else if (startStr !== "" && endStr !== "") {
    start = Number.parseInt(startStr, 10);
    end = Number.parseInt(endStr, 10);
  } else {
    return null; // "bytes=-" — neither bound present
  }

  // A last-byte-pos past EOF is clamped to the remainder (RFC 7233 §2.1), not
  // rejected. Only a first-byte-pos out of bounds is unsatisfiable.
  end = Math.min(end, fileSize - 1);
  if (start < 0 || start >= fileSize || start > end) return "unsatisfiable";
  return { start, end };
}

// ── Open file, entity tag and preconditions ───────────────────────

interface StoredFile {
  handle: FileHandle;
  info: BigIntStats;
}

/** Open a regular file and read the stat of that handle, or null. */
async function openStoredFile(filePath: string): Promise<StoredFile | null> {
  let handle: FileHandle;
  try {
    handle = await open(filePath, "r");
  } catch (error) {
    // Out of descriptors says nothing about the file.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EMFILE" || code === "ENFILE") throw error;
    return null;
  }
  try {
    const info = await handle.stat({ bigint: true });
    if (info.isFile()) return { handle, info };
  } catch {
    // Reported as missing, like a file that cannot be opened.
  }
  await handle.close();
  return null;
}

/** The strong tag of one file revision. A copy that keeps size and mtime has another inode or ctime. */
function entityTag(info: BigIntStats): string {
  const parts = [info.size, info.mtimeNs, info.ctimeNs, info.dev, info.ino];
  return `"${parts.map((part) => part.toString(16)).join("-")}"`;
}

/** Whether an `If-Match` (strong) or `If-None-Match` (weak) list names `etag`. */
function listNamesTag(
  header: string,
  etag: string,
  comparison: "strong" | "weak"
): boolean {
  if (header.trim() === "*") return true;
  return header.split(",").some((entry) => {
    const tag = entry.trim();
    return (comparison === "weak" ? tag.replace(/^W\//, "") : tag) === etag;
  });
}

/**
 * Whether `If-Range` names the current revision. A date counts only when it is
 * a strong validator (RFC 9110 §8.8.2.2): not for a file changed in the last
 * second, and not for an external file, whose mtime a relink can move back.
 */
function ifRangeMatches(
  header: string,
  etag: string,
  mtime: Date,
  isExternal: boolean
): boolean {
  const value = header.trim();
  if (value.startsWith('"') || value.startsWith("W/")) return value === etag;
  return (
    !isExternal &&
    value === mtime.toUTCString() &&
    Date.now() - mtime.getTime() >= 1000
  );
}

// ── Per-store handler ─────────────────────────────────────────────

async function handleStorageRequest(
  request: Request,
  rootDir: string,
  key: string
): Promise<Response> {
  const cors = corsHeaders(request);
  const validationError = validateStorageKey(key);
  if (validationError) {
    return new Response(JSON.stringify({ detail: validationError }), {
      status: 400,
      headers: { ...cors, "content-type": "application/json" }
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    // Read-only surface. PUT used to write any key, which — with a shared
    // storage directory keyed only by asset id — let one tenant overwrite
    // another's asset bytes. Nothing ever called it: bytes are written
    // in-process through the storage adapter (asset upload, workflow
    // outputs), never over HTTP. DELETE moved to tRPC `storage.delete`.
    return new Response(JSON.stringify({ detail: "Method not allowed" }), {
      status: 405,
      headers: { ...cors, "content-type": "application/json" }
    });
  }

  // The storage directory is one flat bucket, so the key alone says nothing
  // about who owns the bytes. 404 rather than 403 on a foreign key: the
  // caller shouldn't learn which asset ids exist.
  const userId = request.headers.get("x-user-id") ?? "1";
  if (!(await canReadStorageKey(userId, key))) {
    return new Response(JSON.stringify({ detail: "Not found" }), {
      status: 404,
      headers: { ...cors, "content-type": "application/json" }
    });
  }

  let filePath = resolveStoragePath(rootDir, key);

  // Flat asset references (e.g. `asset://<id>.png` → `/api/storage/<id>.png`)
  // are legacy; the current layout is owner-prefixed (`<user>/<id>.png`).
  // For a flat key owned by the caller, prefer the prefixed object when it
  // exists so `asset://` markdown images resolve without a 404. The local
  // backend needs both directions — cloud backends do this via the URL
  // builder and `nodetool storage migrate-keys`.
  if (assetKeyOwner(key) === null) {
    if (await callerOwnsStorageKey(userId, key)) {
      const prefixedKey = `${userId}/${key}`;
      const prefixedPath = resolveStoragePath(rootDir, prefixedKey);
      if (await pathExists(prefixedPath)) {
        filePath = prefixedPath;
      }
    }
  }

  // Objects written before the owner-prefixed layout are flat. Fall back to
  // the legacy path when the prefixed one is missing, re-checking ownership
  // against the `assets` row since the prefix no longer vouches for it. Only
  // the local backend needs this — cloud backends resolve through the URL
  // builder, so they require `nodetool storage migrate-keys`. The prefix is
  // the caller's own or, for a collaborator, that of an owner whose shared
  // document shows the asset; either way the row must belong to that owner.
  const keyOwner = assetKeyOwner(key);
  const legacy = keyOwner !== null ? legacyKeyFor(key) : null;
  if (keyOwner !== null && legacy && !(await pathExists(filePath))) {
    if (await callerOwnsStorageKey(keyOwner, legacy)) {
      filePath = resolveStoragePath(rootDir, legacy);
    }
  }

  if (!(await pathExists(filePath))) {
    const alt = alternateModel3DKey(key);
    if (alt) {
      const altPath = resolveStoragePath(rootDir, alt);
      if (await pathExists(altPath)) {
        filePath = altPath;
      }
    }
  }

  // An external asset keeps its bytes at the path its row records, outside
  // the storage root. Ownership was settled above; the MIME type follows the
  // key, since the original file's extension need not match it. A missing or
  // changed file resolves to nothing and answers 404: the asset is offline
  // until relinked, and a changed file is never served under its URL.
  let mimeSource = filePath;
  let isExternal = false;
  if (!(await pathExists(filePath))) {
    const external = await lookupExternalAssetPath(key).catch(() => null);
    if (external) {
      filePath = external;
      mimeSource = key;
      isExternal = true;
    }
  }

  // The stat, the tag and the bytes all come from this one handle, so a file
  // replaced at the path never changes a response under way.
  const file = await openStoredFile(filePath);
  if (!file) {
    if (key.endsWith("_thumb.jpg")) {
      scheduleThumbnailRepairForKey(userId, key);
    }
    return request.method === "HEAD"
      ? new Response(null, { status: 404, headers: cors })
      : new Response(JSON.stringify({ detail: "Not found" }), {
          status: 404,
          headers: { ...cors, "content-type": "application/json" }
        });
  }
  const contentType = mimeTypeForPath(mimeSource, INLINE_USER_FILE_MIME_OVERRIDES);
  let response: Response;
  try {
    response = respondWithFile(request, file, { cors, contentType, isExternal });
  } catch (error) {
    await file.handle.close();
    throw error;
  }
  // A streamed body closes the handle when it ends or is cancelled.
  if (!response.body || response.status >= 400) await file.handle.close();
  return response;
}

/** Answer a GET or HEAD for an open file. Only a 200 or 206 body reads the handle. */
function respondWithFile(
  request: Request,
  { handle, info }: StoredFile,
  context: {
    cors: Record<string, string>;
    contentType: string;
    isExternal: boolean;
  }
): Response {
  const { cors, contentType, isExternal } = context;
  const isHead = request.method === "HEAD";
  const mtime = info.mtime;
  const fileSize = Number(info.size);
  const etag = entityTag(info);
  const fileHeaders = {
    ...cors,
    ...extraHeadersFor(contentType),
    "Content-Type": contentType,
    "Last-Modified": mtime.toUTCString(),
    ETag: etag,
    "Accept-Ranges": "bytes"
  };

  const ifMatch = request.headers.get("If-Match");
  if (ifMatch !== null && !listNamesTag(ifMatch, etag, "strong")) {
    return new Response(
      isHead ? null : JSON.stringify({ detail: "Precondition Failed" }),
      {
        status: 412,
        headers: { ...cors, ETag: etag, "content-type": "application/json" }
      }
    );
  }

  // If-None-Match takes precedence over If-Modified-Since (RFC 9110 §13.2.2).
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch !== null) {
    if (listNamesTag(ifNoneMatch, etag, "weak")) {
      return new Response(null, { status: 304, headers: { ...cors, ETag: etag } });
    }
  } else if (!isHead && !isExternal) {
    // Skipped for an external file: a relink keeps the URL but can point it at
    // a file with an older mtime, which this check would answer with the
    // previous file's cached bytes.
    const ifModifiedSince = request.headers.get("If-Modified-Since");
    if (ifModifiedSince) {
      const ifModifiedSinceDate = new Date(ifModifiedSince);
      if (
        !Number.isNaN(ifModifiedSinceDate.getTime()) &&
        mtime <= ifModifiedSinceDate
      ) {
        return new Response(null, { status: 304, headers: { ...cors, ETag: etag } });
      }
    }
  }

  if (isHead) {
    return new Response(null, {
      status: 200,
      headers: { ...fileHeaders, "Content-Length": String(fileSize) }
    });
  }

  // Range request. A Range whose If-Range names another revision is ignored.
  const rangeHeader = request.headers.get("Range");
  const ifRange = request.headers.get("If-Range");
  const range =
    rangeHeader &&
    (ifRange === null || ifRangeMatches(ifRange, etag, mtime, isExternal))
      ? parseRangeHeader(rangeHeader, fileSize)
      : null;
  // A parsed-but-unsatisfiable range → 416. An unparseable/unsupported header
  // (range === null while a header was present) is ignored and the full file
  // is served with 200, per RFC 7233.
  if (range === "unsatisfiable") {
    return new Response(JSON.stringify({ detail: "Range Not Satisfiable" }), {
      status: 416,
      headers: {
        ...cors,
        "content-type": "application/json",
        "Content-Range": `bytes */${fileSize}`
      }
    });
  }
  if (range) {
    const { start, end } = range;
    return streamedResponse(handle.createReadStream({ start, end }), {
      status: 206,
      headers: {
        ...fileHeaders,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${fileSize}`
      }
    });
  }

  // Full file, up to the size in Content-Length: the file may grow meanwhile.
  const headers = { ...fileHeaders, "Content-Length": String(fileSize) };
  if (fileSize === 0) return new Response(null, { status: 200, headers });
  return streamedResponse(
    handle.createReadStream({ start: 0, end: fileSize - 1 }),
    { status: 200, headers }
  );
}

// ── Public API ────────────────────────────────────────────────────

export interface StorageHandlerOptions {
  storagePath?: string;
}

export function createStorageHandler(
  opts?: StorageHandlerOptions
): (request: Request) => Promise<Response> {
  const storagePath = opts?.storagePath ?? getDefaultAssetsPath();

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const pathname = url.pathname;

    const PERM_PREFIX = "/api/storage/";

    // All storage requests (including temp/) are served from the assets root.
    // temp/ files are stored as assets/temp/{uuid}.ext by the FileStorageAdapter.
    if (pathname.startsWith(PERM_PREFIX)) {
      const key = decodeURIComponent(pathname.slice(PERM_PREFIX.length));
      return handleStorageRequest(request, storagePath, key);
    }

    return new Response(JSON.stringify({ detail: "Not found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    });
  };
}
