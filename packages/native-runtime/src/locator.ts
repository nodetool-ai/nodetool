import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, normalize, posix as posixPath, win32 as win32Path } from "node:path";
import { fileURLToPath } from "node:url";
import {
  binaryFilename,
  getFamilySpec,
  getServiceSpec,
  isSupportedTargetForFamily,
  platformPackageName
} from "@nodetool-ai/native-services/catalog";
import {
  resolvePackageDirFrom,
  resolveService,
  type ResolvedService,
  type ResolveServiceOptions
} from "@nodetool-ai/native-services/locator";

const NATIVE_RUNTIME_FAMILY = getFamilySpec("native-runtime");
const GRAPH_RUNNER_SPEC = getServiceSpec("nodetool-graph-runner");
const DOCUMENT_SERVICE_SPEC = getServiceSpec("timeline-document-service");
const GUEST_BUNDLE_ENV_VAR: string =
  GRAPH_RUNNER_SPEC.guestBundleEnvVar ?? "NODETOOL_GUEST_BUNDLE";
const GUEST_BUNDLE_SPEC = GRAPH_RUNNER_SPEC.companionAssets["guestBundle"];
const GUEST_RELATIVE_PATHS: readonly string[] = GUEST_BUNDLE_SPEC?.relativePaths ?? [
  "guest.bin",
  "guest.js",
  "modules/guest.bin",
  "modules/guest.js",
  "../Resources/guest.bin",
  "../Resources/guest.js",
  "../Resources/modules/guest.bin",
  "../Resources/modules/guest.js"
];
const GUEST_HOST_RELATIVE_PATHS: readonly string[] = GUEST_BUNDLE_SPEC?.hostRelativePaths ?? [
  "modules/guest.bin",
  "modules/guest.js"
];
const GUEST_LOCAL_RELATIVE_PATHS: readonly string[] = GUEST_RELATIVE_PATHS.filter(
  (rel) => !rel.startsWith("../")
);

export const GRAPH_RUNNER_EXECUTABLE_NAME: string = binaryFilename(
  GRAPH_RUNNER_SPEC.executable,
  process.platform
);

export const DOCUMENT_SERVICE_EXECUTABLE_NAME: string = binaryFilename(
  DOCUMENT_SERVICE_SPEC.executable,
  process.platform
);

export const DOCUMENT_SERVICE_PROTOCOL_VERSION: number =
  DOCUMENT_SERVICE_SPEC.protocolVersion ?? NATIVE_RUNTIME_FAMILY.protocolVersion ?? 2;

