/**
 * `.nodetool` workflow bundle codec — a self-contained, portable archive of one
 * or more workflows plus the asset bytes they reference, for sharing workflows
 * as templates (offline file, import-by-URL, or upload to a hosted catalog).
 *
 * Layout (a zip):
 *   manifest.json        — format/version, nodetool version, workflow list,
 *                          asset checksums
 *   workflows/<file>.json — one per workflow (graph refs → `bundle://<file>`)
 *   assets/<file>        — content-addressed asset bytes (sha256 + ext), shared
 *                          and deduped across all workflows in the bundle
 *   thumbnail.jpg        — optional preview
 *
 * (v1 bundles used a single top-level `workflow.json`; `unpackWorkflowBundle`
 * still reads those.)
 *
 * Export rewrites per-install refs (`asset://`, `/api/storage/`) into
 * `bundle://<file>` and packs the bytes. Import resolves each `bundle://` ref
 * back to a concrete asset via a caller-supplied `storeAsset` (which decides
 * where the bytes land — user storage, a workspace, etc.) and rewrites the ref
 * to the returned uri. The codec itself is storage-agnostic and dependency-light
 * (fflate + node:crypto) so it can be reused server-side and, later, in the UI.
 */
import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { mimeTypeForPath } from "@nodetool-ai/protocol";
import {
  collectWorkflowAssets,
  mediaExtension,
  transformMediaRefs,
  type GraphJsonObject,
  type MediaRef,
  type WorkflowGraphLike
} from "./package-asset-export.js";
import { isString } from "@nodetool-ai/protocol";

export const WORKFLOW_BUNDLE_SCHEME = "bundle://";
export const WORKFLOW_BUNDLE_FORMAT = "nodetool-workflow-bundle";
export const WORKFLOW_BUNDLE_VERSION = 2;

export interface WorkflowBundleManifest {
  format: typeof WORKFLOW_BUNDLE_FORMAT;
  version: number;
  nodetool_version?: string;
  created_at: string;
  workflows: Array<{ file: string; name: string }>;
  assets: Array<{ file: string; bytes: number; sha256: string }>;
  thumbnail?: string | null;
}

/** The workflow payload carried in a bundle (no per-user/db fields). */
export interface BundledWorkflow {
  id?: string;
  name: string;
  description?: string;
  tags?: string[];
  run_mode?: string | null;
  settings?: GraphJsonObject | null;
  graph: WorkflowGraphLike;
}

export interface PackWorkflowsBundleOptions {
  workflows: BundledWorkflow[];
  /** Resolve bytes for a referenced asset (`asset://`/`/api/storage/` uri). */
  fetchAssetBytes: (ref: string) => Promise<Uint8Array | null>;
  /** Also embed http(s) and local-file refs. Off by default. */
  includeRemote?: boolean;
  nodetoolVersion?: string;
  thumbnail?: Uint8Array | null;
}

export interface PackBundleOptions {
  workflow: BundledWorkflow;
  fetchAssetBytes: (ref: string) => Promise<Uint8Array | null>;
  includeRemote?: boolean;
  nodetoolVersion?: string;
  thumbnail?: Uint8Array | null;
}

export interface PackBundleResult {
  bytes: Uint8Array;
  manifest: WorkflowBundleManifest;
  /** Refs that looked embeddable but could not be resolved (left as-is). */
  skipped: string[];
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sanitizeFileBase(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "");
  return cleaned || "workflow";
}

