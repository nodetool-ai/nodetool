import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import {
  type BlendMode,
  blendModeGpuId,
  coerceBlendMode
} from "@nodetool-ai/gpu";
import {
  compositeImageLayers,
  type LayerTransform2D
} from "@nodetool-ai/gpu/node";
import type {
  Entity,
  FolderRef,
  ImageModel,
  InputMode,
  OutputCorrelation,
  Platform
} from "@nodetool-ai/protocol";
import type { ImageRef } from "@nodetool-ai/node-sdk";
import type {
  DensePerceptionResult,
  ImageBox,
  ImageSegmentationMask,
  ProcessingContext,
  SegmentPoint,
  SvgLayeringResult
} from "@nodetool-ai/runtime";
// Import from browser-safe subpaths (not the runtime barrel, which drags in the
// provider / python-bridge stack) so this module can bundle for the browser.
import { resolveEntities } from "@nodetool-ai/runtime/entities";
import { loadMediaRefBytes } from "@nodetool-ai/runtime/media-ref-bytes";
import { mapPromptAssetsToInputs } from "@nodetool-ai/runtime/prompt-asset-refs";
// node:fs / node:path / node:url are loaded lazily (only by the node-only
// Load/Save/Folder nodes below) so a workers/edge bundle of this module never
// statically resolves a Node built-in. The nodes that reach these are tagged
// `static platforms = NODE_ONLY`.
import {
  loadNodeFsPromises,
  loadNodePath,
  loadNodeUrl
} from "@nodetool-ai/nodes-utils";
import {
  tagAsBrowserGpu,
  tagAsServer,
  tagAsContentCard,
  saveFilename,
  assertSaveTargetIsOwn,
  writeSaveTargetFile,
  writeSavedFileAsset,
  savedMediaRef,
  workspaceFolderOf,
  type FolderValue,
  VISIBLE_WHEN_NOT_SAVING_TO_WORKSPACE,
  SAVE_TO_WORKSPACE_DESCRIPTION,
  SAVE_TO_WORKSPACE_TITLE
} from "@nodetool-ai/nodes-utils";
import * as d from "typegpu/data";
import {
  transformCropV1,
  transformResizeV1,
  transformPadV1,
  transformRotate90V1,
  transformMirrorV1,
  transformAffineV1,
  blurGaussianV1,
  filtersBlurSeparableV1,
  colorGrayscaleV1,
  colorChannelShuffleV1,
  colorLevelsV1,
  mixerOverV1
} from "@nodetool-ai/gpu/pool";
import { IS_NODE } from "@nodetool-ai/config";
import { runShaderNode, runRecipeNode, colorValueToVec4, premultiplyVec4 } from "./lib-shader-utils.js";
import { getGpuContext } from "./gpu-device.js";
import {
  decodeRgba,
  rawRgbaImageRef,
  loadSharp,
  SHARP_UNAVAILABLE_MESSAGE
} from "./image-io.js";
import {
  isFiniteNumber,
  isNonEmptyString,
  isNumber,
  isObjectLike,
  isString
} from "@nodetool-ai/node-sdk";

/** Filesystem / sharp-bound nodes that only run on a full Node runtime. */
const NODE_ONLY: readonly Platform[] = ["node"];

type ImageRefLike = {
  uri?: string;
  data?: Uint8Array | string;
  mimeType?: string;
  width?: number;
  height?: number;
};

/** Where CanvasResize anchors the source image on the new canvas. */
type CanvasAnchor =
  | "top-left"
  | "top"
  | "top-right"
  | "left"
  | "center"
  | "right"
  | "bottom-left"
  | "bottom"
  | "bottom-right";

/** A `color` prop's value: the editor's swatch object, or a bare CSS string. */
type ColorValue = { type: "color"; value: string } | string;

function toBytes(data: Uint8Array | string | undefined): Uint8Array {
  if (!data) return new Uint8Array();
  if (data instanceof Uint8Array) return data;
  // Strip data URI prefix if present (e.g. "data:image/png;base64,...").
  const comma = data.startsWith("data:") ? data.indexOf(",") : -1;
  const b64 = comma >= 0 ? data.slice(comma + 1) : data;
  return Uint8Array.from(Buffer.from(b64, "base64"));
}

async function imageBytesAsync(image: unknown, context?: ProcessingContext): Promise<Uint8Array> {
  if (!isObjectLike(image)) return new Uint8Array();
  const bytes = await loadMediaRefBytes(image as ImageRefLike, context);
  return bytes ?? new Uint8Array();
}

/**
 * Whether an image ref already points at a source (a wired-in upstream image,
 * a stored asset, or inline bytes) rather than the empty default. Used to
 * decide if an inline `asset://` mention in the prompt should supply the input.
 */
function imageRefHasSource(image: unknown): boolean {
  if (!isObjectLike(image)) return false;
  const ref = image as ImageRefLike & { asset_id?: unknown };
  if (isString(ref.uri) && ref.uri.trim() !== "") return true;
  if (ref.data != null && ref.data !== "") return true;
  return ref.asset_id != null && ref.asset_id !== "";
}

/**
 * Normalize an image input that may be a single ImageRef (legacy single-image
 * wiring) or a list of refs into an array, dropping non-object entries.
 */
function normalizeImageList(value: unknown): ImageRefLike[] {
  const items = Array.isArray(value) ? value : value != null ? [value] : [];
  return items.filter(
    (item): item is ImageRefLike => !!item && typeof item === "object"
  );
}

async function filePath(uriOrPath: string): Promise<string> {
  if (uriOrPath.startsWith("file://")) {
    try {
      const { fileURLToPath } = await loadNodeUrl();
      return fileURLToPath(new URL(uriOrPath));
    } catch {
      // Fallback for non-standard URIs like file://C:\path
      return uriOrPath.slice("file://".length);
    }
  }
  return uriOrPath;
}

function dateName(name: string): string {
  const now = new Date();
  const pad = (v: number): string => String(v).padStart(2, "0");
  return name
    .replaceAll("%Y", String(now.getFullYear()))
    .replaceAll("%m", pad(now.getMonth() + 1))
    .replaceAll("%d", pad(now.getDate()))
    .replaceAll("%H", pad(now.getHours()))
    .replaceAll("%M", pad(now.getMinutes()))
    .replaceAll("%S", pad(now.getSeconds()));
}

function imageRef(data: Uint8Array, extras: Partial<ImageRef> = {}): ImageRef {
  return {
    type: "image",
    data: Buffer.from(data).toString("base64"),
    ...extras
  };
}

// `decodeRgba` and `rawRgbaImageRef` are the env-aware (sharp-free) codec
// helpers from ./image-io — re-exported so existing importers keep resolving
// them from this module.
export { decodeRgba, rawRgbaImageRef };

// Kept in sync by hand with `sniffImageMime` in @nodetool-ai/runtime: this
// module bundles for the browser, so it may not import the runtime barrel.
// "unknown" stays a state of its own — `guessAssetMime` reads it as undeclared
// and re-sniffs at the storage boundary.
function inferImageMime(uri: string | undefined, bytes: Uint8Array): string {
  const lower = (uri ?? "").toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (bytes.length < 4) return "image/unknown";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // "R"
    bytes[1] === 0x49 && // "I"
    bytes[2] === 0x46 && // "F"
    bytes[3] === 0x46 && // "F"
    bytes[8] === 0x57 && // "W"
    bytes[9] === 0x45 && // "E"
    bytes[10] === 0x42 && // "B"
    bytes[11] === 0x50 // "P"
  )
    return "image/webp";
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  return "image/unknown";
}

/** The extension the bytes themselves say this image should carry. */
function imageExtension(bytes: Uint8Array): string {
  switch (inferImageMime(undefined, bytes)) {
    case "image/jpeg":
      return ".jpg";
    case "image/webp":
      return ".webp";
    case "image/gif":
      return ".gif";
    case "image/bmp":
      return ".bmp";
    default:
      return ".png";
  }
}

function getModelConfig(props: Record<string, unknown>) {
  const model = (props.model ?? {}) as Record<string, unknown>;
  return {
    providerId: isString(model.provider) ? model.provider : "",
    modelId: isString(model.id) ? model.id : ""
  };
}

const IMAGE_ASPECT_RATIOS: Record<string, [number, number]> = {
  "21:9": [21, 9],
  "16:9": [16, 9],
  "3:2": [3, 2],
  "7:5": [7, 5],
  "4:3": [4, 3],
  "5:4": [5, 4],
  "1:1": [1, 1],
  "9:16": [9, 16],
  "2:3": [2, 3],
  "5:7": [5, 7],
  "3:4": [3, 4],
  "4:5": [4, 5]
};

const IMAGE_RESOLUTION_PX: Record<string, number> = {
  "1K": 1024,
  "2K": 2048,
  "4K": 4096
};

function resolveImageSize(
  resolution: string,
  aspectRatio: string
) {
  const base = IMAGE_RESOLUTION_PX[resolution] ?? 1024;
  const [aw, ah] = IMAGE_ASPECT_RATIOS[aspectRatio] ?? [1, 1];
  if (aw >= ah) {
    const height = base;
    const width = Math.round((height * aw) / ah);
    return { width, height };
  }
  const width = base;
  const height = Math.round((width * ah) / aw);
  return { width, height };
}

const IMAGE_ASPECT_RATIO_VALUES = Object.keys(IMAGE_ASPECT_RATIOS);
const IMAGE_RESOLUTION_VALUES = Object.keys(IMAGE_RESOLUTION_PX);
const IMAGE_EDIT_STRENGTH_VALUES = [0.25, 0.5, 0.65, 0.75, 0.85, 1.0];

function hasProviderSupport(
  context: ProcessingContext | undefined,
  providerId: string,
  modelId: string
): context is ProcessingContext {
  return (
    !!context &&
    typeof context.runProviderPrediction === "function" &&
    !!providerId &&
    !!modelId
  );
}

async function metadataFor(
  bytes: Uint8Array
): Promise<{ width: number | undefined; height: number | undefined }> {
  try {
    const sharp = await loadSharp();
    if (!sharp) throw new Error(SHARP_UNAVAILABLE_MESSAGE);
    const md = await sharp(bytes).metadata();
    return {
      width: md.width ?? undefined,
      height: md.height ?? undefined
    };
  } catch {
    return { width: undefined, height: undefined };
  }
}

/** Output handles LoadImageFileNode.process() emits. */
type LoadImageFileNodeOutputs = {
  output: ImageRef;
};

export class LoadImageFileNode extends BaseNode {
  static readonly nodeType = "nodetool.image.LoadImageFile";
  static readonly title = "Load Image File";
  static readonly description =
    "Read an image file from disk.\n    image, input, load, file";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = ["path"];
  static readonly inputFields = [];
  static readonly platforms = NODE_ONLY;

  @prop({
    type: "str",
    default: "",
    title: "Path",
    description: "Path to the image file to read"
  })
  declare path: string;

  async process(): Promise<LoadImageFileNodeOutputs> {
    const fs = await loadNodeFsPromises();
    const p = await filePath(this.path);
    const data = new Uint8Array(await fs.readFile(p));
    const meta = await metadataFor(data);
    return {
      output: imageRef(data, {
        uri: `file://${p}`,
        mimeType: inferImageMime(p, data),
        width: meta.width,
        height: meta.height
      })
    };
  }
}

export class LoadImageFolderNode extends BaseNode {
  static readonly nodeType = "nodetool.image.LoadImageFolder";
  static readonly title = "Load Image Folder";
  static readonly description =
    "Load all images from a folder, optionally including subfolders.\n    image, load, folder, files";
  static readonly metadataOutputTypes = {
    image: "image",
    path: "str",
    images: "list"
  };
  static readonly inlineFields = ["folder"];
  static readonly inputFields = [];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    image: { kind: "iteration", source: "__execution__", group: "items" },
    path: { kind: "iteration", source: "__execution__", group: "items" },
    images: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;
  static readonly platforms = NODE_ONLY;

  @prop({
    type: "str",
    default: "",
    title: "Folder",
    description: "Folder to scan for images"
  })
  declare folder: string | FolderRef;

