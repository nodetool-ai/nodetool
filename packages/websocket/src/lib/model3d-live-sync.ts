/**
 * Bidirectional `.glb`/`.gltf` <-> `assets.metadata.scene` sync for live
 * `model3d` documents (F3).
 *
 * - Web `Model3DSurface` saves `.glb` bytes via `trpc.assets.update`; merging
 *   `extractModel3dSceneFromBytes(bytes)` keeps `assets.metadata.scene` in sync
 *   atomically in the same write.
 * - `document_get_snapshot("model3d", id)` hydrates `document.scene` from the
 *   authoritative `.glb`/`.gltf` file on disk so external writers (Web editor,
 *   `edit_model3d`, CLI `Asset.save()`) are immediately visible to MCP/agents,
 *   verifying `content_hash` to avoid combining different revisions.
 * - `document_apply_op` / `document_apply_batch` on a real `.glb`/`.gltf` asset
 *   applies operations (including binary-backed `replace_scene`) through
 *   `@nodetool-ai/model3d`, serializes the updated `.glb`/`.gltf`, and commits
 *   atomically via `commitPatch` with `payloadFormat: "snapshot_ref"`, updating
 *   the `.glb` bytes, `assets.metadata.scene`, `content_hash`, `size`,
 *   `revision`, `updated_at`, undo blobs, and live WebSocket broadcast in one
 *   commit while preserving stable op-level idempotency across retries.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  hasAssetBackendResolver,
  resolveAssetBackend
} from "@nodetool-ai/asset-services/backend";
import {
  DocumentConflictError,
  DocumentValidationError,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type DocumentBackend,
  type DocumentMutationOutcome,
  type DocumentSnapshotResult
} from "@nodetool-ai/document-services/backend";
import {
  Model3DOperationError,
  Model3DParseError,
  PRIMITIVE_KINDS,
  applyOperation,
  createModel3DFile,
  listScene,
  parseModel3D,
  parseOperation,
  selectObject,
  selectedId,
  serializeModel3D,
  setMaterialColor,
  setTransform,
  setVisibility,
  type GltfJson,
  type Model3DFile,
  type Vec3
} from "@nodetool-ai/model3d";
import { Asset, answeredProjectId } from "@nodetool-ai/models";
import {
  deriveDeterministicDocumentId,
  isRecord,
  isString,
  type Model3dDocumentDelta
} from "@nodetool-ai/protocol";
import { getProjectFolderResolver } from "@nodetool-ai/runtime";

const GLTF_ID_KEY = "nodetool_id";
const MODEL3D_REPLAY_HASH_META_KEY = "_model3dOpRequestHash";
const MODEL3D_REPLAY_ID_MAP_META_KEY = "_model3dOpIdMap";
const MAX_MODEL3D_REPLAY_CACHE_ENTRIES = 1024;
const MAX_MODEL3D_SNAPSHOT_HYDRATE_RETRIES = 4;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const PRIMITIVE_KIND_SET: ReadonlySet<string> = new Set(PRIMITIVE_KINDS);

export interface Model3dSceneObjectRecord extends Record<string, unknown> {
  readonly id: string;
  readonly uuid: string;
  readonly name: string;
  readonly kind: string;
  readonly type: string;
  readonly visible: boolean;
  readonly position: [number, number, number];
  readonly rotation: [number, number, number];
  readonly scale: [number, number, number];
  readonly parentUuid: string | null;
}

export interface Model3dSceneMetadata extends Record<string, unknown> {
  readonly version: 1;
  readonly objects: Model3dSceneObjectRecord[];
  readonly selectedTarget: string | null;
}

interface StoredModel3dReplay {
  readonly requestHash: string;
  readonly outcome: DocumentMutationOutcome;
}

const model3dReplayCacheByBackend = new WeakMap<
  DocumentBackend,
  Map<string, StoredModel3dReplay>
>();

function sha256HexBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256HexString(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item) => (item === undefined ? "null" : canonicalJson(item)))
      .join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJson(entryValue)}`)
    .join(",")}}`;
}

function computeModel3dOpRequestHash(args: {
  readonly method: "applyOp" | "applyBatch";
  readonly id: string;
  readonly ops: readonly Record<string, unknown>[];
  readonly idSeed: string;
  readonly label?: string;
  readonly groupId?: string;
}): string {
  return sha256HexString(
    canonicalJson({
      method: args.method,
      kind: "model3d",
      id: args.id,
      ops: args.ops,
      idSeed: args.idSeed,
      label: args.label ?? "",
      groupId: args.groupId ?? ""
    })
  );
}

function replayCacheKey(userId: string, docId: string, mutationId: string): string {
  return `${userId}\0${docId}\0${mutationId}`;
}

function getReplayCache(
  backend: DocumentBackend
): Map<string, StoredModel3dReplay> {
  let cache = model3dReplayCacheByBackend.get(backend);
  if (!cache) {
    cache = new Map<string, StoredModel3dReplay>();
    model3dReplayCacheByBackend.set(backend, cache);
  }
  return cache;
}

function recordModel3dReplay(
  backend: DocumentBackend,
  userId: string,
  requestedId: string,
  resolvedId: string,
  mutationId: string,
  entry: StoredModel3dReplay
): void {
  const cache = getReplayCache(backend);
  const keys = [replayCacheKey(userId, requestedId, mutationId)];
  if (resolvedId !== requestedId) {
    keys.push(replayCacheKey(userId, resolvedId, mutationId));
  }
  for (const key of keys) {
    if (cache.has(key)) {
      cache.delete(key);
    }
    cache.set(key, entry);
  }
  while (cache.size > MAX_MODEL3D_REPLAY_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    cache.delete(oldest);
  }
}

function parseReplayIdMap(raw: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (isString(value)) {
      out[key] = value;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

async function lookupCachedModel3dReplay(args: {
  readonly backend: DocumentBackend;
  readonly userId: string;
  readonly id: string;
  readonly mutationId: string;
  readonly requestHash: string;
  readonly scope?: ApplyDocumentOpRequest["scope"];
}): Promise<DocumentMutationOutcome | null> {
  const cache = model3dReplayCacheByBackend.get(args.backend);
  const cached = cache?.get(
    replayCacheKey(args.userId, args.id, args.mutationId)
  );
  if (!cached) {
    return null;
  }
  if (
    args.scope &&
    args.scope.projects !== "*" &&
    typeof args.backend.getSnapshot === "function"
  ) {
    await args.backend.getSnapshot({
      userId: args.userId,
      kind: "model3d",
      id: args.id,
      scope: args.scope
    });
  }
  if (cached.requestHash !== args.requestHash) {
    throw new DocumentConflictError(
      "mutation_id_reused",
      `Mutation id "${args.mutationId}" was already committed with different arguments`,
      { details: { mutationId: args.mutationId } }
    );
  }
  return {
    ...cached.outcome,
    replayed: true
  };
}

async function lookupPersistedModel3dReplay(args: {
  readonly backend: DocumentBackend;
  readonly userId: string;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly requestHash: string;
  readonly scope?: ApplyDocumentOpRequest["scope"];
}): Promise<DocumentMutationOutcome | null> {
  if (typeof args.backend.getDeltasSince !== "function") {
    return null;
  }

  const since = await args.backend.getDeltasSince({
    userId: args.userId,
    kind: "model3d",
    id: args.id,
    fromRevision: Math.max(0, args.expectedRevision),
    ...(args.scope !== undefined && { scope: args.scope })
  });
  const matching = since.deltas.find(
    (entry) => entry.mutationId === args.mutationId
  );
  if (!matching) {
    return null;
  }

  const metaSet =
    matching.delta &&
    matching.delta.kind === "model3d" &&
    isRecord(matching.delta.meta) &&
    isRecord(matching.delta.meta["set"])
      ? (matching.delta.meta["set"] as Record<string, unknown>)
      : null;
  const storedHash =
    metaSet && isString(metaSet[MODEL3D_REPLAY_HASH_META_KEY])
      ? metaSet[MODEL3D_REPLAY_HASH_META_KEY]
      : null;
  if (storedHash === null) {
    return null;
  }
  if (storedHash !== args.requestHash) {
    throw new DocumentConflictError(
      "mutation_id_reused",
      `Mutation id "${args.mutationId}" was already committed with different arguments`,
      { details: { mutationId: args.mutationId } }
    );
  }

  const idMap = parseReplayIdMap(metaSet?.[MODEL3D_REPLAY_ID_MAP_META_KEY]);
  const replayedOutcome: DocumentMutationOutcome = {
    kind: "model3d",
    id: since.id,
    baseRevision: matching.baseRevision,
    revision: matching.revision,
    updatedAt: since.updatedAt,
    replayed: true,
    ...(matching.delta !== undefined && { delta: matching.delta }),
    ...(matching.deltaOmitted !== undefined && {
      deltaOmitted: matching.deltaOmitted
    }),
    ...(idMap !== undefined && { idMap }),
    history: since.history
  };
  recordModel3dReplay(
    args.backend,
    args.userId,
    args.id,
    since.id,
    args.mutationId,
    { requestHash: args.requestHash, outcome: replayedOutcome }
  );
  return replayedOutcome;
}

function isGlbMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  );
}

/** Whether a content-type or byte prefix indicates a `.glb` / `.gltf` 3D model. */
export function isModel3dAssetPayload(
  contentType: string | null | undefined,
  bytes: Uint8Array
): boolean {
  if (isGlbMagic(bytes)) {
    return true;
  }
  const normalized = contentType?.trim().toLowerCase() ?? "";
  return (
    normalized === "model/gltf-binary" ||
    normalized === "model/gltf+json" ||
    normalized.startsWith("model/gltf")
  );
}

