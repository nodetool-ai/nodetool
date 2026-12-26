/**
 * Assets as files in a project folder (PRD T3).
 *
 * `saveProjectAsset` is the one function that creates such an asset: it
 * writes the file once through the project's `Workspace`, then creates the
 * index row with `project_id` and `workspace_path`. The other functions keep
 * the file and the row together when the asset is renamed, its bytes are
 * replaced, or it is deleted.
 *
 * Every step is ordered so that a failure never loses a file and never
 * leaves a row pointing at nothing: a new file is written before the row
 * that names it, and an old file is removed only after the row has moved on.
 */
import { lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { createLogger } from "@nodetool-ai/config";
import {
  Asset,
  createTimeOrderedUuid,
  moveTargetOf,
  setAssetFileMover
} from "@nodetool-ai/models/documents";
import {
  WORKSPACE_MOVE_SOURCE_KEY,
  WORKSPACE_MOVE_TARGET_KEY,
  getAssetFileName,
  isNonEmptyString
} from "@nodetool-ai/protocol";
import { NestedFolders, type Workspace } from "@nodetool-ai/runtime/workspace";
import { probeAssetDurationSeconds } from "./asset-duration.js";
import { writeBytesToSafeStagingFile } from "./backend/safe-staging.js";
import {
  holdPaths,
  isProjectAssetPathInFlux,
  withProjectFolderLock,
  type FolderLockHold
} from "./folder-locks.js";
export {
  isProjectAssetPathInFlux,
  withProjectFolderLock,
  type FolderLockHold
};
import { normalizeAssetContentType } from "./asset-paths.js";
import {
  EXTERNAL_FINGERPRINT_KEYS,
  verifiedExternalPath
} from "./external-asset-lookup.js";
import {
  WORKSPACE_MOVE_PUBLISHED_KEY,
  WORKSPACE_SERVER_KEYS,
  keepFingerprint,
  localProjectAssetPath,
  locateProjectAssetFile,
  partialContentHash,
  partialContentHashOfFile,
  partialContentHashOfWorkspaceFile,
  requireProjectAssetFile,
  requireProjectFolder,
  withWorkspaceFingerprint,
  type WorkspaceFingerprint
} from "./project-asset-file.js";
import { storeAssetThumbnail, type ThumbnailSource } from "./thumbnail.js";

const log = createLogger("nodetool.asset-services.project-asset");

/** Where workflow and agent outputs go. The directory stays flat. */
export const GENERATED_DIRECTORY = "Generated";
/** Where imported files go. */
export const IMPORTED_DIRECTORY = "Imported";

/**
 * The directory an uploaded file is saved in: the directory it was dropped on
 * in the Files tree, relative to the project folder, with `.` naming the
 * folder itself. An upload that names none goes to {@link IMPORTED_DIRECTORY}.
 */
export function uploadDirectory(dropped: string | null | undefined): string {
  if (dropped === null || dropped === undefined) return IMPORTED_DIRECTORY;
  const trimmed = dropped.trim();
  return trimmed === "." || trimmed === "/" ? "" : trimmed || IMPORTED_DIRECTORY;
}

/** File name used when an asset name has no character a file can carry. */
const UNNAMED_FILE = "asset";
/** Longest file name stem, in characters, before the collision suffix. */
const MAX_FILE_STEM = 100;
/** Highest collision suffix tried before giving up. */
const MAX_FILE_SUFFIX = 100_000;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** What made the asset. Stored on the row. */
export interface AssetProvenance {
  workflow_id?: string | null;
  node_id?: string | null;
  job_id?: string | null;
  timeline_id?: string | null;
  sketch_document_id?: string | null;
}

export type SaveProjectAssetArgs = {
  /** The project whose folder gets the file. Null names Personal. */
  projectId: string | null | undefined;
  userId: string;
  /** The asset's name. The file name is derived from it. */
  name: string;
  contentType: string;
  /**
   * Directory in the project folder, used when `path` is absent. Defaults to
   * {@link GENERATED_DIRECTORY}. An import passes {@link IMPORTED_DIRECTORY}.
   */
  directory?: string;
  /**
   * Exact project-relative path, when the caller chose one. The file there is
   * replaced, and an asset that already names it is updated instead of a
   * second row being created for one file.
   */
  path?: string;
  provenance?: AssetProvenance;
  /** Asset folder row the asset is listed under. */
  parentId?: string | null;
  /** Stored on the row next to the file fingerprint. */
  metadata?: Record<string, unknown> | null;
  /**
   * A row that already exists and gets this file, instead of a new row: an
   * upload whose row was created before its bytes arrived. It must belong to
   * `userId`, and `path` must not name a file another row already has.
   *
   * The row is read again under the folder lock, and the row returned is
   * that one. When the move of legacy asset bytes has given it a file since
   * the caller read it, the bytes go to that file and no other is claimed.
   * When the move has started and not named a file yet, nothing is written
   * and the call throws.
   */
  asset?: Asset;
  /**
   * The id of a new row, such as the stable id of one generation output.
   * When the user already owns an asset with this id, that asset is returned
   * unchanged and nothing is written, so a replayed save makes no second
   * asset. Not with `asset`.
   */
  id?: string;
  /** Pre-probed duration in seconds, or null. Skips internal duration probing when set. */
  duration?: number | null;
  /**
   * Skip inline duration probing and thumbnail generation when an outer
   * `withAssetMediaHooks` wrapper owns derived media. Defaults to false.
   */
  skipMediaDerivation?: boolean;
  /** Invoked when a caller-supplied `id` replayed an already-owned asset row. */
  onReplayed?: () => void;
} & ({ bytes: Uint8Array } | { localPath: string });

/** The extension an asset of `contentType` is stored with. */
export function assetFileExtension(contentType: string): string {
  const fileName = getAssetFileName("x", contentType);
  return fileName.slice(fileName.lastIndexOf(".") + 1);
}

/**
 * A readable file name stem for an asset name, valid on every desktop OS.
 *
 * Path separators, characters Windows refuses and control characters are
 * dropped, and each run of whitespace becomes one dash: `fox in snow` is
 * `fox-in-snow`. An extension the name already carries for the same content
 * type is removed so it is not doubled. Leading dots (a hidden file) and
 * trailing dots (refused by Windows) are dropped. A Windows device name gets
 * a suffix, also when it comes before a dot (`NUL.demo`).
 */
export function projectAssetFileStem(name: string, contentType: string): string {
  const extension = assetFileExtension(contentType);
  let cleaned = name
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex -- control characters are the point
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ")
    .trim();
  const dot = cleaned.lastIndexOf(".");
  if (dot > 0) {
    const carried = cleaned.slice(dot + 1).toLowerCase();
    const carriedType = normalizeAssetContentType("", cleaned);
    if (
      carried === extension ||
      (carriedType !== "application/octet-stream" &&
        assetFileExtension(carriedType) === extension)
    ) {
      cleaned = cleaned.slice(0, dot);
    }
  }
  const stem = Array.from(
    cleaned.replace(/\s+/g, "-").replace(/^[.-]+/, "")
  )
    .slice(0, MAX_FILE_STEM)
    .join("")
    .replace(/[.-]+$/, "");
  if (!stem) return UNNAMED_FILE;
  // Windows reserves a device name before any extension: `NUL.demo` too.
  const firstDot = stem.indexOf(".");
  const head = firstDot === -1 ? stem : stem.slice(0, firstDot);
  return WINDOWS_RESERVED.test(head)
    ? `${head}-file${stem.slice(head.length)}`
    : stem;
}

// Folder locking and in-flux path tracking live in ./folder-locks.ts.

// ── Paths ───────────────────────────────────────────────────────────────────

function splitPath(path: string): {
  directory: string;
  stem: string;
  extension: string;
} {
  const slash = path.lastIndexOf("/");
  const directory = slash >= 0 ? path.slice(0, slash) : "";
  const fileName = path.slice(slash + 1);
  const dot = fileName.lastIndexOf(".");
  return dot > 0
    ? {
        directory,
        stem: fileName.slice(0, dot),
        extension: fileName.slice(dot + 1)
      }
    : { directory, stem: fileName, extension: "" };
}

function joinPath(directory: string, fileName: string): string {
  return directory ? `${directory}/${fileName}` : fileName;
}

/**
 * The bytes of a new file, given as a file on this host. {@link claimFile}
 * copies it in chunks, so a file of any size is never held in memory.
 */
export interface ClaimFromFile {
  localPath: string;
}

/**
 * Create `path` from a file on this host. `Workspace.absorbNew` copies the
 * bytes in chunks to a staging file of its own and publishes it only when
 * nothing is at `path`, so a file another app saves there during the copy is
 * never replaced. False when the name was taken. The path is held while the
 * copy runs, so the reconciler never indexes the file before its row names
 * it. A copy that fails leaves `path` as it was.
 */
async function claimFromFile(
  workspace: Workspace,
  owner: { userId: string; projectId: string },
  path: string,
  source: ClaimFromFile,
  contentType: string
): Promise<boolean> {
  const release = holdPaths(owner.userId, owner.projectId, [path]);
  try {
    return await workspace.absorbNew(source.localPath, path, contentType);
  } finally {
    release();
  }
}

/**
 * What {@link claimFile} copies to make the file at `path` of `workspace`
 * again elsewhere. A folder on this host hands over its path, so the copy is
 * streamed. Any other folder reads the file, which is the only way an object
 * store gives it up.
 */
async function claimSourceOf(
  workspace: Workspace,
  path: string
): Promise<Uint8Array | ClaimFromFile> {
  if (!workspace.localDir) return readFileOf(workspace, path);
  const info = await workspace.stat(path);
  if (!info || info.isDirectory) {
    throw new Error(`The file ${path} is not in the project folder`);
  }
  return { localPath: await workspace.materialize(path) };
}

/**
 * Write `bytes` to a new file in `directory` named after `stem`, and return
 * its path: `stem.ext`, or `stem-2.ext`, `stem-3.ext` and so on when the name
 * is in use. An existing file is never replaced.
 *
 * Each candidate is written with `Workspace.writeNew`, an exclusive create.
 * When another writer, in this process or another one sharing the database,
 * took the name first, the create fails and the next name is tried, so two
 * saves of one name always end as two files.
 *
 * The directory is listed once to skip names already taken, and names
 * compare without case, because macOS and Windows folders ignore it. A name
 * is also skipped when an asset row still records it although its file is
 * gone, so a new asset never takes over the path of one that is missing.
 *
 * `beforeWrite` runs with each candidate path right before the create is
 * tried there. A caller that must be able to find its file again after a
 * crash records the path in it. Throwing from it stops the claim with
 * nothing written. `stagingName` is passed to `Workspace.writeNew`, so the
 * claimed name holds the whole file or nothing.
 *
 * The workspace refuses a directory that is the folder of another project
 * inside this one, or lies in it, with a `WorkspaceReservedPathError`. A
 * file written there would be that project's file with a row in this one.
 *
 * `names` replaces the listing with one kept across calls, for a caller that
 * claims many files in one directory (see {@link DirectoryNames}).
 */
export async function claimFile(
  workspace: Workspace,
  owner: { userId: string; projectId: string },
  directory: string,
  stem: string,
  extension: string,
  bytes: Uint8Array | ClaimFromFile,
  contentType: string,
  beforeWrite?: (path: string) => Promise<void>,
  stagingName?: string,
  names?: DirectoryNames
): Promise<string> {
  if (!(bytes instanceof Uint8Array) && stagingName !== undefined) {
    throw new Error("A file taken from a path cannot be staged under a name");
  }
  const taken = names
    ? await names.of(workspace, directory)
    : await listedNames(workspace, directory);
  const suffix = extension ? `.${extension}` : "";
  for (let n = 1; n <= MAX_FILE_SUFFIX; n++) {
    const fileName = `${n === 1 ? stem : `${stem}-${n}`}${suffix}`;
    if (taken.has(fileName.toLowerCase())) continue;
    const path = workspace.key(joinPath(directory, fileName));
    const rows = await Asset.findByWorkspacePath(
      owner.userId,
      owner.projectId,
      path
    );
    // A name found in use stays out of a kept listing, which is what makes
    // the next claim in the directory start past it.
    taken.add(fileName.toLowerCase());
    if (rows.length > 0) continue;
    await beforeWrite?.(path);
    if (!(bytes instanceof Uint8Array)) {
      if (await claimFromFile(workspace, owner, path, bytes, contentType)) {
        return path;
      }
      continue;
    }
    const written = await workspace.writeNew(
      path,
      bytes,
      contentType,
      stagingName === undefined ? undefined : { stagingName }
    );
    if (written) return path;
  }
  throw new Error(
    `No free file name for "${stem}${suffix}" in ${directory || "the project folder"}`
  );
}

async function listedNames(
  workspace: Workspace,
  directory: string
): Promise<Set<string>> {
  return new Set(
    (await workspace.list(directory)).map((entry) => entry.name.toLowerCase())
  );
}

/**
 * The names in use in the directories of one workspace, each listed once and
 * then kept current by {@link claimFile}. Listing a directory reads every
 * entry in it, so a caller that claims a file for each of many assets in one
 * directory would otherwise read the directory once per asset.
 *
 * A file another writer creates after the listing is not in it. The exclusive
 * create still refuses its exact name, and the asset rows are still asked for
 * every candidate. Only a name that differs from it in case alone can be
 * claimed beside it, on a folder that tells case apart. Keep one for a single
 * pass over a project, not longer.
 */
export class DirectoryNames {
  private readonly byDirectory = new Map<string, Promise<Set<string>>>();

  of(workspace: Workspace, directory: string): Promise<Set<string>> {
    let names = this.byDirectory.get(directory);
    if (!names) {
      names = listedNames(workspace, directory);
      // A listing that failed is tried again by the next claim.
      names.catch(() => this.byDirectory.delete(directory));
      this.byDirectory.set(directory, names);
    }
    return names;
  }
}

/** The bytes of a file an asset row names. Throws when the file is gone. */
async function readFileOf(
  workspace: Workspace,
  path: string
): Promise<Uint8Array> {
  const bytes = await workspace.read(path);
  if (bytes === null) {
    throw new Error(`The file ${path} is not in the project folder`);
  }
  return bytes;
}

async function fingerprintOf(
  workspace: Workspace,
  path: string,
  hash: string
): Promise<WorkspaceFingerprint> {
  const info = await workspace.stat(path);
  if (!info || info.isDirectory) {
    throw new Error(`The file ${path} is not in the project folder after it was written`);
  }
  return {
    workspace_size: info.size,
    workspace_mtime: info.modifiedAt,
    workspace_hash: hash
  };
}

async function removeFile(
  workspace: Workspace,
  path: string,
  why: string
): Promise<void> {
  try {
    await workspace.delete(path);
  } catch (error) {
    log.warn(why, {
      path,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

// ── Create ──────────────────────────────────────────────────────────────────

/**
 * Create an asset as one file in its project's folder plus an index row.
 *
 * The file name comes from `name`, sanitized, with the extension of the
 * content type, and a name already in use gets a numeric suffix. The row
 * records the file's size, mtime and partial content hash in `metadata`.
 * Nothing is written under the legacy asset storage key.
 *
 * Throws when the project folder is missing or unreachable. The bytes are
 * never written anywhere else.
 */
/** Thrown when a caller-supplied stable creation ID collides with another tenant's asset. */
export class ProjectAssetIdConflictError extends Error {
  constructor(message = "Asset id is already in use") {
    super(message);
    this.name = "ProjectAssetIdConflictError";
  }
}

/**
 * Create an asset as one file in its project's folder plus an index row,
 * also reporting whether an existing owned row with `args.id` was replayed.
 */
export async function saveProjectAssetWithStatus(
  args: SaveProjectAssetArgs
): Promise<{ asset: Asset; replayed: boolean }> {
  const folder = await requireProjectFolder(args.projectId, args.userId);
  const { workspace, projectId } = folder;
  const contentType = normalizeAssetContentType(args.contentType, args.name);
  const source: ThumbnailSource =
    "bytes" in args ? { bytes: args.bytes } : { path: args.localPath };

  return withProjectFolderLock(args.userId, projectId, async () => {
    if (args.id !== undefined) {
      if (args.asset) {
        throw new Error("Pass either an asset or a new asset id, not both");
      }
      const replayed = await Asset.find(args.userId, args.id);
      if (replayed) return { asset: replayed, replayed: true };
    }
    const exactPath = args.path !== undefined ? workspace.key(args.path) : null;
    // A file the caller named may already have its asset. That row is
    // updated, so one file never has two rows that could each delete it.
    const atPath = exactPath
      ? await Asset.findByWorkspacePath(args.userId, projectId, exactPath)
      : [];
    let current: Asset | null = null;
    if (args.asset) {
      if (args.asset.user_id !== args.userId) {
        throw new Error("The asset belongs to another user");
      }
      // The row as it is now. The move of legacy asset bytes may have named
      // a file on it, or begun to, since the caller read it.
      current = await Asset.find(args.userId, args.asset.id);
      if (!current || current.id !== args.asset.id) {
        throw new Error(`Asset ${args.asset.id} is gone`);
      }
      if (current.project_id !== projectId) {
        throw new Error(`Asset ${current.id} moved to another project`);
      }
      if (current.workspace_path) {
        const filled = await fillAssetFile(current, workspace, source, contentType, {
          duration: args.duration,
          skipMediaDerivation: args.skipMediaDerivation
        });
        return { asset: filled, replayed: false };
      }
      // The move recorded a target and may have put its copy there. A second
      // file would leave that copy with no row once the move finishes.
      if (moveTargetOf(current) !== null) {
        throw new Error(
          `The bytes of asset ${current.id} are being moved into its project folder`
        );
      }
      if (atPath.some((row) => row.id !== current?.id)) {
        throw new Error(`Another asset already has the file ${exactPath}`);
      }
    }
    const existing = current ? [current] : atPath;

    let path: string;
    if (exactPath) {
      // The caller chose this file, so it is replaced.
      path = exactPath;
      if ("bytes" in source) {
        await workspace.write(path, source.bytes, contentType);
      } else {
        await workspace.absorb(source.path, path);
      }
    } else {
      const directory = (args.directory ?? GENERATED_DIRECTORY).trim();
      path = await claimFile(
        workspace,
        { userId: args.userId, projectId },
        directory ? workspace.key(directory) : "",
        projectAssetFileStem(args.name, contentType),
        assetFileExtension(contentType),
        "bytes" in source ? source.bytes : { localPath: source.path },
        contentType
      );
    }

    try {
      const fingerprint = await fingerprintOf(
        workspace,
        path,
        "bytes" in source
          ? partialContentHash(source.bytes)
          : await partialContentHashOfFile(source.path)
      );
      const asset =
        existing[0] ??
        new Asset({
          ...(args.id !== undefined && { id: args.id }),
          user_id: args.userId,
          project_id: projectId,
          parent_id: args.parentId ?? null
        });
      asset.name = args.name;
      asset.content_type = contentType;
      asset.workspace_path = path;
      asset.size = fingerprint.workspace_size;
      asset.duration =
        args.duration !== undefined
          ? args.duration
          : args.skipMediaDerivation
            ? null
            : await probeAssetDurationSeconds(contentType, source);
      const mergedMetadata: Record<string, unknown> = {
        ...(existing[0]?.metadata ?? {}),
        ...(args.metadata ?? {})
      };
      // Finalizing bytes into a project file clears any pending direct-upload marker.
      delete mergedMetadata[Asset.PENDING_UPLOAD_KEY];
      asset.metadata = withWorkspaceFingerprint(mergedMetadata, fingerprint);
      // New bytes: the full hash is the background hash job's to compute.
      asset.content_hash = null;
      const provenance = args.provenance ?? {};
      if (!existing[0] || provenance.workflow_id !== undefined) {
        asset.workflow_id = provenance.workflow_id ?? null;
      }
      if (!existing[0] || provenance.node_id !== undefined) {
        asset.node_id = provenance.node_id ?? null;
      }
      if (!existing[0] || provenance.job_id !== undefined) {
        asset.job_id = provenance.job_id ?? null;
      }
      if (!existing[0] || provenance.timeline_id !== undefined) {
        asset.timeline_id = provenance.timeline_id ?? null;
      }
      if (!existing[0] || provenance.sketch_document_id !== undefined) {
        asset.sketch_document_id = provenance.sketch_document_id ?? null;
      }
      asset.project_id = projectId;
      if (!existing[0] && args.id !== undefined) {
        // Insert-only semantics for caller-supplied creation IDs so a PK
        // collision can never overwrite another tenant's asset row (TS-1).
        const inserted = await asset.insertIfAbsent();
        if (!inserted) {
          if (!exactPath) {
            await removeFile(
              workspace,
              path,
              "Could not remove the file of a conflicting asset id"
            );
          }
          const ownedReplay = await Asset.find(args.userId, args.id);
          if (ownedReplay) {
            return { asset: ownedReplay, replayed: true };
          }
          throw new ProjectAssetIdConflictError();
        }
        if (!args.skipMediaDerivation) {
          await storeAssetThumbnail(asset.user_id, asset.id, contentType, source);
        }
        return { asset, replayed: false };
      }
      if (!args.skipMediaDerivation) {
        await storeAssetThumbnail(asset.user_id, asset.id, contentType, source);
      }
      await asset.save();
      return { asset, replayed: false };
    } catch (error) {
      // No row names the file. A file this call named itself is removed. A
      // path the caller chose is left alone: it is the caller's file.
      if (!exactPath) {
        await removeFile(
          workspace,
          path,
          "Could not remove the file of an asset that was not saved"
        );
      }
      throw error;
    }
  });
}

export async function saveProjectAsset(
  args: SaveProjectAssetArgs
): Promise<Asset> {
  const { asset, replayed } = await saveProjectAssetWithStatus(args);
  if (replayed) {
    args.onReplayed?.();
  }
  return asset;
}

/**
 * Give an existing asset that already has a file in its project folder the
 * bytes of `source`, for {@link saveProjectAsset}, which holds the folder
 * lock. No second file is claimed. Nothing is written when the file already
 * holds exactly these bytes. Otherwise they replace the file as
 * {@link replaceProjectAssetBytes} replaces it.
 */
async function fillAssetFile(
  asset: Asset,
  workspace: Workspace,
  source: ThumbnailSource,
  contentType: string,
  options: { duration?: number | null; skipMediaDerivation?: boolean } = {}
): Promise<Asset> {
  const path = asset.workspace_path;
  if (!path || !("bytes" in source)) {
    throw new Error(`The asset already has the file ${path ?? ""}`);
  }
  if (contentType === asset.content_type) {
    const info = await workspace.stat(path);
    // The file is read only when its size could make it the same bytes.
    const held =
      info && !info.isDirectory && info.size === source.bytes.byteLength
        ? await workspace.read(path)
        : null;
    if (held !== null && Buffer.compare(held, source.bytes) === 0) return asset;
  }
  asset.content_type = contentType;
  const change = await replaceFileBytes(asset, workspace, path, source.bytes);
  try {
    asset.duration =
      options.duration !== undefined
        ? options.duration
        : options.skipMediaDerivation
          ? null
          : await probeAssetDurationSeconds(contentType, source);
    if (!options.skipMediaDerivation) {
      await storeAssetThumbnail(asset.user_id, asset.id, contentType, source);
    }
    await asset.save();
  } catch (error) {
    await change.undo();
    throw error;
  }
  await change.commit();
  return asset;
}

// ── Change ──────────────────────────────────────────────────────────────────

/**
 * A change to an asset's file that is waiting for its row. The asset already
 * carries the new `workspace_path` and fingerprint. Save the row, then call
 * `commit`. Call `undo` when the row was not saved.
 */
export interface ProjectAssetFileChange {
  /** Remove what the change replaced. Call after the row is saved. */
  commit(): Promise<void>;
  /** Remove what the change wrote and restore the asset's fields. */
  undo(): Promise<void>;
}

/**
 * Rename the file of `asset` to match `name`, keeping its directory and
 * extension. Null when the asset keeps no file in a project folder or the
 * file name does not change.
 *
 * The file is copied to its new name first, with an exclusive create that
 * never replaces a file, and the old one is removed on `commit`, so the row
 * never names a file that is not there. Throws when the project folder
 * cannot be reached or the file is missing.
 */
export async function renameProjectAssetFile(
  asset: Asset,
  name: string,
  options: { under?: FolderLockHold } = {}
): Promise<ProjectAssetFileChange | null> {
  const file = await requireProjectAssetFile(asset);
  if (!file) return null;
  const { workspace } = file;
  const from = file.path;
  const { directory, stem, extension } = splitPath(from);
  // The stem is derived as it was on creation, then freed of the extension
  // the file already has, which need not be the content type's.
  let nextStem = projectAssetFileStem(name, asset.content_type);
  if (extension && nextStem.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) {
    nextStem = nextStem.slice(0, -(extension.length + 1)) || nextStem;
  }
  if (nextStem === stem) return null;

  return relocateProjectAssetFile(
    asset,
    workspace,
    from,
    {
      directory,
      stem: nextStem,
      extension
    },
    options
  );
}

/**
 * Move the file of `asset` into `directory` of its project folder, keeping
 * its name. `directory` is project-relative, "" for the folder itself. Null
 * when the asset keeps no file in a project folder or the file is already
 * there.
 *
 * Like a rename, the file is copied with an exclusive create, under a
 * suffixed name when its name is taken there, and the old file is removed on
 * `commit`. Throws when the project folder cannot be reached, the directory
 * is outside the folder, or the file is missing.
 */
export async function moveProjectAssetToDirectory(
  asset: Asset,
  directory: string,
  options: { under?: FolderLockHold } = {}
): Promise<ProjectAssetFileChange | null> {
  const file = await requireProjectAssetFile(asset);
  if (!file) return null;
  const { workspace } = file;
  const from = file.path;
  const { directory: current, stem, extension } = splitPath(from);
  const target = directory ? workspace.key(directory) : "";
  if (target === current) return null;
  return relocateProjectAssetFile(
    asset,
    workspace,
    from,
    {
      directory: target,
      stem,
      extension
    },
    options
  );
}

/**
 * Copy the file of `asset` at `from` to a free name built from `to`, point
 * the asset at the copy, and return the change that removes `from` on commit
 * or the copy on undo.
 */
function relocateProjectAssetFile(
  asset: Asset,
  workspace: Workspace,
  from: string,
  to: { directory: string; stem: string; extension: string },
  options: { under?: FolderLockHold } = {}
): Promise<ProjectAssetFileChange> {
  return withProjectFolderLock(
    asset.user_id,
    asset.project_id,
    async () => {
      const copy = await claimFile(
        workspace,
        { userId: asset.user_id, projectId: asset.project_id },
        to.directory,
        to.stem,
        to.extension,
        await claimSourceOf(workspace, from),
        asset.content_type
      );
      // Both names exist until the row is saved and the old file removed.
      const release = holdPaths(asset.user_id, asset.project_id, [from, copy]);
      let info: Awaited<ReturnType<Workspace["stat"]>>;
      try {
        info = await workspace.stat(copy);
      } catch (error) {
        release();
        throw error;
      }
      const previous = { path: asset.workspace_path, metadata: asset.metadata };
      asset.workspace_path = copy;
      if (info && asset.metadata && "workspace_mtime" in asset.metadata) {
        asset.metadata = { ...asset.metadata, workspace_mtime: info.modifiedAt };
      }
      return {
        commit: async () => {
          try {
            await removeFile(
              workspace,
              from,
              "Could not remove the old file of a renamed or moved asset"
            );
          } finally {
            release();
          }
        },
        undo: async () => {
          asset.workspace_path = previous.path;
          asset.metadata = previous.metadata;
          try {
            await removeFile(
              workspace,
              copy,
              "Could not remove the copy of an asset whose rename or move was not saved"
            );
          } finally {
            release();
          }
        }
      };
    },
    options
  );
}

/**
 * Write new bytes to the file of `asset`. Null when the asset keeps no file
 * in a project folder, and the caller then stores the bytes under the asset
 * key through {@link storeLegacyAssetBytes}.
 *
 * `asset.content_type` is the type of the new bytes. When its extension is
 * the file's, the file is overwritten in place. Otherwise the bytes go to a
 * new file with the right extension and the old file is removed on `commit`.
 * The asset's size, path and fingerprint are updated either way, and its
 * thumbnail is regenerated unless `options.thumbnail` is false (so a caller
 * holding the folder lock via `options.under` can generate it after releasing
 * the lock).
 *
 * A row can name a file in the folder of another project inside this one.
 * That file is the other project's and stays as it is. The bytes then go to
 * a new file named after the asset in {@link IMPORTED_DIRECTORY}, and the
 * asset has a file of its own from there on.
 */
export async function replaceProjectAssetBytes(
  asset: Asset,
  bytes: Uint8Array,
  options: {
    under?: FolderLockHold;
    thumbnail?: boolean;
    skipThumbnail?: boolean;
    directory?: string;
    name?: string;
  } = {}
): Promise<ProjectAssetFileChange | null> {
  const file = await locateProjectAssetFile(asset);
  if (!file) return null;
  const change = await withProjectFolderLock(
    asset.user_id,
    asset.project_id,
    () => replaceFileBytes(asset, file.workspace, file.path, bytes, options),
    options.under ? { under: options.under } : undefined
  );
  if (!options.skipThumbnail && options.thumbnail !== false) {
    // Made after the lock, so a slow thumbnail holds up no other save.
    await storeAssetThumbnail(asset.user_id, asset.id, asset.content_type, {
      bytes
    });
  }
  return change;
}

async function ensureReplaceStagingDir(localDir: string): Promise<string> {
  const nodetoolDir = join(localDir, ".nodetool");
  const stagingDir = join(nodetoolDir, "staging");
  for (const dir of [nodetoolDir, stagingDir]) {
    const info = await lstat(dir).catch(() => null);
    if (info?.isSymbolicLink()) {
      throw new Error("Project staging directory cannot be a symlink");
    }
  }
  await mkdir(stagingDir, { recursive: true });
  for (const dir of [nodetoolDir, stagingDir]) {
    const info = await lstat(dir).catch(() => null);
    if (info?.isSymbolicLink()) {
      throw new Error("Project staging directory cannot be a symlink");
    }
  }
  return stagingDir;
}

/**
 * The work of {@link replaceProjectAssetBytes} on the file at `path`, for a
 * caller that holds the project's folder lock. No thumbnail is made.
 *
 * Never mutates the live file bytes before `commit()` so a losing optimistic
 * concurrency check (`saveIfMatches`) cannot clobber live storage (`CARBON-ASSET-TS-1`).
 */
async function replaceFileBytes(
  asset: Asset,
  workspace: Workspace,
  path: string,
  bytes: Uint8Array,
  options: { directory?: string; name?: string } = {}
): Promise<ProjectAssetFileChange> {
  const wanted = assetFileExtension(asset.content_type);
  const foreign = await new NestedFolders(workspace).holds(path);
  // The file to replace, or null when the row names no file of its own.
  const from = foreign ? null : path;
  const current = foreign
    ? {
        directory: IMPORTED_DIRECTORY,
        stem: projectAssetFileStem(asset.name, asset.content_type),
        extension: ""
      }
    : splitPath(path);
  const targetDirectory =
    options.directory !== undefined
      ? options.directory
        ? workspace.key(options.directory)
        : ""
      : current.directory;
  const targetStem =
    options.name !== undefined
      ? projectAssetFileStem(options.name, asset.content_type)
      : current.stem;

  const moves =
    from === null ||
    current.extension.toLowerCase() !== wanted ||
    targetDirectory !== current.directory ||
    targetStem !== current.stem;
  let to = from ?? "";
  if (moves) {
    to = await claimFile(
      workspace,
      { userId: asset.user_id, projectId: asset.project_id },
      targetDirectory,
      targetStem,
      wanted,
      bytes,
      asset.content_type
    );
  }
  const release = holdPaths(
    asset.user_id,
    asset.project_id,
    moves ? (from === null ? [to] : [from, to]) : [to]
  );
  const previous = {
    path: asset.workspace_path,
    metadata: asset.metadata,
    size: asset.size,
    contentHash: asset.content_hash
  };
  let stagedLocalPath: string | null = null;
  let liveLocalAbsPath: string | null = null;
  try {
    let fingerprint: WorkspaceFingerprint;
    if (moves) {
      fingerprint = await fingerprintOf(
        workspace,
        to,
        partialContentHash(bytes)
      );
    } else if (workspace.localDir && (await workspace.exists(to))) {
      // Stage replacement bytes into `.nodetool/staging/` so live bytes at `to`
      // stay untouched until `commit()` runs after SQL CAS succeeds.
      liveLocalAbsPath = await workspace.materialize(to);
      const stagingDir = await ensureReplaceStagingDir(workspace.localDir);
      stagedLocalPath = join(
        stagingDir,
        `.replace-${createTimeOrderedUuid()}.tmp`
      );
      const created = await open(stagedLocalPath, "wx", 0o600);
      await created.close();
      await writeBytesToSafeStagingFile(stagedLocalPath, bytes);
      const st = await stat(stagedLocalPath);
      fingerprint = {
        workspace_size: st.size,
        workspace_mtime: st.mtimeMs,
        workspace_hash: partialContentHash(bytes)
      };
    } else {
      // Virtual/cloud workspace (or missing target file): defer `workspace.write`
      // to `commit()` so a failed CAS check never overwrites the live object.
      fingerprint = {
        workspace_size: bytes.byteLength,
        workspace_mtime: Date.now(),
        workspace_hash: partialContentHash(bytes)
      };
    }
    asset.workspace_path = to;
    asset.size = fingerprint.workspace_size;
    asset.metadata = withWorkspaceFingerprint(asset.metadata, fingerprint);
    asset.content_hash = null;
  } catch (error) {
    if (stagedLocalPath) {
      await rm(stagedLocalPath, { force: true }).catch(() => undefined);
    }
    if (moves) {
      await removeFile(
        workspace,
        to,
        "Could not remove the new file of an asset whose update failed"
      ).catch(() => undefined);
    }
    release();
    throw error;
  }
  return {
    commit: async () => {
      try {
        if (moves) {
          if (from !== null) {
            await removeFile(
              workspace,
              from,
              "Could not remove an asset's file of the previous type"
            );
          }
        } else if (stagedLocalPath && liveLocalAbsPath) {
          await rename(stagedLocalPath, liveLocalAbsPath);
        } else {
          await workspace.write(to, bytes, asset.content_type);
        }
      } finally {
        release();
      }
    },
    undo: async () => {
      asset.workspace_path = previous.path;
      asset.metadata = previous.metadata;
      asset.size = previous.size;
      asset.content_hash = previous.contentHash;
      try {
        if (moves) {
          await removeFile(
            workspace,
            to,
            "Could not remove the new file of an asset whose update was not saved"
          );
        } else if (stagedLocalPath) {
          await rm(stagedLocalPath, { force: true }).catch(() => undefined);
        }
      } finally {
        release();
      }
    }
  };
}

/** What {@link storeLegacyAssetBytes} did with the bytes. */
export type LegacyAssetBytesUpdate =
  /** `store` ran: the bytes are under the asset's storage key. */
  | "stored"
  /** The asset has a file in its project folder by now. Nothing was stored. */
  | "moved";

/** How often the row is read again when its project changes under the lock. */
const MAX_PROJECT_CHANGES = 3;

/**
 * Store new bytes for an asset that keeps none in a project folder. `store`
 * writes them under the asset's storage key and saves the row. Keep the work
 * in `store` to that: it runs under the folder lock, which every save and
 * reconcile of the project waits for. A thumbnail is made after the call.
 *
 * The move of existing assets into their project folder copies the object
 * under that key, names the file on the row and then deletes the object, all
 * under the project's folder lock. `store` runs under the same lock, so new
 * bytes never land between the move's last look at the object and its
 * delete, and the row is never saved over the one the move wrote.
 *
 * The row is read again inside the lock. When the move has named a file on
 * it since the caller loaded `asset`, nothing is stored under the key, where
 * the bytes would shadow that file: `asset` takes the file's path and
 * fingerprint, and the caller writes the bytes with
 * {@link replaceProjectAssetBytes}.
 *
 * The lock is the one of the project the row names when the lock is taken.
 * When the asset was moved to another project after the caller loaded it,
 * `asset` takes the new project and the lock of that project is taken. The
 * move's record of an interrupted move (its target, the hash of the object
 * it copied and whether it published the copy) is kept from the row, so the save in `store` does not
 * erase it and leave the move's copy in the folder with no row that claims
 * it.
 */
export async function storeLegacyAssetBytes(
  asset: Asset,
  store: () => Promise<void>
): Promise<LegacyAssetBytesUpdate> {
  for (let attempt = 0; ; attempt++) {
    const projectId = asset.project_id;
    const outcome = await withProjectFolderLock(
      asset.user_id,
      projectId,
      async (): Promise<LegacyAssetBytesUpdate | "project_changed"> => {
        const current = await Asset.find(asset.user_id, asset.id);
        if (current && current.project_id !== projectId) {
          asset.project_id = current.project_id;
          return "project_changed";
        }
        if (current?.workspace_path) {
          asset.workspace_path = current.workspace_path;
          asset.metadata = keepFingerprint(
            asset.metadata ?? {},
            current.metadata,
            WORKSPACE_SERVER_KEYS
          );
          return "moved";
        }
        if (current) {
          asset.metadata = keepFingerprint(
            asset.metadata ?? {},
            current.metadata,
            [
              WORKSPACE_MOVE_TARGET_KEY,
              WORKSPACE_MOVE_SOURCE_KEY,
              WORKSPACE_MOVE_PUBLISHED_KEY
            ]
          );
        }
        await store();
        return "stored";
      }
    );
    if (outcome !== "project_changed") return outcome;
    if (attempt + 1 >= MAX_PROJECT_CHANGES) {
      throw new Error(
        `Asset ${asset.id} kept changing project while its bytes were stored`
      );
    }
  }
}

/**
 * Run `task` under the folder lock of the project the row of `asset` names,
 * with the row read again inside the lock. `task` gets null when the row is
 * gone.
 *
 * The move of legacy asset bytes into the project folder writes the row
 * under this lock: it names the file, records where the bytes go, and
 * deletes the legacy object. A row loaded before the lock can predate all of
 * that, and saving or deleting it would undo the move. Inside `task` the row
 * is current, and stays so until `task` returns. Pass `hold` as `under` to
 * folder-lock helpers called inside `task`.
 *
 * When the asset was moved to another project since `asset` was loaded,
 * `asset` takes the new project and the lock of that project is taken.
 */
export async function withLockedAssetRow<T>(
  asset: Asset,
  task: (current: Asset | null, hold: FolderLockHold) => Promise<T>
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const projectId = asset.project_id;
    const outcome = await withProjectFolderLock(
      asset.user_id,
      projectId,
      async (hold): Promise<{ value: T } | "project_changed"> => {
        const current = await Asset.find(asset.user_id, asset.id);
        if (current && current.project_id !== projectId) {
          asset.project_id = current.project_id;
          return "project_changed";
        }
        return { value: await task(current, hold) };
      }
    );
    if (outcome !== "project_changed") return outcome.value;
    if (attempt + 1 >= MAX_PROJECT_CHANGES) {
      throw new Error(`Asset ${asset.id} kept changing project while it was locked`);
    }
  }
}

/**
 * Delete the file of `asset` from its project folder. False when the asset
 * keeps no file there or the file was already gone. Call it before deleting
 * the row: a failure then leaves a row that shows its file as missing, never
 * a file without a row.
 *
 * Throws when the project folder cannot be reached, so an unplugged drive
 * does not turn into rows deleted around files that still exist.
 */
export async function deleteProjectAssetFile(asset: Asset): Promise<boolean> {
  const file = await requireProjectAssetFile(asset);
  if (!file) return false;
  return withProjectFolderLock(asset.user_id, asset.project_id, () =>
    file.workspace.delete(file.path)
  );
}

// ── Relink ──────────────────────────────────────────────────────────────────

/** The file an asset in a project folder is pointed at. */
export type ProjectAssetRelinkSource =
  /** A file already in the project folder, by its project-relative path. */
  | { path: string }
  /** A file on this host outside the folder. It is copied into the folder. */
  | { localPath: string };

/** Thrown when a relink names a file the asset cannot be pointed at. */
export class ProjectAssetRelinkError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "ProjectAssetRelinkError";
  }
}

/** The last segment of a path written with either separator. */
function baseName(path: string): string {
  return path.replaceAll("\\", "/").split("/").pop() ?? "";
}

/**
 * Point `asset` at another file and save its row. The asset keeps its id, so
 * every reference to it resolves to the new file. False when the asset keeps
 * no file in a project folder.
 *
 * A file in the folder is used where it is. It must not be the file of
 * another asset. A file outside the folder is copied in next to where the
 * asset's file was, under its own name, with a numeric suffix when that name
 * is taken. The file the asset pointed at before is never removed.
 *
 * An asset whose row names a file in the folder of another project inside
 * this one can be relinked like any asset that lost its file. The copy of an
 * outside file then goes to {@link IMPORTED_DIRECTORY}. A file in another
 * project's folder is refused as the new file.
 *
 * Throws {@link ProjectAssetRelinkError} for a file that cannot be used, and
 * `ProjectFolderUnavailableError` when the project folder cannot be reached.
 */
export async function relinkProjectAsset(
  asset: Asset,
  source: ProjectAssetRelinkSource,
  options: { duration?: number | null; skipDurationProbe?: boolean } = {}
): Promise<boolean> {
  const file = await locateProjectAssetFile(asset);
  if (!file) return false;
  const { workspace } = file;
  const nested = new NestedFolders(workspace);

  return withProjectFolderLock(asset.user_id, asset.project_id, async () => {
    let to: string;
    if ("path" in source) {
      to = workspace.key(source.path);
      if (await nested.holds(to)) {
        throw new ProjectAssetRelinkError(
          `The file ${to} is in the folder of another project`
        );
      }
      const info = await workspace.stat(to);
      if (!info || info.isDirectory) {
        throw new ProjectAssetRelinkError(
          `No file at ${to} in the project folder`
        );
      }
      const owners = await Asset.findByWorkspacePath(
        asset.user_id,
        asset.project_id,
        to
      );
      if (owners.some((owner) => owner.id !== asset.id)) {
        throw new ProjectAssetRelinkError(
          `The file ${to} already belongs to another asset`
        );
      }
    } else {
      const directory = (await nested.holds(file.path))
        ? IMPORTED_DIRECTORY
        : splitPath(file.path).directory;
      const fileName = baseName(source.localPath);
      const { stem, extension } = splitPath(fileName);
      const sameName = workspace.key(joinPath(directory, fileName));
      // The file is copied in chunks, never read whole.
      const bytes: ClaimFromFile = { localPath: source.localPath };
      const owner = { userId: asset.user_id, projectId: asset.project_id };
      // The asset's own missing file leaves its name free for the copy. No
      // file is ever replaced: each name is taken with an exclusive create.
      to =
        sameName === file.path &&
        (await claimFromFile(workspace, owner, sameName, bytes, asset.content_type))
          ? sameName
          : await claimFile(
              workspace,
              owner,
              directory,
              stem,
              extension,
              bytes,
              asset.content_type
            );
    }

    const previous = {
      path: asset.workspace_path,
      metadata: asset.metadata,
      size: asset.size,
      duration: asset.duration,
      contentHash: asset.content_hash
    };
    try {
      const fingerprint = await fingerprintOf(
        workspace,
        to,
        "localPath" in source
          ? await partialContentHashOfFile(source.localPath)
          : await partialContentHashOfWorkspaceFile(workspace, to)
      );
      asset.workspace_path = to;
      asset.size = fingerprint.workspace_size;
      asset.duration =
        options.duration !== undefined
          ? options.duration
          : options.skipDurationProbe
            ? null
            : await probeAssetDurationSeconds(asset.content_type, {
                path:
                  "localPath" in source
                    ? source.localPath
                    : await workspace.materialize(to)
              });
      asset.metadata = withWorkspaceFingerprint(asset.metadata, fingerprint);
      asset.content_hash = null;
      await asset.save();
    } catch (error) {
      asset.workspace_path = previous.path;
      asset.metadata = previous.metadata;
      asset.size = previous.size;
      asset.duration = previous.duration;
      asset.content_hash = previous.contentHash;
      // Only a copy this call made is removed. A file in the folder stays.
      if ("localPath" in source) {
        await removeFile(
          workspace,
          to,
          "Could not remove the copy of a file whose relink was not saved"
        );
      }
      throw error;
    } finally {
      await workspace.cleanupScratch?.();
    }
    return true;
  });
}

// ── Move between projects ───────────────────────────────────────────────────

/**
 * Move the file of `asset` into the folder of `projectId`, and set the
 * asset's `project_id` and `workspace_path` to match. Save the row, then call
 * `commit`. Call `undo` when the row was not saved.
 *
 * `workspace_path` is relative to the folder of `project_id`, so the two
 * change together or not at all. The file is copied into the same directory
 * of the new folder with an exclusive create: a file already there under
 * that name is never replaced, and the copy takes a suffixed name instead.
 * The old file is removed on `commit`, after the row names the new one.
 *
 * `project_id` becomes the id of the project that owns the destination
 * folder. For a loose or missing project id that is Personal, so a row with a
 * file always names the project whose folder holds it.
 *
 * Throws when either folder cannot be reached or the file is missing. The
 * asset then keeps its project and its file.
 */
export async function moveProjectAssetFile(
  asset: Asset,
  projectId: string
): Promise<ProjectAssetFileChange> {
  const previous = {
    projectId: asset.project_id,
    path: asset.workspace_path,
    metadata: asset.metadata
  };
  const restore = (): void => {
    asset.project_id = previous.projectId;
    asset.workspace_path = previous.path;
    asset.metadata = previous.metadata;
  };
  const source = await requireProjectAssetFile(asset);
  const destination = await requireProjectFolder(projectId, asset.user_id);
  if (!source) {
    if (asset.workspace_path) {
      throw new Error(
        `The file ${asset.workspace_path} is in the folder of another project`
      );
    }
    asset.project_id = projectId;
    return { commit: async () => {}, undo: async () => restore() };
  }
  const current = await requireProjectFolder(asset.project_id, asset.user_id);
  if (current.projectId === destination.projectId) {
    // Both ids name one folder, such as the loose id and Personal's.
    asset.project_id = destination.projectId;
    return { commit: async () => {}, undo: async () => restore() };
  }

  return withProjectFolderLock(asset.user_id, destination.projectId, async () => {
    const { directory, stem, extension } = splitPath(source.path);
    const to = await claimFile(
      destination.workspace,
      { userId: asset.user_id, projectId: destination.projectId },
      directory,
      stem,
      extension,
      await claimSourceOf(source.workspace, source.path),
      asset.content_type
    );
    // The copy has no row in its folder until the row is saved, and the old
    // file has none in its folder from then until it is removed. Neither
    // folder's reconcile may index its file as a second asset meanwhile.
    const releaseCopy = holdPaths(asset.user_id, destination.projectId, [to]);
    const releaseOld = holdPaths(asset.user_id, current.projectId, [
      source.path
    ]);
    const release = (): void => {
      releaseCopy();
      releaseOld();
    };
    let info: Awaited<ReturnType<Workspace["stat"]>>;
    try {
      info = await destination.workspace.stat(to);
    } catch (error) {
      release();
      throw error;
    }
    asset.project_id = destination.projectId;
    asset.workspace_path = to;
    if (info && asset.metadata && "workspace_mtime" in asset.metadata) {
      asset.metadata = { ...asset.metadata, workspace_mtime: info.modifiedAt };
    }
    return {
      commit: async () => {
        try {
          await removeFile(
            source.workspace,
            source.path,
            "Could not remove a moved asset's file from its old project folder"
          );
        } finally {
          release();
        }
      },
      undo: async () => {
        restore();
        try {
          await removeFile(
            destination.workspace,
            to,
            "Could not remove the copy of an asset whose move was not saved"
          );
        } finally {
          release();
        }
      }
    };
  });
}

// ── Collect linked files ────────────────────────────────────────────────────

/**
 * Metadata key naming the file a collect reserved for a linked asset before
 * it copied the bytes. A collect interrupted during the copy finds it on the
 * next run and copies into that file again instead of reserving a second
 * one. Server-owned, like the fingerprints: a client metadata update never
 * writes it, so it can never point a collect at a file the creator owns.
 */
export const COLLECT_PATH_KEY = "collect_path";

/**
 * The files in the folder of `projectId` that a collect reserved and has not
 * finished, by path, with the linked asset each belongs to. A collect that
 * stopped during the copy, a crash included, leaves its reservation (an
 * empty or partly written file) and the path on the asset row. That file is
 * the asset's: the reconciler gives it no row of its own, and the next
 * collect writes into it again.
 */
export async function pendingCollectReservations(
  userId: string,
  projectId: string
): Promise<Map<string, Asset>> {
  const reserved = new Map<string, Asset>();
  for (const asset of await Asset.findLinkedWithMetadataKey(
    userId,
    projectId,
    COLLECT_PATH_KEY
  )) {
    const path = asset.metadata?.[COLLECT_PATH_KEY];
    if (isNonEmptyString(path)) reserved.set(path, asset);
  }
  return reserved;
}

/** A linked asset whose file is now in the project folder. */
export interface CollectedAsset {
  id: string;
  name: string;
  /** Where the copy is, relative to the project folder. */
  workspace_path: string;
}

/** A linked asset that is still linked, and why. */
export interface UncollectedAsset {
  id: string;
  name: string;
  reason: string;
}

export interface CollectLinkedAssetsResult {
  copied: CollectedAsset[];
  /** Linked files that are missing or changed since they were linked. */
  skipped: UncollectedAsset[];
  /** Linked files whose copy could not be written or verified. */
  failed: UncollectedAsset[];
  /** True when `signal` stopped the run before every asset was tried. */
  interrupted: boolean;
}

export interface CollectLinkedAssetsArgs {
  /** The project whose linked files are copied. Null names Personal. */
  projectId: string | null | undefined;
  userId: string;
  /** Checked before each asset. An asset already being copied finishes. */
  signal?: AbortSignal;
}

type CollectOutcome =
  | { kind: "copied"; asset: CollectedAsset }
  | { kind: "skipped" | "failed"; asset: UncollectedAsset };

const LINK_KEYS: readonly string[] = [
  ...EXTERNAL_FINGERPRINT_KEYS,
  COLLECT_PATH_KEY
];

function withoutLinkKeys(
  metadata: Record<string, unknown> | null
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([key]) => !LINK_KEYS.includes(key))
  );
}

