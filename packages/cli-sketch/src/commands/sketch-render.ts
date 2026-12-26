/**
 * `nodetool sketch render` — render a sketch to a PNG or a layered PSD with
 * the editor's compositing rules, from an image-document JSON file or an
 * `image_documents` row id.
 *
 * The renderer is `@nodetool-ai/agents/sketch-render`, the one behind the
 * `render_sketch` capability. Layer images stored as `asset://` resolve
 * through the local asset store, which opens only when a layer needs it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { Command } from "commander";
import type { HeadlessSketchRenderOptions } from "@nodetool-ai/agents/sketch-render";
import { printCommandError } from "@nodetool-ai/pack-manager/command-errors";
import type { ImageDocumentRecord } from "../sketch-debug/target.js";
import { isFiniteNumber, isRecord } from "@nodetool-ai/cli-common/predicates";
import { trimHyphens } from "@nodetool-ai/cli-common/trimHyphens";

export interface SketchRenderCliOptions {
  out?: string;
  format?: string;
  width?: string;
  height?: string;
  background?: string;
  layer?: string;
  mask?: boolean;
  json?: boolean;
}

/** A positive integer flag, or undefined when it was not given. */
export function parseDimension(name: string, value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive whole number of pixels, not "${value}".`);
  }
  return parsed;
}

/**
 * The format `--format` names, else the one the `--out` extension names, else
 * PNG. A `.png` or `.psd` file name that disagrees with `--format` is refused,
 * since the bytes would not match the extension.
 */
export function resolveRenderFormat(format: string | undefined, out: string | undefined): "png" | "psd" {
  const matched = /\.(png|psd)$/i.exec(out ?? "")?.[1]?.toLowerCase();
  const extension = matched === "png" || matched === "psd" ? matched : undefined;
  if (format === undefined) {
    return extension ?? "png";
  }
  if (format !== "png" && format !== "psd") {
    throw new Error(`--format must be png or psd, not "${format}".`);
  }
  if (extension && extension !== format) {
    throw new Error(`--out ${out} names a .${extension} file, but --format is ${format}.`);
  }
  return format;
}

/** `<name>.png` or `<name>.psd` beside the working directory. */
export function defaultOutputPath(ref: string, format: "png" | "psd", label: string | undefined): string {
  const base = trimHyphens((label ?? ref.replace(/\.json$/i, "").split(/[\\/]/).pop() ?? "sketch")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-"));
  return `${base || "sketch"}.${format}`;
}

const RUNTIME_SCRATCH_PREFIXES = ["temp/", "assets/"] as const;
const WORKSPACE_OFFLINE_KEY = "workspace_offline";
const CONTENT_TYPE_TO_EXTENSION = new Map<string, string>([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/gif", "gif"],
  ["image/svg+xml", "svg"],
  ["image/webp", "webp"],
  ["image/tiff", "tiff"],
  ["image/bmp", "bmp"]
]);

function expectedAssetFileName(assetId: string, contentType: string): string {
  const semi = contentType.indexOf(";");
  const base = (semi === -1 ? contentType : contentType.slice(0, semi))
    .trim()
    .toLowerCase();
  const extension = CONTENT_TYPE_TO_EXTENSION.get(base) ?? "bin";
  return `${assetId}.${extension}`;
}

function isRuntimeScratchKey(key: string): boolean {
  const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "");
  return RUNTIME_SCRATCH_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** The fields needed to locate an asset's file in a project folder or external path. */
export interface LocalAssetLookupRow {
  id: string;
  user_id: string;
  project_id: string;
  content_type: string;
  workspace_path: string | null;
  external_path: string | null;
  metadata: {
    workspace_offline?: boolean;
    external_size?: number;
    external_mtime?: number;
  } | null;
}

/** Dependencies for {@link createLocalAssetPathLookup}. */
export interface LocalAssetPathLookupDeps {
  findAsset?: (owner: string, assetId: string) => Promise<LocalAssetLookupRow | null>;
  resolveProjectFile?: (asset: LocalAssetLookupRow) => Promise<string | null>;
}

async function verifyExternalFile(asset: LocalAssetLookupRow): Promise<string | null> {
  const externalPath = asset.external_path;
  if (!externalPath) {
    return null;
  }
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(externalPath);
  } catch {
    return null;
  }
  if (!info.isFile()) {
    return null;
  }
  const size = asset.metadata?.external_size;
  if (isFiniteNumber(size) && size !== info.size) {
    return null;
  }
  const mtime = asset.metadata?.external_mtime;
  if (isFiniteNumber(mtime) && Math.trunc(mtime) !== Math.trunc(info.mtimeMs)) {
    return null;
  }
  return externalPath;
}

async function resolveDefaultProjectFile(
  asset: LocalAssetLookupRow
): Promise<string | null> {
  if (!asset.workspace_path || asset.metadata?.workspace_offline === true) {
    return null;
  }
  const { resolveProjectWorkspace } = await import("@nodetool-ai/execution/service");
  const { NestedFolders } = await import("@nodetool-ai/runtime/workspace");
  const folder = await resolveProjectWorkspace(asset.project_id, asset.user_id);
  if (!folder.ok || !folder.workspace.localDir) {
    return null;
  }
  try {
    if (await new NestedFolders(folder.workspace).holds(asset.workspace_path)) {
      return null;
    }
    if (!(await folder.workspace.exists(asset.workspace_path))) {
      return null;
    }
    return await folder.workspace.materialize(asset.workspace_path);
  } catch {
    return null;
  }
}

async function findDefaultAsset(
  owner: string,
  assetId: string
): Promise<LocalAssetLookupRow | null> {
  const { Asset } = await import("@nodetool-ai/models");
  const row = await Asset.find(owner, assetId);
  if (!row) {
    return null;
  }
  const rawMeta = isRecord(row.metadata) ? row.metadata : null;
  const metadata: LocalAssetLookupRow["metadata"] = rawMeta
    ? {
        workspace_offline: rawMeta[WORKSPACE_OFFLINE_KEY] === true,
        external_size: isFiniteNumber(rawMeta["external_size"])
          ? rawMeta["external_size"]
          : undefined,
        external_mtime: isFiniteNumber(rawMeta["external_mtime"])
          ? rawMeta["external_mtime"]
          : undefined
      }
    : null;
  return {
    id: row.id,
    user_id: row.user_id,
    project_id: row.project_id,
    content_type: row.content_type,
    workspace_path: row.workspace_path,
    external_path: row.external_path,
    metadata
  };
}

/**
 * Resolve a missed asset storage key (`<owner>/<assetId>[.<ext>]`) to the
 * asset's local project-folder file or verified in-place external file.
 */
export function createLocalAssetPathLookup(
  deps: LocalAssetPathLookupDeps = {}
): (key: string) => Promise<string | null> {
  const findAsset = deps.findAsset ?? findDefaultAsset;
  const resolveProjectFile = deps.resolveProjectFile ?? resolveDefaultProjectFile;

  return async (key: string): Promise<string | null> => {
    if (isRuntimeScratchKey(key)) {
      return null;
    }
    const { assetKeyOwner, normalizeStorageKey } =
      await import("@nodetool-ai/storage/storage-keys");
    const owner = assetKeyOwner(key);
    if (!owner) {
      return null;
    }
    const fileName = normalizeStorageKey(key).slice(owner.length + 1);
    if (!fileName || fileName.includes("/")) {
      return null;
    }
    const dot = fileName.lastIndexOf(".");
    const assetId = dot > 0 ? fileName.slice(0, dot) : fileName;
    let asset: LocalAssetLookupRow | null;
    try {
      asset = await findAsset(owner, assetId);
    } catch {
      return null;
    }
    if (!asset) {
      return null;
    }
    if (dot > 0 && fileName !== expectedAssetFileName(assetId, asset.content_type)) {
      return null;
    }
    if (asset.workspace_path && asset.metadata?.workspace_offline !== true) {
      const projectPath = await resolveProjectFile(asset);
      if (projectPath) {
        return projectPath;
      }
    }
    if (asset.id === assetId && asset.external_path) {
      return await verifyExternalFile(asset);
    }
    return null;
  };
}

/** Lazy local DB document loader with explicit teardown. */
export interface SketchDocumentLoaderHandle {
  loadDocument: (id: string) => Promise<ImageDocumentRecord | null>;
  closeDb: () => Promise<void>;
}

/** Lazy local image byte loader with explicit DB teardown. */
export interface LocalImageLoaderHandle {
  loadImageBytes: (uri: string) => Promise<Uint8Array>;
  closeDb: () => Promise<void>;
}

/** Bytes for an `asset://`, `package://`, or http(s) layer image, via a local processing context. */
export function localImageLoader(): LocalImageLoaderHandle {
  let context: Promise<import("@nodetool-ai/runtime").ProcessingContext> | undefined;
  let dbAttempted = false;
  const open = async (): Promise<import("@nodetool-ai/runtime").ProcessingContext> => {
    const { setupLocalDb } = await import("@nodetool-ai/cli-local/local-db");
    const { getDefaultAssetsPath } = await import("@nodetool-ai/config");
    const { ProcessingContext } = await import("@nodetool-ai/runtime");
    const { FileStorageAdapter } = await import("@nodetool-ai/storage");
    const { checkoutPackageAssetsDir } = await import("@nodetool-ai/cli-common/package-assets");
    dbAttempted = true;
    await setupLocalDb({ unlockSecrets: false });
    const packageAssets =
      process.env["NODETOOL_PACKAGE_ASSETS_DIR"] || checkoutPackageAssetsDir();
    const contextOptions: ConstructorParameters<typeof ProcessingContext>[0] = {
      jobId: `sketch-render-${Date.now()}`,
      workflowId: null,
      userId: "1",
      storage: new FileStorageAdapter(getDefaultAssetsPath(), {
        externalPathLookup: createLocalAssetPathLookup()
      })
    };
    if (packageAssets) {
      contextOptions.environment = {
        NODETOOL_PACKAGE_ASSETS_DIR: packageAssets
      };
    }
    return new ProcessingContext(contextOptions);
  };
  return {
    loadImageBytes: async (uri: string): Promise<Uint8Array> => {
      const { loadMediaRefBytes } = await import("@nodetool-ai/runtime");
      context ??= open();
      const bytes = await loadMediaRefBytes({ type: "image", uri }, await context, {
        allowLocalFile: false
      });
      if (!bytes || bytes.length === 0) {
        throw new Error(`${uri} could not be read`);
      }
      return bytes;
    },
    closeDb: async (): Promise<void> => {
      if (!dbAttempted) {
        return;
      }
      const { closeLocalDb } = await import("@nodetool-ai/cli-local/local-db");
      await closeLocalDb();
      dbAttempted = false;
    }
  };
}

/** What `sketch render` wrote, as `--json` prints it. */
export interface SketchRenderReport {
  target: { kind: "file" | "id"; ref: string; name?: string };
  out: string;
  format: "png" | "psd";
  width: number;
  height: number;
  canvas_width: number;
  canvas_height: number;
  bytes: number;
  layer_id?: string;
  layers: Array<{ id: string; name: string; type: string; drawn: boolean; issue?: string }>;
}

/** Resolve the target, render it, and write the output file. */
export async function runSketchRender(
  ref: string,
  opts: SketchRenderCliOptions,
  deps: {
    loadDocument: (id: string) => Promise<ImageDocumentRecord | null>;
    loadImageBytes?: (uri: string) => Promise<Uint8Array>;
  }
): Promise<SketchRenderReport> {
  if (opts.out !== undefined && opts.out.trim() === "") {
    throw new Error("--out must be a non-empty file path.");
  }
  const format = resolveRenderFormat(opts.format, opts.out);
  const { resolveSketchTarget } = await import("../sketch-debug/target.js");
  const { renderSketch } = await import("@nodetool-ai/agents/sketch-render");
  const resolved = await resolveSketchTarget(ref, { loadDocument: deps.loadDocument });
  const options: HeadlessSketchRenderOptions = {
    format,
    width: parseDimension("width", opts.width),
    height: parseDimension("height", opts.height),
    background: opts.background,
    layerId: opts.layer,
    mask: opts.mask === true,
    loadImageBytes: deps.loadImageBytes
  };
  const result = await renderSketch(resolved.raw, options);
  const out = opts.out ?? defaultOutputPath(ref, format, resolved.target.name);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, result.bytes);
  const report: SketchRenderReport = {
    target: resolved.target,
    out,
    format: result.format,
    width: result.width,
    height: result.height,
    canvas_width: result.canvasWidth,
    canvas_height: result.canvasHeight,
    bytes: result.bytes.length,
    layers: result.layers
  };
  if (result.layerId) {
    report.layer_id = result.layerId;
  }
  return report;
}

