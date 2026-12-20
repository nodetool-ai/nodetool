import {
  CLOUD_PROFILE_ENV,
  NODE_ENV_VAR,
  isCloudProfileActive,
  isPackageAssetUri,
  isRawRgbaImage
} from "@nodetool-ai/protocol";
import { getNodeBuiltinSync } from "@nodetool-ai/config";
import { assertLocalPathIsOwn, type Workspace } from "@nodetool-ai/runtime-core";
import { fetchExternalMedia } from "./external-media-fetch.js";
import { encodeRawRgbaToPng } from "./image-codec.js";
import { isNonEmptyString } from "@nodetool-ai/protocol";

const _nodeFsP = getNodeBuiltinSync<typeof import("node:fs/promises")>(
  "node:fs/promises"
);
const _nodeUrl = getNodeBuiltinSync<typeof import("node:url")>("node:url");
const readFile = (
  ...args: Parameters<typeof import("node:fs/promises").readFile>
): Promise<Buffer> =>
  _nodeFsP
    ? (_nodeFsP.readFile(...args) as Promise<Buffer>)
    : Promise.reject(new Error("node:fs/promises.readFile requires Node"));
const fileURLToPath = (u: string | URL): string => {
  if (!_nodeUrl) throw new Error("node:url.fileURLToPath requires Node");
  return _nodeUrl.fileURLToPath(u);
};

/** The native `Uint8Array` base64 methods (ES2026), where the engine has them. */
type NativeBase64 = {
  fromBase64?: (text: string) => Uint8Array;
  prototype: { toBase64?: (this: Uint8Array) => string };
};
// SAFETY: the intersection only adds optional members, and each is read only
// after a presence check.
const nativeBase64 = (): NativeBase64 =>
  Uint8Array as typeof Uint8Array & NativeBase64;

/**
 * Decode base64 → bytes without requiring the `Buffer` global. This module is
 * shared with the browser bundle (the in-browser runner loads it inside a Web
 * Worker, which has no `Buffer`). The native `Uint8Array.fromBase64` comes
 * first: in the graph runner's QuickJS guest, `Buffer` is a JavaScript
 * polyfill that is hundreds of times slower. It rejects text that `Buffer`
 * accepts (base64url, stray characters), so that text takes the old path.
 */
export function decodeBase64(b64: string): Uint8Array {
  const { fromBase64 } = nativeBase64();
  if (fromBase64) {
    try {
      return fromBase64.call(Uint8Array, b64);
    } catch {
      // Not strict base64: decode it as Buffer or atob does below.
    }
  }
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Encode bytes → base64 without requiring the `Buffer` global. */
export function encodeBase64(bytes: Uint8Array): string {
  const { toBase64 } = nativeBase64().prototype;
  if (toBase64) return toBase64.call(bytes);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  const chunks: string[] = [];
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(chunks.join(""));
}

/** Encode a UTF-8 string → bytes without requiring the `Buffer` global. */
function encodeUtf8(text: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(text, "utf-8"));
  }
  return new TextEncoder().encode(text);
}

/** Minimal media ref shape for byte resolution (Python bridge + TS nodes). */
export type MediaRefValue = {
  uri?: string;
  type?: string;
  asset_id?: string | null;
  data?: unknown;
  width?: number;
  height?: number;
};

/** Byte sources needed by the shared resolver, without a full processing context. */
export interface MediaRefContext {
  storage?: {
    retrieve(uri: string): Promise<Uint8Array | null> | Uint8Array | null;
  } | null;
  resolveAssetBytes?: (
    uri: string,
    options?: { requireOwnedAsset?: boolean }
  ) => Promise<{ bytes: Uint8Array | null }>;
  /**
   * The run's workspace and its real folder. A `file://` URI or absolute path
   * inside that folder is read only when it is the project's own file: the
   * reserved `.nodetool/` directory and the folder of another project inside
   * it are refused. A path elsewhere on the host is not judged.
   */
  workspace?: Pick<Workspace, "isNestedFolder"> | null;
  workspaceDir?: string | null;
}

