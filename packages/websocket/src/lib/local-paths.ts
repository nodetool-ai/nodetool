/**
 * The local files behind storage references, for a native client on the same
 * machine that reads a file in place instead of downloading it. Shared by
 * `storage.localPaths`, the `local_path` field of asset reads and the
 * WebSocket `set_local_paths` option.
 *
 * Every lookup applies the `/api/storage` read rules first, then the storage
 * adapter's own `localPath` boundary checks.
 */
import { stat } from "node:fs/promises";
import { Asset } from "@nodetool-ai/models";
import { assetKeyOwner } from "@nodetool-ai/storage";
import {
  localAssetPath,
  resolveExistingAssetKey
} from "@nodetool-ai/asset-services/asset-paths";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { isRecord, isString } from "./wire-values.js";
import {
  callerOwnsStorageKey,
  canReadStorageKey,
  isRuntimeScratchKey
} from "./storage-access.js";

// ── Key validation (mirrors storage-api.ts) ──────────────────────────────

export function validateStorageKey(key: string): string | null {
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

// ── Key resolution ───────────────────────────────────────────────────────────

/**
 * The stored key `userId` reads for `key`, or null when the caller may not
 * read it.
 *
 * Prefer the owner-prefixed object; fall back to the flat legacy key when a
 * deployment hasn't run `nodetool storage migrate-keys` yet. Also handle the
 * reverse: a flat asset reference (e.g. from an old `asset://<id>.png`
 * markdown image) is translated to the current owner-prefixed key when that
 * object exists. A prefixed key that passed the read check is the caller's
 * own or, for a collaborator, that of an owner whose shared document shows
 * the asset.
 */
export async function resolveReadableKey(
  userId: string,
  key: string
): Promise<string | null> {
  if (!(await canReadStorageKey(userId, key))) return null;
  // A run's scratch object has no owner segment to resolve: `temp` and
  // `assets` are reserved prefixes, not user ids.
  if (isRuntimeScratchKey(key)) return key;
  const adapter = getAssetAdapter();
  const owner = assetKeyOwner(key);
  if (owner !== null) {
    const resolved = await resolveExistingAssetKey(
      adapter,
      owner,
      key.slice(owner.length + 1)
    );
    if (!resolved) return key;
    // Falling back drops the owner prefix, and the prefix was the only
    // thing that vouched for ownership — `<me>/<someone-else's-id>.png`
    // would otherwise resolve to (and sign) their flat object. Re-check
    // against the `assets` row, exactly as the REST route does.
    const stillOwned =
      assetKeyOwner(resolved) === owner ||
      (await callerOwnsStorageKey(owner, resolved));
    return stillOwned ? resolved : null;
  }
  // Flat key (legacy or from `asset://<id>.ext`): prefer the owner-prefixed
  // object when it exists, otherwise keep the flat key. This lets
  // `asset://<asset-id>.png` references resolve to `<user>/<asset-id>.png` on
  // deployments that have migrated.
  const resolved = await resolveExistingAssetKey(adapter, userId, key);
  if (!resolved) return key;
  const stillOwned =
    assetKeyOwner(resolved) === userId ||
    (await callerOwnsStorageKey(userId, resolved));
  return stillOwned ? resolved : null;
}

// ── Local paths ──────────────────────────────────────────────────────────────

const STORAGE_PATH_PREFIX = "/api/storage/";

/**
 * The storage key a reference names, or null for a reference that names
 * none: `/api/storage/<key>` (relative or absolute URL, query ignored) or
 * `asset://<id>.<ext>`. Only the key is read from an absolute URL; its host
 * plays no part, since the file is looked up on this server.
 */
export function storageKeyOfReference(reference: string): string | null {
  let pathname: string;
  if (reference.startsWith("asset://")) {
    const rest = stripQueryAndFragment(reference.slice("asset://".length));
    return rest.includes(".") && !rest.includes("/") ? rest : null;
  }
  if (/^https?:\/\//.test(reference)) {
    try {
      pathname = new URL(reference).pathname;
    } catch {
      return null;
    }
  } else {
    pathname = stripQueryAndFragment(
      reference.startsWith("/") ? reference : `/${reference}`
    );
  }
  if (!pathname.startsWith(STORAGE_PATH_PREFIX)) return null;
  try {
    const key = decodeURIComponent(pathname.slice(STORAGE_PATH_PREFIX.length));
    return validateStorageKey(key) === null ? key : null;
  } catch {
    return null;
  }
}

function stripQueryAndFragment(value: string): string {
  const query = value.indexOf("?");
  const fragment = value.indexOf("#");
  const cuts = [query, fragment].filter((index) => index >= 0);
  return cuts.length > 0 ? value.slice(0, Math.min(...cuts)) : value;
}

/** A file and its size and mtime, or all nulls when there is none. */
export async function localFileEntry(
  filePath: string | null
): Promise<{ path: string | null; size: number | null; modified_at: number | null }> {
  if (filePath) {
    const info = await stat(filePath).catch(() => null);
    if (info?.isFile()) {
      return { path: filePath, size: info.size, modified_at: Math.trunc(info.mtimeMs) };
    }
  }
  return { path: null, size: null, modified_at: null };
}

/** The local file behind a storage reference the caller may read. */
export async function localPathOfReference(
  userId: string,
  reference: string
): Promise<string | null> {
  const key = storageKeyOfReference(reference);
  if (key === null) return null;
  const readable = await resolveReadableKey(userId, key);
  if (readable === null) return null;
  const adapter = getAssetAdapter();
  return adapter.localPath(adapter.uriForKey(readable));
}

/** The local file of one of the caller's own assets. */
export async function localPathOfAsset(
  userId: string,
  assetId: string
): Promise<string | null> {
  const asset = await Asset.find(userId, assetId).catch(() => null);
  if (!asset || asset.content_type === "folder") return null;
  return localAssetPath(
    getAssetAdapter(),
    asset.user_id,
    asset.id,
    asset.content_type
  );
}

// ── Run outputs on the WebSocket ─────────────────────────────────────────────

/**
 * The message fields that carry run outputs: `node_update.result`,
 * `output_update.value` and `generation_complete.outputs`.
 */
const OUTPUT_FIELDS = ["result", "value", "outputs"] as const;

/** Nesting a walk follows before it leaves a value unchanged. */
const MAX_OUTPUT_DEPTH = 8;

/**
 * `message` with `local_path` on every media ref in its output fields: the
 * file behind the ref's `uri`, or else its `asset_id`, that `userId` may read,
 * or null when there is none. A message without media refs comes back as the
 * same object.
 */
export async function attachLocalPaths(
  message: Record<string, unknown>,
  userId: string
): Promise<Record<string, unknown>> {
  let out = message;
  for (const field of OUTPUT_FIELDS) {
    const value = message[field];
    if (value === null || value === undefined) continue;
    const withPaths = await withLocalPaths(value, userId, 0);
    if (withPaths !== value) out = { ...out, [field]: withPaths };
  }
  return out;
}

async function withLocalPaths(
  value: unknown,
  userId: string,
  depth: number
): Promise<unknown> {
  if (depth > MAX_OUTPUT_DEPTH) return value;
  if (Array.isArray(value)) {
    const items = await Promise.all(
      value.map((item) => withLocalPaths(item, userId, depth + 1))
    );
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!isRecord(value)) return value;
  if (isString(value.type) && (isString(value.uri) || isString(value.asset_id))) {
    return { ...value, local_path: await mediaRefLocalPath(value, userId) };
  }
  const entries = await Promise.all(
    Object.entries(value).map(
      async ([key, item]) =>
        [key, await withLocalPaths(item, userId, depth + 1)] as const
    )
  );
  return entries.some(([key, item]) => item !== value[key])
    ? Object.fromEntries(entries)
    : value;
}

async function mediaRefLocalPath(
  ref: Record<string, unknown>,
  userId: string
): Promise<string | null> {
  const uri = isString(ref.uri) ? ref.uri : "";
  if (storageKeyOfReference(uri) !== null) {
    return localPathOfReference(userId, uri).catch(() => null);
  }
  if (isString(ref.asset_id) && ref.asset_id) {
    return localPathOfAsset(userId, ref.asset_id).catch(() => null);
  }
  return null;
}
