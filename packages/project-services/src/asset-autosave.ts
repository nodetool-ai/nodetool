import {
  generationsForNode,
  linkGenerationAssets
} from "@nodetool-ai/execution";
import { createLogger } from "@nodetool-ai/config";
import {
  CLOUD_PROFILE_ENV,
  NODE_ENV_VAR,
  buildAssetGenerationMetadata,
  isCloudProfileActive,
  isRawRgbaImage
} from "@nodetool-ai/protocol";
import { encodeRawRgbaToPng, fetchExternalMedia } from "@nodetool-ai/runtime";
import { getAssetFileName } from "@nodetool-ai/asset-services/asset-paths";
import {
  WorkspaceAssetBackend,
  hasAssetBackendResolver,
  resolveAssetBackend,
  withAssetMediaHooks,
  type AssetBackend
} from "@nodetool-ai/asset-services/backend";
import {
  isNonEmptyString,
  isObjectLike,
  isRecord,
  isString
} from "@nodetool-ai/protocol";

const log = createLogger("nodetool.websocket.runner");

let fallbackAutoSaveBackend: AssetBackend | null = null;
function assetBackendForAutoSave(userId: string): AssetBackend {
  if (hasAssetBackendResolver()) {
    return resolveAssetBackend(userId);
  }
  fallbackAutoSaveBackend ??= withAssetMediaHooks(new WorkspaceAssetBackend());
  return fallbackAutoSaveBackend;
}

// ---------------------------------------------------------------------------
// Auto-save assets — persists generated media as Asset records
// ---------------------------------------------------------------------------

const ASSET_MEDIA_TYPES = new Set(["image", "audio", "video"]);

/** Byte cap for inline-preview text stored in a text generation's asset metadata. */
const TEXT_GENERATION_PREVIEW_CAP = 200_000;

/**
 * The model property a generative node ran with, as the actor forwards it:
 * `{type: "image_model", id, name, provider}`. Which key holds it varies by
 * node, so the first model-shaped property wins.
 */
function modelProperty(
  properties: Record<string, unknown> | undefined
): { id?: unknown; name?: unknown; provider?: unknown } | null {
  for (const value of Object.values(properties ?? {})) {
    if (!isRecord(value)) continue;
    if (isString(value.type) && value.type.endsWith("_model") && isString(value.id)) {
      return value;
    }
  }
  return null;
}

/**
 * Lift the prompt and the generation settings out of a generation's input
 * properties into asset metadata, so the asset says what produced it and can
 * seed a variant later. Returns `{}` when nothing worth keeping is present.
 */
function generationMetadata(
  properties: Record<string, unknown> | undefined,
  nodeType: string | undefined
) {
  const model = modelProperty(properties);
  return buildAssetGenerationMetadata({
    prompt: properties?.prompt,
    provider: model?.provider,
    model: model?.id,
    modelName: model?.name,
    nodeType,
    params: properties ?? null
  });
}

/**
 * Resolve a node's primary output name when it is a text/str type, so its value
 * can be persisted as a text generation. Mirrors the frontend's
 * `getPrimaryOutput` (honor `primary_output`, else first output). Returns
 * undefined for non-text primaries (media, structured data, …).
 */
export function primaryTextOutputName(
  meta:
    | {
        outputs?: Array<{ name: string; type?: { type?: string } }>;
        primary_output?: string;
      }
    | undefined
): string | undefined {
  const outputs = meta?.outputs ?? [];
  if (outputs.length === 0) return undefined;
  const named = meta?.primary_output;
  const primary =
    (named && outputs.find((o) => o.name === named)) || outputs[0];
  const t = primary?.type?.type;
  return t === "str" || t === "text" ? primary.name : undefined;
}

const ASSET_TYPE_MIME: Record<string, string> = {
  image: "image/png",
  audio: "audio/wav",
  video: "video/mp4"
};

function isAssetLikeValue(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    isString(v.type) &&
    ASSET_MEDIA_TYPES.has(v.type as string) &&
    ("data" in v || "uri" in v)
  );
}

