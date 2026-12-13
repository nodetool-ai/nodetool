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

jest.mock("../updater", () => {
  const { EventEmitter } = jest.requireActual("events");
  return {
    getDownloadedUpdateVersion: jest.fn().mockReturnValue(null),
    quitAndInstallUpdate: jest.fn().mockResolvedValue(undefined),
    updaterEvents: new EventEmitter(),
  };
});

import { readFileSync } from "fs";
import path from "path";
import { execSync } from "child_process";
import {
  getDownloadedUpdateVersion,
  quitAndInstallUpdate,
  updaterEvents,
} from "../updater";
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
    // Toasts show only when this equals the AUMID the NSIS installer puts on
    // the Start menu shortcut, which is electron-builder's appId.
    const builderConfig = JSON.parse(
      readFileSync(path.join(__dirname, "..", "..", "electron-builder.json"), "utf8"),
    );
    expect(electronMock.app.setAppUserModelId).toHaveBeenCalledWith(
      builderConfig.appId,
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

  test("the menu has no chat or mini app entries", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    const buildFromTemplate = jest.mocked(electronMock.Menu.buildFromTemplate);
    buildFromTemplate.mockClear();

    await createTray();

    const template = buildFromTemplate.mock.calls.at(-1)?.[0] ?? [];
    const labels = template.map((item: { label?: string }) => item.label);
    expect(labels).toContain("Show NodeTool");
    expect(labels).not.toContain("Chat");
    expect(labels).not.toContain("Mini Apps");
  });

  test("offers to restart into a downloaded update", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    const buildFromTemplate = jest.mocked(electronMock.Menu.buildFromTemplate);
    await createTray();

    const labelsOf = () =>
      (buildFromTemplate.mock.calls.at(-1)?.[0] ?? []).map(
        (item: { label?: string }) => item.label,
      );
    expect(labelsOf().some((label: string | undefined) => label?.startsWith("Restart to Install"))).toBe(false);

    jest.mocked(getDownloadedUpdateVersion).mockReturnValue("1.2.3");
    buildFromTemplate.mockClear();
    updaterEvents.emit("downloaded", "1.2.3");
    await new Promise((resolve) => setImmediate(resolve));

    const template = buildFromTemplate.mock.calls.at(-1)?.[0] ?? [];
    const item = template.find(
      (entry: { label?: string }) => entry.label === "Restart to Install Update (1.2.3)",
    );
    expect(item).toBeDefined();
    item.click();
    expect(quitAndInstallUpdate).toHaveBeenCalledTimes(1);

    jest.mocked(getDownloadedUpdateVersion).mockReturnValue(null);
  });

  test("subscribes to update downloads once across tray recreation", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });

    await createTray();
    await createTray();
    expect(updaterEvents.listenerCount("downloaded")).toBe(1);

    cleanupTrayEvents();
    expect(updaterEvents.listenerCount("downloaded")).toBe(0);
  });
});
