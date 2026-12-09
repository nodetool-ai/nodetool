/**
 * Asset reads of the direct generation handlers, on the store port: the
 * entity mentions a prompt expands, the source and mask of an edit, and the
 * reference images and videos a request names. Every read is scoped to one
 * user, and the errors name the asset the way the caller sent it.
 */
import { rasterizeSvgInput } from "@nodetool-ai/runtime/generation";

import { isRecord } from "./wire-values.js";
import type {
  AssetInfoEntry,
  NamedReferenceImage,
  ProcessingContextModelInterfaces,
  PromptAssetRef
} from "@nodetool-ai/runtime";

/** One owned asset and its bytes, as `readAssetBytes` answers. */
export type AssetBytesEntry = NonNullable<
  Awaited<
    ReturnType<NonNullable<ProcessingContextModelInterfaces["readAssetBytes"]>>
  >
>;

/** The port methods the reads here call. */
export type AssetReadStore = Pick<
  ProcessingContextModelInterfaces,
  "getAssetInfo" | "readAssetBytes"
>;

function infoReader(
  store: AssetReadStore
): NonNullable<AssetReadStore["getAssetInfo"]> {
  if (!store.getAssetInfo) {
    throw new Error("The store cannot read asset info");
  }
  return store.getAssetInfo;
}

function bytesReader(
  store: AssetReadStore
): NonNullable<AssetReadStore["readAssetBytes"]> {
  if (!store.readAssetBytes) {
    throw new Error("The store cannot read asset bytes");
  }
  return store.readAssetBytes;
}

/** One owned asset's identity and metadata, or null. */
export async function findAssetInfo(
  store: AssetReadStore,
  userId: string,
  assetId: string
): Promise<AssetInfoEntry | null> {
  return infoReader(store)({ userId, assetId });
}

/**
 * Entity-mention resolver over the store, scoped to one user. Backs
 * `expandEntitiesForGeneration` on every direct-generation surface.
 */
export function entityRefResolver(
  store: AssetReadStore,
  userId: string
): {
  getAssetInfo: (assetId: string) => Promise<{
    id: string;
    content_type: string;
    name: string;
    metadata: Record<string, unknown> | null;
  } | null>;
} {
  return {
    getAssetInfo: async (assetId) => {
      const asset = await findAssetInfo(store, userId, assetId);
      if (!asset) return null;
      return {
        id: asset.id,
        content_type: asset.content_type,
        name: asset.name,
        metadata: asset.metadata ?? null
      };
    }
  };
}

/**
 * An asset's bytes as a generation model reads them. Image and video models
 * take raster frames only, so an SVG image is rendered to PNG first. Every
 * other asset, video and audio included, passes through unchanged.
 */
export async function generationImageBytes(
  bytes: Uint8Array,
  contentType: string
): Promise<Uint8Array> {
  return contentType.startsWith("image/") ? rasterizeSvgInput(bytes) : bytes;
}

/** The MIME type an image asset reaches a provider as, after {@link generationImageBytes}. */
export function generationImageMime(contentType: string): string {
  return contentType === "image/svg+xml" ? "image/png" : contentType;
}

/** One asset to read, and the word its errors name it with. */
export interface OwnedAssetRead {
  id: string;
  /** "Source", "Mask", "Audio", "Music context" and so on. */
  role: string;
}

/**
 * Read owned assets whole, in parallel. A failure names the first asset that
 * is missing, in the order given, before the first one that has no bytes.
 */
export async function readOwnedAssets(
  store: AssetReadStore,
  userId: string,
  reads: readonly OwnedAssetRead[]
): Promise<AssetBytesEntry[]> {
  const readBytes = bytesReader(store);
  const entries = await Promise.all(
    reads.map((read) => readBytes({ userId, id: read.id }))
  );
  if (entries.every((entry) => entry !== null)) {
    return entries as AssetBytesEntry[];
  }
  // Only a failed read pays for the second lookup that tells a missing asset
  // from one with no bytes.
  const infos = await Promise.all(
    reads.map((read, index) =>
      entries[index] === null
        ? findAssetInfo(store, userId, read.id)
        : Promise.resolve(entries[index]?.asset ?? null)
    )
  );
  const missing = reads.findIndex((_read, index) => infos[index] === null);
  if (missing >= 0) {
    throw new Error(`${reads[missing].role} asset not found: ${reads[missing].id}`);
  }
  const empty = reads.findIndex((_read, index) => entries[index] === null);
  throw new Error(`${reads[empty].role} asset bytes not found: ${reads[empty].id}`);
}

