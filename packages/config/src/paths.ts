/**
 * Platform-aware paths for Nodetool data files.
 *
 * Single source of truth for default file locations so callers don't need to
 * re-implement OS detection or XDG logic.
 *
 * Priority: explicit env var > platform default.
 *
 * The `node:path` / `node:os` / `node:url` imports are loaded lazily via
 * top-level dynamic import so this module loads on non-Node runtimes
 * (browser, Edge). All exported functions throw if invoked off-Node.
 */

import { IS_NODE, getNodeBuiltinSync } from "./node-import.js";
import { validateSqliteDbPath } from "./sqlite-target.js";

type PathApi = {
  dirname: (p: string) => string;
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
  isAbsolute: (path: string) => boolean;
};
type OsApi = { homedir: () => string };
type UrlApi = { fileURLToPath: (url: string | URL) => string };

const pathLib = getNodeBuiltinSync<PathApi>("node:path");
const osLib = getNodeBuiltinSync<OsApi>("node:os");
const urlLib = getNodeBuiltinSync<UrlApi>("node:url");

/** The environment variables a path resolver reads. */
export type PathEnv = Readonly<Record<string, string | undefined>>;

function notOnNode(name: string): never {
  throw new Error(
    `paths.${name}() is Node-only and not available in this runtime`
  );
}

const dirname = (p: string): string =>
  pathLib ? pathLib.dirname(p) : notOnNode("dirname");
const join = (...parts: string[]): string =>
  pathLib ? pathLib.join(...parts) : notOnNode("join");
const resolve = (...parts: string[]): string =>
  pathLib ? pathLib.resolve(...parts) : notOnNode("resolve");
const homedir = (): string => (osLib ? osLib.homedir() : notOnNode("homedir"));
const fileURLToPath = (url: string | URL): string =>
  urlLib ? urlLib.fileURLToPath(url) : notOnNode("fileURLToPath");

/**
 * A base directory variable such as `XDG_DATA_HOME` or `APPDATA`, or undefined
 * when it is blank. The XDG spec also ignores a relative `XDG_*` value. Using
 * one as is resolved the data directory against the working directory.
 */
function baseDirVariable(env: PathEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  if (!value) return undefined;
  if (name.startsWith("XDG_") && !(pathLib ? pathLib.isAbsolute(value) : false)) {
    return undefined;
  }
  return value;
}

/**
 * Base directory for all Nodetool user data.
 *
 * Must match Python's get_system_data_path() in nodetool-core so both
 * runtimes read/write the same database and assets.
 *
 * - Windows:  %APPDATA%\nodetool          (e.g. C:\Users\<name>\AppData\Roaming\nodetool)
 * - macOS/Linux: $XDG_DATA_HOME/nodetool  (fallback: ~/.local/share/nodetool)
 */
export function getNodetoolDataDir(overrides?: PathEnv): string {
  if (!IS_NODE) return notOnNode("getNodetoolDataDir");
  const env = overrides ?? process.env;
  if (process.platform === "win32") {
    return join(
      baseDirVariable(env, "APPDATA") ?? join(homedir(), "AppData", "Roaming"),
      "nodetool"
    );
  }
  // macOS and Linux: use XDG standard to match Python side
  return join(
    baseDirVariable(env, "XDG_DATA_HOME") ?? join(homedir(), ".local", "share"),
    "nodetool"
  );
}

function normalizeWindowsDrivePath(value: string): string {
  if (process.platform === "win32" && /^\/[A-Za-z]:[\\/]/.test(value)) {
    return value.slice(1);
  }
  return value;
}

/**
 * Return `true` only when a SQLite URI path specifies a real filename under
 * platform-specific separator rules (`A1R5-12`, `A1R6-16`).
 *
 * - On POSIX, `/` is the sole path separator, so `ledger\.` is a valid filename.
 * - On Windows, both `/` and `\` are separators and drive-relative directory
 *   targets (`C:`, `C:.`, `C:..`, `/C:.`, `/C:..`) are rejected.
 */
export function hasValidSqliteFilename(
  value: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (value === "" || value === "." || value === "..") {
    return false;
  }
  if (platform === "win32") {
    return !(
      value.endsWith("/") ||
      value.endsWith("\\") ||
      /[\\/]\.\.?$/.test(value) ||
      /^\/?[A-Za-z]:(?:[\\/]|\.\.?|[\\/]\.\.?)?$/.test(value)
    );
  }
  return !(
    value.endsWith("/") ||
    /\/\.\.?$/.test(value) ||
    /^\/?[A-Za-z]:(?:\/|\.\.?|\/\.\.?)?$/.test(value)
  );
}

