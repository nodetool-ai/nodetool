#!/usr/bin/env node
/**
 * Boot smoke test for the staged backend bundle (backend-bundle/).
 *
 * verify-backend-bundle.mjs checks the layout: are the files where the
 * packaged server expects them. This checks the thing that actually matters —
 * that server.mjs runs. The two miss different failures. A sharp/@img major
 * skew shipped in v0.7.1-nightly.20260728.713 killed the backend on import
 * (`format.jp2.output` of undefined) with a layout that looked perfectly fine,
 * and the release smoke-launch didn't catch it either: it spawns the Electron
 * main process, which survives its backend child dying.
 *
 * The bundle is booted the way the packaged app boots it — externals resolved
 * from a real node_modules (electron-builder's afterPack promotes the staged
 * _modules to that name), against a throwaway data dir, on a free port — then
 * polled on /health.
 *
 * Two kinds of bundle can be passed, and the interpreter follows the bundle:
 *
 *   - The *staged* bundle (electron/backend-bundle), before packaging. No
 *     bundled Node yet, so it runs on the current interpreter. This is what
 *     the Quality Gate checks.
 *   - The *packed* backend (…/resources/backend), after electron-builder. It
 *     ships its own Node at runtime/node — the binary the app actually
 *     launches the backend with (electron/src/server.ts) and the one afterPack
 *     rebuilds better-sqlite3 against. Booting it with anything else is a
 *     NODE_MODULE_VERSION mismatch: electron-builder's npmRebuild leaves the
 *     workspace's native modules on Electron's ABI, which is neither the
 *     runner's Node nor the bundled one.
 *
 * Usage: node scripts/smoke-backend-bundle.mjs [bundleDir] [--timeout <ms>]
 *                                              [--node <path>]
 *                                              [--daemon <path> | --no-daemon]
 *        Defaults: electron/backend-bundle, 120000 ms, bundled Node when
 *        present and the current interpreter otherwise, sibling
 *        `../daemon/nodetool-daemon(.exe)` when present unless `--no-daemon`.
 *        Exits 1 with the captured server output if the backend dies, never
 *        answers /health, fails a probe, or leaves the daemon running.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DAEMON_STOP_TIMEOUT_MS = 15_000;
const DAEMON_STATUS_TIMEOUT_MS = 5_000;
const DAEMON_EXIT_WAIT_MS = 10_000;
const DAEMON_FAILED_BOOT_POLL_MS = 3_000;

export function daemonBinaryName(platform = process.platform) {
  return platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
}

function isExecutableFile(filePath, platform = process.platform) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Verify that `nodetool-daemon` has its required runtime modules beside it:
 * `modules/descriptors.json` and `modules/migrate.bin` (or `../Resources/modules/`
 * for a macOS `Contents/Helpers/` binary), matching `electron/src/daemon.ts`.
 */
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
 * Resolve the `nodetool-daemon` binary to exercise alongside `bundleDir`.
 *
 * - `--no-daemon`: returns null (rejects being combined with `--daemon`).
 * - `--daemon <path>`: requires the file and its `modules/` assets to exist.
 * - Default: auto-detects sibling `../daemon/nodetool-daemon(.exe)` when it is
 *   executable and carries its required `modules/` assets.
 */
export function resolveDaemonBinary(
  bundleDir,
  { daemonPath, noDaemon = false, platform = process.platform } = {}
) {
  if (noDaemon) {
    if (daemonPath) {
      throw new Error("--daemon cannot be combined with --no-daemon");
    }
    return null;
  }
  if (daemonPath) {
    const resolved = path.resolve(daemonPath);
    if (!isExecutableFile(resolved, platform)) {
      throw new Error(`--daemon binary is missing or not executable: ${resolved}`);
    }
    if (!hasRequiredDaemonModules(resolved, platform)) {
      throw new Error(
        `--daemon binary is missing required modules/descriptors.json or modules/migrate.bin beside ${resolved}`
      );
    }
    return resolved;
  }
  const sibling = path.join(
    path.dirname(path.resolve(bundleDir)),
    "daemon",
    daemonBinaryName(platform)
  );
  if (isExecutableFile(sibling, platform) && hasRequiredDaemonModules(sibling, platform)) {
    return sibling;
  }
  return null;
}

