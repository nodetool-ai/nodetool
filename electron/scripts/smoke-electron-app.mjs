#!/usr/bin/env node
/**
 * Real-binary launch smoke test for an unpacked Electron desktop app bundle.
 *
 * Unlike `scripts/smoke-backend-bundle.mjs` (which spawns `server.mjs` directly),
 * this launches the actual Electron executable built by `electron-builder --dir`
 * with an isolated temp data directory and no `NODETOOL_DAEMON_PATH` override so
 * Electron's own main process must discover and spawn `resources/daemon/nodetool-daemon`.
 *
 * Steps:
 *   1. Manifest check via `verifyElectronNativeManifest` (fail fast).
 *   2. Launch the real Electron binary with `NODETOOL_ELECTRON_SMOKE=1`.
 *   3. Poll `/health` (`database: "ok"`), verify `daemon.json` + live daemon
 *      status, and round-trip a tRPC `projects.create` -> `get` -> `delete`.
 *   4. Shut Electron down gracefully, verify zero remaining daemon client
 *      connections, stop the idle daemon cleanly, and assert zero orphaned
 *      `nodetool-daemon`, `nodetool-scheduler`, `vst-host`, or `account-helper`
 *      processes referencing the temp data directory remain.
 *
 * Usage:
 *   node electron/scripts/smoke-electron-app.mjs <unpackedAppDir>
 *     [--require-realtime] [--require-graph-runner]
 *     [--timeout-ms 90000] [--skip-launch]
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyElectronNativeManifest } from "./native-binary-manifest.mjs";

const DEFAULT_TIMEOUT_MS = 90_000;
const ELECTRON_STOP_TIMEOUT_MS = 15_000;
const ELECTRON_FORCE_STOP_TIMEOUT_MS = 5_000;
const DAEMON_STATUS_TIMEOUT_MS = 5_000;
const DAEMON_STOP_TIMEOUT_MS = 15_000;
const DAEMON_EXIT_WAIT_MS = 10_000;
const POLL_INTERVAL_MS = 250;

const WATCHED_PROCESS_NAMES = [
  "nodetool-daemon",
  "nodetool-scheduler",
  "nodetool-vst-host",
  "nodetoolvsthost",
  "vst-host",
  "nodetool-account-helper",
  "account-helper",
];

const INHERITED_ENV_TO_CLEAR = [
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
  "USERS_FILE",
];

/** Parse CLI arguments for `smoke-electron-app.mjs`. */
export function parseSmokeArgs(argv) {
  const opts = {
    unpackedAppDir: null,
    requireRealtime: false,
    requireGraphRunner: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    skipLaunch: false,
  };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--require-realtime") {
      opts.requireRealtime = true;
    } else if (arg === "--require-graph-runner") {
      opts.requireGraphRunner = true;
    } else if (arg === "--skip-launch") {
      opts.skipLaunch = true;
    } else if (arg === "--timeout-ms") {
      if (i + 1 >= rest.length) {
        throw new Error("--timeout-ms requires a positive integer value");
      }
      const parsed = Number(rest[++i]);
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(`--timeout-ms must be a positive integer, got: ${rest[i]}`);
      }
      opts.timeoutMs = parsed;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown argument: ${arg}`);
    } else if (opts.unpackedAppDir === null) {
      opts.unpackedAppDir = path.resolve(arg);
    } else {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
  }
  if (!opts.unpackedAppDir) {
    throw new Error("Missing required <unpackedAppDir> positional argument");
  }
  return opts;
}

/**
 * Resolve OS-specific paths inside an `electron-builder --dir` unpacked app.
 * On macOS accepts either `.../mac-arm64` (containing `Nodetool.app`) or
 * `.../mac-arm64/Nodetool.app` directly.
 */
export function resolveUnpackedLayout(
  unpackedAppDir,
  platform = process.platform,
  { exists = fs.existsSync } = {}
) {
  const pathLib = platform === "win32" ? path.win32 : path.posix;
  const normalizedInput = unpackedAppDir;

  if (platform === "darwin") {
    const isAppBundle = normalizedInput.endsWith(".app");
    const appDir = isAppBundle
      ? normalizedInput
      : pathLib.join(normalizedInput, "Nodetool.app");
    return {
      platform,
      appDir,
      resourcesDir: pathLib.join(appDir, "Contents", "Resources"),
      executablePath: pathLib.join(appDir, "Contents", "MacOS", "Nodetool"),
      daemonBinary: pathLib.join(
        appDir,
        "Contents",
        "Resources",
        "daemon",
        "nodetool-daemon"
      ),
    };
  }

  if (platform === "win32") {
    return {
      platform,
      appDir: normalizedInput,
      resourcesDir: pathLib.join(normalizedInput, "resources"),
      executablePath: pathLib.join(normalizedInput, "Nodetool.exe"),
      daemonBinary: pathLib.join(
        normalizedInput,
        "resources",
        "daemon",
        "nodetool-daemon.exe"
      ),
    };
  }

  const candidates = [
    pathLib.join(normalizedInput, "nodetool"),
    pathLib.join(normalizedInput, "nodetool-electron"),
    pathLib.join(normalizedInput, "Nodetool"),
  ];
  const executablePath = candidates.find((candidate) => exists(candidate)) ?? candidates[0];
  return {
    platform,
    appDir: normalizedInput,
    resourcesDir: pathLib.join(normalizedInput, "resources"),
    executablePath,
    daemonBinary: pathLib.join(
      normalizedInput,
      "resources",
      "daemon",
      "nodetool-daemon"
    ),
  };
}

/** Build launch argv for the Electron executable. */
export function buildElectronLaunchArgs(
  dataDir,
  { platform = process.platform, env = process.env } = {}
) {
  const args = [`--user-data-dir=${path.join(dataDir, "electron-user-data")}`];
  const isCi = env.CI === "true" || env.CI === "1";
  if (platform === "linux" && isCi) {
    args.push("--no-sandbox", "--disable-gpu");
  }
  return args;
}

/** Build isolated environment for launching the Electron app in smoke mode. */
export function buildElectronSmokeEnv({
  dataDir,
  port,
  baseEnv = process.env,
  platform = process.platform,
}) {
  const env = { ...baseEnv };
  for (const key of INHERITED_ENV_TO_CLEAR) {
    delete env[key];
  }
  const pathLib = platform === "win32" ? path.win32 : path.posix;
  Object.assign(env, {
    CI: baseEnv.CI ?? "true",
    NODETOOL_ELECTRON_SMOKE: "1",
    NODETOOL_PORT: String(port),
    NODETOOL_DATA_DIR: dataDir,
    HOME: dataDir,
    USERPROFILE: dataDir,
    XDG_DATA_HOME: dataDir,
    XDG_CONFIG_HOME: pathLib.join(dataDir, "config"),
    XDG_CACHE_HOME: pathLib.join(dataDir, "cache"),
    APPDATA: dataDir,
    LOCALAPPDATA: dataDir,
    DB_PATH: pathLib.join(dataDir, "nodetool", "nodetool.sqlite3"),
    ASSET_FOLDER: pathLib.join(dataDir, "assets"),
    VECTORSTORE_DB_PATH: pathLib.join(dataDir, "nodetool", "vectorstore.db"),
    PROJECTS_DIR: pathLib.join(dataDir, "projects"),
    NODETOOL_TRUST_LOCALHOST: "true",
    NODETOOL_DAEMON_TEST_KEY_STORE: "none",
    SECRETS_MASTER_KEY: randomBytes(32).toString("base64"),
  });
  return env;
}

function normalizeForMatch(value, platform) {
  return platform === "win32"
    ? value.replaceAll("/", "\\").toLowerCase()
    : value;
}

function detectWatchedBinaryName(commandLine, processName = "") {
  const haystack = `${processName} ${commandLine}`.toLowerCase();
  for (const name of WATCHED_PROCESS_NAMES) {
    if (haystack.includes(name)) {
      return name;
    }
  }
  return null;
}

/**
 * Parse `ps -axo pid=,command=` (POSIX) or `Get-CimInstance Win32_Process ... |
 * ConvertTo-Json -Compress` (Windows) output and return watched helper/daemon
 * processes whose command line references any path in `dataDirs`.
 */
export function findOrphanedProcesses(
  output,
  dataDirs,
  platform = process.platform
) {
  const rawDirs = Array.isArray(dataDirs) ? dataDirs : [dataDirs];
  const needles = rawDirs
    .filter((dir) => typeof dir === "string" && dir.length > 0)
    .map((dir) => normalizeForMatch(dir, platform));
  if (needles.length === 0 || !output || !output.trim()) {
    return [];
  }

  const referencesDataDir = (command) => {
    const normalized = normalizeForMatch(command, platform);
    return needles.some((needle) => normalized.includes(needle));
  };

  const orphans = [];

  if (platform === "win32") {
    let parsed;
    try {
      parsed = JSON.parse(output.trim());
    } catch {
      parsed = null;
    }
    if (parsed !== null) {
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const pid = Number(row.ProcessId);
        const command = typeof row.CommandLine === "string" ? row.CommandLine : "";
        const procName = typeof row.Name === "string" ? row.Name : "";
        if (!Number.isInteger(pid) || pid <= 0 || !command) continue;
        const matched = detectWatchedBinaryName(command, procName);
        if (matched && referencesDataDir(command)) {
          orphans.push({ pid, name: matched, command });
        }
      }
      return orphans;
    }
  }

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2];
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const matched = detectWatchedBinaryName(command);
    if (matched && referencesDataDir(command)) {
      orphans.push({ pid, name: matched, command });
    }
  }

  return orphans;
}

function listProcessesOutput(platform = process.platform) {
  if (platform === "win32") {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true }
    );
    if (result.error) throw result.error;
    return result.stdout ?? "";
  }
  const result = spawnSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result.stdout ?? "";
}

function canonicalPath(filePath) {
  const abs = path.resolve(filePath);
  try {
    return process.platform === "win32"
      ? fs.realpathSync.native(abs).toLowerCase()
      : fs.realpathSync.native(abs);
  } catch {
    return process.platform === "win32" ? abs.toLowerCase() : abs;
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function formatManifestEntry(entry) {
  if (typeof entry === "string") {
    return entry;
  }
  return entry?.relativePath ?? entry?.id ?? String(entry);
}

function formatManifestFailure(result, resourcesDir) {
  const lines = [`Electron native manifest verification failed for ${resourcesDir}:`];
  if (result.missing?.length) {
    lines.push(`  missing: ${result.missing.map(formatManifestEntry).join(", ")}`);
  }
  if (result.nonExecutable?.length) {
    lines.push(`  nonExecutable: ${result.nonExecutable.map(formatManifestEntry).join(", ")}`);
  }
  if (result.errors?.length) {
    for (const err of result.errors) {
      lines.push(`  error: ${err}`);
    }
  }
  return lines.join("\n");
}

function runDaemonCommand(daemonBinary, args, env, timeoutMs) {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const child = spawn(daemonBinary, args, {
      env,
      signal: controller.signal,
      killSignal: "SIGKILL",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk.toString()));
    child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
    let spawnError = null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    child.once("error", (err) => {
      spawnError = err;
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        spawnError,
        timedOut,
        stdout: stdout.join("").trim(),
        stderr: stderr.join("").trim(),
      });
    });
  });
}

async function queryDaemonStatus(daemonBinary, dbPath, env) {
  const res = await runDaemonCommand(
    daemonBinary,
    ["status", "--database", dbPath],
    env,
    DAEMON_STATUS_TIMEOUT_MS
  );
  if (res.timedOut || res.spawnError || res.code !== 0 || !res.stdout) {
    return {
      ok: false,
      noDaemon: res.stderr.includes("(no_daemon)"),
      pid: null,
      database: null,
      connections: [],
      detail: res.timedOut
        ? `timed out after ${DAEMON_STATUS_TIMEOUT_MS}ms`
        : res.spawnError
          ? res.spawnError.message
          : res.stderr || `exit ${res.code}`,
    };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const pid = Number(parsed?.pid);
    const database = typeof parsed?.database === "string" ? parsed.database : "";
    const connections = Array.isArray(parsed?.connections) ? parsed.connections : [];
    return {
      ok: Number.isInteger(pid) && pid > 0 && Boolean(database),
      noDaemon: false,
      pid,
      database,
      connections,
      detail: "",
    };
  } catch (err) {
    return {
      ok: false,
      noDaemon: false,
      pid: null,
      database: null,
      connections: [],
      detail: `invalid JSON: ${err.message}`,
    };
  }
}

export async function waitForHealthOk({
  port,
  deadline,
  fetchImpl,
  hasExited,
  getOutput,
}) {
  const url = `http://127.0.0.1:${port}/health`;
  let lastError = "no response yet";
  while (Date.now() < deadline) {
    const exitInfo = hasExited();
    if (exitInfo) {
      throw new Error(
        `Electron exited before /health became ready (code=${exitInfo.code}, signal=${exitInfo.signal})\n${getOutput()}`
      );
    }
    try {
      const remaining = Math.max(1_000, Math.min(3_000, deadline - Date.now()));
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(remaining) });
      const text = await res.text();
      if (res.ok) {
        const payload = JSON.parse(text);
        const databaseStatus = payload?.services?.database ?? payload?.database;
        if (databaseStatus === "ok") {
          return payload;
        }
        lastError = `HTTP ${res.status}, database=${JSON.stringify(databaseStatus)}`;
      } else {
        lastError = `HTTP ${res.status}: ${text.slice(0, 200)}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Timed out waiting for ${url} to report database="ok" (last error: ${lastError})\n${getOutput()}`
  );
}