function assertNoDatabaseOverrideConflict(env: PathEnv = process.env): void {
  if (env["DB_PATH"]?.trim() && env["DATABASE_URL"]?.trim()) {
    throw new Error(
      "DB_PATH and DATABASE_URL are both set. Use only one database configuration variable."
    );
  }
}

export function getPostgresDatabaseUrl(): string | undefined {
  assertNoDatabaseOverrideConflict();
  const raw = process.env["DATABASE_URL"]?.trim();
  if (!raw) {
    return undefined;
  }
  return /^postgres(?:ql)?:\/\//i.test(raw) ? raw : undefined;
}

/**
 * Resolve a SQLite database path from DATABASE_URL.
 *
 * Supports plain Prisma-style SQLite forms without URI query parameters:
 * - /absolute/path/nodetool.sqlite3
 * - file:./nodetool.sqlite3
 * - file:///absolute/path/nodetool.sqlite3
 * - sqlite:./nodetool.sqlite3
 * - sqlite:///absolute/path/nodetool.sqlite3
 *
 * Rejects SQLite URI query strings/fragments (e.g. `?mode=memory`, `?mode=rw`,
 * `?cache=shared`), in-memory URIs (`file::memory:`), and non-empty `file://`
 * authorities because `better-sqlite3` does not run in SQLite URI mode.
 */
