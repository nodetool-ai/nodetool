#!/usr/bin/env node
/**
 * Bidirectional live co-editing interop test between the Node API/WS backend
 * (`packages/websocket/dist/server.js`) and headless native Qt
 * `nodetool-timeline`, both connected to a single `nodetool-daemon` over one
 * isolated `NODETOOL_DATA_DIR`.
 *
 * Direction 1 (Node backend -> native Qt `nodetool-timeline`):
 *   Launch headless `nodetool-timeline` with `--save --wait-before-save` so it
 *   loads the base revision through `nodetool-daemon` and holds it open. Update
 *   the timeline via Node tRPC `timeline.update`. Release `nodetool-timeline`
 *   and assert it detects the live conflict from `nodetool-daemon` (exit 3,
 *   `conflict: true`, `currentUpdatedAt === nodeUpdatedAt`) without restarting
 *   and without overwriting the Node edit.
 *
 * Direction 2 (native Qt `nodetool-timeline` -> Node backend WS):
 *   Apply an edit in headless `nodetool-timeline` via `--save`. Assert the
 *   Node backend WebSocket client on `/ws` receives a `resource_change` frame
 *   with the new `updated_at` and Qt `writer_instance`, and reading back
 *   `timeline.get` returns the exact Qt edit.
 *
 * Usage:
 *   node scripts/daemon-web-native-interop.mjs \
 *     --daemon <nodetool-daemon> \
 *     --timeline <nodetool-timeline> \
 *     [--backend <server-entry>] \
 *     [--timeout-ms 90000]
 */

import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { unpack } from "msgpackr";

const execFileAsync = promisify(execFile);

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BACKEND_ENTRY = path.join(ROOT_DIR, "packages", "websocket", "dist", "server.js");
const DEFAULT_TIMEOUT_MS = 90_000;
const DAEMON_STATUS_TIMEOUT_MS = 5_000;
const DAEMON_STOP_TIMEOUT_MS = 15_000;
const DAEMON_EXIT_WAIT_MS = 10_000;
const DAEMON_FAILED_BOOT_POLL_MS = 3_000;
const CHILD_KILL_TIMEOUT_MS = 10_000;
const HEX_INSTANCE_RE = /^[0-9a-f]{32}$/;