/**
 * Refuse a local path that is in the reserved directory or in the folder of
 * another project inside the run's workspace. Throws
 * `WorkspaceReservedPathError`. `uri` is a `file://` URI or an absolute path.
 */
async function assertLocalReadIsOwn(
  uri: string,
  context: MediaRefContext | undefined
): Promise<void> {
  if (!context?.workspace || !context.workspaceDir) return;
  let local = uri;
  if (uri.startsWith("file://")) {
    try {
      local = fileURLToPath(uri);
    } catch {
      return; // Not a path `readFile` can open either.
    }
  }
  await assertLocalPathIsOwn(context.workspace, context.workspaceDir, local, uri);
}

/** Caller-specific access and HTTP error behavior. */
export interface MediaRefByteOptions {
  /**
   * Read `file://` URIs and absolute paths from the host. Defaults to true,
   * except under the cloud profile, where the server filesystem belongs to the
   * operator and never to the tenant whose graph supplied the ref.
   */
  allowLocalFile?: boolean;
  /** Must enforce media URL and redirect policy, as fetchExternalMedia does. */
  fetchHttp?: (uri: string) => Promise<Uint8Array | null>;
}

const ASSET_ID_EXTENSION_CANDIDATES: Record<string, string[]> = {
  image: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"],
  audio: ["wav", "mp3", "ogg", "m4a", "aac", "flac"],
  video: ["mp4", "webm", "mov", "avi", "mpeg", "mkv"],
  model3d: ["glb", "gltf", "obj", "fbx"]
};

function isCloudProfileOn(): boolean {
  if (typeof process === "undefined") return false;
  return isCloudProfileActive(
    process.env[CLOUD_PROFILE_ENV],
    process.env[NODE_ENV_VAR]
  );
}

export function isAbsoluteFilePath(uri: string): boolean {
  return (
    /^[A-Za-z]:[\\/]/.test(uri) || uri.startsWith("\\\\") || uri.startsWith("/")
  );
}

/** Decode a `data:` URI's payload, honoring the `;base64` header flag. */
function decodeDataUri(uri: string): Uint8Array | null {
  // Split on the FIRST comma only: the header ends there and everything after
  // is payload. `split(",", 2)` would discard payload past a second comma,
  // corrupting non-base64 data (SVG path data, CSV, text) that contains commas.
  const comma = uri.indexOf(",");
  if (comma < 0) {
    return null;
  }
  const header = uri.slice(0, comma);
  const data = uri.slice(comma + 1);
  try {
    // decodeURIComponent throws URIError on a malformed percent-escape; the
    // resolver contract is null-on-failure, so never let that escape.
    return header.includes(";base64")
      ? decodeBase64(data)
      : encodeUtf8(decodeURIComponent(data));
  } catch {
    return null;
  }
}

/**
 * Resolve an `asset://` ref. Without a storage adapter or an asset table (a
 * browser run), the only byte source is `/api/storage/<id>.<ext>`, which a bare
 * id cannot address, so a miss on a bare id retries the file names its type uses.
 */
