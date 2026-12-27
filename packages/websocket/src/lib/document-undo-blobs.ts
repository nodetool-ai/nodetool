/**
 * Content-addressed undo-blob store, `sketch` raster blob externalization,
 * and reference-counted undo-blob garbage collection (D5 §2, D7 Phase 5).
 *
 * - Local workspaces store blobs under `.nodetool/undo-blobs/<sha256>`
 *   (via `ProjectFolderResolution.nodetoolDir`, or atomic staging + rename
 *   under `<workspace.localDir>/.nodetool/undo-blobs/<sha256>`).
 * - Cloud deployments store blobs in the `StorageAdapter` under
 *   `blobs/<sha256>` with committed rows in `project_blobs`
 *   (`transfer_id = "undo-blobs"`).
 * - `externalizeSketchLayerBlobs(sketchDoc, store)` rewrites inline
 *   `data:image/...;base64,...` raster payloads and legacy base64 `ntlayer:`
 *   envelopes into content-addressed `ntlayer:<sha256>` references so
 *   `document_undo_entries` never stores inline base64 pixel data.
 * - `gcUnreferencedUndoBlobs(userId, projectId)` sweeps every stored blob
 *   not referenced by remaining `document_undo_entries` rows or active
 *   `image_documents` `ntlayer:<sha256>` references.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
  blobKey,
  storeNamedBlob
} from "@nodetool-ai/asset-services/blob-store";
import {
  commitProjectBlobs,
  deleteUnnamedBlob,
  documentUndoEntries,
  getPortableDb,
  imageDocuments,
  imageDocumentVersions,
  stageProjectBlob
} from "@nodetool-ai/models";
import {
  SKETCH_LAYER_BLOB_REF_PATTERN,
  SKETCH_LAYER_BLOB_REF_PREFIX,
  isRecord
} from "@nodetool-ai/protocol";
import {
  getProjectFolderResolver,
  type ProjectFolderResolver,
  type Workspace
} from "@nodetool-ai/runtime";
import type { StorageAdapter } from "@nodetool-ai/storage";

export const UNDO_BLOB_SUBDIR = "undo-blobs";
export const UNDO_BLOB_TRANSFER_ID = "undo-blobs";
export const UNDO_BLOB_SHA256_PATTERN = /^[0-9a-f]{64}$/;

const undoProjectBlobsTable = sqliteTable("project_blobs", {
  id: text("id").primaryKey(),
  project_id: text("project_id").notNull(),
  user_id: text("user_id").notNull(),
  hash: text("hash").notNull(),
  size: integer("size").notNull(),
  transfer_id: text("transfer_id").notNull(),
  committed_at: text("committed_at"),
  created_at: text("created_at").notNull()
});

const deletedDocumentsTable = sqliteTable("nodetool_deleted_documents", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  document_id: text("document_id").notNull(),
  user_id: text("user_id").notNull(),
  project_id: text("project_id"),
  payload: text("payload").notNull(),
  purging_since: text("purging_since")
});

const RASTER_DATA_URL_PATTERN = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/;
const ANY_INLINE_IMAGE_DATA_URL_PATTERN = /data:image\/[a-zA-Z0-9.+-]+;base64,/;
const NTLAYER_HASH_GLOBAL_PATTERN = /ntlayer:([0-9a-f]{64})/g;

// ── Project-Level Async Lock & In-Flight Blob Pins (BE-14) ──────────────────

const undoBlobProjectLockStorage = new AsyncLocalStorage<Set<string>>();
const undoBlobProjectLocks = new Map<string, Promise<void>>();
const undoBlobProjectPins = new Map<string, Map<string, number>>();

function undoBlobProjectKey(userId: string, projectId: string): string {
  return `${userId}\0${projectId}`;
}

/**
 * Serialize undo-blob creation, DB reference commits, and garbage collection
 * for a `(userId, projectId)` scope. Re-entrant within the same async call
 * chain via `AsyncLocalStorage` so nested helpers cannot deadlock.
 */