const WRITER_LOCK_ERROR_RE =
  /writer_locked|server_owns_folder|serverownsfolder|writer\.lock[^\n]*(?:held|busy|lost|error|fail|refus|timeout)|(?:failed|cannot|unable)[^\n]*writer\.lock/i;

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainObject(value) {
  if (!isRecord(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isExecutableFile(filePath, platform = process.platform) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    fs.accessSync(filePath, platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function hasRequiredDaemonModules(binaryPath, platform = process.platform) {
  const exeDir = path.dirname(binaryPath);
  const candidateDirs = [path.join(exeDir, "modules")];
  if (platform === "darwin") {
    candidateDirs.push(path.join(path.dirname(exeDir), "Resources", "modules"));
  }
  return candidateDirs.some(
    (dir) =>
      fs.existsSync(path.join(dir, "descriptors.json")) &&
      fs.existsSync(path.join(dir, "migrate.bin"))
  );
}

/**
 * Parse CLI arguments for the interop runner.
 */
export function parseArgs(argv) {
  const opts = {
    daemonPath: "",
    timelinePath: "",
    backendPath: DEFAULT_BACKEND_ENTRY,
    timeoutMs: DEFAULT_TIMEOUT_MS
  };
  const rest = argv.slice(2);
  const takeValue = (flag, index) => {
    const value = rest[index + 1];
    if (index + 1 >= rest.length || !value || value.startsWith("--")) {
      throw new Error(`${flag} requires a value`);
    }
    return value;
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--daemon") {
      opts.daemonPath = path.resolve(takeValue("--daemon", i));
      i += 1;
    } else if (arg === "--timeline") {
      opts.timelinePath = path.resolve(takeValue("--timeline", i));
      i += 1;
    } else if (arg === "--backend") {
      opts.backendPath = path.resolve(takeValue("--backend", i));
      i += 1;
    } else if (arg === "--timeout-ms") {
      const raw = takeValue("--timeout-ms", i);
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`--timeout-ms must be a positive number of ms, got: ${raw}`);
      }
      opts.timeoutMs = parsed;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.daemonPath) {
    throw new Error("--daemon is required");
  }
  if (!opts.timelinePath) {
    throw new Error("--timeline is required");
  }
  return opts;
}

/**
 * Parse one stdout line from headless `nodetool-timeline` as a JSON object.
 * Non-JSON lines, blank lines, arrays, and primitives return null.
 */
export function parseJsonLine(line) {
  if (typeof line !== "string") {
    return null;
  }
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Extract every complete newline-terminated JSON object line from stdout text.
 */
export function extractJsonLines(text) {
  if (typeof text !== "string" || text.length === 0) {
    return [];
  }
  const out = [];
  let start = 0;
  for (let end = text.indexOf("\n"); end !== -1; start = end + 1, end = text.indexOf("\n", start)) {
    const parsed = parseJsonLine(text.slice(start, end));
    if (parsed !== null) {
      out.push(parsed);
    }
  }
  return out;
}

/**
 * Decode a `/ws` frame encoded as binary MsgPack or UTF-8 JSON text.
 */
export function decodeWsFrame(raw) {
  try {
    if (typeof raw === "string") {
      const parsed = JSON.parse(raw);
      return isRecord(parsed) ? parsed : null;
    }
    let bytes = null;
    if (raw instanceof ArrayBuffer) {
      bytes = new Uint8Array(raw);
    } else if (ArrayBuffer.isView(raw)) {
      bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    }
    if (!bytes) {
      return null;
    }
    const unpacked = unpack(bytes);
    return isPlainObject(unpacked) ? unpacked : null;
  } catch {
    return null;
  }
}

/**
 * Match a backend WebSocket `resource_change` frame against timeline expectations.
 */
export function matchesTimelineResourceChange(
  frame,
  { timelineId, expectedUpdatedAt, expectedWriterInstance, expectedEvent = "updated" } = {}
) {
  if (!isRecord(frame) || frame.type !== "resource_change") {
    return false;
  }
  if (frame.resource_type !== "timelinesequence" && frame.resource_type !== "timeline") {
    return false;
  }
  if (expectedEvent !== undefined && frame.event !== expectedEvent) {
    return false;
  }
  const resource = isRecord(frame.resource) ? frame.resource : null;
  if (!resource || resource.id !== timelineId) {
    return false;
  }
  if (expectedUpdatedAt !== undefined && resource.updated_at !== expectedUpdatedAt) {
    return false;
  }
  if (expectedWriterInstance !== undefined && frame.writer_instance !== expectedWriterInstance) {
    return false;
  }
  return true;
}

/**
 * Return true when captured process output contains a `writer.lock` failure.
 */
export function hasWriterLockError(text) {
  return typeof text === "string" && WRITER_LOCK_ERROR_RE.test(text);
}

/**
 * Build a minimal offline-safe timeline document with a single text clip `c1`.
 */
export function createTestTimelineDocument(clipName = "Initial") {
  return {
    tracks: [
      { id: "v1", name: "V1", type: "video", index: 0, visible: true, locked: false }
    ],
    clips: [
      {
        id: "c1",
        trackId: "v1",
        name: clipName,
        startMs: 0,
        durationMs: 2000,
        inPointMs: 0,
        mediaType: "text",
        sourceType: "generated",
        status: "generated",
        locked: false,
        versions: []
      }
    ],
    markers: []
  };
}

/**
 * Build isolated environment variables for launching the Node API/WS backend in
 * single-user daemon mode against `dataDir`.
 */
export function buildIsolatedServerEnv({ port, dataDir, daemonBinary, baseEnv = process.env }) {
  const env = { ...baseEnv };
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
    "NODETOOL_DATA_DIR",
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
    XDG_CONFIG_HOME: path.join(dataDir, "config"),
    XDG_CACHE_HOME: path.join(dataDir, "cache"),
    APPDATA: dataDir,
    LOCALAPPDATA: dataDir,
    ASSET_FOLDER: path.join(dataDir, "assets"),
    PROJECTS_DIR: path.join(dataDir, "projects"),
    NODETOOL_TRUST_LOCALHOST: "true",
    NODETOOL_DAEMON: "1",
    NODETOOL_DAEMON_PATH: daemonBinary,
    NODETOOL_DAEMON_TEST_KEY_STORE: "none",
    SECRETS_MASTER_KEY: randomBytes(32).toString("base64"),
    NODETOOL_LOG_LEVEL: baseEnv.NODETOOL_LOG_LEVEL ?? "info"
  });
  return env;
}

/**
 * Build environment variables for launching headless `nodetool-timeline`
 * against the same `nodetool-daemon` instance.
 */
export function buildTimelineEnv({ cacheDir, daemonBinary, userId = "1", baseEnv = process.env }) {
  const env = { ...baseEnv };
  for (const key of [
    "NODETOOL_WRITE_MODULE_DIR",
    "NODETOOL_READ_MODULE_DIR",
    "NODETOOL_DATA_DIR",
    "NODETOOL_LOCAL_DATASTORE",
    "NODETOOL_SERVER_URL",
    "NODETOOL_API_TOKEN",
    "NODETOOL_TIMELINE_EXPECT_INSTANCE"
  ]) {
    delete env[key];
  }
  Object.assign(env, {
    QT_QPA_PLATFORM: "offscreen",
    NODETOOL_DAEMON: "1",
    NODETOOL_DAEMON_PATH: daemonBinary,
    NODETOOL_DAEMON_TEST_KEY_STORE: "none",
    NODETOOL_TIMELINE_CACHE_DIR: cacheDir,
    NODETOOL_LOCAL_USER_ID: userId
  });
  return env;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function remainingTimeoutMs(deadline, label = "operation") {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new Error(`Timed out during ${label}`);
  }
  return remaining;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function canonicalPathForComparison(filePath) {
  const abs = path.resolve(filePath);
  const tail = [];
  let cursor = abs;
  while (true) {
    try {
      const real = fs.realpathSync.native(cursor);
      const joined = tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
      return process.platform === "win32" ? joined.toLowerCase() : joined;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return process.platform === "win32" ? abs.toLowerCase() : abs;
      }
      tail.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

function readDaemonRecord(daemonJsonPath) {
  if (!fs.existsSync(daemonJsonPath)) {
    return null;
  }
  const parsed = JSON.parse(fs.readFileSync(daemonJsonPath, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`daemon.json at ${daemonJsonPath} is not a JSON object`);
  }
  return parsed;
}

async function runSimpleCommand(binary, args, env, timeoutMs) {
  const controller = new AbortController();
  const child = spawn(binary, args, {
    env,
    signal: controller.signal,
    killSignal: "SIGKILL",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const stdoutChunks = [];
  const stderrChunks = [];
  child.stdout.on("data", (chunk) => stdoutChunks.push(chunk.toString()));
  child.stderr.on("data", (chunk) => stderrChunks.push(chunk.toString()));
  let spawnError = null;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const exit = await new Promise((resolve) => {
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  return {
    exit,
    spawnError,
    timedOut,
    stdout: stdoutChunks.join("").trim(),
    stderr: stderrChunks.join("").trim()
  };
}

export async function queryDaemonStatus(daemonBinary, dbPath, env) {
  const res = await runSimpleCommand(
    daemonBinary,
    ["status", "--database", dbPath],
    env,
    DAEMON_STATUS_TIMEOUT_MS
  );
  if (res.timedOut || res.spawnError || res.exit.code !== 0 || !res.stdout) {
    return {
      ok: false,
      pid: null,
      instanceId: null,
      database: null,
      detail: res.timedOut
        ? `status timed out after ${DAEMON_STATUS_TIMEOUT_MS}ms`
        : res.spawnError
          ? res.spawnError.message
          : res.stderr || `exit code ${res.exit.code}`
    };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const pid = Number(parsed?.pid);
    const database = typeof parsed?.database === "string" ? parsed.database : "";
    const instanceId = typeof parsed?.instanceId === "string" ? parsed.instanceId : "";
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
        detail: `unexpected status payload: ${res.stdout.slice(0, 300)}`
      };
    }
    return { ok: true, pid, instanceId, database, detail: "" };
  } catch (error) {
    return {
      ok: false,
      pid: null,
      instanceId: null,
      database: null,
      detail: `invalid status JSON: ${error.message}`
    };
  }
}

async function waitForDaemonGone(daemonPid, daemonJsonPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pidAlive = daemonPid ? isProcessAlive(daemonPid) : false;
    if (!pidAlive && !fs.existsSync(daemonJsonPath)) {
      return true;
    }
    await sleep(100);
  }
  const pidAlive = daemonPid ? isProcessAlive(daemonPid) : false;
  return !pidAlive && !fs.existsSync(daemonJsonPath);
}

async function forceKillPid(pid) {
  if (!pid || !isProcessAlive(pid)) {
    return;
  }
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

async function stopAndVerifyDaemon({
  daemonBinary,
  daemonPid,
  dbDir,
  dbPath,
  daemonJsonPath,
  env,
  expectRunning
}) {
  let authenticatedPid = daemonPid;
  if (!authenticatedPid && fs.existsSync(dbDir)) {
    const pollDeadline = Date.now() + (expectRunning ? 0 : DAEMON_FAILED_BOOT_POLL_MS);
    do {
      const status = await queryDaemonStatus(daemonBinary, dbPath, env);
      if (status.ok && status.pid) {
        authenticatedPid = status.pid;
        break;
      }
      const writerLockPath = path.join(dbDir, "writer.lock");
      const startupInFlight = fs.existsSync(writerLockPath) || fs.existsSync(daemonJsonPath);
      if (Date.now() >= pollDeadline || (!startupInFlight && Date.now() + 200 >= pollDeadline)) {
        break;
      }
      await sleep(150);
    } while (Date.now() < pollDeadline);
  }

  const runningBeforeStop =
    (authenticatedPid ? isProcessAlive(authenticatedPid) : false) || fs.existsSync(daemonJsonPath);
  if (!runningBeforeStop) {
    return "";
  }

  const stopRes = await runSimpleCommand(
    daemonBinary,
    ["stop", "--database", dbPath],
    env,
    DAEMON_STOP_TIMEOUT_MS
  );
  const gone = await waitForDaemonGone(authenticatedPid, daemonJsonPath, DAEMON_EXIT_WAIT_MS);
  if (!gone && authenticatedPid && isProcessAlive(authenticatedPid)) {
    await forceKillPid(authenticatedPid);
  }
  if (!expectRunning) {
    return "";
  }
  if (stopRes.timedOut) {
    return `nodetool-daemon stop timed out after ${DAEMON_STOP_TIMEOUT_MS}ms`;
  }
  if (stopRes.spawnError) {
    return `nodetool-daemon stop failed to spawn: ${stopRes.spawnError.message}`;
  }
  if (stopRes.exit.code !== 0) {
    return `nodetool-daemon stop exited with code ${stopRes.exit.code} (signal ${stopRes.exit.signal}): ${stopRes.stderr || stopRes.stdout}`;
  }
  if (!gone) {
    return `nodetool-daemon (pid=${authenticatedPid ?? "unknown"}) did not exit within ${DAEMON_EXIT_WAIT_MS}ms`;
  }
  return "";
}

/**
 * Inspect running processes for orphaned `nodetool-daemon` or
 * `nodetool-timeline` entries referencing `dataDir`.
 */
export async function findOrphanedProcesses(dataDir) {
  if (process.platform === "win32") {
    return [];
  }
  const needles = new Set([path.resolve(dataDir), canonicalPathForComparison(dataDir)]);
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,command="], {
    maxBuffer: 8 * 1024 * 1024
  });
  const orphans = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const spaceIdx = trimmed.search(/\s/);
    if (spaceIdx === -1) {
      continue;
    }
    const pid = Number(trimmed.slice(0, spaceIdx));
    const command = trimmed.slice(spaceIdx).trim();
    if (!Number.isInteger(pid) || pid === process.pid) {
      continue;
    }
    if (!command.includes("nodetool-daemon") && !command.includes("nodetool-timeline")) {
      continue;
    }
    for (const needle of needles) {
      if (command.includes(needle)) {
        orphans.push({ pid, command });
        break;
      }
    }
  }
  return orphans;
}

function spawnTrackedProcess(binary, args, { cwd, env }) {
  const child = spawn(binary, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const stdoutChunks = [];
  const stderrChunks = [];
  const stdoutListeners = new Set();
  let exit = null;
  const exitPromise = new Promise((resolve) => {
    child.once("error", (error) => {
      stderrChunks.push(`spawn error: ${error.message}\n`);
      if (exit === null) {
        exit = { code: null, signal: null, error };
      }
      resolve(exit);
    });
    child.once("close", (code, signal) => {
      exit = { code, signal, error: null };
      resolve(exit);
    });
  });
  child.stdout.on("data", (chunk) => {
    stdoutChunks.push(chunk.toString());
    for (const listener of stdoutListeners) {
      listener();
    }
  });
  child.stderr.on("data", (chunk) => {
    stderrChunks.push(chunk.toString());
  });

  const getStdout = () => stdoutChunks.join("");
  const getStderr = () => stderrChunks.join("");
  const hasExited = () => exit !== null;

  const waitForJsonLine = (predicate, deadline, label) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        stdoutListeners.delete(check);
      };
      const check = () => {
        if (settled) {
          return;
        }
        const match = extractJsonLines(getStdout()).find(predicate);
        if (match) {
          settled = true;
          cleanup();
          resolve(match);
        }
      };
      let timer;
      try {
        const timeoutMs = remainingTimeoutMs(deadline, label);
        timer = setTimeout(() => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(
            new Error(
              `Timed out waiting for ${label}.\n--- stdout ---\n${getStdout().trimEnd()}\n--- stderr ---\n${getStderr().trimEnd()}`
            )
          );
        }, timeoutMs);
      } catch (error) {
        reject(error);
        return;
      }
      stdoutListeners.add(check);
      exitPromise.then((res) => {
        if (settled) {
          return;
        }
        check();
        if (!settled) {
          settled = true;
          cleanup();
          reject(
            new Error(
              `Process exited (code=${res.code}, signal=${res.signal}) before ${label}.\n--- stdout ---\n${getStdout().trimEnd()}\n--- stderr ---\n${getStderr().trimEnd()}`
            )
          );
        }
      });
      check();
    });

  const waitForExit = async (deadline, label) => {
    const timeoutMs = remainingTimeoutMs(deadline, label);
    let timer;
    try {
      return await Promise.race([
        exitPromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `Timed out waiting for ${label} to exit.\n--- stdout ---\n${getStdout().trimEnd()}\n--- stderr ---\n${getStderr().trimEnd()}`
              )
            );
          }, timeoutMs);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  const stop = async () => {
    if (exit !== null) {
      return exit;
    }
    try {
      child.kill("SIGTERM");
    } catch {
      return exitPromise;
    }
    const hardKill = setTimeout(() => {
      if (exit === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already exited.
        }
      }
    }, CHILD_KILL_TIMEOUT_MS);
    try {
      return await exitPromise;
    } finally {
      clearTimeout(hardKill);
    }
  };

  return {
    child,
    getStdout,
    getStderr,
    hasExited,
    waitForJsonLine,
    waitForExit,
    stop
  };
}