function getDatabaseUrlDbPath(env: PathEnv): string | undefined {
  const rawOriginal = env["DATABASE_URL"];
  const raw = rawOriginal?.trim();
  if (!raw || rawOriginal === undefined) {
    return undefined;
  }
  if (rawOriginal.includes("\0")) {
    throw new Error("SQLite DATABASE_URL must not contain embedded NUL bytes.");
  }

  if (/^file:/i.test(raw)) {
    if (rawOriginal !== raw) {
      throw new Error(
        `SQLite DATABASE_URL ("${rawOriginal}") must not have leading or trailing whitespace.`
      );
    }
    if (raw.includes("?") || raw.includes("#")) {
      throw new Error(
        `Unsupported SQLite URI query or fragment in DATABASE_URL ("${raw}"). Pass a plain "file:<path>" without query parameters, or set DB_PATH=":memory:".`
      );
    }
    const afterScheme = raw.slice("file:".length);
    if (afterScheme === "" || afterScheme.toLowerCase() === ":memory:") {
      throw new Error(
        `Unsupported in-memory SQLite URI in DATABASE_URL ("${raw}"). Set DB_PATH=":memory:" for an in-memory database.`
      );
    }
    if (afterScheme.startsWith("//")) {
      const afterSlashes = afterScheme.slice(2);
      const slashIdx = afterSlashes.indexOf("/");
      const authority = slashIdx === -1 ? afterSlashes : afterSlashes.slice(0, slashIdx);
      if (authority !== "" || slashIdx === -1) {
        throw new Error(
          `Unsupported SQLite file: URI authority in DATABASE_URL ("${raw}"). Pass a plain "file:<path>" or "file:///<absolute-path>" without a host.`
        );
      }
      let decoded: string;
      try {
        decoded = fileURLToPath(new URL(raw));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid SQLite file: URL in DATABASE_URL ("${raw}"): ${msg}`);
      }
      if (decoded.includes("\0")) {
        throw new Error(
          `SQLite DATABASE_URL ("${raw}") resolves to a path containing embedded NUL bytes.`
        );
      }
      if (decoded !== decoded.trim()) {
        throw new Error(
          `SQLite DATABASE_URL ("${raw}") resolves to a path with leading or trailing whitespace.`
        );
      }
      return decoded;
    }
    if (afterScheme !== afterScheme.trim()) {
      throw new Error(
        `SQLite DATABASE_URL ("${raw}") must not have leading or trailing whitespace in its path.`
      );
    }
    return afterScheme;
  }

  if (/^sqlite:/i.test(raw)) {
    if (rawOriginal !== raw) {
      throw new Error(
        `SQLite DATABASE_URL ("${rawOriginal}") must not have leading or trailing whitespace.`
      );
    }
    if (raw.includes("?") || raw.includes("#")) {
      throw new Error(
        `Unsupported SQLite URI query or fragment in DATABASE_URL ("${raw}"). Pass a plain "sqlite:<path>" without query parameters, or set DB_PATH=":memory:".`
      );
    }
    const value = raw.slice("sqlite:".length);
    if (value === "" || value.toLowerCase() === ":memory:") {
      throw new Error(
        `Unsupported in-memory SQLite URI in DATABASE_URL ("${raw}"). Set DB_PATH=":memory:" for an in-memory database.`
      );
    }
    if (value.startsWith("//")) {
      const afterSlashes = value.slice(2);
      if (afterSlashes === "" || afterSlashes.toLowerCase() === ":memory:") {
        throw new Error(
          `Unsupported in-memory or empty SQLite URI in DATABASE_URL ("${raw}"). Pass a plain "sqlite:<path>" or "sqlite:///<absolute-path>", or set DB_PATH=":memory:".`
        );
      }
      const slashIdx = afterSlashes.indexOf("/");
      const authority = slashIdx === -1 ? afterSlashes : afterSlashes.slice(0, slashIdx);
      if (authority !== "" || slashIdx === -1) {
        throw new Error(
          `Unsupported SQLite URI authority in DATABASE_URL ("${raw}"). Pass a plain "sqlite:<path>" or "sqlite:///<absolute-path>" without a host.`
        );
      }
      const rawAbsPath = afterSlashes.slice(slashIdx);
      if (
        rawAbsPath.startsWith("//") ||
        (process.platform === "win32" && rawAbsPath.startsWith("/\\"))
      ) {
        throw new Error(
          `Invalid SQLite DATABASE_URL ("${raw}"). Extra leading slashes are not allowed; pass "sqlite:///<absolute-path>".`
        );
      }
      if (
        rawAbsPath !== rawAbsPath.trim() ||
        !hasValidSqliteFilename(rawAbsPath)
      ) {
        throw new Error(
          `Invalid SQLite DATABASE_URL ("${raw}"). Pass a plain "sqlite:<path>" or "sqlite:///<absolute-path>" with a non-empty filename.`
        );
      }
      const absPath = normalizeWindowsDrivePath(rawAbsPath);
      if (absPath !== absPath.trim() || !hasValidSqliteFilename(absPath)) {
        throw new Error(
          `Invalid SQLite DATABASE_URL ("${raw}"). Pass a plain "sqlite:<path>" or "sqlite:///<absolute-path>" with a non-empty filename.`
        );
      }
      return absPath;
    }
    if (value !== value.trim()) {
      throw new Error(
        `SQLite DATABASE_URL ("${raw}") must not have leading or trailing whitespace in its path.`
      );
    }
    if (!hasValidSqliteFilename(value)) {
      throw new Error(
        `Invalid SQLite DATABASE_URL ("${raw}"). Pass a plain "sqlite:<path>" or "sqlite:///<absolute-path>" with a non-empty filename.`
      );
    }
    return value;
  }

  if (/^[a-z]:[\\/]/i.test(raw) || !/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return rawOriginal;
  }

  // Non-SQLite DATABASE_URL values are handled by callers that support other
  // dialects (for example PostgreSQL via getPostgresDatabaseUrl()). For SQLite
  // path resolution, ignore them and fall back to the default path.
  return undefined;
}

/**
 * Default path for the main SQLite database. Override with DB_PATH or DATABASE_URL.
 * Pass `env` to resolve it for an environment other than `process.env`.
 */
export function getDefaultDbPath(overrides?: PathEnv): string {
  const env = overrides ?? process.env;
  assertNoDatabaseOverrideConflict(env);
  const candidate =
    env["DB_PATH"] !== undefined
      ? env["DB_PATH"]
      : (getDatabaseUrlDbPath(env) ?? join(getNodetoolDataDir(env), "nodetool.sqlite3"));
  validateSqliteDbPath(candidate);
  return candidate;
}

/**
 * Directory containing the resolved SQLite database file (for `writer.lock`
 * and `server.instance.json`). Follows `DB_PATH` / `DATABASE_URL` overrides
 * rather than always returning `getNodetoolDataDir()`.
 */
export function getDbDir(overrides?: PathEnv): string {
  if (!IS_NODE) return notOnNode("getDbDir");
  const dbPath = getDefaultDbPath(overrides);
  if (dbPath === "" || dbPath === ":memory:") {
    return getNodetoolDataDir(overrides);
  }
  return dirname(resolve(dbPath));
}

/** Default path for the vector store database. Override with VECTORSTORE_DB_PATH. */
export function getDefaultVectorstoreDbPath(): string {
  return (
    envValue("VECTORSTORE_DB_PATH") ??
    join(getNodetoolDataDir(), "vectorstore.db")
  );
}

/** Default path for local asset storage. Override with ASSET_FOLDER or STORAGE_PATH. */
export function getDefaultAssetsPath(): string {
  return (
    envValue("ASSET_FOLDER") ??
    envValue("STORAGE_PATH") ??
    join(getNodetoolDataDir(), "assets")
  );
}

/**
 * Default cache directory for the `@huggingface/transformers` (Transformers.js)
 * runtime. Override with TRANSFORMERS_JS_CACHE_DIR.
 *
 * Transformers.js uses its own flat layout (`{cacheDir}/{repo_id}/{file_path}`)
 * which is incompatible with the Python `huggingface_hub` cache, so we keep it
 * under the Nodetool data directory rather than alongside `~/.cache/huggingface`.
 */
export function getDefaultTransformersJsCacheDir(): string {
  return (
    envValue("TRANSFORMERS_JS_CACHE_DIR") ??
    join(getNodetoolDataDir(), "transformers-js-cache")
  );
}

/** Expand a leading `~` (alone or followed by a separator) to the home directory. */
function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(homedir(), value.slice(2));
  }
  return value;
}

/** The value of an environment variable, or undefined when unset or blank. */
function envValue(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/**
 * Hugging Face Hub cache root (the directory holding `models--org--name`).
 *
 * Resolves the variables in the order Python `huggingface_hub` does
 * (`huggingface_hub/constants.py`), so the TypeScript server, the desktop
 * app and the Python worker read and write one cache:
 *
 *   1. `$HF_HUB_CACHE`
 *   2. `$HUGGINGFACE_HUB_CACHE` (legacy name)
 *   3. `$HF_HOME/hub`
 *   4. `$XDG_CACHE_HOME/huggingface/hub`
 *   5. `~/.cache/huggingface/hub`
 *
 * Blank values count as unset. A leading `~` is expanded.
 */
export function getHfHubCacheDir(): string {
  if (!IS_NODE) return notOnNode("getHfHubCacheDir");
  const hubCache = envValue("HF_HUB_CACHE") ?? envValue("HUGGINGFACE_HUB_CACHE");
  if (hubCache) return expandHome(hubCache);
  return join(getHfHomeDir(), "hub");
}

/**
 * Hugging Face home directory (`$HF_HOME`, else `$XDG_CACHE_HOME/huggingface`,
 * else `~/.cache/huggingface`), as Python `huggingface_hub` resolves it. The
 * token file lives here.
 */
export function getHfHomeDir(): string {
  if (!IS_NODE) return notOnNode("getHfHomeDir");
  const hfHome = envValue("HF_HOME");
  if (hfHome) return expandHome(hfHome);
  const xdgCache = envValue("XDG_CACHE_HOME");
  return join(xdgCache ? expandHome(xdgCache) : join(homedir(), ".cache"), "huggingface");
}

/**
 * Directory llama.cpp caches GGUF downloads in, resolved the way llama.cpp's
 * `fs_get_cache_directory` does:
 *
 * - `$LLAMA_CACHE` when set, on every platform.
 * - macOS:   `~/Library/Caches/llama.cpp`
 * - Windows: `%LOCALAPPDATA%\llama.cpp` (fallback `~/AppData/Local/llama.cpp`)
 * - Linux:   `$XDG_CACHE_HOME/llama.cpp` (fallback `~/.cache/llama.cpp`)
 */
export function getLlamaCppCacheDir(): string {
  if (!IS_NODE) return notOnNode("getLlamaCppCacheDir");
  const override = envValue("LLAMA_CACHE");
  if (override) return expandHome(override);
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Caches", "llama.cpp");
  }
  if (process.platform === "win32") {
    return join(
      envValue("LOCALAPPDATA") ?? join(homedir(), "AppData", "Local"),
      "llama.cpp"
    );
  }
  const xdgCache = envValue("XDG_CACHE_HOME");
  return join(xdgCache ? expandHome(xdgCache) : join(homedir(), ".cache"), "llama.cpp");
}

/**
 * Per-user cache root for derived artifacts NodeTool can always rebuild.
 *
 * Separate from {@link getNodetoolDataDir} on purpose: everything under here is
 * safe to delete. Override with NODETOOL_CACHE_DIR.
 *
 * - Windows:     %LOCALAPPDATA%\nodetool\cache
 * - macOS/Linux: $XDG_CACHE_HOME/nodetool  (fallback: ~/.cache/nodetool)
 */
export function getNodetoolCacheDir(): string {
  if (!IS_NODE) return notOnNode("getNodetoolCacheDir");
  const override = process.env["NODETOOL_CACHE_DIR"]?.trim();
  if (override) return override;
  if (process.platform === "win32") {
    return join(
      baseDirVariable(process.env, "LOCALAPPDATA") ?? join(homedir(), "AppData", "Local"),
      "nodetool",
      "cache"
    );
  }
  return join(
    baseDirVariable(process.env, "XDG_CACHE_HOME") ?? join(homedir(), ".cache"),
    "nodetool"
  );
}

/**
 * Return the absolute filesystem path for a storage key.
 * Use this on the server side for direct file reads.
 */
export function getAssetFilePath(key: string): string {
  return join(getDefaultAssetsPath(), key.replace(/^\/+/, ""));
}

/**
 * Build a client-facing URL for a storage key.
 * Returns `/api/storage/<key>` — served by the local HTTP server (file
 * backend) or proxied/redirected to cloud storage by the storage handler.
 */
export function buildAssetUrl(key: string): string {
  // Encode each path segment so reserved chars (`#`, `?`, space, `%`) survive
  // the round-trip through the decoding route (storage-api.ts decodeURIComponent
  // and FileStorageAdapter.keyFromUri). `/` separators are preserved.
  const encoded = key
    .replace(/^\/+/, "")
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  return `/api/storage/${encoded}`;
}

/**
 * Root under which NodeTool keeps the workspace folders it manages itself.
 *
 * A managed workspace is the one every user gets without picking a folder, so
 * a chat turn always has somewhere bounded to read and write. It lives under
 * the data dir rather than the cache dir: an agent's outputs are user data, not
 * a derived artifact that is safe to delete. Override with
 * NODETOOL_WORKSPACES_DIR — a server deployment points it at a mounted volume.
 */
export function getManagedWorkspacesDir(): string {
  if (!IS_NODE) return notOnNode("getManagedWorkspacesDir");
  const override = process.env["NODETOOL_WORKSPACES_DIR"]?.trim();
  if (override) return override;
  return join(getNodetoolDataDir(), "workspaces");
}

/**
 * Storage key prefix of a user's workspace on a deployment that keeps
 * workspaces in object storage rather than on a disk.
 *
 * The same sanitizing as {@link getManagedWorkspaceDir}: the user id is one
 * key segment, and a `/` or `..` inside it would otherwise reach another
 * user's prefix.
 */
export function managedWorkspaceKey(userId: string): string {
  return `workspaces/${sanitizeUserSegment(userId)}`;
}

/**
 * Absolute path of a user's managed default workspace.
 *
 * The user id is a path segment, so anything that is not a safe filename
 * character is replaced — a user id from an external identity provider can
 * carry `/`, `:` or `..`, and each of those would escape the workspaces root.
 */
export function getManagedWorkspaceDir(userId: string): string {
  return join(getManagedWorkspacesDir(), sanitizeUserSegment(userId));
}

/** Where new project folders go when nothing else is configured. */
export const DEFAULT_PROJECTS_DIR = "~/NodeTool";

/**
 * Absolute path of the directory new project folders are created in.
 *
 * `configured` is the `PROJECTS_DIR` setting when the caller has read it from
 * Settings. Unset, the `PROJECTS_DIR` environment variable applies, then
 * `~/NodeTool`. A leading `~` expands to the home directory.
 */
export function getProjectsDir(configured?: string | null): string {
  if (!IS_NODE) return notOnNode("getProjectsDir");
  const value =
    configured?.trim() || envValue("PROJECTS_DIR") || DEFAULT_PROJECTS_DIR;
  return expandHome(value);
}

function sanitizeUserSegment(userId: string): string {
  const safe = userId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
  return safe || "default";
}

/**
 * Whether this deployment backs workspaces with a local folder or with the
 * object storage it already uses for assets.
 *
 * Production has no durable disk worth writing a user's files to — a Fly
 * machine is replaced and the folder goes with it — so a cloud workspace is a
 * key prefix in the asset bucket. `NODETOOL_WORKSPACE_STORAGE` overrides the
 * default either way, which is how a self-hosted server with a mounted volume
 * keeps local workspaces, and how a local install can be pointed at S3.
 */
export function workspaceStorageKind(): "local" | "cloud" {
  const override = process.env["NODETOOL_WORKSPACE_STORAGE"]?.trim();
  if (override === "local" || override === "cloud") return override;
  return process.env["NODETOOL_ENV"] === "production" ? "cloud" : "local";
}