/**
 * A chunk whose content is the native in-process `Float32Array` sample
 * payload (see protocol `Chunk.content`). Must be encoded before crossing
 * the websocket: msgpack/JSON would mangle the typed array.
 */
function isNativeAudioChunk(
  value: unknown
): value is Record<string, unknown> & { content: Float32Array } {
  if (!isObjectLike(value)) return false;
  const v = value as Record<string, unknown>;
  return v.type === "chunk" && v.content instanceof Float32Array;
}

/** Encode a native audio chunk's samples to base64 f32le for the wire. */
function encodeAudioChunkForWire(
  chunk: Record<string, unknown> & { content: Float32Array }
) {
  const samples = chunk.content;
  const bytes = Buffer.from(
    samples.buffer,
    samples.byteOffset,
    samples.byteLength
  );
  return {
    ...chunk,
    content: bytes.toString("base64"),
    content_metadata: {
      ...(chunk.content_metadata as Record<string, unknown> | undefined),
      encoding: "f32le"
    }
  };
}

/**
 * Replace native-Float32Array chunk payloads in an outgoing message with
 * their base64 wire form. Chunks appear as the message itself (chat
 * streaming), as `value` (output_update), or as `result`/array elements
 * (node_update); nested generic walks are deliberately avoided — this runs
 * per message on the hot streaming path.
 */
export function encodeNativeAudioChunks(
  message: Record<string, unknown>
): Record<string, unknown> {
  if (isNativeAudioChunk(message)) return encodeAudioChunkForWire(message);
  let out = message;
  for (const key of ["value", "result", "chunk"]) {
    const v = out[key];
    if (isNativeAudioChunk(v)) {
      out = { ...out, [key]: encodeAudioChunkForWire(v) };
    } else if (Array.isArray(v) && v.some(isNativeAudioChunk)) {
      out = {
        ...out,
        [key]: v.map((item) =>
          isNativeAudioChunk(item) ? encodeAudioChunkForWire(item) : item
        )
      };
    }
  }
  return out;
}

function decodeAssetBytes(data: unknown): Uint8Array | null {
  if (data === null || data === undefined) return null;
  if (data instanceof Uint8Array) return data;
  if (Buffer.isBuffer(data)) return new Uint8Array(data);
  if (Array.isArray(data) && data.every((v) => Number.isInteger(v))) {
    return new Uint8Array(data as number[]);
  }
  if (isString(data)) {
    return Uint8Array.from(Buffer.from(data, "base64"));
  }
  return null;
}

/** Parse a `data:` URI into its mime type and decoded bytes. */
function parseImageDataUri(
  uri: string
): { bytes: Uint8Array; mimeType: string } | null {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(uri);
  if (!match) return null;
  const mimeType = match[1] || "image/png";
  const payload = match[3] ?? "";
  const bytes = match[2]
    ? Uint8Array.from(Buffer.from(payload, "base64"))
    : new TextEncoder().encode(decodeURIComponent(payload));
  return { bytes, mimeType };
}

/**
 * Pull image bytes (+mime) out of an embedded image payload — `{ data, mimeType }`
 * or `{ uri }` — so it can be materialized into a temp asset. A non-data
 * remote/storage URI is surfaced as a passthrough handle (view_image fetches it).
 */
export function extractEmbeddedImage(source: {
  data?: unknown;
  uri?: unknown;
  mimeType?: unknown;
}): { bytes: Uint8Array; mimeType: string } | { uri: string } | null {
  const declaredMime = isString(source.mimeType) ? source.mimeType : undefined;
  const data = isString(source.data) ? source.data : undefined;
  const uri = isString(source.uri) ? source.uri : undefined;

  if (data) {
    if (data.startsWith("data:")) {
      const parsed = parseImageDataUri(data);
      if (parsed) {
        return {
          bytes: parsed.bytes,
          mimeType: declaredMime ?? parsed.mimeType
        };
      }
    } else {
      const bytes = decodeAssetBytes(data);
      if (bytes) return { bytes, mimeType: declaredMime ?? "image/png" };
    }
  }
  if (uri) {
    if (uri.startsWith("data:")) {
      const parsed = parseImageDataUri(uri);
      if (parsed) {
        return {
          bytes: parsed.bytes,
          mimeType: declaredMime ?? parsed.mimeType
        };
      }
    } else {
      return { uri };
    }
  }
  return null;
}