export async function withUndoBlobProjectLock<T>(
  userId: string,
  projectId: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = undoBlobProjectKey(userId, projectId);
  const held = undoBlobProjectLockStorage.getStore();
  if (held?.has(key)) {
    return fn();
  }
  const previous = undoBlobProjectLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  undoBlobProjectLocks.set(key, tail);

  await previous;
  const nextHeld = new Set(held);
  nextHeld.add(key);
  try {
    return await undoBlobProjectLockStorage.run(nextHeld, fn);
  } finally {
    release();
    if (undoBlobProjectLocks.get(key) === tail) {
      undoBlobProjectLocks.delete(key);
    }
  }
}

/**
 * Pin one or more SHA-256 hashes in `(userId, projectId)` while a writer
 * stages blobs prior to committing database references. Returns an idempotent
 * release function.
 */
export function pinUndoBlobHashes(
  userId: string,
  projectId: string,
  hashes: Iterable<string>
): () => void {
  const validHashes = [...new Set(hashes)].filter((h) =>
    UNDO_BLOB_SHA256_PATTERN.test(h)
  );
  if (validHashes.length === 0) {
    return () => undefined;
  }
  const key = undoBlobProjectKey(userId, projectId);
  let pins = undoBlobProjectPins.get(key);
  if (!pins) {
    pins = new Map<string, number>();
    undoBlobProjectPins.set(key, pins);
  }
  for (const hash of validHashes) {
    pins.set(hash, (pins.get(hash) ?? 0) + 1);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = undoBlobProjectPins.get(key);
    if (!current) return;
    for (const hash of validHashes) {
      const count = current.get(hash) ?? 0;
      if (count <= 1) {
        current.delete(hash);
      } else {
        current.set(hash, count - 1);
      }
    }
    if (current.size === 0) {
      undoBlobProjectPins.delete(key);
    }
  };
}

/** Snapshot of currently pinned undo-blob hashes for `(userId, projectId)`. */
export function getPinnedUndoBlobHashes(
  userId: string,
  projectId: string
): ReadonlySet<string> {
  const pins = undoBlobProjectPins.get(undoBlobProjectKey(userId, projectId));
  return pins ? new Set(pins.keys()) : new Set();
}

export interface UndoBlobStore {
  writeUndoBlob(bytes: Uint8Array): Promise<string>;
  readUndoBlob(sha256: string): Promise<Uint8Array | null>;
  deleteUndoBlob(sha256: string): Promise<boolean>;
  listUndoBlobHashes(): Promise<readonly string[]>;
}

export function sha256HexOfBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertValidSha256(sha256: string): void {
  if (!UNDO_BLOB_SHA256_PATTERN.test(sha256)) {
    throw new Error(`Invalid undo blob sha256: "${sha256}"`);
  }
}

/** Write bytes to `store`, returning the 64-char lowercase hex SHA-256 hash. */
export async function writeUndoBlob(
  bytes: Uint8Array,
  store: UndoBlobStore
): Promise<string> {
  return store.writeUndoBlob(bytes);
}

/** Read bytes for `sha256` from `store`, returning `null` if absent. */
export async function readUndoBlob(
  sha256: string,
  store: UndoBlobStore
): Promise<Uint8Array | null> {
  if (!UNDO_BLOB_SHA256_PATTERN.test(sha256)) {
    return null;
  }
  return store.readUndoBlob(sha256);
}

// ── Local Workspace Undo-Blob Store (`.nodetool/undo-blobs/<sha256>`) ───────

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/**
 * Local/workspace undo-blob store backed by `.nodetool/undo-blobs/<sha256>`.
 * Uses `nodetoolDir` (`ProjectFolderResolution.nodetoolDir`) when provided,
 * otherwise writes atomically via temp-file + rename under
 * `<workspace.localDir>/.nodetool/undo-blobs/`.
 */
