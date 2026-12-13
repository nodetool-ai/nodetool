import { Menu, shell, dialog, clipboard } from "electron";
import type { MenuItemConstructorOptions } from "electron";
import { IpcChannels } from "./types.d";
import { getMainWindow } from "./state";
import { createLogViewerWindow, openSettingsInMainWindow } from "./window";
import { getSystemInfo } from "./systemInfo";
import { openPerformanceMonitorWindow } from "./perfMonitor";
import { logMessage } from "./logger";
import { listVaults, getActiveVaultId } from "./vaults";

const DISCORD_INVITE_URL = "https://discord.gg/WmQTWZRcYE";

/**
 * Builds the "Vaults" menu: a radio list of vaults (active one checked) for
 * quick switching, plus an entry to open the Settings window where vaults are
 * created/renamed/deleted. Falls back gracefully if the vault list can't be
 * read so a settings problem never breaks the whole menu.
 */
const buildVaultSubmenu = (): MenuItemConstructorOptions[] => {
  let vaults: ReturnType<typeof listVaults> = [];
  let activeId = "";
  try {
    vaults = listVaults();
    activeId = getActiveVaultId();
  } catch (error) {
    logMessage(`Failed to read vaults for menu: ${String(error)}`, "warn");
  }

  const vaultItems: MenuItemConstructorOptions[] = vaults.map((vault) => ({
    label: vault.name,
    type: "radio",
    checked: vault.id === activeId,
    click: () => {
      if (vault.id === activeId) {
        return;
      }
      // Dynamically import the switch orchestrator so the (heavy) server
      // restart chain isn't pulled into the menu module at load time.
      void import("./vaultSwitch")
        .then(({ applyVaultSwitch }) => applyVaultSwitch(vault.id))
        .then(() => buildMenu())
        .catch((error) => {
          logMessage(`Failed to switch vault: ${String(error)}`, "error");
          dialog.showErrorBox(
            "Switch Vault",
            `Could not switch vault: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
    },
  }));

  return [
    ...vaultItems,
    { type: "separator" },
    {
      label: "Manage Vaults…",
      click: () => openSettingsInMainWindow(),
    },
  ];
};

// The renderer owns the "Snap to Grid" setting (it is persisted with the rest
// of the editor settings). The menu keeps a mirror so its checkbox shows the
// real state; `setMenuSnapToGrid` is how the renderer pushes changes back.
let snapToGridChecked = false;

const setMenuSnapToGrid = (enabled: boolean) => {
  if (snapToGridChecked === enabled) {
    return;
  }
  snapToGridChecked = enabled;
  buildMenu();
};

// The renderer knows the main window's project and whether the cloud account
// is signed in. It pushes whether Publish to Cloud and Synchronize apply to
// that project (technical design WP2.14), and the menu keeps a mirror.
let cloudTransferEnabled = false;

const setMenuCloudTransfer = (enabled: boolean) => {
  if (cloudTransferEnabled === enabled) {
    return;
  }
  cloudTransferEnabled = enabled;
  buildMenu();
};

// Resolve the window at click time: the menu outlives the window it was built
// with, and macOS recreates the main window on Dock activation.
const sendMenuEvent = (event: { type: string }) => {
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(IpcChannels.MENU_EVENT, event);
};

const triggerCheckForUpdates = (): Promise<void> =>
  import("./updater")
    .then(({ checkForUpdatesManually }) => checkForUpdatesManually())
    .then(() => undefined)
    .catch((error) => {
      logMessage(`Failed to check for updates from menu: ${String(error)}`, "warn");
    });

const buildMenu = () => {
  const menu = Menu.buildFromTemplate([
    {
      label: process.platform === "darwin" ? "NodeTool" : "",
      submenu: [
        { role: "about" },
        ...(process.platform === "darwin"
          ? [
              {
                label: "Check for Updates…",
                click: triggerCheckForUpdates,
              },
            ]
          : []),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        {
          label: "Save",
          accelerator: "CmdOrCtrl+S",
          click: () => {
            sendMenuEvent({
              type: "saveWorkflow",
            });
          },
        },
        {
          label: "Settings",
          click: () => openSettingsInMainWindow(),
        },
        { type: "separator" },
        {
          label: "New Workflow",
          accelerator: "CmdOrCtrl+T",
          click: () => {
            sendMenuEvent({
              type: "newTab",
            });
          },
        },
        {
          label: "Close Tab",
          accelerator: "CmdOrCtrl+W",
          click: () => {
            sendMenuEvent({
              type: "close",
            });
          },
        },
        { type: "separator" },
        {
          label: "Publish to Cloud…",
          enabled: cloudTransferEnabled,
          click: () => sendMenuEvent({ type: "publishToCloud" }),
        },
        {
          label: "Synchronize…",
          enabled: cloudTransferEnabled,
          click: () => sendMenuEvent({ type: "synchronizeProject" }),
        },
      ],
    },
    {
      label: "Edit",
      submenu: [
        // Standard editing uses roles with no `click`. A `click` overrides the
        // role, and the previous hand-written handlers all targeted
        // `mainWindow.webContents` — so Cmd+V in a DevTools window pasted into
        // the app window instead, and DevTools got nothing. Roles route to
        // whichever webContents has focus, and the renderer still sees the key
        // event for its own canvas copy/paste, exactly as it does in a browser.
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Duplicate",
          accelerator: "CmdOrCtrl+D",
          click: () => {
            sendMenuEvent({
              type: "duplicate",
            });
          },
        },
        {
          label: "Duplicate Vertical",
          accelerator: "CmdOrCtrl+Shift+D",
          click: () => {
            sendMenuEvent({
              type: "duplicateVertical",
            });
          },
        },
        {
          label: "Group",
          accelerator: "CmdOrCtrl+G",
          click: () => {
            sendMenuEvent({
              type: "group",
            });
          },
        },
        { type: "separator" },
        {
          // No accelerator: this used to claim CmdOrCtrl+A, which Select All
          // already owns. The duplicate never fired.
          label: "Align",
          click: () => {
            sendMenuEvent({
              type: "align",
            });
          },
        },
        {
          label: "Align with Spacing",
          accelerator: "Shift+CmdOrCtrl+A",
          click: () => {
            sendMenuEvent({
              type: "alignWithSpacing",
            });
          },
        },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        {
          label: "Fit View",
          accelerator: "CmdOrCtrl+0",
          click: () => {
            sendMenuEvent({
              type: "fitView",
            });
          },
        },
        { type: "separator" },
        {
          label: "Reset Browser Zoom",
          role: "resetZoom",
        },
        {
          label: "Browser Zoom In",
          role: "zoomIn",
        },
        {
          label: "Browser Zoom Out",
          role: "zoomOut",
        },
        { type: "separator" },
        {
          label: "Snap to Grid",
          type: "checkbox",
          checked: snapToGridChecked,
          click: () => {
            sendMenuEvent({
              type: "toggleSnapToGrid",
            });
          },
        },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Tools",
      submenu: [
        {
          label: "Log Viewer",
          click: () => createLogViewerWindow(),
        },
        {
          label: "Performance Monitor",
          click: () => openPerformanceMonitorWindow(),
        },
        {
          label: "Model Manager",
          click: () => {
            sendMenuEvent({
              type: "openModelManager",
            });
          },
        },
        {
          label: "Package Manager",
          click: () => {
            sendMenuEvent({
              type: "openPackageManager",
            });
          },
        },
        {
          label: "Help",
          click: () => {
            sendMenuEvent({
              type: "openHelp",
            });
          },
        },
        {
          label: "Downloads",
          click: () => {
            sendMenuEvent({
              type: "openDownloads",
            });
          },
        },
      ],
    },
    {
      label: "Vaults",
      submenu: buildVaultSubmenu(),
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }],
    },
    {
      role: "help",
      submenu: [
        {
          label: "Learn More",
          click: async () => {
            await shell.openExternal("https://nodetool.ai");
          },
        },
        {
          label: "Documentation",
          click: async () => {
            await shell.openExternal("https://docs.nodetool.ai");
          },
        },
        {
          label: "Join the Discord",
          click: async () => {
            await shell.openExternal(DISCORD_INVITE_URL);
          },
        },
        {
          label: "Keyboard Shortcuts",
          accelerator: "CmdOrCtrl+/",
          click: () => {
            sendMenuEvent({
              type: "showKeyboardShortcuts",
            });
          },
        },
        { type: "separator" },
        ...(process.platform !== "darwin"
          ? [
              {
                label: "Check for Updates…",
                click: triggerCheckForUpdates,
              },
            ]
          : []),
        {
          label: "System Information",
          click: async () => {
            await showSystemInfoDialog();
          },
        },
      ],
    },
  ]);

  Menu.setApplicationMenu(menu);
};

async function showSystemInfoDialog(): Promise<void> {
  const mainWindow = getMainWindow();
  
  try {
    const info = await getSystemInfo();
    
    const message = `NodeTool ${info.appVersion}

Application
  Electron: ${info.electronVersion}
  Chrome: ${info.chromeVersion}
  Node.js: ${info.nodeVersion}

Operating System
  OS: ${info.os}
  Version: ${info.osVersion}
  Architecture: ${info.arch}

Installation Paths
  Application: ${info.installPath}
  Conda Environment: ${info.condaEnvPath}
  Data: ${info.dataPath}
  Logs: ${info.logsPath}

Features & Versions
  Python: ${info.pythonVersion || "Not available"}
  CUDA: ${info.cudaAvailable ? (info.cudaVersion || "Available") : "Not available"}`;

    const dialogOptions = {
      type: "info" as const,
      title: "System Information",
      message: `NodeTool ${info.appVersion}`,
      detail: message,
      buttons: ["OK", "Copy to Clipboard"],
    };

    const showDialog = mainWindow && !mainWindow.isDestroyed()
      ? dialog.showMessageBox(mainWindow, dialogOptions)
      : dialog.showMessageBox(dialogOptions);
    
    const result = await showDialog;
    if (result.response === 1) {
      clipboard.writeText(message);
    }
  } catch (error) {
    dialog.showErrorBox("Error", `Failed to gather system information: ${error}`);
  }
}

export { buildMenu, setMenuCloudTransfer, setMenuSnapToGrid };