async function trpcCall(baseUrl, method, procedure, input, deadline) {
  const timeoutMs = remainingTimeoutMs(deadline, `${method} /trpc/${procedure}`);
  let url = `${baseUrl}/trpc/${procedure}`;
  const init = {
    method,
    headers: {},
    signal: AbortSignal.timeout(timeoutMs)
  };
  if (method === "GET") {
    url += `?input=${encodeURIComponent(JSON.stringify(input))}`;
  } else {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(input);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} /trpc/${procedure} failed with HTTP ${res.status}: ${text.slice(0, 800)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${method} /trpc/${procedure} returned invalid JSON: ${error.message}: ${text.slice(0, 800)}`);
  }
  if (!parsed?.result || !("data" in parsed.result)) {
    throw new Error(`${method} /trpc/${procedure} returned unexpected payload: ${text.slice(0, 800)}`);
  }
  return parsed.result.data;
}

async function connectWsObserver(wsUrl, deadline) {
  const timeoutMs = remainingTimeoutMs(deadline, "WebSocket open");
  const ws = new WebSocket(wsUrl);
  ws.binaryType = "arraybuffer";
  const frames = [];
  const waiters = new Set();

  const onMessage = (event) => {
    const decoded = decodeWsFrame(event.data);
    if (!decoded) {
      return;
    }
    frames.push(decoded);
    for (const waiter of waiters) {
      waiter();
    }
  };
  ws.addEventListener("message", onMessage);

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out connecting WebSocket to ${wsUrl}`));
    }, timeoutMs);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      (err) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket connection failed for ${wsUrl}: ${err?.message ?? "error"}`));
      },
      { once: true }
    );
  });

  const mark = () => frames.length;

  const waitForFrame = (predicate, fromIndex, targetDeadline, label) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        waiters.delete(check);
      };
      const check = () => {
        if (settled) {
          return;
        }
        for (let i = fromIndex; i < frames.length; i += 1) {
          if (predicate(frames[i])) {
            settled = true;
            cleanup();
            resolve(frames[i]);
            return;
          }
        }
      };
      let timer;
      try {
        const remaining = remainingTimeoutMs(targetDeadline, label);
        timer = setTimeout(() => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(
            new Error(
              `Timed out waiting for WebSocket ${label}. Recent frames: ${JSON.stringify(frames.slice(fromIndex).slice(-10))}`
            )
          );
        }, remaining);
      } catch (error) {
        reject(error);
        return;
      }
      waiters.add(check);
      check();
    });

  const close = async () => {
    ws.removeEventListener("message", onMessage);
    if (ws.readyState === WebSocket.CLOSED) {
      return;
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2_000);
      ws.addEventListener(
        "close",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      try {
        ws.close();
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  };

  return { frames, mark, waitForFrame, close };
}

async function waitForBackendHealth(baseUrl, backend, deadline) {
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (backend.hasExited()) {
      throw new Error(
        `Backend exited before /health became ready.\n--- stdout ---\n${backend.getStdout().trimEnd()}\n--- stderr ---\n${backend.getStderr().trimEnd()}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(Math.min(5_000, remainingTimeoutMs(deadline, "GET /health")))
      });
      const text = await res.text();
      if (res.ok) {
        const payload = JSON.parse(text);
        if (payload?.services?.database === "ok") {
          return payload;
        }
        lastError = `database=${payload?.services?.database ?? "unknown"}`;
      } else {
        lastError = `HTTP ${res.status}: ${text.slice(0, 200)}`;
      }
    } catch (error) {
      lastError = error.message;
    }
    await sleep(300);
  }
  throw new Error(
    `Backend never reported /health database=ok (${lastError}).\n--- stdout ---\n${backend.getStdout().trimEnd()}\n--- stderr ---\n${backend.getStderr().trimEnd()}`
  );
}

