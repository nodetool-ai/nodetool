---
layout: page
title: "Desktop App"
description: "What the NodeTool desktop app is, which platforms it supports, where it keeps your data, and how to update, find logs, and uninstall it."
permalink: /desktop-app
---

The desktop app is an Electron build of the web editor for Windows, macOS, and Linux. It starts the NodeTool server on your machine, so workflows, assets, and the database stay local.

> **Runs:** locally on Windows (x64), macOS (Apple Silicon and Intel), and Linux (AppImage). **Needs:** one model source, local or a cloud API key (see [Installation](installation.md)). Python is optional and installs on demand.
{: .callout-note}

---

## Platforms and downloads

Download the installer from [nodetool.ai](https://nodetool.ai). The release build produces:

| OS | Package | Architectures |
|----|---------|---------------|
| macOS | `.dmg` (and a `.zip`) | Apple Silicon (arm64) and Intel (x64) |
| Windows | NSIS installer (`.exe`) | x64 |
| Linux | AppImage (unsigned Flatpak builds come from CI only) | See [Installation](installation.md#linux) |

Install steps per OS: [Installation](installation.md#macos).

---

## First launch

A boot splash shows the current step while the local server starts, and the first start takes longer. If the server does not start, the splash offers **Retry start**, **Open logs**, and **Reinstall environment**.

On macOS and Linux, NodeTool shows a one-time dialog explaining that it will use the system keychain to protect your stored API keys. Windows does not show it.

What is optional:

- **A Python environment.** Only nodes written in Python need it, such as HuggingFace and MLX nodes, and those nodes also need their pack from **Package Manager → Python nodes**. NodeTool sets the environment up on demand, from **Tools → Package Manager** or when you run a workflow that needs it. See [What downloads later](installation.md#what-downloads-later).
- **Local model runners and models.** llama.cpp, whisper.cpp, and model files download only when you install them. Ollama is a separate download from [ollama.com](https://ollama.com). A cloud provider needs none of this.
- **A provider.** You do need one model source to run agents or generate media. See [Connect an AI provider](installation.md#connect-an-ai-provider).

---

## The local server

The app starts its own backend on `127.0.0.1`, so it is reachable only from your machine. It tries port 7777 first. If that port is taken, it uses the next free one, up to 50 ports higher. The tray menu shows the port in use ("NodeTool: Running on <port>"). The server starts when the app launches and stops when you quit.

If the app cannot reach its server on Windows, approve the firewall prompt. See [If installing goes wrong](installation.md#if-installing-goes-wrong).

---

## Where your data lives

Locations come from the app's code. Replace `~` with your home folder.

| What | macOS and Linux | Windows |
|------|-----------------|---------|
| Project folders: workflows, timelines, documents, generated media, uploads | `~/NodeTool/<project name>/`, or where you chose. See [Project folders](workspaces.md) | `%USERPROFILE%\NodeTool\<project name>\` |
| Personal project folder | `~/.local/share/nodetool/workspaces/` | `%APPDATA%\nodetool\workspaces\` |
| Database, thumbnails, vector store, and `server.instance.json` while the server runs | `~/.local/share/nodetool/` (or `$XDG_DATA_HOME/nodetool/`) | `%APPDATA%\nodetool\` |
| App settings (`settings.yaml`) | `~/.config/nodetool/` | `%APPDATA%\nodetool\` |
| Log file | `~/.local/share/nodetool/logs/nodetool.log` | `%LOCALAPPDATA%\nodetool\logs\nodetool.log` |
| Vaults | `~/.local/share/nodetool/vaults/<id>/` | `%LOCALAPPDATA%\nodetool\vaults\<id>\` |
| Python environment | macOS `~/nodetool_env`, Linux `~/.local/share/nodetool/conda_env` | `%ALLUSERSPROFILE%\nodetool\conda_env` |

The database file is `nodetool.sqlite3`, next to `assets/` and `vectorstore.db`. Provider keys are stored encrypted in that database. See [Connect an AI provider](installation.md#connect-an-ai-provider) for where the encryption key lives. Other settings and environment variables are listed in [Configuration](configuration.md).

---

## Desktop-only settings

Open **Settings** and look under **General → Workspace**. Three sections appear only in the desktop app.

**Updates**

- **Automatic updates** is off by default. Turn it on to check for and download updates in the background and install downloaded updates on quit. It runs only in installed (packaged) builds.
- **Update channel** is **Stable** (full releases) or **Nightly** (prerelease builds). Nightly builds default to the Nightly channel.
- **Software update** shows your current version and update status, with **Check for updates** to check on demand and **Restart to update** once a download finishes. Manual checks with **Automatic updates** off download the release without installing on quit, so you install by choosing **Restart to update**.
- **On close behavior** sets what closing the main window does: **Ask every time**, **Quit application**, or **Keep running in background**. The same choice is in the tray menu.

During boot, an available update appears in a card at the top right of the startup screen. In the main editor, a persistent update banner at the bottom right shows download progress, a **Release notes** link, and **Restart to update**, alongside native OS notifications. You can also check on demand or resurface a dismissed banner from **Check for Updates…** in the menu bar. See [Update Notification](electron-views.md#update-notification) and [Upgrading](upgrading.md#desktop-app).

**Vaults**

A vault is a separate data store with its own database, assets, and RAG collections. Use vaults to keep different sets of workflows and data apart. In **Settings → Account & access → Vaults** you can create a vault, **Switch** to it, **Rename** it, or **Delete** it. The built-in default vault cannot be renamed or deleted, and you cannot delete the active vault. Switching restarts the backend and reloads the window. You can also switch from the **Vaults** menu in the menu bar. Vaults use SQLite, so they are skipped when an external `DATABASE_URL` is set.

---

## Package Manager

**Tools → Package Manager** installs system runtimes (Python and the model runners) and manages node packs. See [Desktop App Views](electron-views.md#package-manager) and [Node Packs](node-packs.md).

![Package Manager on the Built-in nodes tab](assets/screenshots/packages-manager.png)

---

## Tray and menus

Item lists for the tray and the menu bar are in [Desktop App Views](electron-views.md#system-tray).

---

## Logs

Use **Tools → Log Viewer** to read the server log in the app, or **Open Log File** in the tray menu to open the raw file at the path in the table above. **Help → System Information** lists the app version, OS details, and the data, conda, and log paths, with a **Copy to Clipboard** button. Include it when you ask for help. For common problems see [Troubleshooting](troubleshooting.md).

---

## Uninstalling

Uninstalling removes the application files only. Your project folders, data, settings, logs, and Python environment stay on disk, and the Windows uninstaller keeps them on purpose. See [Uninstalling](installation.md#uninstalling). To remove everything, also delete the folders in [Where your data lives](#where-your-data-lives).

---

## Related

- [Installation](installation.md)
- [Desktop App Views](electron-views.md)
- [Self-Hosted Deployment](self-hosted-deployment.md) for running the server without the desktop app
- [Settings](configuration.md)