/** Read one owned asset whole, with the errors of {@link readOwnedAssets}. */
export async function readOwnedAsset(
  store: AssetReadStore,
  userId: string,
  read: OwnedAssetRead
): Promise<AssetBytesEntry> {
  const [entry] = await readOwnedAssets(store, userId, [read]);
  return entry;
}

/**
 * Read one owned asset's bytes as a generation model takes them, with the
 * descriptive errors the generation paths surface verbatim to callers.
 */
export async function retrieveSourceAssetBytes(
  store: AssetReadStore,
  userId: string,
  assetId: string
): Promise<Uint8Array> {
  const { asset, bytes } = await readOwnedAsset(store, userId, {
    id: assetId,
    role: "Source"
  });
  return generationImageBytes(bytes, asset.content_type);
}

/**
 * Resolve entity-derived reference images to provider input bytes. A ref
 * whose asset is gone (or reads back empty) contributes nothing — the same
 * drop rule as an unresolvable mention.
 */
export async function resolveEntityReferenceImages(
  store: AssetReadStore,
  userId: string,
  refs: PromptAssetRef[]
): Promise<Uint8Array[]> {
  const readBytes = bytesReader(store);
  const out: Uint8Array[] = [];
  for (const ref of refs) {
    const bare = ref.uri.slice("asset://".length);
    const assetId = bare.slice(0, bare.lastIndexOf("."));
    if (!assetId) continue;
    const entry = await readBytes({ userId, id: assetId });
    if (!entry || entry.bytes.length === 0) continue;
    out.push(await generationImageBytes(entry.bytes, entry.asset.content_type));
  }
  return out;
}

/**
 * Resolve entity reference images with their entity names. An image that can
 * no longer be read drops, together with its name.
 */
export async function resolveNamedEntityReferences(
  store: AssetReadStore,
  userId: string,
  refs: PromptAssetRef[],
  names: readonly string[]
): Promise<NamedReferenceImage[]> {
  const out: NamedReferenceImage[] = [];
  for (const [index, ref] of refs.entries()) {
    const [image] = await resolveEntityReferenceImages(store, userId, [ref]);
    if (image) {
      out.push({ name: names[index] ?? "", image });
    }
  }
  return out;
}

/** The asset id of one reference object, `{ asset_id }` or `{ uri: "asset://…" }`. */
export function referenceAssetId(ref: unknown, kind: "image" | "video"): string {
  if (!isRecord(ref) || (ref.type !== undefined && ref.type !== kind)) {
    throw new Error(`Expected reference ${kind} objects`);
  }
  const assetId =
    typeof ref.asset_id === "string" && ref.asset_id.length > 0
      ? ref.asset_id
      : typeof ref.uri === "string" && ref.uri.startsWith("asset://")
        ? ref.uri.slice("asset://".length).split(".")[0]
        : "";
  if (!assetId) {
    throw new Error(`Reference ${kind} is missing an asset id`);
  }
  return assetId;
}

/**
 * Read the reference images or videos a request names. The kind is checked
 * before the bytes are read, so a wrong kind costs no download.
 */
export async function resolveReferenceAssets(
  store: AssetReadStore,
  userId: string,
  refs: readonly unknown[],
  kind: "image" | "video"
): Promise<Uint8Array[]> {
  const readBytes = bytesReader(store);
  const resolved: Uint8Array[] = [];
  for (const ref of refs) {
    const assetId = referenceAssetId(ref, kind);
    const asset = await findAssetInfo(store, userId, assetId);
    if (!asset) {
      throw new Error(`Reference ${kind} asset ${assetId} was not found`);
    }
    if (!asset.content_type.startsWith(`${kind}/`)) {
      throw new Error(
        `Reference ${kind} asset ${assetId} is not ${kind === "image" ? "an image" : "a video"}`
      );
    }
    const entry = await readBytes({ userId, id: asset.id });
    if (!entry || entry.bytes.length === 0) {
      throw new Error(`Reference ${kind} asset ${assetId} is empty`);
    }
    resolved.push(await generationImageBytes(entry.bytes, asset.content_type));
  }
  return resolved;
}