async function runProjectCrudRoundTrip({ port, deadline, fetchImpl }) {
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) {
      throw new Error("Timed out during tRPC CRUD round-trip");
    }
    return ms;
  };
  const projectName = "electron-smoke";

  const createRes = await fetchImpl(`http://127.0.0.1:${port}/trpc/projects.create`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: projectName }),
    signal: AbortSignal.timeout(remaining()),
  });
  const createText = await createRes.text();
  if (!createRes.ok) {
    throw new Error(`POST /trpc/projects.create failed (HTTP ${createRes.status}): ${createText.slice(0, 400)}`);
  }
  const created = JSON.parse(createText)?.result?.data;
  if (!created?.id || created.name !== projectName) {
    throw new Error(`Unexpected projects.create payload: ${createText.slice(0, 400)}`);
  }

  const getUrl = `http://127.0.0.1:${port}/trpc/projects.get?input=${encodeURIComponent(
    JSON.stringify({ id: created.id })
  )}`;
  const getRes = await fetchImpl(getUrl, {
    signal: AbortSignal.timeout(remaining()),
  });
  const getText = await getRes.text();
  if (!getRes.ok) {
    throw new Error(`GET /trpc/projects.get failed (HTTP ${getRes.status}): ${getText.slice(0, 400)}`);
  }
  const fetched = JSON.parse(getText)?.result?.data;
  if (!fetched?.project || fetched.project.id !== created.id || fetched.project.name !== projectName) {
    throw new Error(`projects.get did not return created project ${created.id}: ${getText.slice(0, 400)}`);
  }

  const deleteRes = await fetchImpl(`http://127.0.0.1:${port}/trpc/projects.delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: created.id }),
    signal: AbortSignal.timeout(remaining()),
  });
  const deleteText = await deleteRes.text();
  if (!deleteRes.ok) {
    throw new Error(`POST /trpc/projects.delete failed (HTTP ${deleteRes.status}): ${deleteText.slice(0, 400)}`);
  }
  const deleted = JSON.parse(deleteText)?.result?.data;
  if (!deleted?.ok) {
    throw new Error(`projects.delete did not confirm ok: ${deleteText.slice(0, 400)}`);
  }

  return created.id;
}

async function waitForExit(getExit, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getExit() !== null) return true;
    await sleep(100);
  }
  return getExit() !== null;
}

async function terminateElectron(child, getExit, platform) {
  if (!child || !child.pid || getExit() !== null) {
    return { forced: false };
  }
  if (platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T"], {
      stdio: "ignore",
      windowsHide: true,
    });
    if (await waitForExit(getExit, ELECTRON_STOP_TIMEOUT_MS)) {
      return { forced: false };
    }
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    await waitForExit(getExit, ELECTRON_FORCE_STOP_TIMEOUT_MS);
    return { forced: true };
  }

  try {
    child.kill("SIGTERM");
  } catch {
    return { forced: false };
  }
  if (await waitForExit(getExit, ELECTRON_STOP_TIMEOUT_MS)) {
    return { forced: false };
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited.
  }
  await waitForExit(getExit, ELECTRON_FORCE_STOP_TIMEOUT_MS);
  return { forced: true };
}

function forceKillOrphans(orphans, platform) {
  for (const orphan of orphans) {
    if (platform === "win32") {
      spawnSync("taskkill", ["/PID", String(orphan.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      try {
        process.kill(orphan.pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }
}

/**
 * Execute the full real-binary Electron smoke test.
 */
export async function runElectronSmoke(options, deps = {}) {
  const {
    unpackedAppDir,
    requireRealtime = false,
    requireGraphRunner = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    skipLaunch = false,
    platform = process.platform,
    baseEnv = process.env,
  } = options;

  const verifyManifest = deps.verifyManifest ?? verifyElectronNativeManifest;
  const exists = deps.exists ?? fs.existsSync;
  const spawnImpl = deps.spawnImpl ?? spawn;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const listProcesses = deps.listProcesses ?? (() => listProcessesOutput(platform));

  const layout = resolveUnpackedLayout(unpackedAppDir, platform, { exists });

  // Step 1: Manifest check (fail fast).
  const manifest = await verifyManifest(layout.resourcesDir, {
    platform,
    requireRealtime,
    requireGraphRunner,
  });
  if (!manifest.ok) {
    throw new Error(formatManifestFailure(manifest, layout.resourcesDir));
  }

  if (skipLaunch) {
    return {
      ok: true,
      skippedLaunch: true,
      layout,
      manifest,
    };
  }

  if (!exists(layout.executablePath)) {
    throw new Error(`Electron executable not found: ${layout.executablePath}`);
  }
  if (platform !== "win32") {
    fs.accessSync(layout.executablePath, fs.constants.X_OK);
  }

  // Step 2: Isolated data dir, free port, launch actual Electron binary.
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "nodetool-electron-smoke-"));
  const realDataDir = canonicalPath(dataDir);
  const dbDir = path.join(dataDir, "nodetool");
  const dbPath = path.join(dbDir, "nodetool.sqlite3");
  const daemonJsonPath = path.join(dbDir, "daemon.json");
  const port = await allocateFreePort();
  const launchArgs = buildElectronLaunchArgs(dataDir, { platform, env: baseEnv });
  const env = buildElectronSmokeEnv({ dataDir, port, baseEnv, platform });
  const deadline = Date.now() + timeoutMs;

  const output = [];
  const capture = (chunk) => {
    output.push(chunk.toString());
    if (output.length > 400) {
      output.splice(0, output.length - 400);
    }
  };
  const getOutput = () => output.join("").trimEnd() || "(no output)";

  let child = null;
  let exitInfo = null;
  let primaryError = null;
  let daemonPid = null;
  let projectId = null;

  try {
    child = spawnImpl(layout.executablePath, launchArgs, {
      cwd: layout.appDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    child.once("error", (err) => {
      capture(`\n[spawn error] ${err.message}\n`);
      if (exitInfo === null) {
        exitInfo = { code: null, signal: null };
      }
    });
    child.once("close", (code, signal) => {
      exitInfo = { code, signal };
    });

    // Step 3: Live verification.
    const health = await waitForHealthOk({
      port,
      deadline,
      fetchImpl,
      hasExited: () => exitInfo,
      getOutput,
    });

    if (!fs.existsSync(daemonJsonPath)) {
      throw new Error(
        `daemon.json was not created at ${daemonJsonPath} — Electron did not spawn the bundled nodetool-daemon.\n${getOutput()}`
      );
    }
    const daemonRecord = JSON.parse(fs.readFileSync(daemonJsonPath, "utf8"));
    daemonPid = Number(daemonRecord?.pid);
    if (!Number.isInteger(daemonPid) || daemonPid <= 0) {
      throw new Error(
        `daemon.json at ${daemonJsonPath} has invalid pid: ${JSON.stringify(daemonRecord?.pid)}`
      );
    }
    if (
      typeof daemonRecord.database !== "string" ||
      canonicalPath(daemonRecord.database) !== canonicalPath(dbPath)
    ) {
      throw new Error(
        `daemon.json database mismatch: expected ${dbPath}, got ${JSON.stringify(daemonRecord.database)}`
      );
    }
    if (!isProcessAlive(daemonPid)) {
      throw new Error(`nodetool-daemon PID ${daemonPid} from ${daemonJsonPath} is not running`);
    }

    const liveStatus = await queryDaemonStatus(layout.daemonBinary, dbPath, env);
    if (!liveStatus.ok || liveStatus.pid !== daemonPid) {
      throw new Error(
        `nodetool-daemon status did not verify daemon.json pid ${daemonPid}: ${
          liveStatus.ok ? `live pid ${liveStatus.pid}` : liveStatus.detail
        }`
      );
    }

    projectId = await runProjectCrudRoundTrip({ port, deadline, fetchImpl });

    return {
      ok: true,
      skippedLaunch: false,
      layout,
      manifest,
      health,
      daemonPid,
      projectId,
      port,
    };
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    const teardownErrors = [];

    // Step 4: Zero-orphan teardown check.
    try {
      await terminateElectron(child, () => exitInfo, platform);
    } catch (err) {
      teardownErrors.push(`Failed to terminate Electron: ${err.message}`);
    }

    if (fs.existsSync(daemonJsonPath) && fs.existsSync(layout.daemonBinary)) {
      const postExitStatus = await queryDaemonStatus(layout.daemonBinary, dbPath, env);
      if (postExitStatus.ok) {
        const remainingClients = postExitStatus.connections
          .map((conn) => (typeof conn?.app === "string" ? conn.app : ""))
          .filter((app) => app && app !== "nodetool-daemon-cli");
        if (remainingClients.length > 0) {
          teardownErrors.push(
            `Daemon still had active client connection(s) after Electron exited: ${remainingClients.join(", ")}`
          );
        }
        const stopRes = await runDaemonCommand(
          layout.daemonBinary,
          ["stop", "--database", dbPath],
          env,
          DAEMON_STOP_TIMEOUT_MS
        );
        if (stopRes.timedOut || stopRes.spawnError || stopRes.code !== 0) {
          teardownErrors.push(
            `nodetool-daemon stop failed: ${
              stopRes.timedOut
                ? "timed out"
                : stopRes.spawnError
                  ? stopRes.spawnError.message
                  : stopRes.stderr || `exit ${stopRes.code}`
            }`
          );
        }
        const goneDeadline = Date.now() + DAEMON_EXIT_WAIT_MS;
        while (Date.now() < goneDeadline) {
          if (!fs.existsSync(daemonJsonPath) && !isProcessAlive(postExitStatus.pid)) {
            break;
          }
          await sleep(100);
        }
      }
    }

    try {
      const psOut = listProcesses();
      const orphans = findOrphanedProcesses(psOut, [dataDir, realDataDir], platform);
      if (orphans.length > 0) {
        forceKillOrphans(orphans, platform);
        const summary = orphans
          .map((o) => `pid=${o.pid} name=${o.name} cmd=${o.command.slice(0, 200)}`)
          .join("; ");
        teardownErrors.push(
          `Found ${orphans.length} orphaned process(es) referencing ${dataDir}: ${summary}`
        );
      }
    } catch (err) {
      teardownErrors.push(`Failed to inspect process table for orphans: ${err.message}`);
    }

    try {
      await fsp.rm(dataDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    } catch (err) {
      teardownErrors.push(`Failed to clean up temp data dir ${dataDir}: ${err.message}`);
    }

    if (teardownErrors.length > 0) {
      const msg = teardownErrors.join("\n");
      if (primaryError) {
        console.error(`Teardown errors after primary failure:\n${msg}`);
      } else {
        throw new Error(`Electron smoke teardown failed:\n${msg}`);
      }
    }
  }
}

async function main() {
  const opts = parseSmokeArgs(process.argv);
  const result = await runElectronSmoke(opts);
  if (result.skippedLaunch) {
    console.log(
      `Electron native manifest verified (${result.manifest.checked.length} entries, launch skipped): ${result.layout.resourcesDir}`
    );
    return;
  }
  console.log(
    `Electron smoke passed: port=${result.port}, daemonPid=${result.daemonPid}, projectId=${result.projectId}, checked=${result.manifest.checked.length}`
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