  @prop({
    type: "bool",
    default: false,
    title: "Include Subdirectories",
    description: "Include images in subfolders"
  })
  declare include_subdirectories: boolean;

  @prop({
    type: "list[str]",
    default: [".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp", ".tiff"],
    title: "Extensions",
    description: "Image file extensions to include"
  })
  declare extensions: string[];

  @prop({
    type: "str",
    default: "",
    title: "Pattern",
    description: "Pattern to match image files"
  })
  declare pattern: string;

  async process(): Promise<Record<string, unknown>> {
    const collected: Record<string, unknown>[] = [];
    let firstPath = "";
    for await (const item of this._loadImages()) {
      if (collected.length === 0) firstPath = String(item.path ?? "");
      collected.push(item.image as Record<string, unknown>);
    }
    return {
      image: collected[0] ?? {},
      path: firstPath,
      images: collected
    };
  }

  private async *_loadImages(): AsyncGenerator<Record<string, unknown>> {
    const fs = await loadNodeFsPromises();
    const path = await loadNodePath();
    const raw = this.folder;
    const rawUri = isNonEmptyString(raw) ? raw : (raw.uri ?? "");
    const folder = rawUri.startsWith("file:") ? await filePath(rawUri) : rawUri;
    if (!folder) return;
    const extensions = this.extensions.map((e) => e.toLowerCase());
    const patternStr = this.pattern;
    const patternRegex = patternStr
      ? new RegExp(
          "^" +
            patternStr
              .replace(/[.+^${}()|[\]\\]/g, "\\$&")
              .replace(/\*/g, ".*")
              .replace(/\?/g, ".") +
            "$",
          "i"
        )
      : null;

    const files: { fullPath: string; name: string }[] = [];
    const collect = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        // directory does not exist or is not accessible
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && this.include_subdirectories) {
          await collect(path.join(dir, entry.name));
        } else if (entry.isFile()) {
          files.push({ fullPath: path.join(dir, entry.name), name: entry.name });
        }
      }
    };
    await collect(folder);

    for (const file of files) {
      const ext = path.extname(file.name).toLowerCase();
      if (!extensions.includes(ext)) continue;
      if (patternRegex && !patternRegex.test(file.name)) continue;
      const data = new Uint8Array(await fs.readFile(file.fullPath));
      const meta = await metadataFor(data);
      yield {
        image: imageRef(data, {
          uri: `file://${file.fullPath}`,
          mimeType: inferImageMime(file.fullPath, data),
          width: meta.width,
          height: meta.height
        }),
        path: file.fullPath
      };
    }
  }

  async *genProcess(): AsyncGenerator<Record<string, unknown>> {
    const collected: Record<string, unknown>[] = [];
    for await (const item of this._loadImages()) {
      collected.push(item.image as Record<string, unknown>);
      yield item;
    }
    yield { images: collected };
  }
}

/** Output handles SaveImageNode.process() emits. */
type SaveImageNodeOutputs = {
  output: ImageRef;
  path: string;
};

export class SaveImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.SaveImage";
  static readonly title = "Save Image";
  static readonly description =
    "Save an image into the project folder, or to a folder on disk.\n    image, output, save, file, asset";
  static readonly metadataOutputTypes = {
    output: "image",
    path: "str"
  };
  static readonly inlineFields = ["save_to_workspace", "filename"];
  static readonly inputFields = ["image"];
  static readonly platforms = NODE_ONLY;

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to save"
  })
  declare image: ImageRefLike;

  @prop({
    type: "bool",
    default: true,
    title: SAVE_TO_WORKSPACE_TITLE,
    description: SAVE_TO_WORKSPACE_DESCRIPTION
  })
  declare save_to_workspace: boolean;

  @prop({
    type: "str",
    default: "",
    title: "Folder",
    description: "Folder where the file will be saved",
    json_schema_extra: VISIBLE_WHEN_NOT_SAVING_TO_WORKSPACE
  })
  declare folder: FolderValue;

  @prop({
    type: "str",
    default: "",
    title: "Filename",
    description:
      "\n        The name of the image file.\n        You can use time and date variables to create unique names:\n        %Y - Year\n        %m - Month\n        %d - Day\n        %H - Hour\n        %M - Minute\n        %S - Second\n        "
  })
  declare filename: string;

  @prop({
    type: "bool",
    default: false,
    title: "Overwrite",
    description:
      "Overwrite the file if it already exists, otherwise file will be renamed"
  })
  declare overwrite: boolean;

  async process(context?: ProcessingContext): Promise<SaveImageNodeOutputs> {
    const bytes = await imageBytesAsync(this.image, context);
    // An empty name used to resolve to the destination folder itself, so the
    // image landed one level up named after the folder; a name typed without
    // an extension produced a file nothing would open.
    const filename = saveFilename({
      filename: dateName(this.filename),
      fallback: dateName("image_%Y-%m-%d_%H-%M-%S"),
      extension: imageExtension(bytes)
    });
    const { path: p, asset_id } = await writeSavedFileAsset({
      folder: this.folder,
      filename,
      workspaceFolder: await workspaceFolderOf(this.folder, context),
      saveToWorkspace: this.save_to_workspace,
      workspace: context?.workspace,
      workspaceDir: context?.workspaceDir,
      context: context ?? null,
      contentType: inferImageMime(filename, bytes),
      overwrite: this.overwrite,
      bytes
    });
    const meta = await metadataFor(bytes);
    return {
      output: savedMediaRef(
        imageRef(bytes, {
          uri: `file://${p}`,
          mimeType: inferImageMime(p, bytes),
          width: meta.width,
          height: meta.height
        }),
        asset_id
      ),
      path: p
    };
  }
}

export class LoadImageAssetsNode extends BaseNode {
  static readonly nodeType = "nodetool.image.LoadImageAssets";
  static readonly title = "Load Image Assets";
  static readonly description =
    "Load images from an asset folder.\n    load, image, file, import";
  static readonly metadataOutputTypes = {
    image: "image",
    name: "str",
    images: "list"
  };
  static readonly inlineFields = [];
  static readonly inputFields = [];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    image: { kind: "iteration", source: "__execution__", group: "items" },
    name: { kind: "iteration", source: "__execution__", group: "items" },
    images: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;
  static readonly platforms = NODE_ONLY;

  @prop({
    type: "folder",
    default: {
      type: "folder",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Folder",
    description: "The asset folder to load the images from."
  })
  declare folder: FolderRef;

  async process(): Promise<Record<string, unknown>> {
    const loader = new LoadImageFolderNode();
    loader.assign({ folder: this.folder });
    const result = await loader.process();
    const path = await loadNodePath();
    const firstPath = isString(result.path) ? result.path : "";
    return {
      image: result.image,
      name: firstPath ? path.basename(firstPath) : "",
      images: result.images
    };
  }

  async *genProcess(): AsyncGenerator<Record<string, unknown>> {
    const loader = new LoadImageFolderNode();
    loader.assign({ folder: this.folder });
    const path = await loadNodePath();
    for await (const item of loader.genProcess()) {
      if ("images" in item) {
        yield { images: item.images };
      } else {
        const itemPath = isString(item.path) ? item.path : "";
        yield {
          image: item.image,
          name: itemPath ? path.basename(itemPath) : ""
        };
      }
    }
  }
}

/** Output handles GetMetadataNode.process() emits. */
type GetMetadataNodeOutputs = {
  format: string;
  mode: string;
  width: number;
  height: number;
  channels: number;
};

export class GetMetadataNode extends BaseNode {
  static readonly nodeType = "nodetool.image.GetMetadata";
  static readonly title = "Get Metadata";
  static readonly description =
    "Get metadata about the input image.\n    metadata, properties, analysis, information";
  static readonly metadataOutputTypes = {
    format: "str",
    mode: "str",
    width: "int",
    height: "int",
    channels: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];
  static readonly platforms = NODE_ONLY;

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The input image."
  })
  declare image: ImageRefLike;

  async process(context?: ProcessingContext): Promise<GetMetadataNodeOutputs> {
    const image = this.image;
    const bytes = await imageBytesAsync(image, context);
    try {
      const sharp = await loadSharp();
      if (!sharp) throw new Error(SHARP_UNAVAILABLE_MESSAGE);
      const md = await sharp(bytes).metadata();
      const formatMap: Record<string, string> = {
        jpeg: "JPEG",
        png: "PNG",
        webp: "WEBP",
        gif: "GIF",
        tiff: "TIFF",
        svg: "SVG",
        heif: "HEIF",
        avif: "AVIF",
        raw: "RAW"
      };
      const channelsToMode: Record<number, string> = {
        1: "L",
        2: "LA",
        3: "RGB",
        4: "RGBA"
      };
      return {
        format: formatMap[md.format ?? ""] ?? (md.format ?? "unknown").toUpperCase(),
        mode: channelsToMode[md.channels ?? 3] ?? "RGB",
        width: md.width ?? 0,
        height: md.height ?? 0,
        channels: md.channels ?? 0
      };
    } catch {
      return {
        format: "unknown",
        mode: "RGB",
        width: image.width ?? 0,
        height: image.height ?? 0,
        channels: 0
      };
    }
  }
}

export class BatchToListNode extends BaseNode {
  static readonly nodeType = "nodetool.image.BatchToList";
  static readonly title = "Batch To List";
  static readonly description =
    "Convert an image batch to a list of image references.\n    batch, list, images, processing";
  static readonly metadataOutputTypes = {
    output: "list[image]"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["batch"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Batch",
    description: "The batch of images to convert."
  })
  declare batch: ImageRefLike;

  async process(): Promise<Record<string, unknown>> {
    const batch = this.batch;
    if (!batch) {
      throw new Error("Batch input is empty.");
    }
    const batchObj = batch as ImageRefLike;
    if (batchObj.data == null) {
      throw new Error("Batch data is null.");
    }
    if (!Array.isArray(batchObj.data)) {
      // Single image ref — wrap in list
      return { output: [batch] };
    }
    // Unwrap batch data into individual ImageRefs
    const output = (batchObj.data as unknown[]).map((item) => {
      if (item instanceof Uint8Array || isString(item)) {
        return imageRef(toBytes(item));
      }
      return item;
    });
    return { output };
  }
}

export class ImagesToListNode extends BaseNode {
  static readonly nodeType = "nodetool.image.ImagesToList";
  static readonly title = "Images To List";
  static readonly description =
    "Convert all dynamic properties to a list of image references.\n    list, images, processing";
  static readonly metadataOutputTypes = {
    output: "list[image]"
  };
  static readonly supportsDynamicInputs = true;
  static readonly inlineFields = [];
  static readonly inputFields = [];

  async process(): Promise<Record<string, unknown>> {
    const out: unknown[] = [];
    for (const [, value] of this.dynamicProps) {
      if (value == null) continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item != null) out.push(item);
        }
      } else {
        out.push(value);
      }
    }
    return { output: out };
  }
}

/** Output handles PasteNode.process() emits. */
type PasteNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class PasteNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Paste";
  static readonly title = "Paste";
  static readonly description =
    "Paste one image onto another at specified coordinates.\n    paste, composite, positioning, overlay";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image", "paste"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to paste into."
  })
  declare image: ImageRefLike;

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Paste",
    description: "The image to paste."
  })
  declare paste: ImageRefLike;

  @prop({
    type: "int",
    default: 0,
    title: "Left",
    description: "The left coordinate.",
    min: 0,
    max: 8192
  })
  declare left: number;

  @prop({
    type: "int",
    default: 0,
    title: "Top",
    description: "The top coordinate.",
    min: 0,
    max: 8192
  })
  declare top: number;

  async process(context?: ProcessingContext): Promise<PasteNodeOutputs> {
    const image = this.image;
    const paste = this.paste;
    const left = Number.isFinite(this.left)
      ? Math.max(0, Math.trunc(this.left))
      : 0;
    const top = Number.isFinite(this.top)
      ? Math.max(0, Math.trunc(this.top))
      : 0;
    const base = await decodeRgba(image, context);
    if (!base.width || !base.height) return { output: image };
    if (left >= base.width || top >= base.height) {
      return { output: rawRgbaImageRef(base.rgba, base.width, base.height) };
    }
    const over = await decodeRgba(paste, context);
    if (!over.width || !over.height) {
      return { output: rawRgbaImageRef(base.rgba, base.width, base.height) };
    }

    // Place the overlay into a base-sized canvas at (left, top): pad in UV
    // relative to the overlay, allowing negative right/bottom padding when the
    // overlay overhangs or exceeds the base so the shader keeps a 1:1 pixel
    // scale and clips cleanly at the base boundary (mirrors sharp.composite).
    const placed = await runShaderNode(
      transformPadV1,
      {
        left: left / over.width,
        top: top / over.height,
        right: (base.width - over.width - left) / over.width,
        bottom: (base.height - over.height - top) / over.height,
        color: d.vec4f(0, 0, 0, 0)
      },
      paste,
      { outputWidth: base.width, outputHeight: base.height },
      context
    );

    // Source-over composite the placed overlay onto the base.
    const output = await runShaderNode(
      mixerOverV1,
      { opacity: 1 },
      image,
      { extraInputs: { over: placed } },
      context
    );
    return { output };
  }
}