/** Convert a parsed glTF 2.0 JSON document into the canonical `metadata.scene` envelope. */
export function buildModel3dSceneFromGltf(json: GltfJson): Model3dSceneMetadata {
  const objects: Model3dSceneObjectRecord[] = listScene(json).map((obj) => ({
    ...obj,
    id: obj.uuid,
    uuid: obj.uuid,
    kind: obj.type,
    ...(obj.materialColor !== undefined && { color: obj.materialColor })
  }));
  return {
    version: 1,
    objects,
    selectedTarget: selectedId(json)
  };
}

/**
 * Parse `.glb`/`.gltf` bytes into canonical `metadata.scene` JSON.
 * Returns `null` for non-glTF payloads (such as synthetic JSON scene fixtures
 * or non-3D binary files).
 */
export function extractModel3dSceneFromBytes(
  bytes: Uint8Array
): Model3dSceneMetadata | null {
  if (bytes.byteLength === 0) {
    return null;
  }
  try {
    const file = parseModel3D(bytes);
    return buildModel3dSceneFromGltf(file.json);
  } catch (error) {
    if (error instanceof Model3DParseError) {
      return null;
    }
    return null;
  }
}

/**
 * Merge extracted `scene` metadata into an asset's metadata object, stripping
 * legacy `model3d_scene`. Returns `undefined` when `bytes` is not valid glTF.
 */