export function parseArgs(argv) {
  const opts = {
    bundleDir: path.join(ROOT_DIR, "electron", "backend-bundle"),
    timeoutMs: 120_000,
    noDaemon: false,
  };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--timeout") {
      if (i + 1 >= rest.length) {
        throw new Error("--timeout requires a value");
      }
      opts.timeoutMs = Number(rest[++i]);
      if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
        throw new Error(`--timeout must be a positive number of ms`);
      }
    } else if (rest[i] === "--node") {
      if (i + 1 >= rest.length || !rest[i + 1]) {
        throw new Error("--node requires a path");
      }
      opts.nodePath = path.resolve(rest[++i]);
    } else if (rest[i] === "--daemon") {
      if (i + 1 >= rest.length || !rest[i + 1] || rest[i + 1].startsWith("--")) {
        throw new Error("--daemon requires a path");
      }
      opts.daemonPath = path.resolve(rest[++i]);
    } else if (rest[i] === "--no-daemon") {
      opts.noDaemon = true;
    } else if (rest[i].startsWith("--")) {
      throw new Error(`Unknown argument: ${rest[i]}`);
    } else {
      opts.bundleDir = path.resolve(rest[i]);
    }
  }
  if (opts.daemonPath && opts.noDaemon) {
    throw new Error("--daemon cannot be combined with --no-daemon");
  }
  return opts;
}

/** An OS-assigned free port, so parallel CI legs don't collide on 7777. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Give the staged externals the name Node resolves: electron-builder's
 * afterPack renames _modules to node_modules in the packaged app (the staged
 * name only exists to dodge electron-builder's node_modules exclusion). A
 * symlink won't do — Node resolves through realpath and would escape into the
 * workspace's own node_modules, which is exactly the resolution the packaged
 * app doesn't have. Returns a restore function.
 */
async function withPackagedModuleLayout(bundleDir) {
  const staged = path.join(bundleDir, "_modules");
  const packaged = path.join(bundleDir, "node_modules");
  if (fs.existsSync(packaged)) return async () => {};
  if (!fs.existsSync(staged)) {
    throw new Error(
      `neither _modules/ nor node_modules/ exists in ${bundleDir} — ` +
        `run 'npm run prepare-backend' in electron/ first`
    );
  }
  await fsp.rename(staged, packaged);
  return async () => {
    await fsp.rename(packaged, staged);
  };
}

function toneWav() {
  const sampleRate = 8_000;
  const frames = 800;
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset, value) => {
    for (let i = 0; i < value.length; i += 1) {
      bytes[offset + i] = value.charCodeAt(i);
    }
  };
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.2;
    view.setInt16(44 + i * 2, Math.round(sample * 0x7fff), true);
  }
  return bytes;
}

/** Prove staged Mediabunny loads and demuxes media after relocation. */
async function probeMediabunnyCodecs(bundleDir) {
  const modulesDir = path.join(bundleDir, "node_modules");
  const mediabunny = await import(
    pathToFileURL(
      path.join(modulesDir, "mediabunny", "dist", "modules", "src", "index.js")
    ).href
  );
  const input = new mediabunny.Input({
    source: new mediabunny.BufferSource(toneWav()),
    formats: mediabunny.ALL_FORMATS,
  });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || track.sampleRate !== 8_000 || track.numberOfChannels !== 1) {
      throw new Error("staged Mediabunny failed to read WAV audio track metadata");
    }
  } finally {
    input.dispose();
  }
}