const RESIZE_IMAGE_NODE_TYPE = "nodetool.image.ResizeImage";

function deprecatedResizeDescription(body: string): string {
  return `Deprecated — use Resize Image (${RESIZE_IMAGE_NODE_TYPE}) instead.\n${body}`;
}

/** Output handles ResizeImageNode.process() emits. */
type ResizeImageNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class ResizeImageNode extends BaseNode {
  static readonly nodeType = RESIZE_IMAGE_NODE_TYPE;
  static readonly title = "Resize Image";
  static readonly description =
    "Scale, set exact dimensions, or fit inside a box. In dimensions mode, set width or height to 0 to preserve that axis.\n    image, resize, scale, fit, dimensions";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = ["mode", "scale", "width", "height"];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to resize."
  })
  declare image: ImageRefLike;

  @prop({
    type: "enum",
    default: "dimensions",
    values: ["scale", "dimensions", "fit"],
    title: "Mode",
    description:
      "Scale multiplies pixel size; Dimensions sets exact W×H; Fit preserves aspect inside a box."
  })
  declare mode: "scale" | "dimensions" | "fit";

  @prop({
    type: "float",
    default: 1,
    title: "Scale",
    description: "Scale factor (scale mode).",
    min: 0.1,
    max: 10
  })
  declare scale: number;

  @prop({
    type: "int",
    default: 512,
    title: "Width",
    description:
      "Target width (dimensions / fit modes). Use 0 in dimensions mode to preserve aspect on this axis.",
    min: 0,
    max: 8192
  })
  declare width: number;

  @prop({
    type: "int",
    default: 512,
    title: "Height",
    description:
      "Target height (dimensions / fit modes). Use 0 in dimensions mode to preserve aspect on this axis.",
    min: 0,
    max: 8192
  })
  declare height: number;

  async process(context?: ProcessingContext): Promise<ResizeImageNodeOutputs> {
    const image = this.image;
    const { width: srcW, height: srcH } = await decodeRgba(image, context);
    if (!srcW || !srcH) return { output: image };

    // A graph saved before a value was removed can still carry it, so the
    // mode is normalized rather than trusted.
    const mode =
      this.mode === "scale" || this.mode === "fit" ? this.mode : "dimensions";

    let outputWidth: number;
    let outputHeight: number;

    if (mode === "scale") {
      const scale = this.scale > 0 ? this.scale : 1;
      outputWidth = Math.max(1, Math.round(srcW * scale));
      outputHeight = Math.max(1, Math.round(srcH * scale));
    } else if (mode === "fit") {
      const targetW = Math.max(1, this.width);
      const targetH = Math.max(1, this.height);
      const ratio = Math.min(targetW / srcW, targetH / srcH);
      outputWidth = Math.max(1, Math.round(srcW * ratio));
      outputHeight = Math.max(1, Math.round(srcH * ratio));
    } else {
      let w = this.width;
      let h = this.height;
      if (w <= 0 && h <= 0) {
        w = srcW;
        h = srcH;
      } else if (w <= 0) {
        w = Math.max(1, Math.round((srcW / srcH) * h));
      } else if (h <= 0) {
        h = Math.max(1, Math.round((srcH / srcW) * w));
      }
      outputWidth = Math.round(w);
      outputHeight = Math.round(h);
    }

    const output = await runShaderNode(
      transformResizeV1,
      { mode: 1 },
      image,
      { outputWidth, outputHeight },
      context
    );
    return { output };
  }
}

/** Output handles ScaleNode.process() emits. */
type ScaleNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class ScaleNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Scale";
  static readonly title = "Scale";
  static readonly deprecated = true;
  static readonly replacedBy = RESIZE_IMAGE_NODE_TYPE;
  static readonly description = deprecatedResizeDescription(
    "Enlarge or shrink an image by a scale factor.\n    image, resize, scale"
  );
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to scale."
  })
  declare image: ImageRefLike;

  @prop({
    type: "float",
    default: 1,
    title: "Scale",
    description: "The scale factor.",
    min: 0,
    max: 10
  })
  declare scale: number;

  async process(context?: ProcessingContext): Promise<ScaleNodeOutputs> {
    const image = this.image;
    const scale = this.scale > 0 ? this.scale : 1;
    const { width: srcW, height: srcH } = await decodeRgba(image, context);
    if (!srcW || !srcH) return { output: image };
    const output = await runShaderNode(
      transformResizeV1,
      { mode: 1 },
      image,
      {
        outputWidth: Math.max(1, Math.round(srcW * scale)),
        outputHeight: Math.max(1, Math.round(srcH * scale))
      },
      context
    );
    return { output };
  }
}

/** Output handles ResizeNode.process() emits. */
type ResizeNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class ResizeNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Resize";
  static readonly title = "Resize";
  static readonly deprecated = true;
  static readonly replacedBy = RESIZE_IMAGE_NODE_TYPE;
  static readonly description = deprecatedResizeDescription(
    "Change image dimensions to specified width and height.\n    image, resize"
  );
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to resize."
  })
  declare image: ImageRefLike;

  @prop({
    type: "int",
    default: 512,
    title: "Width",
    description: "The target width.",
    min: 0,
    max: 8192
  })
  declare width: number;

  @prop({
    type: "int",
    default: 512,
    title: "Height",
    description: "The target height.",
    min: 0,
    max: 8192
  })
  declare height: number;

  async process(context?: ProcessingContext): Promise<ResizeNodeOutputs> {
    const image = this.image;
    const { width: srcW, height: srcH } = await decodeRgba(image, context);
    if (!srcW || !srcH) return { output: image };
    let w = this.width;
    let h = this.height;
    // A zero dimension means "preserve aspect from the other" (matches the old
    // sharp behaviour where one undefined dimension is derived from the source).
    if (w <= 0 && h <= 0) {
      w = srcW;
      h = srcH;
    } else if (w <= 0) {
      w = Math.max(1, Math.round((srcW / srcH) * h));
    } else if (h <= 0) {
      h = Math.max(1, Math.round((srcH / srcW) * w));
    }
    const output = await runShaderNode(
      transformResizeV1,
      { mode: 1 },
      image,
      { outputWidth: Math.round(w), outputHeight: Math.round(h) },
      context
    );
    return { output };
  }
}

function anchorOffset(
  anchor: string,
  canvasW: number,
  canvasH: number,
  srcW: number,
  srcH: number
): [number, number] {
  let x: number;
  let y: number;
  if (anchor.includes("left")) x = 0;
  else if (anchor.includes("right")) x = canvasW - srcW;
  else x = Math.floor((canvasW - srcW) / 2);
  if (anchor.includes("top")) y = 0;
  else if (anchor.includes("bottom")) y = canvasH - srcH;
  else y = Math.floor((canvasH - srcH) / 2);
  return [x, y];
}

/** Output handles CanvasResizeNode.process() emits. */
type CanvasResizeNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class CanvasResizeNode extends BaseNode {
  static readonly nodeType = "nodetool.image.CanvasResize";
  static readonly title = "Canvas Resize";
  static readonly description =
    "Expand the canvas around an image without scaling its pixels.\n    canvas, resize, pad, outpaint, expand, anchor";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [
    "mode",
    "anchor",
    "width",
    "height",
    "scale",
    "padding_unit",
    "top",
    "bottom",
    "left",
    "right",
    "color"
  ];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to place on the expanded canvas."
  })
  declare image: ImageRefLike;

  @prop({
    type: "enum",
    default: "padding",
    values: ["fixed", "scale", "padding"],
    title: "Mode",
    description: "How to resize the canvas."
  })
  declare mode: "fixed" | "scale" | "padding";

  @prop({
    type: "enum",
    default: "center",
    values: [
      "top-left",
      "top",
      "top-right",
      "left",
      "center",
      "right",
      "bottom-left",
      "bottom",
      "bottom-right"
    ],
    title: "Anchor",
    description:
      "Where to place the original image on the new canvas (fixed/scale modes)."
  })
  declare anchor: CanvasAnchor;

  @prop({
    type: "int",
    default: 512,
    title: "Width",
    description: "Target canvas width (fixed mode).",
    min: 1,
    max: 8192
  })
  declare width: number;

  @prop({
    type: "int",
    default: 512,
    title: "Height",
    description: "Target canvas height (fixed mode).",
    min: 1,
    max: 8192
  })
  declare height: number;

  @prop({
    type: "float",
    default: 1.25,
    title: "Scale",
    description: "Canvas scale factor relative to the source image.",
    min: 0.01,
    max: 10
  })
  declare scale: number;

  @prop({
    type: "enum",
    default: "px",
    values: ["px", "percent"],
    title: "Padding unit",
    description: "Whether padding values are pixels or percent of source size."
  })
  declare padding_unit: "px" | "percent";

  @prop({
    type: "float",
    default: 0,
    title: "Top",
    description: "Padding above the image.",
    min: 0,
    max: 8192
  })
  declare top: number;

  @prop({
    type: "float",
    default: 0,
    title: "Bottom",
    description: "Padding below the image.",
    min: 0,
    max: 8192
  })
  declare bottom: number;

  @prop({
    type: "float",
    default: 0,
    title: "Left",
    description: "Padding to the left of the image.",
    min: 0,
    max: 8192
  })
  declare left: number;

  @prop({
    type: "float",
    default: 0,
    title: "Right",
    description: "Padding to the right of the image.",
    min: 0,
    max: 8192
  })
  declare right: number;

  @prop({
    type: "color",
    default: { type: "color", value: "#00000000" },
    title: "Fill Color",
    description: "Background color for the expanded canvas area."
  })
  declare color: ColorValue;

  async process(context?: ProcessingContext): Promise<CanvasResizeNodeOutputs> {
    const image = this.image;
    const { width: srcW, height: srcH } = await decodeRgba(image, context);
    if (!srcW || !srcH) return { output: image };
    const mode = this.mode;
    const anchor = this.anchor;

    let canvasW: number;
    let canvasH: number;
    let offsetX: number;
    let offsetY: number;

    if (mode === "fixed") {
      canvasW = Math.max(1, Math.floor(this.width));
      canvasH = Math.max(1, Math.floor(this.height));
      [offsetX, offsetY] = anchorOffset(anchor, canvasW, canvasH, srcW, srcH);
    } else if (mode === "scale") {
      const scale = this.scale > 0 ? this.scale : 1;
      canvasW = Math.max(1, Math.round(srcW * scale));
      canvasH = Math.max(1, Math.round(srcH * scale));
      [offsetX, offsetY] = anchorOffset(anchor, canvasW, canvasH, srcW, srcH);
    } else {
      const unit = this.padding_unit;
      const toPx = (val: number, dim: number): number =>
        unit === "percent"
          ? Math.max(0, Math.round((dim * val) / 100))
          : Math.max(0, Math.floor(val));
      const left = toPx(this.left, srcW);
      const right = toPx(this.right, srcW);
      const top = toPx(this.top, srcH);
      const bottom = toPx(this.bottom, srcH);
      canvasW = Math.max(1, srcW + left + right);
      canvasH = Math.max(1, srcH + top + bottom);
      offsetX = left;
      offsetY = top;
    }

    const [cr, cg, cb, ca] = premultiplyVec4(
      colorValueToVec4(this.color, [0, 0, 0, 0])
    );
    const fillColor = d.vec4f(cr, cg, cb, ca);

    // When the requested canvas is smaller than the source on an axis, crop
    // the source to fit, anchored according to the anchor setting.
    let source: unknown = image;
    let baseW = srcW;
    let baseH = srcH;
    const cropW = Math.min(srcW, canvasW);
    const cropH = Math.min(srcH, canvasH);
    if (cropW < srcW || cropH < srcH) {
      const [cropOffX, cropOffY] = anchorOffset(
        anchor,
        srcW,
        srcH,
        cropW,
        cropH
      );
      const cropX = cropOffX;
      const cropY = cropOffY;
      source = await runShaderNode(
        transformCropV1,
        {
          originX: cropX / srcW,
          originY: cropY / srcH,
          width: cropW / srcW,
          height: cropH / srcH
        },
        image,
        { outputWidth: cropW, outputHeight: cropH },
        context
      );
      baseW = cropW;
      baseH = cropH;
      [offsetX, offsetY] = anchorOffset(
        anchor,
        canvasW,
        canvasH,
        baseW,
        baseH
      );
    }

    const leftPad = Math.max(0, offsetX);
    const topPad = Math.max(0, offsetY);
    const rightPad = Math.max(0, canvasW - baseW - offsetX);
    const bottomPad = Math.max(0, canvasH - baseH - offsetY);
    const output = await runShaderNode(
      transformPadV1,
      {
        left: leftPad / baseW,
        top: topPad / baseH,
        right: rightPad / baseW,
        bottom: bottomPad / baseH,
        color: fillColor
      },
      source,
      {
        outputWidth: baseW + leftPad + rightPad,
        outputHeight: baseH + topPad + bottomPad
      },
      context
    );
    return { output };
  }
}

