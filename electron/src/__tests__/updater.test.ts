/**
 * @fileoverview Tests for the auto-updater module
 *
 * Tests the hardened auto-updater logic that:
 * - Skips auto-update in development mode
 * - Gracefully handles missing app-update.yml file
 * - Logs warnings instead of crashing
 * - Requires opt-in via settings (auto-updates are disabled by default)
 */

// Mock electron-updater module
const mockAutoUpdater = {
  setFeedURL: jest.fn(),
  checkForUpdates: jest.fn().mockResolvedValue(undefined),
  quitAndInstall: jest.fn(),
  on: jest.fn(),
  logger: null,
  channel: "latest",
  allowPrerelease: false,
  allowDowngrade: false,
  autoDownload: true,
  autoInstallOnAppQuit: true,
  disableDifferentialDownload: false,
};

jest.mock("electron-updater", () => ({
  autoUpdater: mockAutoUpdater,
}));

jest.mock("electron-log", () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

// Mock electron module
jest.mock("electron", () => ({
  app: {
    isPackaged: false,
    getPath: jest.fn().mockReturnValue("/mock/path"),
    getVersion: jest.fn().mockReturnValue("1.0.0"),
  },
}));

// Mock fs module to control file existence
const mockExistsSync = jest.fn().mockReturnValue(true);
jest.mock("fs", () => ({
  existsSync: mockExistsSync,
}));

// Mock the logger module
const mockLogMessage = jest.fn();
jest.mock("../logger", () => ({
  logMessage: mockLogMessage,
}));

jest.mock("../types.d", () => ({
  IpcChannels: {
    UPDATE_AVAILABLE: "update-available",
    UPDATE_PROGRESS: "update-progress",
    UPDATE_STATE_CHANGED: "update-state-changed",
  },
}));

// Mock state module
jest.mock("../state", () => ({
  getMainWindow: jest.fn().mockReturnValue(null),
}));

// Mock settings module to control auto-updates setting
const mockReadSettings = jest.fn().mockReturnValue({ autoUpdatesEnabled: true });
const mockReadSettingsAsync = jest.fn().mockResolvedValue({ autoUpdatesEnabled: true });
const mockGetUpdateChannel = jest.fn().mockReturnValue("latest");
const mockGetDefaultUpdateChannel = jest.fn((version: string) =>
  /-nightly\.\d{8}\.\d+$/.test(version) ? "nightly" : "latest"
);
jest.mock("../settings", () => ({
  readSettings: mockReadSettings,
  readSettingsAsync: mockReadSettingsAsync,
  getUpdateChannel: mockGetUpdateChannel,
  getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
}));

// Store original process.resourcesPath
const originalResourcesPath = process.resourcesPath;

describe("Auto-updater Module", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Reset the mocks (mockReset clears any unconsumed *Once queues)
    mockExistsSync.mockReturnValue(true);
    mockAutoUpdater.checkForUpdates.mockReset();
    mockAutoUpdater.checkForUpdates.mockResolvedValue(undefined);
    mockAutoUpdater.quitAndInstall.mockReset();
    mockAutoUpdater.channel = "latest";
    mockAutoUpdater.allowPrerelease = false;
    mockAutoUpdater.allowDowngrade = false;
    mockAutoUpdater.autoDownload = true;
    mockAutoUpdater.autoInstallOnAppQuit = true;
    mockAutoUpdater.disableDifferentialDownload = false;
    mockGetUpdateChannel.mockReturnValue("latest");
    // Default to auto-updates enabled for backward-compatible tests
    mockReadSettings.mockReturnValue({ autoUpdatesEnabled: true });
    mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });
    // Set a mock resourcesPath
    Object.defineProperty(process, "resourcesPath", {
      value: "/mock/resources",
      configurable: true,
    });
  });

  afterAll(() => {
    // Restore original resourcesPath
    if (originalResourcesPath !== undefined) {
      Object.defineProperty(process, "resourcesPath", {
        value: originalResourcesPath,
        configurable: true,
      });
    }
  });

  describe("setupAutoUpdater", () => {
    it("should skip auto-updater in development mode", () => {
      // Import fresh module with isPackaged = false
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: false },
        }));
        const { setupAutoUpdater } = require("../updater");
        setupAutoUpdater();
      });

      expect(mockLogMessage).toHaveBeenCalledWith(
        "Skipping auto-updater in development mode"
      );
    });

    it("should skip auto-updater when auto-updates are not enabled (opt-in required)", async () => {
      // Auto-updates not enabled (default opt-in behavior)
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: false });
      mockExistsSync.mockReturnValue(true);

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      expect(mockLogMessage).toHaveBeenCalledWith(
        "Auto-updates disabled by user preference (opt-in required)"
      );
      // Should NOT call setFeedURL
      expect(mockAutoUpdater.setFeedURL).not.toHaveBeenCalled();
    });

    it("should skip auto-updater when setting is not set (opt-in defaults to false)", async () => {
      // No autoUpdatesEnabled setting (should default to disabled)
      mockReadSettingsAsync.mockResolvedValue({});
      mockExistsSync.mockReturnValue(true);

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      expect(mockLogMessage).toHaveBeenCalledWith(
        "Auto-updates disabled by user preference (opt-in required)"
      );
      // Should NOT call setFeedURL
      expect(mockAutoUpdater.setFeedURL).not.toHaveBeenCalled();
    });

    it("should disable auto-updater when app-update.yml is missing", async () => {
      mockExistsSync.mockReturnValue(false);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      // Should log warning about missing config file
      expect(mockLogMessage).toHaveBeenCalledWith(
        expect.stringContaining("app-update.yml not found"),
        "warn"
      );

      // Should log the disabled message
      expect(mockLogMessage).toHaveBeenCalledWith(
        expect.stringContaining("Auto-update disabled"),
        "warn"
      );

      // Should NOT call setFeedURL
      expect(mockAutoUpdater.setFeedURL).not.toHaveBeenCalled();
    });

    it("should set up auto-updater when app is packaged, config exists, and auto-updates are enabled", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });
      mockGetUpdateChannel.mockReturnValue("latest");

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      expect(mockAutoUpdater.setFeedURL).toHaveBeenCalledWith({
        provider: "github",
        owner: "nodetool-ai",
        repo: "nodetool",
        updaterCacheDirName: "nodetool-updater",
      });
      expect(mockAutoUpdater.channel).toBe("latest");
      expect(mockAutoUpdater.allowPrerelease).toBe(false);
      expect(mockAutoUpdater.allowDowngrade).toBe(false);
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalled();
    });

    it("should configure nightly updater channel to allow prerelease updates", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });
      mockGetUpdateChannel.mockReturnValue("nightly");

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0-nightly.20260509.1") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      expect(mockAutoUpdater.setFeedURL).toHaveBeenCalledWith({
        provider: "github",
        owner: "nodetool-ai",
        repo: "nodetool",
        updaterCacheDirName: "nodetool-updater",
        channel: "nightly",
      });
      expect(mockAutoUpdater.channel).toBe("nightly");
      expect(mockAutoUpdater.allowPrerelease).toBe(true);
      expect(mockAutoUpdater.allowDowngrade).toBe(false);
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalled();
    });

    it("should gracefully handle ENOENT error for app-update.yml during update check", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });

      const enoentError = new Error(
        "ENOENT: no such file or directory, open 'C:\\...\\app-update.yml'"
      );
      mockAutoUpdater.checkForUpdates.mockRejectedValue(enoentError);

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      // Wait for the rejected promise to be handled
      // Using flushPromises pattern
      await Promise.resolve();
      await Promise.resolve();

      expect(mockLogMessage).toHaveBeenCalledWith(
        expect.stringContaining("app-update.yml not found"),
        "warn"
      );
    });

    it("should log other update errors normally", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });

      const networkError = new Error("Network error");
      mockAutoUpdater.checkForUpdates.mockRejectedValue(networkError);

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      // Wait for the rejected promise to be handled
      // Using flushPromises pattern
      await Promise.resolve();
      await Promise.resolve();

      expect(mockLogMessage).toHaveBeenCalledWith(
        "Failed to check for updates: Network error",
        "warn"
      );
    });

    it("should set up event handlers when auto-updater is initialized", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      // Verify event handlers are registered
      expect(mockAutoUpdater.on).toHaveBeenCalledWith(
        "checking-for-update",
        expect.any(Function)
      );
      expect(mockAutoUpdater.on).toHaveBeenCalledWith(
        "update-available",
        expect.any(Function)
      );
      expect(mockAutoUpdater.on).toHaveBeenCalledWith(
        "update-not-available",
        expect.any(Function)
      );
      expect(mockAutoUpdater.on).toHaveBeenCalledWith(
        "download-progress",
        expect.any(Function)
      );
      expect(mockAutoUpdater.on).toHaveBeenCalledWith(
        "update-downloaded",
        expect.any(Function)
      );
      expect(mockAutoUpdater.on).toHaveBeenCalledWith(
        "error",
        expect.any(Function)
      );
    });
  });

  describe("update-downloaded notification", () => {
    it("should install the update when the notification is clicked", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });

      const clickHandlers: Record<string, () => void> = {};
      class MockNotification {
        opts: { title: string; body: string };
        constructor(opts: { title: string; body: string }) {
          this.opts = opts;
        }
        on(event: string, handler: () => void) {
          if (event === "click") {
            clickHandlers[this.opts.title] = handler;
          }
        }
        show() {}
        static isSupported() {
          return true;
        }
      }

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
          Notification: MockNotification,
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      expect(downloadedHandler).toBeDefined();

      await downloadedHandler({ version: "1.2.3" });

      const clickHandler = clickHandlers["NodeTool Update Ready"];
      expect(clickHandler).toBeDefined();

      clickHandler();

      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalled();
    });
  });

  describe("error event handler", () => {
    it("should handle missing app-update.yml error gracefully", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      // Find the error handler and call it
      const errorHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "error"
      )?.[1];

      expect(errorHandler).toBeDefined();

      const enoentError = new Error(
        "ENOENT: no such file or directory, open 'C:\\...\\app-update.yml'"
      );
      errorHandler(enoentError);

      // Should log as warning, not error, for missing config file
      expect(mockLogMessage).toHaveBeenCalledWith(
        expect.stringContaining("app-update.yml not found"),
        "warn"
      );
    });

    it("should log other errors normally", async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });

      let setupAutoUpdater: (() => Promise<void>) | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        const updater = require("../updater");
        setupAutoUpdater = updater.setupAutoUpdater;
      });

      if (setupAutoUpdater) {
        await setupAutoUpdater();
      }

      const errorHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "error"
      )?.[1];

      expect(errorHandler).toBeDefined();

      const networkError = new Error("Network connection failed");
      errorHandler(networkError);

      expect(mockLogMessage).toHaveBeenCalledWith(
        "Update error: Network connection failed",
        "error"
      );
    });
  });

  describe("channel switches and runtime settings", () => {
    type UpdaterModule = {
      setupAutoUpdater: () => Promise<void>;
      quitAndInstallUpdate: () => void;
      isQuittingForUpdate: () => boolean;
    };

    const loadUpdater = (version = "1.0.0"): UpdaterModule => {
      let updater: UpdaterModule | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue(version) },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });
      if (!updater) {
        throw new Error("updater module did not load");
      }
      return updater;
    };

    const handlerFor = (event: string) =>
      mockAutoUpdater.on.mock.calls.find((call) => call[0] === event)?.[1];

    afterEach(() => {
      jest.useRealTimers();
    });

    it("allows a downgrade when a nightly build switches to the stable channel", async () => {
      mockGetUpdateChannel.mockReturnValue("latest");
      await loadUpdater("1.0.1-nightly.20260509.1").setupAutoUpdater();

      expect(mockAutoUpdater.channel).toBe("latest");
      expect(mockAutoUpdater.allowDowngrade).toBe(true);
    });

    it("re-checks periodically until an update is downloaded", async () => {
      jest.useFakeTimers();
      await loadUpdater().setupAutoUpdater();
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(4 * 60 * 60 * 1000);
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);

      await handlerFor("update-downloaded")({ version: "1.2.3" });
      jest.advanceTimersByTime(8 * 60 * 60 * 1000);
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
    });

    it("applies settings again without registering event handlers twice", async () => {
      const updater = loadUpdater();
      await updater.setupAutoUpdater();
      await updater.setupAutoUpdater();

      const errorHandlers = mockAutoUpdater.on.mock.calls.filter(
        (call) => call[0] === "error"
      );
      expect(errorHandlers).toHaveLength(1);
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
    });

    it("stops downloading and installing when auto-updates are turned off", async () => {
      jest.useFakeTimers();
      const updater = loadUpdater();
      await updater.setupAutoUpdater();

      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: false });
      await updater.setupAutoUpdater();

      expect(mockAutoUpdater.autoDownload).toBe(false);
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(false);
      jest.advanceTimersByTime(8 * 60 * 60 * 1000);
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    });

    it("installs only after an update has been downloaded", async () => {
      const updater = loadUpdater();
      await updater.setupAutoUpdater();

      updater.quitAndInstallUpdate();
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(updater.isQuittingForUpdate()).toBe(false);

      await handlerFor("update-downloaded")({ version: "1.2.3" });
      updater.quitAndInstallUpdate();
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
      expect(updater.isQuittingForUpdate()).toBe(true);
    });
  });

  describe("stateful updates, manual checks, and Windows install handoff", () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

    afterEach(() => {
      if (originalPlatform) {
        Object.defineProperty(process, "platform", originalPlatform);
      }
    });

    it("broadcasts AppUpdateState transitions to non-cloud windows and supports pull via getUpdateState", async () => {
      const mainWinSend = jest.fn();
      const cloudWinSend = jest.fn();
      let updater: typeof import("../updater") | undefined;

      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          BrowserWindow: {
            getAllWindows: () => [
              { isDestroyed: () => false, webContents: { id: 1, send: mainWinSend } },
              { isDestroyed: () => false, webContents: { id: 2, send: cloudWinSend } },
            ],
          },
        }));
        jest.doMock("../cloudWindow", () => ({
          isCloudWindowId: (id: number) => id === 2,
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      expect(updater).toBeDefined();
      await updater!.setupAutoUpdater();

      const handlerFor = (event: string) =>
        mockAutoUpdater.on.mock.calls.find((call) => call[0] === event)?.[1];

      handlerFor("update-available")({ version: "0.8.24" });
      expect(updater!.getUpdateState()).toMatchObject({
        status: "available",
        currentVersion: "0.8.21",
        version: "0.8.24",
        releaseUrl: "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24",
      });

      handlerFor("download-progress")({
        percent: 42.6,
        transferred: 426,
        total: 1000,
        bytesPerSecond: 100,
      });
      expect(updater!.getUpdateState()).toMatchObject({
        status: "downloading",
        version: "0.8.24",
        percent: 43,
      });

      await handlerFor("update-downloaded")({ version: "0.8.24" });
      expect(updater!.getUpdateState()).toMatchObject({
        status: "downloaded",
        version: "0.8.24",
        percent: 100,
      });
      expect(updater!.hasDownloadedUpdate()).toBe(true);
      expect(mainWinSend).toHaveBeenCalledWith(
        "update-state-changed",
        expect.objectContaining({ status: "downloaded", version: "0.8.24" })
      );
      expect(cloudWinSend).not.toHaveBeenCalled();
    });

    it("checkForUpdatesManually works even when auto-updates are opted out", async () => {
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: false });
      let updater: typeof import("../updater") | undefined;

      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
        const handler = mockAutoUpdater.on.mock.calls.find(
          (call) => call[0] === "update-not-available"
        )?.[1];
        handler?.();
        return null;
      });

      const state = await updater!.checkForUpdatesManually();
      expect(state).toMatchObject({
        status: "up-to-date",
        currentVersion: "0.8.21",
        manualCheck: true,
      });
      expect(mockAutoUpdater.autoDownload).toBe(true);
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(false);
    });

    it("disables differential downloads on Windows and runs cleanup before silent quitAndInstall(true, true)", async () => {
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      const events: string[] = [];
      let updater: typeof import("../updater") | undefined;

      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      expect(mockAutoUpdater.disableDifferentialDownload).toBe(true);

      updater!.setBeforeUpdateQuitHandler(async () => {
        events.push("cleanup-start");
        await Promise.resolve();
        events.push("cleanup-end");
      });
      mockAutoUpdater.quitAndInstall.mockImplementation(() => {
        events.push("quitAndInstall");
      });

      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await downloadedHandler({ version: "0.8.24" });

      await updater!.quitAndInstallUpdate();
      expect(events).toEqual(["cleanup-start", "cleanup-end", "quitAndInstall"]);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true);
    });

    it("handles downloadPromise rejections without unhandledRejection and marks downloadFailed", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      mockAutoUpdater.checkForUpdates.mockResolvedValueOnce({
        downloadPromise: Promise.reject(new Error("Invalid Authenticode signature")),
      });

      await updater!.checkForUpdatesManually();
      await new Promise((resolve) => setImmediate(resolve));

      expect(updater!.getUpdateState()).toMatchObject({
        status: "error",
        downloadFailed: true,
        error: "Invalid Authenticode signature",
      });
    });

    it("stopBundledInstallProcessesForUpdate invokes System32 PowerShell on packaged win32 and returns structured cleanup results (R7, R23)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        updater = require("../updater");
      });

      const fakeExecFile = jest.fn(
        (
          _file: string,
          _args: readonly string[],
          _opts: Record<string, unknown>,
          cb: (err: Error | null, stdout?: string, stderr?: string) => void
        ) => {
          cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
          return { kill: jest.fn() };
        }
      );

      // No-op on darwin or unpackaged
      await expect(
        updater!.stopBundledInstallProcessesForUpdate({
          platform: "darwin",
          isPackaged: true,
          resourcesPath: "/Applications/NodeTool.app/Contents/Resources",
          execFile: fakeExecFile as never,
        })
      ).resolves.toEqual({ ok: true, remainingPids: [] });
      await expect(
        updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: false,
          resourcesPath: "C:\\Program Files\\NodeTool\\resources",
          execFile: fakeExecFile as never,
        })
      ).resolves.toEqual({ ok: true, remainingPids: [] });
      expect(fakeExecFile).not.toHaveBeenCalled();

      const cleanResult = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources",
        env: { SystemRoot: "   ", WINDIR: "D:\\Windows", psmodulepath: "C:\\Injected" },
        currentPid: 9999,
        execFile: fakeExecFile as never,
      });

      expect(cleanResult).toEqual({ ok: true, remainingPids: [] });
      expect(fakeExecFile).toHaveBeenCalledTimes(1);
      const [file, args, opts] = fakeExecFile.mock.calls[0];
      expect(file).toBe(
        "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
      );
      expect(args[0]).toBe("-NoProfile");
      expect(args[1]).toBe("-NonInteractive");
      expect(args[2]).toBe("-Command");
      const script = args[3];
      expect(script).toContain("[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)");
      expect(script).toContain("$OutputEncoding = [System.Text.UTF8Encoding]::new($false)");
      expect(script).toContain("Get-CimInstance Win32_Process -ErrorAction Stop");
      expect(script).toContain("Stop-Process -Id $targetPid -Force -ErrorAction Stop");
      expect(script).toContain("$recheck = @(Get-CimInstance Win32_Process -ErrorAction Stop");
      expect(script).toContain("ConvertTo-Json -Compress");
      expect(script).toContain("remainingPids");
      const childEnv = opts.env as Record<string, string>;
      expect(childEnv.PSModulePath).toBe("");
      expect(Object.keys(childEnv).filter((k) => k.toLowerCase() === "psmodulepath")).toEqual([
        "PSModulePath",
      ]);
      expect(childEnv.NODETOOL_INSTALL_RESOURCES_DIR).toBe(
        "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources"
      );
      expect(childEnv.NODETOOL_EXCLUDE_PID).toBe("9999");

      // Surviving PIDs must report ok: false with remainingPids and actionable warning
      fakeExecFile.mockImplementationOnce((_f, _a, _o, cb) => {
        cb(null, JSON.stringify({ remainingPids: [4321, 8765], errors: [] }), "");
        return { kill: jest.fn() };
      });
      const survivingResult = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources",
        env: { SystemRoot: "C:\\Windows" },
        existsSync: () => false,
        execFile: fakeExecFile as never,
      });
      expect(survivingResult.ok).toBe(false);
      expect(survivingResult.remainingPids).toEqual([4321, 8765]);
      expect(survivingResult.error).toContain("4321, 8765");
      expect(mockLogMessage).toHaveBeenCalledWith(
        expect.stringContaining("4321, 8765"),
        "warn"
      );

      // Scalar remainingPids and enumeration/stop errors from PowerShell 5.1 JSON
      fakeExecFile.mockImplementationOnce((_f, _a, _o, cb) => {
        cb(null, JSON.stringify({ remainingPids: 5555, errors: "enumerate: Access denied" }), "");
        return { kill: jest.fn() };
      });
      const errorResult = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources",
        env: { SystemRoot: "C:\\Windows" },
        existsSync: () => false,
        execFile: fakeExecFile as never,
      });
      expect(errorResult.ok).toBe(false);
      expect(errorResult.remainingPids).toEqual([5555]);
      expect(errorResult.error).toContain("Access denied");

      // Malformed / empty output and empty object `{}` are never treated as success (R7)
      for (const badStdout of ["", "{}", JSON.stringify({ remainingPids: [] }), JSON.stringify({ errors: [] })]) {
        fakeExecFile.mockImplementationOnce((_f, _a, _o, cb) => {
          cb(null, badStdout, "");
          return { kill: jest.fn() };
        });
        const malformedResult = await updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources",
          env: { SystemRoot: "C:\\Windows" },
          existsSync: () => false,
          execFile: fakeExecFile as never,
        });
        expect(malformedResult.ok).toBe(false);
        expect(malformedResult.remainingPids).toEqual([]);
        expect(malformedResult.error).toMatch(/no structured status/i);
      }
    });

    it("F1/SOL-1/ASTRA2-1: binds daemon.stop to expected instanceId + pid and waits for verified owned daemon PID to exit during SQL drain", async () => {
      jest.useFakeTimers();
      try {
        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          jest.doMock("../settings", () => ({
            readSettings: mockReadSettings,
            readSettingsAsync: mockReadSettingsAsync,
            getUpdateChannel: mockGetUpdateChannel,
            getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
          }));
          updater = require("../updater");
        });

        const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
        const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;
        const defaultDb = "C:\\Users\\alice\\AppData\\Local\\nodetool\\nodetool.sqlite3";

        let listenerClosed = false;
        let inspectCalls = 0;
        let forcedSweepStarted = false;
        const events: string[] = [];
        let capturedStopArgs: readonly string[] = [];

        const execFileMock = jest.fn(
          (
            file: string,
            args: readonly string[],
            opts: { env?: NodeJS.ProcessEnv },
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              events.push(`cli:status:${args[2]}`);
              if (listenerClosed) {
                cb(new Error("no daemon"), "", "nodetool-daemon: no daemon (no_daemon)");
              } else {
                cb(null, JSON.stringify({ pid: 7777, instanceId: "inst-owned", draining: false }), "");
              }
            } else if (file === bundledExe && args[0] === "stop") {
              capturedStopArgs = args;
              events.push(`cli:stop:${args[2]}`);
              // daemon.stop closes the listener immediately BEFORE active SQL writes finish!
              listenerClosed = true;
              cb(null, "{}", "");
            } else if (opts.env?.NODETOOL_INSPECT_PID) {
              inspectCalls += 1;
              events.push(`inspect:${opts.env.NODETOOL_INSPECT_PID}#${inspectCalls}`);
              expect(opts.env.PSModulePath).toBe("");
              if (inspectCalls <= 3) {
                // Call 1 = pre-stop ownership check; Calls 2-3 = still alive draining SQL!
                cb(
                  null,
                  JSON.stringify({
                    state: "running",
                    exists: true,
                    pid: 7777,
                    executablePath: bundledExe,
                    creationDate: "2026-12-24T12:00:00.0000000Z",
                  }),
                  ""
                );
              } else {
                // Call 4 = serving PID actually exited after SQL drain finished!
                cb(null, JSON.stringify({ state: "exited", exists: false, pid: 7777 }), "");
              }
            } else {
              forcedSweepStarted = true;
              events.push("forced-sweep");
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        let done = false;
        const pending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: {
            SystemRoot: "C:\\Windows",
            LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
          },
          daemonStopTimeoutMs: 3000,
          daemonPollIntervalMs: 150,
          existsSync: (p) => p === bundledExe,
          readFileSync: () => {
            throw new Error("ENOENT");
          },
          execFile: execFileMock as never,
        }).then((res) => {
          done = true;
          return res;
        });

        // After stop + 1st drain poll (t=0): listener is already closed, yet PID 7777 is
        // still alive draining SQL -> updater MUST still be waiting and NOT run forced sweep.
        await jest.advanceTimersByTimeAsync(100);
        expect(done).toBe(false);
        expect(forcedSweepStarted).toBe(false);

        // At t=250ms (after 2nd drain poll): PID 7777 is STILL alive draining SQL.
        await jest.advanceTimersByTimeAsync(150);
        expect(done).toBe(false);
        expect(forcedSweepStarted).toBe(false);

        // At t=400ms (after 3rd drain poll): PID 7777 has exited -> forced sweep runs cleanly.
        await jest.advanceTimersByTimeAsync(150);
        const result = await pending;
        expect(result).toEqual({ ok: true, remainingPids: [] });
        expect(forcedSweepStarted).toBe(true);
        expect(capturedStopArgs).toEqual([
          "stop",
          "--database",
          defaultDb,
          "--expected-instance-id",
          "inst-owned",
          "--expected-pid",
          "7777",
        ]);
        expect(events).toEqual([
          `cli:status:${defaultDb}`,
          "inspect:7777#1",
          `cli:stop:${defaultDb}`,
          "inspect:7777#2",
          "inspect:7777#3",
          "inspect:7777#4",
          "forced-sweep",
        ]);
        // Never passes --start and never polls `status` again after `stop`
        for (const call of execFileMock.mock.calls) {
          expect(call[1]).not.toContain("--start");
        }
      } finally {
        jest.useRealTimers();
      }
    });

    it("ASTRA2-1: does not stop a replacement daemon when the endpoint is replaced between status and stop", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
      const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;
      const defaultDb = "C:\\Users\\alice\\AppData\\Local\\nodetool\\nodetool.sqlite3";

      // Simulate live endpoint state: initially owned daemon (pid 7001, inst-old-owned).
      // Between `status` and `stop`, old daemon exits and a foreign replacement daemon
      // (pid 8002, inst-new-foreign) acquires the database endpoint!
      let activeEndpoint = { pid: 7001, instanceId: "inst-old-owned" };
      let replacementWasStopped = false;
      let inspectCount = 0;

      const execFileMock = jest.fn(
        (
          file: string,
          args: readonly string[],
          _opts: Record<string, unknown>,
          cb: (err: Error | null, stdout?: string, stderr?: string) => void
        ) => {
          if (file === bundledExe && args[0] === "status") {
            cb(null, JSON.stringify({ pid: activeEndpoint.pid, instanceId: activeEndpoint.instanceId, draining: false }), "");
          } else if (file === bundledExe && args[0] === "stop") {
            // Simulate daemon.cpp ASTRA2-1 server check on the live replacement daemon!
            const expectedIdIdx = args.indexOf("--expected-instance-id");
            const expectedPidIdx = args.indexOf("--expected-pid");
            const expectedId = expectedIdIdx >= 0 ? args[expectedIdIdx + 1] : undefined;
            const expectedPid = expectedPidIdx >= 0 ? Number(args[expectedPidIdx + 1]) : undefined;
            if (
              expectedId === undefined ||
              expectedPid === undefined ||
              (expectedId === activeEndpoint.instanceId && expectedPid === activeEndpoint.pid)
            ) {
              replacementWasStopped = activeEndpoint.instanceId === "inst-new-foreign";
              cb(null, "{}", "");
            } else {
              cb(
                new Error("conflict"),
                "",
                `nodetool-daemon: daemon.stop refused: expectedInstanceId ${expectedId} does not match running instance ${activeEndpoint.instanceId}`
              );
            }
          } else {
            cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
          }
          return { kill: jest.fn() };
        }
      );

      const res = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: resourcesDir,
        env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        existsSync: (p) => p === bundledExe,
        inspectProcess: async (pid) => {
          inspectCount += 1;
          if (inspectCount === 1) {
            // Ownership check passes for old owned daemon; immediately afterward it exits
            // and the foreign replacement takes over the endpoint before `stop` runs!
            activeEndpoint = { pid: 8002, instanceId: "inst-new-foreign" };
            return {
              state: "running",
              exists: true,
              pid,
              executablePath: bundledExe,
              creationDate: "2026-12-24T12:00:00Z",
            };
          }
          // Subsequent drain check on OLD pid 7001 confirms old daemon exited cleanly.
          expect(pid).toBe(7001);
          return { state: "exited", exists: false, pid };
        },
        execFile: execFileMock as never,
      });

      expect(res).toEqual({ ok: true, remainingPids: [] });
      expect(replacementWasStopped).toBe(false);
      const stopCall = execFileMock.mock.calls.find((c) => c[0] === bundledExe && c[1][0] === "stop");
      expect(stopCall?.[1]).toEqual([
        "stop",
        "--database",
        defaultDb,
        "--expected-instance-id",
        "inst-old-owned",
        "--expected-pid",
        "7001",
      ]);

      // Status omitting instanceId for an owned daemon must refuse unbound stop and abort unsafe force kill
      let forceSweepRan = false;
      const missingIdExec = jest.fn(
        (
          file: string,
          args: readonly string[],
          _opts: Record<string, unknown>,
          cb: (err: Error | null, stdout?: string, stderr?: string) => void
        ) => {
          if (file === bundledExe && args[0] === "status") {
            cb(null, JSON.stringify({ pid: 7010 }), "");
          } else if (file === bundledExe && args[0] === "stop") {
            throw new Error("must not issue unbound stop when instanceId is missing");
          } else {
            forceSweepRan = true;
            cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
          }
          return { kill: jest.fn() };
        }
      );
      const missingIdRes = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: resourcesDir,
        env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        existsSync: (p) => p === bundledExe,
        inspectProcess: async (pid) => ({
          state: "running",
          exists: true,
          pid,
          executablePath: bundledExe,
          creationDate: "2026-12-24T12:00:00Z",
        }),
        execFile: missingIdExec as never,
      });
      expect(missingIdRes.ok).toBe(false);
      expect(missingIdRes.remainingPids).toEqual([7010]);
      expect(forceSweepRan).toBe(false);
    });

    it("ASTRA2-2: failed stop (non-no_daemon) still waits on draining PID until confirmed exit or deadline before force phase", async () => {
      jest.useFakeTimers();
      try {
        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          jest.doMock("../settings", () => ({
            readSettings: mockReadSettings,
            readSettingsAsync: mockReadSettingsAsync,
            getUpdateChannel: mockGetUpdateChannel,
            getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
          }));
          updater = require("../updater");
        });

        const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
        const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;

        // 1. Non-no_daemon stop error while daemon is still draining -> MUST wait for PID exit before force sweep!
        let drainPolls = 0;
        let forcedSweepRan = false;
        const failedStopExec = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(null, JSON.stringify({ pid: 7300, instanceId: "inst-draining" }), "");
            } else if (file === bundledExe && args[0] === "stop") {
              // Non-no_daemon failure (e.g. daemon dropped connection mid-drain / shutting_down)
              cb(new Error("stop failed"), "", "nodetool-daemon: the daemon is shutting down (shutting_down)");
            } else {
              forcedSweepRan = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        let done = false;
        const pending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 2000,
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          inspectProcess: async (pid) => {
            drainPolls += 1;
            if (drainPolls <= 3) {
              // Poll 1 = ownership check; Polls 2-3 = still draining after failed stop!
              return {
                state: "running",
                exists: true,
                pid,
                executablePath: bundledExe,
                creationDate: "2026-12-24T12:00:00Z",
              };
            }
            return { state: "exited", exists: false, pid };
          },
          execFile: failedStopExec as never,
        }).then((r) => {
          done = true;
          return r;
        });

        await jest.advanceTimersByTimeAsync(150);
        expect(done).toBe(false);
        expect(forcedSweepRan).toBe(false);

        await jest.advanceTimersByTimeAsync(200);
        await expect(pending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(drainPolls).toBe(4);
        expect(forcedSweepRan).toBe(true);

        // 2. Non-no_daemon status inspection failure aborts forced termination cleanly when an owned alive writer.lock holder is present
        let statusFailForceRan = false;
        const statusFailExec = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(new Error("access denied"), "", "nodetool-daemon: permission denied");
            } else {
              statusFailForceRan = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );
        const statusFailRes = await updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          existsSync: (p) => p === bundledExe,
          readFileSync: (filePath) => {
            if (filePath.endsWith("writer.lock")) {
              return JSON.stringify({ pid: 7350, instanceId: "inst-owned-alive" });
            }
            throw new Error("ENOENT");
          },
          inspectProcess: async (pid) => ({
            state: "running",
            exists: true,
            pid,
            executablePath: bundledExe,
            creationDate: "2026-12-24T12:00:00Z",
          }),
          execFile: statusFailExec as never,
        });
        expect(statusFailRes.ok).toBe(false);
        expect(statusFailRes.remainingPids).toEqual([7350]);
        expect(statusFailForceRan).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it("OPUS-1: status error skips as no_daemon when lock holder is absent, exited, or foreign, and aborts only for owned alive holder or lookup_error", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
      const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;
      const externalNpmExe =
        "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe";

      const makeStatusErrorExec = (stderrMsg: string) => {
        let forcedSweepRan = false;
        const stopCalls: string[] = [];
        const execMock = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(new Error("status failed"), "", stderrMsg);
            } else if (file === bundledExe && args[0] === "stop") {
              stopCalls.push(args[2]);
              cb(null, "{}", "");
            } else {
              forcedSweepRan = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );
        return {
          execMock,
          getForcedSweepRan: () => forcedSweepRan,
          stopCalls,
        };
      };

      // 1. status error, no lock holder (disconnected drive / dead share / denied dir) -> proceeds
      const noHolder = makeStatusErrorExec("nodetool-daemon: invalid database path (invalid)");
      const noHolderRes = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: resourcesDir,
        env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        daemonDatabasePaths: ["Z:\\DisconnectedVault\\nodetool.sqlite3"],
        existsSync: (p) => p === bundledExe,
        readFileSync: () => {
          throw new Error("ENOENT");
        },
        inspectProcess: jest.fn(),
        execFile: noHolder.execMock as never,
      });
      expect(noHolderRes).toEqual({ ok: true, remainingPids: [] });
      expect(noHolder.getForcedSweepRan()).toBe(true);
      expect(noHolder.stopCalls).toEqual([]);

      // 2. status error, exited lock holder -> proceeds
      const exitedHolder = makeStatusErrorExec("nodetool-daemon: incompatible wire version");
      const exitedRes = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: resourcesDir,
        env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        existsSync: (p) => p === bundledExe,
        readFileSync: (filePath) => {
          if (filePath.endsWith("writer.lock")) {
            return JSON.stringify({ pid: 7501, instanceId: "stale-holder" });
          }
          throw new Error("ENOENT");
        },
        inspectProcess: async (pid) => ({ state: "exited", exists: false, pid }),
        execFile: exitedHolder.execMock as never,
      });
      expect(exitedRes).toEqual({ ok: true, remainingPids: [] });
      expect(exitedHolder.getForcedSweepRan()).toBe(true);
      expect(exitedHolder.stopCalls).toEqual([]);

      // 3. status error, foreign holder (e.g. npm daemon with incompatible wire version) -> proceeds without stopping foreign daemon
      const foreignHolder = makeStatusErrorExec("nodetool-daemon: incompatible wire version");
      const foreignRes = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: resourcesDir,
        env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        existsSync: (p) => p === bundledExe,
        readFileSync: (filePath) => {
          if (filePath.endsWith("writer.lock")) {
            return JSON.stringify({ pid: 7502, instanceId: "foreign-npm" });
          }
          throw new Error("ENOENT");
        },
        inspectProcess: async (pid) => ({
          state: "running",
          exists: true,
          pid,
          executablePath: externalNpmExe,
          creationDate: "2026-12-24T12:00:00Z",
        }),
        execFile: foreignHolder.execMock as never,
      });
      expect(foreignRes).toEqual({ ok: true, remainingPids: [] });
      expect(foreignHolder.getForcedSweepRan()).toBe(true);
      expect(foreignHolder.stopCalls).toEqual([]);

      // 4. status error, owned alive holder -> aborts forced termination
      const ownedAlive = makeStatusErrorExec("nodetool-daemon: permission denied");
      const ownedAliveRes = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: resourcesDir,
        env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        existsSync: (p) => p === bundledExe,
        readFileSync: (filePath) => {
          if (filePath.endsWith("writer.lock")) {
            return JSON.stringify({ pid: 7503, instanceId: "owned-alive" });
          }
          throw new Error("ENOENT");
        },
        inspectProcess: async (pid) => ({
          state: "running",
          exists: true,
          pid,
          executablePath: bundledExe,
          creationDate: "2026-12-24T12:00:00Z",
        }),
        execFile: ownedAlive.execMock as never,
      });
      expect(ownedAliveRes.ok).toBe(false);
      expect(ownedAliveRes.remainingPids).toEqual([7503]);
      expect(ownedAlive.getForcedSweepRan()).toBe(false);

      // 5. status error, lock holder lookup_error -> aborts forced termination
      const lookupErr = makeStatusErrorExec("nodetool-daemon: permission denied");
      const lookupErrRes = await updater!.stopBundledInstallProcessesForUpdate({
        platform: "win32",
        isPackaged: true,
        resourcesPath: resourcesDir,
        env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        existsSync: (p) => p === bundledExe,
        readFileSync: (filePath) => {
          if (filePath.endsWith("writer.lock")) {
            return JSON.stringify({ pid: 7504, instanceId: "unknown-holder" });
          }
          throw new Error("ENOENT");
        },
        inspectProcess: async (pid) => ({
          state: "lookup_error",
          exists: false,
          pid,
          lookupFailed: true,
          error: "WMI unavailable",
        }),
        execFile: lookupErr.execMock as never,
      });
      expect(lookupErrRes.ok).toBe(false);
      expect(lookupErrRes.remainingPids).toEqual([7504]);
      expect(lookupErr.getForcedSweepRan()).toBe(false);
    });

    it("OPUS-2: delayed inspectProcess (> 250ms) reaches drain_timed_out cleanly with >= 5000ms revalidation and gives each vault its own deadline", async () => {
      jest.useFakeTimers();
      try {
        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          jest.doMock("../settings", () => ({
            readSettings: mockReadSettings,
            readSettingsAsync: mockReadSettingsAsync,
            getUpdateChannel: mockGetUpdateChannel,
            getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
          }));
          updater = require("../updater");
        });

        expect(updater!.WINDOWS_DAEMON_GRACEFUL_STOP_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);
        expect(updater!.WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000);

        const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
        const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;

        // 1. Delayed inspectProcess (400 ms, failing with lookup_error whenever inspectTimeoutMs < 400)
        //    must still reach drain_timed_out cleanly and proceed to forced sweep instead of unsafe_abort.
        mockLogMessage.mockClear();
        const observedTimeouts: number[] = [];
        let forcedSweepRan = false;
        const slowInspectExec = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(null, JSON.stringify({ pid: 9301, instanceId: "inst-slow-inspect" }), "");
            } else if (file === bundledExe && args[0] === "stop") {
              cb(null, "{}", "");
            } else {
              forcedSweepRan = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        const delayedInspect = async (pid: number, inspectTimeoutMs: number) => {
          observedTimeouts.push(inspectTimeoutMs);
          if (inspectTimeoutMs < 400) {
            await new Promise<void>((resolve) => setTimeout(resolve, inspectTimeoutMs));
            return {
              state: "lookup_error" as const,
              exists: false,
              pid,
              lookupFailed: true,
              error: `Timed out inspecting PID ${pid} after ${inspectTimeoutMs}ms`,
            };
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 400));
          return {
            state: "running" as const,
            exists: true,
            pid,
            executablePath: bundledExe,
            creationDate: "2026-12-24T12:00:00Z",
          };
        };

        const slowPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 650,
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          inspectProcess: delayedInspect,
          execFile: slowInspectExec as never,
        });

        await jest.advanceTimersByTimeAsync(2_000);
        await expect(slowPending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(forcedSweepRan).toBe(true);
        // Final revalidation at deadline must receive >= 5000ms (never 250ms)
        expect(observedTimeouts[observedTimeouts.length - 1]).toBeGreaterThanOrEqual(5_000);
        expect(mockLogMessage).toHaveBeenCalledWith(
          expect.stringMatching(/Graceful daemon drain timed out.*PID 9301 still alive.*falling back to forced process termination/i),
          "warn"
        );

        // 2. Delayed inspectProcess (> 250ms) on hung `stop` CLI also gets >= 5000ms revalidation
        const stopTimeoutObserved: number[] = [];
        let hungStopForcedSweepRan = false;
        const hungStopExec = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(null, JSON.stringify({ pid: 9302, instanceId: "inst-hung-stop" }), "");
              return { kill: jest.fn() };
            }
            if (file === bundledExe && args[0] === "stop") {
              return { kill: jest.fn(() => true) };
            }
            hungStopForcedSweepRan = true;
            cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            return { kill: jest.fn() };
          }
        );

        const hungStopPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 500,
          existsSync: (p) => p === bundledExe,
          inspectProcess: async (pid, inspectTimeoutMs) => {
            stopTimeoutObserved.push(inspectTimeoutMs);
            if (inspectTimeoutMs < 400) {
              return {
                state: "lookup_error",
                exists: false,
                pid,
                lookupFailed: true,
                error: "CIM timeout",
              };
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 400));
            return {
              state: "running",
              exists: true,
              pid,
              executablePath: bundledExe,
              creationDate: "2026-12-24T12:00:00Z",
            };
          },
          execFile: hungStopExec as never,
        });

        await jest.advanceTimersByTimeAsync(2_000);
        await expect(hungStopPending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(hungStopForcedSweepRan).toBe(true);
        expect(stopTimeoutObserved[stopTimeoutObserved.length - 1]).toBeGreaterThanOrEqual(5_000);

        // 3. Per-path deadline: a slow first vault consuming its full budget never starves or aborts a second vault
        const vault1Db = "C:\\Users\\alice\\Vault1\\nodetool.sqlite3";
        const vault2Db = "C:\\Users\\alice\\Vault2\\nodetool.sqlite3";
        const stoppedVaults: string[] = [];
        let vault2Polls = 0;
        let multiVaultForcedSweepRan = false;
        const multiVaultExec = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              if (args[2] === vault1Db) {
                cb(null, JSON.stringify({ pid: 9401, instanceId: "inst-v1" }), "");
              } else {
                cb(null, JSON.stringify({ pid: 9402, instanceId: "inst-v2" }), "");
              }
            } else if (file === bundledExe && args[0] === "stop") {
              stoppedVaults.push(args[2]);
              cb(null, "{}", "");
            } else {
              multiVaultForcedSweepRan = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        const multiVaultPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonDatabasePaths: [vault1Db, vault2Db],
          daemonStopTimeoutMs: 400,
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          inspectProcess: async (pid) => {
            if (pid === 9401) {
              // Vault 1 never exits within its 400ms budget -> reaches drain_timed_out after >= 400ms
              return {
                state: "running",
                exists: true,
                pid,
                executablePath: bundledExe,
                creationDate: "2026-12-24T12:00:00Z",
              };
            }
            // Vault 2 starts AFTER Vault 1 has already consumed > 400ms, yet gets its own 400ms budget and exits on poll 3!
            vault2Polls += 1;
            if (vault2Polls <= 2) {
              return {
                state: "running",
                exists: true,
                pid,
                executablePath: bundledExe,
                creationDate: "2026-12-24T12:00:00Z",
              };
            }
            return { state: "exited", exists: false, pid };
          },
          execFile: multiVaultExec as never,
        });

        await jest.advanceTimersByTimeAsync(1_200);
        await expect(multiVaultPending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(stoppedVaults).toEqual([vault1Db, vault2Db]);
        expect(vault2Polls).toBe(3);
        expect(multiVaultForcedSweepRan).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it("ASTRA2-2: CIM lookup_error is distinct from exited and aborts unsafe force kill cleanly", async () => {
      jest.useFakeTimers();
      try {
        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          jest.doMock("../settings", () => ({
            readSettings: mockReadSettings,
            readSettingsAsync: mockReadSettingsAsync,
            getUpdateChannel: mockGetUpdateChannel,
            getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
          }));
          updater = require("../updater");
        });

        const inspectScript = updater!.buildInspectWindowsProcessScript();
        expect(inspectScript).toContain("-ErrorAction Stop");
        expect(inspectScript).not.toContain("-ErrorAction SilentlyContinue");
        expect(inspectScript).toContain("state = 'lookup_error'");
        expect(inspectScript).toContain("state = 'exited'");
        expect(inspectScript).toContain("state = 'running'");

        const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
        const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;

        // 1. CIM lookup_error emitted by PowerShell during ownership check -> NOT treated as exited, aborts force kill!
        let forceSweepOnOwnerErr = false;
        let stopCalledOnOwnerErr = false;
        const ownerLookupErrExec = jest.fn(
          (
            file: string,
            args: readonly string[],
            opts: { env?: NodeJS.ProcessEnv },
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(null, JSON.stringify({ pid: 7401, instanceId: "inst-cim-owner" }), "");
            } else if (file === bundledExe && args[0] === "stop") {
              stopCalledOnOwnerErr = true;
              cb(null, "{}", "");
            } else if (opts.env?.NODETOOL_INSPECT_PID) {
              cb(
                null,
                JSON.stringify({
                  state: "lookup_error",
                  exists: false,
                  pid: 7401,
                  error: "WMI repository unavailable",
                }),
                ""
              );
            } else {
              forceSweepOnOwnerErr = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        const ownerErrRes = await updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          existsSync: (p) => p === bundledExe,
          execFile: ownerLookupErrExec as never,
        });
        expect(ownerErrRes.ok).toBe(false);
        expect(ownerErrRes.remainingPids).toEqual([7401]);
        expect(ownerErrRes.error).toMatch(/WMI repository unavailable|lookup_error/i);
        expect(stopCalledOnOwnerErr).toBe(false);
        expect(forceSweepOnOwnerErr).toBe(false);

        // 2. CIM lookup_error during PID drain wait -> NOT treated as exited; keeps waiting until deadline and ABORTS unsafe force kill!
        let forceSweepOnDrainErr = false;
        let drainInspectCalls = 0;
        const drainLookupErrExec = jest.fn(
          (
            file: string,
            args: readonly string[],
            opts: { env?: NodeJS.ProcessEnv },
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(null, JSON.stringify({ pid: 7402, instanceId: "inst-cim-drain" }), "");
            } else if (file === bundledExe && args[0] === "stop") {
              cb(null, "{}", "");
            } else if (opts.env?.NODETOOL_INSPECT_PID) {
              drainInspectCalls += 1;
              if (drainInspectCalls === 1) {
                cb(
                  null,
                  JSON.stringify({
                    state: "running",
                    exists: true,
                    pid: 7402,
                    executablePath: bundledExe,
                    creationDate: "2026-12-24T12:00:00Z",
                  }),
                  ""
                );
              } else {
                cb(
                  null,
                  JSON.stringify({
                    state: "lookup_error",
                    exists: false,
                    pid: 7402,
                    error: "CIM RPC server unavailable",
                  }),
                  ""
                );
              }
            } else {
              forceSweepOnDrainErr = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        let drainDone = false;
        const drainErrPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 320,
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          execFile: drainLookupErrExec as never,
        }).then((r) => {
          drainDone = true;
          return r;
        });

        // Must NOT treat lookup_error as exited at t=150ms!
        await jest.advanceTimersByTimeAsync(150);
        expect(drainDone).toBe(false);
        expect(forceSweepOnDrainErr).toBe(false);

        // At deadline expiry, final revalidation also gets lookup_error -> ABORTS forced kill cleanly!
        await jest.advanceTimersByTimeAsync(250);
        const drainErrRes = await drainErrPending;
        expect(drainErrRes.ok).toBe(false);
        expect(drainErrRes.remainingPids).toEqual([7402]);
        expect(drainErrRes.error).toMatch(/CIM RPC server unavailable|lookup_error/i);
        expect(drainInspectCalls).toBeGreaterThanOrEqual(3);
        expect(forceSweepOnDrainErr).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it("F1/SOL-1: waits for an already-draining owned daemon discovered via writer.lock when listener already closed", async () => {
      jest.useFakeTimers();
      try {
        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          jest.doMock("../settings", () => ({
            readSettings: mockReadSettings,
            readSettingsAsync: mockReadSettingsAsync,
            getUpdateChannel: mockGetUpdateChannel,
            getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
          }));
          updater = require("../updater");
        });

        const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
        const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;
        const stopCalls: string[] = [];
        let polls = 0;
        let forcedSweepRan = false;

        const execFileMock = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              cb(new Error("offline"), "", "nodetool-daemon: no daemon (no_daemon)");
            } else if (file === bundledExe && args[0] === "stop") {
              stopCalls.push(args[2]);
              cb(null, "{}", "");
            } else {
              forcedSweepRan = true;
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        const pending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 2000,
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          readFileSync: (filePath) => {
            if (filePath.endsWith("writer.lock")) {
              return JSON.stringify({ pid: 8888, instanceId: "draining-inst", draining: true });
            }
            throw new Error("ENOENT");
          },
          inspectProcess: async (pid) => {
            polls += 1;
            if (polls <= 2) {
              return {
                state: "running",
                exists: true,
                pid,
                executablePath: bundledExe,
                creationDate: "2026-12-24T12:00:00Z",
              };
            }
            return { state: "exited", exists: false, pid };
          },
          execFile: execFileMock as never,
        });

        await jest.advanceTimersByTimeAsync(50);
        expect(forcedSweepRan).toBe(false);
        await jest.advanceTimersByTimeAsync(150);
        await expect(pending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(stopCalls).toEqual([]);
        expect(polls).toBe(3);
        expect(forcedSweepRan).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it("F2/ASTRA-4/SOL-12: skips daemon.stop for external npm daemon, external NODETOOL_DAEMON_PATH, sibling resources dir, and path traversal", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
      const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;
      const foreignExecutables = [
        "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe",
        "D:\\CustomDaemon\\nodetool-daemon.exe",
        "C:\\Program Files\\NodeTool-Beta\\resources\\daemon\\nodetool-daemon.exe",
        "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources-other\\daemon\\nodetool-daemon.exe",
        "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources\\..\\other\\daemon\\nodetool-daemon.exe",
      ];

      for (const foreignExe of foreignExecutables) {
        const stopCalls: string[] = [];
        const statusCalls: string[] = [];
        const execFileMock = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              statusCalls.push(args[2]);
              cb(null, JSON.stringify({ pid: 6100, instanceId: "foreign-inst" }), "");
            } else if (file === bundledExe && args[0] === "stop") {
              stopCalls.push(args[2]);
              cb(null, "{}", "");
            } else {
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        const res = await updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: {
            SystemRoot: "C:\\Windows",
            LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
            NODETOOL_DAEMON_PATH: foreignExe,
          },
          existsSync: (p) => p === bundledExe,
          inspectProcess: async (pid) => ({
            state: "running",
            exists: true,
            pid,
            executablePath: foreignExe,
            creationDate: "2026-12-24T12:00:00Z",
          }),
          execFile: execFileMock as never,
        });

        expect(res).toEqual({ ok: true, remainingPids: [] });
        expect(statusCalls).toHaveLength(1);
        expect(stopCalls).toEqual([]);
      }
    });

    it("F2/ASTRA-4: stops only owned bundled vault daemons while skipping foreign daemons across multiple configured vaults", async () => {
      jest.useFakeTimers();
      try {
        const vaultOwnedDb = "C:\\Users\\alice\\VaultOwned\\nodetool.sqlite3";
        const vaultForeignDb = "C:\\Users\\alice\\VaultForeign\\nodetool.sqlite3";
        mockReadSettings.mockReturnValue({
          vaults: [{ dbPath: vaultOwnedDb }, { dbPath: vaultForeignDb }],
        });

        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          jest.doMock("../settings", () => ({
            readSettings: mockReadSettings,
            readSettingsAsync: mockReadSettingsAsync,
            getUpdateChannel: mockGetUpdateChannel,
            getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
          }));
          updater = require("../updater");
        });

        const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
        const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;
        const externalNpmExe =
          "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe";
        const stopCalls: string[] = [];
        let ownedPolls = 0;

        const execFileMock = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            if (file === bundledExe && args[0] === "status") {
              if (args[2] === vaultOwnedDb) {
                cb(null, JSON.stringify({ pid: 4100, instanceId: "owned" }), "");
              } else if (args[2] === vaultForeignDb) {
                cb(null, JSON.stringify({ pid: 4200, instanceId: "foreign" }), "");
              } else {
                cb(new Error("offline"), "", "(no_daemon)");
              }
            } else if (file === bundledExe && args[0] === "stop") {
              stopCalls.push(args[2]);
              cb(null, "{}", "");
            } else {
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        const pending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          readFileSync: () => {
            throw new Error("ENOENT");
          },
          inspectProcess: async (pid) => {
            if (pid === 4100) {
              ownedPolls += 1;
              if (ownedPolls === 1) {
                return { state: "running", exists: true, pid, executablePath: bundledExe, creationDate: "2026-12-24T12:00:00Z" };
              }
              return { state: "exited", exists: false, pid };
            }
            return { state: "running", exists: true, pid, executablePath: externalNpmExe, creationDate: "2026-12-24T11:00:00Z" };
          },
          execFile: execFileMock as never,
        });

        await jest.advanceTimersByTimeAsync(200);
        await expect(pending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(stopCalls).toEqual([vaultOwnedDb]);
      } finally {
        mockReadSettings.mockReset();
        jest.useRealTimers();
      }
    });

    it("F1/F2: revalidates PID identity on timeout fallback, handles PID reuse, respects NODETOOL_DAEMON=0/DATABASE_URL, and bounds custom hooks", async () => {
      jest.useFakeTimers();
      try {
        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          jest.doMock("../settings", () => ({
            readSettings: mockReadSettings,
            readSettingsAsync: mockReadSettingsAsync,
            getUpdateChannel: mockGetUpdateChannel,
            getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
          }));
          updater = require("../updater");
        });

        const resourcesDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources";
        const bundledExe = `${resourcesDir}\\daemon\\nodetool-daemon.exe`;

        // 1. Owned daemon hangs past deadline -> revalidates PID+path identity and falls back to forced kill
        mockLogMessage.mockClear();
        const hungCalls: string[] = [];
        let revalidationCount = 0;
        const hungDrainExecFile = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            hungCalls.push(`${file}:${args[0]}`);
            if (file === bundledExe && args[0] === "status") {
              cb(null, JSON.stringify({ pid: 9100, instanceId: "inst-9100" }), "");
            } else if (file === bundledExe && args[0] === "stop") {
              cb(null, "{}", "");
            } else {
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        let hungSettled = false;
        const hungPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 320,
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          inspectProcess: async (pid) => {
            revalidationCount += 1;
            return {
              state: "running",
              exists: true,
              pid,
              executablePath: bundledExe,
              creationDate: "2026-12-24T12:00:00Z",
            };
          },
          execFile: hungDrainExecFile as never,
        }).then((res) => {
          hungSettled = true;
          return res;
        });

        await jest.advanceTimersByTimeAsync(200);
        expect(hungSettled).toBe(false);
        await jest.advanceTimersByTimeAsync(200);
        await expect(hungPending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(revalidationCount).toBeGreaterThanOrEqual(3);
        expect(hungCalls).toEqual([
          `${bundledExe}:status`,
          `${bundledExe}:stop`,
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe:-NoProfile",
        ]);
        expect(mockLogMessage).toHaveBeenCalledWith(
          expect.stringMatching(/Graceful daemon drain timed out.*PID 9100 still alive.*falling back to forced process termination/i),
          "warn"
        );

        // 2. PID reused by unrelated process mid-drain -> treated as exited immediately (never misidentified)
        mockLogMessage.mockClear();
        let reusePolls = 0;
        const reusePending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 2000,
          daemonPollIntervalMs: 100,
          existsSync: (p) => p === bundledExe,
          inspectProcess: async (pid) => {
            reusePolls += 1;
            if (reusePolls === 1) {
              return { state: "running", exists: true, pid, executablePath: bundledExe, creationDate: "2026-12-24T12:00:00Z" };
            }
            return {
              state: "running",
              exists: true,
              pid,
              executablePath: "C:\\Windows\\System32\\notepad.exe",
              creationDate: "2026-12-24T12:00:05Z",
            };
          },
          execFile: hungDrainExecFile as never,
        });
        await expect(reusePending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(reusePolls).toBe(2);
        expect(mockLogMessage).not.toHaveBeenCalledWith(
          expect.stringMatching(/timed out/i),
          "warn"
        );

        // 3. Hung daemon stop CLI kills helper at deadline, revalidates PID, and runs forced sweep
        mockLogMessage.mockClear();
        const hungStopKill = jest.fn(() => true);
        const hungStopCalls: string[] = [];
        const hungStopExecFile = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            hungStopCalls.push(`${file}:${args[0]}`);
            if (file === bundledExe && args[0] === "status") {
              cb(null, JSON.stringify({ pid: 9200, instanceId: "inst-9200" }), "");
              return { kill: jest.fn() };
            }
            if (file === bundledExe && args[0] === "stop") {
              return { kill: hungStopKill };
            }
            cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            return { kill: jest.fn() };
          }
        );
        const hungStopPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          daemonStopTimeoutMs: 300,
          existsSync: (p) => p === bundledExe,
          inspectProcess: async (pid) => ({
            state: "running",
            exists: true,
            pid,
            executablePath: bundledExe,
            creationDate: "2026-12-24T12:00:00Z",
          }),
          execFile: hungStopExecFile as never,
        });
        await jest.advanceTimersByTimeAsync(350);
        await expect(hungStopPending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(hungStopKill).toHaveBeenCalled();
        expect(hungStopCalls).toEqual([
          `${bundledExe}:status`,
          `${bundledExe}:stop`,
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe:-NoProfile",
        ]);
        expect(mockLogMessage).toHaveBeenCalledWith(
          expect.stringMatching(/Graceful daemon stop timed out.*PID 9200 still alive/i),
          "warn"
        );

        // 4. NODETOOL_DAEMON=0, DATABASE_URL, and no running daemon skip daemon stop cleanly
        const skipCalls: string[] = [];
        const skipExecFile = jest.fn(
          (
            file: string,
            args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            skipCalls.push(`${file}:${args[0]}`);
            if (file === bundledExe) {
              cb(new Error("offline"), "", "(no_daemon)");
            } else {
              cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            }
            return { kill: jest.fn() };
          }
        );

        await updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local", NODETOOL_DAEMON: "0" },
          existsSync: () => true,
          execFile: skipExecFile as never,
        });
        expect(skipCalls).toEqual([
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe:-NoProfile",
        ]);

        skipCalls.length = 0;
        await updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: {
            SystemRoot: "C:\\Windows",
            LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
            DATABASE_URL: "postgres://user:pass@localhost/db",
          },
          existsSync: () => true,
          execFile: skipExecFile as never,
        });
        expect(skipCalls).toEqual([
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe:-NoProfile",
        ]);

        skipCalls.length = 0;
        await updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
          existsSync: () => true,
          readFileSync: () => {
            throw new Error("ENOENT");
          },
          execFile: skipExecFile as never,
        });
        expect(skipCalls).toEqual([
          `${bundledExe}:status`,
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe:-NoProfile",
        ]);

        // 5. Custom requestGracefulDaemonStop hook is bounded by daemonStopTimeoutMs
        mockLogMessage.mockClear();
        const hookOrder: string[] = [];
        const hookExecFile = jest.fn(
          (
            _file: string,
            _args: readonly string[],
            _opts: Record<string, unknown>,
            cb: (err: Error | null, stdout?: string, stderr?: string) => void
          ) => {
            hookOrder.push("forced-sweep");
            cb(null, JSON.stringify({ remainingPids: [], errors: [] }), "");
            return { kill: jest.fn() };
          }
        );
        const hungHookPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: resourcesDir,
          env: { SystemRoot: "C:\\Windows" },
          daemonStopTimeoutMs: 200,
          requestGracefulDaemonStop: async () => {
            hookOrder.push("graceful-start");
            await new Promise<void>(() => undefined);
          },
          execFile: hookExecFile as never,
        });
        await jest.advanceTimersByTimeAsync(250);
        await expect(hungHookPending).resolves.toEqual({ ok: true, remainingPids: [] });
        expect(hookOrder).toEqual(["graceful-start", "forced-sweep"]);
        expect(mockLogMessage).toHaveBeenCalledWith(
          expect.stringMatching(/Graceful daemon stop timed out after 200ms/i),
          "warn"
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it("waits for child exit and falls back to taskkill when PowerShell cleanup times out (R3, R23)", async () => {
      jest.useFakeTimers();
      try {
        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          updater = require("../updater");
        });

        const { EventEmitter } = require("events") as typeof import("events");
        class FakePsChild extends EventEmitter {
          pid = 42424;
          exitCode: number | null = null;
          signalCode: NodeJS.Signals | null = null;
          kill = jest.fn(() => false);
        }

        const psChild = new FakePsChild();
        const taskkillCalls: Array<[string, readonly string[]]> = [];
        const hangingExecFile = jest.fn(
          (file: string, args: readonly string[], _opts?: unknown, cb?: () => void) => {
            if (file.toLowerCase().endsWith("taskkill.exe")) {
              taskkillCalls.push([file, args]);
              cb?.();
              return { kill: jest.fn() };
            }
            return psChild;
          }
        );

        let settled = false;
        const pending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources",
          env: { SystemRoot: "C:\\Windows" },
          timeoutMs: 250,
          killGraceMs: 400,
          execFile: hangingExecFile as never,
        }).then((res) => {
          settled = true;
          return res;
        });

        // At 250ms timeout fires, kill() returns false -> taskkill invoked, STILL waiting for exit
        await jest.advanceTimersByTimeAsync(250);
        expect(psChild.kill).toHaveBeenCalled();
        expect(taskkillCalls).toEqual([
          ["C:\\Windows\\System32\\taskkill.exe", ["/PID", "42424", "/T", "/F"]],
        ]);
        expect(settled).toBe(false);

        // Child exits asynchronously 100ms after timeout -> resolves cleanly now
        await jest.advanceTimersByTimeAsync(100);
        expect(settled).toBe(false);
        psChild.exitCode = 1;
        psChild.emit("exit", 1, null);
        const result = await pending;
        expect(result.ok).toBe(false);
        expect(result.remainingPids).toEqual([]);
        expect(result.error).toMatch(/Timed out/);
        expect(result.error).toMatch(/exited after termination/);

        // Grace window bounds wait if child never emits exit/close
        const stuckChild = new FakePsChild();
        const stuckExecFile = jest.fn(() => stuckChild);
        let stuckSettled = false;
        const stuckPending = updater!.stopBundledInstallProcessesForUpdate({
          platform: "win32",
          isPackaged: true,
          resourcesPath: "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool\\resources",
          env: { SystemRoot: "C:\\Windows" },
          existsSync: () => false,
          timeoutMs: 100,
          killGraceMs: 200,
          execFile: stuckExecFile as never,
        }).then((res) => {
          stuckSettled = true;
          return res;
        });
        await jest.advanceTimersByTimeAsync(150);
        expect(stuckSettled).toBe(false);
        await jest.advanceTimersByTimeAsync(150);
        const stuckResult = await stuckPending;
        expect(stuckResult.ok).toBe(false);
        expect(stuckResult.error).toMatch(/did not exit within termination grace window/);
      } finally {
        jest.useRealTimers();
      }
    });

    it("generates syntactically valid PowerShell script for Windows process cleanup (R23)", () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        updater = require("../updater");
      });

      const scripts = [
        updater!.buildStopBundledInstallProcessesScript(),
        updater!.buildInspectWindowsProcessScript(),
      ];
      for (const script of scripts) {
        expect(script.length).toBeGreaterThan(100);

        // Structural balance check on all platforms (braces, parens, quotes)
        let braceDepth = 0;
        let parenDepth = 0;
        let inSingle = false;
        let inDouble = false;
        for (let i = 0; i < script.length; i += 1) {
          const ch = script[i];
          const prev = i > 0 ? script[i - 1] : "";
          if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            continue;
          }
          if (ch === '"' && !inSingle && prev !== "`") {
            inDouble = !inDouble;
            continue;
          }
          if (inSingle || inDouble) {
            continue;
          }
          if (ch === "{") braceDepth += 1;
          else if (ch === "}") braceDepth -= 1;
          else if (ch === "(") parenDepth += 1;
          else if (ch === ")") parenDepth -= 1;
          expect(braceDepth).toBeGreaterThanOrEqual(0);
          expect(parenDepth).toBeGreaterThanOrEqual(0);
        }
        expect(inSingle).toBe(false);
        expect(inDouble).toBe(false);
        expect(braceDepth).toBe(0);
        expect(parenDepth).toBe(0);
      }

      // When powershell.exe (win32) or pwsh (PATH) is available, parse AST with PowerShell's real Parser
      const { spawnSync } = jest.requireActual("child_process") as typeof import("child_process");
      const psCandidates =
        process.platform === "win32"
          ? [
              `${(process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows").trim()}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
              "pwsh",
            ]
          : ["pwsh"];
      for (const candidate of psCandidates) {
        const probe = spawnSync(candidate, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
          encoding: "utf8",
          timeout: 5000,
        });
        if (probe.error || probe.status !== 0) {
          continue;
        }
        for (const script of scripts) {
          const astCheck = spawnSync(
            candidate,
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($env:NODETOOL_PS_SCRIPT, [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.Message } | Write-Error; exit 1 }",
            ],
            {
              env: { ...process.env, NODETOOL_PS_SCRIPT: script },
              encoding: "utf8",
              timeout: 10_000,
            }
          );
          expect(astCheck.status).toBe(0);
        }
        break;
      }
    });

    (process.platform === "win32" ? it : it.skip)(
      "Windows integration: stops bundled fixture process while leaving external process running (R23)",
      async () => {
        const realFs = jest.requireActual("fs") as typeof import("fs");
        const realOs = jest.requireActual("os") as typeof import("os");
        const realPath = jest.requireActual("path") as typeof import("path");
        const { spawn } = jest.requireActual("child_process") as typeof import("child_process");

        let updater: typeof import("../updater") | undefined;
        jest.isolateModules(() => {
          jest.doMock("electron", () => ({
            app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          }));
          updater = require("../updater");
        });

        const root = realFs.mkdtempSync(realPath.join(realOs.tmpdir(), "nodetool-win-sweep-"));
        const resourcesDir = realPath.join(root, "resources");
        const externalDir = realPath.join(root, "external");
        realFs.mkdirSync(resourcesDir, { recursive: true });
        realFs.mkdirSync(externalDir, { recursive: true });

        const bundledExe = realPath.join(resourcesDir, "fixture-bundled.exe");
        const externalExe = realPath.join(externalDir, "fixture-external.exe");
        realFs.copyFileSync(process.execPath, bundledExe);
        realFs.copyFileSync(process.execPath, externalExe);

        const bundledProc = spawn(bundledExe, ["-e", "setInterval(() => {}, 10000)"], {
          stdio: "ignore",
          windowsHide: true,
        });
        const externalProc = spawn(externalExe, ["-e", "setInterval(() => {}, 10000)"], {
          stdio: "ignore",
          windowsHide: true,
        });

        const closed = Promise.all([bundledProc, externalProc].map(
          child => new Promise<void>(resolve => child.once("close", () => resolve()))
        ));

        try {
          expect(bundledProc.pid).toBeDefined();
          expect(externalProc.pid).toBeDefined();
          const result = await updater!.stopBundledInstallProcessesForUpdate({
            platform: "win32",
            isPackaged: true,
            resourcesPath: resourcesDir,
            currentPid: process.pid,
          });
          expect(result).toEqual({ ok: true, remainingPids: [] });
          // External fixture must still be alive
          expect(() => process.kill(externalProc.pid!, 0)).not.toThrow();
          // Bundled fixture must be gone
          expect(() => process.kill(bundledProc.pid!, 0)).toThrow();
        } finally {
          try {
            bundledProc.kill("SIGKILL");
          } catch {
            // Already stopped.
          }
          try {
            externalProc.kill("SIGKILL");
          } catch {
            // Already stopped.
          }
          // Windows keeps the executable locked until the process has exited.
          await closed;
          realFs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
        }
      }
    );

    it("aborts update install cleanly and restores downloaded state when beforeUpdateQuitHandler cancels (R1)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await downloadedHandler({ version: "0.8.24" });

      updater!.setBeforeUpdateQuitHandler(async () => false);
      const result = await updater!.quitAndInstallUpdate();

      expect(result).toEqual({ ok: true, data: undefined });
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(updater!.isQuittingForUpdate()).toBe(false);
      expect(updater!.hasDownloadedUpdate()).toBe(true);
      expect(updater!.getUpdateState()).toMatchObject({
        status: "downloaded",
        version: "0.8.24",
      });
    });

    it("aborts install and runs failure recovery when beforeUpdateQuitHandler throws unexpectedly (R1, R8)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await downloadedHandler({ version: "0.8.24" });

      const onInstallFailed = jest.fn();
      updater!.setUpdateInstallFailedHandler(onInstallFailed);
      updater!.setBeforeUpdateQuitHandler(async () => {
        throw new Error("window teardown crashed");
      });

      const result = await updater!.quitAndInstallUpdate();
      expect(result).toEqual({
        ok: false,
        error: "window teardown crashed",
        code: "install",
      });
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(updater!.isQuittingForUpdate()).toBe(false);
      expect(updater!.hasDownloadedUpdate()).toBe(false);
      expect(onInstallFailed).toHaveBeenCalledTimes(1);
      expect(updater!.getUpdateState()).toMatchObject({
        status: "error",
        errorCode: "install",
        error: "window teardown crashed",
      });
    });

    it("unlatches and recovers when quitAndInstall emits an error without quitting (R8)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      const errorHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "error"
      )?.[1];
      await downloadedHandler({ version: "0.8.24" });

      const onInstallFailed = jest.fn();
      updater!.setUpdateInstallFailedHandler(onInstallFailed);

      // Simulate BaseUpdater emitting "error" synchronously without quitting
      mockAutoUpdater.quitAndInstall.mockImplementationOnce(() => {
        errorHandler(new Error("No update filepath provided, can't quit and install"));
      });

      const result = await updater!.quitAndInstallUpdate();
      expect(result).toEqual({
        ok: false,
        error: "No update filepath provided, can't quit and install",
        code: "install",
      });
      expect(updater!.isQuittingForUpdate()).toBe(false);
      expect(updater!.hasDownloadedUpdate()).toBe(false);
      expect(updater!.willInstallOnQuit()).toBe(false);
      expect(onInstallFailed).toHaveBeenCalledTimes(1);
      expect(updater!.getUpdateState()).toMatchObject({
        status: "error",
        errorCode: "install",
      });

      // Retrying via manual check works instead of staying permanently latched
      mockAutoUpdater.checkForUpdates.mockClear();
      mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
        const notAvailable = mockAutoUpdater.on.mock.calls.find(
          (call) => call[0] === "update-not-available"
        )?.[1];
        notAvailable?.();
        return { isUpdateAvailable: false };
      });
      const retryState = await updater!.checkForUpdatesManually();
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
      expect(retryState.status).toBe("up-to-date");
    });

    it("clears updateDownloaded when an error arrives after download before explicit install (R8)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      const errorHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "error"
      )?.[1];

      await downloadedHandler({ version: "0.8.24" });
      expect(updater!.hasDownloadedUpdate()).toBe(true);
      expect(updater!.willInstallOnQuit()).toBe(true);

      // Native staging error arrives before user clicks Restart
      errorHandler(new Error("Squirrel staging failed"));
      expect(updater!.hasDownloadedUpdate()).toBe(false);
      expect(updater!.willInstallOnQuit()).toBe(false);
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(false);
      expect(updater!.getUpdateState()).toMatchObject({
        status: "error",
        errorCode: "install",
      });

      // Manual retry runs a fresh check instead of returning cached error
      mockAutoUpdater.checkForUpdates.mockClear();
      mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
        const notAvailable = mockAutoUpdater.on.mock.calls.find(
          (call) => call[0] === "update-not-available"
        )?.[1];
        notAvailable?.();
        return { isUpdateAvailable: false };
      });
      const retried = await updater!.checkForUpdatesManually();
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
      expect(retried.status).toBe("up-to-date");
    });

    it("waits for an in-flight electron-updater check promise to settle before re-checking the new channel (R9)", async () => {
      const mainWinSend = jest.fn();
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0-nightly.20261205.1") },
          BrowserWindow: {
            getAllWindows: () => [
              { isDestroyed: () => false, webContents: { id: 1, getURL: () => "http://127.0.0.1:7777/", send: mainWinSend } },
            ],
          },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      // Mimic electron-updater's shared in-flight checkForUpdatesPromise
      let sharedPendingCheck: Promise<unknown> | null = null;
      let resolveNightlyCheck: (val: unknown) => void = () => {};
      const nightlyCancel = jest.fn();
      const queriedChannels: string[] = [];

      mockAutoUpdater.checkForUpdates.mockImplementation(() => {
        if (sharedPendingCheck) {
          return sharedPendingCheck;
        }
        const channelAtCall = mockAutoUpdater.channel;
        queriedChannels.push(channelAtCall);
        if (channelAtCall === "nightly") {
          sharedPendingCheck = new Promise((resolve) => {
            resolveNightlyCheck = (val) => {
              sharedPendingCheck = null;
              resolve(val);
            };
          });
          return sharedPendingCheck;
        }
        const available = mockAutoUpdater.on.mock.calls.find(
          (call) => call[0] === "update-available"
        )?.[1];
        available?.({ version: "1.1.0" });
        return Promise.resolve({ isUpdateAvailable: true, updateInfo: { version: "1.1.0" } });
      });

      mockGetUpdateChannel.mockReturnValue("nightly");
      await updater!.setupAutoUpdater();
      expect(queriedChannels).toEqual(["nightly"]);
      expect(updater!.getUpdateState()).toMatchObject({ status: "checking", channel: "nightly" });

      // Switch channel to "latest" while Nightly check is STILL in flight
      mockGetUpdateChannel.mockReturnValue("latest");
      const switchPromise = updater!.setupAutoUpdater();
      await Promise.resolve();
      // Immediately broadcasts idle on "latest" and has NOT yet called checkForUpdates again
      expect(updater!.getUpdateState()).toMatchObject({ status: "idle", channel: "latest" });
      expect(queriedChannels).toEqual(["nightly"]);

      // Nightly check emits update-available and resolves with a Nightly version
      const availableHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-available"
      )?.[1];
      availableHandler({ version: "1.2.0-nightly.20261206.1" });
      // Stale Nightly event must NOT publish Nightly under "latest"
      expect(updater!.getUpdateState().version).toBeUndefined();

      resolveNightlyCheck({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.0-nightly.20261206.1" },
        cancellationToken: { cancel: nightlyCancel },
      });

      await switchPromise;
      await new Promise((r) => setImmediate(r));

      expect(nightlyCancel).toHaveBeenCalledTimes(1);
      expect(queriedChannels).toEqual(["nightly", "latest"]);
      expect(updater!.getUpdateState()).toMatchObject({
        status: "available",
        channel: "latest",
        version: "1.1.0",
      });
    });

    it("handles enabling auto-updates AFTER a manual download according to BaseUpdater quit-handler semantics (N2)", async () => {
      // Non-darwin (Windows/Linux): BaseUpdater only registers onQuit if autoInstallOnAppQuit
      // was true at download time; opting in afterward arms pendingOptInInstallOnQuit.
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: false });

      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.checkForUpdatesManually();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await downloadedHandler({ version: "0.8.24" });
      expect(updater!.willInstallOnQuit()).toBe(false);
      expect(updater!.installPendingOptInUpdateOnQuit()).toBe(false);

      // User turns ON automatic updates after manual download
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });
      await updater!.setupAutoUpdater();
      expect(updater!.willInstallOnQuit()).toBe(true);

      // On normal quit after cleanup, installPendingOptInUpdateOnQuit launches silent install (no relaunch)
      expect(updater!.installPendingOptInUpdateOnQuit()).toBe(true);
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledWith(true, false);

      // On darwin, Squirrel never staged the download when autoInstallOnAppQuit was false,
      // so opting in afterward must NOT falsely claim willInstallOnQuit() === true.
      Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: false });
      mockAutoUpdater.on.mockClear();
      mockAutoUpdater.quitAndInstall.mockClear();

      let macUpdater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        macUpdater = require("../updater");
      });

      await macUpdater!.checkForUpdatesManually();
      const macDownloaded = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await macDownloaded({ version: "0.8.24" });
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });
      await macUpdater!.setupAutoUpdater();
      expect(macUpdater!.willInstallOnQuit()).toBe(false);
      expect(macUpdater!.installPendingOptInUpdateOnQuit()).toBe(false);
      // Critical for MacUpdater.quitAndInstall(): keeping autoInstallOnAppQuit false
      // ensures clicking Restart triggers nativeUpdater.checkForUpdates() instead of hanging.
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(false);
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();

      let autoInstallAtQuitAndInstall: boolean | undefined;
      mockAutoUpdater.quitAndInstall.mockImplementationOnce(() => {
        autoInstallAtQuitAndInstall = mockAutoUpdater.autoInstallOnAppQuit;
      });
      const macInstallResult = await macUpdater!.quitAndInstallUpdate();
      expect(macInstallResult).toEqual({ ok: true, data: undefined });
      expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
      expect(autoInstallAtQuitAndInstall).toBe(false);
    });

    it("keeps autoInstallOnAppQuit false after switching channels when new channel is up-to-date (R9)", async () => {
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0-nightly.20261205.1") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      mockGetUpdateChannel.mockReturnValue("nightly");
      await updater!.setupAutoUpdater();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      const notAvailableHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-not-available"
      )?.[1];

      // Nightly completes download with BaseUpdater quit listener armed
      downloadedHandler({ version: "1.2.0-nightly.20261206.1" });
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(true);
      expect(updater!.willInstallOnQuit()).toBe(true);

      // User switches to Stable ("latest") while auto-updates remain enabled,
      // and Stable reports no newer build ("update-not-available").
      mockGetUpdateChannel.mockReturnValue("latest");
      mockAutoUpdater.checkForUpdates.mockImplementationOnce(async () => {
        notAvailableHandler();
        return { isUpdateAvailable: false };
      });
      await updater!.setupAutoUpdater();
      await Promise.resolve();

      expect(updater!.getUpdateState()).toMatchObject({
        status: "up-to-date",
        channel: "latest",
      });
      // Must stay false so BaseUpdater's retained quit listener does NOT install the stale Nightly
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(false);
      expect(updater!.willInstallOnQuit()).toBe(false);

      // Once a genuine Stable release finishes downloading later, autoInstallOnAppQuit
      // re-enables synchronously inside update-downloaded before BaseUpdater.addQuitHandler().
      downloadedHandler({ version: "1.1.0" });
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(true);
      expect(updater!.willInstallOnQuit()).toBe(true);
    });

    it("aborts quitAndInstallUpdate without calling installer if error arrives during beforeUpdateQuit (M1)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      const errorHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "error"
      )?.[1];
      downloadedHandler({ version: "0.8.24" });

      let finishBeforeQuit: (proceed: boolean) => void = () => {};
      updater!.setBeforeUpdateQuitHandler(
        () =>
          new Promise<boolean>((resolve) => {
            finishBeforeQuit = resolve;
          })
      );

      const installPromise = updater!.quitAndInstallUpdate();
      await Promise.resolve();
      expect(updater!.getUpdateState().status).toBe("installing");

      // Async updater error arrives while windows are still flushing drafts
      errorHandler(new Error("Squirrel staging failed mid-flush"));
      expect(updater!.isQuittingForUpdate()).toBe(false);
      expect(updater!.getUpdateState()).toMatchObject({
        status: "error",
        errorCode: "install",
        error: "Squirrel staging failed mid-flush",
      });

      // Even if beforeQuit resolves true afterward, installer MUST NOT run
      finishBeforeQuit(true);
      const result = await installPromise;
      expect(result).toEqual({
        ok: false,
        error: "Squirrel staging failed mid-flush",
        code: "install",
      });
      expect(mockAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(updater!.getUpdateState()).toMatchObject({
        status: "error",
        errorCode: "install",
        error: "Squirrel staging failed mid-flush",
      });
    });

    it("invalidates downloaded and in-flight updates when switching channels (R9)", async () => {
      const mainWinSend = jest.fn();
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("1.0.0-nightly.20261205.1") },
          BrowserWindow: {
            getAllWindows: () => [
              { isDestroyed: () => false, webContents: { id: 1, getURL: () => "http://127.0.0.1:7777/", send: mainWinSend } },
            ],
          },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      mockGetUpdateChannel.mockReturnValue("nightly");
      await updater!.setupAutoUpdater();

      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await downloadedHandler({ version: "1.2.0-nightly.20261206.1" });
      expect(updater!.hasDownloadedUpdate()).toBe(true);
      expect(updater!.willInstallOnQuit()).toBe(true);

      // Switch to Stable channel
      mockGetUpdateChannel.mockReturnValue("latest");
      mockAutoUpdater.checkForUpdates.mockClear();
      mainWinSend.mockClear();

      await updater!.setupAutoUpdater();

      expect(updater!.hasDownloadedUpdate()).toBe(false);
      expect(updater!.willInstallOnQuit()).toBe(false);
      expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
      expect(updater!.getUpdateState()).toMatchObject({
        status: "checking",
        channel: "latest",
      });
      // Push broadcast matches pull snapshot
      expect(mainWinSend).toHaveBeenCalledWith(
        "update-state-changed",
        expect.objectContaining({ status: "checking", channel: "latest" })
      );

      // Now test cancelling an in-flight download on channel switch
      const cancelMock = jest.fn();
      let rejectDownload: (err: Error) => void = () => {};
      mockAutoUpdater.checkForUpdates.mockResolvedValueOnce({
        cancellationToken: { cancel: cancelMock },
        downloadPromise: new Promise((_res, rej) => {
          rejectDownload = rej;
        }),
      });
      mockGetUpdateChannel.mockReturnValue("nightly");
      await updater!.setupAutoUpdater();
      await Promise.resolve();
      await Promise.resolve();

      mockGetUpdateChannel.mockReturnValue("latest");
      const switchPromise = updater!.setupAutoUpdater();
      await Promise.resolve();
      expect(cancelMock).toHaveBeenCalledTimes(1);

      const cancellationError = new Error("Cancelled");
      cancellationError.name = "CancellationError";
      rejectDownload(cancellationError);
      await switchPromise;
      await new Promise((resolve) => setImmediate(resolve));
      expect(updater!.getUpdateState().status).not.toBe("error");
    });

    it("cancels and ignores stale events when auto-updates are disabled mid-check (R10)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      const cancelMock = jest.fn();
      let resolveCheck: (val: unknown) => void = () => {};
      mockAutoUpdater.checkForUpdates.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveCheck = resolve;
        })
      );

      await updater!.setupAutoUpdater();
      expect(updater!.getUpdateState().status).toBe("checking");

      // Turn off auto-updates while check is still pending
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: false });
      await updater!.setupAutoUpdater();
      expect(updater!.getUpdateState().status).toBe("idle");

      const availableHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-available"
      )?.[1];
      const progressHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "download-progress"
      )?.[1];

      // Stale events from the superseded check are ignored
      availableHandler({ version: "0.8.25" });
      progressHandler({ percent: 15, transferred: 15, total: 100, bytesPerSecond: 10 });
      expect(updater!.getUpdateState().status).toBe("idle");

      // Resolving the old check cancels its token
      resolveCheck({ cancellationToken: { cancel: cancelMock } });
      await Promise.resolve();
      await Promise.resolve();
      expect(cancelMock).toHaveBeenCalledTimes(1);
      expect(updater!.getUpdateState().status).toBe("idle");
    });

    it("sets downloading: false on update-available when autoDownload is false (R10)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      mockAutoUpdater.autoDownload = false;
      const availableHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-available"
      )?.[1];
      availableHandler({ version: "0.8.25" });
      expect(updater!.getUpdateState()).toMatchObject({
        status: "available",
        version: "0.8.25",
        downloading: false,
      });
    });

    it("transitions to unsupported when checkForUpdates resolves null without emitting events (R11)", async () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      mockAutoUpdater.checkForUpdates.mockResolvedValueOnce(null);
      const state = await updater!.checkForUpdatesManually();
      expect(state).toMatchObject({
        status: "unsupported",
        currentVersion: "0.8.21",
        manualCheck: true,
        requestId: 1,
      });
      expect(state.revision).toBeGreaterThan(1);
    });

    it("increments revision and requestId and rebroadcasts on manual checks even when downloaded or missing config (R12, R13)", async () => {
      const mainWinSend = jest.fn();
      const untrustedWinSend = jest.fn();
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
          BrowserWindow: {
            getAllWindows: () => [
              { isDestroyed: () => false, webContents: { id: 1, getURL: () => "http://127.0.0.1:7777/", send: mainWinSend } },
              { isDestroyed: () => false, webContents: { id: 3, getURL: () => "https://evil.example/", send: untrustedWinSend } },
            ],
          },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.setupAutoUpdater();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await downloadedHandler({ version: "0.8.24" });
      const downloadedRev = updater!.getUpdateState().revision;

      mainWinSend.mockClear();
      const reveal1 = await updater!.checkForUpdatesManually();
      expect(reveal1.status).toBe("downloaded");
      expect(reveal1.requestId).toBe(1);
      expect(reveal1.revision).toBeGreaterThan(downloadedRev);
      expect(mainWinSend).toHaveBeenCalledWith(
        "update-state-changed",
        expect.objectContaining({ status: "downloaded", requestId: 1, revision: reveal1.revision })
      );

      mainWinSend.mockClear();
      const reveal2 = await updater!.checkForUpdatesManually();
      expect(reveal2.requestId).toBe(2);
      expect(reveal2.revision).toBeGreaterThan(reveal1.revision);
      expect(mainWinSend).toHaveBeenCalledWith(
        "update-state-changed",
        expect.objectContaining({ status: "downloaded", requestId: 2, revision: reveal2.revision })
      );
      // Untrusted origins never receive update broadcasts
      expect(untrustedWinSend).not.toHaveBeenCalled();
    });

    it("tracks willInstallOnQuit for manual opt-out and locks out late downloads during shutdown (R4, R5)", async () => {
      mockReadSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: false });
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        jest.doMock("../settings", () => ({
          readSettings: mockReadSettings,
          readSettingsAsync: mockReadSettingsAsync,
          getUpdateChannel: mockGetUpdateChannel,
          getDefaultUpdateChannel: mockGetDefaultUpdateChannel,
        }));
        updater = require("../updater");
      });

      await updater!.checkForUpdatesManually();
      const downloadedHandler = mockAutoUpdater.on.mock.calls.find(
        (call) => call[0] === "update-downloaded"
      )?.[1];
      await downloadedHandler({ version: "0.8.24" });

      // Manual check with autoUpdatesEnabled: false downloads but must NOT auto-install on quit
      expect(updater!.hasDownloadedUpdate()).toBe(true);
      expect(updater!.willInstallOnQuit()).toBe(false);

      // Even if autoInstallOnAppQuit were enabled, locking shutdown prevents late download flip
      mockAutoUpdater.autoInstallOnAppQuit = true;
      updater!.disableInstallOnQuitForShutdown();
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(false);
      await downloadedHandler({ version: "0.8.24" });
      expect(mockAutoUpdater.autoInstallOnAppQuit).toBe(false);
      expect(updater!.willInstallOnQuit()).toBe(false);
    });

    it("classifies updater errors into structured AppUpdateErrorCode categories (R20)", () => {
      let updater: typeof import("../updater") | undefined;
      jest.isolateModules(() => {
        jest.doMock("electron", () => ({
          app: { isPackaged: true, getVersion: jest.fn().mockReturnValue("0.8.21") },
        }));
        updater = require("../updater");
      });

      const classify = updater!.classifyUpdateError;
      expect(classify(new Error("ENOENT: no such file or directory, open 'app-update.yml'"))).toBe("missing-config");
      expect(classify(Object.assign(new Error("Invalid signature"), { code: "ERR_UPDATER_INVALID_SIGNATURE" }))).toBe("signature");
      expect(classify(new Error("New version is not signed by the application owner"))).toBe("signature");
      expect(classify(new Error("Invalid Authenticode signature"))).toBe("signature");
      expect(classify(Object.assign(new Error("getaddrinfo ENOTFOUND github.com"), { code: "ENOTFOUND" }))).toBe("network");
      expect(classify(new Error("net::ERR_INTERNET_DISCONNECTED"))).toBe("network");
      expect(classify(new Error("HttpError: 503 Service Unavailable"))).toBe("network");
      expect(classify(new Error("HttpError: 404 Not Found"))).toBe("network");
      expect(classify(new Error("sha512 checksum mismatch"))).toBe("download");
      expect(classify(new Error("ENOSPC disk full"), { phase: "download" })).toBe("download");
      expect(classify(new Error("spawn failed"), { phase: "install" })).toBe("install");
      expect(classify(new Error("something unexpected"))).toBe("unknown");
    });
  });
});