export function createWorkspaceUndoBlobStore(
  workspace: Pick<Workspace, "localDir">,
  nodetoolDir?: Workspace | null
): UndoBlobStore {
  if (nodetoolDir) {
    return {
      async writeUndoBlob(bytes: Uint8Array): Promise<string> {
        const sha256 = sha256HexOfBytes(bytes);
        const relPath = `${UNDO_BLOB_SUBDIR}/${sha256}`;
        if (!(await nodetoolDir.exists(relPath))) {
          await nodetoolDir.write(relPath, bytes, "application/octet-stream");
        }
        return sha256;
      },
      async readUndoBlob(sha256: string): Promise<Uint8Array | null> {
        assertValidSha256(sha256);
        return nodetoolDir.read(`${UNDO_BLOB_SUBDIR}/${sha256}`);
      },
      async deleteUndoBlob(sha256: string): Promise<boolean> {
        assertValidSha256(sha256);
        return nodetoolDir.delete(`${UNDO_BLOB_SUBDIR}/${sha256}`);
      },
      async listUndoBlobHashes(): Promise<readonly string[]> {
        try {
          const entries = await nodetoolDir.list(UNDO_BLOB_SUBDIR);
          return entries
            .filter((entry) => !entry.isDirectory && UNDO_BLOB_SHA256_PATTERN.test(entry.name))
            .map((entry) => entry.name);
        } catch {
          return [];
        }
      }
    };
  }

  if (!workspace.localDir) {
    throw new Error(
      "createWorkspaceUndoBlobStore requires either nodetoolDir or a local workspace directory"
    );
  }
  const blobDir = join(workspace.localDir, ".nodetool", UNDO_BLOB_SUBDIR);

  return {
    async writeUndoBlob(bytes: Uint8Array): Promise<string> {
      const sha256 = sha256HexOfBytes(bytes);
      await mkdir(blobDir, { recursive: true });
      const target = join(blobDir, sha256);
      const tmp = join(blobDir, `.${sha256}.${randomUUID()}.tmp`);
      await writeFile(tmp, bytes);
      try {
        await rename(tmp, target);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      return sha256;
    },
    async readUndoBlob(sha256: string): Promise<Uint8Array | null> {
      assertValidSha256(sha256);
      try {
        const buf = await readFile(join(blobDir, sha256));
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      } catch (error) {
        if (isEnoent(error)) return null;
        throw error;
      }
    },
    async deleteUndoBlob(sha256: string): Promise<boolean> {
      assertValidSha256(sha256);
      try {
        await rm(join(blobDir, sha256));
        return true;
      } catch (error) {
        if (isEnoent(error)) return false;
        throw error;
      }
    },
    async listUndoBlobHashes(): Promise<readonly string[]> {
      try {
        const names = await readdir(blobDir);
        return names.filter((name) => UNDO_BLOB_SHA256_PATTERN.test(name));
      } catch (error) {
        if (isEnoent(error)) return [];
        throw error;
      }
    }
  };
}

// ── Cloud Undo-Blob Store (`project_blobs` + `StorageAdapter`) ──────────────

export interface CloudUndoBlobStoreOptions {
  readonly userId: string;
  readonly projectId: string;
  readonly adapter: StorageAdapter;
}

/**
 * Cloud undo-blob store backed by `StorageAdapter` (`blobs/<sha256>`) and
 * committed `project_blobs` rows scoped to `(userId, projectId, "undo-blobs")`.
 */
export function createCloudUndoBlobStore(
  options: CloudUndoBlobStoreOptions
): UndoBlobStore {
  const { userId, projectId, adapter } = options;

  return {
    async writeUndoBlob(bytes: Uint8Array): Promise<string> {
      const sha256 = sha256HexOfBytes(bytes);
      await stageProjectBlob({
        projectId,
        userId,
        hash: sha256,
        size: bytes.byteLength,
        transferId: UNDO_BLOB_TRANSFER_ID
      });
      await commitProjectBlobs(projectId, UNDO_BLOB_TRANSFER_ID);
      await storeNamedBlob(adapter, sha256, bytes, UNDO_BLOB_TRANSFER_ID);
      return sha256;
    },

    async readUndoBlob(sha256: string): Promise<Uint8Array | null> {
      assertValidSha256(sha256);
      const uri = adapter.uriForKey(blobKey(sha256));
      if (!(await adapter.exists(uri))) {
        return null;
      }
      const data = await adapter.retrieve(uri);
      if (data === null) {
        return null;
      }
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    },

    async deleteUndoBlob(sha256: string): Promise<boolean> {
      assertValidSha256(sha256);
      const db = getPortableDb();
      const deletedRows = await db
        .delete(undoProjectBlobsTable)
        .where(
          and(
            eq(undoProjectBlobsTable.user_id, userId),
            eq(undoProjectBlobsTable.project_id, projectId),
            eq(undoProjectBlobsTable.hash, sha256),
            eq(undoProjectBlobsTable.transfer_id, UNDO_BLOB_TRANSFER_ID)
          )
        )
        .returning({ id: undoProjectBlobsTable.id });

      if (deletedRows.length === 0) {
        return false;
      }

      // Sweep object bytes only if no other project_blobs row or revision set names this hash.
      await deleteUnnamedBlob(sha256, async () => {
        const uri = adapter.uriForKey(blobKey(sha256));
        if (!(await adapter.exists(uri))) {
          return false;
        }
        await adapter.delete(uri);
        return true;
      });
      return true;
    },

    async listUndoBlobHashes(): Promise<readonly string[]> {
      const db = getPortableDb();
      const rows = await db
        .selectDistinct({ hash: undoProjectBlobsTable.hash })
        .from(undoProjectBlobsTable)
        .where(
          and(
            eq(undoProjectBlobsTable.user_id, userId),
            eq(undoProjectBlobsTable.project_id, projectId),
            eq(undoProjectBlobsTable.transfer_id, UNDO_BLOB_TRANSFER_ID)
          )
        );
      return rows
        .map((row) => row.hash)
        .filter((hash) => UNDO_BLOB_SHA256_PATTERN.test(hash));
    }
  };
}

// ── In-Memory Undo-Blob Store (for tests & ephemeral hosts) ─────────────────

export function createInMemoryUndoBlobStore(): UndoBlobStore {
  const map = new Map<string, Uint8Array>();
  return {
    async writeUndoBlob(bytes: Uint8Array): Promise<string> {
      const sha256 = sha256HexOfBytes(bytes);
      if (!map.has(sha256)) {
        map.set(sha256, new Uint8Array(bytes));
      }
      return sha256;
    },
    async readUndoBlob(sha256: string): Promise<Uint8Array | null> {
      assertValidSha256(sha256);
      const found = map.get(sha256);
      return found ? new Uint8Array(found) : null;
    },
    async deleteUndoBlob(sha256: string): Promise<boolean> {
      assertValidSha256(sha256);
      return map.delete(sha256);
    },
    async listUndoBlobHashes(): Promise<readonly string[]> {
      return [...map.keys()];
    }
  };
}

// ── Project Resolver ────────────────────────────────────────────────────────

export interface ResolveUndoBlobStoreOptions {
  readonly projectFolderResolver?: ProjectFolderResolver | null;
  readonly storageAdapter?: StorageAdapter | null;
}

export async function resolveUndoBlobStoreForProject(
  userId: string,
  projectId: string,
  options: ResolveUndoBlobStoreOptions = {}
): Promise<UndoBlobStore | null> {
  const folderResolver =
    options.projectFolderResolver !== undefined
      ? options.projectFolderResolver
      : getProjectFolderResolver();
  if (folderResolver) {
    const resolved = await folderResolver(projectId, userId);
    if (resolved.ok && (resolved.nodetoolDir || resolved.workspace.localDir)) {
      return createWorkspaceUndoBlobStore(
        resolved.workspace,
        resolved.nodetoolDir
      );
    }
  }
  if (options.storageAdapter) {
    return createCloudUndoBlobStore({
      userId,
      projectId,
      adapter: options.storageAdapter
    });
  }
  return null;
}

// ── Sketch Raster Layer Blob Externalization ────────────────────────────────

export interface ExternalizeSketchLayerBlobsResult<TDoc = Record<string, unknown>> {
  readonly document: TDoc;
  readonly externalizedCount: number;
  readonly blobRefs: readonly string[];
  readonly hashes: readonly string[];
}

function decodeRasterDataUrl(value: string): Uint8Array | null {
  const match = RASTER_DATA_URL_PATTERN.exec(value);
  if (!match) return null;
  const b64 = match[2];
  if (!b64) return null;
  return new Uint8Array(Buffer.from(b64, "base64"));
}

function decodeLegacyNtLayerEnvelope(
  value: string
): { imageBytes: Uint8Array; bounds?: unknown } | null {
  if (
    !value.startsWith(SKETCH_LAYER_BLOB_REF_PREFIX) ||
    SKETCH_LAYER_BLOB_REF_PATTERN.test(value)
  ) {
    return null;
  }
  const rest = value.slice(SKETCH_LAYER_BLOB_REF_PREFIX.length);
  try {
    const json = Buffer.from(rest, "base64").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    if (!isRecord(parsed) || typeof parsed["image"] !== "string") {
      return null;
    }
    const imageBytes = decodeRasterDataUrl(parsed["image"]);
    if (!imageBytes) return null;
    return {
      imageBytes,
      ...(parsed["bounds"] !== undefined && { bounds: parsed["bounds"] })
    };
  } catch {
    return null;
  }
}

async function externalizeRasterValue(
  value: unknown,
  store: UndoBlobStore,
  hashes: Set<string>
): Promise<{
  changed: boolean;
  ref?: string;
  bounds?: unknown;
}> {
  if (typeof value !== "string") {
    return { changed: false };
  }
  if (SKETCH_LAYER_BLOB_REF_PATTERN.test(value)) {
    hashes.add(value.slice(SKETCH_LAYER_BLOB_REF_PREFIX.length));
    return { changed: false };
  }
  const bareBytes = decodeRasterDataUrl(value);
  if (bareBytes) {
    const sha256 = await store.writeUndoBlob(bareBytes);
    hashes.add(sha256);
    return {
      changed: true,
      ref: `${SKETCH_LAYER_BLOB_REF_PREFIX}${sha256}`
    };
  }
  const legacyEnv = decodeLegacyNtLayerEnvelope(value);
  if (legacyEnv) {
    const sha256 = await store.writeUndoBlob(legacyEnv.imageBytes);
    hashes.add(sha256);
    return {
      changed: true,
      ref: `${SKETCH_LAYER_BLOB_REF_PREFIX}${sha256}`,
      ...(legacyEnv.bounds !== undefined && { bounds: legacyEnv.bounds })
    };
  }
  return { changed: false };
}

/**
 * Converts inline `data:image/...;base64,...` raster layer payloads (and legacy
 * base64 `ntlayer:` envelopes) in a sketch document into content-addressed
 * `ntlayer:<sha256>` refs stored in `store`.
 *
 * Accepts either an outer `ImageDocument` JSON envelope (`{ sketch: { layers }, ... }`)
 * or a bare `SketchDocumentLike` (`{ layers, ... }`). Never mutates input.
 */
export async function externalizeSketchLayerBlobs<TDoc>(
  sketchDoc: TDoc,
  store: UndoBlobStore
): Promise<ExternalizeSketchLayerBlobsResult<TDoc>> {
  const cloned = structuredClone(sketchDoc);
  const hashes = new Set<string>();
  let externalizedCount = 0;

  if (!isRecord(cloned)) {
    return {
      document: cloned,
      externalizedCount: 0,
      blobRefs: [],
      hashes: []
    };
  }

  const sketchRoot = isRecord(cloned["sketch"])
    ? cloned["sketch"]
    : isRecord(cloned["document"]) && isRecord(cloned["document"]["sketch"])
      ? cloned["document"]["sketch"]
      : cloned;

  const layers = Array.isArray(sketchRoot["layers"]) ? sketchRoot["layers"] : [];
  for (const item of layers) {
    if (!isRecord(item)) continue;
    const result = await externalizeRasterValue(item["data"], store, hashes);
    if (result.changed && result.ref) {
      item["data"] = result.ref;
      item["blobRef"] = result.ref;
      if (result.bounds !== undefined && item["contentBounds"] === undefined) {
        item["contentBounds"] = result.bounds;
      }
      externalizedCount += 1;
    } else if (
      typeof item["blobRef"] === "string" &&
      SKETCH_LAYER_BLOB_REF_PATTERN.test(item["blobRef"])
    ) {
      hashes.add(item["blobRef"].slice(SKETCH_LAYER_BLOB_REF_PREFIX.length));
    }
  }

  const history = Array.isArray(sketchRoot["history"]) ? sketchRoot["history"] : [];
  for (const entry of history) {
    if (!isRecord(entry) || !isRecord(entry["layerSnapshots"])) continue;
    const snapshots = entry["layerSnapshots"];
    for (const [key, val] of Object.entries(snapshots)) {
      const result = await externalizeRasterValue(val, store, hashes);
      if (result.changed && result.ref) {
        snapshots[key] = result.ref;
        externalizedCount += 1;
      }
    }
  }

  const hashList = [...hashes];
  return {
    document: cloned,
    externalizedCount,
    blobRefs: hashList.map((h) => `${SKETCH_LAYER_BLOB_REF_PREFIX}${h}`),
    hashes: hashList
  };
}

// ── Referenced Undo-Blob Extraction & Garbage Collection ────────────────────

const BLOB_HASH_KEYS = new Set([
  "sha256",
  "blobSha256",
  "blobHash",
  "hash",
  "beforeSha256",
  "afterSha256",
  "beforeBlobSha256",
  "afterBlobSha256",
  "draftSha256"
]);

export function containsInlineRasterDataUrl(value: string): boolean {
  return ANY_INLINE_IMAGE_DATA_URL_PATTERN.test(value);
}

/**
 * Externalize a single raster value (`data:image/(png|jpeg|webp);base64,...` or
 * legacy base64 `ntlayer:` envelope) to `store`, returning the content-addressed
 * `ntlayer:<sha256>` reference.
 */
export async function externalizeInlineRasterValue(
  value: unknown,
  store: UndoBlobStore
): Promise<{
  readonly changed: boolean;
  readonly ref?: string;
  readonly hash?: string;
  readonly bounds?: unknown;
}> {
  const hashes = new Set<string>();
  const res = await externalizeRasterValue(value, store, hashes);
  const hash = hashes.size > 0 ? [...hashes][0] : undefined;
  return {
    changed: res.changed,
    ...(res.ref !== undefined && { ref: res.ref }),
    ...(hash !== undefined && { hash }),
    ...(res.bounds !== undefined && { bounds: res.bounds })
  };
}

function collectHashesFromParsed(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(NTLAYER_HASH_GLOBAL_PATTERN)) {
      if (match[1]) out.add(match[1]);
    }
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const nested: unknown = JSON.parse(trimmed);
        collectHashesFromParsed(nested, out);
      } catch {
        // Ignore non-JSON strings that merely start with `{` or `[`.
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectHashesFromParsed(item, out);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    if (
      BLOB_HASH_KEYS.has(key) &&
      typeof val === "string" &&
      UNDO_BLOB_SHA256_PATTERN.test(val)
    ) {
      out.add(val);
    } else {
      collectHashesFromParsed(val, out);
    }
  }
}