/** Output handles CropNode.process() emits. */
type CropNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class CropNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Crop";
  static readonly title = "Crop";
  static readonly description =
    "Crop an image to specified coordinates.\n    image, crop";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to crop."
  })
  declare image: ImageRefLike;

  @prop({
    type: "int",
    default: 0,
    title: "Left",
    description: "The left coordinate.",
    min: 0,
    max: 8192
  })
  declare left: number;

  @prop({
    type: "int",
    default: 0,
    title: "Top",
    description: "The top coordinate.",
    min: 0,
    max: 8192
  })
  declare top: number;

  @prop({
    type: "int",
    default: 512,
    title: "Right",
    description: "The right coordinate.",
    min: 0,
    max: 8192
  })
  declare right: number;

  @prop({
    type: "int",
    default: 512,
    title: "Bottom",
    description: "The bottom coordinate.",
    min: 0,
    max: 8192
  })
  declare bottom: number;

  async process(context?: ProcessingContext): Promise<CropNodeOutputs> {
    const image = this.image;
    // Crop is defined in pixels; the GPU crop shader samples a normalized-UV
    // sub-rectangle, so resolve source dims first to convert px → UV.
    const { width: srcW, height: srcH } = await decodeRgba(image, context);
    if (!srcW || !srcH) return { output: image };
    const left = Math.max(0, Math.min(srcW - 1, this.left));
    const top = Math.max(0, Math.min(srcH - 1, this.top));
    const right = Math.max(left + 1, Math.min(srcW, this.right));
    const bottom = Math.max(top + 1, Math.min(srcH, this.bottom));
    const cropW = right - left;
    const cropH = bottom - top;
    const output = await runShaderNode(
      transformCropV1,
      {
        originX: left / srcW,
        originY: top / srcH,
        width: cropW / srcW,
        height: cropH / srcH
      },
      image,
      { outputWidth: cropW, outputHeight: cropH },
      context
    );
    return { output };
  }
}

/** Output handles FitNode.process() emits. */
type FitNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class FitNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Fit";
  static readonly title = "Fit";
  static readonly deprecated = true;
  static readonly replacedBy = RESIZE_IMAGE_NODE_TYPE;
  static readonly description = deprecatedResizeDescription(
    "Resize an image to fit within specified dimensions while preserving aspect ratio.\n    image, resize, fit"
  );
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to fit."
  })
  declare image: ImageRefLike;

  @prop({
    type: "int",
    default: 512,
    title: "Width",
    description: "Width to fit to.",
    min: 1,
    max: 8192
  })
  declare width: number;

  @prop({
    type: "int",
    default: 512,
    title: "Height",
    description: "Height to fit to.",
    min: 1,
    max: 8192
  })
  declare height: number;

  async process(context?: ProcessingContext): Promise<FitNodeOutputs> {
    const image = this.image;
    const targetW = Math.max(1, this.width);
    const targetH = Math.max(1, this.height);
    const { width: srcW, height: srcH } = await decodeRgba(image, context);
    if (!srcW || !srcH) return { output: image };
    // Fit inside the target box, preserving aspect ratio (never upscale past
    // the box on either axis).
    const ratio = Math.min(targetW / srcW, targetH / srcH);
    const output = await runShaderNode(
      transformResizeV1,
      { mode: 1 },
      image,
      {
        outputWidth: Math.max(1, Math.round(srcW * ratio)),
        outputHeight: Math.max(1, Math.round(srcH * ratio))
      },
      context
    );
    return { output };
  }
}

/** Output handles TextToImageNode.process() emits. */
/**
 * Browser-safe check for whether an image model accepts `image_to_image`
 * (mirrors `imageModelSupportsTask` in `@nodetool-ai/runtime` without pulling
 * the Node-only runtime barrel into browser bundles).
 */
async function supportsImageToImageTask(
  context: ProcessingContext,
  providerId: string,
  modelId: string,
  declared?: readonly string[]
): Promise<boolean> {
  if (declared && declared.length > 0) {
    return declared.includes("image_to_image");
  }
  try {
    const provider = await context.getProvider(providerId);
    const models = await provider.getAvailableImageModels();
    const entry = models.find((candidate) => candidate.id === modelId);
    return entry?.supportedTasks?.includes("image_to_image") ?? false;
  } catch {
    return false;
  }
}

type TextToImageNodeOutputs = {
  output: ImageRef;
};

export class TextToImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.TextToImage";
  static readonly body = "content_card";
  static readonly title = "Text To Image";
  static readonly description =
    "Generate images from text prompts using any supported image provider. Automatically routes to the appropriate backend (HuggingFace, FAL, MLX).\n    image, generation, AI, text-to-image, t2i";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["prompt"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "fal_ai",
      id: "fal-ai/flux/schnell",
      name: "FLUX.1 Schnell",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The image generation model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "str",
    default: "A cat holding a sign that says hello world",
    title: "Prompt",
    description: "Text prompt describing the desired image"
  })
  declare prompt: string;

  @prop({
    type: "str",
    default: "",
    title: "Negative Prompt",
    description: "Text prompt describing what to avoid in the image"
  })
  declare negative_prompt: string;

  @prop({
    type: "list[entity]",
    default: [],
    title: "Entities",
    description:
      "Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt"
  })
  declare entities: Entity[];

  @prop({
    type: "str",
    default: "1:1",
    title: "Aspect Ratio",
    description: "Aspect ratio of the generated image",
    values: IMAGE_ASPECT_RATIO_VALUES,
    json_schema_extra: { type: "media_aspect_ratio_image" }
  })
  declare aspect_ratio: string;

  @prop({
    type: "str",
    default: "1K",
    title: "Resolution",
    description: "Output resolution (short edge in pixels)",
    values: IMAGE_RESOLUTION_VALUES,
    json_schema_extra: { type: "media_resolution_image" }
  })
  declare resolution: string;

  async process(context?: ProcessingContext): Promise<TextToImageNodeOutputs> {
    const aspectRatio = this.aspect_ratio;
    const resolution = this.resolution;
    const { width, height } = resolveImageSize(resolution, aspectRatio);
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for text-to-image generation.");
    }
    const entities = await resolveEntities(this.entities, context);
    const canEdit = await supportsImageToImageTask(
      context,
      providerId,
      modelId,
      this.model?.supported_tasks
    );

    // The Prompt composer writes entity and asset mentions as tokens. When the
    // selected model supports image_to_image, also extract inline image/entity
    // mentions so their reference images route through image_to_image instead
    // of falling back to text-only generation.
    const overrides = await mapPromptAssetsToInputs(
      [{ name: "prompt", value: this.prompt }],
      canEdit
        ? [
            {
              name: "image",
              kind: "image",
              list: true,
              hasSource: false,
              labelAt: (index) => `image ${index + 1}`
            }
          ]
        : [],
      context
    );
    const prompt = isString(overrides.prompt) ? overrides.prompt : this.prompt;
    const mentionedRefs = Array.isArray(overrides.image)
      ? (overrides.image as ImageRefLike[])
      : overrides.image
        ? [overrides.image as ImageRefLike]
        : [];
    const mentionedBytes = (
      await Promise.all(mentionedRefs.map((img) => imageBytesAsync(img, context)))
    ).filter((bytes) => bytes.length > 0);
    const entityHasImage = entities.some(
      (entity) =>
        !!(entity as { image?: unknown }).image ||
        (entity.reference_images?.length ?? 0) > 0
    );

    const output = (
      canEdit && (mentionedBytes.length > 0 || entityHasImage)
        ? await context.runProviderPrediction({
            provider: providerId,
            capability: "image_to_image",
            model: modelId,
            params: {
              images: mentionedBytes,
              prompt,
              negative_prompt: this.negative_prompt,
              entities,
              target_width: width,
              target_height: height,
              aspect_ratio: aspectRatio,
              resolution
            }
          })
        : await context.runProviderPrediction({
            provider: providerId,
            capability: "text_to_image",
            model: modelId,
            params: {
              prompt,
              width,
              height,
              aspect_ratio: aspectRatio,
              resolution,
              negative_prompt: this.negative_prompt,
              entities
            }
          })
    ) as Uint8Array;
    const meta = await metadataFor(output);
    return {
      output: imageRef(output, {
        mimeType: inferImageMime(undefined, output),
        width: meta.width ?? width,
        height: meta.height ?? height
      })
    };
  }
}

/** Output handles ImageToImageNode.process() emits. */
type ImageToImageNodeOutputs = {
  output: ImageRef;
};