/** A unique `workflows/<file>.json` name, disambiguated against `used`. */
function uniqueWorkflowFile(
  workflow: BundledWorkflow,
  index: number,
  used: Set<string>
): string {
  const base = sanitizeFileBase(
    workflow.id || workflow.name || `workflow-${index + 1}`
  );
  let candidate = `${base}.json`;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}.json`;
    n += 1;
  }
  return candidate;
}

/** Build a `.nodetool` zip from one or more workflows, embedding their assets. */
export async function packWorkflowsBundle(
  options: PackWorkflowsBundleOptions
): Promise<PackBundleResult> {
  // Resolve each source at most once, even when shared across workflows.
  const memo = new Map<string, Promise<Uint8Array | null>>();
  const fetchAssetBytes = (ref: string): Promise<Uint8Array | null> => {
    let pending = memo.get(ref);
    if (!pending) {
      pending = options.fetchAssetBytes(ref);
      memo.set(ref, pending);
    }
    return pending;
  };

  const files: Record<string, Uint8Array> = {};
  const manifestAssets: WorkflowBundleManifest["assets"] = [];
  const manifestWorkflows: WorkflowBundleManifest["workflows"] = [];
  const seenAssetFiles = new Set<string>();
  const usedWorkflowFiles = new Set<string>();
  const skipped = new Set<string>();

  const collectOptions: Parameters<typeof collectWorkflowAssets>[1] = {
    fetchAssetBytes,
    fileNameFor: ({ source, bytes, refType }) =>
      `${sha256Hex(bytes)}${mediaExtension(source, refType)}`,
    uriFor: (fileName) => `${WORKFLOW_BUNDLE_SCHEME}${fileName}`
  };
  if (options.includeRemote) {
    collectOptions.includeRemote = true;
  }

  let index = 0;
  for (const workflow of options.workflows) {
    const {
      graph,
      assets,
      skipped: workflowSkipped
    } = await collectWorkflowAssets(workflow.graph, collectOptions);

    for (const s of workflowSkipped) {
      skipped.add(s);
    }
    for (const asset of assets) {
      if (seenAssetFiles.has(asset.fileName)) {
        continue; // identical content already packed
      }
      seenAssetFiles.add(asset.fileName);
      const zipPath = `assets/${asset.fileName}`;
      files[zipPath] = asset.bytes;
      manifestAssets.push({
        file: zipPath,
        bytes: asset.bytes.byteLength,
        sha256: sha256Hex(asset.bytes)
      });
    }

    const wfFile = uniqueWorkflowFile(workflow, index, usedWorkflowFiles);
    usedWorkflowFiles.add(wfFile);
    const bundled: BundledWorkflow = { ...workflow, graph };
    files[`workflows/${wfFile}`] = strToU8(JSON.stringify(bundled, null, 2));
    manifestWorkflows.push({
      file: `workflows/${wfFile}`,
      name: workflow.name
    });
    index += 1;
  }

  const manifest: WorkflowBundleManifest = {
    format: WORKFLOW_BUNDLE_FORMAT,
    version: WORKFLOW_BUNDLE_VERSION,
    created_at: new Date().toISOString(),
    workflows: manifestWorkflows,
    assets: manifestAssets,
    thumbnail: options.thumbnail ? "thumbnail.jpg" : null
  };
  if (options.nodetoolVersion) {
    manifest.nodetool_version = options.nodetoolVersion;
  }

  files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  if (options.thumbnail) {
    files["thumbnail.jpg"] = options.thumbnail;
  }

  return { bytes: zipSync(files), manifest, skipped: [...skipped] };
}

/** Convenience wrapper to bundle a single workflow. */
export async function packWorkflowBundle(
  options: PackBundleOptions
): Promise<PackBundleResult> {
  const { workflow, ...rest } = options;
  return packWorkflowsBundle({ ...rest, workflows: [workflow] });
}

export interface UnpackedBundle {
  manifest: WorkflowBundleManifest;
  workflows: BundledWorkflow[];
  /** file name (without the `assets/` prefix) → bytes. */
  assets: Map<string, Uint8Array>;
  thumbnail: Uint8Array | null;
}

/** Max total decompressed size of a bundle — guards against zip bombs. */
const MAX_BUNDLE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB
/** Max number of entries in a bundle. */
const MAX_BUNDLE_ENTRIES = 10_000;

function isSafeBundleAssetFileName(name: string): boolean {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.includes("..")
  ) {
    return false;
  }
  return true;
}

function unzipBundleBounded(zipBytes: Uint8Array): Record<string, Uint8Array> {
  let totalHeaderUncompressed = 0;
  let entryCount = 0;
  const entries = unzipSync(zipBytes, {
    filter: (file) => {
      entryCount += 1;
      if (entryCount > MAX_BUNDLE_ENTRIES) {
        throw new Error(
          `Bundle rejected: too many entries (limit ${MAX_BUNDLE_ENTRIES})`
        );
      }
      if (
        !Number.isFinite(file.originalSize) ||
        !Number.isFinite(file.size) ||
        file.originalSize < 0 ||
        file.size < 0
      ) {
        throw new Error("Bundle rejected: invalid entry size");
      }
      // fflate slices `file.size` bytes for STORE entries regardless of
      // `file.originalSize`, so bound against the larger of the two headers.
      totalHeaderUncompressed += Math.max(file.originalSize, file.size);
      if (totalHeaderUncompressed > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Bundle rejected: decompressed size exceeds ${MAX_BUNDLE_UNCOMPRESSED_BYTES} bytes`
        );
      }
      return true;
    }
  });
  let totalActualUncompressed = 0;
  for (const data of Object.values(entries)) {
    totalActualUncompressed += data.byteLength;
    if (totalActualUncompressed > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Bundle rejected: decompressed size exceeds ${MAX_BUNDLE_UNCOMPRESSED_BYTES} bytes`
      );
    }
  }
  return entries;
}

export function unpackWorkflowBundle(zipBytes: Uint8Array): UnpackedBundle {
  const entries = unzipBundleBounded(zipBytes);

  const manifestEntry = entries["manifest.json"];
  if (!manifestEntry) {
    throw new Error("Invalid bundle: missing manifest.json");
  }
  // SAFETY: manifest.json is written by packWorkflowBundle. format and
  // version are validated on the next lines before any other field is read.
  const manifest = JSON.parse(
    strFromU8(manifestEntry)
  ) as WorkflowBundleManifest;
  if (manifest.format !== WORKFLOW_BUNDLE_FORMAT) {
    throw new Error(`Unrecognized bundle format: ${String(manifest.format)}`);
  }
  if (manifest.version > WORKFLOW_BUNDLE_VERSION) {
    throw new Error(
      `Bundle version ${manifest.version} is newer than supported (${WORKFLOW_BUNDLE_VERSION})`
    );
  }

  const parseWorkflow = (path: string): BundledWorkflow => {
    // SAFETY: the workflow file is written by packWorkflowBundle. The graph
    // is checked right below and each field is read defensively afterwards.
    const wf = JSON.parse(strFromU8(entries[path])) as BundledWorkflow;
    if (!wf.graph?.nodes) {
      throw new Error(`Invalid bundle: ${path} has no graph`);
    }
    return wf;
  };

  const workflows: BundledWorkflow[] = [];
  const workflowPaths = Object.keys(entries).filter((p) => {
    if (!p.startsWith("workflows/") || !p.endsWith(".json")) {
      return false;
    }
    return isSafeBundleAssetFileName(p.slice("workflows/".length));
  });
  if (workflowPaths.length > 0) {
    const workflowPathSet = new Set(workflowPaths);
    // Preserve manifest order, then append any entries the manifest omitted.
    const seen = new Set<string>();
    const manifestWorkflows = Array.isArray(manifest.workflows)
      ? manifest.workflows
      : [];
    for (const entry of manifestWorkflows) {
      const path = entry?.file;
      if (!isString(path) || !workflowPathSet.has(path) || seen.has(path)) {
        continue;
      }
      seen.add(path);
      workflows.push(parseWorkflow(path));
    }
    for (const path of workflowPaths.sort()) {
      if (!seen.has(path)) {
        seen.add(path);
        workflows.push(parseWorkflow(path));
      }
    }
  } else if (entries["workflow.json"]) {
    // v1 single-workflow bundle.
    workflows.push(parseWorkflow("workflow.json"));
  }
  if (workflows.length === 0) {
    throw new Error("Invalid bundle: no workflows found");
  }

  const assets = new Map<string, Uint8Array>();
  for (const [entryPath, bytes] of Object.entries(entries)) {
    if (entryPath === "assets/" && bytes.byteLength === 0) {
      continue;
    }
    if (entryPath.startsWith("assets/")) {
      const fileName = entryPath.slice("assets/".length);
      if (!isSafeBundleAssetFileName(fileName)) {
        throw new Error(`Invalid bundle asset path: ${entryPath}`);
      }
      assets.set(fileName, bytes);
    }
  }
  const thumbnail = entries["thumbnail.jpg"] ?? null;

  return { manifest, workflows, assets, thumbnail };
}

/** Verify each asset's bytes against the manifest sha256. Returns mismatches. */
export function verifyBundleChecksums(bundle: UnpackedBundle): string[] {
  const mismatches: string[] = [];
  const listedFiles = new Set<string>();
  const manifestAssets = Array.isArray(bundle.manifest.assets)
    ? bundle.manifest.assets
    : [];
  for (const entry of manifestAssets) {
    if (!entry || !isString(entry.file)) {
      mismatches.push("(invalid manifest asset)");
      continue;
    }
    const fileName = entry.file.startsWith("assets/")
      ? entry.file.slice("assets/".length)
      : entry.file;
    listedFiles.add(fileName);
    const bytes = bundle.assets.get(fileName);
    if (!bytes) {
      mismatches.push(`${entry.file} (missing)`);
      continue;
    }
    if (
      !isString(entry.sha256) ||
      !entry.sha256 ||
      sha256Hex(bytes) !== entry.sha256
    ) {
      mismatches.push(`${entry.file} (checksum)`);
    }
  }
  for (const fileName of [...bundle.assets.keys()].sort()) {
    if (!listedFiles.has(fileName)) {
      mismatches.push(`assets/${fileName} (unlisted)`);
    }
  }
  return mismatches;
}

export interface StoreAssetInput {
  bytes: Uint8Array;
  fileName: string;
  contentType: string;
  refType?: unknown;
}

export interface ImportBundleOptions {
  /**
   * Persist a bundled asset and return the ref it should be addressed by
   * (e.g. `asset://<id>`). `assetId`, when provided, is written back onto the
   * ref so it round-trips through the asset system.
   */
  storeAsset: (
    input: StoreAssetInput
  ) => Promise<{ uri: string; assetId?: string }>;
  /** Throw if any asset fails its manifest checksum. Default: false (warn). */
  verifyChecksums?: boolean;
}

export interface ImportBundleResult {
  workflows: BundledWorkflow[];
  imported: Array<{ file: string; uri: string }>;
  /** `bundle://` refs whose bytes were missing from the archive. */
  missing: string[];
  checksumMismatches: string[];
}

/**
 * Resolve a bundle's `bundle://` refs into concrete stored assets and return
 * workflows ready to create. `storeAsset` decides where the bytes land; assets
 * shared across workflows are stored once.
 */
export async function importWorkflowBundle(
  zipBytes: Uint8Array,
  options: ImportBundleOptions
): Promise<ImportBundleResult> {
  const bundle = unpackWorkflowBundle(zipBytes);
  const checksumMismatches = verifyBundleChecksums(bundle);
  if (options.verifyChecksums && checksumMismatches.length > 0) {
    throw new Error(
      `Bundle checksum verification failed: ${checksumMismatches.join(", ")}`
    );
  }

  const imported: Array<{ file: string; uri: string }> = [];
  const missing = new Set<string>();
  const resolvedByFile = new Map<string, { uri: string; assetId?: string }>();

  const rewriteRef = async (ref: MediaRef): Promise<void> => {
    const uri = isString(ref.uri) ? ref.uri : "";
    if (!uri.startsWith(WORKFLOW_BUNDLE_SCHEME)) {
      return;
    }
    const fileName = uri.slice(WORKFLOW_BUNDLE_SCHEME.length);
    if (!isSafeBundleAssetFileName(fileName)) {
      throw new Error(`Invalid bundle asset reference: ${uri}`);
    }
    const bytes = bundle.assets.get(fileName);
    if (!bytes) {
      missing.add(fileName);
      return;
    }
    let stored = resolvedByFile.get(fileName);
    if (!stored) {
      const result = await options.storeAsset({
        bytes,
        fileName,
        contentType: mimeTypeForPath(fileName),
        refType: ref.type
      });
      stored = { uri: result.uri };
      if (result.assetId) {
        stored.assetId = result.assetId;
      }
      resolvedByFile.set(fileName, stored);
      imported.push({ file: fileName, uri: stored.uri });
    }
    ref.uri = stored.uri;
    delete ref.temp_id;
    delete ref.data;
    if (stored.assetId) {
      ref.asset_id = stored.assetId;
    } else {
      delete ref.asset_id;
    }
  };

  const workflows: BundledWorkflow[] = [];
  for (const workflow of bundle.workflows) {
    const graph = await transformMediaRefs(workflow.graph, rewriteRef);
    workflows.push({ ...workflow, graph });
  }

  return {
    workflows,
    imported,
    missing: [...missing],
    checksumMismatches
  };
}
