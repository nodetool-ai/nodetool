/**
 * Startup when another process holds writer.lock in the data folder: the
 * backend prints one signal line and exits, and the app names the holder.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { formatWriterLockBusySignal } from "@nodetool-ai/config/writer-lock-signal";

const electronMock = jest.requireActual("../__mocks__/electron");
jest.mock("electron", () => electronMock);
jest.mock("../logger", () => ({ logMessage: jest.fn(), LOG_FILE: "/mock/log" }));
const mockGetProcessEnv = jest.fn<Record<string, string>, []>(() => ({}));
jest.mock("../config", () => ({
  getOptionalNodeModulesPath: () => "/mock/optional",
  getPythonPath: () => "/mock/python", getProcessEnv: () => mockGetProcessEnv(),
  getLocalFileRootsEnv: () => "", PID_FILE_PATH: "/mock/backend.pid", webPath: "/mock/web"
}));
jest.mock("../serverProof", () => ({
  getServerProofSecret: () => "mock-proof-secret",
  probeServerProof: jest.fn().mockResolvedValue({ ok: true, verified: true }),
  setTrustedServerPort: jest.fn()
}));
jest.mock("../events", () => ({
  emitBootMessage: jest.fn(), emitServerError: jest.fn(),
  emitServerStarted: jest.fn(), emitServerLog: jest.fn()
}));
jest.mock("../tray", () => ({ emitServerStateChanged: jest.fn() }));
jest.mock("../workflowWindow", () => ({ createWorkflowWindow: jest.fn() }));
jest.mock("../vaults", () => ({
  ensureActiveVaultDirs: jest.fn(), getActiveVaultEnv: () => ({}),
  getActiveVault: () => ({ name: "Default", id: "default" })
}));
jest.mock("../httpProbe", () => ({
  probeHttpOk: jest.fn().mockResolvedValue(false),
  waitForHttpOk: jest.fn().mockResolvedValue(undefined)
}));
jest.mock("fs/promises", () => ({
  readFile: jest.fn().mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" })),
  access: jest.fn().mockResolvedValue(undefined),
  unlink: jest.fn().mockResolvedValue(undefined)
}));
// Every port is free.
jest.mock("net", () => ({
  createServer: () => {
    const server = {
      listen: () => server, close: jest.fn(),
      once: (event: string, callback: () => void) => {
        if (event === "listening") queueMicrotask(callback);
        return server;
      }
    };
    return server;
  }
}));
jest.mock("../watchdog", () => ({ Watchdog: jest.fn() }));

type ServerModule = typeof import("../server");

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "nodetool-lock-busy-"));
const lockPath = path.join(userData, "vault", "writer.lock");
const originalCi = process.env.CI;
const originalResourcesPath = process.resourcesPath;
const DIED = "nodetool watchdog: process died before health check passed (pid=99)";

/** Each start prints `output` through the watchdog, then the process dies. */
function backendPrints(output: string): void {
  const { Watchdog } = require("../watchdog");
  jest.mocked(Watchdog).mockImplementation((opts: { onOutput?: (line: string) => void }) => ({
    start: jest.fn(async () => {
      opts.onOutput?.(output);
      throw new Error(DIED);
    }),
    stopGracefully: jest.fn()
  }));
}

function load(): ServerModule {
  return require("../server");
}

function dialogOptions(): { title: string; message: string; detail: string } {
  const calls = jest.mocked(electronMock.dialog.showMessageBox).mock.calls;
  expect(calls).toHaveLength(1);
  return calls[0][0];
}

beforeEach(() => {
  jest.resetModules();
  delete process.env.CI;
  mockGetProcessEnv.mockReset();
  mockGetProcessEnv.mockReturnValue({});
  jest.mocked(electronMock.app.getPath).mockImplementation(() => userData);
  electronMock.app.isPackaged = true;
  Object.defineProperty(process, "resourcesPath", { value: "/mock/resources", configurable: true });
  jest.mocked(electronMock.dialog.showMessageBox).mockReset();
  jest.mocked(electronMock.dialog.showMessageBox).mockResolvedValue({ response: 0 });
  jest.mocked(electronMock.dialog.showErrorBox).mockReset();
});