export function registerSketchRenderCommand(
  sketch: Command,
  createDocumentLoader: () => SketchDocumentLoaderHandle,
  createImageLoader: () => LocalImageLoaderHandle = localImageLoader
): void {
  sketch
    .command("render <sketch_id_or_file>")
    .description(
      "Render a sketch to a PNG, or a layered PSD, with the editor's compositing rules: visibility and groups, opacity, blend modes, transforms, effects, vector layers and placed images. Takes an image-document JSON file or an image_documents row id"
    )
    .option("-o, --out <file>", "Output file (default: <sketch name>.png or .psd in the working directory)")
    .option("--format <format>", "png or psd (default: from the --out extension, else png)")
    .option("--width <px>", "Output width. Alone, the height keeps the canvas aspect ratio. PNG only")
    .option("--height <px>", "Output height. Alone, the width keeps the canvas aspect ratio. PNG only")
    .option("--background <color>", "CSS color under the image (default: transparent). PNG only")
    .option("--layer <layer_id>", "Render one layer alone, without its opacity or blend mode. PNG only")
    .option("--mask", "Render the inpainting mask layer. PNG only")
    .option("--json", "Print the render report as JSON")
    .action(async (ref: string, opts: SketchRenderCliOptions) => {
      const docLoader = createDocumentLoader();
      const imageLoader = createImageLoader();
      let exitCode = 1;
      try {
        const report = await runSketchRender(ref, opts, {
          loadDocument: docLoader.loadDocument,
          loadImageBytes: imageLoader.loadImageBytes
        });
        const issues = report.layers.filter((layer) => layer.issue);
        if (opts.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(
            `Wrote ${report.out} (${report.width}x${report.height} ${report.format.toUpperCase()}, ${report.bytes} bytes)`
          );
          for (const layer of issues) {
            console.log(`  ${layer.name || layer.id}: ${layer.issue}`);
          }
        }
        exitCode = issues.some((layer) => !layer.drawn) ? 1 : 0;
      } catch (e) {
        exitCode = printCommandError(e, opts.json);
      } finally {
        await docLoader.closeDb();
        await imageLoader.closeDb();
      }
      process.exit(exitCode);
    });
}
