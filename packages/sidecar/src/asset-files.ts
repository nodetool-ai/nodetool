/**
 * The local file of an asset, for `readAssetBytes` of the daemon store.
 *
 * The daemon keeps an imported file at `<project folder>/<workspace_path>`,
 * for example `~/NodeTool/My Film/Imported/clip.mp4`. `projects.create`
 * makes the project folder under the PROJECTS_DIR setting of the user, else
 * the PROJECTS_DIR environment value, else `~/NodeTool`, and writes
 * `.nodetool/project.json` with the project id into it. The daemon answers no
 * folder path to a client, so the sidecar finds the folder whose manifest
 * names the asset's project under those parents. This is the rule of
 * `findProjectFile` in the native document editor host: the stored path is
 * relative, the file is a regular file and not a link, and it stays inside
 * the one project folder that holds it.
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, posix, resolve, sep, win32 } from "node:path";

/** The manifest that `projects.create` writes into a project folder. */
export const PROJECT_MANIFEST = join(".nodetool", "project.json");

/** The parent of new project folders when no setting or environment value names one, as the daemon's. */
export const DEFAULT_PROJECTS_DIR = "~/NodeTool";

/** A row whose file the sidecar must not read. */
export class AssetFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssetFileRefused";
  }
}

export interface AssetFileOptions {
  /** The asset row of the daemon, or null when the owner has no such asset. */
  readRow(assetId: string): Promise<Record<string, unknown> | null>;
  /** The absolute folders that hold project folders, the likely one first. */
  projectParents(): Promise<readonly string[]>;
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function expandHome(path: string, home: string): string {
  return path === "~" || path.startsWith("~/") || path.startsWith("~\\") ? join(home, path.slice(1)) : path;
}

/**
 * The parents the daemon makes project folders in: the PROJECTS_DIR setting
 * of the user, the PROJECTS_DIR environment value and `~/NodeTool`. The
 * daemon uses the first one that is set. All three are searched, because a
 * project keeps its folder when the setting changes later.
 */
export function projectParents(
  setting: string | null | undefined,
  env: Readonly<Record<string, string | undefined>>,
  home: string
): string[] {
  const parents: string[] = [];
  for (const value of [setting, env.PROJECTS_DIR, DEFAULT_PROJECTS_DIR]) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const expanded = expandHome(trimmed, home);
    if (!isAbsolute(expanded)) continue;
    const absolute = resolve(expanded);
    if (!parents.includes(absolute)) parents.push(absolute);
  }
  return parents;
}

/** True when the stored path is absolute or has a `..` part, on any platform. */
export function leavesFolder(stored: string): boolean {
  if (stored.includes("\0")) return true;
  if (posix.isAbsolute(stored) || win32.isAbsolute(stored) || /^[A-Za-z]:/.test(stored)) return true;
  return stored.split(/[\\/]/).includes("..");
}

async function manifestId(folder: string): Promise<string | null> {
  try {
    const manifest: unknown = JSON.parse(await readFile(join(folder, PROJECT_MANIFEST), "utf8"));
    if (typeof manifest !== "object" || manifest === null) return null;
    const { format, id } = manifest as { format?: unknown; id?: unknown };
    return format === "nodetool.project" && typeof id === "string" ? id : null;
  } catch {
    // No manifest, or one that is not JSON: not a project folder.
    return null;
  }
}

/** The one folder under `parents` whose manifest names `projectId`, or null. */
async function projectFolder(parents: readonly string[], projectId: string): Promise<string | null> {
  const found: string[] = [];
  for (const parent of parents) {
    let entries;
    try {
      entries = await readdir(parent, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    for (const entry of entries) {
      // A link is another folder: the daemon makes each project folder itself.
      if (!entry.isDirectory()) continue;
      const folder = join(parent, entry.name);
      if ((await manifestId(folder)) !== projectId) continue;
      const real = await realpath(folder);
      if (!found.includes(real)) found.push(real);
    }
  }
  if (found.length > 1) {
    throw new AssetFileRefused(`More than one project folder holds project ${projectId}: ${found.join(", ")}`);
  }
  return found[0] ?? null;
}

/**
 * The `localPath` option of the daemon store. Null when the asset, its stored
 * path, its project folder or its file is missing. Throws
 * {@link AssetFileRefused} for a stored path that leaves the project folder,
 * through `..`, an absolute path or a link.
 */
export function assetFileResolver(options: AssetFileOptions): (assetId: string) => Promise<string | null> {
  return async (assetId) => {
    const row = await options.readRow(assetId);
    if (row === null) return null;
    const stored = row.workspace_path;
    const projectId = row.project_id;
    if (typeof stored !== "string" || stored === "" || typeof projectId !== "string" || projectId === "") return null;
    if (leavesFolder(stored)) {
      throw new AssetFileRefused(`The stored path of asset ${assetId} leaves its project folder`);
    }
    const folder = await projectFolder(await options.projectParents(), projectId);
    if (folder === null) return null;
    const candidate = join(folder, ...stored.split(/[\\/]/).filter((part) => part !== "" && part !== "."));
    let info;
    try {
      info = await lstat(candidate);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new AssetFileRefused(`The file of asset ${assetId} is not a regular file in its project folder`);
    }
    // A linked folder on the way can still lead out of the project folder.
    const real = await realpath(candidate);
    if (!real.startsWith(folder + sep)) {
      throw new AssetFileRefused(`The stored path of asset ${assetId} leaves its project folder`);
    }
    return real;
  };
}