async function readJsonReport(reportPath, label) {
  const raw = await fsp.readFile(reportPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!isRecord(parsed)) {
    throw new Error(`${label} report at ${reportPath} is not a JSON object`);
  }
  return parsed;
}

const TIMELINE_DOCUMENT_KEYS = [
  "workingColorSpaceVersion",
  "dropFrame",
  "tracks",
  "trackFolders",
  "clips",
  "markers",
  "storyboardMaterializations",
  "transcript",
  "scriptEnabled",
  "tempo",
  "master",
  "music",
  "setup",
  "templateId",
  "source",
  "mediaTracks",
  "camera2d"
];

export function extractTimelineDocument(timeline) {
  const source = isRecord(timeline?.document) ? timeline.document : timeline;
  const doc = {};
  for (const key of TIMELINE_DOCUMENT_KEYS) {
    if (isRecord(source) && source[key] !== undefined) {
      doc[key] = source[key];
    }
  }
  if (!Array.isArray(doc.tracks)) {
    doc.tracks = [];
  }
  if (!Array.isArray(doc.clips)) {
    doc.clips = [];
  }
  if (!Array.isArray(doc.markers)) {
    doc.markers = [];
  }
  return doc;
}

function getClipName(timeline, clipId) {
  const clips = extractTimelineDocument(timeline).clips;
  const clip = clips.find((entry) => isRecord(entry) && entry.id === clipId);
  return typeof clip?.name === "string" ? clip.name : null;
}

