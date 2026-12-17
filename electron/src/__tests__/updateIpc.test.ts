/**
 * R16 & R17 regression tests:
 * - Update IPC handlers (`UPDATE_GET_STATE`, `UPDATE_CHECK`, `INSTALL_UPDATE`)
 *   reject isolated cloud windows and untrusted origins with a discriminated
 *   `{ ok: false, error, code: "ipc" }` result instead of throwing.
 * - Valid local windows receive `{ ok: true, data }` results.
 * - Unexpected main-process errors are caught and returned as `{ ok: false }`
 *   so exceptions never cross the IPC boundary.
 */
const IpcChannels = {
  UPDATE_GET_STATE: "update-get-state",
  UPDATE_CHECK: "update-check",
  INSTALL_UPDATE: "install-update",
  UPDATE_STATE_CHANGED: "update-state-changed",
  UPDATE_AVAILABLE: "update-available",
  VST_STATUS: "vst-status",
  VST_SCAN: "vst-scan",
  VST_RENDER: "vst-render",
  VST_OPEN_EDITOR: "vst-open-editor",
  VST_CLOSE_EDITOR: "vst-close-editor",
  VST_LIST_PRESETS: "vst-list-presets",
  VST_SELECT_PRESET: "vst-select-preset",
  VST_GET_PARAMETERS: "vst-get-parameters",
  VST_SET_PARAMETERS: "vst-set-parameters",
  VST_EVENT: "vst-event",
  GET_SERVER_STATE: "get-server-state",
  OPEN_LOG_FILE: "open-log-file",
  SHOW_ITEM_IN_FOLDER: "show-item-in-folder",
  START_SERVER: "start-server",
  RESTART_SERVER: "restart-server",
  WINDOW_CLOSE: "window-close",
  WINDOW_MINIMIZE: "window-minimize",
  WINDOW_MAXIMIZE: "window-maximize",
  CLIPBOARD_WRITE_TEXT: "clipboard-write-text",
  CLIPBOARD_READ_TEXT: "clipboard-read-text",
  CLIPBOARD_READ_FILE_PATHS: "clipboard-read-file-paths",
  CLIPBOARD_READ_BUFFER: "clipboard-read-buffer",
  CLIPBOARD_GET_CONTENT_INFO: "clipboard-get-content-info",
  CLIPBOARD_AVAILABLE_FORMATS: "clipboard-available-formats",
  ON_CREATE_WORKFLOW: "on-create-workflow",
  ON_UPDATE_WORKFLOW: "on-update-workflow",
  ON_DELETE_WORKFLOW: "on-delete-workflow",
  PACKAGE_LIST_AVAILABLE: "package-list-available",
  PACKAGE_LIST_INSTALLED: "package-list-installed",
  PACKAGE_INSTALL: "package-install",
  PACKAGE_UNINSTALL: "package-uninstall",
  PACKAGE_UPDATE: "package-update",
  PACKAGE_OPEN_EXTERNAL: "package-open-external",
  PACKAGE_SEARCH_NODES: "package-search-nodes",
  PACKAGE_VERSION_CHECK: "package-version-check",
  PACKAGE_STALE_LIST: "package-stale-list",
  NODE_PACK_LIST_INSTALLED: "node-pack-list-installed",
  NODE_PACK_INSTALL: "node-pack-install",
  NODE_PACK_UNINSTALL: "node-pack-uninstall",
  NODE_PACK_TRUST: "node-pack-trust",
  NODE_PACK_GET_INSTALL_DIR: "node-pack-get-install-dir",
  BUILTIN_PACK_LIST: "builtin-pack-list",
  BUILTIN_PACK_SET_ENABLED: "builtin-pack-set-enabled",
  RUNTIME_PACKAGE_STATUSES: "runtime-package-statuses",
  RUNTIME_PACKAGE_INSTALL: "runtime-package-install",
  RUNTIME_PACKAGE_UNINSTALL: "runtime-package-uninstall",
  RUNTIME_PACKAGE_UPDATE: "runtime-package-update",
  RUNTIME_GET_INSTALL_LOCATION: "runtime-get-install-location",
  RUNTIME_SELECT_INSTALL_LOCATION: "runtime-select-install-location",
  GET_LOGS: "get-logs",
  CLEAR_LOGS: "clear-logs",
  SHELL_SHOW_ITEM_IN_FOLDER: "shell-show-item-in-folder",
  SHELL_OPEN_PATH: "shell-open-path",
  SHELL_OPEN_EXTERNAL: "shell-open-external",
  SHELL_BEEP: "shell-beep",
  SETTINGS_GET_CLOSE_BEHAVIOR: "settings-get-close-behavior",
  SETTINGS_SET_CLOSE_BEHAVIOR: "settings-set-close-behavior",
  SETTINGS_GET_AUTO_UPDATES: "settings-get-auto-updates",
  SETTINGS_SET_AUTO_UPDATES: "settings-set-auto-updates",
  SETTINGS_GET_UPDATE_CHANNEL: "settings-get-update-channel",
  SETTINGS_SET_UPDATE_CHANNEL: "settings-set-update-channel",
  SHOW_SETTINGS: "show-settings",
  VAULT_LIST: "vault-list",
  VAULT_CREATE: "vault-create",
  VAULT_RENAME: "vault-rename",
  VAULT_DELETE: "vault-delete",
  VAULT_SWITCH: "vault-switch",
  FILE_EXPLORER_OPEN_PATH: "file-explorer-open-path",
  FILE_EXPLORER_OPEN_DIRECTORY: "file-explorer-open-directory",
  FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY: "file-explorer-open-system-directory",
  GET_SYSTEM_INFO: "get-system-info",
  DIALOG_OPEN_FILE: "dialog-open-file",
  DIALOG_OPEN_FOLDER: "dialog-open-folder",
  FILE_READ_AS_DATA_URL: "file-read-as-data-url",
  FILE_READ_BUFFER: "file-read-buffer",
  FRONTEND_LOG: "frontend-log",
  MCP_INSTALL_BUNDLE: "mcp-install-bundle",
  CLOUD_ACCOUNT_STATE: "cloud-account-state",
  CLOUD_ACCOUNT_SIGN_IN: "cloud-account-sign-in",
  CLOUD_ACCOUNT_CANCEL_SIGN_IN: "cloud-account-cancel-sign-in",
  CLOUD_ACCOUNT_SIGN_OUT: "cloud-account-sign-out",
  CLOUD_REQUEST: "cloud-request",
  CLOUD_TRANSFER: "cloud-transfer",
  CLOUD_SOCKET_OPEN: "cloud-socket-open",
  CLOUD_SOCKET_SEND: "cloud-socket-send",
  CLOUD_SOCKET_CLOSE: "cloud-socket-close",
  CLOUD_WINDOW_OPEN: "cloud-window-open",
  CLOUD_WINDOW_ORIGIN: "cloud-window-origin",
  CLOUD_WINDOW_READY: "cloud-window-ready",
  CLOUD_WINDOW_FLUSHED: "cloud-window-flushed",
  CLOUD_LOCAL_CALL: "cloud-local-call",
  SYSTEM_NOTIFICATION_SHOW: "system-notification-show",
  MENU_SET_SNAP_TO_GRID: "menu-set-snap-to-grid",
  MENU_SET_CLOUD_TRANSFER: "menu-set-cloud-transfer",
};

