import fs from "fs";
import path from "path";

export interface DaemonModulesOptions {
  readonly platform?: NodeJS.Platform;
  readonly exists?: (filePath: string) => boolean;
}

export interface FindBundledDaemonOptions {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly electronDir: string;
  readonly repoRoot: string;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (filePath: string) => boolean;
  readonly isExecutable?: (filePath: string) => boolean;
}

export interface ResolveElectronDaemonEnvOptions extends FindBundledDaemonOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Platform executable filename for `nodetool-daemon`. */
export function daemonBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
}

/** Platform executable filename for `nodetool-scheduler`. */
export function schedulerBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "nodetool-scheduler.exe" : "nodetool-scheduler";
}

/** Platform executable filename for `nodetool-realtime`. */
export function realtimeBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "nodetool-realtime.exe" : "nodetool-realtime";
}

/** Platform executable filename for `nodetool-graph-runner`. */
export function graphRunnerBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner";
}

function defaultIsExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    fs.accessSync(filePath, platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findFirstExecutable(
  candidates: readonly string[],
  platform: NodeJS.Platform,
  isExecutable?: (filePath: string) => boolean
): string | null {
  const check = isExecutable ?? ((candidate: string) => defaultIsExecutable(candidate, platform));
  for (const candidate of candidates) {
    if (check(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Verify that `nodetool-daemon` has its required runtime assets beside it:
 * `modules/descriptors.json` (T1 table descriptors) and `modules/migrate.bin`
 * (schema migrations). On macOS, a helper under `Contents/Helpers/` may also
 * load both from `../Resources/modules/`.
 */
export function hasRequiredDaemonModules(
  binaryPath: string,
  options: DaemonModulesOptions = {}
): boolean {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? fs.existsSync;
  const exeDir = path.dirname(binaryPath);
  const candidateDirs = [path.join(exeDir, "modules")];
  if (platform === "darwin") {
    candidateDirs.push(path.join(path.dirname(exeDir), "Resources", "modules"));
  }
  return candidateDirs.some(
    (dir) =>
      exists(path.join(dir, "descriptors.json")) &&
      exists(path.join(dir, "migrate.bin"))
  );
}

/**
 * Locate the bundled or locally built `nodetool-daemon` executable for Electron.
 * Packaged builds look in `resources/daemon/` (and macOS `Contents/Helpers/`);
 * dev builds look in `electron/daemon/` and `native/daemon/build{,-release}/server/`.
 */
export function findBundledDaemonBinary(
  options: FindBundledDaemonOptions
): string | null {
  const platform = options.platform ?? process.platform;
  const exe = daemonBinaryName(platform);
  const exists = options.exists ?? fs.existsSync;
  const isExecutable =
    options.isExecutable ?? ((candidate: string) => defaultIsExecutable(candidate, platform));

  const candidates: string[] = [];
  if (options.isPackaged) {
    if (options.resourcesPath) {
      candidates.push(path.join(options.resourcesPath, "daemon", exe));
      if (platform === "darwin") {
        candidates.push(path.join(path.dirname(options.resourcesPath), "Helpers", exe));
      }
    }
  } else {
    candidates.push(path.join(options.electronDir, "daemon", exe));
    const releaseServerDir = path.join(
      options.repoRoot,
      "native",
      "daemon",
      "build-release",
      "server"
    );
    const debugServerDir = path.join(
      options.repoRoot,
      "native",
      "daemon",
      "build",
      "server"
    );
    candidates.push(path.join(releaseServerDir, exe));
    if (platform === "win32") {
      candidates.push(path.join(releaseServerDir, "Release", exe));
    }
    candidates.push(path.join(debugServerDir, exe));
    if (platform === "win32") {
      candidates.push(path.join(debugServerDir, "Release", exe));
      candidates.push(path.join(debugServerDir, "Debug", exe));
    }
  }

  for (const candidate of candidates) {
    if (
      isExecutable(candidate) &&
      hasRequiredDaemonModules(candidate, { platform, exists })
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * Locate the bundled or locally built `nodetool-scheduler` executable.
 * Packaged builds check `resources/daemon/` (and macOS `Contents/Helpers/`);
 * dev builds check `electron/daemon/` and `native/daemon/build{,-release}/{server,scheduler}/`.
 */
export function findBundledSchedulerBinary(
  options: FindBundledDaemonOptions
): string | null {
  const platform = options.platform ?? process.platform;
  const exe = schedulerBinaryName(platform);
  const candidates: string[] = [];
  if (options.isPackaged) {
    if (options.resourcesPath) {
      candidates.push(path.join(options.resourcesPath, "daemon", exe));
      if (platform === "darwin") {
        candidates.push(path.join(path.dirname(options.resourcesPath), "Helpers", exe));
      }
    }
  } else {
    candidates.push(path.join(options.electronDir, "daemon", exe));
    for (const buildDir of ["build-release", "build"]) {
      for (const sub of ["server", "scheduler"]) {
        const dir = path.join(options.repoRoot, "native", "daemon", buildDir, sub);
        candidates.push(path.join(dir, exe));
        if (platform === "win32") {
          candidates.push(path.join(dir, "Release", exe));
          if (buildDir === "build") {
            candidates.push(path.join(dir, "Debug", exe));
          }
        }
      }
    }
  }
  return findFirstExecutable(candidates, platform, options.isExecutable);
}

/**
 * Locate the bundled or locally built `nodetool-realtime` executable.
 * Packaged builds check `resources/daemon/` (and macOS `Contents/Helpers/`);
 * dev builds check `electron/daemon/` and `native/realtime/build{,-release}/`.
 */
export function findBundledRealtimeBinary(
  options: FindBundledDaemonOptions
): string | null {
  const platform = options.platform ?? process.platform;
  const exe = realtimeBinaryName(platform);
  const candidates: string[] = [];
  if (options.isPackaged) {
    if (options.resourcesPath) {
      candidates.push(path.join(options.resourcesPath, "daemon", exe));
      if (platform === "darwin") {
        candidates.push(path.join(path.dirname(options.resourcesPath), "Helpers", exe));
      }
    }
  } else {
    candidates.push(path.join(options.electronDir, "daemon", exe));
    for (const buildDir of ["build-release", "build"]) {
      const dir = path.join(options.repoRoot, "native", "realtime", buildDir);
      candidates.push(path.join(dir, exe));
      if (platform === "win32") {
        candidates.push(path.join(dir, "Release", exe));
        if (buildDir === "build") {
          candidates.push(path.join(dir, "Debug", exe));
        }
      }
    }
  }
  return findFirstExecutable(candidates, platform, options.isExecutable);
}

/**
 * Locate the bundled or locally built `nodetool-graph-runner` executable.
 * Packaged builds check `resources/native-runtime/` (and macOS `Contents/Helpers/`);
 * dev builds check `electron/native-runtime/` and `native/graph-runner/build{,-release}/`.
 */
export function findBundledGraphRunnerBinary(
  options: FindBundledDaemonOptions
): string | null {
  const platform = options.platform ?? process.platform;
  const exe = graphRunnerBinaryName(platform);
  const candidates: string[] = [];
  if (options.isPackaged) {
    if (options.resourcesPath) {
      candidates.push(path.join(options.resourcesPath, "native-runtime", exe));
      if (platform === "darwin") {
        candidates.push(path.join(path.dirname(options.resourcesPath), "Helpers", exe));
      }
    }
  } else {
    candidates.push(path.join(options.electronDir, "native-runtime", exe));
    for (const buildDir of ["build-release", "build"]) {
      const dir = path.join(options.repoRoot, "native", "graph-runner", buildDir);
      candidates.push(path.join(dir, exe));
      if (platform === "win32") {
        candidates.push(path.join(dir, "Release", exe));
        if (buildDir === "build") {
          candidates.push(path.join(dir, "Debug", exe));
        }
      }
    }
  }
  return findFirstExecutable(candidates, platform, options.isExecutable);
}

/**
 * Resolve daemon and companion native binary environment overrides for
 * Electron's local backend.
 *
 * When a bundled/dev `nodetool-daemon` is present and neither `NODETOOL_DAEMON=0`
 * nor an external `DATABASE_URL` is configured, passes `NODETOOL_DAEMON_PATH` so
 * `packages/websocket` connects to the shared local daemon instead of taking
 * `writer.lock` and conflicting with open native apps. Also passes
 * `NODETOOL_SCHEDULER_PATH`, `NODETOOL_REALTIME_PATH`, and
 * `NODETOOL_GRAPH_RUNNER_PATH` when present on disk and not explicitly overridden.
 */
export function resolveElectronDaemonEnv(
  options: ResolveElectronDaemonEnvOptions
): Record<string, string> {
  if (options.env.NODETOOL_DAEMON === "0") {
    return {};
  }
  if (options.env.DATABASE_URL && options.env.DATABASE_URL.trim().length > 0) {
    return { NODETOOL_DAEMON: "0" };
  }
  const result: Record<string, string> = {};
  const explicitPath = options.env.NODETOOL_DAEMON_PATH?.trim();
  if (explicitPath) {
    result.NODETOOL_DAEMON_PATH = explicitPath;
  } else {
    const bundled = findBundledDaemonBinary(options);
    if (bundled) {
      result.NODETOOL_DAEMON_PATH = bundled;
    }
  }
  const schedulerPath =
    options.env.NODETOOL_SCHEDULER_PATH?.trim() || findBundledSchedulerBinary(options);
  if (schedulerPath) {
    result.NODETOOL_SCHEDULER_PATH = schedulerPath;
  }
  const realtimePath =
    options.env.NODETOOL_REALTIME_PATH?.trim() || findBundledRealtimeBinary(options);
  if (realtimePath) {
    result.NODETOOL_REALTIME_PATH = realtimePath;
  }
  const graphRunnerPath =
    options.env.NODETOOL_GRAPH_RUNNER_PATH?.trim() || findBundledGraphRunnerBinary(options);
  if (graphRunnerPath) {
    result.NODETOOL_GRAPH_RUNNER_PATH = graphRunnerPath;
  }
  return result;
}

export interface ApplyElectronDaemonEnvResult {
  readonly mode: "daemon" | "disabled" | "default";
  readonly daemonPath?: string;
  readonly schedulerPath?: string;
  readonly realtimePath?: string;
  readonly graphRunnerPath?: string;
}

/**
 * Apply daemon and companion native binary paths directly to the child backend
 * environment.
 *
 * When `DATABASE_URL` opts out of local SQLite or `NODETOOL_DAEMON=0` disables
 * daemon mode, removes any inherited `NODETOOL_DAEMON_PATH` so the child server
 * cannot accidentally activate local daemon mode (W2-21).
 */
export function applyElectronDaemonEnv(
  backendEnv: Record<string, string>,
  options: FindBundledDaemonOptions
): ApplyElectronDaemonEnvResult {
  const applyCompanion = (envKey: "NODETOOL_REALTIME_PATH" | "NODETOOL_GRAPH_RUNNER_PATH", finder: (opts: FindBundledDaemonOptions) => string | null): string | undefined => {
    const explicit = backendEnv[envKey]?.trim();
    if (explicit) {
      backendEnv[envKey] = explicit;
      return explicit;
    }
    const found = finder(options);
    if (found) {
      backendEnv[envKey] = found;
      return found;
    }
    return undefined;
  };

  if (backendEnv.DATABASE_URL && backendEnv.DATABASE_URL.trim().length > 0) {
    backendEnv.NODETOOL_DAEMON = "0";
    delete backendEnv.NODETOOL_DAEMON_PATH;
    const realtimePath = applyCompanion("NODETOOL_REALTIME_PATH", findBundledRealtimeBinary);
    const graphRunnerPath = applyCompanion("NODETOOL_GRAPH_RUNNER_PATH", findBundledGraphRunnerBinary);
    const result: {
      mode: "disabled";
      realtimePath?: string;
      graphRunnerPath?: string;
    } = { mode: "disabled" };
    if (realtimePath) {
      result.realtimePath = realtimePath;
    }
    if (graphRunnerPath) {
      result.graphRunnerPath = graphRunnerPath;
    }
    return result;
  }
  if (backendEnv.NODETOOL_DAEMON === "0") {
    delete backendEnv.NODETOOL_DAEMON_PATH;
    const realtimePath = applyCompanion("NODETOOL_REALTIME_PATH", findBundledRealtimeBinary);
    const graphRunnerPath = applyCompanion("NODETOOL_GRAPH_RUNNER_PATH", findBundledGraphRunnerBinary);
    const result: {
      mode: "disabled";
      realtimePath?: string;
      graphRunnerPath?: string;
    } = { mode: "disabled" };
    if (realtimePath) {
      result.realtimePath = realtimePath;
    }
    if (graphRunnerPath) {
      result.graphRunnerPath = graphRunnerPath;
    }
    return result;
  }
  const resolved = resolveElectronDaemonEnv({ ...options, env: backendEnv });
  for (const [key, value] of Object.entries(resolved)) {
    backendEnv[key] = value;
  }
  const result: {
    mode: "daemon" | "default";
    daemonPath?: string;
    schedulerPath?: string;
    realtimePath?: string;
    graphRunnerPath?: string;
  } = { mode: resolved.NODETOOL_DAEMON_PATH ? "daemon" : "default" };
  if (resolved.NODETOOL_DAEMON_PATH) {
    result.daemonPath = resolved.NODETOOL_DAEMON_PATH;
  }
  if (resolved.NODETOOL_SCHEDULER_PATH) {
    result.schedulerPath = resolved.NODETOOL_SCHEDULER_PATH;
  }
  if (resolved.NODETOOL_REALTIME_PATH) {
    result.realtimePath = resolved.NODETOOL_REALTIME_PATH;
  }
  if (resolved.NODETOOL_GRAPH_RUNNER_PATH) {
    result.graphRunnerPath = resolved.NODETOOL_GRAPH_RUNNER_PATH;
  }
  return result;
}
