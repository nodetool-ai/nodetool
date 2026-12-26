/**
 * `nodetool runtime list | add | remove | path` — install the heavy
 * third-party libraries and host tools the npm package leaves out into the
 * shared runtime directories managed by `@nodetool-ai/runtime-install`.
 */
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { InvalidArgumentError, type Command } from "commander";
import { z } from "zod";
import {
  WAN2GP_VERSION,
  getDefaultDbPath,
  installWan2GP,
  runtimeLocations
} from "@nodetool-ai/config";
import { classifySqliteTarget } from "@nodetool-ai/config/writer-lock";
import {
  ClientErrorCode,
  DaemonClient,
  DaemonError,
  SHIPPED_DAEMON_VERSION,
  WIRE_VERSION
} from "@nodetool-ai/daemon-client";
import type { ConfiguredUsersStatus } from "@nodetool-ai/native-services/backend-selection";
import {
  readConfiguredUserIdsReadOnly,
  resolveHostAnchorMetadata,
  resolveHostPackageVersion
} from "@nodetool-ai/native-services/locator";
import {
  collectNativeDiagnostics,
  compareCanonicalPathsReadOnly,
  formatNativeDiagnosticsSummary,
  MAX_PROBE_TIMEOUT_MS,
  type CollectNativeDiagnosticsOptions,
  type LiveDaemonProbeResult,
  type NativeDiagnosticsFamilyAnchor
} from "@nodetool-ai/native-services/diagnostics";
import { loadCliPackSnapshot } from "@nodetool-ai/pack-manager";
import {
  installRuntimeIds,
  listRuntimes,
  removeRuntimeIds
} from "@nodetool-ai/runtime-install";

import { optionalNodeRoot } from "@nodetool-ai/cli-common/optional-node-root";
import { asJson, printTable } from "@nodetool-ai/cli-common/commands/output";

import { cliRuntimeRegistry } from "./runtime-managed.js";
import { registerPythonPackCommands, type PythonPackOperations } from "./runtime-python-packs.js";

const WAN2GP_ID = "wan2gp";

function wan2gpDir(): string {
  const dir = runtimeLocations().wan2gp;
  if (!dir) {
    throw new Error("This host has no Wan2GP install directory. Set WAN2GP_MCP_URL to a Wan2GP server instead.");
  }
  return dir;
}

/** The first of `names` in the NodeTool conda environment, then on PATH. */
function findExecutable(names: readonly string[]): string | null {
  const windows = process.platform === "win32";
  const dirs: string[] = [];
  const conda = runtimeLocations().condaEnv;
  if (conda) {
    dirs.push(windows ? conda : join(conda, "bin"));
    if (windows) dirs.push(join(conda, "Library", "bin"), join(conda, "Scripts"));
  }
  dirs.push(...(process.env.PATH ?? "").split(delimiter).filter(Boolean));
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, windows ? `${name}.exe` : name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function addWan2GPWithOverrides(options: { python?: string; uv?: string; profile?: string }): Promise<void> {
  const python = options.python ?? findExecutable(["python3", "python"]);
  const uv = options.uv ?? findExecutable(["uv"]);
  if (!python || !uv) {
    throw new Error(
      "Installing Wan2GP needs a Python 3.10+ and uv (https://docs.astral.sh/uv/). Put them on PATH, or pass --python and --uv."
    );
  }
  const installDir = wan2gpDir();
  console.error(`Installing Wan2GP ${WAN2GP_VERSION} into ${installDir}`);
  await installWan2GP({
    installDir,
    platform: process.platform,
    python,
    uv,
    ...(options.profile && { profile: options.profile }),
    onEvent: (event) => {
      if (event.type === "stage") {
        console.error(event.label);
      }
    }
  });
}

/** Options accepted by `registerRuntimeCommands`. */
export interface RegisterRuntimeCommandOptions {
  readonly pythonPacks?: PythonPackOperations;
  /** Optional environment map override (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Optional read-only diagnostics overrides for deterministic tests. */
  readonly doctorDiagnostics?: Partial<CollectNativeDiagnosticsOptions>;
}

interface DoctorDbTargetClassification {
  readonly transient: boolean;
  readonly invalid: boolean;
}

const incompatibleProtocolSchema = z.object({
  protocol: z.number().int().optional()
});

function parseProbeTimeout(value: string): number {
  const trimmed = value.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PROBE_TIMEOUT_MS) {
    throw new InvalidArgumentError(
      `must be a whole number of milliseconds from 1 to ${MAX_PROBE_TIMEOUT_MS} (got "${value}")`
    );
  }
  return parsed;
}

