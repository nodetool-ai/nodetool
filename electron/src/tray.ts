import { Tray, Menu, app, shell, dialog } from "electron";
import path from "path";
import { logMessage, LOG_FILE } from "./logger";
import { getMainWindow } from "./state";
import { createWindow, createLogViewerWindow, openSettingsInMainWindow, handleActivation } from "./window";
import {
  stopServer,
  initializeBackendServer,
  isServerRunning,
  getServerState,
  getDaemonTarget,
  restartDaemon,
} from "./server";
import { daemonLogPath, readDaemonStatus, type DaemonTarget } from "./daemonControl";
import { readSettingsAsync, updateSetting } from "./settings";
import { EventEmitter } from "events";

let trayInstance: Electron.Tray | null = null;

function formatNodeToolStatus(connected: boolean, port?: number): string {
  return connected
    ? `NodeTool: Running${port ? ` on ${port}` : ""}`
    : "NodeTool: Stopped";
}

/**
 * Internal event emitter for main-process events.
 * Used to notify the tray when server state changes.
 */
export const trayEvents = new EventEmitter();

// Event types for type safety
export const TrayEventTypes = {
  SERVER_STATE_CHANGED: "server-state-changed",
} as const;

/**
 * Subscribe to server state changes and update the tray menu.
 * This is the event-driven alternative to polling.
 */
function subscribeToServerEvents(): void {
  trayEvents.on(TrayEventTypes.SERVER_STATE_CHANGED, () => {
    logMessage("Tray: received server state change event", "info");
    void updateTrayMenu();
  });
  
  logMessage("Tray: subscribed to server events", "info");
}

/**
 * Emit a server state change event to trigger tray updates.
 * Call this whenever the server state changes.
 */
export function emitServerStateChanged(): void {
  trayEvents.emit(TrayEventTypes.SERVER_STATE_CHANGED);
}

/**
 * Cleanup function to remove event listeners.
 */
export function cleanupTrayEvents(): void {
  trayEvents.removeAllListeners();
  logMessage("Tray: cleaned up event listeners", "info");
}

/**
 * Module for managing the system tray functionality of the NodeTool application.
 * Handles tray creation, menu updates, and tray-related events.
 * @module tray
 */

/**
 * Creates or recreates the system tray instance.
 * Handles platform-specific setup (Windows/macOS) and icon initialization.
 * @returns {Promise<Electron.Tray>} The created tray instance
 * @throws {Error} If tray creation fails
 */
async function createTray(): Promise<Electron.Tray> {
  logMessage("Starting tray creation...", "info");

  if (trayInstance) {
    logMessage("Destroying existing tray instance", "info");
    trayInstance.destroy();
    trayInstance = null;
  }

  const isWindows = process.platform === "win32";
  const iconPath = path.join(
    __dirname,
    "..",
    "assets",
    isWindows ? "tray-icon.ico" : "tray-icon.png"
  );

  logMessage(`Attempting to create tray with icon at: ${iconPath}`, "info");

  if (isWindows) {
    logMessage("Setting Windows-specific app ID", "info");
    // Must match appId in electron-builder.json so NSIS shortcuts and Windows
    // Toast notifications share the same AppUserModelID.
    app.setAppUserModelId("ai.nodetool.NodeTool");
  }

  try {
    trayInstance = new Tray(iconPath);
    logMessage("Tray instance created successfully", "info");
  } catch (error) {
    if (error instanceof Error) {
      logMessage(`Failed to create tray: ${error.message}`, "error");
      throw new Error(`Could not create tray: ${error.message}`);
    }
  }

  if (!trayInstance) {
    logMessage("Tray instance is null after creation attempt", "error");
    throw new Error("Failed to create tray instance");
  }

  if (isWindows) {
    logMessage("Setting up Windows-specific tray events", "info");
    trayInstance.setIgnoreDoubleClickEvents(true);

    setupWindowsTrayEvents(trayInstance);
  } else {
    // On macOS/Linux, show the context menu on click and right-click
    trayInstance.on("click", () => {
      void updateTrayMenu().then(() => trayInstance?.popUpContextMenu());
    });
    trayInstance.on("right-click", () => {
      void updateTrayMenu().then(() => trayInstance?.popUpContextMenu());
    });
  }
  // Initialize the tray menu immediately so it responds on first click
  await updateTrayMenu();
  
  // Subscribe to server events for real-time updates
  subscribeToServerEvents();
  
  return trayInstance;
}

/**
 * Sets up Windows-specific tray event handlers.
 * Handles double-click, single-click, and right-click events.
 * @param {Electron.Tray} tray - The tray instance to set up events for
 */
function setupWindowsTrayEvents(tray: Electron.Tray): void {
  tray.on("double-click", () => {
    const mainWindow = getMainWindow();
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });

  tray.on("click", () => {
    void updateTrayMenu().then(() => tray.popUpContextMenu());
  });

  tray.on("right-click", () => {
    void updateTrayMenu().then(() => tray.popUpContextMenu());
  });
}

