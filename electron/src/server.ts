import { dialog, shell, app } from "electron";
import { redactTraceText } from "@nodetool-ai/config/trace-redaction";
import { DEFAULT_THREADPOOL_SIZE } from "@nodetool-ai/config/threadpool";
import {
  findWriterLockBusySignal,
  type WriterLockBusySignal,
} from "@nodetool-ai/config/writer-lock-signal";
import { logMessage } from "./logger";
import { isNodeToolBackendProcess } from "./processIdentity";
import {
  getOptionalNodeModulesPath,
  getPythonPath,
  getProcessEnv,
  getLocalFileRootsEnv,
  PID_FILE_PATH,
  webPath,
} from "./config";

/**
 * Resolves the path to the Node.js-based backend server entry point.
 * In packaged mode: resources/backend/server.mjs
 * In dev mode: ../../packages/server/src/main.ts (run via tsx), the source of
 * the entry that server.mjs bundles
 */
function getNodeBackendPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "backend", "server.mjs");
  }
  return path.join(__dirname, "..", "..", "packages", "server", "src", "main.ts");
}

const isSmokeMode = process.env.NODETOOL_ELECTRON_SMOKE === "1";

function parseSmokePort(): number | null {
  const raw = process.env.NODETOOL_PORT?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return null;
  }
  return parsed;
}

/** In dev mode we need tsx to run TypeScript source directly. */
function isDevMode(): boolean {
  return !app.isPackaged;
}
import { emitBootMessage, emitServerError, emitServerStarted, emitServerLog } from "./events";
import { serverState } from "./state";
import type { ServerState } from "./state";
import { getServerUrl, errorMessage, isErrnoException } from "./utils";
import { execFileSync } from "child_process";
import fs from "fs/promises";
import net from "net";
import path from "path";
import { pathToFileURL } from "url";
import { emitServerStateChanged } from "./tray";
import { getLocalClientToken } from "./localClientToken";
import { getServerProofSecret, probeServerProof, setTrustedServerPort } from "./serverProof";
import { LOG_FILE } from "./logger";
import { Watchdog } from "./watchdog";
import { runExclusive } from "./exclusive";
import { probeHttpOk, waitForHttpOk } from "./httpProbe";
import { describeWriterLockBusy, showWriterLockBusyDialog } from "./writerLockBusy";
import { getDefaultDbPath } from "@nodetool-ai/config/paths";
import { readDaemonStatus, stopIdleDaemon, type DaemonTarget } from "./daemonControl";
import { applyElectronDaemonEnv } from "./daemon";
import {
  ensureActiveVaultDirs,
  getActiveVault,
  getActiveVaultEnv,
} from "./vaults";

let daemonTarget: DaemonTarget | null = null;

export function getDaemonTarget(): DaemonTarget | null {
  return daemonTarget;
}

let backendWatchdog: Watchdog | null = null;
let shutdownRequested = false;

/** How long the backend lets in-flight runs finish after SIGTERM. */
const BACKEND_SHUTDOWN_GRACE_MS = 5000;
/**
 * How long stopping waits before SIGKILL. Kept under the 10 s quit cap in
 * main.ts, so a backend that ignores SIGTERM is killed, not left running.
 */
const BACKEND_STOP_TIMEOUT_MS = 8000;

/**
 * Set when the backend subprocess emits a `KeychainAccessError` marker on its
 * stderr/stdout during startup. The Electron main process reads this to decide
 * whether a startup failure is recoverable by re-prompting the user for
 * keychain access.
 */
let backendKeychainErrorSeen = false;
let backendStartupError: string | undefined;

/** A single output chunk can contain several log records followed by a stack trace. */
function startupDiagnostic(output: string): string | undefined {
  for (const line of output.split(/\r?\n/).reverse()) {
    const text = line.trim();
    const message = text.match(/^Server startup failed:\s*(.+)$/i)?.[1]
      ?? text.match(/^\S+\s*\|\s*(?:ERROR|FATAL)\s*\|[^|]*\|\s*(.+)$/)?.[1]
      ?? text.match(/^(?:[\w.]*Error|FATAL)(?: \[[^\]]+\])?: .+$/)?.[0];
    if (message && message !== "Server startup failed") {
      return redactTraceText(message).slice(0, 600);
    }
  }
  return undefined;
}

export function backendFailedDueToKeychain(): boolean {
  return backendKeychainErrorSeen;
}

/**
 * Set when the backend prints the writer.lock busy signal during startup:
 * another process holds the data folder, and the signal names it.
 */
let backendWriterLockBusy: WriterLockBusySignal | undefined;

/** Server Management Module */

/** Checks if a specific port is available for use */
async function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net
      .createServer()
      .listen(port, "127.0.0.1")
      .once("listening", () => {
        server.close();
        resolve(true);
      })
      .once("error", () => resolve(false));
  });
}