export class ImageToImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.ImageToImage";
  static readonly body = "content_card";
  static readonly title = "Image To Image";
  static readonly description =
    "Transform images using text prompts with any supported image provider. Automatically routes to the appropriate backend (HuggingFace, FAL, MLX).\n    image, transformation, AI, image-to-image, i2i";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["prompt", "image"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "fal_ai",
      id: "fal-ai/flux/dev",
      name: "FLUX.1 Dev",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The image generation model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "list[image]",
    default: [],
    title: "Images",
    description:
      "Input image(s) to transform. The first image is the primary subject; additional images are used as references by providers that support multi-image editing."
  })
  declare image: ImageRefLike[];

  @prop({
    type: "str",
    default: "A photorealistic version of the input image",
    title: "Prompt",
    description: "Text prompt describing the desired transformation"
  })
  declare prompt: string;

  @prop({
    type: "str",
    default: "",
    title: "Negative Prompt",
    description: "Text prompt describing what to avoid"
  })
  declare negative_prompt: string;

  @prop({
    type: "list[entity]",
    default: [],
    title: "Entities",
    description:
      "Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt and whose reference images are appended to the input images"
  })
  declare entities: Entity[];

  @prop({
    type: "float",
    default: 0.65,
    title: "Strength",
    description:
      "How much to transform the input image (subtle = minor edit, strong = major edit)",
    values: IMAGE_EDIT_STRENGTH_VALUES,
    json_schema_extra: { type: "media_strength" }
  })
  declare strength: number;

  @prop({
    type: "str",
    default: "1:1",
    title: "Aspect Ratio",
    description: "Aspect ratio of the output image",
    values: IMAGE_ASPECT_RATIO_VALUES,
    json_schema_extra: { type: "media_aspect_ratio_image" }
  })
  declare aspect_ratio: string;

  @prop({
    type: "str",
    default: "1K",
    title: "Resolution",
    description: "Output resolution (short edge in pixels)",
    values: IMAGE_RESOLUTION_VALUES,
    json_schema_extra: { type: "media_resolution_image" }
  })
  declare resolution: string;

  @prop({
    type: "str",
    default: "",
    title: "Scheduler",
    description: "Scheduler to use (provider-specific)"
  })
  declare scheduler: string;

  async process(context?: ProcessingContext): Promise<ImageToImageNodeOutputs> {
    let images = normalizeImageList(this.image);
    let prompt = this.prompt;

    // Inline asset and entity mentions (e.g. from the Prompt composer's
    // @-mention) append after any wired images and take the next image number,
    // matching ReferenceToVideo so multi-image providers receive every
    // referenced image alongside the wired source(s).
    const wiredCount = images.filter(imageRefHasSource).length;
    const overrides = await mapPromptAssetsToInputs(
      [{ name: "prompt", value: prompt }],
      [
        {
          name: "image",
          kind: "image",
          list: true,
          hasSource: false,
          labelAt: (index) => `image ${wiredCount + index + 1}`
        }
      ],
      context
    );
    if (isString(overrides.prompt)) prompt = overrides.prompt;
    if (Array.isArray(overrides.image)) {
      images = [...images, ...(overrides.image as ImageRefLike[])];
    } else if (overrides.image) {
      images = [...images, overrides.image as ImageRefLike];
    }

    const bytesList = (
      await Promise.all(images.map((img) => imageBytesAsync(img, context)))
    ).filter((b) => b.length > 0);
    // Entities may supply the source images: their reference images are
    // appended to the list at the provider layer, so an empty wired input is
    // fine as long as an entity carries an image. A picked entity carries only
    // its id, so resolve against the library before looking for one.
    const entities = await resolveEntities(this.entities, context);
    const entityHasImage = entities.some(
      (e) =>
        !!(e as { image?: unknown }).image ||
        (e.reference_images?.length ?? 0) > 0
    );
    if (bytesList.length === 0 && !entityHasImage) {
      throw new Error("The input image is empty.");
    }
    const aspectRatio = this.aspect_ratio;
    const resolution = this.resolution;
    const { width, height } = resolveImageSize(resolution, aspectRatio);
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for image-to-image generation.");
    }
    const output = (await context.runProviderPrediction({
      provider: providerId,
      capability: "image_to_image",
      model: modelId,
      params: {
        images: bytesList,
        prompt,
        negative_prompt: this.negative_prompt,
        entities,
        target_width: width,
        target_height: height,
        aspect_ratio: aspectRatio,
        resolution,
        strength: this.strength,
        scheduler: this.scheduler
      }
    })) as Uint8Array;
    const meta = await metadataFor(output);
    // The output is freshly generated content — do not carry the source image's
    // uri onto it (a stale uri shadows `data` wherever a uri is preferred, so
    // the preview would render the input, not the result). Infer mime from the
    // output bytes alone.
    return {
      output: imageRef(output, {
        mimeType: inferImageMime(undefined, output),
        width: meta.width,
        height: meta.height
      })
    };
  }
}

export class RotateAndFlipNode extends BaseNode {
  static readonly nodeType = "nodetool.image.RotateAndFlip";
  static readonly title = "Rotate & Flip";
  static readonly description =
    "Rotate and/or flip an image in a single step.\n    image, rotate, flip, mirror, orientation, transform";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to rotate and flip."
  })
  declare image: ImageRefLike;

  @prop({
    type: "float",
    default: 0,
    title: "Angle",
    description: "Rotation angle in degrees (clockwise).",
    min: -360,
    max: 360
  })
  declare angle: number;

  @prop({
    type: "bool",
    default: false,
    title: "Flip Horizontal",
    description: "Mirror left/right."
  })
  declare flip_horizontal: boolean;

  @prop({
    type: "bool",
    default: false,
    title: "Flip Vertical",
    description: "Mirror top/bottom."
  })
  declare flip_vertical: boolean;

  async process(
    context?: ProcessingContext
  ): Promise<Record<string, unknown>> {
    const image = this.image;
    const angle = this.angle;
    const flipH = !!this.flip_horizontal;
    const flipV = !!this.flip_vertical;
    const { rgba, width: srcW, height: srcH } = await decodeRgba(image, context);
    if (!srcW || !srcH) return { output: image };
    const norm = ((angle % 360) + 360) % 360;
    if (norm === 0 && !flipH && !flipV) {
      return { output: rawRgbaImageRef(rgba, srcW, srcH) };
    }

    let current: unknown = image;
    const curW = srcW;
    const curH = srcH;

    // Mirror first (output is same size as source).
    if (flipH || flipV) {
      const axes = (flipH ? 1 : 0) + (flipV ? 2 : 0); // 1 H, 2 V, 3 both
      current = await runShaderNode(transformMirrorV1, { axes }, current, {}, context);
    }

    if (norm !== 0) {
      if (norm % 90 === 0) {
        const turns = (norm / 90) % 4; // 1=90°, 2=180°, 3=270° clockwise
        const swap = turns === 1 || turns === 3;
        const outW = swap ? curH : curW;
        const outH = swap ? curW : curH;
        current = await runShaderNode(
          transformRotate90V1,
          { turns },
          current,
          { outputWidth: outW, outputHeight: outH },
          context
        );
      } else {
        // Arbitrary angle: expand the canvas to the rotated bounding box and
        // feed the affine shader the UV-space inverse matrix (output uv → source
        // uv) for a clockwise rotation about the centre.
        const rad = (norm * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const outW = Math.max(
          1,
          Math.round(Math.abs(curW * cos) + Math.abs(curH * sin))
        );
        const outH = Math.max(
          1,
          Math.round(Math.abs(curW * sin) + Math.abs(curH * cos))
        );
        current = await runShaderNode(
          transformAffineV1,
          {
            m00: (cos * outW) / curW,
            m01: (sin * outH) / curW,
            tx: (curW / 2 - (cos * outW) / 2 - (sin * outH) / 2) / curW,
            m10: (-sin * outW) / curH,
            m11: (cos * outH) / curH,
            ty: (curH / 2 + (sin * outW) / 2 - (cos * outH) / 2) / curH
          },
          current,
          { outputWidth: outW, outputHeight: outH },
          context
        );
      }
    }

    return { output: current };
  }
}

/** Output handles ChannelsNode.process() emits. */
type ChannelsNodeOutputs = {
  output: ImageRef | ImageRef | ImageRefLike;
};

export class ChannelsNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Channels";
  static readonly title = "Channels";
  static readonly description =
    "Extract a single channel from an image as a grayscale preview.\n    image, channel, red, green, blue, alpha, luminance";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to extract a channel from."
  })
  declare image: ImageRefLike;

  @prop({
    type: "str",
    default: "luminance",
    title: "Channel",
    description: "Which channel to extract.",
    values: ["red", "green", "blue", "alpha", "luminance"]
  })
  declare channel: string;

  async process(
    context?: ProcessingContext
  ): Promise<ChannelsNodeOutputs> {
    const image = this.image;
    const channel = this.channel;

    if (channel === "luminance") {
      return {
        output: await runShaderNode(colorGrayscaleV1, { amount: 1 }, image, {}, context)
      };
    }
    const channelIndex: Record<string, number> = {
      red: 0,
      green: 1,
      blue: 2,
      alpha: 3
    };
    const from = channelIndex[channel];
    if (from === undefined) {
      // Unsupported channel — pass the source through unchanged.
      const { rgba, width, height } = await decodeRgba(image, context);
      return { output: width ? rawRgbaImageRef(rgba, width, height) : image };
    }
    // Broadcast the chosen channel onto R/G/B for a grayscale preview, keep alpha.
    const output = await runShaderNode(
      colorChannelShuffleV1,
      { rFrom: from, gFrom: from, bFrom: from, aFrom: 3 },
      image,
      {},
      context
    );
    return { output };
  }
}

/** Output handles BlurNode.process() emits. */
type BlurNodeOutputs = {
  output: ImageRef | ImageRefLike | ImageRef;
};

export class BlurNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Blur";
  static readonly title = "Blur";
  static readonly description =
    "Blur an image — Box, Gaussian, or horizontal Motion variants.\n    image, blur, gaussian, box, motion, filter";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to blur."
  })
  declare image: ImageRefLike;

  @prop({
    type: "str",
    default: "gaussian",
    title: "Type",
    description: "Blur algorithm: gaussian (smooth), box (boxcar), motion (horizontal streak).",
    values: ["gaussian", "box", "motion"]
  })
  declare blur_type: string;

  @prop({
    type: "int",
    default: 5,
    title: "Size",
    description: "Blur amount (0 = none, 100 = max).",
    min: 0,
    max: 100
  })
  declare size: number;

  async process(
    context?: ProcessingContext
  ): Promise<BlurNodeOutputs> {
    const image = this.image;
    const size = Math.max(0, Math.min(100, Math.round(this.size)));
    const blurType = this.blur_type;

    if (size <= 0) {
      const { rgba, width, height } = await decodeRgba(image, context);
      return { output: width ? rawRgbaImageRef(rgba, width, height) : image };
    }

    // Map the 0–100 "size" onto the gaussian shader's 0–20px kernel radius;
    // sigma tracks radius for a natural falloff.
    const radius = Math.min(20, Math.max(1, size / 5));
    const sigma = Math.max(0.5, radius * 0.6);

    if (blurType === "motion") {
      // Horizontal directional blur (single-axis gaussian).
      const output = await runShaderNode(
        blurGaussianV1,
        { radius, sigma, direction: d.vec2f(1, 0) },
        image,
        {},
        context
      );
      return { output };
    }

    // gaussian + box → isotropic separable (horizontal then vertical) blur.
    const output = await runRecipeNode(
      filtersBlurSeparableV1,
      { radius, sigma },
      image,
      {},
      context
    );
    return { output };
  }
}

/** Output handles LevelsNode.process() emits. */
type LevelsNodeOutputs = {
  output: ImageRefLike | ImageRef;
};

export class LevelsNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Levels";
  static readonly title = "Levels";
  static readonly description =
    "Adjust input black point, gamma, and white point per RGB channel.\n    image, levels, color, tone, curves";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to adjust."
  })
  declare image: ImageRefLike;

  @prop({
    type: "int",
    default: 0,
    title: "Red Black",
    description: "Red channel input black point (0–255).",
    min: 0,
    max: 255
  })
  declare r_black: number;

  @prop({
    type: "float",
    default: 1,
    title: "Red Gamma",
    description: "Red channel gamma (0.01–10).",
    min: 0.01,
    max: 10
  })
  declare r_gamma: number;

  @prop({
    type: "int",
    default: 255,
    title: "Red White",
    description: "Red channel input white point (0–255).",
    min: 0,
    max: 255
  })
  declare r_white: number;

  @prop({
    type: "int",
    default: 0,
    title: "Green Black",
    description: "Green channel input black point (0–255).",
    min: 0,
    max: 255
  })
  declare g_black: number;

  @prop({
    type: "float",
    default: 1,
    title: "Green Gamma",
    description: "Green channel gamma (0.01–10).",
    min: 0.01,
    max: 10
  })
  declare g_gamma: number;

  @prop({
    type: "int",
    default: 255,
    title: "Green White",
    description: "Green channel input white point (0–255).",
    min: 0,
    max: 255
  })
  declare g_white: number;

  @prop({
    type: "int",
    default: 0,
    title: "Blue Black",
    description: "Blue channel input black point (0–255).",
    min: 0,
    max: 255
  })
  declare b_black: number;

  @prop({
    type: "float",
    default: 1,
    title: "Blue Gamma",
    description: "Blue channel gamma (0.01–10).",
    min: 0.01,
    max: 10
  })
  declare b_gamma: number;

  @prop({
    type: "int",
    default: 255,
    title: "Blue White",
    description: "Blue channel input white point (0–255).",
    min: 0,
    max: 255
  })
  declare b_white: number;

  async process(
    context?: ProcessingContext
  ): Promise<LevelsNodeOutputs> {
    const image = this.image;
    const clamp255 = (n: number): number =>
      Math.max(0, Math.min(255, Math.round(n)));
    const clampGamma = (n: number): number => Math.max(0.01, Math.min(10, n));

    const rBlack = clamp255(this.r_black);
    const rWhite = clamp255(this.r_white);
    const rGamma = clampGamma(this.r_gamma);
    const gBlack = clamp255(this.g_black);
    const gWhite = clamp255(this.g_white);
    const gGamma = clampGamma(this.g_gamma);
    const bBlack = clamp255(this.b_black);
    const bWhite = clamp255(this.b_white);
    const bGamma = clampGamma(this.b_gamma);

    const { rgba, width, height } = await decodeRgba(image, context);
    if (!width || !height) return { output: image };

    const identity =
      rBlack === 0 && rWhite === 255 && rGamma === 1 &&
      gBlack === 0 && gWhite === 255 && gGamma === 1 &&
      bBlack === 0 && bWhite === 255 && bGamma === 1;
    if (identity) {
      return { output: rawRgbaImageRef(rgba, width, height) };
    }

    // The levels shader works in [0,1]; the node authors black/white in 0–255.
    const output = await runShaderNode(
      colorLevelsV1,
      {
        rBlack: rBlack / 255,
        rGamma,
        rWhite: rWhite / 255,
        gBlack: gBlack / 255,
        gGamma,
        gWhite: gWhite / 255,
        bBlack: bBlack / 255,
        bGamma,
        bWhite: bWhite / 255
      },
      image,
      {},
      context
    );
    return { output };
  }
}

