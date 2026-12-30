---
layout: page
title: "Desktop App Views"
description: "Windows, dialogs, menus, and tray surfaces unique to the NodeTool Electron desktop app."
---

This page lists the views only the Electron desktop app has: boot splash, Package Manager, Log Viewer, update notice, extra windows, tray menu, and native menu bar. Everything inside the main window is in [User Interface]({{ '/user-interface' | relative_url }}) and [Workflow Editor]({{ '/workflow-editor' | relative_url }}). Platform and install details are in [Desktop App]({{ '/desktop-app' | relative_url }}).

---

## Boot Message (Splash)

A splash appears in the main window while the backend and web app come online.

It shows the NodeTool logo and the latest boot message from the backend, for example "Setting up Python runtime (one-time, ~1-2 min)...", "Installing Nodetool Python packages...", or "Updating 2 package(s)...". During setup it also shows a progress bar and a carousel of supported providers with a **Get API Key** link for each. A **Show Log** toggle expands the live startup log, and a folder button opens the raw log file.

If the backend fails to start, the splash shows "Backend failed to start" with the error and three buttons: **Retry start**, **Open logs**, and **Reinstall environment**.

There is no separate install wizard. Python is an optional runtime. You install it from the **Engines & tools** list of the **Package Manager**, and it is also installed automatically the first time you install a Python package there. Node packs and runtimes are managed from the **Package Manager**.

---

## Package Manager

The Package Manager is a page inside the main window, not a native window. Open it from **Tools → Package Manager** in the menu bar or from **More** on the left rail (**Package Manager**, which shows only when the app is served from localhost). It opens as a workspace tab on the `/packages` route.