/**
 * Checks if a process with the given PID is running
 * @param pid - Process ID to check
 * @returns True if the process is running, false otherwise
 */
function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (isErrnoException(error) && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
}

/**
 * Finds the PID listening on a local TCP port, or null.
 *
 * The PID file only knows about servers this app started. A backend left
 * behind by `npm run dev` (or by a session whose PID file went stale) still
 * owns the port, and without this lookup the only outcome was the hard
 * "Port In Use" error — even though the listener was a healthy NodeTool
 * server the user could reuse.
 */
function findPidListeningOnPort(port: number): number | null {
  try {
    if (process.platform === "win32") {
      const out = execFileSync("netstat", ["-ano", "-p", "TCP"], {
        encoding: "utf8",
      });
      for (const line of out.split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/);
        // Proto Local-Address Foreign-Address State PID
        if (cols[3] === "LISTENING" && cols[1]?.endsWith(`:${port}`)) {
          const pid = Number(cols[4]);
          if (Number.isInteger(pid) && pid > 0) return pid;
        }
      }
      return null;
    }
    const out = execFileSync(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { encoding: "utf8" }
    );
    const pid = Number(out.trim().split(/\s+/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    // lsof exits non-zero when nothing listens; netstat may be unavailable.
    return null;
  }
}

async function removePidFile(): Promise<void> {
  try {
    await fs.unlink(PID_FILE_PATH);
  } catch (error) {
    if (!isErrnoException(error) || error.code !== "ENOENT") {
      logMessage(`Failed to remove PID file: ${errorMessage(error)}`, "warn");
    }
  }
}

/**
 * Checks if there's an existing NodeTool server process from a PID file
 * @returns Promise resolving to the PID if a running server is found, null otherwise
 */
async function findExistingServerPid(): Promise<number | null> {
  try {
    const pidContent = await fs.readFile(PID_FILE_PATH, "utf8");
    const pid = parseInt(pidContent.trim(), 10);
    
    if (!pid || isNaN(pid)) {
      return null;
    }
    
    if (!isProcessRunning(pid)) {
      logMessage(`PID file exists but process ${pid} is not running, will clean up`);
      await removePidFile();
      return null;
    }

    if (!(await isNodeToolBackendProcess(pid))) {
      // The backend that wrote this file is gone and the PID now belongs to
      // another program. Killing it would take down whatever reused the PID.
      logMessage(
        `PID file names process ${pid}, which is not a NodeTool backend; ignoring the stale PID file`,
        "warn"
      );
      await removePidFile();
      return null;
    }

    logMessage(`Found existing NodeTool server process with PID ${pid}`);
    return pid;
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      logMessage("No PID file found, no existing server process");
      return null;
    }
    logMessage(`Error reading PID file: ${errorMessage(error)}`, "warn");
    return null;
  }
}

/**
 * Prompts the user about an existing server and gets their choice
 * @param pid - Process ID of the existing server
 * @returns Promise resolving to true if user wants to kill the server, false otherwise
 */
async function promptUserAboutExistingServer(pid: number): Promise<boolean> {
  const result = await dialog.showMessageBox({
    type: "question",
    title: "NodeTool Server Already Running",
    message: "A NodeTool server is already running.",
    detail: `An existing NodeTool server process (PID ${pid}) was detected. Would you like to stop it and start a new server, or connect to the existing server?`,
    buttons: ["Stop and Start New", "Use Existing Server"],
    defaultId: 0,
    cancelId: 1,
  });

  return result.response === 0;
}

/**
 * Asks what to do about a process on the port that answers /health but does
 * not prove it was started by this app.
 * @returns true if the user wants to stop that process, false to leave it and
 * start on another port
 */
async function promptUserAboutUnknownServer(pid: number, port: number): Promise<boolean> {
  const result = await dialog.showMessageBox({
    type: "warning",
    title: "Port In Use",
    message: `Port ${port} is used by another server.`,
    detail: `Process ${pid} answers on port ${port} but was not started by this copy of NodeTool, so NodeTool will not connect to it. NodeTool can start its own server on another port, or try to stop that process first.`,
    buttons: ["Start on Another Port", "Stop It and Start New"],
    defaultId: 0,
    cancelId: 0,
  });

  return result.response === 1;
}

/**
 * Finds the next available port starting from a base port
 * @param startPort - Port to start scanning from
 * @param maxIncrements - Maximum number of increments to try
 */
async function findAvailablePort(
  startPort: number,
  maxIncrements: number = 50
): Promise<number> {
  let candidate = startPort;
  for (let i = 0; i <= maxIncrements; i += 1) {
    const available = await isPortAvailable(candidate);
    if (available) return candidate;
    candidate += 1;
  }
  throw new Error(
    `No available port found from ${startPort} to ${startPort + maxIncrements}`
  );
}

