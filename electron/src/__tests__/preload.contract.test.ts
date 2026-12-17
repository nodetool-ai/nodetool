/**
 * Preload contract regression tests.
 *
 * The preload script is the trust boundary between the renderer and the
 * Electron main process. Electron 36/37/38/39 all changed contextBridge
 * behavior at least once (transferable types, sandbox interaction, deep
 * proxies for functions). This suite pins:
 *
 *   1. The exact namespaces exposed on `window.api` and `window.electronAPI`.
 *   2. Each exposed function routes to the correct IPC channel.
 *   3. Argument validation rejects obviously malicious input
 *      (path traversal, embedded NULs, oversized URLs).
 *
 * The test imports `preload.ts` against a mocked `electron` module, then
 * inspects the object passed to `contextBridge.exposeInMainWorld`.
 */

// `types.d.ts` is a declaration file — TypeScript elides it at runtime,
// so `IpcChannels` has no runtime value under ts-jest. Provide the string
// map here and mirror it into `../types.d` so preload.ts sees it.
const IpcChannels = {
  GET_SERVER_STATE: "get-server-state",
  OPEN_LOG_FILE: "open-log-file",
  SHOW_ITEM_IN_FOLDER: "show-item-in-folder",
  FILE_EXPLORER_OPEN_PATH: "file-explorer-open-path",
  FILE_EXPLORER_OPEN_DIRECTORY: "file-explorer-open-directory",
  FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY: "file-explorer-open-system-directory",
  START_SERVER: "start-server",
  RESTART_SERVER: "restart-server",
  BOOT_MESSAGE: "boot-message",
  SERVER_STARTED: "server-started",
  SERVER_LOG: "server-log",
  SERVER_ERROR: "server-error",
  UPDATE_PROGRESS: "update-progress",
  UPDATE_AVAILABLE: "update-available",
  UPDATE_GET_STATE: "update-get-state",
  UPDATE_CHECK: "update-check",
  UPDATE_STATE_CHANGED: "update-state-changed",
  INSTALL_UPDATE: "install-update",
  WINDOW_CLOSE: "window-close",
  WINDOW_MINIMIZE: "window-minimize",
  WINDOW_MAXIMIZE: "window-maximize",
  MENU_EVENT: "menu-event",
  MENU_SET_SNAP_TO_GRID: "menu-set-snap-to-grid",
  MENU_SET_CLOUD_TRANSFER: "menu-set-cloud-transfer",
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
  PACKAGE_UPDATES_AVAILABLE: "package-updates-available",
  PACKAGE_VERSION_CHECK: "package-version-check",
  PACKAGE_STALE_LIST: "package-stale-list",
  NODE_PACK_LIST_INSTALLED: "node-pack-list-installed",
  NODE_PACK_INSTALL: "node-pack-install",
  NODE_PACK_UNINSTALL: "node-pack-uninstall",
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
  SETTINGS_GET_CLOSE_BEHAVIOR: "settings-get-close-behavior",
  SETTINGS_SET_CLOSE_BEHAVIOR: "settings-set-close-behavior",
  SETTINGS_GET_AUTO_UPDATES: "settings-get-auto-updates",
  SETTINGS_SET_AUTO_UPDATES: "settings-set-auto-updates",
  SETTINGS_GET_UPDATE_CHANNEL: "settings-get-update-channel",
  SETTINGS_SET_UPDATE_CHANNEL: "settings-set-update-channel",
  SHOW_SETTINGS: "show-settings",
  GET_SYSTEM_INFO: "get-system-info",
  DIALOG_OPEN_FILE: "dialog-open-file",
  DIALOG_OPEN_FOLDER: "dialog-open-folder",
  FRONTEND_LOG: "frontend-log",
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
  SYSTEM_NOTIFICATION_SHOW: "system-notification-show",
  CLOUD_ACCOUNT_STATE: "cloud-account-state",
  CLOUD_ACCOUNT_SIGN_IN: "cloud-account-sign-in",
  CLOUD_ACCOUNT_CANCEL_SIGN_IN: "cloud-account-cancel-sign-in",
  CLOUD_ACCOUNT_SIGN_OUT: "cloud-account-sign-out",
  CLOUD_ACCOUNT_EVENT: "cloud-account-event",
  CLOUD_WINDOW_ORIGIN: "cloud-window-origin",
  CLOUD_WINDOW_CLOSING: "cloud-window-closing",
  CLOUD_WINDOW_FLUSHED: "cloud-window-flushed",
} as const;

