/**
 * Bidirectional `.glb`/`.gltf` <-> `assets.metadata.scene` sync for live
 * `model3d` documents (F3).
 *
 * - Web `Model3DSurface` saves `.glb` bytes via `trpc.assets.update`; merging
 *   `extractModel3dSceneFromBytes(bytes)` keeps `assets.metadata.scene` in sync
 *   atomically in the same write.
 * - `document_get_snapshot("model3d", id)` hydrates `document.scene` from the
 *   authoritative `.glb`/`.gltf` file on disk so external writers (Web editor,
 *   `edit_model3d`, CLI `Asset.save()`) are immediately visible to MCP/agents.
 * - `document_apply_op` / `document_apply_batch` on a real `.glb`/`.gltf` asset
 *   applies the operation through `@nodetool-ai/model3d`, serializes the
 *   updated `.glb`/`.gltf`, and commits atomically via `commitPatch` with
 *   `payloadFormat: "snapshot_ref"`, updating the `.glb` bytes,
 *   `assets.metadata.scene`, `content_hash`, `size`, `revision`, `updated_at`,
 *   undo blobs, and the live WebSocket broadcast in one commit.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  hasAssetBackendResolver,
  resolveAssetBackend
} from "@nodetool-ai/asset-services/backend";
import {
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
  applyOperation,
  listScene,
  parseModel3D,
  parseOperation,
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

function sha256HexBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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

/**
 * Hydrate a `model3d` snapshot's `document.scene` from the live `.glb`/`.gltf`
 * bytes on disk so external writers (Web editor, CLI, `edit_model3d`) and
 * `snapshot_ref` undo/redo are immediately reflected in `document_get_snapshot`.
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

function replaceNodeIdInGltf(
  json: GltfJson,
  previousId: string,
  nextId: string
): string {
  if (previousId === nextId || !Array.isArray(json.nodes)) {
    return previousId;
  }
  const duplicate = json.nodes.some(
    (node) => isRecord(node.extras) && node.extras[GLTF_ID_KEY] === nextId
  );
  if (duplicate) {
    return previousId;
  }
  const targetNode = json.nodes.find(
    (node) => isRecord(node.extras) && node.extras[GLTF_ID_KEY] === previousId
  );
  if (!targetNode) {
    return previousId;
  }
  targetNode.extras = isRecord(targetNode.extras) ? targetNode.extras : {};
  targetNode.extras[GLTF_ID_KEY] = nextId;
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
  blobSha256: string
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
  return delta;
}

function extractAssetIdFromModelRef(ref: string): string {
  const trimmed = ref.trim();
  const stripped = trimmed.startsWith("asset://")
    ? trimmed.slice("asset://".length)
    : trimmed;
  return stripped.replace(/\.(glb|gltf)$/i, "");
}

async function applyModel3dOpsToGlb(args: {
  readonly backend: DocumentBackend;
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
  if (
    args.ops.length === 0 ||
    args.ops.some((entry) => entry["op"] === "replace_scene")
  ) {
    return null;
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

  const beforeScene = buildModel3dSceneFromGltf(file.json);
  const models = new Map<string, Model3DFile>();
  for (const [index, entry] of args.ops.entries()) {
    if (entry["op"] !== "add_model" || !isString(entry["model"])) {
      continue;
    }
    const ref = entry["model"].trim();
    if (!ref || models.has(ref)) {
      continue;
    }
    const sourceBytes = await readModel3dAssetBytes(
      args.userId,
      extractAssetIdFromModelRef(ref)
    );
    if (!sourceBytes) {
      throw new DocumentValidationError(
        `add_model: referenced 3D model "${ref}" could not be read`,
        { failedIndex: index }
      );
    }
    try {
      models.set(ref, parseModel3D(sourceBytes));
    } catch (error) {
      throw new DocumentValidationError(
        `add_model: referenced 3D model "${ref}" is not valid glTF/GLB: ${error instanceof Error ? error.message : String(error)}`,
        { failedIndex: index }
      );
    }
  }

  const effectiveSeed = args.idSeed ?? args.mutationId;
  let lastCreatedObjectId: string | undefined;

  for (const [index, rawOp] of args.ops.entries()) {
    try {
      const parsed = parseOperation(normalizeOpForModel3dPackage(rawOp));
      const result = applyOperation(file, parsed, { models });
      if (
        (rawOp["op"] === "add_object" || rawOp["op"] === "add_model") &&
        result.object
      ) {
        const explicitId =
          isString(rawOp["id"]) && rawOp["id"].trim().length > 0
            ? rawOp["id"].trim()
            : null;
        const desiredId =
          explicitId ?? deriveDeterministicDocumentId(effectiveSeed, index, 0);
        const finalId = replaceNodeIdInGltf(
          file.json,
          result.object.uuid,
          desiredId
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
  const delta = computeModel3dSceneDelta(beforeScene, afterScene, nextHash);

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

  if (lastCreatedObjectId !== undefined) {
    return {
      ...outcome,
      idMap: {
        ...(outcome.idMap ?? {}),
        object: lastCreatedObjectId
      }
    };
  }
  return outcome;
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
 */
export async function getLiveDocumentSnapshot<TDoc = unknown>(
  backend: DocumentBackend,
  req: Parameters<DocumentBackend["getSnapshot"]>[0]
): Promise<DocumentSnapshotResult<TDoc>> {
  const snapshot = await backend.getSnapshot<TDoc>(req);
  if (req.kind === "model3d") {
    return hydrateModel3dSnapshot(snapshot, req.userId);
  }
  return snapshot;
}