async function probeMediabunnyInChild(bundleDir, timeoutMs, nodeBinary) {
  const controller = new AbortController();
  // Windows keeps loaded native libraries locked until their process exits.
  const child = spawn(nodeBinary, [fileURLToPath(import.meta.url), "--probe-mediabunny", bundleDir], {
    cwd: bundleDir,
    signal: controller.signal,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = [];
  const capture = (chunk) => output.push(chunk.toString());
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  let spawnError;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const exit = await new Promise((resolve) => {
    child.once("error", (error) => { spawnError = error; });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timeout);
  if (!timedOut && !spawnError && exit.code === 0) return;
  const why = timedOut
    ? `timed out after ${timeoutMs}ms`
    : spawnError
      ? spawnError.message
      : `exited (code ${exit.code}, signal ${exit.signal})`;
  throw new Error(
    `staged Mediabunny codec probe failed: ${why}\n` +
      `  node: ${nodeBinary}\n--- codec output ---\n${output.join("").trimEnd() || "(no output)"}`,
    { cause: spawnError }
  );
}

/**
 * The Node the packaged app launches the backend with, when the bundle carries
 * one. Falls back to the current interpreter for a staged (unpacked) bundle.
 */
function resolveNodeBinary(bundleDir, override) {
  if (override) return override;
  const bundled = path.join(
    bundleDir,
    "runtime",
    process.platform === "win32" ? "node.exe" : "node"
  );
  return fs.existsSync(bundled) ? bundled : process.execPath;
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
  if (!fs.existsSync(daemonJsonPath)) return null;
  const raw = fs.readFileSync(daemonJsonPath, "utf8");
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`daemon.json at ${daemonJsonPath} is not a JSON object`);
  }
  return parsed;
}

function buildSmokeServerEnv({ port, dataDir, daemonBinary }) {
  const env = { ...process.env };
  // Clear inherited database, storage, auth, and daemon overrides so the smoke
  // server stays isolated inside the throwaway dataDir.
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
    "USERS_FILE",
  ]) {
    delete env[key];
  }
  Object.assign(env, {
    PORT: String(port),
    // Keep every write inside the throwaway dir: data dir is derived from
    // XDG_DATA_HOME / APPDATA, falling back to HOME / USERPROFILE.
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
    // CI runners have no keychain, and keytar failing aborts DB setup.
    SECRETS_MASTER_KEY: randomBytes(32).toString("base64"),
    NODETOOL_LOG_LEVEL: process.env["NODETOOL_LOG_LEVEL"] ?? "info",
  });
  if (daemonBinary) {
    env.NODETOOL_DAEMON = "1";
    env.NODETOOL_DAEMON_PATH = daemonBinary;
    // Headless CI runners have no unlocked OS keychain.
    env.NODETOOL_DAEMON_TEST_KEY_STORE = "none";
  } else {
    env.NODETOOL_DAEMON = "0";
  }
  return env;
}

/**
 * Query `nodetool-daemon status --database <dbPath>` over its verified IPC
 * endpoint so any PID we verify or signal is authenticated by the live daemon
 * serving `dbPath`, never blindly trusted from `daemon.json`.
 */
async function queryDaemonStatus(daemonBinary, dbPath, env) {
  const controller = new AbortController();
  const child = spawn(daemonBinary, ["status", "--database", dbPath], {
    env,
    signal: controller.signal,
    killSignal: "SIGKILL",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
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
  }, DAEMON_STATUS_TIMEOUT_MS);
  const exit = await new Promise((resolve) => {
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  const stdout = stdoutChunks.join("").trim();
  const stderr = stderrChunks.join("").trim();
  if (timedOut || spawnError || exit.code !== 0 || !stdout) {
    return {
      ok: false,
      pid: null,
      instanceId: null,
      database: null,
      detail: timedOut
        ? `status timed out after ${DAEMON_STATUS_TIMEOUT_MS}ms`
        : spawnError
          ? spawnError.message
          : stderr || `exit code ${exit.code}`,
    };
  }
  try {
    const parsed = JSON.parse(stdout);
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
        detail: `unexpected status payload: ${stdout.slice(0, 300)}`,
      };
    }
    return { ok: true, pid, instanceId, database, detail: "" };
  } catch (error) {
    return {
      ok: false,
      pid: null,
      instanceId: null,
      database: null,
      detail: `invalid status JSON: ${error.message}`,
    };
  }
}

function remainingTimeoutMs(deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new Error("probe deadline exceeded");
  }
  return remaining;
}