jest.mock("../types.d", () => ({ IpcChannels, IpcEvents: {} }));

const electronMock = jest.requireActual("../__mocks__/electron");
jest.mock("electron", () => electronMock);

jest.mock("../logger", () => ({ logMessage: jest.fn() }));

import type { PreloadApi } from "../preload";

describe("preload contract", () => {
  let api: PreloadApi;
  let exposedNames: string[];

  beforeAll(() => {
    jest.mocked(electronMock.contextBridge.exposeInMainWorld).mockClear();
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();
    jest.mocked(electronMock.ipcRenderer.send).mockClear();
    jest.mocked(electronMock.ipcRenderer.on).mockClear();

    require("../preload");

    const calls = jest.mocked(electronMock.contextBridge.exposeInMainWorld)
      .mock.calls;
    exposedNames = calls.map((c: unknown[]) => c[0] as string);
    // Both window.api and window.electronAPI receive the same object.
    api = calls[0][1] as PreloadApi;
  });

  test("exposes both 'api' and 'electronAPI' globals (legacy compat)", () => {
    expect(exposedNames).toEqual(expect.arrayContaining(["api", "electronAPI"]));
    expect(exposedNames).toHaveLength(2);
  });

  test("exposed object has the documented namespace surface", () => {
    // If a namespace is renamed, removed, or added, this test fails — review
    // the renderer side too. Hardcoded so the migration cannot silently
    // drop a capability.
    const expectedNamespaces = [
      "platform",
      "server",
      "workflows",
      "packages",
      "nodePacks",
      "updates",
      "settings",
      "dialog",
      "files",
      "logging",
      "windowControls",
    ];
    for (const ns of expectedNamespaces) {
      expect(api).toHaveProperty(ns);
    }
  });

  test("server namespace methods route to expected IPC channels", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();

    api.server.getState();
    api.server.start();
    api.server.restart();

    const channels = jest.mocked(electronMock.ipcRenderer.invoke).mock.calls
      .map((c: unknown[]) => c[0]);

    expect(channels).toEqual([
      IpcChannels.GET_SERVER_STATE,
      IpcChannels.START_SERVER,
      IpcChannels.RESTART_SERVER,
    ]);
  });

  test("packages namespace methods route to expected IPC channels", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();

    api.packages.listAvailable();
    api.packages.listInstalled();
    api.packages.install("nodetool-ai/nodetool-base");
    api.packages.uninstall("nodetool-ai/nodetool-base");

    const channels = jest.mocked(electronMock.ipcRenderer.invoke).mock.calls
      .map((c: unknown[]) => c[0]);

    expect(channels).toEqual([
      IpcChannels.PACKAGE_LIST_AVAILABLE,
      IpcChannels.PACKAGE_LIST_INSTALLED,
      IpcChannels.PACKAGE_INSTALL,
      IpcChannels.PACKAGE_UNINSTALL,
    ]);
  });

  test("runtime package methods route to expected IPC channels", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();

    api.packages.installRuntime("transformers-js");
    api.packages.uninstallRuntime("transformers-js");
    api.packages.updateRuntime("transformers-js");

    expect(jest.mocked(electronMock.ipcRenderer.invoke).mock.calls).toEqual([
      [IpcChannels.RUNTIME_PACKAGE_INSTALL, { packageId: "transformers-js", installLocation: undefined }],
      [IpcChannels.RUNTIME_PACKAGE_UNINSTALL, { packageId: "transformers-js" }],
      [IpcChannels.RUNTIME_PACKAGE_UPDATE, { packageId: "transformers-js" }],
    ]);
  });

  test("nodePacks namespace methods route to expected IPC channels", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();

    api.nodePacks.listInstalled();
    api.nodePacks.install("@acme/cool-nodes");
    api.nodePacks.uninstall("@acme/cool-nodes");
    api.nodePacks.getInstallDir();
    api.nodePacks.listBuiltin();
    api.nodePacks.setBuiltinEnabled("fal", false);

    const channels = jest.mocked(electronMock.ipcRenderer.invoke).mock.calls
      .map((c: unknown[]) => c[0]);

    expect(channels).toEqual([
      IpcChannels.NODE_PACK_LIST_INSTALLED,
      IpcChannels.NODE_PACK_INSTALL,
      IpcChannels.NODE_PACK_UNINSTALL,
      IpcChannels.NODE_PACK_GET_INSTALL_DIR,
      IpcChannels.BUILTIN_PACK_LIST,
      IpcChannels.BUILTIN_PACK_SET_ENABLED,
    ]);
  });

  test("settings update-channel methods route to expected IPC channels", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();

    expect(api.settings.getAutoUpdates).toBeDefined();
    expect(api.settings.setAutoUpdates).toBeDefined();
    expect(api.settings.getUpdateChannel).toBeDefined();
    expect(api.settings.setUpdateChannel).toBeDefined();

    api.settings.getUpdateChannel!();
    api.settings.setUpdateChannel!("nightly");

    const channels = jest.mocked(electronMock.ipcRenderer.invoke).mock.calls
      .map((c: unknown[]) => c[0]);

    expect(channels).toEqual([
      IpcChannels.SETTINGS_GET_UPDATE_CHANNEL,
      IpcChannels.SETTINGS_SET_UPDATE_CHANNEL,
    ]);
  });

  test("updates namespace methods route to expected IPC channels in local windows", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();
    jest.mocked(electronMock.ipcRenderer.on).mockClear();

    const updates = api.updates;
    expect(updates).toBeDefined();
    // Compile-time check that Window["api"]["updates"] matches preload exposure.
    const typedUpdates: NonNullable<Window["api"]["updates"]> = updates!;
    expect(typedUpdates).toBeDefined();

    updates!.getState();
    updates!.checkForUpdates();
    updates!.restartAndInstall();
    const unsubState = updates!.onStateChange(() => {});
    const unsubAvailable = updates!.onAvailable(() => {});

    expect(
      jest.mocked(electronMock.ipcRenderer.invoke).mock.calls.map((c: unknown[]) => c[0]),
    ).toEqual([
      IpcChannels.UPDATE_GET_STATE,
      IpcChannels.UPDATE_CHECK,
      IpcChannels.INSTALL_UPDATE,
    ]);
    expect(
      jest.mocked(electronMock.ipcRenderer.on).mock.calls.map((c: unknown[]) => c[0]),
    ).toEqual([
      IpcChannels.UPDATE_STATE_CHANGED,
      IpcChannels.UPDATE_AVAILABLE,
    ]);
    const removeListener = jest.mocked(electronMock.ipcRenderer.removeListener);
    removeListener.mockClear();
    expect(unsubState).toEqual(expect.any(Function));
    expect(unsubAvailable).toEqual(expect.any(Function));
    unsubState();
    unsubAvailable();
    expect(removeListener.mock.calls).toEqual(jest.mocked(electronMock.ipcRenderer.on).mock.calls);
  });

  test("omits updates and vst namespaces in the isolated cloud window", () => {
    const ipc = electronMock.ipcRenderer as typeof electronMock.ipcRenderer & {
      sendSync?: jest.Mock;
    };
    const previousSendSync = ipc.sendSync;
    const expose = jest.mocked(electronMock.contextBridge.exposeInMainWorld);
    expose.mockClear();
    ipc.sendSync = jest.fn((channel: string) =>
      channel === IpcChannels.CLOUD_WINDOW_ORIGIN
        ? { server: "https://api.nodetool.ai", account: "acc-1" }
        : null,
    );

    let cloudApi: PreloadApi | undefined;
    try {
      jest.isolateModules(() => {
        require("../preload");
      });
      cloudApi = expose.mock.calls[0]?.[1] as PreloadApi;
    } finally {
      ipc.sendSync = previousSendSync;
    }

    expect(cloudApi).toBeDefined();
    expect(cloudApi!.cloud.window).toEqual({
      server: "https://api.nodetool.ai",
      account: "acc-1",
    });
    expect(cloudApi!.updates).toBeUndefined();
    expect(cloudApi!.vst).toBeUndefined();
    expect(cloudApi!.settings.getAutoUpdates).toBeUndefined();
    expect(cloudApi!.settings.setAutoUpdates).toBeUndefined();
    expect(cloudApi!.settings.getUpdateChannel).toBeUndefined();
    expect(cloudApi!.settings.setUpdateChannel).toBeUndefined();
  });

  test("vst namespace methods route to expected IPC channels", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();
    jest.mocked(electronMock.ipcRenderer.on).mockClear();
    const plugin = { path: "/plugins/Pad.vst3", uid: "VST3-Pad" };
    const vst = api.vst;
    expect(vst).toBeDefined();

    vst!.status();
    vst!.scan(true);
    vst!.render({ plugin, state: null, sampleRate: 48000, frames: 4, events: [] });
    vst!.openEditor({ instance: "track:t1", plugin, state: null, title: "Pad" });
    vst!.closeEditor("track:t1");
    vst!.listPresets({ instance: "track:t1", plugin, state: null });
    vst!.selectPreset({ instance: "track:t1", plugin, state: null, presetIndex: 0 });
    vst!.getParameters({ instance: "track:t1", plugin, state: null });
    vst!.setParameters({ instance: "track:t1", plugin, state: null, changes: [{ id: "cutoff", value: 0.5 }] });
    vst!.onEvent(() => {});

    const channels = jest.mocked(electronMock.ipcRenderer.invoke).mock.calls
      .map((c: unknown[]) => c[0]);
    expect(channels).toEqual([
      IpcChannels.VST_STATUS,
      IpcChannels.VST_SCAN,
      IpcChannels.VST_RENDER,
      IpcChannels.VST_OPEN_EDITOR,
      IpcChannels.VST_CLOSE_EDITOR,
      IpcChannels.VST_LIST_PRESETS,
      IpcChannels.VST_SELECT_PRESET,
      IpcChannels.VST_GET_PARAMETERS,
      IpcChannels.VST_SET_PARAMETERS,
    ]);
    expect(jest.mocked(electronMock.ipcRenderer.invoke).mock.calls[1][1]).toEqual({ rescan: true });
    expect(jest.mocked(electronMock.ipcRenderer.on).mock.calls[0][0]).toBe(IpcChannels.VST_EVENT);
  });

  test("F14: api.vst validates inputs at the preload trust boundary and matches Window['api']['vst']", () => {
    // Compile-time check that Window["api"]["vst"] is declared in electron/src/types.d.ts.
    const typedVst: NonNullable<Window["api"]["vst"]> = api.vst!;
    expect(typedVst).toBeDefined();

    const plugin = { path: "/plugins/Pad.vst3", uid: "VST3-Pad" };
    expect(() =>
      api.vst!.listPresets({ instance: "../bad id", plugin, state: null })
    ).toThrow(/invalid/i);
    expect(() =>
      api.vst!.getParameters({ instance: "track:t1", plugin: { path: "/tmp/a\0b", uid: "x" }, state: null })
    ).toThrow(/invalid/i);
    expect(() =>
      api.vst!.selectPreset({ instance: "track:t1", plugin, state: null })
    ).toThrow(/presetIndex|presetName/i);
    expect(() =>
      api.vst!.setParameters({
        instance: "track:t1",
        plugin,
        state: null,
        changes: [{ id: "cutoff", value: Number.NaN }],
      })
    ).toThrow(/invalid|value/i);
  });

  test("cloudAccount methods route to their channels and pass no arguments", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();
    jest.mocked(electronMock.ipcRenderer.on).mockClear();

    api.cloudAccount.state();
    api.cloudAccount.signIn();
    api.cloudAccount.cancelSignIn();
    api.cloudAccount.signOut();
    api.cloudAccount.onChange(() => {});

    expect(jest.mocked(electronMock.ipcRenderer.invoke).mock.calls).toEqual([
      [IpcChannels.CLOUD_ACCOUNT_STATE],
      [IpcChannels.CLOUD_ACCOUNT_SIGN_IN],
      [IpcChannels.CLOUD_ACCOUNT_CANCEL_SIGN_IN],
      [IpcChannels.CLOUD_ACCOUNT_SIGN_OUT],
    ]);
    expect(jest.mocked(electronMock.ipcRenderer.on).mock.calls[0][0]).toBe(
      IpcChannels.CLOUD_ACCOUNT_EVENT,
    );
  });

  test("cloud window draft flushes acknowledge the same request and preserve failure", () => {
    const invoke = jest.mocked(electronMock.ipcRenderer.invoke);
    const on = jest.mocked(electronMock.ipcRenderer.on);
    invoke.mockClear();
    on.mockClear();

    const unsubscribe = api.cloud.onWindowClosing((requestId) => {
      void api.cloud.windowFlushed(requestId, false);
    });
    const [channel, listener] = on.mock.calls[0];
    expect(channel).toBe(IpcChannels.CLOUD_WINDOW_CLOSING);
    listener({}, 2);
    expect(invoke.mock.calls).toEqual([
      [IpcChannels.CLOUD_WINDOW_FLUSHED, { requestId: 2, success: false }],
    ]);
    unsubscribe();
  });

  test("notifications.show routes to the notification channel with string fields only", () => {
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();

    api.notifications.show({ title: "NodeTool", body: "Run finished", tag: "run-1" });
    api.notifications.show({ body: 42, title: { evil: true } } as never);

    expect(jest.mocked(electronMock.ipcRenderer.invoke).mock.calls).toEqual([
      [
        IpcChannels.SYSTEM_NOTIFICATION_SHOW,
        { title: "NodeTool", body: "Run finished", tag: "run-1", silent: false },
      ],
      [
        IpcChannels.SYSTEM_NOTIFICATION_SHOW,
        { title: undefined, body: "", tag: undefined, silent: false },
      ],
    ]);
  });

  test("windowControls uses ipcRenderer.send (fire-and-forget), not invoke", () => {
    jest.mocked(electronMock.ipcRenderer.send).mockClear();
    jest.mocked(electronMock.ipcRenderer.invoke).mockClear();

    api.windowControls.close();
    api.windowControls.minimize();
    api.windowControls.maximize();

    expect(electronMock.ipcRenderer.send).toHaveBeenCalledTimes(3);
    expect(electronMock.ipcRenderer.invoke).not.toHaveBeenCalled();
  });

  test("event subscriptions return an unsubscribe function that calls removeListener", () => {
    jest.mocked(electronMock.ipcRenderer.on).mockClear();
    jest.mocked(electronMock.ipcRenderer.removeListener).mockClear();

    const unsub = api.server.onLog(() => {});
    expect(electronMock.ipcRenderer.on).toHaveBeenCalledTimes(1);
    expect(unsub).toEqual(expect.any(Function));

    unsub();
    expect(electronMock.ipcRenderer.removeListener).toHaveBeenCalledTimes(1);
  });

  describe("input validation at trust boundary", () => {
    test("showItemInFolder rejects paths containing NUL bytes", () => {
      expect(() => api.showItemInFolder("/tmp/evil\0name")).toThrow(/invalid/i);
    });

    test("showItemInFolder rejects oversized paths", () => {
      const huge = "a".repeat(5000);
      expect(() => api.showItemInFolder(huge)).toThrow(/maximum length/i);
    });

    test("openExternal rejects non-string URLs", () => {
      expect(() => api.openExternal(undefined as unknown as string)).toThrow();
      expect(() => api.openExternal(null as unknown as string)).toThrow();
    });
  });

  test("platform is the static process.platform string, not a function", () => {
    expect(api.platform).toEqual(expect.any(String));
    expect(api.platform).toBe(process.platform);
  });
});