jest.mock("../types.d", () => ({ IpcChannels, IpcEvents: {}, IpcResponse: {} }));
jest.mock("../logger", () => ({ logMessage: jest.fn() }));
jest.mock("../server", () => ({
  getServerState: jest.fn(),
  openLogFile: jest.fn(),
  showItemInFolder: jest.fn(),
  initializeBackendServer: jest.fn(),
  restartServer: jest.fn(),
}));
jest.mock("../shortcuts", () => ({
  registerWorkflowShortcut: jest.fn(),
  unregisterWorkflowShortcut: jest.fn(),
  setupWorkflowShortcuts: jest.fn(),
}));
jest.mock("../tray", () => ({ emitServerStateChanged: jest.fn() }));
jest.mock("../window", () => ({ openSettingsInMainWindow: jest.fn() }));
jest.mock("../menu", () => ({ setMenuCloudTransfer: jest.fn(), setMenuSnapToGrid: jest.fn() }));
jest.mock("../mcpBundle", () => ({ installMcpBundle: jest.fn() }));
jest.mock("../vaults", () => ({
  createVault: jest.fn(),
  renameVault: jest.fn(),
  deleteVault: jest.fn(),
  getVaultList: jest.fn(),
}));
jest.mock("../vaultSwitch", () => ({ applyVaultSwitch: jest.fn() }));
jest.mock("../systemNotifications", () => ({ showSystemNotification: jest.fn() }));
const mockSettings = {
  readSettingsAsync: jest.fn().mockResolvedValue({ autoUpdatesEnabled: true }),
  updateSetting: jest.fn(),
  getUpdateChannel: jest.fn().mockReturnValue("latest"),
  normalizeUpdateChannel: jest.fn((v: unknown) =>
    v === "latest" || v === "nightly" ? v : null,
  ),
  setUpdateChannel: jest.fn((v: string) => v),
};
jest.mock("../settings", () => mockSettings);
jest.mock("../packageManager", () => ({
  fetchAvailablePackages: jest.fn(),
  listInstalledPackages: jest.fn(),
  installPackage: jest.fn(),
  uninstallPackage: jest.fn(),
  updatePackage: jest.fn(),
  validateRepoId: jest.fn(),
  searchNodes: jest.fn(),
  checkExpectedPackageVersions: jest.fn(),
  getStalePacks: jest.fn(),
  getRuntimePackageStatuses: jest.fn(),
  installRuntimePackage: jest.fn(),
  RUNTIME_PACKAGE_IDS: [],
}));
jest.mock("../nodePackManager", () => ({
  listInstalledNodePacks: jest.fn(),
  installNodePack: jest.fn(),
  uninstallNodePack: jest.fn(),
  trustNodePack: jest.fn(),
  getNodePackInstallRoot: jest.fn(),
}));
jest.mock("../builtinPacks", () => ({
  listBuiltinPacks: jest.fn(),
  setBuiltinPackEnabled: jest.fn(),
}));
jest.mock("../cloudAccount", () => ({
  getCloudAccount: jest.fn(() => ({
    state: jest.fn(),
    signIn: jest.fn(),
    cancelSignIn: jest.fn(),
    signOut: jest.fn(),
    request: jest.fn(),
  })),
  getCloudSockets: jest.fn(() => ({ open: jest.fn(), send: jest.fn(), close: jest.fn() })),
}));