/**
 * Attempts to kill any existing server process using the stored PID
 */
async function killExistingServer(): Promise<void> {
  try {
    const pidContent = await fs.readFile(PID_FILE_PATH, "utf8");
    const pid = parseInt(pidContent, 10);

    if (pid && !(await isNodeToolBackendProcess(pid))) {
      await removePidFile();
      return;
    }

    if (pid) {
      try {
        logMessage(`Killing existing server process ${pid}`);
        process.kill(pid);

        await new Promise<void>((resolve) => {
          const checkInterval = setInterval(() => {
            try {
              process.kill(pid, 0);
            } catch (e) {
              if (isErrnoException(e) && e.code === "ESRCH") {
                clearInterval(checkInterval);
                resolve();
              }
            }
          }, 100);

          setTimeout(() => {
            clearInterval(checkInterval);
            resolve();
          }, 5000);
        });

        logMessage(`Killed existing server process ${pid}`);
      } catch (error) {
        if (!isErrnoException(error) || error.code !== "ESRCH") {
          logMessage(
            `Error killing process ${pid}: ${errorMessage(error)}`,
            "error"
          );
        }
      }
    }
  } catch (error) {
    if (!isErrnoException(error) || error.code !== "ENOENT") {
      logMessage(
        `Error reading PID file: ${errorMessage(error)}`,
        "error"
      );
    }
  }
}

/**
 * Starts the NodeTool backend server process.
 * Spawns the Node.js-based TypeScript backend (packages/websocket/dist/server.js).
 */