export function mergeModel3dSceneMetadata(
  existingMetadata: unknown,
  bytes: Uint8Array
): Record<string, unknown> | undefined {
  const scene = extractModel3dSceneFromBytes(bytes);
  if (!scene) {
    return undefined;
  }
  const next: Record<string, unknown> = isRecord(existingMetadata)
    ? { ...existingMetadata }
    : {};
  next["scene"] = scene;
  delete next["model3d_scene"];
  return next;
}

/** Read the authoritative bytes of a `model3d` asset when backed by a local file or workspace. */
export async function readModel3dAssetBytes(
  userId: string,
  assetId: string
): Promise<Uint8Array | null> {
  if (hasAssetBackendResolver()) {
    try {
      const localPath = await resolveAssetBackend(userId).localPath({
        userId,
        id: assetId,
        includeExternal: true
      });
      if (localPath) {
        const buf = await readFile(localPath);
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      }
    } catch {
      // Fall through to workspace lookup when local path is unavailable.
    }
  }
  try {
    const asset = await Asset.find(userId, assetId);
    if (!asset?.workspace_path) {
      return null;
    }
    const resolver = getProjectFolderResolver();
    if (!resolver) {
      return null;
    }
    const projectId = answeredProjectId(asset.user_id, asset.project_id);
    const resolved = await resolver(projectId, asset.user_id);
    if (!resolved.ok) {
      return null;
    }
    return await resolved.workspace.read(asset.workspace_path);
  } catch {
    return null;
  }
}

function extractSnapshotContentHash(doc: Record<string, unknown>): string | null {
  const raw = doc["content_hash"];
  if (!isString(raw)) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  return SHA256_HEX_RE.test(normalized) ? normalized : null;
}

/**
 * Hydrate a `model3d` snapshot's `document.scene` from the live `.glb`/`.gltf`
 * bytes on disk so external writers (Web editor, CLI, `edit_model3d`) and
 * `snapshot_ref` undo/redo are immediately reflected in `document_get_snapshot`.
 *
 * When the snapshot carries a SHA-256 `content_hash`, hydration verifies the
 * disk bytes match that hash before replacing `document.scene` so mismatched
 * revisions are never combined.
 */
export async function hydrateModel3dSnapshot<TDoc = unknown>(
  snapshot: DocumentSnapshotResult<TDoc>,
  userId: string
): Promise<DocumentSnapshotResult<TDoc>> {
  if (snapshot.kind !== "model3d" || !isRecord(snapshot.document)) {
    return snapshot;
  }
  const bytes = await readModel3dAssetBytes(userId, snapshot.id);
  if (!bytes) {
    return snapshot;
  }
  const expectedHash = extractSnapshotContentHash(snapshot.document);
  if (expectedHash !== null && sha256HexBytes(bytes) !== expectedHash) {
    return snapshot;
  }
  const scene = extractModel3dSceneFromBytes(bytes);
  if (!scene) {
    return snapshot;
  }
  return {
    ...snapshot,
    document: {
      ...snapshot.document,
      scene
    } as TDoc
  };
}

function optionalVec3Field(raw: Record<string, unknown>, key: string): Vec3 | undefined {
  const value = raw[key];
  if (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    return [value[0], value[1], value[2]];
  }
  return undefined;
}