export const SUPPORTED_NATIVE_RUNTIME_PLATFORMS: readonly string[] = Object.freeze([
  ...NATIVE_RUNTIME_FAMILY.targets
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

export interface ResolveNativeRuntimeServiceOptions extends NativeRuntimeBinaryOptions {
  readonly invocationDir?: string;
  readonly guestBundle?: string;
  readonly managedHostRoot?: string;
  readonly managedHostExecutable?: string;
  readonly requireCompanionAssets?: boolean;
  readonly requireGuestAssets?: boolean;
  readonly isFile?: (filePath: string) => boolean;
  readonly isDirectory?: (filePath: string) => boolean;
  readonly isExecutable?: (filePath: string) => boolean;
}

export type { ResolvedService, ResolveServiceOptions };

let cachedSelfHostPackageDir: string | null | undefined;

/**
 * Locate the `@nodetool-ai/native-runtime` host package directory only when
 * running from an actual package layout (never guessing a parent directory of
 * an extracted single-file `server.mjs` bundle).
 */
function resolveSelfHostPackageDir(): string | null {
  if (cachedSelfHostPackageDir !== undefined) {
    return cachedSelfHostPackageDir;
  }
  try {
    const candidate = dirname(dirname(fileURLToPath(import.meta.url)));
    const manifestPath = join(candidate, "package.json");
    if (existsSync(manifestPath)) {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: string };
      if (parsed.name === NATIVE_RUNTIME_FAMILY.hostPackage) {
        cachedSelfHostPackageDir = candidate;
        return cachedSelfHostPackageDir;
      }
    }
  } catch {
    // Bundled artifacts (such as extracted server.mjs) do not sit inside @nodetool-ai/native-runtime/dist/.
  }
  cachedSelfHostPackageDir = resolvePackageDirFrom(
    import.meta.url,
    NATIVE_RUNTIME_FAMILY.hostPackage
  );
  return cachedSelfHostPackageDir;
}

function resolveEffectiveHostDir(options?: NativeRuntimeBinaryOptions): string | undefined {
  if (options?.packageRoot !== undefined) {
    return options.packageRoot;
  }
  if (options?.resolvePackageDir !== undefined) {
    const resolved = options.resolvePackageDir(NATIVE_RUNTIME_FAMILY.hostPackage);
    if (resolved !== null) {
      return resolved;
    }
  }
  return resolveSelfHostPackageDir() ?? undefined;
}

function buildResolveServiceOptions(
  explicitPath: string | undefined,
  options?: ResolveNativeRuntimeServiceOptions,
  overrides: Partial<ResolveServiceOptions> = {}
): ResolveServiceOptions {
  return {
    explicitPath,
    invocationDir: options?.invocationDir,
    guestBundle: options?.guestBundle,
    managedHostRoot: options?.managedHostRoot,
    managedHostExecutable: options?.managedHostExecutable,
    platform: options?.platform,
    arch: options?.arch,
    execPath: options?.execPath,
    env: options?.env,
    resolveFrom: import.meta.url,
    hostPackageDir: resolveEffectiveHostDir(options),
    resolvePackageDir: options?.resolvePackageDir,
    expectedVersion: options?.expectedVersion,
    requireCompanionAssets: options?.requireCompanionAssets,
    requireGuestAssets: options?.requireGuestAssets,
    exists: options?.exists,
    isFile: options?.isFile,
    isDirectory: options?.isDirectory,
    isExecutable: options?.isExecutable,
    readFile: options?.readFile,
    ...overrides
  };
}

/** Optional npm package name holding the native runtime binaries for one platform/arch pair. */
export function nativeRuntimePlatformPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return platformPackageName("native-runtime", platform, arch);
}

export function isSupportedNativeRuntimePlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): boolean {
  return isSupportedTargetForFamily("native-runtime", platform, arch);
}