function looksLikeJsonBytes(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.byteLength && i < 64) {
    const b = bytes[i]!;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      i += 1;
      continue;
    }
    return b === 0x7b /* { */ || b === 0x5b /* [ */;
  }
  return false;
}

const utf8Decoder = new TextDecoder("utf-8");

async function collectDbReferencedUndoBlobHashes(
  userId: string,
  projectId: string,
  protectedHashes?: Iterable<string>
): Promise<Set<string>> {
  const db = getPortableDb();
  const referenced = new Set<string>();

  for (const hash of getPinnedUndoBlobHashes(userId, projectId)) {
    referenced.add(hash);
  }
  if (protectedHashes) {
    for (const hash of protectedHashes) {
      if (UNDO_BLOB_SHA256_PATTERN.test(hash)) {
        referenced.add(hash);
      }
    }
  }

  // 1. Scan all remaining `document_undo_entries` rows owned by `userId`.
  const undoRows = await db
    .select({
      payload_format: documentUndoEntries.payload_format,
      forward_payload: documentUndoEntries.forward_payload,
      inverse_payload: documentUndoEntries.inverse_payload
    })
    .from(documentUndoEntries)
    .where(eq(documentUndoEntries.user_id, userId));

  for (const row of undoRows) {
    for (const h of extractReferencedUndoBlobHashes(
      row.forward_payload,
      row.payload_format
    )) {
      referenced.add(h);
    }
    for (const h of extractReferencedUndoBlobHashes(
      row.inverse_payload,
      row.payload_format
    )) {
      referenced.add(h);
    }
  }

  // 2. Scan active `image_documents` rows owned by `userId` for `ntlayer:<sha256>` refs.
  const sketchRows = await db
    .select({ document: imageDocuments.document })
    .from(imageDocuments)
    .where(eq(imageDocuments.user_id, userId));

  for (const row of sketchRows) {
    for (const h of extractReferencedUndoBlobHashes(row.document)) {
      referenced.add(h);
    }
  }

  // 3. Scan retained `image_document_versions` rows owned by `userId` (BE-13).
  const versionRows = await db
    .select({ document: imageDocumentVersions.document })
    .from(imageDocumentVersions)
    .where(eq(imageDocumentVersions.user_id, userId));

  for (const row of versionRows) {
    for (const h of extractReferencedUndoBlobHashes(row.document)) {
      referenced.add(h);
    }
  }

  // 4. Scan restorable `nodetool_deleted_documents` snapshots owned by `userId` (BE-13).
  const deletedRows = await db
    .select({ payload: deletedDocumentsTable.payload })
    .from(deletedDocumentsTable)
    .where(eq(deletedDocumentsTable.user_id, userId));

  for (const row of deletedRows) {
    for (const h of extractReferencedUndoBlobHashes(row.payload)) {
      referenced.add(h);
    }
  }

  return referenced;
}

