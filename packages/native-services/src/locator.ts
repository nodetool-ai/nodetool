/**
 * Node-only binary and companion-asset locator for NodeTool's native services
 * and Node.js provider sidecar runtime.
 *
 * Implements per-service candidate precedence, compatibility-unit validation,
 * host-anchored npm package resolution, ephemeral cache exclusion, and typed
 * `ResolvedService` results with no silent fallthrough on `invalid` states.
 */
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import {
  dirname,
  join,
  posix as posixPath,
  win32 as win32Path
} from "node:path";
import { fileURLToPath } from "node:url";
import {
  binaryFilename,
  getFamilySpec,
  getServiceSpec,
  isFamilyId,
  isSupportedTargetForFamily,
  NATIVE_SERVICES_CATALOG,
  platformKey,
  platformPackageName,
  type CandidateKind,
  type NativeServiceFamilyId,
  type NativeServiceFamilySpec,
  type NativeServiceSpec,
  type ResolutionFailureReason,
  type ResolutionSource,
  type ServiceId
} from "./catalog.js";

/** Failure reasons returned on `ResolvedService` when `status === "invalid"`. */
export type InvalidResolutionReason = Extract<
  ResolutionFailureReason,
  "invalid_override" | "not_executable" | "missing_asset" | "version_mismatch" | "protocol_mismatch"
>;

/** Failure reasons returned on `ResolvedService` when `status === "unavailable"`. */
export type UnavailableResolutionReason = Extract<
  ResolutionFailureReason,
  "unsupported_target" | "not_installed" | "incompatible_platform" | "ephemeral_cache_excluded"
>;

/** Successful resolution of a native service binary and its companion assets. */
export interface ResolvedServiceFound {
  readonly status: "found";
  readonly service: ServiceId;
  readonly source: ResolutionSource;
  readonly executable: string;
  readonly installationRoot: string;
  readonly version?: string;
  readonly protocolVersion?: number;
  readonly assets: Readonly<Record<string, string>>;
}

/**
 * Authoritative or broken installation detected; callers must not fall through
 * silently to an unrelated candidate.
 */
export interface ResolvedServiceInvalid {
  readonly status: "invalid";
  readonly service: ServiceId;
  readonly source: ResolutionSource;
  readonly executable?: string;
  readonly assets: Readonly<Record<string, string>>;
  readonly reason: InvalidResolutionReason;
  readonly detail: string;
}

/** No compatible installation is present for the requested service and host. */
export interface ResolvedServiceUnavailable {
  readonly status: "unavailable";
  readonly service: ServiceId;
  readonly reason: UnavailableResolutionReason;
  readonly detail: string;
}

/** Discriminated resolution result returned by `resolveService`. */
export type ResolvedService =
  | ResolvedServiceFound
  | ResolvedServiceInvalid
  | ResolvedServiceUnavailable;

/** Linux C library flavor detected or supplied for target compatibility checks. */
export type LinuxLibc = "glibc" | "musl" | "unknown";

/** Native desktop app target identifier for `nodetool-mcp-relay` lookup. */
export type InstalledAppTargetId = "timeline" | "node-editor";

/** Options accepted by `resolveService`. */
export interface ResolveServiceOptions {
  /** Explicit CLI/caller path override (resolved against `invocationDir` if relative). */
  readonly explicitPath?: string;
  /** Documented invocation directory used once to resolve a relative `explicitPath`. */
  readonly invocationDir?: string;
  /** Explicit guest bundle path override (used for `nodetool-graph-runner`). */
  readonly guestBundle?: string;
  /** Host-managed deployment root directory (for example Electron `resources/daemon` or staged backend). */
  readonly managedHostRoot?: string;
  /** Host-managed direct executable path override. */
  readonly managedHostExecutable?: string;
  /** Target OS platform (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Target CPU architecture (defaults to `process.arch`). */
  readonly arch?: string;
  /** Target Linux libc flavor (defaults to runtime detection on Linux hosts). */
  readonly libc?: LinuxLibc;
  /** Current process executable path for adjacent / `../Helpers` lookup (defaults to `process.execPath`). */
  readonly execPath?: string;
  /** User home directory for `~/Applications` expansion (defaults to `env.HOME` or `os.homedir()`). */
  readonly home?: string;
  /** Process environment map (defaults to `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Host package resolution anchor passed to `createRequire(...)`. */
  readonly resolveFrom?: string | URL;
  /** Host package root directory (for example `@nodetool-ai/native-runtime`) for host assets and anchored lookup. */
  readonly hostPackageDir?: string;
  /** Custom npm package directory resolver (for host wrappers and unit tests). */
  readonly resolvePackageDir?: (packageName: string) => string | null;
  /** Expected package version enforced against installed npm platform/host manifests. */
  readonly expectedVersion?: string;
  /** Expected protocol version override (defaults to catalog `protocolVersion` when defined). */
  readonly expectedProtocolVersion?: number;
  /** Native app target for `nodetool-mcp-relay` installed-app and dev-build lookup (defaults to `"timeline"`). */
  readonly appTarget?: InstalledAppTargetId;
  /** Module directory anchor for verified contributor checkout `dev-build` lookup. */
  readonly moduleDir?: string;
  /** Override whether ephemeral package runner caches (`_npx`, `pnpm dlx`, `bunx`, `yarn dlx`) are skipped. */
  readonly excludeEphemeralCaches?: boolean;
  /** Validate required companion assets as one compatibility unit (defaults to `true`). */
  readonly requireCompanionAssets?: boolean;
  /** Require sibling `<stem>.assets/` directory beside `guest.bin`/`guest.js` (defaults to `true`). */
  readonly requireGuestAssets?: boolean;
  /** Optional existence check override (when supplied without `isFile`/`isDirectory`/`isExecutable`, backs them). */
  readonly exists?: (filePath: string) => boolean;
  /** Optional regular-file predicate override. */
  readonly isFile?: (filePath: string) => boolean;
  /** Optional directory predicate override. */
  readonly isDirectory?: (filePath: string) => boolean;
  /** Optional executable-file predicate override. */
  readonly isExecutable?: (filePath: string) => boolean;
  /** Optional UTF-8 file reader override (used for reading `package.json` manifests). */
  readonly readFile?: (filePath: string) => string;
}

/** Options accepted by `resolveHostPackageVersion`. */
export interface ResolveHostPackageVersionOptions {
  /** Optional package name to resolve from `resolveFrom` before reading its manifest version. */
  readonly packageName?: string;
  /** Target platform for path handling (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Custom package directory resolver for tests or host wrappers. */
  readonly resolvePackageDir?: (packageName: string) => string | null;
  /** Optional existence check override. */
  readonly exists?: (filePath: string) => boolean;
  /** Optional regular-file predicate override. */
  readonly isFile?: (filePath: string) => boolean;
  /** Optional directory predicate override. */
  readonly isDirectory?: (filePath: string) => boolean;
  /** Optional UTF-8 file reader override. */
  readonly readFile?: (filePath: string) => string;
}

/** Options accepted by `resolveHostAnchorMetadata`. */
export interface ResolveHostAnchorOptions {
  /** Primary resolution anchor (file path, directory, or `file://` URL). */
  readonly resolveFrom?: string | URL;
  /** Additional candidate anchors searched in order for nested non-hoisted installs. */
  readonly additionalResolveFrom?: readonly (string | URL)[];
  /** Explicit owning host package root directory (bypasses discovery when supplied). */
  readonly hostPackageDir?: string;
  /** Custom package directory resolver for tests or host wrappers. */
  readonly resolvePackageDir?: (packageName: string) => string | null;
  /** Target platform for path handling (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Optional existence check override. */
  readonly exists?: (filePath: string) => boolean;
  /** Optional regular-file predicate override. */
  readonly isFile?: (filePath: string) => boolean;
  /** Optional directory predicate override. */
  readonly isDirectory?: (filePath: string) => boolean;
  /** Optional UTF-8 file reader override. */
  readonly readFile?: (filePath: string) => string;
}

/** Shared owning host-package anchor and manifest version derived for a native service family. */
export interface HostAnchorMetadata {
  readonly family: NativeServiceFamilyId;
  readonly hostPackage: string;
  readonly hostPackageDir: string | null;
  readonly manifestPath: string | null;
  /** Anchor suitable for `createRequire(...)` / `resolvePackageDirFrom(...)`. */
  readonly resolveFrom: string | URL | undefined;
  /** Version declared in the owning host package's `package.json`, when readable. */
  readonly expectedVersion: string | undefined;
}

/** Provenance source for a resolved Node.js runtime used by the provider sidecar. */
export type SidecarNodeSource = "explicit" | "env" | "managed-host" | "process" | "dev-path";