const mockCloudWindow = {
  isCloudWindow: jest.fn((id: number) => id === 99),
  originFor: jest.fn((id: number) =>
    id === 99 ? { server: "https://cloud.example", account: "acc-1" } : null,
  ),
  mayCallCloud: jest.fn(() => true),
  open: jest.fn(),
  takePending: jest.fn(),
  flushed: jest.fn(),
};
jest.mock("../cloudWindowHost", () => ({
  getCloudWindow: () => mockCloudWindow,
  cloudWindowLocalCall: jest.fn(),
}));

const mockUpdater = {
  setupAutoUpdater: jest.fn().mockResolvedValue(undefined),
  getUpdateState: jest.fn(),
  checkForUpdatesManually: jest.fn(),
  quitAndInstallUpdate: jest.fn(),
};
jest.mock("../updater", () => mockUpdater);

type RegisteredIpcHandler = (
  event: unknown,
  data?: unknown,
) => Promise<AppUpdateIpcResult<AppUpdateState | void>>;
const registeredHandlers = new Map<string, RegisteredIpcHandler>();

jest.mock("electron", () => ({
  app: {
    isPackaged: false,
    getPath: jest.fn(() => "/mock/userData"),
    getAppPath: jest.fn(() => "/mock/app"),
    getVersion: jest.fn(() => "0.8.21"),
    on: jest.fn(),
  },
  ipcMain: {
    handle: jest.fn((channel: string, fn: RegisteredIpcHandler) => {
      registeredHandlers.set(channel, fn);
    }),
    on: jest.fn(),
    once: jest.fn(),
    removeHandler: jest.fn(),
    removeAllListeners: jest.fn(),
  },
  BrowserWindow: {
    getAllWindows: jest.fn(() => []),
    fromWebContents: jest.fn(),
  },
  clipboard: {
    writeText: jest.fn(),
    readText: jest.fn(),
    availableFormats: jest.fn(() => []),
  },
  shell: {
    openExternal: jest.fn(),
    openPath: jest.fn(),
    showItemInFolder: jest.fn(),
    beep: jest.fn(),
  },
  dialog: { showOpenDialog: jest.fn() },
}));