type CompositorLayerState = {
  opacity: number;
  blend_mode: BlendMode;
  visible: boolean;
  /** Placement on the canvas, authored in the editor. Undefined → native. */
  transform?: LayerTransform2D;
};

function compositorLayerTransform(raw: unknown): LayerTransform2D | undefined {
  if (!isObjectLike(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, fallback: number): number =>
    isFiniteNumber(v) ? v : fallback;
  // A persisted transform must at least pin a position; scale defaults to 1.
  if (!isNumber(r.x) || !isNumber(r.y)) return undefined;
  return {
    x: r.x,
    y: r.y,
    scaleX: num(r.scaleX, 1),
    scaleY: num(r.scaleY, 1),
    rotation: num(r.rotation, 0)
  };
}

function compositorLayerState(raw: unknown): CompositorLayerState {
  const r = (raw ?? {}) as Record<string, unknown>;
  const opacity =
    isNumber(r.opacity) ? Math.max(0, Math.min(1, r.opacity)) : 1;
  const visible = r.visible === undefined ? true : !!r.visible;
  // Stored values are canonical blend modes; the legacy "over" name still
  // resolves to "normal" via coerceBlendMode.
  return {
    opacity,
    blend_mode: coerceBlendMode(isString(r.blend_mode) ? r.blend_mode : undefined),
    visible,
    transform: compositorLayerTransform(r.transform)
  };
}

/**
 * Compositor — stacks multiple image layers with per-layer opacity and
 * blend mode. Dynamic image inputs are named `image_0`, `image_1`, ...;
 * the lowest-index input is the top (frontmost) layer, subsequent layers
 * are composited behind it. Per-layer state lives in the `layers` list,
 * indexed positionally against the sorted image inputs. Hidden /
 * zero-opacity layers are skipped.
 *
 * Compositing runs on the GPU through the shared WebGPULayerCompositor (the
 * same engine the sketch editor and timeline preview use), via Node.js Dawn —
 * the blend math is identical to the browser path. WebGPU is required; there
 * is no CPU fallback. Sharp is used only as the codec layer: decode each layer
 * to straight-alpha RGBA on the way in, encode the composite to PNG on the
 * way out.
 */
/** Output handles CompositorNode.process() emits. */
type CompositorNodeOutputs = {
  output: ImageRef;
};

export class CompositorNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Compositor";
  static readonly title = "Compositor";
  static readonly description =
    "Composite multiple image layers with per-layer opacity and blend mode.\n    image, compositor, blend, layers, mask";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly supportsDynamicInputs = true;
  static readonly inlineFields = [];
  static readonly inputFields = [];

  @prop({
    type: "list",
    default: [],
    title: "Layers",
    description:
      "Per-layer state (positional): { opacity, blend_mode, visible, transform }."
  })
  declare layers: unknown;

  @prop({
    type: "int",
    default: 0,
    title: "Canvas width",
    description:
      "Composite canvas width in pixels. 0 → use the first visible layer's width."
  })
  declare canvas_width: number;

  @prop({
    type: "int",
    default: 0,
    title: "Canvas height",
    description:
      "Composite canvas height in pixels. 0 → use the first visible layer's height."
  })
  declare canvas_height: number;

  async process(
    context?: ProcessingContext
  ): Promise<CompositorNodeOutputs> {
    type LayerInput = {
      index: number;
      image: ImageRefLike;
      state: CompositorLayerState;
    };
    const layerStates = Array.isArray(this.layers) ? this.layers : [];

    // Collect dynamic image_N inputs, sorted ascending by N. Position in
    // that sorted list is the index into `layers` for per-layer state.
    const collected: { index: number; image: ImageRefLike }[] = [];
    for (const [key, value] of this.dynamicProps) {
      const m = /^image_(\d+)$/.exec(key);
      if (!m || !isObjectLike(value)) continue;
      collected.push({ index: Number(m[1]), image: value as ImageRefLike });
    }
    collected.sort((a, b) => a.index - b.index);

    const inputs: LayerInput[] = collected.map((c, i) => ({
      ...c,
      state: compositorLayerState(layerStates[i])
    }));

    const visible = inputs.filter(
      (l) => l.state.visible && l.state.opacity > 0
    );

    if (visible.length === 0) {
      return {
        output: imageRef(new Uint8Array(), {
          uri: "",
          width: undefined,
          height: undefined
        })
      };
    }

    // Decode each visible layer to straight-alpha RGBA. Each layer is placed
    // by its authored transform (default: top-left at the canvas origin).
    const decoded: {
      rgba: Uint8Array;
      width: number;
      height: number;
      opacity: number;
      blendModeId: number;
      transform?: LayerTransform2D;
    }[] = [];
    for (const layer of visible) {
      try {
        // Reuses an upstream GPU op's raw RGBA when present (skips the PNG
        // decode); otherwise decodes the encoded bytes.
        const { rgba, width, height } = await decodeRgba(layer.image, context);
        if (rgba.length === 0) continue;
        decoded.push({
          rgba,
          width,
          height,
          opacity: layer.state.opacity,
          blendModeId: blendModeGpuId(layer.state.blend_mode),
          transform: layer.state.transform
        });
      } catch (err) {
        // Undecodable input → skip this layer, keep the rest of the stack.
        console.warn("CompositorNode: failed to decode layer, skipping.", err);
      }
    }

    if (decoded.length === 0) {
      return {
        output: imageRef(new Uint8Array(), {
          uri: "",
          width: undefined,
          height: undefined
        })
      };
    }

    // Canvas size: explicit props win; otherwise the top (first) layer's size.
    const canvasWidth =
      Number(this.canvas_width) > 0
        ? Math.floor(Number(this.canvas_width))
        : decoded[0].width;
    const canvasHeight =
      Number(this.canvas_height) > 0
        ? Math.floor(Number(this.canvas_height))
        : decoded[0].height;

    // Reverse so that image_0 (top input handle) is composited last (on top).
    decoded.reverse();

    // Composite on the GPU through the shared headless layer compositor (the
    // same engine the sketch editor and timeline preview use). Node uses the
    // cached Dawn device; the browser acquires a navigator.gpu device.
    let result;
    if (IS_NODE) {
      result = await compositeImageLayers(decoded, canvasWidth, canvasHeight);
    } else {
      const { compositeLayersHeadless } = await import(
        "@nodetool-ai/gpu/webgpu"
      );
      const ctx = await getGpuContext();
      result = await compositeLayersHeadless(
        ctx.device,
        decoded,
        canvasWidth,
        canvasHeight
      );
    }

    // Emit raw RGBA as the in-flight format — no eager PNG encode. An adjacent
    // GPU op reuses the pixels directly; any boundary that needs a portable
    // image (client preview, save, Python bridge) encodes to PNG lazily.
    return {
      output: rawRgbaImageRef(result.rgba, result.width, result.height)
    };
  }
}

/**
 * Painter — paint an alpha mask atop a source image. The mask is
 * authored interactively in the web UI; `mask_data` carries a base64
 * PNG of the painted mask (alpha == painted opacity). On execution we
 * decode `mask_data` into an image output (the mask itself) and emit
 * the source image alongside for downstream pipelines.
 *
 * Plan §9.E9 / §12. Standalone (not an extension of the sketch node) so
 * the bespoke body stays focused on the paint-on-image workflow.
 */
/** Output handles PainterNode.process() emits. */
type PainterNodeOutputs = {
  mask: ImageRef;
  image: ImageRef | { uri?: string; data?: Uint8Array | string; mimeType?: string; width?: number; height?: number };
};

export class PainterNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Painter";
  static readonly title = "Painter";
  static readonly description =
    "Paint an alpha mask on top of an image and output the mask.\n    image, painter, mask, brush, paint";
  static readonly metadataOutputTypes = {
    mask: "image",
    image: "image"
  };
  static readonly inlineFields = ["mask_data"];
  static readonly inputFields = ["image"];
  static readonly platforms = NODE_ONLY;

  @prop({
    type: "image",
    required: false,
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "Source image painted on (passed through to output)."
  })
  declare image: ImageRefLike;

  @prop({
    type: "str",
    default: "",
    title: "Mask data",
    description:
      "Base64-encoded PNG of the painted alpha mask. Managed by the UI.",
    json_schema_extra: { hidden_in_inspector: true }
  })
  declare mask_data: unknown;

  @prop({
    type: "int",
    default: 512,
    title: "Canvas width",
    description:
      "Width of the paint canvas in pixels. Overwritten by the source image's width when an image is set."
  })
  declare canvas_width: number;

  @prop({
    type: "int",
    default: 512,
    title: "Canvas height",
    description:
      "Height of the paint canvas in pixels. Overwritten by the source image's height when an image is set."
  })
  declare canvas_height: number;

  async process(
    context?: ProcessingContext
  ): Promise<PainterNodeOutputs> {
    const image = this.image;

    // Pass the source image through (resolved bytes if available) so
    // downstream nodes that want the original image can branch off the
    // Painter without re-loading the asset.
    const imageBytes = await imageBytesAsync(image, context);
    const imageOut = imageBytes.length > 0
      ? imageRef(imageBytes, {
          uri: image.uri ?? "",
          width: image.width ?? undefined,
          height: image.height ?? undefined
        })
      : { ...image };

    // Decode the painted mask. Empty mask_data → blank mask matching
    // image dimensions (alpha = 0 everywhere).
    const maskStr = isString(this.mask_data) ? this.mask_data : "";
    const maskBytes = toBytes(maskStr);

    if (maskBytes.length === 0) {
      // Fall back to a transparent canvas. Prefer the source image's
      // dimensions; otherwise use the user-configured canvas size; finally
      // 1×1 if nothing is known.
      const w = Math.max(1, image.width ?? this.canvas_width);
      const h = Math.max(1, image.height ?? this.canvas_height);
      try {
        const sharp = await loadSharp();
        if (!sharp) throw new Error(SHARP_UNAVAILABLE_MESSAGE);
        const blank = await sharp({
          create: {
            width: w,
            height: h,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 0 }
          }
        })
          .png()
          .toBuffer();
        const meta = await metadataFor(blank);
        return {
          mask: imageRef(blank, {
            uri: "",
            mimeType: "image/png",
            width: meta.width,
            height: meta.height
          }),
          image: imageOut
        };
      } catch {
        return {
          mask: imageRef(new Uint8Array(), { uri: "" }),
          image: imageOut
        };
      }
    }

    // Re-encode the mask as PNG to normalize and pick up dimensions.
    try {
      const sharp = await loadSharp();
      if (!sharp) throw new Error(SHARP_UNAVAILABLE_MESSAGE);
      const out = await sharp(maskBytes, { failOn: "none" })
        .png()
        .toBuffer();
      const meta = await metadataFor(out);
      return {
        mask: imageRef(out, {
          uri: "",
          mimeType: "image/png",
          width: meta.width,
          height: meta.height
        }),
        image: imageOut
      };
    } catch {
      return {
        mask: imageRef(maskBytes, { uri: "" }),
        image: imageOut
      };
    }
  }
}

