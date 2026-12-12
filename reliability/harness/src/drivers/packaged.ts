/**
 * Packaged driver (§12) — stages the backend bundle the same way
 * `npm run backend:smoke` does (`scripts/bundle-backend.mjs` +
 * `scripts/smoke-backend-bundle.mjs`'s packaged-module-layout trick), boots
 * the staged `server.mjs` on a free port, and runs the journey against it
 * over the real WS protocol — the same msgpack codec `ws-server.ts` uses
 * (`@nodetool-ai/websocket`'s `packWebSocketMessage`/`unpackWebSocketMessage`
 * is the wire protocol itself, not an internal seam). Journey 15 (§5): "the
 * packaged-backend journey ring".
 *
 * EXPENSIVE: staging alone copies/rewrites hundreds of MB and takes minutes,
 * so `stageBackendBundle` is opt-in — callers (tests, the CLI) gate it behind
 * an env flag (`RELIABILITY_PACKAGED=1`) and otherwise point `bundleDir` at
 * an already-staged tree. The driver itself has no such gate: given a bundle,
 * `run()` always boots it for real.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { WebSocket } from "ws";
import { packWebSocketMessage, unpackWebSocketMessage } from "@nodetool-ai/websocket";
import type { Journey, JourneyInteraction } from "../core/journey.js";
import { makeFrame, type RunFrame, type RunRecord } from "../core/record.js";
import { AnchorWaiter } from "./anchors.js";
import { isConnectionControlMessage, stripRelayOnlyFields } from "./relay-fields.js";
import { findRepoRoot } from "./repo-root.js";
import type { RunDriver } from "./types.js";

const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "cancelled", "suspended"]);
const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
const DAEMON_STOP_TIMEOUT_MS = 15_000;
const DAEMON_STATUS_TIMEOUT_MS = 5_000;
const DAEMON_EXIT_WAIT_MS = 10_000;
const DAEMON_FAILED_BOOT_POLL_MS = 3_000;

export function daemonBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    accessSync(filePath, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Verify that `nodetool-daemon` carries `modules/descriptors.json` and
 * `modules/migrate.bin` beside it (or `../Resources/modules/` on macOS
 * `Contents/Helpers/`), matching `electron/src/daemon.ts`.
 */
export function hasRequiredDaemonModules(
  binaryPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const exeDir = dirname(binaryPath);
  const candidateDirs = [join(exeDir, "modules")];
  if (platform === "darwin") {
    candidateDirs.push(join(dirname(exeDir), "Resources", "modules"));
  }
  return candidateDirs.some(
    (dir) => existsSync(join(dir, "descriptors.json")) && existsSync(join(dir, "migrate.bin"))
  );
}

export interface ResolvePackagedDaemonOptions {
  daemonBinary?: string;
  noDaemon?: boolean;
  platform?: NodeJS.Platform;
}

/**
 * Resolve `nodetool-daemon` for a packed backend bundle.
 *
 * - `noDaemon: true`: disables daemon mode (rejects being combined with `daemonBinary`).
 * - `daemonBinary`: explicit path; throws if missing, not executable, or lacking `modules/`.
 * - default: auto-detects sibling `../daemon/nodetool-daemon(.exe)` when complete.
 */
export function resolvePackagedDaemonBinary(
  bundleDir: string,
  options: ResolvePackagedDaemonOptions = {}
): string | null {
  const platform = options.platform ?? process.platform;
  if (options.noDaemon) {
    if (options.daemonBinary) {
      throw new Error("packaged driver: daemonBinary cannot be combined with noDaemon");
    }
    return null;
  }
  if (options.daemonBinary) {
    const resolved = resolve(options.daemonBinary);
    if (!isExecutableFile(resolved, platform)) {
      throw new Error(`packaged driver: daemon binary is missing or not executable: ${resolved}`);
    }
    if (!hasRequiredDaemonModules(resolved, platform)) {
      throw new Error(
        `packaged driver: daemon binary is missing required modules/descriptors.json or modules/migrate.bin beside ${resolved}`
      );
    }
    return resolved;
  }
  const sibling = join(dirname(resolve(bundleDir)), "daemon", daemonBinaryName(platform));
  if (isExecutableFile(sibling, platform) && hasRequiredDaemonModules(sibling, platform)) {
    return sibling;
  }
  return null;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code !== "ESRCH";
  }
}