async function startServer(): Promise<void> {
  emitBootMessage("Configuring server environment...");
  serverState.status = "starting";
  serverState.error = undefined;
  serverState.isStarted = false;

  const backendEntryPoint = getNodeBackendPath();
  logMessage(`Resolved Node.js backend entry point: ${backendEntryPoint}`);

  try {
    await fs.access(backendEntryPoint);
  } catch {
    const message = `Node.js backend not found at ${backendEntryPoint}. Run 'npm run build:packages' first.`;
    logMessage(message, "error");
    if (!process.env.CI && !isSmokeMode) {
      dialog.showErrorBox("Backend Not Found", message);
    }
    throw new Error(message);
  }

  const smokePort = isSmokeMode ? parseSmokePort() : null;
  const basePort = smokePort ?? 7777;
  if (smokePort !== null && !(await isPortAvailable(smokePort))) {
    const message = `Smoke mode port ${smokePort} (NODETOOL_PORT) is already in use.`;
    logMessage(message, "error");
    throw new Error(message);
  }
  // Dev mode loads the renderer from the Vite dev server, whose /api and /ws
  // proxy target is pinned to 7777 (web/vite.config.ts, PROXY_API_TARGET). A
  // backend on any other port is unreachable from the UI: every API call comes
  // back 502 and the websockets never connect. Fail loudly instead.
  if (isDevMode() && smokePort === null && !(await isPortAvailable(basePort))) {
    const message =
      `Port ${basePort} is already in use. In dev mode the backend must own ` +
      `it, because the Vite dev server proxies /api and /ws there. Stop the ` +
      `other process (lsof -nP -iTCP:${basePort} -sTCP:LISTEN) and start the ` +
      `app again, or point Vite elsewhere with PROXY_API_TARGET.`;
    logMessage(message, "error");
    if (!process.env.CI && !isSmokeMode) {
      dialog.showErrorBox("Port In Use", message);
    }
    throw new Error(message);
  }
  logMessage(`Finding available port starting from ${basePort}...`);
  const selectedPort = smokePort ?? (await findAvailablePort(basePort));
  serverState.serverPort = selectedPort;
  serverState.initialURL = `http://127.0.0.1:${selectedPort}`;
  logMessage(`Selected port: ${selectedPort}`);

  logMessage(`Starting backend server: ${backendEntryPoint}`);
  logMessage(`Backend directory: ${path.dirname(backendEntryPoint)}`);
  emitBootMessage("Starting backend server...");

  // afterPack promotes the staged backend/_modules directory to a real
  // backend/node_modules directory so Node.js can resolve externalized
  // ESM packages with standard package resolution.
  const backendNodeModules = path.join(path.dirname(backendEntryPoint), "node_modules");
  const optionalNodeModules = getOptionalNodeModulesPath();
  const backendNodePath = [backendNodeModules, optionalNodeModules].join(path.delimiter);
  logMessage(`Backend NODE_PATH: ${backendNodePath}`);

  // Python path may not exist if the Python runtime hasn't been installed yet.
  // The backend will start without Python support in that case.
  let pythonPath = "";
  try {
    const candidatePath = getPythonPath();
    const { promises: fsPromises } = await import("fs");
    try {
      await fsPromises.access(candidatePath);
      pythonPath = candidatePath;
    } catch {
      logMessage(
        `Python executable not found at ${candidatePath}. Backend will start without Python support.`,
        "warn",
      );
    }
  } catch {
    logMessage("Could not resolve Python path. Backend will start without Python support.", "warn");
  }

  const rootDir = path.join(__dirname, "..", "..");

  // In dev mode, preload tsx/esm as a Node.js startup hook via --import so that
  // TypeScript files can be loaded inside the utilityProcess without calling
  // register() at runtime (which spawns a worker thread and fails in utility processes).
  // `nodetool-dev` resolves workspace packages to their `src/*.ts`. Published
  // @nodetool-ai packages ship only `dist`, so the packaged backend must not
  // set it: a node pack installed from npm would fail to import them.
  const nodeOptionsParts = [process.env.NODE_OPTIONS];
  if (isDevMode()) {
    nodeOptionsParts.push("--conditions=nodetool-dev");
    const tsxEsmHook = path.join(rootDir, "node_modules", "tsx", "dist", "esm", "index.mjs");
    nodeOptionsParts.push(`--import=${pathToFileURL(tsxEsmHook).href}`);
  }

  const processEnv = getProcessEnv();
  const backendEnv: Record<string, string> = {
    ...processEnv,
    PORT: String(selectedPort),
    HOST: "127.0.0.1",
    STATIC_FOLDER: webPath,
    NODETOOL_PYTHON: pythonPath,
    NODE_ENV: isDevMode() ? "development" : "production",
    // Set before the backend starts: in dev mode the tsx loader queues pool
    // work before server.mjs's own threadpool import can size the pool.
    UV_THREADPOOL_SIZE: processEnv.UV_THREADPOOL_SIZE || String(DEFAULT_THREADPOOL_SIZE),
    // Electron's optional-node directory holds user-installed code in every
    // build mode; host packs need an explicit allowlist even during app
    // development. This dedicated flag asks for exactly that. The backend must
    // NOT run with NODETOOL_ENV=production — the server treats production as
    // "hosted cloud" and disables local-only features the desktop app is built
    // around: the Python bridge, vector nodes, the file browser, workspaces,
    // MCP config, and local model scanning.
    NODETOOL_PACKS_REQUIRE_ALLOWLIST: "1",
    // Proves the app's own windows to the backend (see localClientToken.ts).
    NODETOOL_LOCAL_CLIENT_TOKEN: getLocalClientToken(),
    // Lets the backend prove on /health that this user's app started it
    // (see serverProof.ts).
    NODETOOL_SERVER_PROOF_KEY: getServerProofSecret(),
    // Keep the full node catalog and the local providers (Ollama, LM Studio,
    // llama.cpp, vLLM, the Claude subscription) — the desktop app is the one
    // surface where they are the point. Set `NODETOOL_NODE_PROFILE=cloud` in
    // the launching environment to opt into the curated cloud catalog.
    NODETOOL_NODE_PROFILE: processEnv["NODETOOL_NODE_PROFILE"] ?? "full",
    // Preview any file the user drags onto the canvas, wherever it lives.
    NODETOOL_LOCAL_FILE_ROOTS: getLocalFileRootsEnv(),
    NODE_OPTIONS: nodeOptionsParts.filter(Boolean).join(" "),
    // V8 code cache for the backend's modules. Compiling the bundled
    // server.mjs costs most of a second on every launch without it.
    NODE_COMPILE_CACHE:
      processEnv["NODE_COMPILE_CACHE"] ??
      path.join(app.getPath("userData"), "backend-compile-cache"),
    NODE_PATH: backendNodePath,
    NODETOOL_OPTIONAL_NODE_MODULES: optionalNodeModules,
    // The server waits this long for in-flight runs after SIGTERM. Its own
    // default (four minutes) suits a cloud drain, not quitting the app.
    NODETOOL_SHUTDOWN_GRACE_MS:
      processEnv["NODETOOL_SHUTDOWN_GRACE_MS"] ?? String(BACKEND_SHUTDOWN_GRACE_MS),
  };

  // Point the backend at the active vault's database/assets/vector store.
  // Vaults are SQLite-only, so skip this when an external DATABASE_URL
  // (e.g. PostgreSQL) is configured. The default vault contributes no
  // overrides, preserving the original single-database behaviour.
  if (!backendEnv.DATABASE_URL) {
    try {
      ensureActiveVaultDirs();
      Object.assign(backendEnv, getActiveVaultEnv());
      const activeVault = getActiveVault();
      logMessage(
        `Active vault: "${activeVault.name}" (${activeVault.id})` +
          (activeVault.dbPath ? ` db=${activeVault.dbPath}` : " (default data store)")
      );
    } catch (error) {
      logMessage(
        `Failed to apply active vault environment, using default database: ${errorMessage(error)}`,
        "warn"
      );
    }
  }

  const dbConfig = backendEnv.DB_PATH || backendEnv.DATABASE_URL;
  if (dbConfig) {
    logMessage(`Database configuration detected: ${dbConfig}`);
  } else {
    logMessage(`No database override set, using default path`);
  }

  const daemonResult = applyElectronDaemonEnv(backendEnv, {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    electronDir: path.join(__dirname, ".."),
    repoRoot: rootDir,
  });
  daemonTarget = null;
  if (daemonResult.mode === "daemon" && daemonResult.daemonPath) {
    daemonTarget = {
      binary: daemonResult.daemonPath,
      database: path.resolve(getDefaultDbPath(backendEnv))
    };
    logMessage(`Local daemon binary configured: ${daemonResult.daemonPath}`);
  } else if (daemonResult.mode === "disabled") {
    logMessage(
      backendEnv.DATABASE_URL
        ? "External DATABASE_URL configured; disabled local daemon mode"
        : "Local daemon mode disabled by NODETOOL_DAEMON=0; using direct SQLite"
    );
  }
  if (daemonResult.schedulerPath) {
    logMessage(`Local scheduler binary configured: ${daemonResult.schedulerPath}`);
  }
  if (daemonResult.realtimePath) {
    logMessage(`Local realtime binary configured: ${daemonResult.realtimePath}`);
  }
  if (daemonResult.graphRunnerPath) {
    logMessage(`Local graph-runner binary configured: ${daemonResult.graphRunnerPath}`);
  }

  // Dev mode: spawn the backend as a SEPARATE Node process (child_process),
  // not Electron's utilityProcess. Electron's embedded V8 enables the heap
  // sandbox, which rejects the external ArrayBuffers that dawn.node returns
  // from GPU buffer readback (`getMappedRange` → "External buffers are not
  // allowed"). A vanilla, non-sandboxed Node has no such restriction, so the
  // GPU compositor (and any native addon that maps GPU memory) works. We use
  // the Node that launched the dev run (npm sets `npm_node_execpath`).
  const devNodeBinary =
    process.env.NODETOOL_NODE || process.env.npm_node_execpath || "node";
  const watchdogOpts: import("./watchdog").WatchdogOptions = isDevMode()
    ? {
        name: "nodetool",
        command: devNodeBinary,
        args: [
          path.join(__dirname, "..", "dev-server-runner.cjs"),
          backendEntryPoint,
        ],
        env: backendEnv,
        cwd: rootDir,
        pidFilePath: PID_FILE_PATH,
        healthUrl: `http://127.0.0.1:${selectedPort}/health`,
        gracefulStopTimeoutMs: BACKEND_STOP_TIMEOUT_MS,
        onOutput: handleServerOutput,
        logOutput: false,
      }
    : {
        // Production: run the backend on the bundled, non-sandboxed Node
        // (Resources/backend/runtime/node) via child_process — NOT Electron's
        // sandboxed utilityProcess. The V8 heap sandbox in Electron's embedded
        // Node rejects Dawn's external GPU-readback buffers, breaking the GPU
        // compositor. The bundled Node has no such sandbox.
        name: "nodetool",
        command: path.join(
          path.dirname(backendEntryPoint),
          "runtime",
          process.platform === "win32" ? "node.exe" : "node"
        ),
        args: [backendEntryPoint],
        env: backendEnv,
        cwd: path.dirname(backendEntryPoint),
        pidFilePath: PID_FILE_PATH,
        healthUrl: `http://127.0.0.1:${selectedPort}/health`,
        gracefulStopTimeoutMs: BACKEND_STOP_TIMEOUT_MS,
        onOutput: handleServerOutput,
        logOutput: false,
      };

  if (shutdownRequested) {
    return;
  }
  backendWatchdog = new Watchdog(watchdogOpts);

  try {
    logMessage("Calling watchdog.start() - this will wait for server to become healthy...");
    await backendWatchdog.start();
    logMessage("Watchdog.start() completed - server is healthy");
  } catch (error) {
    if (shutdownRequested) {
      return;
    }
    const errMsg = errorMessage(error);
    logMessage(
      `Watchdog failed to start server: ${errMsg}`,
      "error"
    );
    logMessage(`Error stack: ${error instanceof Error ? error.stack : undefined}`, "error");

    backendWatchdog = null;
    throw error;
  }
}

