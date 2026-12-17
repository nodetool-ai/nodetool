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

function defaultIsExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    fs.accessSync(filePath, platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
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
 * Resolve daemon environment overrides for Electron's single-user local backend.
 *
 * When a bundled/dev `nodetool-daemon` is present and neither `NODETOOL_DAEMON=0`
 * nor an external `DATABASE_URL` is configured, passes `NODETOOL_DAEMON_PATH` so
 * `packages/websocket` connects to the shared local daemon instead of taking
 * `writer.lock` and conflicting with open native apps.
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
  const explicitPath = options.env.NODETOOL_DAEMON_PATH?.trim();
  if (explicitPath) {
    return { NODETOOL_DAEMON_PATH: explicitPath };
  }
  const bundled = findBundledDaemonBinary(options);
  return bundled ? { NODETOOL_DAEMON_PATH: bundled } : {};
}

/**
 * Apply daemon configuration directly to the child backend environment.
 *
 * When `DATABASE_URL` opts out of local SQLite or `NODETOOL_DAEMON=0` disables
 * daemon mode, removes any inherited `NODETOOL_DAEMON_PATH` so the child server
 * cannot accidentally activate local daemon mode (W2-21).
 */
export function applyElectronDaemonEnv(
  backendEnv: Record<string, string>,
  options: FindBundledDaemonOptions
): { mode: "daemon" | "disabled" | "default"; daemonPath?: string } {
  if (backendEnv.DATABASE_URL && backendEnv.DATABASE_URL.trim().length > 0) {
    backendEnv.NODETOOL_DAEMON = "0";
    delete backendEnv.NODETOOL_DAEMON_PATH;
    return { mode: "disabled" };
  }
  if (backendEnv.NODETOOL_DAEMON === "0") {
    delete backendEnv.NODETOOL_DAEMON_PATH;
    return { mode: "disabled" };
  }
  const resolved = resolveElectronDaemonEnv({ ...options, env: backendEnv });
  if (resolved.NODETOOL_DAEMON_PATH) {
    backendEnv.NODETOOL_DAEMON_PATH = resolved.NODETOOL_DAEMON_PATH;
    return { mode: "daemon", daemonPath: resolved.NODETOOL_DAEMON_PATH };
  }
  return { mode: "default" };
}