function classifyDoctorDbTarget(env: NodeJS.ProcessEnv): DoctorDbTargetClassification {
  try {
    return {
      transient: classifySqliteTarget(getDefaultDbPath(env)).transient,
      invalid: false
    };
  } catch {
    return { transient: false, invalid: true };
  }
}

function resolveConfiguredUsersForDoctor(
  env: NodeJS.ProcessEnv,
  overrides: Partial<CollectNativeDiagnosticsOptions> | undefined
): {
  readonly configuredUserIds?: readonly string[];
  readonly configuredUsersStatus?: ConfiguredUsersStatus;
} {
  if (
    overrides?.configuredUserIds !== undefined ||
    overrides?.apiUserIds !== undefined ||
    overrides?.configuredUsersStatus !== undefined
  ) {
    return {};
  }
  const targetPlatform = overrides?.platform ?? process.platform;
  const homeFromEnv =
    targetPlatform === "win32"
      ? (env["USERPROFILE"]?.trim() || undefined)
      : (env["HOME"]?.trim() || undefined);
  const resolvedHome = overrides?.home ?? homeFromEnv;
  const readResult = readConfiguredUserIdsReadOnly({
    env,
    platform: targetPlatform,
    ...(resolvedHome !== undefined ? { home: resolvedHome } : undefined),
    ...(overrides?.usersFile !== undefined ? { usersFile: overrides.usersFile } : undefined),
    ...(overrides?.usersConfigDir !== undefined
      ? { configDir: overrides.usersConfigDir }
      : undefined)
  });
  return {
    configuredUserIds: readResult.status === "known" ? readResult.userIds : [],
    configuredUsersStatus: readResult.status
  };
}

async function collectAdminRuntimeAnchors(env: NodeJS.ProcessEnv): Promise<readonly string[]> {
  const anchors: string[] = [];
  const seen = new Set<string>();
  const addDirAnchor = (dir: string | null | undefined): void => {
    if (!dir) {
      return;
    }
    const manifest = join(dir, "package.json");
    if (!seen.has(manifest) && existsSync(manifest)) {
      seen.add(manifest);
      anchors.push(manifest);
    }
  };
  try {
    const snapshot = await loadCliPackSnapshot();
    addDirAnchor(snapshot.projectRoot);
    for (const pack of snapshot.packs) {
      addDirAnchor(pack.packageRoot);
      for (const provided of pack.providedPackages) {
        addDirAnchor(provided.packageRoot);
      }
    }
  } catch {
    // Pack host may not be configured in standalone doctor invocations.
  }
  const optionalModules = env["NODETOOL_OPTIONAL_NODE_MODULES"]?.trim();
  if (optionalModules) {
    addDirAnchor(dirname(optionalModules));
    addDirAnchor(optionalModules);
  }
  const managedRoot = runtimeLocations().optionalNodeRoot;
  addDirAnchor(managedRoot);
  return anchors;
}

function buildDoctorFamilyAnchors(
  additionalRuntimeAnchors: readonly string[]
): {
  readonly daemon: NativeDiagnosticsFamilyAnchor;
  readonly "native-runtime": NativeDiagnosticsFamilyAnchor;
} {
  const daemonMeta = resolveHostAnchorMetadata("daemon", { resolveFrom: import.meta.url });
  const daemonExpectedVersion =
    daemonMeta.expectedVersion ??
    (daemonMeta.resolveFrom !== undefined
      ? resolveHostPackageVersion(daemonMeta.resolveFrom, {
          packageName: daemonMeta.hostPackage
        })
      : undefined);
  const runtimeMeta = resolveHostAnchorMetadata("native-runtime", {
    resolveFrom: import.meta.url,
    ...(additionalRuntimeAnchors.length > 0
      ? { additionalResolveFrom: additionalRuntimeAnchors }
      : undefined)
  });
  const runtimeExpectedVersion =
    runtimeMeta.expectedVersion ??
    (runtimeMeta.resolveFrom !== undefined
      ? resolveHostPackageVersion(runtimeMeta.resolveFrom, {
          packageName: runtimeMeta.hostPackage
        })
      : undefined);
  return {
    daemon: {
      ...(daemonMeta.resolveFrom !== undefined
        ? { resolveFrom: daemonMeta.resolveFrom }
        : undefined),
      ...(daemonMeta.hostPackageDir !== null
        ? { hostPackageDir: daemonMeta.hostPackageDir }
        : undefined),
      ...(daemonExpectedVersion !== undefined
        ? { expectedVersion: daemonExpectedVersion }
        : undefined)
    },
    "native-runtime": {
      ...(runtimeMeta.resolveFrom !== undefined
        ? { resolveFrom: runtimeMeta.resolveFrom }
        : undefined),
      ...(runtimeMeta.hostPackageDir !== null
        ? { hostPackageDir: runtimeMeta.hostPackageDir }
        : undefined),
      ...(runtimeExpectedVersion !== undefined
        ? { expectedVersion: runtimeExpectedVersion }
        : undefined),
      ...(additionalRuntimeAnchors.length > 0
        ? { additionalResolveFrom: additionalRuntimeAnchors }
        : undefined)
    }
  };
}