function hasObjectIdInGltf(json: GltfJson, id: string): boolean {
  if (
    Array.isArray(json.nodes) &&
    json.nodes.some((node) => isRecord(node.extras) && node.extras[GLTF_ID_KEY] === id)
  ) {
    return true;
  }
  return listScene(json).some((obj) => obj.uuid === id);
}

function replaceNodeIdInGltf(
  json: GltfJson,
  previousId: string,
  nextId: string,
  failedIndex?: number
): string {
  if (previousId === nextId || !Array.isArray(json.nodes)) {
    return previousId;
  }
  const duplicate = json.nodes.some(
    (node) =>
      isRecord(node.extras) &&
      node.extras[GLTF_ID_KEY] === nextId &&
      node.extras[GLTF_ID_KEY] !== previousId
  );
  if (duplicate) {
    throw new DocumentValidationError(`Object already exists: ${nextId}`, {
      ...(failedIndex !== undefined && { failedIndex }),
      details: { code: "duplicate_id", id: nextId }
    });
  }
  const targetNode = json.nodes.find(
    (node) => isRecord(node.extras) && node.extras[GLTF_ID_KEY] === previousId
  );
  if (!targetNode) {
    return previousId;
  }
  const wasSelected = selectedId(json) === previousId;
  targetNode.extras = isRecord(targetNode.extras) ? targetNode.extras : {};
  targetNode.extras[GLTF_ID_KEY] = nextId;
  if (wasSelected) {
    selectObject(json, nextId);
  }
  return nextId;
}

function normalizeOpForModel3dPackage(
  rawOp: Record<string, unknown>
): Record<string, unknown> {
  if (rawOp["op"] !== "add_object") {
    return rawOp;
  }
  const cleaned: Record<string, unknown> = { ...rawOp };
  delete cleaned["id"];
  delete cleaned["rotation"];
  delete cleaned["scale"];
  delete cleaned["visible"];
  if (cleaned["kind"] !== "figure") {
    delete cleaned["color"];
  }
  return cleaned;
}

function computeModel3dSceneDelta(
  before: Model3dSceneMetadata,
  after: Model3dSceneMetadata,
  blobSha256: string,
  replayMeta?: {
    readonly requestHash: string;
    readonly idMap?: Readonly<Record<string, string>>;
  }
): Model3dDocumentDelta {
  const beforeById = new Map<string, string>();
  for (const obj of before.objects) {
    beforeById.set(obj.uuid, JSON.stringify(obj));
  }
  const afterIds = new Set<string>();
  const upserted: Record<string, unknown>[] = [];
  for (const obj of after.objects) {
    afterIds.add(obj.uuid);
    const serialized = JSON.stringify(obj);
    if (beforeById.get(obj.uuid) !== serialized) {
      upserted.push(obj);
    }
  }
  const removed: string[] = [];
  for (const obj of before.objects) {
    if (!afterIds.has(obj.uuid)) {
      removed.push(obj.uuid);
    }
  }
  const delta: {
    kind: "model3d";
    objects?: {
      removed?: string[];
      upserted?: Record<string, unknown>[];
    };
    selectedTarget?: string | null;
    blobSha256: string;
    meta?: {
      set: Record<string, unknown>;
      unset: string[];
    };
  } = {
    kind: "model3d",
    blobSha256
  };
  if (removed.length > 0 || upserted.length > 0) {
    delta.objects = {
      ...(removed.length > 0 && { removed }),
      ...(upserted.length > 0 && { upserted })
    };
  }
  if (before.selectedTarget !== after.selectedTarget) {
    delta.selectedTarget = after.selectedTarget;
  }
  if (replayMeta) {
    delta.meta = {
      set: {
        [MODEL3D_REPLAY_HASH_META_KEY]: replayMeta.requestHash,
        ...(replayMeta.idMap !== undefined && {
          [MODEL3D_REPLAY_ID_MAP_META_KEY]: replayMeta.idMap
        })
      },
      unset: []
    };
  }
  return delta;
}

function extractAssetIdFromModelRef(ref: string): string {
  const trimmed = ref.trim();
  const stripped = trimmed.startsWith("asset://")
    ? trimmed.slice("asset://".length)
    : trimmed;
  return stripped.replace(/\.(glb|gltf)$/i, "");
}

function collectReferencedModelRefs(
  ops: readonly Record<string, unknown>[]
): Array<{ readonly ref: string; readonly failedIndex: number }> {
  const refs: Array<{ readonly ref: string; readonly failedIndex: number }> = [];
  const seen = new Set<string>();
  const recordRef = (rawRef: unknown, failedIndex: number): void => {
    if (!isString(rawRef)) {
      return;
    }
    const ref = rawRef.trim();
    if (!ref || seen.has(ref)) {
      return;
    }
    seen.add(ref);
    refs.push({ ref, failedIndex });
  };

  for (const [index, entry] of ops.entries()) {
    if (entry["op"] === "add_model") {
      recordRef(entry["model"], index);
    } else if (entry["op"] === "replace_scene" && isRecord(entry["scene"])) {
      const objects = entry["scene"]["objects"];
      if (Array.isArray(objects)) {
        for (const obj of objects) {
          if (isRecord(obj)) {
            const objKind = isString(obj["kind"])
              ? obj["kind"].trim()
              : isString(obj["type"])
                ? obj["type"].trim()
                : "";
            if (objKind === "model") {
              recordRef(obj["model"], index);
            }
          }
        }
      }
    }
  }
  return refs;
}