async function expandTransitiveBlobReferences(
  roots: Set<string>,
  storedSet: ReadonlySet<string>,
  store: UndoBlobStore
): Promise<Set<string>> {
  const expanded = new Set<string>(roots);
  const visited = new Set<string>();
  const queue = [...roots];

  while (queue.length > 0) {
    const hash = queue.pop()!;
    if (visited.has(hash)) {
      continue;
    }
    visited.add(hash);
    if (!storedSet.has(hash)) {
      continue;
    }
    const bytes = await store.readUndoBlob(hash);
    if (!bytes || !looksLikeJsonBytes(bytes)) {
      continue;
    }
    const text = utf8Decoder.decode(bytes);
    for (const nested of extractReferencedUndoBlobHashes(text)) {
      if (!expanded.has(nested)) {
        expanded.add(nested);
        queue.push(nested);
      }
    }
  }

  return expanded;
}

/**
 * Extract every content-addressed undo-blob SHA-256 referenced by a serialized
 * undo payload (`forward_payload` / `inverse_payload`) or sketch document text.
 */
export function extractReferencedUndoBlobHashes(
  rawText: string,
  payloadFormat?: string
): Set<string> {
  const refs = new Set<string>();
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return refs;
  }
  if (
    payloadFormat === "snapshot_ref" &&
    UNDO_BLOB_SHA256_PATTERN.test(trimmed)
  ) {
    refs.add(trimmed);
    return refs;
  }
  for (const match of trimmed.matchAll(NTLAYER_HASH_GLOBAL_PATTERN)) {
    if (match[1]) refs.add(match[1]);
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    collectHashesFromParsed(parsed, refs);
  } catch {
    // Non-JSON payload (e.g. raw unified text diff); regex scan above suffices.
  }
  return refs;
}