/**
 * Verify that `nodetool-daemon` wrote `daemon.json` in `dbDir` for `dbPath`,
 * authenticate its PID via `nodetool-daemon status --database <dbPath>`, and
 * round-trip a project create + get over tRPC within `deadline`.
 */
async function probeDaemonRoundTrip({
  port,
  daemonBinary,
  dbPath,
  daemonJsonPath,
  env,
  deadline,
  output,
}) {
  let record;
  try {
    record = readDaemonRecord(daemonJsonPath);
  } catch (error) {
    return {
      error: `failed to parse ${daemonJsonPath}: ${error.message}`,
      daemonPid: null,
    };
  }
  if (!record) {
    return {
      error: `daemon.json was not created at ${daemonJsonPath} — server did not boot through nodetool-daemon`,
      daemonPid: null,
    };
  }
  const recordPid = Number(record.pid);
  if (!Number.isInteger(recordPid) || recordPid <= 0) {
    return {
      error: `daemon.json at ${daemonJsonPath} has invalid pid: ${JSON.stringify(record.pid)}`,
      daemonPid: null,
    };
  }
  if (
    typeof record.database !== "string" ||
    canonicalPathForComparison(record.database) !== canonicalPathForComparison(dbPath)
  ) {
    return {
      error: `daemon.json reports database ${JSON.stringify(record.database)}, expected ${dbPath}`,
      daemonPid: null,
    };
  }
  const status = await queryDaemonStatus(daemonBinary, dbPath, env);
  if (!status.ok || status.pid !== recordPid) {
    return {
      error: `nodetool-daemon status did not verify daemon.json pid ${recordPid}: ${status.ok ? `live daemon pid is ${status.pid}` : status.detail}`,
      daemonPid: status.ok ? status.pid : null,
    };
  }
  if (
    typeof record.instanceId === "string" &&
    record.instanceId.length > 0 &&
    status.instanceId &&
    status.instanceId !== record.instanceId
  ) {
    return {
      error: `nodetool-daemon status instanceId ${status.instanceId} does not match daemon.json ${record.instanceId}`,
      daemonPid: status.pid,
    };
  }
  const daemonPid = status.pid;
  if (!isProcessAlive(daemonPid)) {
    return {
      error: `nodetool-daemon PID ${daemonPid} from ${daemonJsonPath} is not running`,
      daemonPid,
    };
  }
  output.push(
    `\n--- daemon.json & status verified (pid=${daemonPid}, database=${record.database})\n`
  );

  const projectName = "daemon-smoke";
  const createRes = await fetch(`http://127.0.0.1:${port}/trpc/projects.create`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: projectName }),
    signal: AbortSignal.timeout(remainingTimeoutMs(deadline)),
  });
  const createText = await createRes.text();
  output.push(
    `\n--- POST /trpc/projects.create -> ${createRes.status} ${createText.slice(0, 500)}\n`
  );
  if (!createRes.ok) {
    return {
      error: `POST /trpc/projects.create returned HTTP ${createRes.status}: ${createText.slice(0, 500)}`,
      daemonPid,
    };
  }
  let created;
  try {
    created = JSON.parse(createText)?.result?.data;
  } catch (error) {
    return {
      error: `POST /trpc/projects.create returned invalid JSON: ${error.message}`,
      daemonPid,
    };
  }
  if (!created || typeof created.id !== "string" || !created.id || created.name !== projectName) {
    return {
      error: `POST /trpc/projects.create returned unexpected payload: ${createText.slice(0, 500)}`,
      daemonPid,
    };
  }

  const getUrl = `http://127.0.0.1:${port}/trpc/projects.get?input=${encodeURIComponent(
    JSON.stringify({ id: created.id })
  )}`;
  const getRes = await fetch(getUrl, {
    signal: AbortSignal.timeout(remainingTimeoutMs(deadline)),
  });
  const getText = await getRes.text();
  output.push(
    `\n--- GET /trpc/projects.get -> ${getRes.status} ${getText.slice(0, 500)}\n`
  );
  if (!getRes.ok) {
    return {
      error: `GET /trpc/projects.get returned HTTP ${getRes.status}: ${getText.slice(0, 500)}`,
      daemonPid,
    };
  }
  let fetched;
  try {
    fetched = JSON.parse(getText)?.result?.data;
  } catch (error) {
    return {
      error: `GET /trpc/projects.get returned invalid JSON: ${error.message}`,
      daemonPid,
    };
  }
  if (!fetched?.project || fetched.project.id !== created.id || fetched.project.name !== projectName) {
    return {
      error: `GET /trpc/projects.get did not return created project ${created.id}: ${getText.slice(0, 500)}`,
      daemonPid,
    };
  }
  if (!isProcessAlive(daemonPid)) {
    return {
      error: `nodetool-daemon PID ${daemonPid} exited during the projects round-trip`,
      daemonPid,
    };
  }
  return { error: "", daemonPid };
}