/**
 * Inspect an already-running local daemon strictly read-only (`start: false`).
 * Relies on `DaemonClient.connect({ start: false })` (`endpointFor(..., { createDir: false })`)
 * so zero directories are ever created even if the data directory is missing or
 * vanishes concurrently (`ASTRA2-16`). Computes canonical path match booleans
 * privately and drops raw live `database`/`dataDir` paths (`ASTRA2-15`).
 */
async function inspectRunningDaemonReadOnly(
  env: NodeJS.ProcessEnv
): Promise<LiveDaemonProbeResult> {
  if (env["NODETOOL_DAEMON"] === "0") {
    return { state: "skipped", errorCode: "disabled_by_env" };
  }
  let rawDiskPath: string;
  try {
    const targetSpec = classifySqliteTarget(getDefaultDbPath(env));
    if (targetSpec.transient) {
      return { state: "skipped", errorCode: "transient_database" };
    }
    rawDiskPath = targetSpec.rawDiskPath;
  } catch {
    return { state: "skipped", errorCode: "invalid_database" };
  }
  try {
    const client = await DaemonClient.connect({
      database: rawDiskPath,
      identity: { kind: "trusted", name: "nodetool-runtime-doctor" },
      start: false,
      want: [],
      unrefWhenIdle: true
    });
    try {
      const welcome = client.welcome;
      const databaseMatchesTarget = compareCanonicalPathsReadOnly(welcome.database, rawDiskPath);
      const dataDirMatchesTarget = compareCanonicalPathsReadOnly(
        welcome.dataDir,
        dirname(rawDiskPath)
      );
      return {
        state: "running",
        identity: {
          pid: welcome.daemon.pid,
          protocolVersion: welcome.protocol,
          version: welcome.daemon.version,
          capabilities: [...welcome.capabilities],
          databaseMatchesTarget,
          dataDirMatchesTarget
        }
      };
    } finally {
      await client.close();
    }
  } catch (error) {
    if (error instanceof DaemonError) {
      if (
        error.code === ClientErrorCode.noDaemon ||
        (error.code === ClientErrorCode.validation && error.message.includes("not a directory"))
      ) {
        return { state: "not-running", errorCode: "not_running" };
      }
      if (error.code === "incompatible") {
        const parsedDetails = incompatibleProtocolSchema.safeParse(error.details);
        const protocol = parsedDetails.success ? parsedDetails.data.protocol : undefined;
        return {
          state: "incompatible",
          errorCode: "incompatible",
          ...(protocol !== undefined ? { protocol } : undefined)
        };
      }
      if (error.code === ClientErrorCode.timeout) {
        return { state: "unreachable", errorCode: "timeout" };
      }
      return { state: "unreachable", errorCode: "connection_failed" };
    }
    return { state: "unreachable", errorCode: "inspection_error" };
  }
}