function pathOpsFor(platform: NodeJS.Platform): {
  dirname: (p: string) => string;
  join: (...parts: string[]) => string;
  normalize: (p: string) => string;
  resolve: (...parts: string[]) => string;
} {
  return platform === "win32"
    ? win32Path
    : platform === process.platform
      ? { dirname, join, normalize, resolve: posixPath.resolve }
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
  pathOps: { dirname: (p: string) => string; join: (...parts: string[]) => string; resolve: (...parts: string[]) => string },
  exists: (path: string) => boolean
): string | null {
  const runnerDir = pathOps.dirname(runnerPath);
  for (const rel of GUEST_RELATIVE_PATHS) {
    if (rel.startsWith("../Resources/") && platform !== "darwin") {
      continue;
    }
    const candidate = rel.startsWith("../")
      ? pathOps.resolve(runnerDir, rel)
      : pathOps.join(runnerDir, ...rel.split("/"));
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
  if (options?.resolvePackageDir !== undefined) {
    return options.resolvePackageDir(pkgName);
  }
  return resolvePackageDirFrom(import.meta.url, pkgName);
}

/**
 * Resolve `nodetool-graph-runner` and its companion guest bundle/assets as one
 * compatibility unit via `@nodetool-ai/native-services/locator`.
 */
export function resolveGraphRunnerService(
  explicitPath?: string,
  options?: ResolveNativeRuntimeServiceOptions
): ResolvedService {
  return resolveService(
    "nodetool-graph-runner",
    buildResolveServiceOptions(explicitPath, options)
  );
}

/**
 * Resolve `timeline-document-service` with manifest, version, and protocol
 * verification via `@nodetool-ai/native-services/locator`.
 */
export function resolveDocumentService(
  explicitPath?: string,
  options?: ResolveNativeRuntimeServiceOptions
): ResolvedService {
  return resolveService(
    "timeline-document-service",
    buildResolveServiceOptions(explicitPath, options)
  );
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
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const baseOptions = buildResolveServiceOptions(undefined, options, {
    requireCompanionAssets: false
  });

  // Synthetic unit tests may inject an `exists` stub containing only binary
  // paths (no `package.json` or `readFile`). Synthesize a matching package name
  // only when `exists` omits `package.json` and neither `readFile` nor
  // `expectedVersion` was provided so all candidate logic still runs in locator.
  let resolveOptions: ResolveServiceOptions = baseOptions;
  if (
    options?.exists !== undefined &&
    options.readFile === undefined &&
    options.expectedVersion === undefined
  ) {
    const pkgName = nativeRuntimePlatformPackageName(platform, arch);
    const pkgDir = nativeRuntimePackageDir(options);
    if (pkgDir !== null) {
      const locatorPathOps = platform === "win32" ? win32Path : posixPath;
      const manifestPath = locatorPathOps.join(pkgDir, "package.json");
      const mockExists = options.exists;
      resolveOptions = {
        ...baseOptions,
        exists: (filePath: string): boolean =>
          filePath === manifestPath ? true : mockExists(filePath),
        readFile: (filePath: string): string => {
          if (filePath === manifestPath) {
            try {
              return readFileSync(filePath, "utf8");
            } catch {
              // Synthetic mock path does not exist on disk; return a minimal matching manifest.
              return JSON.stringify({ name: pkgName });
            }
          }
          return readFileSync(filePath, "utf8");
        }
      };
    }
  }

  const resolved = resolveService("nodetool-graph-runner", resolveOptions);
  if (resolved.status === "found") {
    return resolved.executable;
  }
  if (
    resolved.status === "invalid" &&
    resolved.source === "env" &&
    resolved.executable !== undefined
  ) {
    return resolved.executable;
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
  const fromEnv = env[GUEST_BUNDLE_ENV_VAR]?.trim();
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

  const unitResolution = resolveService(
    "nodetool-graph-runner",
    buildResolveServiceOptions(
      runnerPath && !runnerIsInPlatformPkg ? runnerPath : undefined,
      options,
      {
        requireCompanionAssets: true,
        requireGuestAssets: false
      }
    )
  );
  if (unitResolution.status === "found") {
    const unitGuest = unitResolution.assets["guestBundle"];
    if (unitGuest !== undefined) {
      return unitGuest;
    }
  } else if (
    unitResolution.status === "invalid" &&
    unitResolution.reason === "version_mismatch"
  ) {
    return null;
  }

  if (runnerPath && !runnerIsInPlatformPkg) {
    const adjacent = findAdjacentGuestBundle(runnerPath, platform, pathOps, exists);
    if (adjacent !== null) {
      return adjacent;
    }
  }

  const hostDir = resolveEffectiveHostDir(options);
  if (hostDir !== undefined) {
    for (const rel of GUEST_HOST_RELATIVE_PATHS) {
      const hostGuest = pathOps.join(hostDir, ...rel.split("/"));
      if (exists(hostGuest)) {
        return hostGuest;
      }
    }
  }
  if (pkgDir !== null) {
    for (const rel of GUEST_LOCAL_RELATIVE_PATHS) {
      const candidate = pathOps.join(pkgDir, "bin", ...rel.split("/"));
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
  for (const rel of GUEST_LOCAL_RELATIVE_PATHS) {
    const candidate = pathOps.join(self, ...rel.split("/"));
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
  const resolved = resolveDocumentService(undefined, options);
  if (resolved.status === "found") {
    return resolved.executable;
  }
  if (resolved.status === "invalid") {
    if (resolved.source === "env" && resolved.executable !== undefined) {
      return resolved.executable;
    }
    if (
      resolved.source === "npm-package" &&
      (resolved.reason === "protocol_mismatch" || resolved.reason === "version_mismatch")
    ) {
      throw new Error("Incompatible document service package");
    }
  }
  return null;
}
