import { app, BrowserWindow, session, dialog, WebContents, type Session } from "electron";
import { setMainWindow, getMainWindow, serverState } from "./state";
import { IpcChannels } from "./types.d";
import path from "path";
import { logMessage } from "./logger";
import { isAppQuitting, isClosingWindowsForShutdown } from "./main";
import { isQuittingForUpdate } from "./updater";
import { isElectronDevMode, getWebDevServerUrl } from "./devMode";
import { hardenWebContents, isTrustedAppOrigin } from "./windowSecurity";
import { LOCAL_CLIENT_TOKEN_HEADER, getLocalClientToken } from "./localClientToken";
import { handleCloudMediaScheme } from "./cloudAccount";

/**
 * Shared secure webPreferences for all windows.
 *
 * `sandbox: true` runs the renderer in an OS-level sandbox. The preload
 * script must only use `contextBridge` and `ipcRenderer` APIs (no Node built-ins),
 * which is already the case for our preloads.
 *
 * `devTools` is only enabled for unpackaged (dev) builds — production builds
 * must not expose a console that can introspect `window.api` internals.
 */
const secureWebPreferences: Electron.WebPreferences = {
  preload: path.join(__dirname, "preload.js"),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  devTools: !app.isPackaged,
  webSecurity: true,
};

/** Registers the Ctrl/Cmd+Shift+I DevTools toggle on a window */
function registerDevToolsShortcut(window: BrowserWindow): void {
  window.webContents.on("before-input-event", (_event, input) => {
    if (
      (input.control || input.meta) &&
      input.shift &&
      input.key.toLowerCase() === "i"
    ) {
      if (window.webContents.isDevToolsOpened()) {
        window.webContents.closeDevTools();
      } else {
        window.webContents.openDevTools();
      }
    }
  });
}

let permissionHandlersInitialized = false;

/**
 * Creates the main application window
 * @returns {BrowserWindow} The created window instance
 */
function createWindow(): BrowserWindow {
  const existingWindow = getMainWindow();
  if (existingWindow && !existingWindow.isDestroyed()) {
    existingWindow.focus();
    return existingWindow;
  }

  const window = new BrowserWindow({
    width: 1500,
    height: 1000,
    frame: true,
    webPreferences: { ...secureWebPreferences },
  });

  window.setBackgroundColor("#111111");

  if (isElectronDevMode()) {
    window.loadURL(
      "data:text/html,<html><body style='margin:0;background:#111;color:#ddd;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;'>Starting NodeTool...</body></html>",
    );
  } else {
    window.loadFile(path.join("dist-web", "index.html"));
  }

  registerDevToolsShortcut(window);
  hardenWebContents(window.webContents);

  window.on("close", (event) => {
    if (!isAppQuitting && !isQuittingForUpdate() && !isClosingWindowsForShutdown) {
      event.preventDefault();
      window.destroy();
      setMainWindow(null);
    }
  });

  window.on("closed", () => {
    if (getMainWindow() === window) {
      setMainWindow(null);
    }
  });

  initializePermissionHandlers();
  setMainWindow(window);

  return window;
}

/**
 * Creates a window that opens the Log Viewer
 * @returns {BrowserWindow} The created window instance
 */
function createLogViewerWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: { ...secureWebPreferences },
  });

  window.setBackgroundColor("#111111");
  window.loadFile(path.join("dist-web", "pages", "logs.html"));

  registerDevToolsShortcut(window);
  hardenWebContents(window.webContents);
  initializePermissionHandlers();

  return window;
}

/**
 * Opens the Settings page inside the main application window.
 *
 * Settings now live in the main app (the web UI's `/settings` route) rather
 * than a separate window. This shows/focuses the main window and asks the
 * renderer to navigate there via an `openSettings` menu event. If the main
 * window was closed (e.g. "keep running in background"), it is recreated and
 * the event is sent once its contents finish loading.
 */
function openSettingsInMainWindow(): void {
  const existing = getMainWindow();
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) {
      existing.restore();
    }
    existing.show();
    existing.focus();
    existing.webContents.send(IpcChannels.MENU_EVENT, { type: "openSettings" });
    return;
  }

  const window = createWindow();
  window.webContents.once("did-finish-load", () => {
    window.webContents.send(IpcChannels.MENU_EVENT, { type: "openSettings" });
  });
}

/** The app's permission policy, for the default session and the cloud window's. */
function applyPermissionPolicy(target: Session): void {
  // Harmless for any frame, including third-party embeds.
  const alwaysAllowedPermissions = new Set(["fullscreen", "mediaKeySystem"]);
  // Camera/microphone, device enumeration and clipboard writes are granted
  // only to the app's own pages, never to a third-party <iframe> they embed.
  const appOnlyPermissions = new Set([
    "media",
    "enumerate-devices",
    "clipboard-sanitized-write",
  ]);

  const isPermissionAllowed = (
    permission: string,
    urlOrOrigin: string,
  ): boolean =>
    alwaysAllowedPermissions.has(permission) ||
    (appOnlyPermissions.has(permission) && isTrustedAppOrigin(urlOrOrigin));

  target.setPermissionRequestHandler(
    (
      _webContents: WebContents,
      permission: string,
      callback: (permissionGranted: boolean) => void,
      details: { requestingUrl: string }
    ) => {
      logMessage(
        `Permission requested: ${permission} from ${details.requestingUrl}`
      );
      const granted = isPermissionAllowed(permission, details.requestingUrl);
      logMessage(`${granted ? "Granting" : "Denying"} permission: ${permission}`);
      callback(granted);
    }
  );

  target.setPermissionCheckHandler(
    (
      _webContents: WebContents | null,
      permission: string,
      requestingOrigin: string
    ): boolean => isPermissionAllowed(permission, requestingOrigin)
  );
}