afterAll(() => {
  if (originalCi === undefined) delete process.env.CI;
  else process.env.CI = originalCi;
  electronMock.app.isPackaged = false;
  Object.defineProperty(process, "resourcesPath", { value: originalResourcesPath, configurable: true });
  fs.rmSync(userData, { recursive: true, force: true });
});

test("a native app's daemon holding writer.lock gets a dialog that names it", async () => {
  backendPrints(
    "Server startup failed\n" +
      formatWriterLockBusySignal({ lockPath, holder: { pid: 51, appName: "nodetool-daemon" } })
  );
  const server = load();

  await expect(server.initializeBackendServer()).rejects.toThrow(
    "Another NodeTool app, such as NodeTool Timeline, has this data folder open."
  );

  const options = dialogOptions();
  expect(options.title).toBe("Data Folder in Use");
  expect(options.message).toBe("Another NodeTool app, such as NodeTool Timeline, has this data folder open.");
  expect(options.detail).toContain("Quit the other NodeTool apps, wait about 30 seconds, then try again.");
  expect(options.detail).toContain(path.dirname(lockPath));
  const { emitServerError } = require("../events");
  expect(emitServerError).toHaveBeenCalledWith(
    "Another NodeTool app, such as NodeTool Timeline, has this data folder open. " +
      "Quit the other NodeTool apps, wait about 30 seconds, then try again."
  );
  const { serverState } = require("../state");
  expect(serverState.status).toBe("error");
});

test("another NodeTool server holding writer.lock is named with its process ID", async () => {
  backendPrints(formatWriterLockBusySignal({ lockPath, holder: { pid: 4321, appName: "nodetool-server" } }));
  const server = load();

  await expect(server.initializeBackendServer()).rejects.toThrow(
    "Another NodeTool server has this data folder open."
  );

  expect(dialogOptions().detail).toContain("Stop the server with process ID 4321, then try again.");
});

test.each([
  ["Server startup failed: Error: boom\n    at main (server.js:12)", "Error: boom"],
  ["18:35:36 | ERROR | nodetool.security.master-key | Could not open keychain\n18:35:36 | ERROR | nodetool.websocket.server | Database setup failed KeychainAccessError: missing keytar.node\n    at setup", "Database setup failed KeychainAccessError: missing keytar.node"],
  ["TypeError: invalid setting password=example", "TypeError: invalid setting password=[REDACTED:credential]"]
])("reports the server's own startup error: %s", async (output, reason) => {
  backendPrints(output);
  const server = load();
  await expect(server.initializeBackendServer()).rejects.toThrow(reason);
  expect(require("../events").emitServerError).toHaveBeenCalledWith(reason);
  expect(require("../state").serverState.error).toBe(reason);
  backendPrints("Loading modules...");
  await expect(server.initializeBackendServer()).rejects.toThrow(DIED);
});

test("a failure without a server diagnostic keeps the watchdog error", async () => {
  backendPrints("Loading modules...");
  const server = load();

  await expect(server.initializeBackendServer()).rejects.toThrow(DIED);

  expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
  const { emitServerError } = require("../events");
  expect(emitServerError).toHaveBeenCalledWith(`Critical error starting server: ${DIED}`);
});

test("a signal from an earlier start does not name the holder of a later failure", async () => {
  backendPrints(formatWriterLockBusySignal({ lockPath, holder: { pid: 51, appName: "nodetool-daemon" } }));
  const server = load();
  await expect(server.initializeBackendServer()).rejects.toThrow("has this data folder open");
  jest.mocked(electronMock.dialog.showMessageBox).mockClear();

  backendPrints("Server startup failed: Error: boom");
  await expect(server.initializeBackendServer()).rejects.toThrow("Error: boom");

  expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
});