function applyReplaceSceneToModel3dFile(
  file: Model3DFile,
  rawOp: Record<string, unknown>,
  models: ReadonlyMap<string, Model3DFile>,
  failedIndex: number
): void {
  const scene = rawOp["scene"];
  if (!isRecord(scene)) {
    throw new DocumentValidationError("replace_scene requires 'scene' object", {
      failedIndex
    });
  }
  const rawObjects = scene["objects"];
  if (rawObjects !== undefined && !Array.isArray(rawObjects)) {
    throw new DocumentValidationError(
      "replace_scene.scene.objects must be an array",
      { failedIndex }
    );
  }
  const objectList = Array.isArray(rawObjects) ? rawObjects : [];
  const currentSceneName = file.json.scenes?.[file.json.scene ?? 0]?.name;
  const replacement = createModel3DFile(
    isString(currentSceneName) && currentSceneName.trim().length > 0
      ? currentSceneName
      : "Scene"
  );
  replacement.format = file.format;

  const seenIds = new Set<string>();
  for (const entry of objectList) {
    if (!isRecord(entry)) {
      throw new DocumentValidationError(
        "replace_scene.scene.objects entries must be objects",
        { failedIndex }
      );
    }
    if (entry["parentUuid"] !== undefined && entry["parentUuid"] !== null) {
      throw new DocumentValidationError(
        "replace_scene: nested parentUuid hierarchy cannot be faithfully serialized into GLB/glTF",
        { failedIndex, details: { code: "unsupported_replace_scene" } }
      );
    }
    const explicitId =
      isString(entry["id"]) && entry["id"].trim().length > 0
        ? entry["id"].trim()
        : isString(entry["uuid"]) && entry["uuid"].trim().length > 0
          ? entry["uuid"].trim()
          : null;
    if (explicitId !== null) {
      if (seenIds.has(explicitId)) {
        throw new DocumentValidationError(
          `replace_scene: duplicate object id "${explicitId}"`,
          { failedIndex, details: { code: "duplicate_id", id: explicitId } }
        );
      }
      seenIds.add(explicitId);
    }
    const kind = isString(entry["kind"])
      ? entry["kind"].trim()
      : isString(entry["type"])
        ? entry["type"].trim()
        : "";
    const objName = isString(entry["name"]) ? entry["name"] : kind || "object";
    const position = optionalVec3Field(entry, "position");
    const rotation = optionalVec3Field(entry, "rotation");
    const scale = optionalVec3Field(entry, "scale");

    let createdId: string;
    if (PRIMITIVE_KIND_SET.has(kind)) {
      const addOp: Record<string, unknown> = {
        op: "add_object",
        kind,
        ...(isString(entry["name"]) && { name: entry["name"] }),
        ...(position !== undefined && { position })
      };
      const figureMeta = isRecord(entry["figure"]) ? entry["figure"] : null;
      if (kind === "figure") {
        for (const field of ["body", "pose", "height", "color", "entityId", "label"]) {
          const val = entry[field] ?? figureMeta?.[field];
          if (val !== undefined) {
            addOp[field] = val;
          }
        }
      }
      const cameraMeta = isRecord(entry["camera"]) ? entry["camera"] : null;
      if (kind === "camera") {
        for (const field of ["fovDeg", "aspectRatio", "znear", "zfar", "lookAt"]) {
          const val = entry[field] ?? cameraMeta?.[field];
          if (val !== undefined) {
            addOp[field] = val;
          }
        }
      }
      const parsed = parseOperation(normalizeOpForModel3dPackage(addOp));
      const result = applyOperation(replacement, parsed, { models });
      if (!result.object) {
        throw new DocumentValidationError(
          `replace_scene: failed creating object "${objName}"`,
          { failedIndex }
        );
      }
      createdId =
        explicitId !== null
          ? replaceNodeIdInGltf(
              replacement.json,
              result.object.uuid,
              explicitId,
              failedIndex
            )
          : result.object.uuid;

      if (rotation || scale) {
        setTransform(replacement.json, createdId, {
          ...(rotation !== undefined && { rotation }),
          ...(scale !== undefined && { scale })
        });
      }
      const materialColor = isString(entry["color"])
        ? entry["color"].trim()
        : isString(entry["materialColor"])
          ? entry["materialColor"].trim()
          : "";
      if (kind !== "figure" && materialColor.length > 0) {
        setMaterialColor(replacement.json, createdId, materialColor);
      }
      if (entry["visible"] === false) {
        setVisibility(replacement.json, createdId, false);
      }
      if (kind === "figure" && figureMeta) {
        const hasPose =
          figureMeta["bones"] !== undefined ||
          figureMeta["lookAt"] !== undefined ||
          figureMeta["aim"] !== undefined;
        if (hasPose) {
          const poseOp = parseOperation({
            op: "pose_figure",
            target: createdId,
            ...(figureMeta["bones"] !== undefined && { bones: figureMeta["bones"] }),
            ...(figureMeta["lookAt"] !== undefined && { lookAt: figureMeta["lookAt"] }),
            ...(figureMeta["aim"] !== undefined && { aim: figureMeta["aim"] })
          });
          applyOperation(replacement, poseOp, { models });
        }
        if (Array.isArray(figureMeta["keyframes"])) {
          for (const kf of figureMeta["keyframes"]) {
            if (!isRecord(kf)) {
              continue;
            }
            const keyOp = parseOperation({
              op: "key_figure_pose",
              target: createdId,
              ...kf
            });
            applyOperation(replacement, keyOp, { models });
          }
        }
      }
    } else if (kind === "model" && isString(entry["model"]) && entry["model"].trim().length > 0) {
      const addModelOp: Record<string, unknown> = {
        op: "add_model",
        model: entry["model"].trim(),
        ...(isString(entry["name"]) && { name: entry["name"] }),
        ...(position !== undefined && { position }),
        ...(typeof entry["height"] === "number" && { height: entry["height"] })
      };
      const parsed = parseOperation(addModelOp);
      const result = applyOperation(replacement, parsed, { models });
      if (!result.object) {
        throw new DocumentValidationError(
          `replace_scene: failed creating model object "${objName}"`,
          { failedIndex }
        );
      }
      createdId =
        explicitId !== null
          ? replaceNodeIdInGltf(
              replacement.json,
              result.object.uuid,
              explicitId,
              failedIndex
            )
          : result.object.uuid;
      if (rotation || scale) {
        setTransform(replacement.json, createdId, {
          ...(rotation !== undefined && { rotation }),
          ...(scale !== undefined && { scale })
        });
      }
      if (entry["visible"] === false) {
        setVisibility(replacement.json, createdId, false);
      }
    } else {
      throw new DocumentValidationError(
        `replace_scene: cannot faithfully serialize object "${objName}" of unsupported kind "${kind || "unknown"}" into GLB/glTF`,
        { failedIndex, details: { code: "unsupported_replace_scene" } }
      );
    }
  }

  const rawSelected = scene["selectedTarget"];
  if (rawSelected === undefined || rawSelected === null) {
    selectObject(replacement.json, null);
  } else if (isString(rawSelected) && rawSelected.trim().length > 0) {
    selectObject(replacement.json, rawSelected.trim());
  } else {
    throw new DocumentValidationError(
      "replace_scene.scene.selectedTarget must be a non-empty string or null",
      { failedIndex }
    );
  }

  file.json = replacement.json;
  file.format = replacement.format;
}