/**
 * Handles server process output streams (stdout/stderr)
 * Processes server messages, handles error conditions, and emits relevant events
 */
function handleServerOutput(output: string): void {
  if (serverState.status === "starting") {
    backendStartupError = startupDiagnostic(output) ?? backendStartupError;
  }

  if (output.includes("KeychainAccessError")) {
    backendKeychainErrorSeen = true;
    logMessage("Backend reported KeychainAccessError", "error");
  }

  const writerLockBusy = findWriterLockBusySignal(output);
  if (writerLockBusy) {
    backendWriterLockBusy = writerLockBusy;
    logMessage(
      `Backend reported that ${writerLockBusy.holder?.appName ?? "another process"} holds ${writerLockBusy.lockPath}`,
      "error"
    );
  }

  if (output.includes("Address already in use")) {
    const message =
      "The server cannot start because the port is already in use. Please close any applications using the port and try again.";
    logMessage("Port is blocked, server startup failed", "error");
    serverState.error = message;
    serverState.status = "error";
    serverState.isStarted = false;
    if (!process.env.CI && !isSmokeMode) {
      dialog.showErrorBox("Server Error", message);
    }
    emitServerError(message);
  }

  if (output.includes("Application startup complete.")) {
    // A log line can precede database readiness. Only the verified probe may open the app.
    emitBootMessage("Loading application...");
  }
  emitServerLog(output);
}

