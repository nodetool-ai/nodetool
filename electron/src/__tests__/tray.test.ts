/**
 * Tray module regression tests.
 *
 * Electron 39 keeps the Tray API surface stable, but: (1) macOS template
 * image handling changed in Electron 36+, (2) `setIgnoreDoubleClickEvents`
 * is the only way to debounce clicks on Win32 — these are easy to drop
 * during a refactor. This suite locks platform branch behavior, the
 * event-emitter contract that other modules depend on, and the icon
 * path resolution.
 */

const electronMock = jest.requireActual("../__mocks__/electron");
jest.mock("electron", () => electronMock);

jest.mock("../logger", () => ({
  logMessage: jest.fn(),
  LOG_FILE: "/mock/userData/nodetool.log",
}));

jest.mock("../state", () => ({
  getMainWindow: jest.fn().mockReturnValue(null),
  serverState: { serverPort: 7777, status: "running" },
}));

jest.mock("../window", () => ({
  createWindow: jest.fn(),
  createLogViewerWindow: jest.fn(),
  openSettingsInMainWindow: jest.fn(),
  handleActivation: jest.fn(),
}));

jest.mock("../server", () => ({
  getDaemonTarget: jest.fn().mockReturnValue(null),
  restartDaemon: jest.fn(),
  stopServer: jest.fn(),
  initializeBackendServer: jest.fn(),
  isServerRunning: jest.fn().mockResolvedValue(true),
  getServerState: jest.fn().mockReturnValue({
    serverPort: 7777,
  }),
}));

jest.mock("../settings", () => ({
  readSettings: jest.fn().mockReturnValue({ windowCloseAction: "ask" }),
  readSettingsAsync: jest.fn().mockResolvedValue({ windowCloseAction: "ask" }),
  updateSetting: jest.fn(),
}));

jest.mock("child_process", () => ({
  execSync: jest.fn(),
}));

jest.mock("../daemonControl", () => ({
  ...jest.requireActual("../daemonControl"),
  readDaemonStatus: jest.fn()
}));

import path from "node:path";
import { execSync } from "child_process";
import { readDaemonStatus } from "../daemonControl";
import { getDaemonTarget, restartDaemon } from "../server";
import {
  trayEvents,
  TrayEventTypes,
  emitServerStateChanged,
  cleanupTrayEvents,
  createTray,
} from "../tray";

describe("tray events module", () => {
  afterEach(() => {
    cleanupTrayEvents();
  });

  test("event types are stable strings (depended on by other modules)", () => {
    expect(TrayEventTypes.SERVER_STATE_CHANGED).toBe("server-state-changed");
  });

  test("emitServerStateChanged fires SERVER_STATE_CHANGED on the shared emitter", () => {
    const handler = jest.fn();
    trayEvents.on(TrayEventTypes.SERVER_STATE_CHANGED, handler);

    emitServerStateChanged();

    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("cleanupTrayEvents removes all listeners", () => {
    trayEvents.on(TrayEventTypes.SERVER_STATE_CHANGED, jest.fn());

    cleanupTrayEvents();

    expect(trayEvents.listenerCount(TrayEventTypes.SERVER_STATE_CHANGED)).toBe(0);
  });
});

describe("createTray platform branching", () => {
  let originalPlatform: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    jest.mocked(electronMock.Tray).mockClear();
    jest.mocked(electronMock.app.setAppUserModelId).mockClear();
  });

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, "platform", originalPlatform);
    }
    cleanupTrayEvents();
  });

  test("on darwin/linux, uses tray-icon.png (not .ico)", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });

    await createTray();

    const ctorArg = jest.mocked(electronMock.Tray).mock.calls[0][0];
    expect(ctorArg).toMatch(/tray-icon\.png$/);
    expect(ctorArg).not.toMatch(/\.ico$/);
    expect(electronMock.app.setAppUserModelId).not.toHaveBeenCalled();
  });

  test("on win32, uses tray-icon.ico and sets app user model id", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });

    await createTray();

    const ctorArg = jest.mocked(electronMock.Tray).mock.calls[0][0];
    expect(ctorArg).toMatch(/tray-icon\.ico$/);
    expect(electronMock.app.setAppUserModelId).toHaveBeenCalledWith(
      "ai.nodetool.NodeTool",
    );
    // The user's notification-area preferences belong to Windows, not to us.
    expect(jest.mocked(execSync)).not.toHaveBeenCalled();
  });

  test("recreating destroys the existing tray instance first", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });

    const first = await createTray();
    const destroySpy = jest.mocked(first.destroy);

    await createTray();

    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  test("daemon status and actions use the current vault", async () => {
    const target = { binary: "daemon", database: path.resolve("active", "nodetool.sqlite3") };
    jest.mocked(getDaemonTarget).mockReturnValue(target);
    jest.mocked(readDaemonStatus).mockResolvedValue({
      version: "0.2.1", pid: 123, draining: false, instanceId: "id", clients: []
    });
    try {
      await createTray();
      const menu = electronMock.Menu.buildFromTemplate.mock.calls.at(-1)[0] as Array<{
        label?: string; enabled?: boolean; click?: () => Promise<void>;
      }>;
      expect(menu.map(item => item.label)).toContain("Daemon: Running v0.2.1 (PID 123)");
      const restart = menu.find(item => item.label === "Restart Daemon…");
      expect(restart?.enabled).toBe(true);
      electronMock.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
      await restart?.click?.();
      expect(restartDaemon).not.toHaveBeenCalled();
      electronMock.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
      await restart?.click?.();
      expect(restartDaemon).toHaveBeenCalledWith(target);
      await menu.find(item => item.label === "Open Daemon Log")?.click?.();
      expect(electronMock.shell.openPath).toHaveBeenCalledWith(path.resolve("active", "logs", "daemon.log"));
    } finally {
      jest.mocked(getDaemonTarget).mockReturnValue(null);
    }
  });

  test("the menu has no chat or mini app entries", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    const buildFromTemplate = jest.mocked(electronMock.Menu.buildFromTemplate);
    buildFromTemplate.mockClear();

    await createTray();

    const template = buildFromTemplate.mock.calls.at(-1)?.[0] ?? [];
    const labels = template.map((item: { label?: string }) => item.label);
    expect(labels).toContain("Show NodeTool");
    expect(labels).toContain("Daemon: Not configured");
    expect(labels).toContain("Restart Daemon…");
    expect(labels).toContain("Open Daemon Log");
    expect(labels).not.toContain("Chat");
    expect(labels).not.toContain("Mini Apps");
  });
});