async function runDaemonStopCommand(daemonBinary, dbPath, env, output) {
  const controller = new AbortController();
  const child = spawn(daemonBinary, ["stop", "--database", dbPath], {
    env,
    signal: controller.signal,
    killSignal: "SIGKILL",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stopOut = [];
  const capture = (chunk) => stopOut.push(chunk.toString());
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  let spawnError = null;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DAEMON_STOP_TIMEOUT_MS);
  const exit = await new Promise((resolve) => {
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  const text = stopOut.join("").trim();
  output.push(
    `\n--- nodetool-daemon stop -> code=${exit.code} signal=${exit.signal}${text ? ` ${text.slice(0, 500)}` : ""}\n`
  );
  return { exit, spawnError, timedOut, text };
}

async function waitForDaemonGone(daemonPid, daemonJsonPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pidAlive = daemonPid ? isProcessAlive(daemonPid) : false;
    const recordExists = fs.existsSync(daemonJsonPath);
    if (!pidAlive && !recordExists) return true;
    await sleep(100);
  }
  const pidAlive = daemonPid ? isProcessAlive(daemonPid) : false;
  return !pidAlive && !fs.existsSync(daemonJsonPath);
}

async function forceKillPid(pid) {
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

/**
 * Stop `nodetool-daemon` via `nodetool-daemon stop --database <dbPath>` and
 * verify no orphan process or `daemon.json` remains. Only ever force-kills a
 * PID authenticated by `nodetool-daemon status --database <dbPath>` (never an
 * unverified PID from `daemon.json`). On failed boot, briefly polls when `dbDir`
 * exists so a detached daemon still migrating is discovered and stopped.
 */
async function stopAndVerifyDaemon({
  daemonBinary,
  daemonPid,
  dbDir,
  dbPath,
  daemonJsonPath,
  env,
  output,
  expectRunning,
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

  const stopResult = await runDaemonStopCommand(daemonBinary, dbPath, env, output);
  const gone = await waitForDaemonGone(authenticatedPid, daemonJsonPath, DAEMON_EXIT_WAIT_MS);

  if (!gone && authenticatedPid && isProcessAlive(authenticatedPid)) {
    await forceKillPid(authenticatedPid);
  }

  if (!expectRunning) {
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

async function bootAndProbe(bundleDir, timeoutMs, nodeBinary, { daemonBinary = null } = {}) {
  const port = await freePort();
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "nodetool-smoke-"));
  const dbDir = path.join(dataDir, "nodetool");
  const dbPath = path.join(dbDir, "nodetool.sqlite3");
  const daemonJsonPath = path.join(dbDir, "daemon.json");
  const output = [];
  const childEnv = buildSmokeServerEnv({ port, dataDir, daemonBinary });

  const child = spawn(nodeBinary, ["server.mjs"], {
    cwd: bundleDir,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const capture = (chunk) => output.push(chunk.toString());
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);

  let exit = null;
  let exitedBeforeShutdown = null;
  child.on("error", (error) => {
    output.push(`\n--- server.mjs spawn error: ${error.message}\n`);
    if (exit === null) {
      exit = { code: null, signal: null };
    }
  });
  child.on("close", (code, signal) => {
    exit = { code, signal };
  });

  let healthy = false;
  let lastProbeError = "";
  let packRouteError = "";
  let daemonProbeError = "";
  let daemonStopError = "";
  let daemonPid = null;

  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && exit === null && !healthy) {
      await sleep(500);
      if (Date.now() >= deadline || exit !== null) break;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(Math.min(5_000, Math.max(1_000, deadline - Date.now()))),
        });
        if (res.ok) {
          healthy = true;
          output.push(`\n--- GET /health -> ${res.status} ${await res.text()}\n`);
        } else {
          lastProbeError = `HTTP ${res.status}`;
        }
      } catch (e) {
        lastProbeError = e.message;
      }
    }

    // Routes that load a pack module through importPack must find it inlined
    // in server.mjs: the packaged backend has no pack packages on disk.
    if (healthy) {
      try {
        packRouteError = await probePackRoute(port, deadline, output);
      } catch (e) {
        packRouteError = e.message;
      }
    }

    if (healthy && daemonBinary) {
      try {
        const daemonProbe = await probeDaemonRoundTrip({
          port,
          daemonBinary,
          dbPath,
          daemonJsonPath,
          env: childEnv,
          deadline,
          output,
        });
        daemonProbeError = daemonProbe.error;
        daemonPid = daemonProbe.daemonPid;
      } catch (e) {
        daemonProbeError = e.message;
      }
    }
  } finally {
    exitedBeforeShutdown = exit;
    if (exit === null) {
      child.kill("SIGTERM");
      // Don't let a backend that ignores SIGTERM hang the job.
      const hardKill = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await new Promise((r) => child.once("close", r));
      clearTimeout(hardKill);
    }
    if (daemonBinary) {
      daemonStopError = await stopAndVerifyDaemon({
        daemonBinary,
        daemonPid,
        dbDir,
        dbPath,
        daemonJsonPath,
        env: childEnv,
        output,
        expectRunning: healthy && !daemonProbeError,
      });
    }
    await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  return {
    healthy,
    exit: exitedBeforeShutdown,
    output: output.join(""),
    port,
    lastProbeError,
    packRouteError,
    daemonProbeError,
    daemonStopError,
    daemonVerified: Boolean(daemonBinary && healthy && !daemonProbeError && !daemonStopError),
  };
}

/** POST a ComfyUI workflow to the parser route. Returns "" when it parses. */
async function probePackRoute(port, deadline, output) {
  const workflow = {
    "1": { class_type: "LoadImage", inputs: { image: "in.png" } },
    "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "out" } },
  };
  const res = await fetch(`http://127.0.0.1:${port}/api/comfy/resolve-workflow`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workflow }),
    signal: AbortSignal.timeout(remainingTimeoutMs(deadline)),
  });
  const body = await res.text();
  output.push(`\n--- POST /api/comfy/resolve-workflow -> ${res.status} ${body.slice(0, 500)}\n`);
  return res.ok ? "" : `POST /api/comfy/resolve-workflow returned HTTP ${res.status}: ${body.slice(0, 500)}`;
}