async function applyModel3dOpsToGlb(args: {
  readonly backend: DocumentBackend;
  readonly method: "applyOp" | "applyBatch";
  readonly userId: string;
  readonly id: string;
  readonly ops: readonly Record<string, unknown>[];
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly idSeed?: string;
  readonly label?: string;
  readonly groupId?: string;
  readonly editingInstance?: string;
  readonly scope?: ApplyDocumentOpRequest["scope"];
}): Promise<DocumentMutationOutcome | null> {
  if (args.ops.length === 0) {
    return null;
  }

  const effectiveSeed = args.idSeed ?? args.mutationId;
  const requestHash = computeModel3dOpRequestHash({
    method: args.method,
    id: args.id,
    ops: args.ops,
    idSeed: effectiveSeed,
    label: args.label,
    groupId: args.groupId
  });

  // Check cached op-level idempotency BEFORE reading/transforming the GLB so
  // retrying a committed non-repeatable op (e.g. rename_object A -> B) replays
  // cleanly without touching disk or failing against the already-mutated file.
  const cachedReplay = await lookupCachedModel3dReplay({
    backend: args.backend,
    userId: args.userId,
    id: args.id,
    mutationId: args.mutationId,
    requestHash,
    scope: args.scope
  });
  if (cachedReplay !== null) {
    return cachedReplay;
  }

  const priorBytes = await readModel3dAssetBytes(args.userId, args.id);
  if (!priorBytes || priorBytes.byteLength === 0) {
    return null;
  }
  let file: Model3DFile;
  try {
    file = parseModel3D(priorBytes);
  } catch (error) {
    if (error instanceof Model3DParseError) {
      return null;
    }
    return null;
  }

  // Check persistent backend replay (e.g. across process restarts) BEFORE
  // mutating `file` so retried non-repeatable ops still replay with idMap.
  const persistedReplay = await lookupPersistedModel3dReplay({
    backend: args.backend,
    userId: args.userId,
    id: args.id,
    expectedRevision: args.expectedRevision,
    mutationId: args.mutationId,
    requestHash,
    scope: args.scope
  });
  if (persistedReplay !== null) {
    return persistedReplay;
  }

  const beforeScene = buildModel3dSceneFromGltf(file.json);
  const models = new Map<string, Model3DFile>();
  for (const { ref, failedIndex } of collectReferencedModelRefs(args.ops)) {
    const sourceBytes = await readModel3dAssetBytes(
      args.userId,
      extractAssetIdFromModelRef(ref)
    );
    if (!sourceBytes) {
      throw new DocumentValidationError(
        `add_model: referenced 3D model "${ref}" could not be read`,
        { failedIndex }
      );
    }
    try {
      models.set(ref, parseModel3D(sourceBytes));
    } catch (error) {
      throw new DocumentValidationError(
        `add_model: referenced 3D model "${ref}" is not valid glTF/GLB: ${error instanceof Error ? error.message : String(error)}`,
        { failedIndex }
      );
    }
  }

  let lastCreatedObjectId: string | undefined;

  for (const [index, rawOp] of args.ops.entries()) {
    try {
      if (rawOp["op"] === "replace_scene") {
        applyReplaceSceneToModel3dFile(file, rawOp, models, index);
        continue;
      }

      let desiredId: string | undefined;
      if (rawOp["op"] === "add_object" || rawOp["op"] === "add_model") {
        const explicitId =
          isString(rawOp["id"]) && rawOp["id"].trim().length > 0
            ? rawOp["id"].trim()
            : null;
        desiredId =
          explicitId ?? deriveDeterministicDocumentId(effectiveSeed, index, 0);
        if (hasObjectIdInGltf(file.json, desiredId)) {
          throw new DocumentValidationError(
            `Object already exists: ${desiredId}`,
            {
              failedIndex: index,
              details: { code: "duplicate_id", id: desiredId }
            }
          );
        }
      }

      const parsed = parseOperation(normalizeOpForModel3dPackage(rawOp));
      const result = applyOperation(file, parsed, { models });
      if (
        (rawOp["op"] === "add_object" || rawOp["op"] === "add_model") &&
        result.object &&
        desiredId !== undefined
      ) {
        const finalId = replaceNodeIdInGltf(
          file.json,
          result.object.uuid,
          desiredId,
          index
        );
        lastCreatedObjectId = finalId;

        if (rawOp["op"] === "add_object") {
          const rotation = optionalVec3Field(rawOp, "rotation");
          const scale = optionalVec3Field(rawOp, "scale");
          if (rotation || scale) {
            setTransform(file.json, finalId, {
              ...(rotation !== undefined && { rotation }),
              ...(scale !== undefined && { scale })
            });
          }
          if (
            rawOp["kind"] !== "figure" &&
            isString(rawOp["color"]) &&
            rawOp["color"].trim().length > 0
          ) {
            setMaterialColor(file.json, finalId, rawOp["color"].trim());
          }
          if (rawOp["visible"] === false) {
            setVisibility(file.json, finalId, false);
          }
        }
      }
    } catch (error) {
      if (error instanceof Model3DOperationError) {
        throw new DocumentValidationError(error.message, {
          failedIndex: index
        });
      }
      throw error;
    }
  }

  const afterScene = buildModel3dSceneFromGltf(file.json);
  const nextBytes = serializeModel3D(file);
  const priorHash = sha256HexBytes(priorBytes);
  const nextHash = sha256HexBytes(nextBytes);
  const createdIdMap =
    lastCreatedObjectId !== undefined ? { object: lastCreatedObjectId } : undefined;
  const delta = computeModel3dSceneDelta(beforeScene, afterScene, nextHash, {
    requestHash,
    idMap: createdIdMap
  });

  const outcome = await args.backend.commitPatch({
    userId: args.userId,
    kind: "model3d",
    id: args.id,
    expectedRevision: args.expectedRevision,
    mutationId: args.mutationId,
    payloadFormat: "snapshot_ref",
    forwardPayload: nextHash,
    inversePayload: priorHash,
    fileBytes: nextBytes,
    nextDocumentJson: JSON.stringify({ scene: afterScene }),
    delta,
    ...(args.label !== undefined && { label: args.label }),
    ...(args.groupId !== undefined && { groupId: args.groupId }),
    ...(args.editingInstance !== undefined && {
      editingInstance: args.editingInstance
    }),
    ...(args.scope !== undefined && { scope: args.scope })
  });

  const finalOutcome: DocumentMutationOutcome =
    createdIdMap !== undefined
      ? {
          ...outcome,
          idMap: {
            ...(outcome.idMap ?? {}),
            ...createdIdMap
          }
        }
      : outcome;

  recordModel3dReplay(
    args.backend,
    args.userId,
    args.id,
    finalOutcome.id,
    args.mutationId,
    { requestHash, outcome: finalOutcome }
  );
  return finalOutcome;
}