/**
 * Set permission handlers for Electron sessions.
 */
function initializePermissionHandlers(): void {
  if (permissionHandlersInitialized) return;
  permissionHandlersInitialized = true;

  applyPermissionPolicy(session.defaultSession);
  // The app's own pages talk to local services (the backend, and in dev the
  // Vite server) across localhost/127.0.0.1 origins. Relax CORS only for
  // requests made by those pages: the requesting frame decides, not the
  // Referer header, which any page can suppress with `referrerpolicy`.
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ["http://localhost:*/*", "http://127.0.0.1:*/*"] },
    (details, callback) => {
      const frameUrl = details.frame?.url;
      if (!frameUrl || !isTrustedAppOrigin(frameUrl)) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }
      // Drop the server's own CORS headers first. Header keys keep the
      // server's case, so `access-control-allow-origin` would survive next to
      // ours, and Chromium rejects a response with two Allow-Origin values.
      const responseHeaders = Object.fromEntries(
        Object.entries(details.responseHeaders ?? {}).filter(
          ([name]) => !/^access-control-allow-(origin|methods|headers)$/i.test(name)
        )
      );
      responseHeaders["Access-Control-Allow-Origin"] = ["*"];
      responseHeaders["Access-Control-Allow-Methods"] = ["GET, POST, PUT, DELETE, OPTIONS"];
      responseHeaders["Access-Control-Allow-Headers"] = ["*"];
      callback({ responseHeaders });
    }
  );

  // The backend trusts a loopback browser request as the local user only when
  // it comes from a known origin or carries the launch token. The packaged
  // renderer is `file://` and sends `Origin: null`, so add the token to the
  // app's own requests, WebSocket handshakes included. The frame decides, as
  // above, so an embedded third-party page never receives it.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    {
      urls: [
        "http://localhost:*/*",
        "http://127.0.0.1:*/*",
        "ws://localhost:*/*",
        "ws://127.0.0.1:*/*",
      ],
    },
    (details, callback) => {
      // A WebSocket handshake may arrive without its frame; the window that
      // opened it then decides. A third-party iframe always has a frame.
      const frameUrl = details.frame?.url ?? details.webContents?.getURL();
      if (!frameUrl || !isTrustedAppOrigin(frameUrl)) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      callback({
        requestHeaders: {
          ...details.requestHeaders,
          [LOCAL_CLIENT_TOKEN_HEADER]: getLocalClientToken(),
        },
      });
    }
  );

  logMessage("Permission handlers initialized with device enumeration support");
}

/**
 * Reload the main window so the web UI reconnects to the (possibly restarted)
 * backend. Used after switching vaults, when the backend has been restarted
 * against a different database and may be on a new port. In dev mode the UI is
 * served by the Vite dev server; in production it loads directly from the
 * backend's URL.
 */
function reloadMainWindow(): void {
  const window = getMainWindow();
  if (!window || window.isDestroyed()) {
    return;
  }
  const timestamp = Date.now();
  const target = isElectronDevMode()
    ? `${getWebDevServerUrl()}/?nocache=${timestamp}`
    : `${serverState.initialURL}/?nocache=${timestamp}`;
  logMessage(`Reloading main window at ${target}`);
  window.loadURL(target);
}

/**
 * Force quit the application with error message.
 */
function forceQuit(errorMessage: string): never {
  logMessage(`Force quitting application: ${errorMessage}`, "error");
  dialog.showErrorBox("Critical Error", errorMessage);
  process.exit(1);
}

/**
 * Handles app activation events
 * @returns {void}
 */
function handleActivation(): void {
  // Reuse the main window whenever one exists. On Windows and Linux a
  // minimized window still reports isVisible(), and a workflow window can be
  // open while the main window is closed, so counting visible windows left
  // the tray's "Show NodeTool" doing nothing.
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

/** @internal Reset the permission-handlers-initialized flag (for tests only). */
function _resetPermissionHandlersForTesting(): void {
  permissionHandlersInitialized = false;
}

/**
 * The cloud window (D27), with the app's secure preferences, DevTools
 * shortcut and hardening.
 */
/**
 * The cloud window's own session (D27). Its storage is apart from the local
 * window's, so the two windows' saved tabs, settings and caches never mix.
 * It gets no local client token, so the local server treats its requests as
 * any other page's.
 */
const CLOUD_WINDOW_PARTITION = "persist:nodetool-cloud";
let cloudSessionInitialized = false;

function cloudWindowSession(): Session {
  const cloudSession = session.fromPartition(CLOUD_WINDOW_PARTITION);
  if (!cloudSessionInitialized) {
    cloudSessionInitialized = true;
    applyPermissionPolicy(cloudSession);
    handleCloudMediaScheme(cloudSession.protocol);
  }
  return cloudSession;
}

function createCloudBrowserWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    frame: true,
    title: "NodeTool Cloud",
    webPreferences: { ...secureWebPreferences, session: cloudWindowSession() },
  });
  window.setBackgroundColor("#111111");
  registerDevToolsShortcut(window);
  hardenWebContents(window.webContents);
  return window;
}

/** Where the web app loads from: the Vite server in dev mode, else the started backend. */
function webAppUrl(): string | null {
  if (isElectronDevMode()) {
    return getWebDevServerUrl();
  }
  return serverState.isStarted ? serverState.initialURL : null;
}

export {
  createCloudBrowserWindow,
  webAppUrl,
  createWindow,
  createLogViewerWindow,
  openSettingsInMainWindow,
  reloadMainWindow,
  forceQuit,
  handleActivation,
  _resetPermissionHandlersForTesting,
};
