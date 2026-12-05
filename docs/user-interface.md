---
layout: page
title: "NodeTool User Interface"
description: "Tour of the NodeTool interface."
---

New here? Start with [Getting Started](getting-started.md).

## Where everything lives

| View | What it is | Docs |
|---|---|---|
| **Workspace** | Where the app opens: your tabs, or the new-project surface when you have none | [Getting Started](getting-started.md) |
| **Projects** — Project selector › All projects | One folder per job, holding its documents and media, with its own agent | [Projects](projects.md) |
| **Workflow Editor** — workspace tab | The node canvas, with panels on every edge | [Workflow Editor](workflow-editor.md) · [Panels](editor-panels.md) |
| **Chain Editor** — Graph / Chain switch | Linear card pipeline instead of a graph | [Chain Editor](chain-editor.md) |
| **Chat** — Chats panel | Threads open as workspace tabs; the agent edits what you have open | [Chat](global-chat.md) |
| **Mini-Apps** — Documents panel | A form over one or more workflows | [Mini Apps](mini-apps.md) |
| **Assets** — More panel | Every file your workflows touch | [Assets](asset-management.md) · [Sketch Editor](sketch-editor.md) |
| **Video Editor** — workspace tab | Multi-track timeline; clips can be live workflow outputs | [Video Editor](video-editor.md) |
| **Collections** — More panel | Searchable document collections | [Collections](collections.md) |
| **Examples** — workspace tab | Ready-to-run workflows, apps, storyboards, timelines, and games | [Templates Gallery](templates-gallery.md) |
| **Model Manager** — More panel | Find, install, and manage local and cloud models | [Models Manager](models-manager.md) |
| **Settings** — workspace tab | API keys, folders, secrets, remote | [Settings](configuration.md) · [Providers](models-and-providers.md) |

The logo at the top of the left rail opens the app menu: **Settings**, **Help**,
and **Downloads**. Settings opens as a workspace tab.

The other app pages are in the **More** panel on the left rail: **Tutorials**,
**Examples**, **Costs**, **Model Manager**, **Package Manager** (development
builds only), **Assets**, **Collections**, **Workspaces**, and **Memory**. Each
opens as a workspace tab. **More** also holds **Favorite Nodes**, **Recent
Nodes**, **Workflow Settings**, **Skills**, and **Workspace** files.

The left rail's icons are **Chats**, **Files**, **Library**, **References**,
**Examples** and **More**, with **Nodes** last in the workflow and game
editors. The light and dark switch is in **Settings**.

The [mobile app](mobile-app.md) has its own Chat, Mini-Apps, and Graph Editor. The [desktop app](electron-views.md) adds an install wizard, a system tray, and frameless mini-app windows.

## Projects

A project is a folder that holds the documents and media of one job, such as a
board, a script, a cut, or the key art. In the desktop app it is a real folder on
your disk, `~/NodeTool/<project name>` by default. On NodeTool Cloud it is a
folder in cloud storage. The **Files** section of the left panel shows it. The
**Project** selector at the left of the tab bar switches the active project, and
new documents land in it as files.

![Projects list](assets/screenshots/project-list.png)

See [Projects](projects.md) for the project list, starting a project, filing and
copying documents, and archiving or deleting, and [Project folders](workspaces.md)
for what each file in the folder is.

---

## Workflow Canvas

![Workflow Editor](assets/screenshots/editor-empty-state.png)

An infinite canvas. Pan by dragging empty canvas with the left mouse button (the
default on Windows and Linux) or, on macOS, by two-finger scroll or right or
middle-button drag. Scroll to zoom, and press `F` when you have lost the graph
off-screen. The **Left-Click Drag** setting under Settings → General → Canvas
switches between panning and box selection.

**Add a node**: press `Space` or double-click empty canvas. The node menu opens.
Type what you want ("generate image"), or browse the categories on the left.

**Connect two nodes**: drag from an output circle on the right of one node to an
input circle on the left of another.