async function readBytesFromUri(uri: string): Promise<Uint8Array | null> {
  if (!uri) return null;
  try {
    if (uri.startsWith("file://")) {
      if (
        typeof process !== "undefined" &&
        isCloudProfileActive(
          process.env[CLOUD_PROFILE_ENV],
          process.env[NODE_ENV_VAR]
        )
      ) {
        log.warn("readBytesFromUri refused file:// URI under cloud profile", {
          uri
        });
        return null;
      }
      const { readFile } = await import("node:fs/promises");
      const { fileURLToPath } = await import("node:url");
      return new Uint8Array(await readFile(fileURLToPath(uri)));
    }
    if (uri.startsWith("data:")) {
      const commaIdx = uri.indexOf(",");
      if (commaIdx < 0) return null;
      return Uint8Array.from(Buffer.from(uri.slice(commaIdx + 1), "base64"));
    }
    if (uri.startsWith("http://") || uri.startsWith("https://")) {
      // The uri comes from a user-authored workflow's output, so it is fetched
      // under the media-ref egress policy — otherwise an auto-save node could
      // make the server read cloud-metadata / internal services. A refusal
      // throws; the catch below reports it and answers "no bytes".
      const resp = await fetchExternalMedia(uri);
      if (!resp.ok) return null;
      return new Uint8Array(await resp.arrayBuffer());
    }
  } catch (err) {
    // Failed to read bytes — non-fatal, but say which uri and why: a refused
    // URL and a dead host are different problems for whoever reads the log.
    log.warn("readBytesFromUri failed", {
      uri,
      error: err instanceof Error ? err.message : String(err)
    });
  }
  return null;
}

/**
 * The name an auto-saved output gets, which its file name is derived from:
 * the node's title when it has one, else `<kind>_<node id prefix>`. A node
 * without a title reports its type as its name.
 */
function outputAssetName(
  kind: string,
  opts: { nodeId: string; nodeName?: string; nodeType?: string }
): string {
  const title = opts.nodeName?.trim();
  return title && title !== opts.nodeType
    ? title
    : `${kind}_${opts.nodeId.slice(0, 8)}`;
}

/**
 * Recursively find asset-like values in a result object and persist each as
 * an Asset record plus one file in `Generated/` of the run's project folder.
 *
 * Mutates the result in-place: sets `asset_id` and updates `uri` to
 * `asset://{id}.{ext}`.
 */