/** Resolved Node.js runtime for launching `sidecar.mjs`. */
export type ResolvedSidecarNode =
  | {
      readonly status: "found";
      readonly source: SidecarNodeSource;
      readonly executable: string;
      /**
       * True when `executable` is an Electron binary running with `ELECTRON_RUN_AS_NODE=1`.
       * Parents must keep `ELECTRON_RUN_AS_NODE=1` in the sidecar environment or supply a standalone Node binary.
       */
      readonly requiresRunAsNode: boolean;
    }
  | {
      readonly status: "invalid";
      readonly source: Exclude<SidecarNodeSource, "dev-path" | "process">;
      readonly executable?: string;
      readonly reason: Extract<InvalidResolutionReason, "invalid_override" | "not_executable">;
      readonly detail: string;
    }
  | {
      readonly status: "unavailable";
      readonly reason: "electron_without_run_as_node" | "not_installed";
      readonly detail: string;
    };

/** Options accepted by `resolveSidecarNode`. */
export interface ResolveSidecarNodeOptions {
  /** Explicit Node executable path override. */
  readonly explicitPath?: string;
  /** Documented invocation directory used once to resolve a relative `explicitPath`. */
  readonly invocationDir?: string;
  /** Bundled backend folder containing `runtime/node(.exe)` (overrides `NT_BUNDLED_BACKEND_DIR`). */
  readonly bundledBackendDir?: string;
  /** Permit ambient `PATH` lookup for `node(.exe)` in development runs (defaults to `false`). */
  readonly allowPathFallback?: boolean;
  /** Environment variables (defaults to `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Current executable path (defaults to `process.execPath`). */
  readonly execPath?: string;
  /** Process version map used to detect Electron (`versions.electron`, defaults to `process.versions`). */
  readonly versions?: Readonly<Record<string, string | undefined>>;
  /** Target platform (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Optional existence check override. */
  readonly exists?: (filePath: string) => boolean;
  /** Optional regular-file predicate override. */
  readonly isFile?: (filePath: string) => boolean;
  /** Optional executable-file predicate override. */
  readonly isExecutable?: (filePath: string) => boolean;
}

interface PathOps {
  readonly basename: (p: string, suffix?: string) => string;
  readonly dirname: (p: string) => string;
  readonly extname: (p: string) => string;
  readonly join: (...paths: string[]) => string;
  readonly parse: (p: string) => { readonly root: string };
  readonly resolve: (...paths: string[]) => string;
}

interface FsOps {
  readonly isFile: (filePath: string) => boolean;
  readonly isDirectory: (filePath: string) => boolean;
  readonly isExecutable: (filePath: string) => boolean;
  readonly readFile: (filePath: string) => string;
}

interface ParsedPackageManifest {
  readonly name?: string;
  readonly version?: string;
  readonly protocolVersion?: number;
  readonly workspaces?: readonly string[];
}

interface CandidateResolutionState {
  skippedEphemeralCacheDir: string | null;
  unsupportedTarget: boolean;
  incompatiblePlatform: boolean;
}

interface ProcessReportHeader {
  readonly glibcVersionRuntime?: string;
}

interface ProcessReportPayload {
  readonly header?: ProcessReportHeader;
}

const EPHEMERAL_CACHE_PATTERN =
  /(?:^|[\\/])(?:_npx|(?:pnpm|pnpm-cache|yarn)[\\/]dlx|yarn-dlx[^\\/]*|bunx(?:-[^\\/]+)?|dlx-[^\\/]+)(?:[\\/]|$)/i;

const APPIMAGE_MOUNT_PATTERN = /(?:^|[\\/])tmp[\\/]\.mount_[^\\/]+(?:[\\/]|$)/i;

let cachedLinuxLibc: LinuxLibc | undefined;

function isStringValue(value: string | number | boolean | null | undefined): value is string {
  return typeof value === "string";
}

function isNumberValue(value: string | number | boolean | null | undefined): value is number {
  return typeof value === "number";
}

function hasErrnoCode(error: Error): error is NodeJS.ErrnoException {
  return "code" in error && typeof error.code === "string";
}

function pathOpsFor(platform: NodeJS.Platform): PathOps {
  return platform === "win32" ? win32Path : posixPath;
}

function isAbsoluteForPlatform(candidate: string, platform: NodeJS.Platform): boolean {
  if (candidate.length === 0 || candidate.includes("\0")) {
    return false;
  }
  if (platform === "win32") {
    return (
      win32Path.isAbsolute(candidate) &&
      (/^[a-zA-Z]:[\\/]/.test(candidate) || /^\\\\[^\\]+[\\/][^\\]+/.test(candidate))
    );
  }
  return posixPath.isAbsolute(candidate);
}

function resolveExplicitPathInput(
  raw: string,
  invocationDir: string | undefined,
  platform: NodeJS.Platform,
  pathOps: PathOps
): { readonly ok: true; readonly resolvedPath: string } | { readonly ok: false } {
  if (raw.length === 0 || raw.includes("\0")) {
    return { ok: false };
  }
  if (isAbsoluteForPlatform(raw, platform)) {
    return { ok: true, resolvedPath: raw };
  }
  const trimmedInvDir = invocationDir?.trim();
  if (!trimmedInvDir || !isAbsoluteForPlatform(trimmedInvDir, platform)) {
    return { ok: false };
  }
  return { ok: true, resolvedPath: pathOps.resolve(trimmedInvDir, raw) };
}

function isUrlInstance(value: string | URL): value is URL {
  return value instanceof URL;
}

function normalizeAnchorPath(anchor: string | URL): string {
  if (isUrlInstance(anchor)) {
    return fileURLToPath(anchor);
  }
  if (anchor.startsWith("file://")) {
    return fileURLToPath(anchor);
  }
  return anchor;
}

function findEnclosingPackageManifest(
  startPath: string,
  expectedPackageName: string | undefined,
  pathOps: PathOps,
  fsOps: FsOps
): {
  readonly dir: string;
  readonly manifestPath: string;
  readonly manifest: ParsedPackageManifest;
} | null {
  let dir = fsOps.isDirectory(startPath) ? startPath : pathOps.dirname(startPath);
  for (;;) {
    const manifestPath = pathOps.join(dir, "package.json");
    const manifest = readPackageManifest(manifestPath, fsOps);
    if (manifest !== null) {
      if (expectedPackageName !== undefined) {
        if (manifest.name === expectedPackageName) {
          return { dir, manifestPath, manifest };
        }
      } else if (manifest.version !== undefined || manifest.name !== undefined) {
        return { dir, manifestPath, manifest };
      }
    }
    const parent = pathOps.dirname(dir);
    if (parent === dir || dir === pathOps.parse(dir).root) {
      return null;
    }
    dir = parent;
  }
}

function defaultIsFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    // Missing or unreadable path is treated as non-file.
    return false;
  }
}

function defaultIsDirectory(filePath: string): boolean {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    // Missing or unreadable path is treated as non-directory.
    return false;
  }
}

function defaultIsExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  if (!defaultIsFile(filePath)) {
    return false;
  }
  if (platform === "win32") {
    return true;
  }
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    // File lacks execute permission for the current user.
    return false;
  }
}

function createFsOps(
  platform: NodeJS.Platform,
  options: Pick<ResolveServiceOptions, "exists" | "isFile" | "isDirectory" | "isExecutable" | "readFile">
): FsOps {
  const isFileFn = options.isFile ?? options.exists ?? defaultIsFile;
  const isDirectoryFn = options.isDirectory ?? options.exists ?? defaultIsDirectory;
  const isExecutableFn =
    options.isExecutable ??
    (options.isFile !== undefined || options.exists !== undefined
      ? isFileFn
      : (filePath: string): boolean => defaultIsExecutable(filePath, platform));
  const readFileFn = options.readFile ?? ((filePath: string): string => readFileSync(filePath, "utf8"));
  return {
    isFile: isFileFn,
    isDirectory: isDirectoryFn,
    isExecutable: isExecutableFn,
    readFile: readFileFn
  };
}

/**
 * Return true when `candidatePath` resides inside an ephemeral package runner
 * cache (`_npx`, `pnpm dlx`, `bunx`, `yarn dlx`) that must not be persisted.
 */
export function isEphemeralCachePath(candidatePath: string): boolean {
  return EPHEMERAL_CACHE_PATTERN.test(candidatePath);
}

/**
 * Return true when `candidatePath` points inside an ephemeral Linux AppImage
 * FUSE mount (`$APPDIR` or `/tmp/.mount_*`).
 */