function withClipName(timelineOrDoc, clipId, name) {
  const document = extractTimelineDocument(timelineOrDoc);
  let updated = false;
  const nextClips = document.clips.map((clip) => {
    if (isRecord(clip) && clip.id === clipId) {
      updated = true;
      return { ...clip, name };
    }
    return clip;
  });
  if (!updated) {
    throw new Error(`Clip ${clipId} was not found in timeline document`);
  }
  return { ...document, clips: nextClips };
}

/**
 * Start the Node API/WS backend and headless `nodetool-timeline` against one
 * shared `nodetool-daemon` and verify bidirectional co-editing.
 */
export async function runInterop({
  daemonPath,
  timelinePath,
  backendPath = DEFAULT_BACKEND_ENTRY,
  timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  const resolvedDaemon = path.resolve(daemonPath);
  const resolvedTimeline = path.resolve(timelinePath);
  const resolvedBackend = path.resolve(backendPath);

  if (!isExecutableFile(resolvedDaemon)) {
    throw new Error(`--daemon binary is missing or not executable: ${resolvedDaemon}`);
  }
  if (!hasRequiredDaemonModules(resolvedDaemon)) {
    throw new Error(
      `--daemon binary is missing modules/descriptors.json or modules/migrate.bin beside ${resolvedDaemon}`
    );
  }
  if (!isExecutableFile(resolvedTimeline)) {
    throw new Error(`--timeline binary is missing or not executable: ${resolvedTimeline}`);
  }
  if (!fs.existsSync(resolvedBackend)) {
    throw new Error(`--backend entry does not exist: ${resolvedBackend}`);
  }

  const deadline = Date.now() + timeoutMs;
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "nodetool-interop-"));
  const dbDir = path.join(dataDir, "nodetool");
  const dbPath = path.join(dbDir, "nodetool.sqlite3");
  const daemonJsonPath = path.join(dbDir, "daemon.json");
  const cacheDir = path.join(dataDir, "timeline-cache");
  const scratchDir = path.join(dataDir, "scratch");
  await fsp.mkdir(cacheDir, { recursive: true });
  await fsp.mkdir(scratchDir, { recursive: true });

  const serverEnv = buildIsolatedServerEnv({ port, dataDir, daemonBinary: resolvedDaemon });
  const timelineEnv = buildTimelineEnv({ cacheDir, daemonBinary: resolvedDaemon });

  let backend = null;
  let wsObserver = null;
  const timelineChildren = [];
  let daemonPid = null;
  let healthy = false;
  let testError = null;
  let summary = null;
  const logs = [];

  try {
    backend = spawnTrackedProcess(process.execPath, [resolvedBackend], {
      cwd: path.dirname(resolvedBackend),
      env: serverEnv
    });
    await waitForBackendHealth(baseUrl, backend, deadline);
    healthy = true;

    const record = readDaemonRecord(daemonJsonPath);
    if (!record) {
      throw new Error(`daemon.json was not created at ${daemonJsonPath}`);
    }
    const status = await queryDaemonStatus(resolvedDaemon, dbPath, serverEnv);
    if (!status.ok || status.pid !== Number(record.pid)) {
      throw new Error(
        `nodetool-daemon status did not verify daemon.json pid ${record.pid}: ${status.ok ? `live pid=${status.pid}` : status.detail}`
      );
    }
    daemonPid = status.pid;

    wsObserver = await connectWsObserver(wsUrl, deadline);

    const project = await trpcCall(
      baseUrl,
      "POST",
      "projects.create",
      { name: "interop-project" },
      deadline
    );
    const created = await trpcCall(
      baseUrl,
      "POST",
      "timeline.create",
      {
        name: "Interop timeline",
        projectId: project.id,
        fps: 30,
        width: 1920,
        height: 1080,
        document: createTestTimelineDocument("Initial")
      },
      deadline
    );
    const timelineId = created.id;
    const baseUpdatedAt = created.updatedAt;
    if (typeof timelineId !== "string" || !timelineId || typeof baseUpdatedAt !== "string" || !baseUpdatedAt) {
      throw new Error(`timeline.create returned unexpected payload: ${JSON.stringify(created).slice(0, 400)}`);
    }

    // Direction 1: Node/Electron backend -> Native Qt nodetool-timeline.
    const goFile1 = path.join(scratchDir, "dir1.go");
    const reportPath1 = path.join(scratchDir, "dir1.report.json");
    const qt1 = spawnTrackedProcess(
      resolvedTimeline,
      [
        "--data-dir",
        dbDir,
        "--timeline",
        timelineId,
        "--save",
        "--set-clip-field",
        'c1:name="from Qt stale"',
        "--wait-before-save",
        goFile1,
        "--save-report",
        reportPath1
      ],
      { cwd: scratchDir, env: timelineEnv }
    );
    timelineChildren.push(qt1);

    const loaded1 = await qt1.waitForJsonLine(
      (line) => typeof line.loaded === "string",
      deadline,
      "nodetool-timeline Direction 1 load"
    );
    if (loaded1.loaded !== baseUpdatedAt) {
      throw new Error(`Direction 1: expected loaded revision ${baseUpdatedAt}, got ${JSON.stringify(loaded1)}`);
    }
    if (!HEX_INSTANCE_RE.test(String(loaded1.instance ?? ""))) {
      throw new Error(`Direction 1: expected 32-hex editing instance, got ${JSON.stringify(loaded1)}`);
    }

    const beforeNodeEdit = await trpcCall(baseUrl, "GET", "timeline.get", { id: timelineId }, deadline);
    const nodeUpdate = await trpcCall(
      baseUrl,
      "POST",
      "timeline.update",
      {
        id: timelineId,
        baseUpdatedAt,
        document: withClipName(beforeNodeEdit, "c1", "from Node")
      },
      deadline
    );
    const nodeUpdatedAt = nodeUpdate.updatedAt;
    if (typeof nodeUpdatedAt !== "string" || !nodeUpdatedAt || nodeUpdatedAt === baseUpdatedAt) {
      throw new Error(`Direction 1: timeline.update did not advance revision: ${JSON.stringify(nodeUpdate).slice(0, 400)}`);
    }

    await fsp.writeFile(goFile1, "go");
    const qt1Exit = await qt1.waitForExit(deadline, "nodetool-timeline Direction 1");
    const report1 = await readJsonReport(reportPath1, "Direction 1");
    if (qt1Exit.code !== 3) {
      throw new Error(
        `Direction 1: expected nodetool-timeline exit 3 (conflict), got code=${qt1Exit.code} signal=${qt1Exit.signal} report=${JSON.stringify(report1)}`
      );
    }
    if (report1.ok !== false || report1.conflict !== true || report1.daemon !== true) {
      throw new Error(`Direction 1: unexpected conflict report: ${JSON.stringify(report1)}`);
    }
    if (report1.currentUpdatedAt !== nodeUpdatedAt) {
      throw new Error(
        `Direction 1: nodetool-timeline saw currentUpdatedAt=${JSON.stringify(report1.currentUpdatedAt)}, expected Node revision ${nodeUpdatedAt}`
      );
    }

    const afterDir1 = await trpcCall(baseUrl, "GET", "timeline.get", { id: timelineId }, deadline);
    const dir1ClipName = getClipName(afterDir1, "c1");
    if (afterDir1.updatedAt !== nodeUpdatedAt || dir1ClipName !== "from Node") {
      throw new Error(
        `Direction 1: stale Qt write corrupted state (updatedAt=${afterDir1.updatedAt}, c1.name=${JSON.stringify(dir1ClipName)})`
      );
    }

    // Direction 2: Native Qt nodetool-timeline -> Node/Electron backend WS.
    const wsMark = wsObserver.mark();
    const reportPath2 = path.join(scratchDir, "dir2.report.json");
    const qt2 = spawnTrackedProcess(
      resolvedTimeline,
      [
        "--data-dir",
        dbDir,
        "--timeline",
        timelineId,
        "--save",
        "--set-clip-field",
        'c1:name="from Qt"',
        "--save-report",
        reportPath2
      ],
      { cwd: scratchDir, env: timelineEnv }
    );
    timelineChildren.push(qt2);

    const qt2Exit = await qt2.waitForExit(deadline, "nodetool-timeline Direction 2");
    const report2 = await readJsonReport(reportPath2, "Direction 2");
    if (qt2Exit.code !== 0 || report2.ok !== true || report2.daemon !== true) {
      throw new Error(
        `Direction 2: expected nodetool-timeline exit 0 and ok=true, got code=${qt2Exit.code} signal=${qt2Exit.signal} report=${JSON.stringify(report2)} stderr=${qt2.getStderr()}`
      );
    }
    const qtUpdatedAt = report2.updatedAt;
    const qtInstance = report2.instance;
    if (typeof qtUpdatedAt !== "string" || !qtUpdatedAt || qtUpdatedAt === nodeUpdatedAt) {
      throw new Error(`Direction 2: nodetool-timeline did not advance revision: ${JSON.stringify(report2)}`);
    }
    if (!HEX_INSTANCE_RE.test(String(qtInstance ?? ""))) {
      throw new Error(`Direction 2: expected 32-hex editing instance, got ${JSON.stringify(report2)}`);
    }

    const wsFrame = await wsObserver.waitForFrame(
      (frame) =>
        matchesTimelineResourceChange(frame, {
          timelineId,
          expectedUpdatedAt: qtUpdatedAt,
          expectedWriterInstance: qtInstance,
          expectedEvent: "updated"
        }),
      wsMark,
      deadline,
      "resource_change for Qt edit"
    );

    const afterDir2 = await trpcCall(baseUrl, "GET", "timeline.get", { id: timelineId }, deadline);
    const dir2ClipName = getClipName(afterDir2, "c1");
    if (afterDir2.updatedAt !== qtUpdatedAt || dir2ClipName !== "from Qt") {
      throw new Error(
        `Direction 2: Node backend read mismatch (updatedAt=${afterDir2.updatedAt}, expected=${qtUpdatedAt}, c1.name=${JSON.stringify(dir2ClipName)})`
      );
    }

    summary = {
      daemonPid,
      port,
      timelineId,
      baseUpdatedAt,
      nodeUpdatedAt,
      qtUpdatedAt,
      qtInstance,
      wsEvent: wsFrame.event
    };
  } catch (error) {
    testError = error;
  } finally {
    if (wsObserver) {
      await wsObserver.close();
    }
    for (const qt of timelineChildren) {
      await qt.stop();
      logs.push(qt.getStdout(), qt.getStderr());
    }
    if (backend) {
      await backend.stop();
      logs.push(backend.getStdout(), backend.getStderr());
    }

    let stopError = "";
    try {
      stopError = await stopAndVerifyDaemon({
        daemonBinary: resolvedDaemon,
        daemonPid,
        dbDir,
        dbPath,
        daemonJsonPath,
        env: serverEnv,
        expectRunning: healthy && !testError
      });
    } catch (error) {
      stopError = error.message;
    }

    let orphanError = "";
    try {
      const orphans = await findOrphanedProcesses(dataDir);
      if (orphans.length > 0) {
        for (const orphan of orphans) {
          await forceKillPid(orphan.pid);
        }
        orphanError = `Found orphaned processes for ${dataDir}: ${JSON.stringify(orphans)}`;
      }
    } catch (error) {
      orphanError = `Failed checking orphaned processes: ${error.message}`;
    }

    await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

    const combinedLogs = logs.join("\n");
    const lockError = hasWriterLockError(combinedLogs)
      ? "Detected writer.lock error in backend or nodetool-timeline logs"
      : "";

    const teardownErrors = [stopError, orphanError, lockError].filter(Boolean);
    if (!testError && teardownErrors.length > 0) {
      testError = new Error(teardownErrors.join("; "));
    } else if (testError && teardownErrors.length > 0) {
      testError = new Error(`${testError.message} (teardown: ${teardownErrors.join("; ")})`);
    }
  }

  if (testError) {
    throw testError;
  }
  return summary;
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  let opts;
  try {
    opts = parseArgs(process.argv);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  try {
    const result = await runInterop(opts);
    console.log(
      `OK: daemon-web-native interop passed (daemonPid=${result.daemonPid}, timeline=${result.timelineId}, base=${result.baseUpdatedAt}, node=${result.nodeUpdatedAt}, qt=${result.qtUpdatedAt})`
    );
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  }
}
