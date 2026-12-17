/**
 * Main process lifecycle regression tests.
 *
 * Pins the contract between `main.ts` and the Electron `app` module:
 * which events are subscribed, what each handler does on quit, second
 * instance, activation, and unhandled errors. Electron 36+ tightened
 * `before-quit` semantics and renamed several `app` events; this suite
 * locks current behavior so the migration surfaces breakage.
 */

const electronMock = jest.requireActual("../__mocks__/electron");

jest.mock("electron", () => electronMock);

jest.mock("../logger", () => ({
  logMessage: jest.fn(),
  closeLogStream: jest.fn(),
  LOG_FILE: "/mock/userData/nodetool.log",
}));

jest.mock("../window", () => ({
  createWindow: jest.fn().mockReturnValue({
    on: jest.fn(),
    show: jest.fn(),
    focus: jest.fn(),
    isDestroyed: jest.fn().mockReturnValue(false),
    webContents: { send: jest.fn() },
    loadURL: jest.fn(),
  }),
  forceQuit: jest.fn(),
  handleActivation: jest.fn(),
}));

jest.mock("../updater", () => ({
  setupAutoUpdater: jest.fn(),
  hasDownloadedUpdate: jest.fn().mockReturnValue(false),
  willInstallOnQuit: jest.fn().mockReturnValue(false),
  installPendingOptInUpdateOnQuit: jest.fn().mockReturnValue(false),
  disableInstallOnQuitForShutdown: jest.fn(),
  resetQuitInstallLockForRecovery: jest.fn(),
  isQuittingForUpdate: jest.fn().mockReturnValue(false),
  setBeforeUpdateQuitHandler: jest.fn(),
  setUpdateInstallFailedHandler: jest.fn(),
  stopBundledInstallProcessesForUpdate: jest
    .fn()
    .mockResolvedValue({ ok: true, remainingPids: [] }),
}));

jest.mock("../server", () => ({
  initializeBackendServer: jest.fn().mockResolvedValue(undefined),
  stopServer: jest.fn().mockResolvedValue(undefined),
  resetServerShutdownForRecovery: jest.fn(),
  serverState: { status: "idle", initialURL: "http://127.0.0.1:7777" },
}));

jest.mock("../python", () => ({
  verifyApplicationPaths: jest.fn().mockResolvedValue({ errors: [] }),
  isCondaEnvironmentInstalled: jest.fn().mockResolvedValue(true),
}));

jest.mock("../events", () => ({
  emitBootMessage: jest.fn(),
}));

jest.mock("../keychainPrompt", () => ({
  showKeychainExplanationIfNeeded: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../tray", () => ({
  createTray: jest.fn().mockResolvedValue({}),
  cleanupTrayEvents: jest.fn(),
}));

jest.mock("../ipc", () => ({
  initializeIpcHandlers: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../menu", () => ({
  buildMenu: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../packageManager", () => ({
  checkForPackageUpdates: jest.fn().mockResolvedValue([]),
  installExpectedPackages: jest.fn().mockResolvedValue({
    success: true,
    packagesUpdated: 0,
    packagesChecked: 0,
    failures: [],
  }),
  checkExpectedPackageVersions: jest.fn().mockResolvedValue([]),
}));

jest.mock("../settings", () => ({
  updateSetting: jest.fn(),
  readSettingsAsync: jest.fn().mockResolvedValue({ windowCloseAction: "ask" }),
}));

jest.mock("../devMode", () => ({
  isElectronDevMode: jest.fn().mockReturnValue(false),
  getWebDevServerUrl: jest.fn().mockReturnValue("http://127.0.0.1:3000"),
}));

jest.mock("../vstHost", () => ({
  disposeVstHost: jest.fn(),
  disposeVstHostAsync: jest.fn().mockResolvedValue(undefined),
  resetVstHostShutdown: jest.fn(),
}));

jest.mock("../cloudAccount", () => ({
  disposeCloudAccount: jest.fn(),
  disposeCloudAccountAsync: jest.fn().mockResolvedValue(undefined),
  getCloudAccount: jest.fn(),
  handleCloudMediaScheme: jest.fn(),
  registerCloudMediaScheme: jest.fn(),
  resetCloudAccountShutdown: jest.fn(),
}));

jest.mock("../cloudWindowHost", () => ({
  disposeCloudWindow: jest.fn(),
  hasOpenCloudWindow: jest.fn().mockReturnValue(false),
  flushCloudWindowForQuit: jest.fn().mockResolvedValue(true),
}));

type EventHandler = (...args: unknown[]) => void | Promise<void>;