> **Tip**: drop a connection on empty space and NodeTool offers only the nodes
> that accept that type.

Select a node and the Inspector on the right shows its properties, input and
output slots, and help.

---

## Chat

![Chat Interface](assets/screenshots/global-chat-interface.png)

The agent edits the document you have open and runs workflows. Chat takes image, audio, and document attachments. Each thread keeps its own history.

On desktop, the tray icon opens a standalone chat window. Threads sync with the
main app.

---

## Mini-Apps

![Mini App — Run view](assets/screenshots/mini-app-run.png)

A form over your workflows with the graph hidden. See [Mini Apps](mini-apps.md).

1. Build the workflows in the editor.
2. Choose **+ New → New app** in the tab bar. To start from an existing workflow, use
   **Create app from workflow** in the left panel's **Apps** list.
3. Lay out input widgets, a run button, and display widgets in the app's tab.
4. Flip the tab to **Run**, then publish.

The workflows stay separate resources. **Linked workflows** in the app tab's ⋮ menu opens
one in its own tab. On desktop, right-click the tray icon to launch any app in
its own window.

---

## Assets

![Asset Explorer](assets/screenshots/asset-explorer.png)

Supported types: images (PNG, JPG, GIF, WebP), audio (MP3, WAV, M4A), video (MP4, MOV, WebM), and documents (PDF, TXT, Markdown). Drag files into the panel to upload, drag one onto the canvas to use it, click to
preview. Audio previews render a interactive waveform you can scrub, in the
explorer and in node results.

---

## Panels and layout

![Workspace tab bar](assets/screenshots/editor-tabs-bar.png)

Open documents share one tab bar: workflows, sketches, timelines, storyboards,
games, apps, chats, and app pages such as Settings. Drag a tab to reorder it. The left
panel, Inspector, and bottom panel each open from their own edge and resize by
dragging their inner border. Open or collapsed state and size are remembered
between sessions.

With nothing open, the workspace is a chat composer and a few sample prompts.

![Empty workspace](assets/screenshots/onboarding-empty-workspace.png)

---

## Command Menu

![Command Menu](assets/screenshots/editor-command-menu.png)

`Ctrl+K` / `⌘+K` on any view, then start typing. It switches between your open
tabs and projects, opens app pages (Projects, Assets, Model Manager, Settings,
Studio, and the rest), creates new documents, opens your workflows by name, and
offers Keyboard Shortcuts and Report a Bug.

The view on screen adds its own group after your open tabs:

| View | Commands |
|---|---|
| Workflow | Run Entire Workflow, Save, Auto Layout, import and export as JSON or bundle, edit and align, view and zoom, panel toggles |
| Sketch | Every sketch action and tool, with its shortcut |
| Timeline | Every timeline shortcut for the active keyboard preset |
| Game | The game editor's commands for the current dimension and play state |
| 3D model | Undo, Redo, Save, transform tools, selection, and view commands |
| Storyboard | Undo, Redo, Assemble Timeline, Show or Hide Assistant |
| Script | Undo, Redo, Send to Timeline, Export Subtitles |
| JS script | Undo, Redo, Run Script, Run Tests |
| Text file | Save, Undo, Redo, word wrap |
| Chat | New Chat, Stop Generating |

The shortcut also opens the menu while the cursor is in a code editor.

---

## Keyboard Shortcuts

The six worth memorizing:

| Shortcut | Action |
|----------|--------|
| `Space` | Open node menu |
| `Ctrl/⌘ + Enter` | Run workflow |
| `Ctrl/⌘ + S` | Save |
| `Ctrl/⌘ + Z` | Undo |
| `F` | Fit view |
| `Esc` | Stop workflow |

Press `Ctrl/⌘+/` for the full list inside the app. Every shortcut, by editor, is in [Keyboard Shortcuts](keyboard-shortcuts.md).

Related: [Tips & Tricks](tips-and-tricks.md), [Cookbook](cookbook.md).