/** The file a collect reserved for `asset` earlier, when it can be reused. */
async function pendingCollectPath(
  workspace: Workspace,
  asset: Asset,
  projectId: string
): Promise<string | null> {
  const pending = asset.metadata?.[COLLECT_PATH_KEY];
  if (!isNonEmptyString(pending)) return null;
  let path: string;
  try {
    path = workspace.key(pending);
  } catch {
    return null;
  }
  if (!(await workspace.exists(path))) return null;
  // A file another row names was taken over since. It is never written.
  const rows = await Asset.findByWorkspacePath(asset.user_id, projectId, path);
  return rows.length === 0 ? path : null;
}

async function recordCollectPath(asset: Asset, path: string): Promise<void> {
  const current = await Asset.find(asset.user_id, asset.id);
  if (!current || current.external_path !== asset.external_path) {
    throw new Error("The asset was relinked or deleted while it was copied");
  }
  if (current.metadata?.[COLLECT_PATH_KEY] === path) return;
  const expectedMetadata = current.metadata;
  current.metadata = { ...current.metadata, [COLLECT_PATH_KEY]: path };
  if (!(await current.saveIfMetadataMatches(expectedMetadata))) {
    throw new Error("The asset was relinked or deleted while it was copied");
  }
}

async function clearCollectPath(
  userId: string,
  assetId: string,
  expectedPath: string
): Promise<void> {
  const current = await Asset.find(userId, assetId);
  if (!current || current.metadata?.[COLLECT_PATH_KEY] !== expectedPath) return;
  const expectedMetadata = current.metadata;
  const metadata = { ...current.metadata };
  delete metadata[COLLECT_PATH_KEY];
  current.metadata = metadata;
  await current.saveIfMetadataMatches(expectedMetadata);
}