describe("main.ts lifecycle wiring", () => {
  let appOn: jest.Mock;
  let processOn: jest.SpyInstance;
  const appHandlers: Record<string, EventHandler> = {};
  const processHandlers: Record<string, EventHandler> = {};

  beforeAll(() => {
    process.env.NODE_ENV = "test";

    // Capture handler registrations *before* main.ts runs.
    appOn = jest.mocked(electronMock.app.on);
    appOn.mockImplementation((event: string, handler: EventHandler) => {
      appHandlers[event] = handler;
      return electronMock.app;
    });

    processOn = jest
      .spyOn(process, "on")
      .mockImplementation((event: string | symbol, handler: EventHandler) => {
        processHandlers[String(event)] = handler;
        return process;
      });

    // Importing main.ts registers all top-level lifecycle handlers as a side effect.
    require("../main");
  });

  afterAll(() => {
    processOn.mockRestore();
  });

  test("registers the app lifecycle events the migration must preserve", () => {
    // Electron 36/37/38/39 keep these names — pin them so a rename surfaces.
    expect(appHandlers).toHaveProperty("ready");
    expect(appHandlers).toHaveProperty("before-quit");
    expect(appHandlers).toHaveProperty("window-all-closed");
    expect(appHandlers).toHaveProperty("activate");
    expect(appHandlers).toHaveProperty("will-quit");
  });

  test("registers process-level error handlers (uncaught + unhandledRejection)", () => {
    expect(processHandlers).toHaveProperty("uncaughtException");
    expect(processHandlers).toHaveProperty("unhandledRejection");
  });

  describe("before-quit handler", () => {
    test("holds the quit until the backend stops, then quits once", async () => {
      const { stopServer } = require("../server");
      jest.mocked(stopServer).mockClear();
      let finishStop: () => void = () => undefined;
      jest
        .mocked(stopServer)
        .mockReturnValueOnce(new Promise<void>((resolve) => (finishStop = resolve)));
      jest.mocked(electronMock.app.quit).mockClear();

      const firstEvent = { preventDefault: jest.fn() };
      await appHandlers["before-quit"](firstEvent);
      expect(firstEvent.preventDefault).toHaveBeenCalled();
      expect(stopServer).toHaveBeenCalledTimes(1);
      expect(stopServer).toHaveBeenCalledWith({ shutdown: true });
      expect(electronMock.app.quit).not.toHaveBeenCalled();

      finishStop();
      await new Promise((resolve) => setImmediate(resolve));
      expect(electronMock.app.quit).toHaveBeenCalledTimes(1);

      // The re-entrant before-quit from app.quit() lets the quit proceed.
      const secondEvent = { preventDefault: jest.fn() };
      await appHandlers["before-quit"](secondEvent);
      expect(secondEvent.preventDefault).not.toHaveBeenCalled();
      expect(stopServer).toHaveBeenCalledTimes(1);
    });

    test("registers a before-update-quit cleanup handler with the updater", () => {
      const { setBeforeUpdateQuitHandler } = require("../updater");
      expect(setBeforeUpdateQuitHandler).toHaveBeenCalledWith(expect.any(Function));
    });
  });

  describe("window-all-closed handler", () => {
    test("'quit' setting bypasses dialog and calls app.quit", async () => {
      const { readSettingsAsync } = require("../settings");
      jest.mocked(readSettingsAsync).mockResolvedValueOnce({
        windowCloseAction: "quit",
      });
      jest.mocked(electronMock.app.quit).mockClear();
      jest.mocked(electronMock.dialog.showMessageBox).mockClear();

      await appHandlers["window-all-closed"]();
      expect(electronMock.app.quit).toHaveBeenCalledTimes(1);
      expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
    });

    test("'background' setting keeps app running (no quit, no dialog)", async () => {
      const { readSettingsAsync } = require("../settings");
      jest.mocked(readSettingsAsync).mockResolvedValueOnce({
        windowCloseAction: "background",
      });
      jest.mocked(electronMock.app.quit).mockClear();
      jest.mocked(electronMock.dialog.showMessageBox).mockClear();

      await appHandlers["window-all-closed"]();
      expect(electronMock.app.quit).not.toHaveBeenCalled();
      expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
    });

    test("a restart into a downloaded update skips the dialog", async () => {
      const { isQuittingForUpdate } = require("../updater");
      jest.mocked(isQuittingForUpdate).mockReturnValueOnce(true);
      jest.mocked(electronMock.app.quit).mockClear();
      jest.mocked(electronMock.dialog.showMessageBox).mockClear();

      await appHandlers["window-all-closed"]();
      expect(electronMock.app.quit).not.toHaveBeenCalled();
      expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
    });

    test("'ask' setting opens a question dialog", async () => {
      const { readSettingsAsync } = require("../settings");
      jest.mocked(readSettingsAsync).mockResolvedValueOnce({
        windowCloseAction: "ask",
      });
      jest.mocked(electronMock.dialog.showMessageBox)
        .mockClear()
        .mockResolvedValueOnce({ response: 1, checkboxChecked: false });

      await appHandlers["window-all-closed"]();
      expect(electronMock.dialog.showMessageBox).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "question",
          buttons: ["Quit", "Keep Running in Background"],
        }),
      );
    });
  });

  describe("will-quit handler", () => {
    test("unregisters globalShortcut and tears down tray + log stream", () => {
      const { closeLogStream } = require("../logger");
      const { cleanupTrayEvents } = require("../tray");
      jest.mocked(electronMock.globalShortcut.unregisterAll).mockClear();
      jest.mocked(cleanupTrayEvents).mockClear();
      jest.mocked(closeLogStream).mockClear();

      appHandlers["will-quit"]();

      expect(electronMock.globalShortcut.unregisterAll).toHaveBeenCalledTimes(1);
      expect(cleanupTrayEvents).toHaveBeenCalledTimes(1);
      expect(closeLogStream).toHaveBeenCalledTimes(1);
    });
  });

  describe("activate handler", () => {
    test("delegates to handleActivation from window module", () => {
      const { handleActivation } = require("../window");
      jest.mocked(handleActivation).mockClear();

      appHandlers["activate"]();

      expect(handleActivation).toHaveBeenCalledTimes(1);
    });
  });
});