/**
 * Checks if the backend server process is currently running
 * @returns Promise resolving to true if server is running, false otherwise
 */
async function isServerRunning(): Promise<boolean> {
  // Quick check: if we have a watchdog, server is likely running
  // But we should verify with a health check to be sure
  const port = serverState.serverPort;
  if (!port) {
    return false;
  }

  return probeHttpOk(`http://127.0.0.1:${port}/health`, { timeoutMs: 1000 });
}

/**
 * Initializes the backend server, performing necessary checks and startup procedures
 * Handles server health checks, port availability, and process management
 */
async function initializeBackendServerNow(): Promise<void> {
  if (shutdownRequested) {
    return;
  }
  logMessage("Initializing backend server");
  backendKeychainErrorSeen = false;
  backendStartupError = undefined;
  backendWriterLockBusy = undefined;
  try {
    serverState.status = "starting";
    serverState.error = undefined;
    
    // Check if there's an existing NodeTool server process from PID file
    let existingPid = isSmokeMode ? null : await findExistingServerPid();
    if (shutdownRequested) {
      return;
    }
    const pidFromPidFile = existingPid !== null;

    // The PID file misses servers this app did not start (an `npm run dev`
    // backend, or an orphan from a session whose PID file was overwritten).
    // If the port is taken anyway, identify the listener so the responsive
    // branch below can offer reuse-or-kill instead of failing on "Port In Use".
    if (!isSmokeMode && !existingPid && !(await isPortAvailable(7777))) {
      const portPid = findPidListeningOnPort(7777);
      if (portPid && portPid !== process.pid) {
        logMessage(
          `Port 7777 is held by PID ${portPid} (not in the PID file); checking whether it is a NodeTool server...`
        );
        existingPid = portPid;
      }
    }

    if (existingPid) {
      // Narrowed copy: `existingPid` is a `let` the not-a-NodeTool branch
      // clears, so closures below (kill-wait intervals) need a plain number.
      const pidToStop: number = existingPid;
      // Server process is running, check if it's responsive
      logMessage(`Checking if server PID ${existingPid} is responsive...`);
      
      // Try to connect to the default port to verify it's actually running
      const defaultPort = 7777;
      try {
        const probe = await probeServerProof(defaultPort);

        if (probe.ok) {
          logMessage(
            probe.verified
              ? `Existing server is responsive on port ${defaultPort}`
              : `Server on port ${defaultPort} did not prove it was started by this app; it will not be reused`,
            probe.verified ? "info" : "warn"
          );

          // Prompt the user. Only a server that proved itself can be reused.
          const shouldKillExisting = probe.verified
            ? await promptUserAboutExistingServer(existingPid)
            : await promptUserAboutUnknownServer(existingPid, defaultPort);
          if (shutdownRequested) {
            return;
          }
          
          if (shouldKillExisting) {
            // User wants to kill the existing server
            logMessage("User chose to stop existing server");
            
            try {
              logMessage(`Killing process ${pidToStop}`);
              process.kill(pidToStop);
              
              // Wait for the process to die
              await new Promise<void>((resolve) => {
                const checkInterval = setInterval(() => {
                  try {
                    process.kill(pidToStop, 0);
                  } catch (e) {
                    if (isErrnoException(e) && e.code === "ESRCH") {
                      clearInterval(checkInterval);
                      resolve();
                    }
                  }
                }, 100);

                setTimeout(() => {
                  clearInterval(checkInterval);
                  resolve();
                }, 3000);
              });

              logMessage(`Successfully killed process ${existingPid}`);
              
              // Clean up the PID file
              try {
                await fs.unlink(PID_FILE_PATH);
                logMessage("Removed stale PID file");
              } catch (error) {
                logMessage(`Failed to remove PID file: ${errorMessage(error)}`, "warn");
              }

              // Small delay to ensure port is released
              await new Promise((resolve) => setTimeout(resolve, 500));
            } catch (error) {
              logMessage(
                `Failed to kill process ${existingPid}: ${errorMessage(error)}`,
                "error"
              );
            }
          } else if (probe.verified) {
            // User wants to use the existing server
            logMessage("User chose to use existing server");
            serverState.serverPort = defaultPort;
            serverState.initialURL = `http://127.0.0.1:${defaultPort}`;
            setTrustedServerPort(defaultPort);
            emitServerStarted();
            emitServerStateChanged();
            return;
          } else {
            logMessage(`Leaving PID ${existingPid} on port ${defaultPort} alone; starting on another port`);
            existingPid = null;
          }
        }
      } catch {
        if (!pidFromPidFile) {
          // The PID came from a port scan, not from our PID file, and it does
          // not answer /health — it may be an unrelated app that happens to
          // sit on 7777. Never kill a process we cannot identify; fall
          // through and let the port guard in startServer report it.
          logMessage(
            `PID ${existingPid} on port 7777 does not answer /health; not a NodeTool server, leaving it alone`,
            "warn"
          );
          existingPid = null;
        } else {
        logMessage(`Existing server process exists but is not responsive, will start new server`);
        // Server process exists but is not responsive, we can kill it and start fresh
        try {
          logMessage(`Killing unresponsive process ${pidToStop}`);
          process.kill(pidToStop);
          
          // Wait for the process to die
          await new Promise<void>((resolve) => {
            const checkInterval = setInterval(() => {
              try {
                process.kill(pidToStop, 0);
              } catch (e) {
                if (isErrnoException(e) && e.code === "ESRCH") {
                  clearInterval(checkInterval);
                  resolve();
                }
              }
            }, 100);

            setTimeout(() => {
              clearInterval(checkInterval);
              resolve();
            }, 3000);
          });

          // Clean up the PID file
          try {
            await fs.unlink(PID_FILE_PATH);
            logMessage("Removed stale PID file");
          } catch (error) {
            logMessage(`Failed to remove PID file: ${errorMessage(error)}`, "warn");
          }
          
          await new Promise((resolve) => setTimeout(resolve, 500));
        } catch (error) {
          logMessage(
            `Failed to kill unresponsive process ${existingPid}: ${errorMessage(error)}`,
            "warn"
          );
        }
        }
      }
    }
    
    // Check if watchdog thinks server is running. A server this app did not
    // start counts only when it proves it was started with this user's secret.
    if (await isServerRunning() && (await serverProvesItself(serverState.serverPort ?? 7777))) {
      logMessage("Watchdog indicates server is running, waiting for health check...");
      await waitForServer();
      return;
    }

    logMessage("No existing server found, starting new server...");
    if (shutdownRequested) {
      return;
    }
    await killExistingServer();
    logMessage("Starting server process...");
    await startServer();
    if (shutdownRequested) {
      return;
    }
    logMessage("Server process started, waiting for health check...");
    await waitForServer();
    logMessage("Backend server initialization complete");
  } catch (error) {
    if (shutdownRequested) {
      return;
    }
    logMessage(
      `Critical error starting server: ${errorMessage(error)}`,
      "error"
    );
    logMessage(`Error stack: ${error instanceof Error ? error.stack : undefined}`, "error");
    if (backendWriterLockBusy) {
      const notice = describeWriterLockBusy(backendWriterLockBusy);
      const summary = `${notice.message} ${notice.action}`;
      serverState.status = "error";
      serverState.error = summary;
      emitServerError(summary);
      if (!process.env.CI && !isSmokeMode) {
        await showWriterLockBusyDialog(notice);
      }
      // A caller that shows the error, such as the splash's Retry, names the holder too.
      throw new Error(summary, { cause: error });
    }
    const errMsg = backendStartupError ?? (errorMessage(error) || "Unknown server error");
    serverState.status = "error";
    serverState.isStarted = false;
    serverState.error = errMsg;
    if (backendStartupError) {
      emitServerError(errMsg);
      throw new Error(errMsg, { cause: error });
    }
    emitServerError(`Critical error starting server: ${errMsg}`);
    throw error;
  }
}