/** Focuses the NodeTool window or creates a new one if none exists. */
const focusNodeTool = handleActivation;

/**
 * Gets menu items for the close behavior settings.
 * @param {Record<string, unknown>} settings - The current application settings
 * @returns {Electron.MenuItemConstructorOptions[]} Menu items for close behavior
 */
function getCloseBehaviorMenuItems(settings: Record<string, unknown>): Electron.MenuItemConstructorOptions[] {
  const currentAction = settings.windowCloseAction;

  return [
    { type: "separator" },
    {
      label: "On Close Behavior",
      submenu: [
        {
          label: "Ask Every Time",
          type: "radio",
          checked: !currentAction || currentAction === "ask",
          click: () => {
            updateSetting("windowCloseAction", "ask");
            logMessage("Close behavior set to: ask");
            void updateTrayMenu();
          },
        },
        {
          label: "Quit Application",
          type: "radio",
          checked: currentAction === "quit",
          click: () => {
            updateSetting("windowCloseAction", "quit");
            logMessage("Close behavior set to: quit");
            void updateTrayMenu();
          },
        },
        {
          label: "Keep Running in Background",
          type: "radio",
          checked: currentAction === "background",
          click: () => {
            updateSetting("windowCloseAction", "background");
            logMessage("Close behavior set to: background");
            void updateTrayMenu();
          },
        },
      ],
    },
  ];
}

let restartingDaemon = false;
let menuRevision = 0;

async function requestDaemonRestart(target: DaemonTarget): Promise<void> {
  if (restartingDaemon) { return; }
  const { response } = await dialog.showMessageBox({
    type: "warning",
    message: "Restart the local daemon?",
    detail: "The desktop service will restart too. Active workflows may be interrupted.",
    buttons: ["Restart", "Cancel"],
    defaultId: 1,
    cancelId: 1
  });
  if (response !== 0 || restartingDaemon) { return; }
  restartingDaemon = true;
  try {
    await updateTrayMenu();
    await restartDaemon(target);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logMessage(`Daemon restart failed: ${message}`, "error");
    dialog.showErrorBox("Daemon restart failed", message);
  } finally {
    restartingDaemon = false;
    await updateTrayMenu();
  }
}

/**
 * Updates the tray menu with current application state.
 * Includes service status and application controls.
 * @returns {Promise<void>}
 */
async function updateTrayMenu(): Promise<void> {
  if (!trayInstance) return;

  const revision = ++menuRevision;
  const target = getDaemonTarget();
  const [settings, connected, daemon] = await Promise.all([
    readSettingsAsync(), isServerRunning(),
    target && !restartingDaemon ? readDaemonStatus(target).catch(() => undefined) : null
  ]);
  if (revision !== menuRevision || !trayInstance) { return; }
  const state = getServerState();
  const nodeToolLabel = formatNodeToolStatus(connected, state.serverPort);

  const daemonLabel = restartingDaemon ? "Restarting" : !target ? "Not configured"
    : daemon === undefined ? "Unavailable" : !daemon ? "Stopped" : `${daemon.draining ? "Stopping" : "Running"} v${daemon.version} (PID ${daemon.pid})`;
  const contextMenu = Menu.buildFromTemplate([
    {
      label: nodeToolLabel,
      enabled: false,
    },
    {
      label: "Start Service",
      enabled: !connected,
      click: async () => {
        await initializeBackendServer();
        updateTrayMenu();
      },
    },
    {
      label: "Stop Service",
      enabled: connected,
      click: async () => {
        try {
          await stopServer();
          await updateTrayMenu();
        } catch (error) {
          if (error instanceof Error) {
            logMessage(`Failed to stop service: ${error.message}`, "error");
          }
        }
      },
    },
    { type: "separator" },
    { label: `Daemon: ${daemonLabel}`, enabled: false },
    {
      label: "Restart Daemon…",
      enabled: !!target && daemon !== undefined && !restartingDaemon && !daemon?.draining && state.status !== "starting",
      click: async () => {
        if (target) { await requestDaemonRestart(target); }
      }
    },
    {
      label: "Open Daemon Log",
      enabled: !!target,
      click: async () => {
        if (!target) { return; }
        const error = await shell.openPath(daemonLogPath(target));
        if (error) { dialog.showErrorBox("Could not open daemon log", error); }
      }
    },
    { type: "separator" },
    {
      label: "Show NodeTool",
      enabled: true,
      click: async () => focusNodeTool(),
    },
    { type: "separator" },
    {
      label: "Log Viewer",
      click: () => createLogViewerWindow(),
    },
    {
      label: "Settings",
      click: () => openSettingsInMainWindow(),
    },
    {
      label: "Open Log File",
      click: () => {
        shell.openPath(LOG_FILE);
      },
    },
    ...getCloseBehaviorMenuItems(settings),
    { type: "separator" },
    { label: "Quit NodeTool", role: "quit" },
  ]);

  trayInstance.setContextMenu(contextMenu);
  trayInstance.setToolTip("NodeTool Desktop");
}

export { createTray };