describe("production shutdown and update-install lifecycle (R1–R6, R8, R22)", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

  function deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  type AppEventHandler = (...args: unknown[]) => void | Promise<void>;

  interface IsolatedMainHarness {
    appHandlers: Record<string, AppEventHandler>;
    beforeUpdateQuit: () => Promise<boolean | void>;
    onUpdateInstallFailed: () => Promise<void> | void;
    mocks: {
      appQuit: jest.Mock;
      showMessageBoxSync: jest.Mock;
      getAllWindows: jest.Mock;
      stopServer: jest.Mock;
      initializeBackendServer: jest.Mock;
      resetServerShutdownForRecovery: jest.Mock;
      disposeVstHostAsync: jest.Mock;
      resetVstHostShutdown: jest.Mock;
      disposeCloudAccountAsync: jest.Mock;
      resetCloudAccountShutdown: jest.Mock;
      disposeCloudWindow: jest.Mock;
      hasOpenCloudWindow: jest.Mock;
      flushCloudWindowForQuit: jest.Mock;
      willInstallOnQuit: jest.Mock;
      isQuittingForUpdate: jest.Mock;
      installPendingOptInUpdateOnQuit: jest.Mock;
      disableInstallOnQuitForShutdown: jest.Mock;
      resetQuitInstallLockForRecovery: jest.Mock;
      stopBundledInstallProcessesForUpdate: jest.Mock;
    };
  }

  function createFakeDirtyWindow(options: { asyncCloseMs?: number; onClose?: (win: FakeWindow) => void } = {}) {
    const { EventEmitter } = require("events") as typeof import("events");
    class FakeBrowserWindow extends EventEmitter {
      destroyed = false;
      readonly isMinimized = jest.fn().mockReturnValue(false);
      readonly restore = jest.fn();
      readonly show = jest.fn();
      readonly focus = jest.fn();
      readonly webContents = Object.assign(new EventEmitter(), { id: 1 });

      isDestroyed(): boolean {
        return this.destroyed;
      }

      close(): void {
        if (options.onClose) {
          options.onClose(this);
          return;
        }
        const unloadEvent = { preventDefault: jest.fn() };
        this.webContents.emit("will-prevent-unload", unloadEvent);
        if (unloadEvent.preventDefault.mock.calls.length > 0) {
          if (options.asyncCloseMs !== undefined) {
            setTimeout(() => {
              this.destroyed = true;
              this.emit("closed");
            }, options.asyncCloseMs);
          } else {
            this.destroyed = true;
            this.emit("closed");
          }
        }
      }
    }
    return new FakeBrowserWindow();
  }

  type FakeWindow = ReturnType<typeof createFakeDirtyWindow>;

  function loadIsolatedMain(platform: NodeJS.Platform = "win32"): IsolatedMainHarness {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    process.env.NODE_ENV = "test";

    const appHandlers: Record<string, AppEventHandler> = {};
    let capturedBeforeUpdateQuit: (() => Promise<boolean | void>) | null = null;
    let capturedOnInstallFailed: (() => Promise<void> | void) | null = null;

    const serverMod = require("../server");
    const updaterMod = require("../updater");
    const vstMod = require("../vstHost");
    const cloudMod = require("../cloudAccount");
    const cloudWinMod = require("../cloudWindowHost");

    const appQuit = jest.mocked(electronMock.app.quit);
    const showMessageBoxSync = jest.fn().mockReturnValue(1);
    const getAllWindows = jest.fn().mockReturnValue([]);
    (electronMock.dialog as { showMessageBoxSync?: jest.Mock }).showMessageBoxSync =
      showMessageBoxSync;
    (electronMock.BrowserWindow as unknown as { getAllWindows?: jest.Mock }).getAllWindows =
      getAllWindows;

    appQuit.mockReset();
    jest.mocked(electronMock.app.on).mockImplementation(
      (event: string, handler: AppEventHandler) => {
        appHandlers[event] = handler;
        return electronMock.app;
      },
    );

    const stopServer = jest.mocked(serverMod.stopServer);
    const initializeBackendServer = jest.mocked(serverMod.initializeBackendServer);
    const resetServerShutdownForRecovery = jest.mocked(serverMod.resetServerShutdownForRecovery);
    const disposeVstHostAsync = jest.mocked(vstMod.disposeVstHostAsync);
    const resetVstHostShutdown = jest.mocked(vstMod.resetVstHostShutdown);
    const disposeCloudAccountAsync = jest.mocked(cloudMod.disposeCloudAccountAsync);
    const resetCloudAccountShutdown = jest.mocked(cloudMod.resetCloudAccountShutdown);
    const disposeCloudWindow = jest.mocked(cloudWinMod.disposeCloudWindow);
    const hasOpenCloudWindow = jest.mocked(cloudWinMod.hasOpenCloudWindow);
    const flushCloudWindowForQuit = jest.mocked(cloudWinMod.flushCloudWindowForQuit);
    const willInstallOnQuit = jest.mocked(updaterMod.willInstallOnQuit);
    let simulatedQuittingForUpdate = false;
    const isQuittingForUpdate = jest.mocked(updaterMod.isQuittingForUpdate);
    const installPendingOptInUpdateOnQuit = jest.mocked(
      updaterMod.installPendingOptInUpdateOnQuit,
    );
    const disableInstallOnQuitForShutdown = jest.mocked(
      updaterMod.disableInstallOnQuitForShutdown,
    );
    const resetQuitInstallLockForRecovery = jest.mocked(
      updaterMod.resetQuitInstallLockForRecovery,
    );
    const stopBundledInstallProcessesForUpdate = jest.mocked(
      updaterMod.stopBundledInstallProcessesForUpdate,
    );

    stopServer.mockReset().mockResolvedValue(undefined);
    initializeBackendServer.mockReset().mockResolvedValue(undefined);
    resetServerShutdownForRecovery.mockReset();
    disposeVstHostAsync.mockReset().mockResolvedValue(undefined);
    resetVstHostShutdown.mockReset();
    disposeCloudAccountAsync.mockReset().mockResolvedValue(undefined);
    resetCloudAccountShutdown.mockReset();
    disposeCloudWindow.mockReset();
    hasOpenCloudWindow.mockReset().mockReturnValue(false);
    flushCloudWindowForQuit.mockReset().mockResolvedValue(true);
    willInstallOnQuit.mockReset().mockReturnValue(false);
    isQuittingForUpdate.mockReset().mockImplementation(() => simulatedQuittingForUpdate);
    installPendingOptInUpdateOnQuit.mockReset().mockReturnValue(false);
    disableInstallOnQuitForShutdown.mockReset();
    resetQuitInstallLockForRecovery.mockReset();
    stopBundledInstallProcessesForUpdate
      .mockReset()
      .mockResolvedValue({ ok: true, remainingPids: [] });

    jest.mocked(updaterMod.setBeforeUpdateQuitHandler).mockImplementation((cb: (() => Promise<boolean | void>) | null) => {
      capturedBeforeUpdateQuit = cb;
    });
    jest.mocked(updaterMod.setUpdateInstallFailedHandler).mockImplementation((cb: (() => Promise<void> | void) | null) => {
      capturedOnInstallFailed = cb;
    });

    const processOnSpy = jest.spyOn(process, "on").mockImplementation(() => process);
    try {
      jest.isolateModules(() => {
        require("../main");
      });
    } finally {
      processOnSpy.mockRestore();
    }

    expect(capturedBeforeUpdateQuit).not.toBeNull();
    expect(capturedOnInstallFailed).not.toBeNull();

    return {
      appHandlers,
      beforeUpdateQuit: async () => {
        simulatedQuittingForUpdate = true;
        try {
          return await capturedBeforeUpdateQuit!();
        } finally {
          simulatedQuittingForUpdate = false;
        }
      },
      onUpdateInstallFailed: () => {
        simulatedQuittingForUpdate = false;
        return capturedOnInstallFailed!();
      },
      mocks: {
        appQuit,
        showMessageBoxSync,
        getAllWindows,
        stopServer,
        initializeBackendServer,
        resetServerShutdownForRecovery,
        disposeVstHostAsync,
        resetVstHostShutdown,
        disposeCloudAccountAsync,
        resetCloudAccountShutdown,
        disposeCloudWindow,
        hasOpenCloudWindow,
        flushCloudWindowForQuit,
        willInstallOnQuit,
        isQuittingForUpdate,
        installPendingOptInUpdateOnQuit,
        disableInstallOnQuitForShutdown,
        resetQuitInstallLockForRecovery,
        stopBundledInstallProcessesForUpdate,
      },
    };
  }

  afterEach(() => {
    jest.useRealTimers();
    if (originalPlatform) {
      Object.defineProperty(process, "platform", originalPlatform);
    }
  });

  test("R22: production beforeUpdateQuit callback awaits backend, both helpers, then Windows sweep in order", async () => {
    const h = loadIsolatedMain("win32");
    const order: string[] = [];
    const serverD = deferred<void>();
    const vstD = deferred<void>();
    const cloudD = deferred<void>();
    const sweepD = deferred<{ ok: boolean; remainingPids: number[] }>();

    h.mocks.stopServer.mockImplementation(() => {
      order.push("stopServer:start");
      return serverD.promise.then(() => {
        order.push("stopServer:done");
      });
    });
    h.mocks.disposeVstHostAsync.mockImplementation(() => {
      order.push("vst:start");
      return vstD.promise.then(() => {
        order.push("vst:done");
      });
    });
    h.mocks.disposeCloudAccountAsync.mockImplementation(() => {
      order.push("cloud:start");
      return cloudD.promise.then(() => {
        order.push("cloud:done");
      });
    });
    h.mocks.stopBundledInstallProcessesForUpdate.mockImplementation(() => {
      order.push("sweep:start");
      return sweepD.promise.then((r) => {
        order.push("sweep:done");
        return r;
      });
    });

    let callbackDone = false;
    const installPrep = h.beforeUpdateQuit().then((proceed) => {
      callbackDone = true;
      order.push("callback:done");
      return proceed;
    });

    await Promise.resolve();
    expect(h.mocks.stopServer).toHaveBeenCalledWith({ shutdown: true });
    expect(h.mocks.disposeVstHostAsync).toHaveBeenCalledWith({ shutdown: true });
    expect(h.mocks.disposeCloudAccountAsync).toHaveBeenCalledWith({ shutdown: true });
    expect(h.mocks.stopBundledInstallProcessesForUpdate).not.toHaveBeenCalled();

    // Premature before-quit while services are still stopping must be held
    const midQuit = { preventDefault: jest.fn() };
    h.appHandlers["before-quit"](midQuit);
    expect(midQuit.preventDefault).toHaveBeenCalledTimes(1);

    serverD.resolve();
    vstD.resolve();
    await new Promise((r) => setImmediate(r));
    // Still waiting for cloud account helper before sweep starts
    expect(h.mocks.stopBundledInstallProcessesForUpdate).not.toHaveBeenCalled();

    cloudD.resolve();
    await new Promise((r) => setImmediate(r));
    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
    expect(callbackDone).toBe(false);

    // Premature before-quit while Windows sweep is still running must STILL be held
    const midSweepQuit = { preventDefault: jest.fn() };
    h.appHandlers["before-quit"](midSweepQuit);
    expect(midSweepQuit.preventDefault).toHaveBeenCalledTimes(1);

    sweepD.resolve({ ok: true, remainingPids: [] });
    await expect(installPrep).resolves.toBe(true);
    expect(order.indexOf("cloud:done")).toBeLessThan(order.indexOf("sweep:start"));
    expect(order.indexOf("sweep:done")).toBeLessThan(order.indexOf("callback:done"));

    // Final before-quit after cleanup completed is allowed to proceed
    const finalQuit = { preventDefault: jest.fn() };
    h.appHandlers["before-quit"](finalQuit);
    expect(finalQuit.preventDefault).not.toHaveBeenCalled();
  });

  test("R1: aborts update install before stopping backend or helpers when a dirty window cancels close or cloud draft flush times out", async () => {
    const h = loadIsolatedMain("win32");
    const win = createFakeDirtyWindow();
    h.mocks.getAllWindows.mockReturnValue([win]);
    h.mocks.hasOpenCloudWindow.mockReturnValue(true);

    // User clicks Cancel (button 1) on unsaved changes dialog
    h.mocks.showMessageBoxSync.mockReturnValueOnce(1);
    const cancelled = await h.beforeUpdateQuit();
    expect(cancelled).toBe(false);
    expect(win.isDestroyed()).toBe(false);
    expect(h.mocks.flushCloudWindowForQuit).not.toHaveBeenCalled();
    expect(h.mocks.stopServer).not.toHaveBeenCalled();
    expect(h.mocks.disposeVstHostAsync).not.toHaveBeenCalled();
    expect(h.mocks.disposeCloudAccountAsync).not.toHaveBeenCalled();
    expect(h.mocks.stopBundledInstallProcessesForUpdate).not.toHaveBeenCalled();

    // Cloud draft timeout aborts update without stopping backend
    const winForCloudTimeout = createFakeDirtyWindow();
    h.mocks.getAllWindows.mockReturnValue([winForCloudTimeout]);
    h.mocks.showMessageBoxSync.mockReturnValueOnce(0);
    h.mocks.flushCloudWindowForQuit.mockResolvedValueOnce(false);
    const cloudTimedOut = await h.beforeUpdateQuit();
    expect(cloudTimedOut).toBe(false);
    expect(h.mocks.flushCloudWindowForQuit).toHaveBeenCalledWith({ abortOnFailure: true });
    expect(jest.requireMock("electron").dialog.showErrorBox).toHaveBeenCalledWith(
      "Cloud drafts could not be saved",
      "NodeTool is still running. Save your changes in the cloud window, then try quitting or restarting again.",
    );
    expect(h.mocks.stopServer).not.toHaveBeenCalled();

    // User clicks Discard and Restart (button 0) and cloud flushes cleanly: flushes BEFORE stopping backend
    const sequence: string[] = [];
    const winApproved = createFakeDirtyWindow();
    h.mocks.getAllWindows.mockReturnValue([winApproved]);
    h.mocks.flushCloudWindowForQuit.mockImplementation(async () => {
      sequence.push("flushCloud");
      h.mocks.hasOpenCloudWindow.mockReturnValue(false);
      return true;
    });
    h.mocks.disposeCloudWindow.mockImplementation(() => {
      sequence.push("disposeCloudWindow");
    });
    h.mocks.stopServer.mockImplementation(async () => {
      sequence.push("stopServer");
    });
    h.mocks.disposeCloudAccountAsync.mockImplementation(async () => {
      sequence.push("disposeCloudAccount");
    });
    h.mocks.showMessageBoxSync.mockReturnValueOnce(0);

    const approved = await h.beforeUpdateQuit();
    expect(approved).toBe(true);
    expect(winApproved.isDestroyed()).toBe(true);
    expect(sequence.indexOf("flushCloud")).toBeLessThan(sequence.indexOf("disposeCloudWindow"));
    expect(sequence.indexOf("disposeCloudWindow")).toBeLessThan(sequence.indexOf("stopServer"));
    expect(sequence.indexOf("disposeCloudWindow")).toBeLessThan(
      sequence.indexOf("disposeCloudAccount"),
    );
  });

  test("R1: pauses close timeout during modal unsaved-changes dialog so confirming after >5s still installs", async () => {
    jest.useFakeTimers();
    const h = loadIsolatedMain("win32");
    const win = createFakeDirtyWindow({ asyncCloseMs: 50 });
    h.mocks.getAllWindows.mockReturnValue([win]);

    h.mocks.showMessageBoxSync.mockImplementationOnce(() => {
      // User takes longer than WINDOW_CLOSE_TIMEOUT_MS (5s) to click Discard and Restart.
      jest.advanceTimersByTime(10_000);
      return 0;
    });

    const prep = h.beforeUpdateQuit();
    await jest.advanceTimersByTimeAsync(50);
    await expect(prep).resolves.toBe(true);
    expect(win.isDestroyed()).toBe(true);
    expect(h.mocks.stopServer).toHaveBeenCalledTimes(1);
    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
  });

  test("R2: concurrent before-quit during renderer approval holds without starting shutdown independently", async () => {
    const h = loadIsolatedMain("win32");
    let finishWindowClose: (closed: boolean) => void = () => {};
    const win = createFakeDirtyWindow({
      onClose: (w) => {
        finishWindowClose = (closed: boolean) => {
          if (closed) {
            w.destroyed = true;
            w.emit("closed");
          } else {
            w.webContents.emit("will-prevent-unload", { preventDefault: jest.fn() });
          }
        };
      },
    });
    h.mocks.getAllWindows.mockReturnValue([win]);
    h.mocks.showMessageBoxSync.mockReturnValue(1);

    // Explicit update install starts waiting on renderer approval
    const updatePrep = h.beforeUpdateQuit();

    // Concurrent normal quit arrives while user is still deciding
    const concurrentQuit = { preventDefault: jest.fn() };
    h.appHandlers["before-quit"](concurrentQuit);
    expect(concurrentQuit.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.mocks.stopServer).not.toHaveBeenCalled();

    // User cancels closing the dirty window -> update aborts and backend stays running
    finishWindowClose(false);
    await expect(updatePrep).resolves.toBe(false);
    expect(h.mocks.stopServer).not.toHaveBeenCalled();
    expect(h.mocks.appQuit).not.toHaveBeenCalled();
  });

  test("R2: explicit restart joining a normal before-quit shares its renderer approval gate", async () => {
    const h = loadIsolatedMain("win32");
    let finishWindowClose: (closed: boolean) => void = () => {};
    const win = createFakeDirtyWindow({
      onClose: (w) => {
        finishWindowClose = (closed: boolean) => {
          if (closed) {
            w.destroyed = true;
            w.emit("closed");
          } else {
            w.webContents.emit("will-prevent-unload", { preventDefault: jest.fn() });
          }
        };
      },
    });
    h.mocks.getAllWindows.mockReturnValue([win]);
    h.mocks.showMessageBoxSync.mockReturnValue(1);

    // Normal quit starts first while a dirty window is open
    const quitEvent = { preventDefault: jest.fn() };
    h.appHandlers["before-quit"](quitEvent);
    expect(quitEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.mocks.stopServer).not.toHaveBeenCalled();

    // Explicit update restart joins while approval is still pending
    const updatePrep = h.beforeUpdateQuit();
    expect(h.mocks.stopServer).not.toHaveBeenCalled();

    // User approves closing -> single shutdown + Windows sweep runs, no racing app.quit()
    finishWindowClose(true);
    await expect(updatePrep).resolves.toBe(true);
    expect(h.mocks.stopServer).toHaveBeenCalledTimes(1);
    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
    expect(h.mocks.appQuit).not.toHaveBeenCalled();
  });

  test("R2: concurrent explicit update install joins in-progress normal quit and completes Windows sweep once", async () => {
    const h = loadIsolatedMain("win32");
    const serverD = deferred<void>();
    const sweepD = deferred<{ ok: boolean; remainingPids: number[] }>();

    h.mocks.stopServer.mockReturnValue(serverD.promise);
    h.mocks.stopBundledInstallProcessesForUpdate.mockReturnValue(sweepD.promise);

    // Normal quit starts first
    const quitEvent = { preventDefault: jest.fn() };
    h.appHandlers["before-quit"](quitEvent);
    expect(quitEvent.preventDefault).toHaveBeenCalledTimes(1);

    // User clicks update notification while backend stop is still pending
    let updateReady = false;
    const updatePrep = h.beforeUpdateQuit().then((res) => {
      updateReady = true;
      return res;
    });

    await new Promise((r) => setImmediate(r));
    expect(updateReady).toBe(false);
    expect(h.mocks.stopServer).toHaveBeenCalledTimes(1);

    serverD.resolve();
    await new Promise((r) => setImmediate(r));
    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
    expect(updateReady).toBe(false);

    sweepD.resolve({ ok: true, remainingPids: [] });
    await expect(updatePrep).resolves.toBe(true);
    // Normal before-quit must not race with an extra app.quit() once explicit install took over
    expect(h.mocks.appQuit).not.toHaveBeenCalled();
    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
  });

  test("R3: Windows sweep gets its own bounded phase AFTER backend stop timeout", async () => {
    jest.useFakeTimers();
    const h = loadIsolatedMain("win32");
    const sweepD = deferred<{ ok: boolean; remainingPids: number[] }>();

    // Backend stop hangs forever
    h.mocks.stopServer.mockReturnValue(new Promise<void>(() => {}));
    h.mocks.stopBundledInstallProcessesForUpdate.mockReturnValue(sweepD.promise);

    let done = false;
    const prep = h.beforeUpdateQuit().then((res) => {
      done = true;
      return res;
    });

    // Advance past the 10s backend stop timeout
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
    // Must NOT have released NSIS while sweep is still running
    expect(done).toBe(false);

    sweepD.resolve({ ok: true, remainingPids: [] });
    await expect(prep).resolves.toBe(true);
    expect(done).toBe(true);
  });

  test("R4 & R5: normal quit evaluates willInstallOnQuit after backend stops and skips sweep on opt-out", async () => {
    // Case A (R4): download completes during backend stop -> sweep runs
    const hLate = loadIsolatedMain("win32");
    const serverLate = deferred<void>();
    hLate.mocks.stopServer.mockReturnValue(serverLate.promise);
    hLate.mocks.willInstallOnQuit.mockReturnValue(false);

    hLate.appHandlers["before-quit"]({ preventDefault: jest.fn() });
    // Download completes while backend is stopping
    hLate.mocks.willInstallOnQuit.mockReturnValue(true);
    serverLate.resolve();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(hLate.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
    expect(hLate.mocks.disableInstallOnQuitForShutdown).not.toHaveBeenCalled();
    expect(hLate.mocks.appQuit).toHaveBeenCalledTimes(1);

    // Case B (R5): willInstallOnQuit stays false (e.g. manual opt-out) -> sweep skipped & install-on-quit locked out
    const hOptOut = loadIsolatedMain("win32");
    hOptOut.mocks.willInstallOnQuit.mockReturnValue(false);
    hOptOut.appHandlers["before-quit"]({ preventDefault: jest.fn() });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(hOptOut.mocks.stopBundledInstallProcessesForUpdate).not.toHaveBeenCalled();
    expect(hOptOut.mocks.disableInstallOnQuitForShutdown).toHaveBeenCalledTimes(1);
    expect(hOptOut.mocks.appQuit).toHaveBeenCalledTimes(1);
  });

  test("R7: blocks NSIS on Windows cleanup failure during explicit install and disables install-on-quit on normal quit", async () => {
    // Explicit install throws so quitAndInstallUpdate aborts NSIS and runs recovery
    const hExplicit = loadIsolatedMain("win32");
    hExplicit.mocks.stopBundledInstallProcessesForUpdate.mockResolvedValue({
      ok: false,
      remainingPids: [4321],
      error: "Processes still running under resources directory: 4321",
    });
    await expect(hExplicit.beforeUpdateQuit()).rejects.toThrow(/4321/);

    // Normal quit disables install-on-quit when sweep fails, then exits normally
    const hNormal = loadIsolatedMain("win32");
    hNormal.mocks.willInstallOnQuit.mockReturnValue(true);
    hNormal.mocks.stopBundledInstallProcessesForUpdate.mockResolvedValue({
      ok: false,
      remainingPids: [9876],
      error: "Processes still running under resources directory: 9876",
    });
    hNormal.appHandlers["before-quit"]({ preventDefault: jest.fn() });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(hNormal.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
    expect(hNormal.mocks.disableInstallOnQuitForShutdown).toHaveBeenCalledTimes(1);
    expect(hNormal.mocks.appQuit).toHaveBeenCalledTimes(1);
  });

  test("N1: normal Linux quit preserves auto-install on quit and never calls disableInstallOnQuitForShutdown", async () => {
    const h = loadIsolatedMain("linux");
    h.mocks.willInstallOnQuit.mockReturnValue(true);

    h.appHandlers["before-quit"]({ preventDefault: jest.fn() });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(h.mocks.stopServer).toHaveBeenCalledWith({ shutdown: true });
    expect(h.mocks.stopBundledInstallProcessesForUpdate).not.toHaveBeenCalled();
    expect(h.mocks.disableInstallOnQuitForShutdown).not.toHaveBeenCalled();
    expect(h.mocks.appQuit).toHaveBeenCalledTimes(1);
  });

  test("N2: normal quit invokes installPendingOptInUpdateOnQuit after sweep instead of plain app.quit", async () => {
    const h = loadIsolatedMain("win32");
    h.mocks.willInstallOnQuit.mockReturnValue(true);
    h.mocks.installPendingOptInUpdateOnQuit.mockReturnValue(true);

    h.appHandlers["before-quit"]({ preventDefault: jest.fn() });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
    expect(h.mocks.installPendingOptInUpdateOnQuit).toHaveBeenCalledTimes(1);
    expect(h.mocks.appQuit).not.toHaveBeenCalled();
  });

  test("R8 & N3: recovery handler disposes CloudWindow, resets shutdown latches, and restarts backend after install failure", async () => {
    const h = loadIsolatedMain("win32");

    await expect(h.beforeUpdateQuit()).resolves.toBe(true);
    expect(h.mocks.stopServer).toHaveBeenCalledTimes(1);
    expect(h.mocks.disposeCloudWindow).toHaveBeenCalledTimes(1);

    await h.onUpdateInstallFailed();
    expect(h.mocks.disposeCloudWindow).toHaveBeenCalledTimes(2);
    expect(h.mocks.resetServerShutdownForRecovery).toHaveBeenCalledTimes(1);
    expect(h.mocks.resetVstHostShutdown).toHaveBeenCalledTimes(1);
    expect(h.mocks.resetCloudAccountShutdown).toHaveBeenCalledTimes(1);
    expect(h.mocks.resetQuitInstallLockForRecovery).toHaveBeenCalledTimes(1);
    expect(h.mocks.initializeBackendServer).toHaveBeenCalledTimes(1);

    // Subsequent normal quit again holds and stops backend cleanly
    const nextQuit = { preventDefault: jest.fn() };
    h.appHandlers["before-quit"](nextQuit);
    expect(nextQuit.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.mocks.stopServer).toHaveBeenCalledTimes(2);
  });

  test("N3: cloudWindowHost binds to the fresh signed-in CloudAccount after disposeCloudWindow recovery", () => {
    const actualCloudWindowHost = jest.requireActual(
      "../cloudWindowHost",
    ) as typeof import("../cloudWindowHost");
    const cloudMod = require("../cloudAccount");
    const windowMod = require("../window");

    const signedOutAccount = {
      state: () => ({
        available: false,
        state: "signedOut" as const,
        displayName: "",
        accountId: "",
        serverOrigin: "",
        serverEndPending: false,
        cloudAvailable: false,
        keychainAvailable: true,
        message: "",
      }),
      onStateChange: jest.fn(() => () => {}),
    };
    const freshSignedInAccount = {
      state: () => ({
        available: true,
        state: "signedIn" as const,
        displayName: "Ada",
        accountId: "u1",
        serverOrigin: "https://api.nodetool.ai",
        serverEndPending: false,
        cloudAvailable: true,
        keychainAvailable: true,
        message: "",
      }),
      onStateChange: jest.fn(() => () => {}),
    };

    windowMod.createCloudBrowserWindow = jest.fn(() => ({
      webContents: { id: 77, send: jest.fn() },
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: jest.fn(),
      show: jest.fn(),
      focus: jest.fn(),
      destroy: jest.fn(),
      loadURL: jest.fn().mockResolvedValue(undefined),
      on: jest.fn(),
    }));
    windowMod.webAppUrl = jest.fn(() => "http://127.0.0.1:7777");

    jest.mocked(cloudMod.getCloudAccount).mockReturnValueOnce(signedOutAccount);
    const first = actualCloudWindowHost.getCloudWindow();
    expect(first.open({ type: "workflow", id: "w1" })).toEqual({
      ok: false,
      error: "SIGNED_OUT",
    });

    // Recovery disposes CloudWindow so next getCloudWindow() binds to the new signed-in account
    actualCloudWindowHost.disposeCloudWindow();
    jest.mocked(cloudMod.getCloudAccount).mockReturnValueOnce(freshSignedInAccount);
    const recovered = actualCloudWindowHost.getCloudWindow();
    expect(recovered.open({ type: "workflow", id: "w1" })).toEqual({ ok: true });
    actualCloudWindowHost.disposeCloudWindow();
  });

  test("R3: explicit Windows update install never auto-retries a timed-out sweep within the same shutdown", async () => {
    const h = loadIsolatedMain("win32");
    h.mocks.stopBundledInstallProcessesForUpdate
      .mockResolvedValueOnce({
        ok: false,
        remainingPids: [],
        error: "Timed out after 5000ms stopping bundled processes",
      })
      .mockResolvedValueOnce({
        ok: true,
        remainingPids: [],
      });

    await expect(h.beforeUpdateQuit()).rejects.toThrow(
      /Windows pre-update process cleanup failed.*Timed out after 5000ms/,
    );
    // Must only invoke the sweep once — not auto-retry inside beginShutdown().then()
    expect(h.mocks.stopBundledInstallProcessesForUpdate).toHaveBeenCalledTimes(1);
  });

  test("M1: install failure arriving during cloud draft flush preserves live cloud window and skips beginShutdown", async () => {
    const h = loadIsolatedMain("darwin");
    const flushGate = deferred<boolean>();
    h.mocks.hasOpenCloudWindow.mockReturnValue(true);
    h.mocks.flushCloudWindowForQuit.mockReturnValueOnce(flushGate.promise);

    const pendingUpdateQuit = h.beforeUpdateQuit();
    await Promise.resolve();
    expect(h.mocks.flushCloudWindowForQuit).toHaveBeenCalledTimes(1);
    expect(h.mocks.stopServer).not.toHaveBeenCalled();

    // Updater error fires before beginShutdown() has started
    await h.onUpdateInstallFailed();
    // Live cloud window must NOT be destroyed because shutdown never started
    expect(h.mocks.disposeCloudWindow).not.toHaveBeenCalled();
    expect(h.mocks.initializeBackendServer).not.toHaveBeenCalled();

    // Cloud flush subsequently resolves true, but beforeUpdateQuit must abort cleanly
    flushGate.resolve(true);
    await expect(pendingUpdateQuit).resolves.toBe(false);
    expect(h.mocks.stopServer).not.toHaveBeenCalled();
    expect(h.mocks.disposeCloudWindow).not.toHaveBeenCalled();
  });
});