/** Output handles UpscaleImageNode.process() emits. */
type UpscaleImageNodeOutputs = {
  output: ImageRef;
};

export class UpscaleImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Upscale";
  static readonly body = "content_card";
  static readonly title = "Upscale Image";
  static readonly description =
    "Increase the resolution and detail of an image using any supported upscaling provider.\n    image, upscale, super-resolution, enhance, AI";
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "fal_ai",
      id: "fal-ai/clarity-upscaler",
      name: "Clarity Upscaler",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The upscaling model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: { type: "image", uri: "", asset_id: null, data: null, metadata: null },
    title: "Image",
    description: "Input image to upscale"
  })
  declare image: ImageRefLike;

  @prop({
    type: "int",
    default: 2,
    title: "Scale",
    description: "Target magnification factor",
    values: [2, 4]
  })
  declare scale: 2 | 4;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "Optional guidance prompt for creative upscalers"
  })
  declare prompt: string;

  async process(context?: ProcessingContext): Promise<UpscaleImageNodeOutputs> {
    const image = this.image;
    const bytes = await imageBytesAsync(image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for image upscaling.");
    }
    const output = (await context.runProviderPrediction({
      provider: providerId,
      capability: "upscale_image",
      model: modelId,
      params: {
        image: bytes,
        scale: this.scale,
        prompt: this.prompt || undefined
      }
    })) as Uint8Array;
    const meta = await metadataFor(output);
    return {
      output: imageRef(output, {
        mimeType: inferImageMime(image.uri, output),
        width: meta.width,
        height: meta.height
      })
    };
  }
}

/** Output handles RemoveBackgroundNode.process() emits. */
type RemoveBackgroundNodeOutputs = {
  output: ImageRef;
};

export class RemoveBackgroundNode extends BaseNode {
  static readonly nodeType = "nodetool.image.RemoveBackground";
  static readonly body = "content_card";
  static readonly title = "Remove Background";
  static readonly description =
    "Remove the background from an image, returning a cutout with transparency.\n    image, background, remove, matte, cutout, AI";
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "fal_ai",
      id: "fal-ai/bria/background/remove",
      name: "Bria Background Remove",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The background-removal model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: { type: "image", uri: "", asset_id: null, data: null, metadata: null },
    title: "Image",
    description: "Input image to remove the background from"
  })
  declare image: ImageRefLike;

  async process(context?: ProcessingContext): Promise<RemoveBackgroundNodeOutputs> {
    const image = this.image;
    const bytes = await imageBytesAsync(image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for background removal.");
    }
    const output = (await context.runProviderPrediction({
      provider: providerId,
      capability: "remove_background",
      model: modelId,
      params: { image: bytes }
    })) as Uint8Array;
    const meta = await metadataFor(output);
    return {
      output: imageRef(output, {
        mimeType: inferImageMime(image.uri, output),
        width: meta.width,
        height: meta.height
      })
    };
  }
}

/** Output handles EstimateDepthNode.process() emits. */
type EstimateDepthNodeOutputs = {
  output: ImageRef;
};

export class EstimateDepthNode extends BaseNode {
  static readonly nodeType = "nodetool.image.EstimateDepth";
  static readonly body = "content_card";
  static readonly title = "Estimate Depth";
  static readonly description =
    "Estimate a depth map from an image. Brighter pixels are nearer to the camera.\n    image, depth, depth map, 3D, estimation, AI";
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "transformers_js",
      id: "onnx-community/depth-anything-v2-small",
      name: "Depth Anything v2 Small",
      path: null,
      supported_tasks: ["estimate_depth"]
    },
    title: "Model",
    description: "The depth-estimation model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: { type: "image", uri: "", asset_id: null, data: null, metadata: null },
    title: "Image",
    description: "Input image to estimate depth from"
  })
  declare image: ImageRefLike;

  async process(context?: ProcessingContext): Promise<EstimateDepthNodeOutputs> {
    const bytes = await imageBytesAsync(this.image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for depth estimation.");
    }
    const output = (await context.runProviderPrediction({
      provider: providerId,
      capability: "estimate_depth",
      model: modelId,
      params: { image: bytes }
    })) as Uint8Array;
    const meta = await metadataFor(output);
    return {
      output: imageRef(output, {
        mimeType: "image/png",
        width: meta.width,
        height: meta.height
      })
    };
  }
}

/** Output handles RelightImageNode.process() emits. */
type RelightImageNodeOutputs = {
  output: ImageRef;
};

export class RelightImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Relight";
  static readonly body = "content_card";
  static readonly title = "Relight Image";
  static readonly description =
    "Re-light a subject according to a text prompt using any supported image-editing model.\n    image, relight, lighting, AI, image-to-image";
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inlineFields = [];
  static readonly inputFields = ["image", "prompt"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "fal_ai",
      id: "fal-ai/image-apps-v2/relighting",
      name: "Relight",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The image-editing or dedicated relighting model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: { type: "image", uri: "", asset_id: null, data: null, metadata: null },
    title: "Image",
    description: "Input image to relight"
  })
  declare image: ImageRefLike;

  @prop({
    type: "str",
    default: "studio lighting from the left",
    title: "Prompt",
    description: "Description of the desired lighting"
  })
  declare prompt: string;

  @prop({
    type: "str",
    default: "",
    title: "Negative Prompt",
    description: "Text prompt describing what to avoid"
  })
  declare negative_prompt: string;

  async process(context?: ProcessingContext): Promise<RelightImageNodeOutputs> {
    const image = this.image;
    const bytes = await imageBytesAsync(image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for image relighting.");
    }
    const output = (await context.runProviderPrediction({
      provider: providerId,
      capability: "image_to_image",
      model: modelId,
      params: {
        images: [bytes],
        prompt: this.prompt,
        negative_prompt: this.negative_prompt
      }
    })) as Uint8Array;
    const meta = await metadataFor(output);
    return {
      output: imageRef(output, {
        mimeType: inferImageMime(image.uri, output),
        width: meta.width,
        height: meta.height
      })
    };
  }
}

/** A `points` entry that names a pixel. */
function isSegmentPointLike(
  value: unknown
): value is { x: number; y: number; include?: unknown } {
  return isObjectLike(value) && isNumber(value.x) && isNumber(value.y);
}

/** A `box` value that names a rectangle. */
function isSegmentBoxLike(value: unknown): value is ImageBox {
  return (
    isObjectLike(value) &&
    isNumber(value.x) &&
    isNumber(value.y) &&
    isNumber(value.width) &&
    isNumber(value.height)
  );
}

/** The `points` property, keeping only entries that name a pixel. */
function segmentPoints(value: unknown): SegmentPoint[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const points = value
    .filter(isSegmentPointLike)
    .map(({ x, y, include }) => ({ x, y, include: include !== false }));
  return points.length > 0 ? points : undefined;
}

/** The `box` property, or undefined when it is the empty default. */
function segmentBox(value: unknown): ImageBox | undefined {
  return isSegmentBoxLike(value) ? value : undefined;
}

/** Output handles SegmentImageNode.process() emits. */
type SegmentImageNodeOutputs = {
  masks: ImageRef[];
  labels: string[];
  scores: number[];
};

export class SegmentImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Segment";
  static readonly body = "content_card";
  static readonly title = "Segment Image";
  static readonly description =
    "Find objects in an image and return one mask per object, using any supported segmentation provider.\n    image, segment, mask, sam, cutout, AI";
  static readonly metadataOutputTypes = {
    masks: "list[image]",
    labels: "list[str]",
    scores: "list[float]"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["image", "prompt"];

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "fal_ai",
      id: "fal-ai/sam-3-1/image",
      name: "SAM 3.1",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The segmentation model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: { type: "image", uri: "", asset_id: null, data: null, metadata: null },
    title: "Image",
    description: "Input image to segment"
  })
  declare image: ImageRefLike;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description:
      "The object to find, e.g. \"the red car\". Most models need this: a concept-driven model such as SAM 3.1 segments nothing without it, and ignores points and boxes. Leave it empty only for a model that finds objects on its own, such as fal-ai/sam2/auto-segment."
  })
  declare prompt: string;

  @prop({
    type: "list[dict]",
    default: [],
    title: "Points",
    description:
      "Clicks that point at one object, in source-image pixels: {x, y, include}. `include: false` marks a point that is NOT part of it."
  })
  declare points: Record<string, unknown>[];

  @prop({
    type: "dict",
    default: {},
    title: "Box",
    description:
      "A rectangle around one object, in source-image pixels: {x, y, width, height}"
  })
  declare box: Record<string, unknown>;

  @prop({
    type: "int",
    default: 3,
    title: "Max Masks",
    description: "Upper bound on how many masks to return"
  })
  declare max_masks: number;

  @prop({
    type: "float",
    default: 0,
    title: "Min Confidence",
    description: "Drop masks the model scores below this (0 = keep every mask)"
  })
  declare min_confidence: number;

  async process(context?: ProcessingContext): Promise<SegmentImageNodeOutputs> {
    const image = this.image;
    const bytes = await imageBytesAsync(image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for image segmentation.");
    }
    const minConfidence = this.min_confidence;
    const found = (await context.runProviderPrediction({
      provider: providerId,
      capability: "segment_image",
      model: modelId,
      params: {
        image: bytes,
        prompt: this.prompt || undefined,
        points: segmentPoints(this.points),
        box: segmentBox(this.box),
        max_masks: this.max_masks || undefined,
        // 0 is "keep every mask", not a threshold to send.
        min_confidence: minConfidence > 0 ? minConfidence : undefined
      }
    })) as ImageSegmentationMask[];

    return {
      masks: found.map((entry) =>
        imageRef(entry.mask, {
          mimeType: entry.mimeType,
          width: entry.width ?? undefined,
          height: entry.height ?? undefined
        })
      ),
      // Positional: the label and score at index i belong to mask i, so an
      // unlabeled or unscored mask keeps its slot rather than shifting the rest.
      labels: found.map((entry, index) => entry.label ?? `Object ${index + 1}`),
      scores: found.map((entry) => entry.confidence ?? 0)
    };
  }
}

/** Output handles VectorizeImageNode.process() emits. */
type VectorizeImageNodeOutputs = {
  output: { content: string };
};

export class VectorizeImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.Vectorize";
  static readonly body = "content_card";
  static readonly title = "Vectorize Image";
  static readonly description =
    "Convert a raster image into a scalable vector (SVG) using any supported vectorization provider.\n    image, vector, svg, vectorize, trace, AI";
  static readonly metadataOutputTypes = { output: "svg_element" };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image_model",
    default: {
      type: "image_model",
      provider: "fal_ai",
      id: "fal-ai/recraft/vectorize",
      name: "Recraft Vectorize",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The vectorization model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: { type: "image", uri: "", asset_id: null, data: null, metadata: null },
    title: "Image",
    description: "Input image to vectorize"
  })
  declare image: ImageRefLike;

  async process(context?: ProcessingContext): Promise<VectorizeImageNodeOutputs> {
    const image = this.image;
    const bytes = await imageBytesAsync(image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for image vectorization.");
    }
    const output = (await context.runProviderPrediction({
      provider: providerId,
      capability: "vectorize_image",
      model: modelId,
      params: { image: bytes }
    })) as Uint8Array;
    return { output: { content: new TextDecoder().decode(output) } };
  }
}

/**
 * The default `image_model` for the tasks only Nano Banana 3 runs so far. The
 * picker swaps in any other model that declares the task.
 */