/**
 * Waits for the server to become available by polling the health endpoint
 * @param timeout - Maximum time to wait in milliseconds (default: 30000)
 * @throws Error if server doesn't become available within timeout period
 */
async function waitForServer(timeout: number = 60000): Promise<void> {
  if (shutdownRequested) {
    return;
  }
  const deadline = Date.now() + timeout;
  const readyUrl = getServerUrl("/ready");
  await waitForHttpOk(readyUrl, {
    timeoutMs: timeout,
    requestTimeoutMs: 3000,
    pollIntervalMs: 250,
    errorMessage: "Server failed to become available",
  });
  if (shutdownRequested) {
    return;
  }
  logMessage(`Server endpoint is available at ${readyUrl}`);
  const port = serverState.serverPort ?? 7777;
  let waitingForHealth = false;
  while (!shutdownRequested && Date.now() < deadline) {
    const probe = await probeServerProof(port, Math.min(3000, Math.max(1, deadline - Date.now())));
    if (shutdownRequested) {
      return;
    }
    if (probe.verified) {
      setTrustedServerPort(port);
      emitServerStarted();
      emitServerStateChanged();
      return;
    }
    if (!probe.initializing) {
      throw new Error(
        `The server on port ${port} did not prove it was started by this app`
      );
    }
    if (!waitingForHealth) {
      logMessage("Backend returned HTTP 503. Waiting for the database to become ready...");
      waitingForHealth = true;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
    }
  }
  if (!shutdownRequested) {
    throw new Error(`Backend on port ${port} did not become healthy before the startup timeout`);
  }
}