/**
 * Apply one live operation, routing real `.glb`/`.gltf` `model3d` assets
 * through `@nodetool-ai/model3d` + `commitPatch(snapshot_ref)` so `.glb` bytes
 * and `assets.metadata.scene` stay atomically synchronized.
 */
export async function applyLiveDocumentOp(
  backend: DocumentBackend,
  req: ApplyDocumentOpRequest
): Promise<DocumentMutationOutcome> {
  if (req.kind === "model3d" && isRecord(req.op)) {
    const synced = await applyModel3dOpsToGlb({
      backend,
      method: "applyOp",
      userId: req.userId,
      id: req.id,
      ops: [req.op],
      expectedRevision: req.expectedRevision,
      mutationId: req.mutationId,
      idSeed: req.idSeed,
      label: req.label,
      groupId: req.groupId,
      editingInstance: req.editingInstance,
      scope: req.scope
    });
    if (synced !== null) {
      return synced;
    }
  }
  return backend.applyOp(req);
}

/**
 * Apply a live operation batch, routing real `.glb`/`.gltf` `model3d` assets
 * through `@nodetool-ai/model3d` + `commitPatch(snapshot_ref)`.
 */
export async function applyLiveDocumentBatch(
  backend: DocumentBackend,
  req: ApplyDocumentBatchRequest
): Promise<DocumentMutationOutcome> {
  if (req.kind === "model3d" && req.ops.every((op) => isRecord(op))) {
    const synced = await applyModel3dOpsToGlb({
      backend,
      method: "applyBatch",
      userId: req.userId,
      id: req.id,
      ops: req.ops as readonly Record<string, unknown>[],
      expectedRevision: req.expectedRevision,
      mutationId: req.mutationId,
      idSeed: req.idSeed,
      label: req.label,
      groupId: req.groupId,
      editingInstance: req.editingInstance,
      scope: req.scope
    });
    if (synced !== null) {
      return synced;
    }
  }
  return backend.applyBatch(req);
}