function nanoBanana3Model(task: string): ImageModel {
  return {
    type: "image_model",
    provider: "gemini",
    id: "gemini-nano-banana-3",
    name: "Nano Banana 3",
    path: null,
    supported_tasks: [task]
  } as ImageModel;
}

const EMPTY_IMAGE_REF = {
  type: "image",
  uri: "",
  asset_id: null,
  data: null,
  metadata: null
} as const;

/** The bytes of every connected image in a list, skipping empty entries. */
async function imageListBytes(
  images: unknown,
  context?: ProcessingContext
): Promise<Uint8Array[]> {
  const bytes = await Promise.all(
    normalizeImageList(images).map((img) => imageBytesAsync(img, context))
  );
  return bytes.filter((b) => b.length > 0);
}

/** An output image ref with its size read from the bytes. */
async function outputImageRef(bytes: Uint8Array): Promise<ImageRef> {
  const meta = await metadataFor(bytes);
  return imageRef(bytes, {
    mimeType: inferImageMime(undefined, bytes),
    width: meta.width,
    height: meta.height
  });
}

/** Output handles GenerateLayeredSvgNode.process() emits. */
type GenerateLayeredSvgNodeOutputs = {
  output: { content: string };
  preview: ImageRef | null;
  description: string;
};

export class GenerateLayeredSvgNode extends BaseNode {
  static readonly nodeType = "nodetool.image.GenerateLayeredSvg";
  static readonly title = "Generate Layered SVG";
  static readonly description =
    "Generate an editable SVG with separate layers, live text and embedded images from a prompt, using any model with the SVG layering task.\n    image, svg, vector, layers, illustration, AI";
  static readonly metadataOutputTypes = {
    output: "svg_element",
    preview: "image",
    description: "str"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["prompt", "images"];
  static readonly primaryOutput = "output";

  @prop({
    type: "image_model",
    default: nanoBanana3Model("svg_layering"),
    title: "Model",
    description: "The SVG layering model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "What the SVG should show"
  })
  declare prompt: string;

  @prop({
    type: "list[image]",
    default: [],
    title: "Reference Images",
    description: "Optional images the design should follow"
  })
  declare images: ImageRefLike[];

  @prop({
    type: "str",
    default: "1:1",
    title: "Aspect Ratio",
    description: "Aspect ratio of the SVG canvas",
    values: IMAGE_ASPECT_RATIO_VALUES,
    json_schema_extra: { type: "media_aspect_ratio_image" }
  })
  declare aspect_ratio: string;

  @prop({
    type: "str",
    default: "1K",
    title: "Resolution",
    description: "Size tier of the canvas and the embedded images",
    values: IMAGE_RESOLUTION_VALUES,
    json_schema_extra: { type: "media_resolution_image" }
  })
  declare resolution: string;

  async process(context?: ProcessingContext): Promise<GenerateLayeredSvgNodeOutputs> {
    if (!this.prompt.trim()) throw new Error("The input prompt cannot be empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for SVG layering.");
    }
    const result = (await context.runProviderPrediction({
      provider: providerId,
      capability: "svg_layering",
      model: modelId,
      params: {
        prompt: this.prompt,
        images: await imageListBytes(this.images, context),
        aspect_ratio: this.aspect_ratio,
        resolution: this.resolution
      }
    })) as SvgLayeringResult;
    return {
      output: { content: new TextDecoder().decode(result.data) },
      preview: result.preview?.length ? await outputImageRef(result.preview) : null,
      description: result.description ?? ""
    };
  }
}

/** Output handles VideoToImageNode.process() emits. */
type VideoToImageNodeOutputs = {
  output: ImageRef;
};

export class VideoToImageNode extends BaseNode {
  static readonly nodeType = "nodetool.image.VideoToImage";
  static readonly body = "content_card";
  static readonly title = "Video To Image";
  static readonly description =
    "Make an image from what happens in a video, such as a key moment, a storyboard or a poster, using any model with the video-to-image task.\n    image, video, video-to-image, frame, storyboard, thumbnail, AI";
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inlineFields = [];
  static readonly inputFields = ["video", "prompt", "images"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: nanoBanana3Model("video_to_image"),
    title: "Model",
    description: "The video-to-image model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "video",
    default: { type: "video", uri: "", asset_id: null, data: null, metadata: null },
    title: "Video",
    description: "The video to read"
  })
  declare video: ImageRefLike;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "The image to make from the video"
  })
  declare prompt: string;

  @prop({
    type: "list[image]",
    default: [],
    title: "Reference Images",
    description: "Optional images to guide the style or subject"
  })
  declare images: ImageRefLike[];

  @prop({
    type: "str",
    default: "16:9",
    title: "Aspect Ratio",
    description: "Aspect ratio of the output image",
    values: IMAGE_ASPECT_RATIO_VALUES,
    json_schema_extra: { type: "media_aspect_ratio_image" }
  })
  declare aspect_ratio: string;

  @prop({
    type: "str",
    default: "1K",
    title: "Resolution",
    description: "Output resolution (short edge in pixels)",
    values: IMAGE_RESOLUTION_VALUES,
    json_schema_extra: { type: "media_resolution_image" }
  })
  declare resolution: string;

  async process(context?: ProcessingContext): Promise<VideoToImageNodeOutputs> {
    if (!this.prompt.trim()) throw new Error("The input prompt cannot be empty.");
    const video = isObjectLike(this.video)
      ? await loadMediaRefBytes(this.video, context)
      : null;
    if (!video?.length) throw new Error("The input video is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for video-to-image generation.");
    }
    const output = (await context.runProviderPrediction({
      provider: providerId,
      capability: "video_to_image",
      model: modelId,
      params: {
        video,
        prompt: this.prompt,
        images: await imageListBytes(this.images, context),
        aspect_ratio: this.aspect_ratio,
        resolution: this.resolution
      }
    })) as Uint8Array;
    return { output: await outputImageRef(output) };
  }
}

/** Output handles DecomposeLayersNode.process() emits. */
type DecomposeLayersNodeOutputs = {
  layers: ImageRef[];
};

export class DecomposeLayersNode extends BaseNode {
  static readonly nodeType = "nodetool.image.DecomposeLayers";
  static readonly title = "Decompose Layers";
  static readonly description =
    "Split an image into full-canvas layers, background first, each later layer on transparency, using any model with the layer decomposition task.\n    image, layers, decomposition, separate, psd, AI";
  static readonly metadataOutputTypes = { layers: "list[image]" };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];

  @prop({
    type: "image_model",
    default: nanoBanana3Model("layer_decomposition"),
    title: "Model",
    description: "The layer decomposition model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Image",
    description: "The image to split"
  })
  declare image: ImageRefLike;

  @prop({
    type: "list[str]",
    default: [],
    title: "Layers",
    description:
      "Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count."
  })
  declare layers: string[];

  @prop({
    type: "int",
    default: 4,
    title: "Number Of Layers",
    description: "How many layers to make when no names are given",
    min: 3,
    max: 6
  })
  declare num_layers: number;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "Optional extra instructions"
  })
  declare prompt: string;

  async process(context?: ProcessingContext): Promise<DecomposeLayersNodeOutputs> {
    const bytes = await imageBytesAsync(this.image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for layer decomposition.");
    }
    const names = Array.isArray(this.layers)
      ? this.layers.filter(isString).map((s) => s.trim()).filter(Boolean)
      : [];
    const layers = (await context.runProviderPrediction({
      provider: providerId,
      capability: "layer_decomposition",
      model: modelId,
      params: {
        image: bytes,
        layers: names.length > 0 ? names : undefined,
        num_layers: names.length > 0 ? undefined : this.num_layers,
        prompt: this.prompt.trim() || undefined
      }
    })) as Uint8Array[];
    return { layers: await Promise.all(layers.map(outputImageRef)) };
  }
}

/** Output handles PerceptionMapNode.process() emits. */
type PerceptionMapNodeOutputs = {
  output: ImageRef;
  description: string;
};

export class PerceptionMapNode extends BaseNode {
  static readonly nodeType = "nodetool.image.PerceptionMap";
  static readonly body = "content_card";
  static readonly title = "Perception Map";
  static readonly description =
    "Read a per-pixel map off an image: metric depth, surface normals or an instance segmentation map, using any model with the dense perception task.\n    image, depth, normals, normal map, instance segmentation, perception, AI";
  static readonly metadataOutputTypes = { output: "image", description: "str" };
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];
  static readonly primaryOutput = "output";
  static readonly autoSaveAsset = true;

  @prop({
    type: "image_model",
    default: nanoBanana3Model("dense_perception"),
    title: "Model",
    description: "The dense perception model to use"
  })
  declare model: ImageModel;

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Image",
    description: "The image to analyse"
  })
  declare image: ImageRefLike;

  @prop({
    type: "enum",
    default: "metric_depth",
    title: "Map",
    description:
      "Metric depth (distance from the camera), surface normals (RGB = xyz) or instance segmentation (one color per object)",
    values: ["metric_depth", "surface_normals", "instance_segmentation"]
  })
  declare task: string;

  @prop({
    type: "str",
    default: "",
    title: "Target",
    description: "For instance segmentation, the kind of object to label, such as car"
  })
  declare target: string;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "Optional extra instructions"
  })
  declare prompt: string;

  async process(context?: ProcessingContext): Promise<PerceptionMapNodeOutputs> {
    const bytes = await imageBytesAsync(this.image, context);
    if (bytes.length === 0) throw new Error("The input image is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasProviderSupport(context, providerId, modelId)) {
      throw new Error("No provider available for dense perception.");
    }
    const result = (await context.runProviderPrediction({
      provider: providerId,
      capability: "dense_perception",
      model: modelId,
      params: {
        image: bytes,
        task: this.task,
        target: this.target.trim() || undefined,
        prompt: this.prompt.trim() || undefined
      }
    })) as DensePerceptionResult;
    return {
      output: await outputImageRef(result.data),
      description: result.description ?? ""
    };
  }
}

// GPU transform nodes: pure WebGPU pixel ops (no sharp) — runnable in the
// browser and rendered as media content cards.
const IMAGE_TRANSFORM_NODES = tagAsContentCard(
  tagAsBrowserGpu([
    PasteNode,
    ScaleNode,
    // The replacement for Scale/Resize/Fit. It was written, exported and
    // tested but never listed here, so `nodetool.image.ResizeImage` was not in
    // the registry and every `replacedBy` pointing at it named a node the
    // editor could not place.
    ResizeImageNode,
    ResizeNode,
    CanvasResizeNode,
    CropNode,
    FitNode,
    RotateAndFlipNode,
    ChannelsNode,
    BlurNode,
    LevelsNode,
    CompositorNode
  ])
);

// Non-browser nodes. `tagAsServer` declares node+workers+edge, but it skips any
// class that already declares `static platforms` — the filesystem/sharp-bound
// members below pin themselves to `NODE_ONLY` (they cannot run on the workers /
// edge V8 isolates: no fs, no native addons). The pure-JS list nodes
// (BatchToList, ImagesToList) and the provider/HTTP generation nodes
// (TextToImage, ImageToImage, Upscale, RemoveBackground, EstimateDepth,
// Relight, Vectorize, Segment)
// keep the full server set — they only touch sharp via metadataFor, which
// degrades to undefined dimensions off-Node.
const IMAGE_SERVER_NODES = tagAsServer([
  LoadImageFileNode,
  LoadImageFolderNode,
  LoadImageAssetsNode,
  SaveImageNode,
  GetMetadataNode,
  BatchToListNode,
  ImagesToListNode,
  PainterNode,
  TextToImageNode,
  ImageToImageNode,
  UpscaleImageNode,
  RemoveBackgroundNode,
  EstimateDepthNode,
  RelightImageNode,
  VectorizeImageNode,
  SegmentImageNode,
  GenerateLayeredSvgNode,
  VideoToImageNode,
  DecomposeLayersNode,
  PerceptionMapNode
]);

export const IMAGE_NODES = [
  ...IMAGE_TRANSFORM_NODES,
  ...IMAGE_SERVER_NODES
];