export function isEphemeralAppImagePath(
  candidatePath: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  if (APPIMAGE_MOUNT_PATTERN.test(candidatePath)) {
    return true;
  }
  const appDir = env["APPDIR"]?.trim();
  if (appDir) {
    const normalizedCandidate = candidatePath.replaceAll("\\", "/");
    const normalizedAppDir = appDir.replaceAll("\\", "/").replace(/\/+$/, "");
    if (
      normalizedAppDir.length > 0 &&
      (normalizedCandidate === normalizedAppDir ||
        normalizedCandidate.startsWith(`${normalizedAppDir}/`))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Detect whether the current Linux host runs glibc or musl using Node's
 * process report header. Returns `"unknown"` on non-Linux hosts or when the
 * runtime header does not expose libc details.
 */
function isProcessReport(
  value: ProcessReportPayload | null | undefined
): value is ProcessReportPayload {
  return typeof value === "object" && value !== null;
}

function isProcessReportHeader(
  value: ProcessReportHeader | null | undefined
): value is ProcessReportHeader {
  return typeof value === "object" && value !== null;
}

export function detectLinuxLibc(): LinuxLibc {
  if (process.platform !== "linux") {
    return "unknown";
  }
  if (cachedLinuxLibc !== undefined) {
    return cachedLinuxLibc;
  }
  try {
    // SAFETY: process.report.getReport() returns a plain JSON object on Node; we guard every property below.
    const report = process.report?.getReport?.() as ProcessReportPayload | null | undefined;
    if (isProcessReport(report) && isProcessReportHeader(report.header)) {
      const glibcVersion = report.header.glibcVersionRuntime;
      if (isStringValue(glibcVersion) && glibcVersion.length > 0) {
        cachedLinuxLibc = "glibc";
        return cachedLinuxLibc;
      }
      // On Linux, Node omits glibcVersionRuntime on musl builds.
      cachedLinuxLibc = "musl";
      return cachedLinuxLibc;
    }
  } catch {
    // Process report can be restricted in sandboxed runtimes.
  }
  cachedLinuxLibc = "unknown";
  return cachedLinuxLibc;
}

interface RawPackageManifest {
  readonly name?: string | number | boolean | null;
  readonly version?: string | number | boolean | null;
  readonly protocolVersion?: string | number | boolean | null;
  readonly workspaces?: readonly (string | number | boolean | null)[] | string | number | boolean | null;
}

function isNonNullObject(
  value: RawPackageManifest | ProcessReportPayload | ProcessReportHeader | null | undefined
): value is RawPackageManifest {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePackageManifestText(text: string): ParsedPackageManifest | null {
  try {
    // SAFETY: Non-object values fail the isNonNullObject check below, and each field is checked individually.
    const parsed = JSON.parse(text) as RawPackageManifest | null;
    if (!isNonNullObject(parsed)) {
      return null;
    }
    const name = isStringValue(parsed.name) ? parsed.name : undefined;
    const version = isStringValue(parsed.version) ? parsed.version : undefined;
    const protocolVersion = isNumberValue(parsed.protocolVersion)
      ? parsed.protocolVersion
      : undefined;
    const workspaces =
      Array.isArray(parsed.workspaces) && parsed.workspaces.every(isStringValue)
        ? parsed.workspaces
        : undefined;
    const result: ParsedPackageManifest = {
      ...(name !== undefined ? { name } : undefined),
      ...(version !== undefined ? { version } : undefined),
      ...(protocolVersion !== undefined ? { protocolVersion } : undefined),
      ...(workspaces !== undefined ? { workspaces } : undefined)
    };
    return result;
  } catch {
    // Malformed JSON manifest is reported by callers as invalid metadata.
    return null;
  }
}

function readPackageManifest(manifestPath: string, fsOps: FsOps): ParsedPackageManifest | null {
  if (!fsOps.isFile(manifestPath)) {
    return null;
  }
  try {
    return parsePackageManifestText(fsOps.readFile(manifestPath));
  } catch {
    // Unreadable package.json is handled as missing/corrupt metadata.
    return null;
  }
}

function findPackageRoot(entryPath: string, packageName: string): string | null {
  let dir = dirname(entryPath);
  for (;;) {
    const manifestPath = join(dir, "package.json");
    if (existsSync(manifestPath)) {
      try {
        const parsed = parsePackageManifestText(readFileSync(manifestPath, "utf8"));
        if (parsed?.name === packageName) {
          return dir;
        }
      } catch {
        // Keep walking upward if an intermediate package.json cannot be read.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function createRequireForAnchor(anchor: string | URL): NodeRequire | null {
  try {
    return createRequire(anchor);
  } catch (error) {
    const code = error instanceof Error && hasErrnoCode(error) ? error.code : undefined;
    if (code !== "ERR_INVALID_ARG_VALUE" || typeof anchor !== "string") {
      throw error;
    }
    if (anchor.includes("\\")) {
      const posixNormalized = anchor.replaceAll("\\", "/");
      if (posixNormalized.startsWith("/")) {
        try {
          return createRequire(posixNormalized);
        } catch {
          return null;
        }
      }
    }
    return null;
  }
}

/**
 * Resolve an installed npm package directory anchored at `anchor` (file path
 * or `file://` URL) via `createRequire(anchor)`. Falls back to walking up from
 * the package entry when `./package.json` is not in `exports`.
 */
export function resolvePackageDirFrom(anchor: string | URL, packageName: string): string | null {
  const req = createRequireForAnchor(anchor);
  if (req === null) {
    return null;
  }
  try {
    return dirname(req.resolve(`${packageName}/package.json`));
  } catch (error) {
    const code = error instanceof Error && hasErrnoCode(error) ? error.code : undefined;
    if (code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
      return null;
    }
  }
  try {
    return findPackageRoot(req.resolve(packageName), packageName);
  } catch {
    // Package is not installed from this resolution anchor.
    return null;
  }
}

/**
 * Resolve the owning package version from a module anchor (`import.meta.url`,
 * file path, directory, or `file://` URL).
 *
 * When `options.packageName` is specified, locates that package directory from
 * `resolveFrom` (or detects when `resolveFrom` already resides inside it) and
 * reads its `package.json` `version`. Otherwise reads the nearest enclosing
 * package manifest's `version`.
 */
export function resolveHostPackageVersion(
  resolveFrom: string | URL,
  options: ResolveHostPackageVersionOptions = {}
): string | undefined {
  const platform = options.platform ?? process.platform;
  const pathOps = pathOpsFor(platform);
  const fsOps = createFsOps(platform, options);
  const anchorPath = normalizeAnchorPath(resolveFrom);

  if (options.packageName !== undefined) {
    const enclosing = findEnclosingPackageManifest(
      anchorPath,
      options.packageName,
      pathOps,
      fsOps
    );
    if (enclosing !== null) {
      return enclosing.manifest.version;
    }
    const pkgDir =
      options.resolvePackageDir !== undefined
        ? options.resolvePackageDir(options.packageName)
        : resolvePackageDirFrom(resolveFrom, options.packageName);
    if (pkgDir === null) {
      return undefined;
    }
    return readPackageManifest(pathOps.join(pkgDir, "package.json"), fsOps)?.version;
  }

  return findEnclosingPackageManifest(anchorPath, undefined, pathOps, fsOps)?.manifest.version;
}

/**
 * Derive the owning host package directory, `createRequire` resolution anchor,
 * and manifest `expectedVersion` for a native service family or service ID
 * (`F18` / `ASTRA-11` / `SOL-15`).
 *
 * Both runtime adapters and diagnostics call this helper so nested non-hoisted
 * installs and host-vs-platform version checks share one exact anchor and
 * expected version.
 */
export function resolveHostAnchorMetadata(
  familyOrServiceId: NativeServiceFamilyId | ServiceId,
  options: ResolveHostAnchorOptions = {}
): HostAnchorMetadata {
  const family = isFamilyId(familyOrServiceId)
    ? getFamilySpec(familyOrServiceId)
    : getFamilySpec(getServiceSpec(familyOrServiceId).family);
  const platform = options.platform ?? process.platform;
  const pathOps = pathOpsFor(platform);
  const fsOps = createFsOps(platform, options);

  let hostPackageDir: string | null = null;
  if (options.hostPackageDir !== undefined) {
    hostPackageDir = options.hostPackageDir;
  } else if (options.resolvePackageDir !== undefined) {
    hostPackageDir = options.resolvePackageDir(family.hostPackage);
  } else {
    const anchors: Array<string | URL> = [];
    if (options.resolveFrom !== undefined) {
      anchors.push(options.resolveFrom);
    }
    if (options.additionalResolveFrom !== undefined) {
      anchors.push(...options.additionalResolveFrom);
    }
    for (const anchor of anchors) {
      const enclosing = findEnclosingPackageManifest(
        normalizeAnchorPath(anchor),
        family.hostPackage,
        pathOps,
        fsOps
      );
      if (enclosing !== null) {
        hostPackageDir = enclosing.dir;
        break;
      }
      const resolved = resolvePackageDirFrom(anchor, family.hostPackage);
      if (resolved !== null) {
        hostPackageDir = resolved;
        break;
      }
    }
    if (hostPackageDir === null) {
      hostPackageDir = resolvePackageDirFrom(import.meta.url, family.hostPackage);
    }
  }

  if (hostPackageDir === null) {
    return {
      family: family.id,
      hostPackage: family.hostPackage,
      hostPackageDir: null,
      manifestPath: null,
      resolveFrom: options.resolveFrom,
      expectedVersion: undefined
    };
  }

  const manifestPath = pathOps.join(hostPackageDir, "package.json");
  const manifest = readPackageManifest(manifestPath, fsOps);
  const versionMatchesHost =
    manifest !== null &&
    (manifest.name === undefined || manifest.name === family.hostPackage);
  return {
    family: family.id,
    hostPackage: family.hostPackage,
    hostPackageDir,
    manifestPath,
    resolveFrom: manifestPath,
    expectedVersion: versionMatchesHost ? manifest.version : undefined
  };
}

function resolveAnchoredPackageDir(
  packageName: string,
  hostAnchor: HostAnchorMetadata,
  options: ResolveServiceOptions
): string | null {
  if (options.resolvePackageDir !== undefined) {
    return options.resolvePackageDir(packageName);
  }
  if (hostAnchor.hostPackageDir !== null && hostAnchor.manifestPath !== null) {
    const fromHost = resolvePackageDirFrom(hostAnchor.manifestPath, packageName);
    if (fromHost !== null) {
      return fromHost;
    }
  }
  if (options.resolveFrom !== undefined) {
    const fromCaller = resolvePackageDirFrom(options.resolveFrom, packageName);
    if (fromCaller !== null) {
      return fromCaller;
    }
  }
  return resolvePackageDirFrom(import.meta.url, packageName);
}

function resolveHostPackageDir(
  family: NativeServiceFamilySpec,
  options: ResolveServiceOptions,
  platform: NodeJS.Platform
): string | null {
  return resolveHostAnchorMetadata(family.id, {
    resolveFrom: options.resolveFrom,
    hostPackageDir: options.hostPackageDir,
    resolvePackageDir: options.resolvePackageDir,
    platform,
    exists: options.exists,
    isFile: options.isFile,
    isDirectory: options.isDirectory,
    readFile: options.readFile
  }).hostPackageDir;
}

function inferInstallationRoot(
  executable: string,
  source: ResolutionSource,
  platform: NodeJS.Platform,
  pathOps: PathOps,
  explicitRoot?: string
): string {
  if (explicitRoot !== undefined) {
    return explicitRoot;
  }
  if (platform === "darwin" && (source === "installed-app" || source === "adjacent")) {
    const normalized = executable.replaceAll("\\", "/");
    const marker = ".app/Contents/";
    const idx = normalized.indexOf(marker);
    if (idx !== -1) {
      return executable.slice(0, idx + ".app".length);
    }
  }
  return pathOps.dirname(executable);
}

function guestAssetsDirForBundle(bundlePath: string, pathOps: PathOps): string {
  const dir = pathOps.dirname(bundlePath);
  const ext = pathOps.extname(bundlePath);
  const stem = pathOps.basename(bundlePath, ext);
  return pathOps.join(dir, `${stem}.assets`);
}

function resolveExplicitOrEnvGuestOverride(
  options: ResolveServiceOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  pathOps: PathOps,
  fsOps: FsOps
):
  | { readonly kind: "none" }
  | { readonly kind: "found"; readonly bundlePath: string }
  | { readonly kind: "invalid"; readonly detail: string } {
  const explicit = options.guestBundle?.trim();
  if (explicit) {
    const resolved = resolveExplicitPathInput(
      explicit,
      options.invocationDir,
      platform,
      pathOps
    );
    if (!resolved.ok) {
      return {
        kind: "invalid",
        detail: `Explicit guestBundle override must be an absolute path or paired with an absolute invocationDir: ${explicit}`
      };
    }
    if (!fsOps.isFile(resolved.resolvedPath)) {
      return {
        kind: "invalid",
        detail: `Explicit guestBundle override does not exist or is not a file: ${resolved.resolvedPath}`
      };
    }
    return { kind: "found", bundlePath: resolved.resolvedPath };
  }
  const envVarName = NATIVE_SERVICES_CATALOG.services["nodetool-graph-runner"].guestBundleEnvVar;
  const fromEnv = envVarName ? env[envVarName]?.trim() : undefined;
  if (fromEnv) {
    if (!isAbsoluteForPlatform(fromEnv, platform)) {
      return {
        kind: "invalid",
        detail: `${envVarName} must be an absolute path: ${fromEnv}`
      };
    }
    if (!fsOps.isFile(fromEnv)) {
      return {
        kind: "invalid",
        detail: `${envVarName} does not exist or is not a file: ${fromEnv}`
      };
    }
    return { kind: "found", bundlePath: fromEnv };
  }
  return { kind: "none" };
}

interface CompanionValidationSuccess {
  readonly ok: true;
  readonly assets: Readonly<Record<string, string>>;
}

interface CompanionValidationFailure {
  readonly ok: false;
  readonly reason: InvalidResolutionReason;
  readonly detail: string;
  readonly assets: Readonly<Record<string, string>>;
}

type CompanionValidationResult = CompanionValidationSuccess | CompanionValidationFailure;

function validateGraphRunnerCompanions(
  executable: string,
  source: ResolutionSource,
  family: NativeServiceFamilySpec,
  options: ResolveServiceOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  pathOps: PathOps,
  fsOps: FsOps,
  npmPkgDir: string | null,
  npmVersion: string | undefined
): CompanionValidationResult {
  const assets: Record<string, string> = {};
  const requireCompanions = options.requireCompanionAssets !== false;
  const requireGuestAssets = options.requireGuestAssets ?? requireCompanions;

  const override = resolveExplicitOrEnvGuestOverride(options, env, platform, pathOps, fsOps);
  if (override.kind === "invalid") {
    return {
      ok: false,
      reason: "invalid_override",
      detail: override.detail,
      assets
    };
  }

  let guestBundlePath: string | null = override.kind === "found" ? override.bundlePath : null;

  if (guestBundlePath === null) {
    if (source === "npm-package") {
      const hostDir = resolveHostPackageDir(family, options, platform);
      if (hostDir !== null) {
        const hostManifest = readPackageManifest(pathOps.join(hostDir, "package.json"), fsOps);
        const expectedVer = options.expectedVersion ?? npmVersion;
        if (
          expectedVer !== undefined &&
          hostManifest?.version !== undefined &&
          hostManifest.version !== expectedVer
        ) {
          return {
            ok: false,
            reason: "version_mismatch",
            detail: `Host package ${family.hostPackage}@${hostManifest.version} does not match expected version ${expectedVer}`,
            assets
          };
        }
        for (const rel of ["modules/guest.bin", "modules/guest.js"]) {
          const candidate = pathOps.join(hostDir, rel);
          if (fsOps.isFile(candidate)) {
            guestBundlePath = candidate;
            break;
          }
        }
      }
      if (guestBundlePath === null && npmPkgDir !== null) {
        for (const rel of [
          "bin/guest.bin",
          "bin/guest.js",
          "bin/modules/guest.bin",
          "bin/modules/guest.js"
        ]) {
          const candidate = pathOps.join(npmPkgDir, rel);
          if (fsOps.isFile(candidate)) {
            guestBundlePath = candidate;
            break;
          }
        }
      }
    } else {
      // Custom, managed-host, adjacent, or dev-build runners must pair with a
      // guest bundle in the same installation unit (never an unrelated npm host).
      const exeDir = pathOps.dirname(executable);
      const candidates: string[] = [
        pathOps.join(exeDir, "guest.bin"),
        pathOps.join(exeDir, "guest.js"),
        pathOps.join(exeDir, "modules", "guest.bin"),
        pathOps.join(exeDir, "modules", "guest.js")
      ];
      if (platform === "darwin") {
        const resourcesDir = pathOps.join(pathOps.dirname(exeDir), "Resources");
        candidates.push(
          pathOps.join(resourcesDir, "guest.bin"),
          pathOps.join(resourcesDir, "guest.js"),
          pathOps.join(resourcesDir, "modules", "guest.bin"),
          pathOps.join(resourcesDir, "modules", "guest.js")
        );
      }
      if (source === "managed-host" && options.managedHostRoot) {
        candidates.push(
          pathOps.join(options.managedHostRoot, "modules", "guest.bin"),
          pathOps.join(options.managedHostRoot, "modules", "guest.js")
        );
      }
      for (const candidate of candidates) {
        if (fsOps.isFile(candidate)) {
          guestBundlePath = candidate;
          break;
        }
      }
    }
  }

  if (guestBundlePath === null) {
    if (requireCompanions) {
      return {
        ok: false,
        reason: "missing_asset",
        detail: `Missing companion guest bundle (guest.bin or guest.js) for nodetool-graph-runner at ${executable}`,
        assets
      };
    }
    return { ok: true, assets };
  }

  assets["guestBundle"] = guestBundlePath;
  const assetsDir = guestAssetsDirForBundle(guestBundlePath, pathOps);
  if (fsOps.isDirectory(assetsDir)) {
    assets["guestAssets"] = assetsDir;
  } else if (requireGuestAssets) {
    return {
      ok: false,
      reason: "missing_asset",
      detail: `Missing companion guest assets directory ${assetsDir} for guest bundle ${guestBundlePath}`,
      assets
    };
  }
  return { ok: true, assets };
}

function validateStandardCompanions(
  service: NativeServiceSpec,
  executable: string,
  platform: NodeJS.Platform,
  pathOps: PathOps,
  fsOps: FsOps,
  requireCompanions: boolean
): CompanionValidationResult {
  const assets: Record<string, string> = {};
  const exeDir = pathOps.dirname(executable);

  for (const [assetKey, assetSpec] of Object.entries(service.companionAssets)) {
    let foundPath: string | null = null;
    let nonExecutablePath: string | null = null;

    for (const rawRel of assetSpec.relativePaths) {
      if (rawRel.startsWith("../Resources/") && platform !== "darwin") {
        continue;
      }
      const rel =
        assetSpec.kind === "executable" ? binaryFilename(rawRel, platform) : rawRel;
      const candidate = pathOps.resolve(exeDir, rel);
      if (assetSpec.kind === "directory") {
        if (fsOps.isDirectory(candidate)) {
          foundPath = candidate;
          break;
        }
      } else if (assetSpec.kind === "executable") {
        if (fsOps.isExecutable(candidate)) {
          foundPath = candidate;
          break;
        }
        if (fsOps.isFile(candidate)) {
          nonExecutablePath = candidate;
        }
      } else if (fsOps.isFile(candidate)) {
        foundPath = candidate;
        break;
      }
    }

    if (foundPath !== null) {
      assets[assetKey] = foundPath;
      continue;
    }
    if (nonExecutablePath !== null && requireCompanions && assetSpec.required) {
      return {
        ok: false,
        reason: "not_executable",
        detail: `Companion executable "${assetKey}" is not executable: ${nonExecutablePath}`,
        assets
      };
    }
    if (requireCompanions && assetSpec.required) {
      return {
        ok: false,
        reason: "missing_asset",
        detail: `Missing required companion asset "${assetKey}" for ${service.id} beside ${executable}`,
        assets
      };
    }
  }

  return { ok: true, assets };
}

function validateResolvedExecutable(
  service: NativeServiceSpec,
  family: NativeServiceFamilySpec,
  executable: string,
  source: ResolutionSource,
  options: ResolveServiceOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  pathOps: PathOps,
  fsOps: FsOps,
  meta: {
    readonly installationRoot?: string;
    readonly npmPkgDir?: string | null;
    readonly version?: string;
    readonly protocolVersion?: number;
  }
): ResolvedServiceFound | ResolvedServiceInvalid {
  if (!fsOps.isExecutable(executable)) {
    return {
      status: "invalid",
      service: service.id,
      source,
      executable,
      assets: {},
      reason: "not_executable",
      detail: `${service.id} at ${executable} is not executable`
    };
  }

  const requireCompanions = options.requireCompanionAssets !== false;
  const companionResult =
    service.id === "nodetool-graph-runner"
      ? validateGraphRunnerCompanions(
          executable,
          source,
          family,
          options,
          env,
          platform,
          pathOps,
          fsOps,
          meta.npmPkgDir ?? null,
          meta.version
        )
      : validateStandardCompanions(
          service,
          executable,
          platform,
          pathOps,
          fsOps,
          requireCompanions
        );

  if (!companionResult.ok) {
    return {
      status: "invalid",
      service: service.id,
      source,
      executable,
      assets: companionResult.assets,
      reason: companionResult.reason,
      detail: companionResult.detail
    };
  }

  const installationRoot = inferInstallationRoot(
    executable,
    source,
    platform,
    pathOps,
    meta.installationRoot
  );

  if (meta.version !== undefined && meta.protocolVersion !== undefined) {
    return {
      status: "found",
      service: service.id,
      source,
      executable,
      installationRoot,
      version: meta.version,
      protocolVersion: meta.protocolVersion,
      assets: companionResult.assets
    };
  }
  if (meta.version !== undefined) {
    return {
      status: "found",
      service: service.id,
      source,
      executable,
      installationRoot,
      version: meta.version,
      assets: companionResult.assets
    };
  }
  if (meta.protocolVersion !== undefined) {
    return {
      status: "found",
      service: service.id,
      source,
      executable,
      installationRoot,
      protocolVersion: meta.protocolVersion,
      assets: companionResult.assets
    };
  }
  return {
    status: "found",
    service: service.id,
    source,
    executable,
    installationRoot,
    assets: companionResult.assets
  };
}

function isNodetoolCheckoutRoot(
  dir: string,
  pathOps: PathOps,
  fsOps: FsOps
): boolean {
  const rootManifest = readPackageManifest(pathOps.join(dir, "package.json"), fsOps);
  if (rootManifest?.name !== "nodetool" || !Array.isArray(rootManifest.workspaces)) {
    return false;
  }
  return (
    rootManifest.workspaces.includes("packages/cli-mcp") ||
    rootManifest.workspaces.includes("packages/native-services")
  );
}

function findCheckoutRoots(
  startDir: string,
  nativeSubDir: string,
  pathOps: PathOps,
  fsOps: FsOps
): readonly string[] {
  const roots: string[] = [];
  let dir = pathOps.resolve(startDir);
  if (/(?:^|[\\/])node_modules(?:[\\/]|$)/i.test(dir)) {
    return roots;
  }
  for (;;) {
    if (pathOps.basename(dir).toLowerCase() === "node_modules") {
      break;
    }
    if (
      isNodetoolCheckoutRoot(dir, pathOps, fsOps) &&
      fsOps.isDirectory(pathOps.join(dir, "native", nativeSubDir))
    ) {
      roots.push(dir);
    }
    const parent = pathOps.dirname(dir);
    if (parent === dir || dir === pathOps.parse(dir).root) {
      break;
    }
    dir = parent;
  }
  return roots;
}

function installedAppCandidates(
  service: NativeServiceSpec,
  platform: NodeJS.Platform,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
  appTarget: InstalledAppTargetId,
  pathOps: PathOps
): readonly string[] {
  const candidates: string[] = [];
  const exe = binaryFilename(service.executable, platform);

  if (service.installedAppPaths !== undefined) {
    const rawPaths =
      platform === "darwin"
        ? service.installedAppPaths.darwin
        : platform === "linux"
          ? service.installedAppPaths.linux
          : platform === "win32"
            ? service.installedAppPaths.win32
            : undefined;
    if (rawPaths !== undefined) {
      for (const template of rawPaths) {
        if (template.startsWith("~/")) {
          if (home.length > 0) {
            candidates.push(pathOps.join(home, template.slice(2)));
          }
        } else {
          candidates.push(template);
        }
      }
    }
  }

  const targetSpec = service.installedAppTargets?.[appTarget];
  if (targetSpec !== undefined) {
    if (platform === "darwin") {
      candidates.push(
        pathOps.join("/Applications", targetSpec.appBundle, "Contents", "Helpers", exe)
      );
      if (home.length > 0) {
        candidates.push(
          pathOps.join(home, "Applications", targetSpec.appBundle, "Contents", "Helpers", exe)
        );
      }
    } else if (platform === "win32") {
      const localAppData = env["LOCALAPPDATA"]?.trim();
      const programFiles = env["ProgramFiles"]?.trim();
      const programFilesX86 = env["ProgramFiles(x86)"]?.trim();
      const bases: string[] = [];
      if (localAppData) {
        bases.push(pathOps.join(localAppData, "Programs"));
      }
      if (programFiles) {
        bases.push(programFiles);
      }
      if (programFilesX86) {
        bases.push(programFilesX86);
      }
      for (const base of bases) {
        candidates.push(pathOps.join(base, targetSpec.windowsDir, exe));
      }
    }
  }

  return candidates;
}

function devBuildCandidates(
  service: NativeServiceSpec,
  platform: NodeJS.Platform,
  appTarget: InstalledAppTargetId,
  moduleDir: string | undefined,
  pathOps: PathOps,
  fsOps: FsOps
): readonly string[] {
  if (!moduleDir) {
    return [];
  }
  const exe = binaryFilename(service.executable, platform);
  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string): void => {
    if (!seen.has(candidate)) {
      seen.add(candidate);
      candidates.push(candidate);
    }
  };

  const targetSpec = service.installedAppTargets?.[appTarget];
  if (targetSpec !== undefined) {
    for (const root of findCheckoutRoots(moduleDir, targetSpec.nativeDir, pathOps, fsOps)) {
      for (const buildDir of targetSpec.buildDirs) {
        push(pathOps.join(root, "native", targetSpec.nativeDir, buildDir, exe));
      }
    }
  }
  if (service.standaloneDevBuildDirs !== undefined) {
    for (const relBuildDir of service.standaloneDevBuildDirs) {
      const segments = relBuildDir.split("/");
      const nativeSubDir = segments[0] === "native" && segments[1] ? segments[1] : "";
      if (!nativeSubDir) {
        continue;
      }
      for (const root of findCheckoutRoots(moduleDir, nativeSubDir, pathOps, fsOps)) {
        push(pathOps.join(root, ...segments, exe));
      }
    }
  }

  return candidates;
}

function resolveCandidateStep(
  step: CandidateKind,
  service: NativeServiceSpec,
  family: NativeServiceFamilySpec,
  options: ResolveServiceOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  arch: string,
  libc: LinuxLibc,
  home: string,
  appTarget: InstalledAppTargetId,
  pathOps: PathOps,
  fsOps: FsOps,
  state: CandidateResolutionState
): ResolvedServiceFound | ResolvedServiceInvalid | null {
  const exe = binaryFilename(service.executable, platform);

  if (step === "explicit") {
    const raw = options.explicitPath?.trim();
    if (!raw) {
      return null;
    }
    const resolved = resolveExplicitPathInput(raw, options.invocationDir, platform, pathOps);
    if (!resolved.ok) {
      return {
        status: "invalid",
        service: service.id,
        source: "explicit",
        executable: raw,
        assets: {},
        reason: "invalid_override",
        detail: `Explicit ${service.id} path must be absolute or paired with an absolute invocationDir: ${raw}`
      };
    }
    const resolvedPath = resolved.resolvedPath;
    if (!fsOps.isFile(resolvedPath)) {
      return {
        status: "invalid",
        service: service.id,
        source: "explicit",
        executable: resolvedPath,
        assets: {},
        reason: "invalid_override",
        detail: `Explicit ${service.id} path does not exist or is not a file: ${resolvedPath}`
      };
    }
    return validateResolvedExecutable(
      service,
      family,
      resolvedPath,
      "explicit",
      options,
      env,
      platform,
      pathOps,
      fsOps,
      {}
    );
  }

  if (step === "env") {
    for (const envName of service.overrideEnvVars) {
      const raw = env[envName]?.trim();
      if (!raw) {
        continue;
      }
      if (!isAbsoluteForPlatform(raw, platform)) {
        return {
          status: "invalid",
          service: service.id,
          source: "env",
          executable: raw,
          assets: {},
          reason: "invalid_override",
          detail: `Environment override ${envName} must be an absolute path: ${raw}`
        };
      }
      if (!fsOps.isFile(raw)) {
        return {
          status: "invalid",
          service: service.id,
          source: "env",
          executable: raw,
          assets: {},
          reason: "invalid_override",
          detail: `Environment override ${envName} does not exist or is not a file: ${raw}`
        };
      }
      return validateResolvedExecutable(
        service,
        family,
        raw,
        "env",
        options,
        env,
        platform,
        pathOps,
        fsOps,
        {}
      );
    }
    return null;
  }

  if (step === "managed-host") {
    const managedExe = options.managedHostExecutable?.trim();
    if (managedExe) {
      if (!isAbsoluteForPlatform(managedExe, platform)) {
        return {
          status: "invalid",
          service: service.id,
          source: "managed-host",
          executable: managedExe,
          assets: {},
          reason: "invalid_override",
          detail: `Managed host executable for ${service.id} must be an absolute path: ${managedExe}`
        };
      }
      if (!fsOps.isFile(managedExe)) {
        return {
          status: "invalid",
          service: service.id,
          source: "managed-host",
          executable: managedExe,
          assets: {},
          reason: "missing_asset",
          detail: `Managed host executable for ${service.id} is missing: ${managedExe}`
        };
      }
      return validateResolvedExecutable(
        service,
        family,
        managedExe,
        "managed-host",
        options,
        env,
        platform,
        pathOps,
        fsOps,
        { installationRoot: options.managedHostRoot ?? pathOps.dirname(managedExe) }
      );
    }
    const managedRoot = options.managedHostRoot?.trim();
    if (!managedRoot) {
      return null;
    }
    if (!isAbsoluteForPlatform(managedRoot, platform)) {
      return {
        status: "invalid",
        service: service.id,
        source: "managed-host",
        assets: {},
        reason: "invalid_override",
        detail: `Managed host root for ${service.id} must be an absolute path: ${managedRoot}`
      };
    }
    const candidates: string[] = [
      pathOps.join(managedRoot, exe),
      pathOps.join(managedRoot, "bin", exe)
    ];
    if (platform === "darwin") {
      candidates.push(
        pathOps.join(managedRoot, "Contents", "Helpers", exe),
        pathOps.join(managedRoot, "Contents", "Resources", "daemon", exe)
      );
    }
    for (const candidate of candidates) {
      if (fsOps.isFile(candidate)) {
        return validateResolvedExecutable(
          service,
          family,
          candidate,
          "managed-host",
          options,
          env,
          platform,
          pathOps,
          fsOps,
          { installationRoot: managedRoot }
        );
      }
    }
    return {
      status: "invalid",
      service: service.id,
      source: "managed-host",
      assets: {},
      reason: "missing_asset",
      detail: `Managed host root ${managedRoot} does not contain ${exe}`
    };
  }

  if (step === "adjacent") {
    const execPath = options.execPath ?? process.execPath;
    if (!execPath) {
      return null;
    }
    const beside = pathOps.join(pathOps.dirname(execPath), exe);
    if (!fsOps.isFile(beside)) {
      return null;
    }
    return validateResolvedExecutable(
      service,
      family,
      beside,
      "adjacent",
      options,
      env,
      platform,
      pathOps,
      fsOps,
      {}
    );
  }

  if (step === "macos-helpers") {
    if (platform !== "darwin") {
      return null;
    }
    const execPath = options.execPath ?? process.execPath;
    if (!execPath) {
      return null;
    }
    const helper = pathOps.join(pathOps.dirname(pathOps.dirname(execPath)), "Helpers", exe);
    if (!fsOps.isFile(helper)) {
      return null;
    }
    return validateResolvedExecutable(
      service,
      family,
      helper,
      "adjacent",
      options,
      env,
      platform,
      pathOps,
      fsOps,
      {}
    );
  }

  if (step === "npm-package") {
    if (!isSupportedTargetForFamily(family.id, platform, arch)) {
      state.unsupportedTarget = true;
      return null;
    }
    if (platform === "linux" && libc === "musl") {
      state.incompatiblePlatform = true;
      return null;
    }
    const expectedPkgName = platformPackageName(family.id, platform, arch);
    const hostAnchor = resolveHostAnchorMetadata(family.id, {
      resolveFrom: options.resolveFrom,
      hostPackageDir: options.hostPackageDir,
      resolvePackageDir: options.resolvePackageDir,
      platform,
      exists: options.exists,
      isFile: options.isFile,
      isDirectory: options.isDirectory,
      readFile: options.readFile
    });
    const pkgDir = resolveAnchoredPackageDir(expectedPkgName, hostAnchor, options);
    if (pkgDir === null) {
      return null;
    }
    const excludeEphemeral = options.excludeEphemeralCaches ?? service.excludeEphemeralCaches;
    if (excludeEphemeral && isEphemeralCachePath(pkgDir)) {
      state.skippedEphemeralCacheDir = pkgDir;
      return null;
    }
    const manifestPath = pathOps.join(pkgDir, "package.json");
    const manifest = readPackageManifest(manifestPath, fsOps);
    if (manifest === null) {
      return {
        status: "invalid",
        service: service.id,
        source: "npm-package",
        assets: {},
        reason: "missing_asset",
        detail: `Installed platform package ${expectedPkgName} is missing a valid package.json at ${manifestPath}`
      };
    }
    if (manifest.name !== expectedPkgName) {
      return {
        status: "invalid",
        service: service.id,
        source: "npm-package",
        assets: {},
        reason: "version_mismatch",
        detail: `Expected package ${expectedPkgName}, found ${manifest.name ?? "(unnamed)"} at ${pkgDir}`
      };
    }
    const expectedProtocol = options.expectedProtocolVersion ?? service.protocolVersion;
    if (expectedProtocol !== undefined && manifest.protocolVersion !== expectedProtocol) {
      return {
        status: "invalid",
        service: service.id,
        source: "npm-package",
        assets: {},
        reason: "protocol_mismatch",
        detail: `${expectedPkgName} declares protocolVersion ${String(manifest.protocolVersion)}, expected ${expectedProtocol}`
      };
    }
    const effectiveExpectedVersion = options.expectedVersion ?? hostAnchor.expectedVersion;
    if (effectiveExpectedVersion !== undefined && manifest.version !== effectiveExpectedVersion) {
      return {
        status: "invalid",
        service: service.id,
        source: "npm-package",
        assets: {},
        reason: "version_mismatch",
        detail: `${expectedPkgName} version ${manifest.version ?? "(missing)"} does not match expected ${effectiveExpectedVersion}`
      };
    }
    const inBin = pathOps.join(pkgDir, "bin", exe);
    const atRoot = pathOps.join(pkgDir, exe);
    const executable = fsOps.isFile(inBin) ? inBin : fsOps.isFile(atRoot) ? atRoot : null;
    if (executable === null) {
      return {
        status: "invalid",
        service: service.id,
        source: "npm-package",
        assets: {},
        reason: "missing_asset",
        detail: `Installed platform package ${expectedPkgName} does not contain ${exe} in ${pkgDir}`
      };
    }
    return validateResolvedExecutable(
      service,
      family,
      executable,
      "npm-package",
      options,
      env,
      platform,
      pathOps,
      fsOps,
      {
        installationRoot: pkgDir,
        npmPkgDir: pkgDir,
        version: manifest.version,
        protocolVersion: manifest.protocolVersion
      }
    );
  }

  if (step === "installed-app") {
    for (const candidate of installedAppCandidates(
      service,
      platform,
      home,
      env,
      appTarget,
      pathOps
    )) {
      if (fsOps.isFile(candidate)) {
        return validateResolvedExecutable(
          service,
          family,
          candidate,
          "installed-app",
          options,
          env,
          platform,
          pathOps,
          fsOps,
          {}
        );
      }
    }
    return null;
  }

  if (step === "dev-build") {
    for (const candidate of devBuildCandidates(
      service,
      platform,
      appTarget,
      options.moduleDir,
      pathOps,
      fsOps
    )) {
      if (fsOps.isFile(candidate)) {
        return validateResolvedExecutable(
          service,
          family,
          candidate,
          "dev-build",
          options,
          env,
          platform,
          pathOps,
          fsOps,
          {}
        );
      }
    }
    return null;
  }

  return null;
}

/**
 * Resolve a NodeTool native service binary and its required companion assets
 * according to the service's catalog-defined candidate order.
 *
 * Returns a typed `ResolvedService` (`found`, `invalid`, or `unavailable`) and
 * never falls through silently past a broken override, managed host, or
 * incompatible installation.
 */
export function resolveService(
  serviceId: ServiceId,
  options: ResolveServiceOptions = {}
): ResolvedService {
  const service = getServiceSpec(serviceId);
  const family = getFamilySpec(service.family);
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const libc: LinuxLibc =
    options.libc ?? (platform === "linux" && platform === process.platform ? detectLinuxLibc() : "glibc");
  const home =
    options.home ??
    env["HOME"] ??
    env["USERPROFILE"] ??
    (platform === process.platform ? homedir() : "");
  const appTarget: InstalledAppTargetId = options.appTarget ?? "timeline";
  const pathOps = pathOpsFor(platform);
  const fsOps = createFsOps(platform, options);

  const state: CandidateResolutionState = {
    skippedEphemeralCacheDir: null,
    unsupportedTarget: false,
    incompatiblePlatform: false
  };

  for (const step of service.candidateOrder) {
    const outcome = resolveCandidateStep(
      step,
      service,
      family,
      options,
      env,
      platform,
      arch,
      libc,
      home,
      appTarget,
      pathOps,
      fsOps,
      state
    );
    if (outcome !== null) {
      return outcome;
    }
  }

  if (state.skippedEphemeralCacheDir !== null) {
    return {
      status: "unavailable",
      service: service.id,
      reason: "ephemeral_cache_excluded",
      detail: `Skipped ${service.id} inside ephemeral package runner cache (${state.skippedEphemeralCacheDir})`
    };
  }
  if (state.incompatiblePlatform) {
    return {
      status: "unavailable",
      service: service.id,
      reason: "incompatible_platform",
      detail: `${service.id} (${family.id} family) requires Linux ${family.linuxLibc}, but host libc is ${libc}`
    };
  }
  if (state.unsupportedTarget || !isSupportedTargetForFamily(family.id, platform, arch)) {
    return {
      status: "unavailable",
      service: service.id,
      reason: "unsupported_target",
      detail: `${service.id} (${family.id} family) has no published package for ${platformKey(platform, arch)}`
    };
  }
  return {
    status: "unavailable",
    service: service.id,
    reason: "not_installed",
    detail: `${service.id} was not found in any configured location or ${platformPackageName(family.id, platform, arch)}`
  };
}

function findNodeOnPath(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  pathOps: PathOps,
  fsOps: FsOps
): string | null {
  const rawPath =
    platform === "win32" ? (env["PATH"] ?? env["Path"] ?? "") : (env["PATH"] ?? "");
  if (!rawPath) {
    return null;
  }
  const delimiter = platform === "win32" ? ";" : ":";
  const exe = binaryFilename("node", platform);
  for (const entry of rawPath.split(delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const candidate = pathOps.join(trimmed, exe);
    if (fsOps.isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

function isElectronExecutablePath(
  candidate: string,
  execPath: string,
  versions: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  pathOps: PathOps
): boolean {
  const isElectronProcess = Boolean(versions["electron"]);
  if (isElectronProcess && execPath.length > 0) {
    const sameExec =
      platform === "win32"
        ? candidate.toLowerCase() === execPath.toLowerCase()
        : candidate === execPath;
    if (sameExec) {
      return true;
    }
  }
  const base = pathOps.basename(candidate).toLowerCase();
  if (base === "electron" || base === "electron.exe") {
    return true;
  }
  const normalized = candidate.replaceAll("\\", "/").toLowerCase();
  return normalized.includes("/electron.app/contents/macos/");
}

/**
 * Resolve the Node.js executable passed via `NODETOOL_NODE` to native hosts
 * that launch `sidecar.mjs`.
 *
 * Precedence:
 * 1. `explicitPath`
 * 2. `NODETOOL_NODE` (must be absolute)
 * 3. Bundled `runtime/node(.exe)` inside `bundledBackendDir` / `NT_BUNDLED_BACKEND_DIR`
 * 4. `process.execPath` when running under Node (never Electron unless `ELECTRON_RUN_AS_NODE=1`)
 * 5. Ambient `PATH` only when `allowPathFallback: true` is explicitly enabled
 */
export function resolveSidecarNode(
  options: ResolveSidecarNodeOptions = {}
): ResolvedSidecarNode {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const versions = options.versions ?? process.versions;
  const pathOps = pathOpsFor(platform);
  const fsOps = createFsOps(platform, options);
  const sidecarSpec = NATIVE_SERVICES_CATALOG.sidecar;
  const isElectron = Boolean(versions["electron"]);
  const hasRunAsNode = env["ELECTRON_RUN_AS_NODE"] === "1";

  const explicit = options.explicitPath?.trim();
  if (explicit) {
    const resolved = resolveExplicitPathInput(
      explicit,
      options.invocationDir,
      platform,
      pathOps
    );
    if (!resolved.ok) {
      return {
        status: "invalid",
        source: "explicit",
        executable: explicit,
        reason: "invalid_override",
        detail: `Explicit Node path must be absolute or paired with an absolute invocationDir: ${explicit}`
      };
    }
    const resolvedPath = resolved.resolvedPath;
    if (!fsOps.isFile(resolvedPath)) {
      return {
        status: "invalid",
        source: "explicit",
        executable: resolvedPath,
        reason: "invalid_override",
        detail: `Explicit Node path does not exist or is not a file: ${resolvedPath}`
      };
    }
    if (!fsOps.isExecutable(resolvedPath)) {
      return {
        status: "invalid",
        source: "explicit",
        executable: resolvedPath,
        reason: "not_executable",
        detail: `Explicit Node path is not executable: ${resolvedPath}`
      };
    }
    const candidateIsElectron = isElectronExecutablePath(
      resolvedPath,
      execPath,
      versions,
      platform,
      pathOps
    );
    if (candidateIsElectron && !hasRunAsNode) {
      return {
        status: "invalid",
        source: "explicit",
        executable: resolvedPath,
        reason: "invalid_override",
        detail: `Refusing Electron executable without ELECTRON_RUN_AS_NODE=1: ${resolvedPath}`
      };
    }
    return {
      status: "found",
      source: "explicit",
      executable: resolvedPath,
      requiresRunAsNode: candidateIsElectron && hasRunAsNode
    };
  }

  const fromEnv = env[sidecarSpec.nodeEnvVar]?.trim();
  if (fromEnv) {
    if (!isAbsoluteForPlatform(fromEnv, platform)) {
      return {
        status: "invalid",
        source: "env",
        executable: fromEnv,
        reason: "invalid_override",
        detail: `${sidecarSpec.nodeEnvVar} must be an absolute path: ${fromEnv}`
      };
    }
    if (!fsOps.isFile(fromEnv)) {
      return {
        status: "invalid",
        source: "env",
        executable: fromEnv,
        reason: "invalid_override",
        detail: `${sidecarSpec.nodeEnvVar} does not exist or is not a file: ${fromEnv}`
      };
    }
    if (!fsOps.isExecutable(fromEnv)) {
      return {
        status: "invalid",
        source: "env",
        executable: fromEnv,
        reason: "not_executable",
        detail: `${sidecarSpec.nodeEnvVar} is not executable: ${fromEnv}`
      };
    }
    const candidateIsElectron = isElectronExecutablePath(
      fromEnv,
      execPath,
      versions,
      platform,
      pathOps
    );
    if (candidateIsElectron && !hasRunAsNode) {
      return {
        status: "invalid",
        source: "env",
        executable: fromEnv,
        reason: "invalid_override",
        detail: `Refusing Electron executable in ${sidecarSpec.nodeEnvVar} without ELECTRON_RUN_AS_NODE=1: ${fromEnv}`
      };
    }
    return {
      status: "found",
      source: "env",
      executable: fromEnv,
      requiresRunAsNode: candidateIsElectron && hasRunAsNode
    };
  }

  const backendDir =
    options.bundledBackendDir?.trim() || env[sidecarSpec.bundledBackendEnvVar]?.trim();
  if (backendDir) {
    if (!isAbsoluteForPlatform(backendDir, platform)) {
      return {
        status: "invalid",
        source: "managed-host",
        executable: backendDir,
        reason: "invalid_override",
        detail: `Bundled backend directory must be an absolute path: ${backendDir}`
      };
    }
    const relNode =
      platform === "win32"
        ? sidecarSpec.bundledNodeRelativePaths.win32
        : platform === "darwin"
          ? sidecarSpec.bundledNodeRelativePaths.darwin
          : sidecarSpec.bundledNodeRelativePaths.linux;
    const bundledNode = pathOps.join(backendDir, relNode);
    if (fsOps.isFile(bundledNode)) {
      if (!fsOps.isExecutable(bundledNode)) {
        return {
          status: "invalid",
          source: "managed-host",
          executable: bundledNode,
          reason: "not_executable",
          detail: `Bundled Node runtime is not executable: ${bundledNode}`
        };
      }
      return {
        status: "found",
        source: "managed-host",
        executable: bundledNode,
        requiresRunAsNode: false
      };
    }
  }

  const electronBlocked = isElectron && !hasRunAsNode;

  if (!electronBlocked && execPath && isAbsoluteForPlatform(execPath, platform)) {
    if (fsOps.isExecutable(execPath)) {
      return {
        status: "found",
        source: "process",
        executable: execPath,
        requiresRunAsNode: isElectron && hasRunAsNode
      };
    }
  }

  if (options.allowPathFallback === true) {
    const fromPath = findNodeOnPath(platform, env, pathOps, fsOps);
    if (fromPath !== null) {
      return {
        status: "found",
        source: "dev-path",
        executable: fromPath,
        requiresRunAsNode: false
      };
    }
  }

  if (electronBlocked) {
    return {
      status: "unavailable",
      reason: "electron_without_run_as_node",
      detail:
        "Refusing Electron process.execPath without ELECTRON_RUN_AS_NODE=1; set NODETOOL_NODE or provide a bundled Node runtime"
    };
  }
  return {
    status: "unavailable",
    reason: "not_installed",
    detail: "No Node.js runtime found for the provider sidecar; set NODETOOL_NODE"
  };
}

/** Reason explaining why `readConfiguredUserIdsReadOnly` could not determine configured users. */
export type ConfiguredUsersReadReason =
  | "invalid_path"
  | "unreadable"
  | "invalid_json"
  | "invalid_schema";

/** Result returned by `readConfiguredUserIdsReadOnly`. */
export type ConfiguredUsersReadResult =
  | {
      readonly status: "known";
      readonly userIds: readonly string[];
    }
  | {
      readonly status: "unknown";
      readonly reason: ConfiguredUsersReadReason;
    };

/** Options accepted by `readConfiguredUserIdsReadOnly` and `resolveConfiguredUsersFilePath`. */
export interface ReadConfiguredUserIdsOptions {
  /** Directory containing `users.json` (used when `usersFile` is unset). */
  readonly configDir?: string;
  /** Explicit path to `users.json` (highest precedence). */
  readonly usersFile?: string;
  /** Environment variables checked for `USERS_FILE` / `APPDATA` when no path or `configDir` is provided. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Target platform for default `users.json` resolution (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Home directory override for default `users.json` resolution (defaults to `os.homedir()`). */
  readonly home?: string;
  /** Injectable synchronous file reader for deterministic tests. */
  readonly readFile?: (filePath: string) => string;
}

type UsersJsonPrimitive = string | number | boolean | null;

interface RawConfiguredUserRecord {
  readonly id?: UsersJsonPrimitive | readonly UsersJsonPrimitive[];
}

interface RawConfiguredUsersMap {
  readonly [username: string]:
    | RawConfiguredUserRecord
    | UsersJsonPrimitive
    | readonly UsersJsonPrimitive[]
    | undefined;
}

interface RawConfiguredUsersFile {
  readonly version?: UsersJsonPrimitive;
  readonly users?: RawConfiguredUsersMap | UsersJsonPrimitive | readonly UsersJsonPrimitive[];
}

function isStringConfigArg(
  value: string | ReadConfiguredUserIdsOptions | undefined
): value is string {
  return typeof value === "string";
}

function isPlainUsersFile(
  value: RawConfiguredUsersFile | UsersJsonPrimitive | readonly UsersJsonPrimitive[] | undefined
): value is RawConfiguredUsersFile {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainUsersMap(
  value: RawConfiguredUsersMap | UsersJsonPrimitive | readonly UsersJsonPrimitive[] | undefined
): value is RawConfiguredUsersMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainUserRecord(
  value: RawConfiguredUserRecord | UsersJsonPrimitive | readonly UsersJsonPrimitive[] | undefined
): value is RawConfiguredUserRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUsersJsonString(
  value: UsersJsonPrimitive | readonly UsersJsonPrimitive[] | undefined
): value is string {
  return typeof value === "string";
}

function readEnvValueForPlatform(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  platform: NodeJS.Platform
): string | undefined {
  if (platform !== "win32") {
    return env[key];
  }
  const lower = key.toLowerCase();
  let matched: string | undefined;
  for (const [entryKey, entryValue] of Object.entries(env)) {
    if (entryKey.toLowerCase() === lower) {
      matched = entryValue;
    }
  }
  return matched;
}

/**
 * Resolve the `users.json` file path matching `FileUserManager` in
 * `@nodetool-ai/auth` without creating any file or directory (`ASTRA2-14`).
 */
export function resolveConfiguredUsersFilePath(
  configDirOrOptions?: string | ReadConfiguredUserIdsOptions
): string | null {
  if (isStringConfigArg(configDirOrOptions)) {
    if (configDirOrOptions.trim().length === 0 || configDirOrOptions.includes("\0")) {
      return null;
    }
    return pathOpsFor(process.platform).join(configDirOrOptions, "users.json");
  }
  const options = configDirOrOptions ?? {};
  const platform = options.platform ?? process.platform;
  const pathOps = pathOpsFor(platform);

  if (options.usersFile !== undefined) {
    if (options.usersFile.trim().length === 0 || options.usersFile.includes("\0")) {
      return null;
    }
    return options.usersFile;
  }
  if (options.configDir !== undefined) {
    if (options.configDir.trim().length === 0 || options.configDir.includes("\0")) {
      return null;
    }
    return pathOps.join(options.configDir, "users.json");
  }

  const env = options.env ?? process.env;
  const envPath = readEnvValueForPlatform(env, "USERS_FILE", platform);
  if (envPath !== undefined && envPath.length > 0) {
    if (envPath.trim().length === 0 || envPath.includes("\0")) {
      return null;
    }
    return envPath;
  }

  const home = options.home ?? homedir();
  if (platform === "win32") {
    const appdata = readEnvValueForPlatform(env, "APPDATA", platform);
    const baseDir =
      appdata !== undefined && appdata.length > 0
        ? appdata
        : pathOps.join(home, "AppData", "Roaming");
    return pathOps.join(baseDir, "nodetool", "users.json");
  }
  return pathOps.join(home, ".config", "nodetool", "users.json");
}

/**
 * Read configured API user IDs from `users.json` in strictly read-only mode
 * (never creates any file or directory, zero extra dependencies), matching
 * `FileUserManager.listUsers()` in `@nodetool-ai/auth` (`ASTRA2-14`).
 *
 * Returns `{ status: "known", userIds: [] }` when `users.json` does not exist
 * (`ENOENT`), `{ status: "known", userIds }` when parsed cleanly, or
 * `{ status: "unknown", reason }` when unreadable or corrupt.
 */
export function readConfiguredUserIdsReadOnly(
  configDirOrOptions?: string | ReadConfiguredUserIdsOptions
): ConfiguredUsersReadResult {
  const filePath = resolveConfiguredUsersFilePath(configDirOrOptions);
  if (filePath === null) {
    return { status: "unknown", reason: "invalid_path" };
  }
  const reader =
    !isStringConfigArg(configDirOrOptions) && configDirOrOptions?.readFile !== undefined
      ? configDirOrOptions.readFile
      : (target: string): string => readFileSync(target, "utf8");

  let text: string;
  try {
    text = reader(filePath);
  } catch (error) {
    const code = error instanceof Error && hasErrnoCode(error) ? error.code : undefined;
    if (code === "ENOENT") {
      return { status: "known", userIds: [] };
    }
    return { status: "unknown", reason: "unreadable" };
  }

  let parsed: RawConfiguredUsersFile | UsersJsonPrimitive | readonly UsersJsonPrimitive[] | undefined;
  try {
    // SAFETY: Non-object values and invalid fields are rejected by the runtime type guards below.
    parsed = JSON.parse(text) as
      | RawConfiguredUsersFile
      | UsersJsonPrimitive
      | readonly UsersJsonPrimitive[]
      | undefined;
  } catch {
    return { status: "unknown", reason: "invalid_json" };
  }

  if (!isPlainUsersFile(parsed) || !isPlainUsersMap(parsed.users)) {
    return { status: "unknown", reason: "invalid_schema" };
  }

  const userIds: string[] = [];
  for (const record of Object.values(parsed.users)) {
    if (
      !isPlainUserRecord(record) ||
      !isUsersJsonString(record.id) ||
      record.id.trim().length === 0
    ) {
      return { status: "unknown", reason: "invalid_schema" };
    }
    userIds.push(record.id);
  }

  return { status: "known", userIds };
}
