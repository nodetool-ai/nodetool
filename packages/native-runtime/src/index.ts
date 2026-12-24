import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, normalize, posix as posixPath, win32 as win32Path } from "node:path";
import { fileURLToPath } from "node:url";

export const GRAPH_RUNNER_EXECUTABLE_NAME =
  process.platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner";

export const DOCUMENT_SERVICE_EXECUTABLE_NAME =
  process.platform === "win32" ? "timeline-document-service.exe" : "timeline-document-service";

export const DOCUMENT_SERVICE_PROTOCOL_VERSION = 2;

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export const SUPPORTED_NATIVE_RUNTIME_PLATFORMS: readonly string[] = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "win32-x64"
]);

export interface NativeRuntimeBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  runnerPath?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  readFile?: (path: string) => string;
  resolvePackageDir?: (packageName: string) => string | null;
  packageRoot?: string;
  expectedVersion?: string;
}

/** Optional npm package name holding the native runtime binaries for one platform/arch pair. */
export function nativeRuntimePlatformPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return `@nodetool-ai/native-runtime-${platform}-${arch}`;
}

export function isSupportedNativeRuntimePlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): boolean {
  return SUPPORTED_NATIVE_RUNTIME_PLATFORMS.includes(`${platform}-${arch}`);
}