export interface GcUnreferencedUndoBlobsOptions
  extends ResolveUndoBlobStoreOptions {
  /** Explicit store instance (bypasses project resolver). */
  readonly store?: UndoBlobStore;
  /** Additional SHA-256 hashes protected from deletion during this sweep (BE-14). */
  readonly protectedHashes?: Iterable<string>;
  /** Optional durable pin check invoked immediately before deleting each candidate (BE-14). */
  readonly isBlobPinned?: (sha256: string) => Promise<boolean> | boolean;
}

export interface GcUnreferencedUndoBlobsResult {
  readonly scanned: number;
  readonly kept: number;
  readonly deleted: readonly string[];
}

/**
 * Sweep any undo-blob in `(userId, projectId)` not referenced by remaining
 * `document_undo_entries` rows, active `image_documents`, retained
 * `image_document_versions`, restorable `nodetool_deleted_documents` snapshots
 * (including transitive references inside retained JSON snapshot blobs), or
 * active/durable pins (BE-13, BE-14).
 */
export async function gcUnreferencedUndoBlobs(
  userId: string,
  projectId: string,
  options: GcUnreferencedUndoBlobsOptions = {}
): Promise<GcUnreferencedUndoBlobsResult> {
  return withUndoBlobProjectLock(userId, projectId, async () => {
    const store =
      options.store ??
      (await resolveUndoBlobStoreForProject(userId, projectId, options));
    if (!store) {
      return { scanned: 0, kept: 0, deleted: [] };
    }

    const storedHashes = await store.listUndoBlobHashes();
    if (storedHashes.length === 0) {
      return { scanned: 0, kept: 0, deleted: [] };
    }
    const storedSet = new Set(storedHashes);

    const initialRoots = await collectDbReferencedUndoBlobHashes(
      userId,
      projectId,
      options.protectedHashes
    );
    const referenced = await expandTransitiveBlobReferences(
      initialRoots,
      storedSet,
      store
    );

    const candidates = storedHashes.filter((hash) => !referenced.has(hash));
    let kept = storedHashes.length - candidates.length;
    if (candidates.length === 0) {
      return { scanned: storedHashes.length, kept, deleted: [] };
    }

    // Revalidate against DB roots + pins immediately before sweeping (BE-14).
    const revalidatedRoots = await collectDbReferencedUndoBlobHashes(
      userId,
      projectId,
      options.protectedHashes
    );
    const revalidatedReferenced = await expandTransitiveBlobReferences(
      revalidatedRoots,
      storedSet,
      store
    );

    const deleted: string[] = [];
    for (const hash of candidates) {
      if (revalidatedReferenced.has(hash)) {
        kept += 1;
        continue;
      }
      if (getPinnedUndoBlobHashes(userId, projectId).has(hash)) {
        kept += 1;
        continue;
      }
      if (options.isBlobPinned && (await options.isBlobPinned(hash))) {
        kept += 1;
        continue;
      }
      const removed = await store.deleteUndoBlob(hash);
      if (removed) {
        deleted.push(hash);
      }
    }

    return {
      scanned: storedHashes.length,
      kept,
      deleted
    };
  });
}