export function registerRuntimeCommands(
  program: Command,
  options: RegisterRuntimeCommandOptions = {}
): void {
  const runtime = program
    .command("runtime")
    .description(
      "Install runtime libraries by id. Node packs use `nodetool packs add`."
    );

  runtime
    .command("list")
    .description("List optional runtime packages and whether each is installed")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const rows = await listRuntimes(cliRuntimeRegistry());
      if (options.json) {
        asJson({ root: optionalNodeRoot(), condaEnv: runtimeLocations().condaEnv, packages: rows });
        return;
      }
      printTable(
        rows.map((row) => ({ ...row, installed: row.installed ? "yes" : "no" })),
        ["id", "name", "installed", "version", "description"]
      );
    });

  runtime
    .command("add")
    .description("Install one or more runtime packages by id")
    .argument("<ids...>", "Runtime package ids, from `nodetool runtime list`")
    .option("--python <path>", "wan2gp: the Python 3.10+ that runs Wan2GP's installer")
    .option("--uv <path>", "wan2gp: the uv executable Wan2GP's installer uses")
    .option("--profile <name>", "wan2gp: a Wan2GP hardware profile, such as RTX_40, instead of the detected one")
    .option("--reinstall", "python, yt-dlp, rust, blender, chrome: install again when already installed")
    .action(async (ids: string[], options: { python?: string; uv?: string; profile?: string; reinstall?: boolean }) => {
      const hasWan2gpOverride = Boolean(options.python || options.uv || options.profile);
      const standardIds = hasWan2gpOverride ? ids.filter((id) => id !== WAN2GP_ID) : ids;
      if (standardIds.length > 0) {
        await installRuntimeIds(cliRuntimeRegistry(), standardIds, {
          reinstall: options.reinstall === true,
          onProgress: (line) => console.error(line)
        });
      }
      if (hasWan2gpOverride && ids.includes(WAN2GP_ID)) {
        await addWan2GPWithOverrides(options);
      }
    });

  runtime
    .command("remove")
    .description("Uninstall one or more runtime packages by id")
    .argument("<ids...>", "Runtime package ids")
    .action(async (ids: string[]) => {
      await removeRuntimeIds(cliRuntimeRegistry(), ids, {
        onProgress: (line) => console.error(line)
      });
    });

  registerPythonPackCommands(runtime, options.pythonPacks);

  runtime
    .command("path")
    .description("Print the directory runtime packages install into")
    .action(() => {
      console.log(optionalNodeRoot());
    });

  runtime
    .command("doctor")
    .description(
      "Inspect native service binaries, active backends, and running daemon state (read-only)"
    )
    .option("--json", "Print JSON")
    .option(
      "--probe",
      "Run bounded read-only version/help probes against resolved native binaries"
    )
    .option(
      "--probe-timeout <ms>",
      `Timeout in milliseconds for each --probe execution (1 to ${MAX_PROBE_TIMEOUT_MS})`,
      parseProbeTimeout
    )
    .action(
      async (doctorFlags: {
        json?: boolean;
        probe?: boolean;
        probeTimeout?: number;
      }) => {
        const env = options.env ?? process.env;
        const overrides = options.doctorDiagnostics;
        const hasCustomResolution =
          overrides?.resolvePackageDir !== undefined ||
          overrides?.resolveFrom !== undefined ||
          overrides?.familyAnchors !== undefined;
        const isSimulatedTarget =
          overrides?.platform !== undefined ||
          overrides?.arch !== undefined ||
          hasCustomResolution;
        const defaultInspectDaemon =
          overrides?.liveDaemon === undefined &&
          overrides?.inspectDaemon === undefined &&
          !isSimulatedTarget
            ? (): Promise<LiveDaemonProbeResult> => inspectRunningDaemonReadOnly(env)
            : undefined;
        const dbTarget = classifyDoctorDbTarget(env);
        const configuredUsers = resolveConfiguredUsersForDoctor(env, overrides);
        const defaultFamilyAnchors = hasCustomResolution
          ? undefined
          : buildDoctorFamilyAnchors(await collectAdminRuntimeAnchors(env));

        const report = await collectNativeDiagnostics({
          env,
          userId: env["NODETOOL_USER_ID"] || "1",
          transientDatabase: dbTarget.transient,
          invalidDatabaseTarget: dbTarget.invalid,
          ...(configuredUsers.configuredUserIds !== undefined
            ? { configuredUserIds: configuredUsers.configuredUserIds }
            : undefined),
          ...(configuredUsers.configuredUsersStatus !== undefined
            ? { configuredUsersStatus: configuredUsers.configuredUsersStatus }
            : undefined),
          ...(!hasCustomResolution ? { resolveFrom: import.meta.url } : undefined),
          ...(defaultFamilyAnchors !== undefined
            ? { familyAnchors: defaultFamilyAnchors }
            : undefined),
          expectedDaemonProtocol: WIRE_VERSION,
          expectedDaemonVersion: SHIPPED_DAEMON_VERSION,
          ...(defaultInspectDaemon !== undefined
            ? { inspectDaemon: defaultInspectDaemon }
            : undefined),
          ...overrides,
          probe: doctorFlags.probe === true,
          ...(doctorFlags.probeTimeout !== undefined
            ? { probeTimeoutMs: doctorFlags.probeTimeout }
            : undefined)
        });

        if (doctorFlags.json) {
          asJson(report);
          return;
        }
        console.log(formatNativeDiagnosticsSummary(report).trimEnd());
      }
    );
}