export async function autoSaveAssets(
  result: Record<string, unknown>,
  opts: {
    userId: string;
    workflowId: string | null;
    /**
     * The run's project. Each saved output becomes a file in its folder. A
     * run with no project of its own saves into Personal.
     */
    projectId?: string | null;
    jobId: string;
    nodeId: string;
    /** The node's title. Names the saved files when it is not the node type. */
    nodeName?: string;
    /**
     * Name of the node's primary output when it is a text/str type. When set and
     * the result carries a non-empty string there, it is persisted as a
     * `text/plain` asset so text content-card nodes (Agent, Summarizer,
     * Classifier) get the same reload-surviving, browsable generation history as
     * media nodes.
     */
    textOutputName?: string;
    /**
     * The relay-stamped arrival `index` of the `generation_complete` event that
     * triggered this save (RFC Decision 8 `(job_id, node_id, index)` key).
     * Stamped onto each created asset's `metadata.generation_index` so a replay
     * can dedupe by the exact slot — independent of how many assets a single
     * event yields (a `list[image]` output, or media + text together, persists
     * several rows for ONE arrival index).
     */
    generationIndex?: number;
    /**
     * Input properties from the `generation_complete` event (the actor's
     * resolved declared/dynamic/edge inputs, filtered to scalars and model
     * refs). The prompt and the settings are persisted into each saved media
     * asset's metadata so the asset viewer can show what produced the
     * image/audio/video, and so the same settings can seed a variant.
     */
    properties?: Record<string, unknown>;
    /** Node type that produced the result, recorded alongside the settings. */
    nodeType?: string;
  }
): Promise<void> {
  // Prompt + settings lifted into each media asset's metadata: what produced
  // this, and what to re-run to get another one like it.
  const generationMeta = generationMetadata(opts.properties, opts.nodeType);
  const provenance = {
    workflow_id: opts.workflowId ?? null,
    node_id: opts.nodeId,
    job_id: opts.jobId
  };
  // Generations the seam opened for this node that no asset names yet: the
  // node returned an inline ref, so the link is made here, on save
  // (docs/media-generation-tracking-design.md § 8, S3).
  const generationIds = generationsForNode(opts.jobId, opts.nodeId);
  const savedAssetIds: string[] = [];
  // Each entry keeps the top-level output handle it was found under, so a node
  // with several media outputs (a video and its last frame, say) persists
  // assets that name which handle produced them. Without it, a reloaded
  // Preview wired to one handle cannot tell the node's saved assets apart and
  // shows whichever one its priority order happens to pick — for every handle.
  const queue: Array<{
    value: Record<string, unknown>;
    outputName: string | null;
  }> = [];

  // Collect all asset-like values from the result (may be nested)
  function collect(value: unknown, outputName: string | null): void {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item, outputName);
      return;
    }
    if (isAssetLikeValue(value)) {
      queue.push({ value, outputName });
      return;
    }
    if (isRecord(value)) {
      for (const v of Object.values(value as Record<string, unknown>)) {
        collect(v, outputName);
      }
    }
  }
  for (const [outputName, value] of Object.entries(result)) {
    collect(value, outputName);
  }

  // Whether this result carries media at all — used to gate the structured
  // (JSON) generation fallback below so a media node never also persists a
  // redundant JSON copy of its output dict (true even on replay, where the
  // media value already carries an asset_id and is skipped by the save loop).
  const hasMedia = queue.length > 0;

  for (const { value: assetValue, outputName } of queue) {
    // Skip if already saved
    if (assetValue.asset_id) continue;

    const assetType = String(assetValue.type);

    // Get bytes. Raw in-flight RGBA is encoded to PNG first so the stored
    // asset (and its thumbnail) is a real image.
    const isRaw = isRawRgbaImage(assetValue);
    let bytes: Uint8Array | null;
    if (isRaw) {
      bytes = await encodeRawRgbaToPng(
        assetValue.data as Uint8Array,
        assetValue.width as number,
        assetValue.height as number
      );
    } else {
      bytes = decodeAssetBytes(assetValue.data);
      if (!bytes && isString(assetValue.uri)) {
        bytes = await readBytesFromUri(assetValue.uri as string);
      }
    }
    if (!bytes) continue;

    // Determine mime/ext, preferring explicit content_type.
    const explicitMime = isRaw
      ? "image/png"
      : (assetValue.mime_type ?? assetValue.content_type);
    const contentType =
      isString(explicitMime) && explicitMime
        ? explicitMime
        : (ASSET_TYPE_MIME[assetType] ?? "application/octet-stream");

    const mediaMeta: Record<string, unknown> = { ...generationMeta };
    if (opts.generationIndex != null) {
      mediaMeta.generation_index = opts.generationIndex;
    }
    if (generationIds.length > 0) {
      mediaMeta.generation_ids = generationIds;
    }
    if (outputName) {
      mediaMeta.output_name = outputName;
    }

    try {
      const asset = await assetBackendForAutoSave(opts.userId).save({
        projectId: opts.projectId,
        userId: opts.userId,
        name: outputAssetName(assetType, opts),
        contentType,
        source: { kind: "bytes", bytes },
        provenance,
        metadata: mediaMeta
      });
      const fileName = getAssetFileName(asset.id, asset.content_type);
      savedAssetIds.push(asset.id);

      // Mutate the result value in-place. For raw assets, also drop the raw
      // pixels and fix the mime so later normalization treats it as the saved
      // PNG, not raw RGBA.
      assetValue.asset_id = asset.id;
      assetValue.uri = `asset://${fileName}`;
      if (isRaw) {
        const mutable = assetValue as Record<string, unknown>;
        mutable.data = undefined;
        mutable.mimeType = "image/png";
      }
    } catch (err) {
      log.warn("Auto-save asset failed", {
        nodeId: opts.nodeId,
        error: String(err)
      });
    }
  }

  // Persist the primary text output as a generation (a text/plain asset), so
  // text content-card nodes get the same reload-surviving, browsable generation
  // history as media nodes. The text is stored both as the asset bytes and
  if (generationIds.length > 0 && savedAssetIds.length > 0) {
    await linkGenerationAssets(generationIds, savedAssetIds);
  }

  // (capped) inline in metadata so the UI can preview it without a fetch.
  let savedText = false;
  const textKey = opts.textOutputName;
  if (textKey) {
    const textVal = result[textKey];
    if (isNonEmptyString(textVal)) {
      savedText = true;
      const bytes = new TextEncoder().encode(textVal);
      const previewText = new TextDecoder().decode(
        bytes.slice(0, TEXT_GENERATION_PREVIEW_CAP)
      );
      try {
        await assetBackendForAutoSave(opts.userId).save({
          projectId: opts.projectId,
          userId: opts.userId,
          name: outputAssetName("text", opts),
          contentType: "text/plain",
          source: { kind: "bytes", bytes },
          provenance,
          metadata:
            opts.generationIndex != null
              ? { text: previewText, generation_index: opts.generationIndex }
              : { text: previewText }
        });
      } catch (err) {
        log.warn("Auto-save text generation failed", {
          nodeId: opts.nodeId,
          error: String(err)
        });
      }
    }
  }

  // Structured (JSON) generation fallback. Nodes whose primary output is neither
  // media nor a plain string — the generator family (List/Data/Chart/SVG/
  // StructuredOutput), which emit lists, dicts, dataframes, chart configs, etc.
  // — persist their whole output dict as an `application/json` asset so they get
  // the same reload-surviving, browsable generation history as media/text nodes.
  // The full value lives in the asset bytes; a copy is stored inline in
  // `metadata.json` (when small enough) for fetch-free reload. Gated on
  // !hasMedia && !savedText so media/text nodes never double-persist.
  if (!hasMedia && !savedText) {
    const structured: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(result)) {
      if (value !== null && value !== undefined) structured[key] = value;
    }
    if (Object.keys(structured).length > 0) {
      let serialized: string | null;
      try {
        serialized = JSON.stringify(structured);
      } catch {
        serialized = null;
      }
      if (serialized) {
        const bytes = new TextEncoder().encode(serialized);
        // Inline the full value only when it fits — a truncated JSON string
        // would not parse on reload. Oversized values reload from the bytes.
        const inline =
          bytes.length <= TEXT_GENERATION_PREVIEW_CAP ? structured : undefined;
        type AssetMetadataFields = {
          json?: typeof inline;
          generation_index?: number;
        };
        const metadata: AssetMetadataFields = {};
        if (inline !== undefined) {
          metadata.json = inline;
        }
        if (opts.generationIndex != null) {
          metadata.generation_index = opts.generationIndex;
        }
        try {
          await assetBackendForAutoSave(opts.userId).save({
            projectId: opts.projectId,
            userId: opts.userId,
            name: outputAssetName("json", opts),
            contentType: "application/json",
            source: { kind: "bytes", bytes },
            provenance,
            metadata
          });
        } catch (err) {
          log.warn("Auto-save JSON generation failed", {
            nodeId: opts.nodeId,
            error: String(err)
          });
        }
      }
    }
  }
}