async function resolveAssetRefBytes(
  uri: string,
  type: string | undefined,
  context: MediaRefContext
): Promise<Uint8Array | null> {
  if (!context.resolveAssetBytes) {
    return null;
  }
  const options = { requireOwnedAsset: true };
  const { bytes } = await context.resolveAssetBytes(uri, options);
  if (bytes) {
    return bytes;
  }
  const lastSegment = uri.slice("asset://".length).split("/").pop() ?? "";
  if (lastSegment === "" || /[.?#]/.test(lastSegment)) {
    return null;
  }
  for (const extension of ASSET_ID_EXTENSION_CANDIDATES[(type ?? "").toLowerCase()] ?? []) {
    const named = await context.resolveAssetBytes(`${uri}.${extension}`, options);
    if (named.bytes) {
      return named.bytes;
    }
  }
  return null;
}

async function readUriBytes(uri: string): Promise<Uint8Array | null> {
  if (uri.startsWith("data:")) {
    return decodeDataUri(uri);
  }

  if (uri.startsWith("file://")) {
    try {
      return await readFile(fileURLToPath(uri));
    } catch {
      return null;
    }
  }

  if (isAbsoluteFilePath(uri)) {
    try {
      return await readFile(uri);
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Resolve bytes for an image/audio/video/model ref.
 * Shared by the Python bridge and TS nodes (e.g. Save Image).
 */
export async function loadMediaRefBytes(
  value: MediaRefValue,
  context?: MediaRefContext,
  options: MediaRefByteOptions = {}
): Promise<Uint8Array | null> {
  const allowLocalFile = options.allowLocalFile ?? !isCloudProfileOn();
  if (isRawRgbaImage(value)) {
    return encodeRawRgbaToPng(value.data, value.width, value.height);
  }

  const data = value.data;
  if (isNonEmptyString(data)) {
    return data.startsWith("data:") ? decodeDataUri(data) : decodeBase64(data);
  }
  if (data instanceof Uint8Array && data.length > 0) {
    return data;
  }

  const uri = value.uri;
  if (!uri && !value.asset_id) {
    return null;
  }

  if (uri && isPackageAssetUri(uri) && context?.resolveAssetBytes) {
    const { bytes } = await context.resolveAssetBytes(uri, {
      requireOwnedAsset: true
    });
    return bytes;
  }

  if (uri && uri.startsWith("asset://") && context?.resolveAssetBytes) {
    return resolveAssetRefBytes(uri, value.type, context);
  }

  if (!uri && value.asset_id && context?.resolveAssetBytes) {
    return resolveAssetRefBytes(
      `asset://${value.asset_id}`,
      value.type,
      context
    );
  }

  // A storage adapter may read local paths itself. Reject before consulting it.
  if (
    uri && !allowLocalFile &&
    (uri.startsWith("file://") ||
      (isAbsoluteFilePath(uri) &&
        !/^\/api\/storage\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(uri)))
  ) {
    return null;
  }

  // Storage adapters read `file://` URIs and absolute paths too, so the
  // check comes before they are asked.
  if (
    uri &&
    (uri.startsWith("file://") ||
      (isAbsoluteFilePath(uri) &&
        !/^\/api\/storage\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(uri)))
  ) {
    await assertLocalReadIsOwn(uri, context);
  }

  if (context?.storage) {
    const candidates = new Set<string>();
    if (uri) {
      candidates.add(uri);
    }

    if (value.asset_id) {
      const refType = (value.type ?? "").toLowerCase();
      const extensions = ASSET_ID_EXTENSION_CANDIDATES[refType] ?? ["bin"];
      for (const extension of extensions) {
        candidates.add(`/api/storage/${value.asset_id}.${extension}`);
      }
    }

    for (const candidate of candidates) {
      const stored = await context.storage.retrieve(candidate);
      if (stored !== null) {
        return stored;
      }
    }
  }

  if (!uri) {
    return null;
  }

  const fromUri = !allowLocalFile && !uri.startsWith("data:")
    ? null
    : await readUriBytes(uri);
  if (fromUri !== null) {
    return fromUri;
  }

  if (uri.startsWith("http://") || uri.startsWith("https://")) {
    if (options.fetchHttp) {
      return options.fetchHttp(uri);
    }
    // Last resort, and the only branch that opens a socket: the uri is caller
    // data, so it goes through the media-ref egress policy rather than a bare
    // fetch. A refusal throws and lands in the catch, which is this function's
    // contract for "no bytes" either way.
    try {
      const response = await fetchExternalMedia(uri);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      return await readBoundedMediaBytes(response);
    } catch {
      // fall through
    }
  }

  return null;
}

const MAX_MEDIA_REF_BYTES = 100 * 1024 * 1024;

async function readBoundedMediaBytes(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers?.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_MEDIA_REF_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Media response exceeds ${MAX_MEDIA_REF_BYTES}-byte limit`);
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_MEDIA_REF_BYTES) {
      throw new Error(`Media response exceeds ${MAX_MEDIA_REF_BYTES}-byte limit`);
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_MEDIA_REF_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error(`Media response exceeds ${MAX_MEDIA_REF_BYTES}-byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