function canonicalPathForComparison(filePath: string): string {
  const abs = resolve(filePath);
  const tail: string[] = [];
  let cursor = abs;
  while (true) {
    try {
      const real = realpathSync.native(cursor);
      const joined = tail.length > 0 ? join(real, ...tail.reverse()) : real;
      return process.platform === "win32" ? joined.toLowerCase() : joined;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) {
        return process.platform === "win32" ? abs.toLowerCase() : abs;
      }
      tail.push(basename(cursor));
      cursor = parent;
    }
  }
}

function readDaemonRecord(daemonJsonPath: string): Record<string, unknown> | null {
  if (!existsSync(daemonJsonPath)) return null;
  const parsed: unknown = JSON.parse(readFileSync(daemonJsonPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`daemon.json at ${daemonJsonPath} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function buildPackagedServerEnv(
  port: number,
  dataDir: string,
  daemonBinary: string | null
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "DATABASE_URL",
    "DB_PATH",
    "VECTORSTORE_DB_PATH",
    "ASSET_FOLDER",
    "STORAGE_PATH",
    "NODETOOL_ENV",
    "NODETOOL_TRUST_LOCALHOST",
    "NODETOOL_DAEMON",
    "NODETOOL_DAEMON_PATH",
    "NODETOOL_DAEMON_TEST_KEY_STORE",
    "NODETOOL_LOCAL_CLIENT_TOKEN",
    "ENFORCE_AUTH",
    "SUPABASE_URL",
    "SUPABASE_KEY",
    "OIDC_ISSUER",
    "OIDC_CLIENT_ID",
    "USERS_FILE"
  ]) {
    delete env[key];
  }
  Object.assign(env, {
    PORT: String(port),
    HOME: dataDir,
    USERPROFILE: dataDir,
    XDG_DATA_HOME: dataDir,
    XDG_CONFIG_HOME: join(dataDir, "config"),
    XDG_CACHE_HOME: join(dataDir, "cache"),
    APPDATA: dataDir,
    LOCALAPPDATA: dataDir,
    ASSET_FOLDER: join(dataDir, "assets"),
    PROJECTS_DIR: join(dataDir, "projects"),
    NODETOOL_TRUST_LOCALHOST: "true",
    SECRETS_MASTER_KEY: randomBytes(32).toString("base64"),
    NODETOOL_LOG_LEVEL: process.env["NODETOOL_LOG_LEVEL"] ?? "warn"
  });
  if (daemonBinary) {
    env["NODETOOL_DAEMON"] = "1";
    env["NODETOOL_DAEMON_PATH"] = daemonBinary;
    env["NODETOOL_DAEMON_TEST_KEY_STORE"] = "none";
  } else {
    env["NODETOOL_DAEMON"] = "0";
  }
  return env;
}

function freePort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      srv.close(() => resolvePromise(port));
    });
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Stages the backend bundle via the exact entry point `npm run backend:smoke`
 * uses (`npm run prepare-backend --workspace=electron`, i.e.
 * `scripts/bundle-backend.mjs`). Expensive (minutes) — call once per journey
 * session, not per journey.
 */
export async function stageBackendBundle(repoRoot: string = findRepoRoot()): Promise<string> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn("npm", ["run", "prepare-backend", "--workspace=electron"], {
      cwd: repoRoot,
      stdio: "inherit"
    });
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`prepare-backend exited with code ${code}`));
    });
    child.on("error", reject);
  });
  return join(repoRoot, "electron", "backend-bundle");
}

/**
 * Electron-builder's `afterPack` promotes the staged `_modules/` to
 * `node_modules/` in the packed app — `_modules` only exists pre-pack to
 * dodge electron-builder's own `node_modules` exclusion rule
 * (`scripts/smoke-backend-bundle.mjs`'s exact comment). Node needs the real
 * name to resolve `server.mjs`'s externals, so this driver does the same
 * rename, and restores it afterward so a staged tree round-trips through a
 * driver run unchanged.
 */
async function withPackagedModuleLayout(bundleDir: string): Promise<() => Promise<void>> {
  const staged = join(bundleDir, "_modules");
  const packaged = join(bundleDir, "node_modules");
  if (existsSync(packaged)) return async () => {};
  if (!existsSync(staged)) {
    throw new Error(
      `neither _modules/ nor node_modules/ exists in ${bundleDir} — stage it first ` +
        `(npm run prepare-backend --workspace=electron, or stageBackendBundle())`
    );
  }
  await rename(staged, packaged);
  return async () => {
    await rename(packaged, staged);
  };
}

function resolveNodeBinary(bundleDir: string, override?: string): string {
  if (override) return override;
  const bundled = join(bundleDir, "runtime", process.platform === "win32" ? "node.exe" : "node");
  return existsSync(bundled) ? bundled : process.execPath;
}

interface BootedServer {
  child: ChildProcess;
  port: number;
  output: string[];
  restoreModuleLayout: () => Promise<void>;
  dataDir: string;
  dbDir: string;
  dbPath: string;
  daemonJsonPath: string;
  daemonBinary: string | null;
  daemonPid: number | null;
  childEnv: NodeJS.ProcessEnv;
}

async function queryDaemonStatus(
  daemonBinary: string,
  dbPath: string,
  env: NodeJS.ProcessEnv
): Promise<{
  ok: boolean;
  pid: number | null;
  instanceId: string | null;
  database: string | null;
  detail: string;
}> {
  const controller = new AbortController();
  const child = spawn(daemonBinary, ["status", "--database", dbPath], {
    env,
    signal: controller.signal,
    killSignal: "SIGKILL",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk.toString()));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DAEMON_STATUS_TIMEOUT_MS);
  const exit = await new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    spawnError: Error | null;
  }>((resolvePromise) => {
    let spawnError: Error | null = null;
    child.once("error", (error: Error) => {
      spawnError = error;
    });
    child.once("close", (code, signal) => resolvePromise({ code, signal, spawnError }));
  });
  clearTimeout(timer);
  const stdout = stdoutChunks.join("").trim();
  const stderr = stderrChunks.join("").trim();
  if (timedOut || exit.spawnError || exit.code !== 0 || !stdout) {
    return {
      ok: false,
      pid: null,
      instanceId: null,
      database: null,
      detail: timedOut
        ? `status timed out after ${DAEMON_STATUS_TIMEOUT_MS}ms`
        : exit.spawnError
          ? exit.spawnError.message
          : stderr || `exit code ${exit.code}`
    };
  }
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const pid = Number(parsed["pid"]);
    const database = typeof parsed["database"] === "string" ? parsed["database"] : "";
    const instanceId = typeof parsed["instanceId"] === "string" ? parsed["instanceId"] : "";
    if (
      !Number.isInteger(pid) ||
      pid <= 0 ||
      !database ||
      canonicalPathForComparison(database) !== canonicalPathForComparison(dbPath)
    ) {
      return {
        ok: false,
        pid: null,
        instanceId: null,
        database: database || null,
        detail: `unexpected status payload: ${stdout.slice(0, 300)}`
      };
    }
    return { ok: true, pid, instanceId, database, detail: "" };
  } catch (error) {
    return {
      ok: false,
      pid: null,
      instanceId: null,
      database: null,
      detail: `invalid status JSON: ${(error as Error).message}`
    };
  }
}

async function runDaemonStopCommand(
  daemonBinary: string,
  dbPath: string,
  env: NodeJS.ProcessEnv,
  output: string[]
): Promise<{
  exit: { code: number | null; signal: NodeJS.Signals | null };
  spawnError: Error | null;
  timedOut: boolean;
  text: string;
}> {
  const controller = new AbortController();
  const child = spawn(daemonBinary, ["stop", "--database", dbPath], {
    env,
    signal: controller.signal,
    killSignal: "SIGKILL",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const stopOut: string[] = [];
  const capture = (chunk: Buffer): void => {
    stopOut.push(chunk.toString());
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);
  let spawnError: Error | null = null;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DAEMON_STOP_TIMEOUT_MS);
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolvePromise) => {
      child.once("error", (error: Error) => {
        spawnError = error;
      });
      child.once("close", (code, signal) => resolvePromise({ code, signal }));
    }
  );
  clearTimeout(timer);
  const text = stopOut.join("").trim();
  output.push(
    `\n--- nodetool-daemon stop -> code=${exit.code} signal=${exit.signal}${text ? ` ${text.slice(0, 500)}` : ""}\n`
  );
  return { exit, spawnError, timedOut, text };
}

async function waitForDaemonGone(
  daemonPid: number | null,
  daemonJsonPath: string,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pidAlive = daemonPid ? isProcessAlive(daemonPid) : false;
    const recordExists = existsSync(daemonJsonPath);
    if (!pidAlive && !recordExists) return true;
    await sleep(100);
  }
  const pidAlive = daemonPid ? isProcessAlive(daemonPid) : false;
  return !pidAlive && !existsSync(daemonJsonPath);
}

async function forceKillPid(pid: number): Promise<void> {
  if (!pid || !isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const softDeadline = Date.now() + 2_000;
  while (Date.now() < softDeadline && isProcessAlive(pid)) {
    await sleep(100);
  }
  if (isProcessAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
    const hardDeadline = Date.now() + 2_000;
    while (Date.now() < hardDeadline && isProcessAlive(pid)) {
      await sleep(100);
    }
  }
}

async function stopAndVerifyDaemon(options: {
  daemonBinary: string;
  daemonPid: number | null;
  dbDir: string;
  dbPath: string;
  daemonJsonPath: string;
  env: NodeJS.ProcessEnv;
  output: string[];
  expectCleanStop: boolean;
}): Promise<string> {
  let authenticatedPid = options.daemonPid;
  if (!authenticatedPid && existsSync(options.dbDir)) {
    const pollDeadline =
      Date.now() + (options.expectCleanStop ? 0 : DAEMON_FAILED_BOOT_POLL_MS);
    do {
      const status = await queryDaemonStatus(options.daemonBinary, options.dbPath, options.env);
      if (status.ok && status.pid) {
        authenticatedPid = status.pid;
        break;
      }
      const writerLockPath = join(options.dbDir, "writer.lock");
      const startupInFlight = existsSync(writerLockPath) || existsSync(options.daemonJsonPath);
      if (Date.now() >= pollDeadline || (!startupInFlight && Date.now() + 200 >= pollDeadline)) {
        break;
      }
      await sleep(150);
    } while (Date.now() < pollDeadline);
  }

  const runningBeforeStop =
    (authenticatedPid ? isProcessAlive(authenticatedPid) : false) ||
    existsSync(options.daemonJsonPath);
  if (!runningBeforeStop) {
    return "";
  }

  const stopResult = await runDaemonStopCommand(
    options.daemonBinary,
    options.dbPath,
    options.env,
    options.output
  );
  const gone = await waitForDaemonGone(
    authenticatedPid,
    options.daemonJsonPath,
    DAEMON_EXIT_WAIT_MS
  );
  if (!gone && authenticatedPid && isProcessAlive(authenticatedPid)) {
    await forceKillPid(authenticatedPid);
  }

  if (!options.expectCleanStop) {
    return "";
  }
  if (stopResult.timedOut) {
    return `nodetool-daemon stop timed out after ${DAEMON_STOP_TIMEOUT_MS}ms`;
  }
  if (stopResult.spawnError) {
    return `nodetool-daemon stop failed to spawn: ${stopResult.spawnError.message}`;
  }
  if (stopResult.exit.code !== 0) {
    return `nodetool-daemon stop exited with code ${stopResult.exit.code} (signal ${stopResult.exit.signal}): ${stopResult.text.slice(0, 500)}`;
  }
  if (!gone) {
    return `nodetool-daemon (pid=${authenticatedPid ?? "unknown"}) did not stop cleanly within ${DAEMON_EXIT_WAIT_MS}ms`;
  }
  return "";
}

async function verifyDaemonRunning(
  daemonBinary: string,
  daemonJsonPath: string,
  dbPath: string,
  env: NodeJS.ProcessEnv
): Promise<number> {
  const record = readDaemonRecord(daemonJsonPath);
  if (!record) {
    throw new Error(
      `packaged driver: daemon.json was not created at ${daemonJsonPath} — server did not boot through nodetool-daemon`
    );
  }
  const pid = Number(record["pid"]);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(
      `packaged driver: daemon.json at ${daemonJsonPath} has invalid pid: ${JSON.stringify(record["pid"])}`
    );
  }
  const reportedDb = record["database"];
  if (
    typeof reportedDb !== "string" ||
    canonicalPathForComparison(reportedDb) !== canonicalPathForComparison(dbPath)
  ) {
    throw new Error(
      `packaged driver: daemon.json reports database ${JSON.stringify(reportedDb)}, expected ${dbPath}`
    );
  }
  const status = await queryDaemonStatus(daemonBinary, dbPath, env);
  if (!status.ok || status.pid !== pid) {
    throw new Error(
      `packaged driver: nodetool-daemon status did not verify daemon.json pid ${pid}: ${status.ok ? `live daemon pid is ${status.pid}` : status.detail}`
    );
  }
  if (
    typeof record["instanceId"] === "string" &&
    record["instanceId"].length > 0 &&
    status.instanceId &&
    status.instanceId !== record["instanceId"]
  ) {
    throw new Error(
      `packaged driver: nodetool-daemon status instanceId ${status.instanceId} does not match daemon.json ${record["instanceId"]}`
    );
  }
  if (!isProcessAlive(status.pid)) {
    throw new Error(
      `packaged driver: nodetool-daemon PID ${status.pid} from ${daemonJsonPath} is not running`
    );
  }
  return status.pid;
}

async function bootServer(
  bundleDir: string,
  nodeBinary: string,
  healthTimeoutMs: number,
  daemonBinary: string | null
): Promise<BootedServer> {
  const restoreModuleLayout = await withPackagedModuleLayout(bundleDir);
  const port = await freePort();
  const dataDir = await mkdtemp(join(tmpdir(), "nodetool-reliability-packaged-"));
  const dbDir = join(dataDir, "nodetool");
  const dbPath = join(dbDir, "nodetool.sqlite3");
  const daemonJsonPath = join(dbDir, "daemon.json");
  const output: string[] = [];
  const childEnv = buildPackagedServerEnv(port, dataDir, daemonBinary);

  const child = spawn(nodeBinary, ["server.mjs"], {
    cwd: bundleDir,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout?.on("data", (buf: Buffer) => output.push(buf.toString()));
  child.stderr?.on("data", (buf: Buffer) => output.push(buf.toString()));

  let exited = false;
  child.on("error", (error: Error) => {
    output.push(`\n--- server.mjs spawn error: ${error.message}\n`);
    exited = true;
  });
  child.on("exit", () => {
    exited = true;
  });

  const deadline = Date.now() + healthTimeoutMs;
  let healthy = false;
  while (Date.now() < deadline && !exited && !healthy) {
    await sleep(500);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      healthy = res.ok;
    } catch {
      // Not up yet.
    }
  }

  if (!healthy) {
    if (!exited) {
      child.kill("SIGKILL");
      await new Promise<void>((resolvePromise) => {
        child.once("exit", () => resolvePromise());
      });
    }
    if (daemonBinary) {
      await stopAndVerifyDaemon({
        daemonBinary,
        daemonPid: null,
        dbDir,
        dbPath,
        daemonJsonPath,
        env: childEnv,
        output,
        expectCleanStop: false
      });
    }
    await restoreModuleLayout();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      () => {}
    );
    throw new Error(
      `packaged driver: server.mjs never answered /health within ${healthTimeoutMs}ms\n` +
        `--- server output ---\n${output.join("").trimEnd() || "(no output)"}`
    );
  }

  let daemonPid: number | null = null;
  if (daemonBinary) {
    try {
      daemonPid = await verifyDaemonRunning(daemonBinary, daemonJsonPath, dbPath, childEnv);
    } catch (error) {
      await teardownServer(
        {
          child,
          port,
          output,
          restoreModuleLayout,
          dataDir,
          dbDir,
          dbPath,
          daemonJsonPath,
          daemonBinary,
          daemonPid: null,
          childEnv
        },
        false
      );
      throw error;
    }
  }

  return {
    child,
    port,
    output,
    restoreModuleLayout,
    dataDir,
    dbDir,
    dbPath,
    daemonJsonPath,
    daemonBinary,
    daemonPid,
    childEnv
  };
}

async function teardownServer(server: BootedServer, expectCleanStop = true): Promise<string> {
  if (server.child.exitCode === null && server.child.signalCode === null) {
    server.child.kill("SIGTERM");
    const hardKill = setTimeout(() => server.child.kill("SIGKILL"), 10_000);
    await new Promise<void>((resolvePromise) => {
      server.child.once("exit", () => resolvePromise());
    });
    clearTimeout(hardKill);
  }
  let daemonStopError = "";
  if (server.daemonBinary) {
    daemonStopError = await stopAndVerifyDaemon({
      daemonBinary: server.daemonBinary,
      daemonPid: server.daemonPid,
      dbDir: server.dbDir,
      dbPath: server.dbPath,
      daemonJsonPath: server.daemonJsonPath,
      env: server.childEnv,
      output: server.output,
      expectCleanStop
    });
  }
  await server.restoreModuleLayout();
  await rm(server.dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {}
  );
  return daemonStopError;
}

function requireJobId(jobId: string | null, journeyName: string, action: string): string {
  if (!jobId) {
    throw new Error(
      `journey "${journeyName}": "${action}" interaction fired before a job_id was observed`
    );
  }
  return jobId;
}

export interface PackagedDriverOptions {
  /** Staged bundle dir; defaults to `<repoRoot>/electron/backend-bundle`. */
  bundleDir?: string;
  /** Node binary to boot `server.mjs` with; defaults to the bundle's own
   * staged `runtime/node` when present, else the current interpreter. */
  nodeBinary?: string;
  /** Explicit `nodetool-daemon(.exe)` binary path. When omitted, auto-detects
   * sibling `../daemon/nodetool-daemon(.exe)` unless `noDaemon` is true. */
  daemonBinary?: string;
  /** Disable auto-detection of sibling `../daemon/nodetool-daemon(.exe)`. */
  noDaemon?: boolean;
  /** How long to wait for `/health` before giving up, ms. */
  healthTimeoutMs?: number;
}

export class PackagedDriver implements RunDriver {
  readonly name = "packaged";

  constructor(private readonly options: PackagedDriverOptions = {}) {}

  /** True when a bundle is staged at the configured (or default) location. */
  isStaged(): boolean {
    const bundleDir = this.options.bundleDir ?? join(findRepoRoot(), "electron", "backend-bundle");
    return existsSync(join(bundleDir, "server.mjs"));
  }

  async run(journey: Journey): Promise<RunRecord> {
    const bundleDir = this.options.bundleDir ?? join(findRepoRoot(), "electron", "backend-bundle");
    if (!existsSync(join(bundleDir, "server.mjs"))) {
      throw new Error(
        `packaged driver: no staged bundle at ${bundleDir} — run ` +
          `stageBackendBundle() or 'npm run prepare-backend --workspace=electron' first`
      );
    }
    const daemonBinary = resolvePackagedDaemonBinary(bundleDir, {
      daemonBinary: this.options.daemonBinary,
      noDaemon: this.options.noDaemon
    });
    const nodeBinary = resolveNodeBinary(bundleDir, this.options.nodeBinary);
    const server = await bootServer(
      bundleDir,
      nodeBinary,
      this.options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS,
      daemonBinary
    );

    const frames: RunFrame[] = [];
    let seq = 0;
    const waiter = new AnchorWaiter();
    let jobId: string | null = null;
    let terminalStatus: string | null = null;
    let terminalError: string | null = null;
    const seenJobUpdateStatuses = new Set<string>();
    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolvePromise) => {
      resolveTerminal = resolvePromise;
    });

    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);

    ws.on("message", (data: Buffer, isBinary: boolean) => {
      const raw = (
        isBinary ? unpackWebSocketMessage(data) : JSON.parse(data.toString("utf8"))
      ) as Record<string, unknown>;
      // The packaged server is a relay, exactly like `ws-server.ts`'s surface:
      // it boots the real `server.mjs`, whose Fastify plugin announces the
      // connection and whose `WebSocketClientSession` backfills run identity
      // onto frames the kernel oracle emits bare. Both are cancelled here so
      // the packaged stream is comparable to the oracle frame-for-frame.
      if (isConnectionControlMessage(raw)) return;
      const message = stripRelayOnlyFields(raw);
      waiter.notify(message);
      if (typeof message["job_id"] === "string") {
        jobId = message["job_id"] as string;
      }
      if (typeof message["type"] !== "string") return;

      if (message["type"] === "job_update") {
        const status = String(message["status"]);
        if (seenJobUpdateStatuses.has(status)) return;
        seenJobUpdateStatuses.add(status);
        if (TERMINAL_JOB_STATUSES.has(status)) {
          terminalStatus = status;
          terminalError =
            typeof message["error"] === "string" ? (message["error"] as string) : null;
          frames.push(makeFrame(seq++, "packaged", "server_to_client", message));
          resolveTerminal();
          return;
        }
      }
      frames.push(makeFrame(seq++, "packaged", "server_to_client", message));
    });

    let primaryError: unknown = null;
    let daemonStopError = "";
    try {
      await new Promise<void>((resolvePromise, reject) => {
        ws.once("open", () => resolvePromise());
        ws.once("error", reject);
      });

      const send = (command: string, data: Record<string, unknown>): void => {
        const envelope = { command, data };
        frames.push(makeFrame(seq++, "packaged", "client_to_server", envelope));
        ws.send(packWebSocketMessage(envelope));
      };

      const interactions: JourneyInteraction[] =
        journey.interactions.length > 0 ? journey.interactions : [{ action: "run" }];

      for (const interaction of interactions) {
        if (interaction.at) {
          await waiter.wait(interaction.at);
        }
        switch (interaction.action) {
          case "run":
            send("run_job", {
              graph: journey.workflow,
              workflow_id: journey.manifest.name,
              params: journey.manifest.params,
              execution_options: { persistence: "session" }
            });
            break;
          case "cancel":
            send("cancel_job", {
              job_id: requireJobId(jobId, journey.manifest.name, "cancel")
            });
            break;
          case "stream_input":
            if (!interaction.nodeId) {
              throw new Error(
                `journey "${journey.manifest.name}": "stream_input" interaction needs nodeId`
              );
            }
            send("stream_input", {
              job_id: requireJobId(jobId, journey.manifest.name, "stream_input"),
              input: interaction.nodeId,
              value: interaction.value
            });
            break;
          case "end_input_stream":
            if (!interaction.nodeId) {
              throw new Error(
                `journey "${journey.manifest.name}": "end_input_stream" interaction needs nodeId`
              );
            }
            send("end_input_stream", {
              job_id: requireJobId(jobId, journey.manifest.name, "end_input_stream"),
              input: interaction.nodeId
            });
            break;
          case "reconnect":
            throw new Error(
              `journey "${journey.manifest.name}": packaged driver does not support ` +
                `the "reconnect" interaction`
            );
        }
      }

      const timeoutMs = journey.manifest.timeoutMs + 30_000;
      await Promise.race([
        terminalPromise,
        sleep(timeoutMs).then(() => {
          throw new Error(
            `journey "${journey.manifest.name}": packaged driver timed out after ${timeoutMs}ms ` +
              `waiting for a terminal job_update`
          );
        })
      ]);
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      ws.close();
      daemonStopError = await teardownServer(server, primaryError === null);
    }

    if (daemonStopError) {
      throw new Error(
        `packaged driver: ${daemonStopError}\n` +
          `--- server output ---\n${server.output.join("").trimEnd() || "(no output)"}`
      );
    }

    return {
      journeyId: journey.manifest.name,
      surface: this.name,
      jobId,
      workflowId: journey.manifest.name,
      startedAt: frames.length > 0 ? frames[0].ts : null,
      finishedAt: frames.length > 0 ? frames[frames.length - 1].ts : null,
      durationMs: null,
      status: terminalStatus ?? "unknown",
      error: terminalError,
      params: journey.manifest.params,
      frames
    };
  }
}