import { initializeIpcHandlers } from "../ipc";
import type { AppUpdateIpcResult, AppUpdateState } from "../types.d";

describe("Update IPC isolation and result contract (R16, R17)", () => {
  const localEvent = {
    sender: { id: 1, getURL: () => "http://127.0.0.1:7777/" },
    senderFrame: { url: "http://127.0.0.1:7777/" },
  };
  const cloudEvent = {
    sender: { id: 99, getURL: () => "http://127.0.0.1:7777/" },
    senderFrame: { url: "http://127.0.0.1:7777/" },
  };
  const untrustedEvent = {
    sender: { id: 12, getURL: () => "https://evil.example/" },
    senderFrame: { url: "https://evil.example/" },
  };

  beforeAll(() => {
    initializeIpcHandlers();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdater.getUpdateState.mockReturnValue({
      status: "idle",
      revision: 1,
      currentVersion: "0.8.21",
      channel: "latest",
    });
    mockUpdater.checkForUpdatesManually.mockResolvedValue({
      status: "up-to-date",
      revision: 2,
      requestId: 1,
      currentVersion: "0.8.21",
      channel: "latest",
      manualCheck: true,
    });
    mockUpdater.quitAndInstallUpdate.mockResolvedValue({ ok: true, data: undefined });
  });

  it("returns discriminated ok results for trusted local windows", async () => {
    await expect(
      registeredHandlers.get(IpcChannels.UPDATE_GET_STATE)!(localEvent),
    ).resolves.toEqual({
      ok: true,
      data: {
        status: "idle",
        revision: 1,
        currentVersion: "0.8.21",
        channel: "latest",
      },
    });

    await expect(
      registeredHandlers.get(IpcChannels.UPDATE_CHECK)!(localEvent),
    ).resolves.toEqual({
      ok: true,
      data: {
        status: "up-to-date",
        revision: 2,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: true,
      },
    });

    await expect(
      registeredHandlers.get(IpcChannels.INSTALL_UPDATE)!(localEvent),
    ).resolves.toEqual({
      ok: true,
      data: undefined,
    });
  });

  it("rejects the isolated cloud window with a structured ipc error without throwing", async () => {
    for (const channel of [
      IpcChannels.UPDATE_GET_STATE,
      IpcChannels.UPDATE_CHECK,
      IpcChannels.INSTALL_UPDATE,
    ]) {
      const result = await registeredHandlers.get(channel)!(cloudEvent);
      expect(result).toEqual({
        ok: false,
        error: expect.stringMatching(/cloud window/i),
        code: "ipc",
      });
    }
    expect(mockUpdater.getUpdateState).not.toHaveBeenCalled();
    expect(mockUpdater.checkForUpdatesManually).not.toHaveBeenCalled();
    expect(mockUpdater.quitAndInstallUpdate).not.toHaveBeenCalled();
  });

  it("rejects untrusted origins and invalid senders with a structured ipc error", async () => {
    for (const event of [untrustedEvent, { sender: null }]) {
      for (const channel of [
        IpcChannels.UPDATE_GET_STATE,
        IpcChannels.UPDATE_CHECK,
        IpcChannels.INSTALL_UPDATE,
      ]) {
        const result = await registeredHandlers.get(channel)!(event);
        expect(result).toEqual({
          ok: false,
          error: expect.stringMatching(/trusted local/i),
          code: "ipc",
        });
      }
    }
    expect(mockUpdater.getUpdateState).not.toHaveBeenCalled();
    expect(mockUpdater.checkForUpdatesManually).not.toHaveBeenCalled();
    expect(mockUpdater.quitAndInstallUpdate).not.toHaveBeenCalled();
  });

  it("catches unexpected handler failures and returns structured error results without throwing", async () => {
    mockUpdater.getUpdateState.mockImplementationOnce(() => {
      throw new Error("state failure");
    });
    mockUpdater.checkForUpdatesManually.mockRejectedValueOnce(new Error("check failure"));
    mockUpdater.quitAndInstallUpdate.mockRejectedValueOnce(new Error("install failure"));

    await expect(
      registeredHandlers.get(IpcChannels.UPDATE_GET_STATE)!(localEvent),
    ).resolves.toEqual({
      ok: false,
      error: "state failure",
      code: "ipc",
    });

    await expect(
      registeredHandlers.get(IpcChannels.UPDATE_CHECK)!(localEvent),
    ).resolves.toEqual({
      ok: false,
      error: "check failure",
      code: "ipc",
    });

    await expect(
      registeredHandlers.get(IpcChannels.INSTALL_UPDATE)!(localEvent),
    ).resolves.toEqual({
      ok: false,
      error: "install failure",
      code: "install",
    });
  });

  it("R17: catches throwing sender validation inside try/catch and returns structured ipc error", async () => {
    const throwingSenderEvent = {
      sender: {
        id: 5,
        getURL: () => {
          throw new Error("sender destroyed");
        },
      },
      senderFrame: null,
    };

    for (const channel of [
      IpcChannels.UPDATE_GET_STATE,
      IpcChannels.UPDATE_CHECK,
      IpcChannels.INSTALL_UPDATE,
    ]) {
      await expect(registeredHandlers.get(channel)!(throwingSenderEvent)).resolves.toEqual({
        ok: false,
        error: "sender destroyed",
        code: "ipc",
      });
    }

    mockCloudWindow.isCloudWindow.mockImplementationOnce(() => {
      throw new Error("cloud lookup exploded");
    });
    await expect(
      registeredHandlers.get(IpcChannels.UPDATE_GET_STATE)!(localEvent),
    ).resolves.toEqual({
      ok: false,
      error: "cloud lookup exploded",
      code: "ipc",
    });
  });

  it("R16: blocks cloud windows and untrusted origins from update preference settings IPC channels", async () => {
    // Trusted local window succeeds
    mockSettings.readSettingsAsync.mockResolvedValue({ autoUpdatesEnabled: true });
    mockSettings.getUpdateChannel.mockReturnValue("nightly");
    mockSettings.setUpdateChannel.mockReturnValue("nightly");
    await expect(
      registeredHandlers.get(IpcChannels.SETTINGS_GET_AUTO_UPDATES)!(localEvent),
    ).resolves.toBe(true);
    await expect(
      registeredHandlers.get(IpcChannels.SETTINGS_SET_AUTO_UPDATES)!(localEvent, false),
    ).resolves.toBeUndefined();
    await expect(
      registeredHandlers.get(IpcChannels.SETTINGS_GET_UPDATE_CHANNEL)!(localEvent),
    ).resolves.toBe("nightly");
    await expect(
      registeredHandlers.get(IpcChannels.SETTINGS_SET_UPDATE_CHANNEL)!(localEvent, "nightly"),
    ).resolves.toBe("nightly");

    jest.clearAllMocks();

    const preferenceChannels: Array<[string, unknown?]> = [
      [IpcChannels.SETTINGS_GET_AUTO_UPDATES],
      [IpcChannels.SETTINGS_SET_AUTO_UPDATES, true],
      [IpcChannels.SETTINGS_GET_UPDATE_CHANNEL],
      [IpcChannels.SETTINGS_SET_UPDATE_CHANNEL, "nightly"],
    ];

    for (const [channel, arg] of preferenceChannels) {
      await expect(registeredHandlers.get(channel)!(cloudEvent, arg)).rejects.toThrow(
        /cloud window/i,
      );
      await expect(registeredHandlers.get(channel)!(untrustedEvent, arg)).rejects.toThrow(
        /trusted local/i,
      );
    }

    expect(mockSettings.updateSetting).not.toHaveBeenCalled();
    expect(mockSettings.setUpdateChannel).not.toHaveBeenCalled();
    expect(mockUpdater.setupAutoUpdater).not.toHaveBeenCalled();
  });
});