/** The partial content hash of a file in the project folder. */
async function partialHashInFolder(
  workspace: Workspace,
  path: string
): Promise<string> {
  const local = await localProjectAssetPath({ workspace, path });
  return local
    ? partialContentHashOfFile(local)
    : partialContentHash(await readFileOf(workspace, path));
}

/**
 * Copy one linked asset's file into `Imported/`, verify the copy, then point
 * the row at it. The steps are ordered so an interruption at any point
 * leaves the asset readable: the row keeps `external_path` until the copy is
 * verified, and the published copy is recorded on the row so the next run
 * reuses it.
 */
async function collectOne(
  asset: Asset,
  folder: { projectId: string; workspace: Workspace }
): Promise<CollectOutcome> {
  const { workspace, projectId } = folder;
  const label = { id: asset.id, name: asset.name };
  const source = await verifiedExternalPath(asset);
  if (!source) {
    return {
      kind: "skipped",
      asset: {
        ...label,
        reason: "The linked file is missing or changed since it was linked"
      }
    };
  }

  let path: string | null = null;
  // The copy has no row until it is verified. Holding its path keeps the
  // reconciler from indexing it as a second asset.
  let release = (): void => undefined;
  const hold = (candidate: string): void => {
    release();
    release = holdPaths(asset.user_id, projectId, [candidate]);
  };
  try {
    const sourceHash = await partialContentHashOfFile(source);
    // A path on the row is a copy an earlier run published and then stopped.
    // It is reused only when it still holds the linked file's bytes. Any
    // other file there is left as it is.
    const pending = await withProjectFolderLock(asset.user_id, projectId, async () => {
      const recorded = await pendingCollectPath(workspace, asset, projectId);
      if (recorded) hold(recorded);
      return recorded;
    });
    if (pending && (await partialHashInFolder(workspace, pending)) === sourceHash) {
      path = pending;
    } else {
      // The bytes are copied outside the folder lock, so a long copy does
      // not hold up other saves. The copy is published only to a free name,
      // so a file another app saves meanwhile is never replaced.
      const published = await claimFile(
        workspace,
        { userId: asset.user_id, projectId },
        workspace.key(IMPORTED_DIRECTORY),
        projectAssetFileStem(asset.name, asset.content_type),
        assetFileExtension(asset.content_type),
        { localPath: source },
        asset.content_type,
        async (candidate) => hold(candidate)
      );
      path = published;
      await recordCollectPath(asset, published);
    }

    const copyHash = await partialHashInFolder(workspace, path);
    if (copyHash !== sourceHash) {
      throw new Error("The copy does not match the linked file");
    }
    if ((await verifiedExternalPath(asset)) !== source) {
      throw new Error("The linked file changed while it was copied");
    }
    const fingerprint = await fingerprintOf(workspace, path, copyHash);

    // The row is read again, so a relink or delete made during the copy is
    // never overwritten.
    const current = await Asset.find(asset.user_id, asset.id);
    if (!current || current.external_path !== asset.external_path) {
      throw new Error("The asset was relinked or deleted while it was copied");
    }
    const expectedMetadata = current.metadata;
    current.workspace_path = path;
    current.external_path = null;
    current.project_id = projectId;
    current.size = fingerprint.workspace_size;
    current.metadata = withWorkspaceFingerprint(
      withoutLinkKeys(current.metadata),
      fingerprint
    );
    if (!(await current.saveIfMetadataMatches(expectedMetadata))) {
      throw new Error("The asset was relinked or deleted while it was copied");
    }
    return { kind: "copied", asset: { ...label, workspace_path: path } };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log.warn("Could not collect a linked asset", { assetId: asset.id, reason });
    if (path) {
      // The file is the copy this collect published. No row names it.
      await removeFile(workspace, path, "Could not remove a failed collect copy");
      try {
        await clearCollectPath(asset.user_id, asset.id, path);
      } catch (saveError) {
        log.warn("Could not clear a failed collect from its asset", {
          assetId: asset.id,
          error: saveError instanceof Error ? saveError.message : String(saveError)
        });
      }
    }
    return { kind: "failed", asset: { ...label, reason } };
  } finally {
    release();
  }
}