async function serverProvesItself(port: number): Promise<boolean> {
  try {
    return (await probeServerProof(port, 3000)).verified;
  } catch {
    return false;
  }
}

/**
 * Gracefully stops the backend server process
 * Attempts SIGTERM first, followed by SIGKILL if necessary
 */
async function stopServerNow(): Promise<void> {
  logMessage("Initiating graceful shutdown");

  try {
    if (backendWatchdog) {
      logMessage("Stopping NodeTool server (watchdog)");
      await backendWatchdog.stopGracefully();
      backendWatchdog = null;
    }
  } catch (error) {
    logMessage(`Error during shutdown: ${errorMessage(error)}`, "error");
  }

  setTrustedServerPort(null);
  serverState.isStarted = false;
  serverState.status = "idle";
  emitServerStateChanged();
  logMessage("Graceful shutdown complete");
}

/**
 * Returns the current server state
 * @returns Current server state object
 */
export function getServerState(): ServerState {
  return serverState;
}

/**
 * Opens the log file in the system's default file explorer
 */
export function openLogFile(): void {
  shell.showItemInFolder(LOG_FILE);
}

/**
 * Opens the log file in the system's default file explorer
 */
export function showItemInFolder(fullPath: string): void {
  shell.showItemInFolder(fullPath);
}

/**
 * Start, stop and restart share one queue. Pack installs, vault switches and
 * the tray can each restart the backend. Without the queue a second start sees
 * the first one's PID before /health answers and kills it as unresponsive, or
 * replaces `backendWatchdog` so the first backend is never stopped.
 */
const BACKEND_LIFECYCLE_KEY = "backend-lifecycle";

function initializeBackendServer(): Promise<void> {
  return runExclusive(BACKEND_LIFECYCLE_KEY, initializeBackendServerNow);
}

function stopServer(options: { shutdown?: boolean } = {}): Promise<void> {
  if (options.shutdown) {
    // Quit cannot wait behind startup's readiness polling. Prevent queued
    // starts from spawning a replacement after this watchdog has stopped.
    shutdownRequested = true;
    return stopServerNow();
  }
  return runExclusive(BACKEND_LIFECYCLE_KEY, stopServerNow);
}

/** Restart through normal discovery so the backend supplies the vault and vector DB. */
export function restartDaemon(target: DaemonTarget): Promise<void> {
  return runExclusive(BACKEND_LIFECYCLE_KEY, async () => {
    if (shutdownRequested || target !== daemonTarget) {
      return;
    }
    const before = await readDaemonStatus(target);
    if (before && (before.draining || before.clients.length > 1 ||
        before.clients.some(name => name !== "nodetool-server"))) {
      throw new Error("The daemon is busy. Close other NodeTool clients and retry.");
    }
    if (shutdownRequested) { return; }
    await stopServerNow();
    try {
      if (before) {
        await stopIdleDaemon(target, before.instanceId);
      }
    } finally {
      if (!shutdownRequested) {
        await initializeBackendServerNow();
      }
    }
    if (shutdownRequested) { return; }
    const after = await readDaemonStatus(target);
    if (!after || after.draining || after.instanceId === before?.instanceId) {
      throw new Error("Could not verify the replacement daemon. Check the daemon log.");
    }
    logMessage(`Restarted daemon v${after.version} (PID ${after.pid})`);
  });
}

/** Stop the backend, give the OS a moment to release the port and database, then start it. */
function restartServer(): Promise<void> {
  return runExclusive(BACKEND_LIFECYCLE_KEY, async () => {
    if (shutdownRequested) {
      return;
    }
    await stopServerNow();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await initializeBackendServerNow();
  });
}

function resetServerShutdownForRecovery(): void {
  shutdownRequested = false;
}

export {
  serverState,
  initializeBackendServer,
  restartServer,
  stopServer,
  isServerRunning,
  resetServerShutdownForRecovery,
};