/** Move resolution outside the checkout so ancestor dependencies cannot hide gaps. */
export async function copyBackendBundleForSmoke(bundleDir, temporaryRoot = os.tmpdir()) {
  const isolated = await fsp.mkdtemp(path.join(temporaryRoot, "nodetool-bundle-smoke-"));
  try {
    await fsp.cp(bundleDir, isolated, {
      recursive: true, mode: fs.constants.COPYFILE_FICLONE, verbatimSymlinks: true
    });
    return await fsp.realpath(isolated);
  } catch (error) {
    await fsp.rm(isolated, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Copy a self-contained `daemon/` directory (containing `modules/`) to a temp
 * location so smoking proves relocation and never locks files inside the
 * packed app directory on Windows.
 */
async function copyDaemonBundleForSmoke(daemonBinaryPath, temporaryRoot = os.tmpdir()) {
  const sourceDir = path.dirname(daemonBinaryPath);
  if (!fs.existsSync(path.join(sourceDir, "modules"))) {
    // macOS Contents/Helpers layout loads modules from ../Resources/modules.
    return { isolatedDaemonDir: null, daemonBinary: daemonBinaryPath };
  }
  const isolatedDaemonDir = await fsp.mkdtemp(path.join(temporaryRoot, "nodetool-daemon-smoke-"));
  try {
    await fsp.cp(sourceDir, isolatedDaemonDir, {
      recursive: true,
      mode: fs.constants.COPYFILE_FICLONE,
      verbatimSymlinks: true,
    });
    return {
      isolatedDaemonDir,
      daemonBinary: path.join(isolatedDaemonDir, path.basename(daemonBinaryPath)),
    };
  } catch (error) {
    await fsp.rm(isolatedDaemonDir, { recursive: true, force: true });
    throw error;
  }
}

export async function smokeBackendBundle(
  bundleDir,
  { timeoutMs = 120_000, nodePath, daemonPath, noDaemon = false } = {}
) {
  const resolvedDaemon = resolveDaemonBinary(bundleDir, { daemonPath, noDaemon });
  const isolated = await copyBackendBundleForSmoke(bundleDir);
  let isolatedDaemonDir = null;
  let daemonBinary = null;
  const nodeBinary = resolveNodeBinary(isolated, nodePath);
  let result;
  let failure;
  try {
    if (resolvedDaemon) {
      const copied = await copyDaemonBundleForSmoke(resolvedDaemon);
      isolatedDaemonDir = copied.isolatedDaemonDir;
      daemonBinary = copied.daemonBinary;
    }
    await withPackagedModuleLayout(isolated);
    await probeMediabunnyInChild(isolated, timeoutMs, nodeBinary);
    result = await bootAndProbe(isolated, timeoutMs, nodeBinary, { daemonBinary });
    result.nodeBinary = nodeBinary;
    result.daemonBinary = daemonBinary;

    if (
      result.healthy &&
      !result.packRouteError &&
      !result.daemonProbeError &&
      !result.daemonStopError
    ) {
      return result;
    }

    const why = result.packRouteError
      ? result.packRouteError
      : result.daemonProbeError
        ? result.daemonProbeError
        : result.daemonStopError
          ? result.daemonStopError
          : result.exit !== null
            ? `server.mjs exited (code ${result.exit.code}, signal ${result.exit.signal}) ` +
              `before answering /health`
            : `server.mjs never answered /health within ${timeoutMs}ms ` +
              `(last probe: ${result.lastProbeError || "no response"})`;
    throw new Error(
      `backend bundle smoke test failed: ${why}\n` +
        `  bundle: ${bundleDir}\n  node:   ${nodeBinary}` +
        `${daemonBinary ? `\n  daemon: ${daemonBinary}` : ""}\n` +
        `--- server output ---\n${result.output.trimEnd() || "(no output)"}`
    );
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const cleanupTargets = [isolatedDaemonDir, isolated].filter(Boolean);
    let cleanupError = null;
    for (const target of cleanupTargets) {
      try {
        await fsp.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (error) {
        if (!cleanupError) cleanupError = error;
        if (failure) {
          console.error(`backend bundle smoke cleanup failed for ${target}: ${error.message}`);
        }
      }
    }
    if (!failure && cleanupError) {
      throw cleanupError;
    }
  }
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli && process.argv[2] === "--probe-mediabunny") {
  try {
    await probeMediabunnyCodecs(process.argv[3]);
    process.exit(0);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
} else if (isCli) {
  let parsed;
  try {
    parsed = parseArgs(process.argv);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const { bundleDir, timeoutMs, nodePath, daemonPath, noDaemon } = parsed;
  console.log(`Smoke-testing backend bundle: ${bundleDir}`);
  try {
    const { port, nodeBinary, daemonVerified } = await smokeBackendBundle(bundleDir, {
      timeoutMs,
      nodePath,
      daemonPath,
      noDaemon,
    });
    const daemonSuffix = daemonVerified ? " and verified nodetool-daemon E2E round-trip + shutdown" : "";
    console.log(
      `  OK: server.mjs booted on ${nodeBinary} and answered /health and the pack-backed Comfy route${daemonSuffix} on :${port}`
    );
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