test("bundled daemon resources pass NODETOOL_DAEMON_PATH and start cleanly without writer.lock dialogs", async () => {
  const resourcesDir = fs.mkdtempSync(path.join(os.tmpdir(), "nodetool-res-daemon-"));
  const daemonDir = path.join(resourcesDir, "daemon");
  const modulesDir = path.join(daemonDir, "modules");
  fs.mkdirSync(modulesDir, { recursive: true });
  const daemonExe = path.join(
    daemonDir,
    process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon"
  );
  fs.writeFileSync(daemonExe, "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") {
    fs.chmodSync(daemonExe, 0o755);
  }
  fs.writeFileSync(path.join(modulesDir, "descriptors.json"), "{}");
  fs.writeFileSync(path.join(modulesDir, "migrate.bin"), "bin");

  try {
    Object.defineProperty(process, "resourcesPath", { value: resourcesDir, configurable: true });
    let capturedEnv: Record<string, string> | undefined;
    const { Watchdog } = require("../watchdog");
    jest.mocked(Watchdog).mockImplementation((opts: { env?: Record<string, string>; onOutput?: (line: string) => void }) => {
      capturedEnv = opts.env;
      return {
        start: jest.fn(async () => {
          opts.onOutput?.("Application startup complete.");
          expect(require("../events").emitServerStarted).not.toHaveBeenCalled();
        }),
        stopGracefully: jest.fn()
      };
    });

    const server = load();
    await server.initializeBackendServer();

    expect(require("../events").emitServerStarted).toHaveBeenCalledTimes(1);
    expect(capturedEnv?.NODETOOL_DAEMON_PATH).toBe(daemonExe);
    expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(electronMock.dialog.showErrorBox).not.toHaveBeenCalled();
  } finally {
    fs.rmSync(resourcesDir, { recursive: true, force: true });
  }
});

test("NODETOOL_DAEMON=0 skips bundled NODETOOL_DAEMON_PATH and preserves writer.lock busy dialog", async () => {
  const resourcesDir = fs.mkdtempSync(path.join(os.tmpdir(), "nodetool-res-daemon-off-"));
  const daemonDir = path.join(resourcesDir, "daemon");
  const modulesDir = path.join(daemonDir, "modules");
  fs.mkdirSync(modulesDir, { recursive: true });
  const daemonExe = path.join(
    daemonDir,
    process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon"
  );
  fs.writeFileSync(daemonExe, "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") {
    fs.chmodSync(daemonExe, 0o755);
  }
  fs.writeFileSync(path.join(modulesDir, "descriptors.json"), "{}");
  fs.writeFileSync(path.join(modulesDir, "migrate.bin"), "bin");

  try {
    Object.defineProperty(process, "resourcesPath", { value: resourcesDir, configurable: true });
    mockGetProcessEnv.mockReturnValue({ NODETOOL_DAEMON: "0" });
    let capturedEnv: Record<string, string> | undefined;
    const { Watchdog } = require("../watchdog");
    jest.mocked(Watchdog).mockImplementation((opts: { env?: Record<string, string>; onOutput?: (line: string) => void }) => {
      capturedEnv = opts.env;
      return {
        start: jest.fn(async () => {
          opts.onOutput?.(
            formatWriterLockBusySignal({ lockPath, holder: { pid: 4321, appName: "nodetool-server" } })
          );
          throw new Error(DIED);
        }),
        stopGracefully: jest.fn()
      };
    });

    const server = load();
    await expect(server.initializeBackendServer()).rejects.toThrow(
      "Another NodeTool server has this data folder open."
    );
    expect(capturedEnv?.NODETOOL_DAEMON_PATH).toBeUndefined();
    expect(dialogOptions().detail).toContain("Stop the server with process ID 4321, then try again.");
  } finally {
    fs.rmSync(resourcesDir, { recursive: true, force: true });
  }
});