/**
 * Copy every linked file of a project into its `Imported/` directory (PRD
 * T6). Each asset keeps its id: its row gets `workspace_path`, and
 * `external_path` is cleared once the copy matches the linked file by size
 * and partial content hash. The linked file itself is never changed.
 *
 * Works one asset at a time, so a run that stops leaves every asset either
 * collected or still linked, and running it again finishes the rest without
 * copying a collected one twice. A linked file that is offline is skipped
 * and reported.
 *
 * Throws {@link ProjectFolderUnavailableError} when the project folder
 * cannot be reached.
 */
export async function collectLinkedAssets(
  args: CollectLinkedAssetsArgs
): Promise<CollectLinkedAssetsResult> {
  const folder = await requireProjectFolder(args.projectId, args.userId);
  const projectIds = new Set([folder.projectId, args.projectId ?? "default"]);
  const linked: Asset[] = [];
  for (const id of projectIds) {
    for (const asset of await Asset.listByProject(args.userId, id)) {
      if (asset.external_path && asset.content_type !== "folder") {
        linked.push(asset);
      }
    }
  }
  linked.sort((a, b) => a.created_at.localeCompare(b.created_at));

  const result: CollectLinkedAssetsResult = {
    copied: [],
    skipped: [],
    failed: [],
    interrupted: false
  };
  for (const asset of linked) {
    if (args.signal?.aborted) {
      result.interrupted = true;
      break;
    }
    // Read again: a long copy before this one leaves the listed row stale,
    // and another run may have collected it meanwhile.
    const fresh = await Asset.find(args.userId, asset.id);
    if (!fresh?.external_path) continue;
    const outcome = await collectOne(fresh, folder);
    if (outcome.kind === "copied") result.copied.push(outcome.asset);
    else result[outcome.kind].push(outcome.asset);
  }
  log.info("Collected linked files", {
    projectId: folder.projectId,
    copied: result.copied.length,
    skipped: result.skipped.length,
    failed: result.failed.length,
    interrupted: result.interrupted
  });
  return result;
}

// Every change of an asset's project goes through `saveAssetInProject` in
// `@nodetool-ai/models`, which sits below this package and reaches project
// folders through the mover installed here.
setAssetFileMover(moveProjectAssetFile);