function exeName(base: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${base}.exe` : base;
}

function defaultResolvePackageDir(packageName: string): string | null {
  try {
    const req = createRequire(import.meta.url);
    return dirname(req.resolve(`${packageName}/package.json`));
  } catch {
    return null;
  }
}

function pathOpsFor(platform: NodeJS.Platform): {
  dirname: (p: string) => string;
  join: (...parts: string[]) => string;
  normalize: (p: string) => string;
} {
  return platform === "win32"
    ? win32Path
    : platform === process.platform
      ? { dirname, join, normalize }
      : posixPath;
}

function normalizePathForPrefix(
  filePath: string,
  platform: NodeJS.Platform,
  pathOps: { normalize: (p: string) => string }
): string {
  const normalized = pathOps.normalize(filePath).replaceAll("\\", "/").replace(/\/+$/, "");
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function tryRealpath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

function isRunnerInsidePackageDir(
  runnerPath: string,
  pkgDir: string,
  platform: NodeJS.Platform,
  pathOps: { normalize: (p: string) => string },
  useRealpath: boolean
): boolean {
  const isInside = (candidate: string, root: string): boolean => {
    const normCandidate = normalizePathForPrefix(candidate, platform, pathOps);
    const normRoot = normalizePathForPrefix(root, platform, pathOps);
    return normRoot.length > 0 && (normCandidate === normRoot || normCandidate.startsWith(`${normRoot}/`));
  };
  if (isInside(runnerPath, pkgDir)) {
    return true;
  }
  if (useRealpath && platform === process.platform) {
    return isInside(tryRealpath(runnerPath), tryRealpath(pkgDir));
  }
  return false;
}

function findAdjacentGuestBundle(
  runnerPath: string,
  platform: NodeJS.Platform,
  pathOps: { dirname: (p: string) => string; join: (...parts: string[]) => string },
  exists: (path: string) => boolean
): string | null {
  const runnerDir = pathOps.dirname(runnerPath);
  const candidates = [
    pathOps.join(runnerDir, "guest.bin"),
    pathOps.join(runnerDir, "guest.js"),
    pathOps.join(runnerDir, "modules", "guest.bin"),
    pathOps.join(runnerDir, "modules", "guest.js")
  ];
  if (platform === "darwin") {
    const resourcesDir = pathOps.join(pathOps.dirname(runnerDir), "Resources");
    candidates.push(
      pathOps.join(resourcesDir, "guest.bin"),
      pathOps.join(resourcesDir, "guest.js")
    );
  }
  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Resolve the installed `@nodetool-ai/native-runtime-<platform>-<arch>` directory, or null when absent. */
export function nativeRuntimePackageDir(options?: NativeRuntimeBinaryOptions): string | null {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const pkgName = nativeRuntimePlatformPackageName(platform, arch);
  return (options?.resolvePackageDir ?? defaultResolvePackageDir)(pkgName);
}

/**
 * Locate `nodetool-graph-runner`: explicit path, `NODETOOL_GRAPH_RUNNER_PATH`,
 * `NODETOOL_GRAPH_RUNNER`, beside the current executable, macOS bundle
 * `../Helpers`, then `@nodetool-ai/native-runtime-<platform>-<arch>/bin/`.
 */
export function graphRunnerBinary(
  explicitPath?: string,
  options?: NativeRuntimeBinaryOptions
): string | null {
  const trimmedExplicit = explicitPath?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  const env = options?.env ?? process.env;
  const fromEnv = env.NODETOOL_GRAPH_RUNNER_PATH?.trim() || env.NODETOOL_GRAPH_RUNNER?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const platform = options?.platform ?? process.platform;
  const exe = exeName("nodetool-graph-runner", platform);
  const pathOps = pathOpsFor(platform);
  const exists = options?.exists ?? existsSync;
  const self = pathOps.dirname(options?.execPath ?? process.execPath);
  const beside = pathOps.join(self, exe);
  if (exists(beside)) {
    return beside;
  }
  if (platform === "darwin") {
    const helper = pathOps.join(pathOps.dirname(self), "Helpers", exe);
    if (exists(helper)) {
      return helper;
    }
  }
  const pkgDir = nativeRuntimePackageDir(options);
  if (pkgDir !== null) {
    const inBin = pathOps.join(pkgDir, "bin", exe);
    if (exists(inBin)) {
      return inBin;
    }
    const atRoot = pathOps.join(pkgDir, exe);
    if (exists(atRoot)) {
      return atRoot;
    }
  }
  return null;
}

/**
 * Locate the QuickJS guest bundle (`guest.bin` preferred over `guest.js`):
 * explicit path, `NODETOOL_GUEST_BUNDLE`, beside an explicit/custom runner
 * outside the npm platform package, `@nodetool-ai/native-runtime/modules/`,
 * `@nodetool-ai/native-runtime-<platform>-<arch>/bin/`, beside an npm runner,
 * then beside the current executable.
 */
export function graphRunnerGuestBundle(
  explicitPath?: string,
  options?: NativeRuntimeBinaryOptions
): string | null {
  const trimmedExplicit = explicitPath?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  const env = options?.env ?? process.env;
  const fromEnv = env.NODETOOL_GUEST_BUNDLE?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const platform = options?.platform ?? process.platform;
  const pathOps = pathOpsFor(platform);
  const exists = options?.exists ?? existsSync;
  const pkgDir = nativeRuntimePackageDir(options);
  const runnerPath = options?.runnerPath?.trim();
  const runnerIsInPlatformPkg =
    runnerPath !== undefined &&
    runnerPath.length > 0 &&
    pkgDir !== null &&
    isRunnerInsidePackageDir(runnerPath, pkgDir, platform, pathOps, options?.exists === undefined);

  if (runnerPath && !runnerIsInPlatformPkg) {
    const adjacent = findAdjacentGuestBundle(runnerPath, platform, pathOps, exists);
    if (adjacent !== null) {
      return adjacent;
    }
  }

  for (const name of ["guest.bin", "guest.js"]) {
    const hostGuest = pathOps.join(options?.packageRoot ?? PACKAGE_ROOT, "modules", name);
    if (exists(hostGuest)) {
      return hostGuest;
    }
  }
  if (pkgDir !== null) {
    for (const candidate of [
      pathOps.join(pkgDir, "bin", "guest.bin"),
      pathOps.join(pkgDir, "bin", "guest.js"),
      pathOps.join(pkgDir, "bin", "modules", "guest.bin"),
      pathOps.join(pkgDir, "bin", "modules", "guest.js")
    ]) {
      if (exists(candidate)) {
        return candidate;
      }
    }
  }
  if (runnerPath && runnerIsInPlatformPkg) {
    const adjacent = findAdjacentGuestBundle(runnerPath, platform, pathOps, exists);
    if (adjacent !== null) {
      return adjacent;
    }
  }
  const self = pathOps.dirname(options?.execPath ?? process.execPath);
  for (const candidate of [
    pathOps.join(self, "guest.bin"),
    pathOps.join(self, "guest.js"),
    pathOps.join(self, "modules", "guest.bin"),
    pathOps.join(self, "modules", "guest.js")
  ]) {
    if (exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Locate `timeline-document-service`: explicit path,
 * `NODETOOL_DOCUMENT_SERVICE_PATH`, or the verified
 * `@nodetool-ai/native-runtime-<platform>-<arch>` package (requiring
 * `protocolVersion === 2` and matching version when `expectedVersion` is set).
 */
export function documentServiceBinary(
  explicitPath?: string,
  options?: NativeRuntimeBinaryOptions
): string | null {
  if (explicitPath) {
    return explicitPath;
  }
  const env = options?.env ?? process.env;
  const fromEnv = env.NODETOOL_DOCUMENT_SERVICE_PATH?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const pkgName = nativeRuntimePlatformPackageName(platform, arch);
  const pkgDir = nativeRuntimePackageDir(options);
  if (pkgDir === null) {
    return null;
  }
  const pathOps = pathOpsFor(platform);
  const exists = options?.exists ?? existsSync;
  const read = options?.readFile ?? ((file: string) => readFileSync(file, "utf8"));
  const manifestPath = pathOps.join(pkgDir, "package.json");
  if (!exists(manifestPath)) {
    return null;
  }
  const metadata = JSON.parse(read(manifestPath)) as {
    name?: string;
    version?: string;
    protocolVersion?: number;
  };
  if (
    metadata.name !== pkgName ||
    metadata.protocolVersion !== DOCUMENT_SERVICE_PROTOCOL_VERSION ||
    (options?.expectedVersion !== undefined && metadata.version !== options.expectedVersion)
  ) {
    throw new Error("Incompatible document service package");
  }
  const exe = exeName("timeline-document-service", platform);
  const inBin = pathOps.join(pkgDir, "bin", exe);
  if (exists(inBin)) {
    return inBin;
  }
  return null;
}

export {
  benchGraphRunnerLoad,
  buildGraphRunnerRunArgs,
  compileGuestBundle,
  GraphRunnerError,
  isGraphRunnerAvailable,
  parseGraphRunnerLine,
  parseGraphRunnerOutput,
  resolveGraphRunnerRuntime,
  runGraph,
  startGraphRun,
  summarizeGraphRunnerMessages,
  type BenchGraphRunnerLoadOptions,
  type CompileGuestBundleOptions,
  type CompileGuestBundleResult,
  type EdgeUpdateMessage,
  type GenerationCompleteMessage,
  type GenericProcessingMessage,
  type GraphRunnerBenchLoadResult,
  type GraphRunnerCliOptions,
  type GraphRunnerErrorCode,
  type GraphRunnerErrorDetails,
  type GraphRunnerJobStatus,
  type GraphRunnerLocatorOptions,
  type GraphRunnerMessage,
  type GraphRunnerProcess,
  type GraphRunnerRunArgsInput,
  type GraphRunnerRunOptions,
  type GraphRunnerRunResult,
  type GraphRunnerRuntimePaths,
  type GraphRunnerTriggerEvent,
  type JobUpdateMessage,
  type NodeProgressMessage,
  type NodeUpdateMessage,
  type OutputUpdateMessage,
  type ParsedGraphRunnerOutput
} from "./graph-runner.js";