The left rail has four lists, each with a one-line hint: **Engines & tools** (local AI engines, media tools and languages), **Built-in nodes**, **Python nodes** and **Community nodes**. A list with updates shows the number of updates. See [Node Packs](node-packs.md#engines--tools-built-in-nodes-python-nodes-and-community-nodes).

Each list is searchable (press `/`) and has a status filter. The page opens on Engines & tools and remembers the last list.

![Package Manager on the Node Packs tab](assets/screenshots/packages-manager.png)

When a registry pack has a newer version, a notice reading "New Nodetool packs available" appears at the bottom right with the installed and latest versions. The notice points to the Package Manager for updating.

See [Node Packs]({{ '/node-packs' | relative_url }}) for where packs come from and how to publish your own.

---

## Log Viewer

A separate window (1200×800) that shows the backend log. Open it from **Tools → Log Viewer** or the tray.

Each row is color-coded as info, warning, or error. The toolbar has a **Search logs...** box, a level filter (All, Info, Warning, Error), an auto-scroll toggle, **Copy** for the filtered rows, and **Clear**. Click a row to select it, Shift+click for a range, Ctrl/⌘+click to toggle. Selected rows are copied to the clipboard.

---

## Update Notification

Auto-updates are opt-in and run only in packaged builds. Turn **Automatic updates** on in **Settings → About & updates → Updates**, or run a manual check from Settings or **Check for Updates…** in the menu bar (**NodeTool** on macOS, **Help** on Windows and Linux).

Update progress and install controls appear in four places:

- **Startup screen card.** While the boot splash is open, a card at the top right shows "Version X is available. Downloading in the background..." with **View Release Notes**, then "Version X has been downloaded and will be installed on restart." with **Restart to Update**.
- **Editor update banner.** Once the main editor loads, a persistent card at the bottom right shows download progress, a **Release notes** link, **Later** to dismiss, and **Restart to update** when the download finishes. Choosing **Check for Updates…** resurfaces a dismissed banner when a download is in progress or ready. If an update fails, the banner offers retry, GitHub download, and bug-report actions.
- **Settings → About & updates → Updates.** Shows the current update status, **Check for updates**, and **Restart to update** once a release is downloaded, alongside the **Automatic updates** toggle and **Update channel** selector.
- **Native OS notifications.** A system notification appears when a download starts and again ("NodeTool Update Ready") when it finishes. Clicking the ready notification starts the restart and install flow.

When **Automatic updates** is on, a downloaded update installs automatically on your next quit if you do not restart first. When **Automatic updates** is off, a manual check downloads the release without installing on quit, so you must choose **Restart to update** from the banner, Settings, or the system notification.

The update channel (`latest` for Stable or `nightly` for Nightly) comes from the `updateChannel` setting. See [Upgrading](upgrading.md#desktop-app).

---

## Other Windows

### Workflow Execution Window

A frameless, transparent, always-on-top window that loads the workflow as an app (`apps/index.html?workflow_id=...`). It opens when you run a workflow from a global workflow shortcut and the workflow's run mode is not `headless`. Headless workflows run without a window and write the last output to the clipboard.

### Performance Monitor

A small window (700×420) opened from **Tools → Performance Monitor**. It shows a table of process metrics.

---

## System Tray

The tray icon stays running while NodeTool is active. Click or right-click it to open the menu.

From the top, the menu has:

| Item | What it does |
|--------|--------------|
| Status line | "NodeTool: Running on <port>" or "NodeTool: Stopped" (not clickable) |
| Start Service / Stop Service | Start or stop the backend. Each is enabled only when it applies |
| Show NodeTool | Bring up the main window, or recreate it if it was closed |
| Log Viewer | Open the Log Viewer window |
| Settings | Open Settings in the main window |
| Open Log File | Open the raw log file in the OS file handler |
| On Close Behavior | Radio list: **Ask Every Time**, **Quit Application**, **Keep Running in Background** |
| Quit NodeTool | Stop the backend and exit |

On Windows, double-clicking the icon also shows the main window.

**On Close Behavior** stores the `windowCloseAction` setting (`ask`, `quit`, or `background`). With `ask`, closing the last window shows a dialog with **Quit** and **Keep Running in Background** and a **Remember my choice** checkbox.

---

## Native Menu Bar

The main window has a native menu bar built in `menu.ts`.

On macOS the app menu (**NodeTool**) holds the standard About, **Check for Updates…**, Services, Hide, Hide Others, Unhide, and **Quit** items. **Quit** uses the platform default and has no explicit accelerator.

### File

| Item | Shortcut | Action |
|------|----------|--------|
| Save | `Ctrl/⌘ + S` | Save the active workflow |
| Settings | | Open Settings in the main window |
| New Workflow | `Ctrl/⌘ + T` | Open a blank workflow in a new tab |
| Close Tab | `Ctrl/⌘ + W` | Close the active editor tab |

### Edit

| Item | Shortcut |
|------|----------|
| Undo, Redo, Cut, Copy, Paste, Select All | Platform defaults |
| Duplicate | `Ctrl/⌘ + D` |
| Duplicate Vertical | `Ctrl/⌘ + Shift + D` |
| Group | `Ctrl/⌘ + G` |
| Align | none |
| Align with Spacing | `Ctrl/⌘ + Shift + A` |

### View

| Item | Shortcut | Action |
|------|----------|--------|
| Reload | Platform default | Reload the window |
| Toggle Developer Tools | Platform default | Open or close DevTools |
| Fit View | `Ctrl/⌘ + 0` | Fit the graph to the viewport |
| Reset Browser Zoom, Browser Zoom In, Browser Zoom Out | Platform defaults | Zoom the whole page, not the canvas |
| Snap to Grid | | Checkbox that mirrors the editor's snap-to-grid setting |
| Toggle Full Screen | Platform default | Enter or exit fullscreen |

DevTools only work in unpackaged (dev) builds, where `Ctrl/⌘ + Shift + I` also toggles them.

### Tools

| Item | Action |
|------|--------|
| Log Viewer | Open the Log Viewer window |
| Performance Monitor | Open the performance monitor window |
| Model Manager | Open the Model Manager tab |
| Package Manager | Open the Package Manager tab |
| Help | Open the Help dialog |
| Downloads | Open the model downloads dialog |

### Vaults

A radio list of your vaults with the active one checked. Picking another vault restarts the backend against that vault's database and reloads the main window. **Manage Vaults...** opens Settings.

### Window / Help

**Window** offers the platform-standard Minimize. **Help** has **Learn More** (opens https://nodetool.ai), **Documentation**, **Join the Discord**, **Keyboard Shortcuts** (`Ctrl/⌘ + /`), **Check for Updates…** (Windows and Linux), and **System Information**. The System Information dialog lists app, Electron, Chrome, and Node.js versions, OS details, install, conda, data, and log paths, and Python and CUDA status, with a **Copy to Clipboard** button.

Opening a workflow execution window removes the application menu until the menu is rebuilt.

---

## Where the Electron Code Lives

For contributors:

- `electron/src/main.ts` — entry point, window lifecycle.
- `electron/src/window.ts` — main window.
- `electron/src/workflowWindow.ts` — workflow execution window.
- `electron/src/tray.ts` — tray icon and menu.
- `electron/src/menu.ts` — native menu bar.
- `electron/src/components/` — React components for the splash and update notices.
- `electron/pages/` — the Log Viewer page.
- `electron/src/updater.ts` — auto-update flow.
- `electron/src/perfMonitor.ts` — performance monitor window.

See the [Electron developer guide]({{ '/developer/' | relative_url }}) for build and debugging tips.

---

## Related Docs

- [Installation]({{ '/installation' | relative_url }}) — download and first-run
- [Configuration]({{ '/configuration' | relative_url }}) — settings persisted per-user
- [Troubleshooting]({{ '/troubleshooting' | relative_url }}) — boot and install issues
- [Deployment]({{ '/deployment' | relative_url }}) — self-hosted / cloud alternatives