/**
 * Read a live document snapshot, hydrating `model3d` `.glb`/`.gltf` scene
 * metadata from the authoritative file on disk when present.
 *
 * Verifies the backing file's SHA-256 against `document.content_hash` when
 * present and retries the complete snapshot read if a concurrent commit changed
 * the asset between the metadata read and file read.
 */
export async function getLiveDocumentSnapshot<TDoc = unknown>(
  backend: DocumentBackend,
  req: Parameters<DocumentBackend["getSnapshot"]>[0]
): Promise<DocumentSnapshotResult<TDoc>> {
  if (req.kind !== "model3d") {
    return backend.getSnapshot<TDoc>(req);
  }

  let previousRevision: number | null = null;
  let sawRevisionAdvance = false;
  let lastSnapshot: DocumentSnapshotResult<TDoc> | null = null;

  for (let attempt = 0; attempt < MAX_MODEL3D_SNAPSHOT_HYDRATE_RETRIES; attempt += 1) {
    const snapshot = await backend.getSnapshot<TDoc>(req);
    lastSnapshot = snapshot;
    if (previousRevision !== null && snapshot.revision !== previousRevision) {
      sawRevisionAdvance = true;
    }
    previousRevision = snapshot.revision;

    if (snapshot.kind !== "model3d" || !isRecord(snapshot.document)) {
      return snapshot;
    }
    const bytes = await readModel3dAssetBytes(req.userId, snapshot.id);
    if (!bytes) {
      return snapshot;
    }
    const expectedHash = extractSnapshotContentHash(snapshot.document);
    if (expectedHash !== null && sha256HexBytes(bytes) !== expectedHash) {
      if (attempt + 1 < MAX_MODEL3D_SNAPSHOT_HYDRATE_RETRIES) {
        continue;
      }
      if (sawRevisionAdvance) {
        throw new DocumentConflictError(
          "revision_conflict",
          `Model3d document "${snapshot.id}" changed concurrently during snapshot hydration`,
          {
            currentRevision: snapshot.revision,
            currentUpdatedAt: snapshot.updatedAt
          }
        );
      }
      return snapshot;
    }

    const scene = extractModel3dSceneFromBytes(bytes);
    if (!scene) {
      return snapshot;
    }
    return {
      ...snapshot,
      document: {
        ...snapshot.document,
        scene
      } as TDoc
    };
  }

  return lastSnapshot!;
}
