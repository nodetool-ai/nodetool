---
layout: page
title: "Projects"
permalink: /projects
description: "Group the documents for one job under a project, start a project from a skill, and file, copy, export, import, archive, or delete them."
---

A project is a folder. In the desktop app it is a real folder on your disk, `~/NodeTool/<project name>` unless you pick another place. On NodeTool Cloud it is a folder in cloud storage. The project's workflows, timelines, storyboards, scripts, sketches, mini apps, generated media and uploads are files in that folder, and every run, agent and node in the project reads and writes there. [Project folders](workspaces.md) lists what goes where.

| | Desktop app | NodeTool Cloud |
|---|---|---|
| Where the folder is | `~/NodeTool/<project name>` on your disk, or a folder you choose | Cloud storage, one folder per project |
| Choose the place | **Location** in **New project**, or **PROJECTS DIR** under **Settings → Integrations → Folders** | No |
| Open a folder you already have | **New project → Open folder…** | No |
| Use the files in other apps | Yes: Finder, File Explorer, git, a text editor | No. The **Project files** panel and the asset browser show them |

The project card reads status, stills, and spend from the documents in the project. Chats, version history, jobs and spend records stay in NodeTool's database, not in the folder.

## The Personal project

Every account has a **Personal** project. It is where documents land when you have not switched to a named project. You cannot archive or delete it, and it does not appear as a card in the project list. Its folder sits in NodeTool's data folder: `~/.local/share/nodetool/workspaces/` on macOS and Linux, `%APPDATA%\nodetool\workspaces\` on Windows.

## Projects from before project folders

A project made before project folders gets its folder the first time the server starts. Its assets then move into the folder in the background. While they move, the project card and the left panel show **Moving files into the project folder** with a count. Every asset keeps its ID and stays usable throughout. See [existing assets move into the folder](workspaces.md#upgrading-from-before-project-folders).

## The project list

Open **Projects** in the left rail to see every named project as a card, with a **Search projects** field and a **+ New project** button.

![Projects list](assets/screenshots/project-list.png)

Each card shows:

- Up to three rendered stills from the project's documents, or "No stills yet".
- A pill over the media, such as `clips 3/8` for a storyboard or `cut · 0:30` for a timeline.
- The project name and when it last changed.
- A status line, such as `8 shots · stills 8/8 · voiced 12/14 · cut 6 clips · 0:30`.
- What the project has cost, labelled "provider rates". A figure like `$4.12 · 2 unpriced` means two calls had no price. A leading `≥` marks a lower bound. See [Costs & Credits](costs-and-credits.md).

Click a card to open the project. The dashed **Start a project** card does the same as **+ New project**.

## Start a project

**+ New project**, on the Projects page or at the top of the **Project** selector, asks for a project name. On the desktop app, **Location** shows where the folder will go, and **Choose…** picks another directory. **Create project** creates the folder, adds the project to the list, makes it the active project, and opens its home surface, titled "What would you like to create?". To make a project from a folder you already have, use **Open folder…** in the same dialog. See [Open a folder as a project](workspaces.md#open-a-folder-as-a-project).

![Start a project](assets/screenshots/project-new.png)

1. Describe the work in the prompt. Type `/` to pick a skill, or `@` to attach an asset or a reference.
2. Optionally add **Reference images** and pick **References** from your library, which the agent can then use.
3. Pick a model with **Select a model**. If no language model is connected, NodeTool opens provider setup first.
4. Click **Send to chat**.

A starter is a skill: the saved instructions a chat turn loads when it reads `/<name>`. The pills under the prompt list skills NodeTool ships, such as `product-commercial` and `short-film`, and [skills you wrote](skills.md). Skills you used on earlier projects come first, and the rest fold behind a **N more** pill. Picking a pill writes `/<name>` into the prompt, and deleting the command from the prompt clears the pill. You can also start with no skill, and then the prompt is the whole ask.

Send to chat opens a chat tab in the active project. The agent plans the documents the work needs and builds them. See [Global Chat](global-chat.md) for how chat tabs work and [References](entities.md) for the library.

The estimate line, for example `est. $3.10–$5.80 · from 2 past projects · provider rates, no markup`, appears next to the send button once at least two of your own past projects of the same kind finished with fully priced spend of $1 or more and a cut with clips. Until then there is no estimate.
{: .callout-note}

Below the prompt, **Start with a guided flow** offers short step-by-step setups that each end in a document, and examples for apps, workflows, storyboards, timelines, sketches, 3D models, and games. See the [Templates Gallery](templates-gallery.md).

## Switch projects

The **Project** selector at the left of the tab bar lists **Personal** and your named projects, with a search field. Choosing one opens its tabs as you left them. When a project's tabs are grouped in the bar, the project chip at the start of the group offers **Open editor home**, **Close group**, and **Switch to** each other project.

## Where new documents land

Every new document goes into the active project: the one shown in the selector. With no project open it goes into Personal. This holds for the **+ New** menu, guided flows, and chats. The **Documents** panel lists the active project's documents by kind: Workflows, Apps, Creative documents, and Agents & code.

## File a document into a project

Documents that belong to no project appear under **Not in a project** at the bottom of the project list, newest first (12 at most, with a count when there are more). Drag one onto a project card to move it in. This works for storyboards, scripts, timelines, sketches, apps, games, and JavaScript scripts.

## Copy a document to another project

On a document card, **Copy** opens a dialog with a **Destination project** field. The copy brings the referenced assets, references, and supported documents with it, and the source stays unchanged. Workflows are listed but cannot be copied this way.

## Export and import a project

**Export** on a project card downloads the whole project as one
`.nodetool-project` file. The file holds the project's documents, workflows,
mini apps, games, and JavaScript scripts with their version history, its
conversations, its assets with their media, and every file in its project
folder. The folder's `.nodetool/` directory is not included.
Jobs, run history, and spend records are not included.

**Import project** at the top of the project list reads such a file and
creates a new project from it, then opens it. Importing never changes an
existing project. Every document, asset, and conversation gets a new id, and
references between them are rewritten to point at the new copies, so the
same file can be imported twice. Imported workflows are private, and a
project exported from Personal arrives as an ordinary named project.

The imported project gets a new folder, and no existing folder is written to.
An asset that was a file in the exported project folder is the same file, at
the same path, in the new folder. An asset from before project folders arrives
in the asset store and moves into the new folder when the project is opened.

A project can have workspaces besides its folder, such as a game's. The file
names which one was the project folder, and that one becomes the new
project's folder. A file exported before NodeTool recorded this has no such
name. Its folder is then taken to be the default workspace for a Personal
project and the oldest workspace for any other project.

A project that links media from outside its folder (see
[Link or copy media](#link-or-copy-media)) is not exported as it stands. The
export dialog names the linked files. **Collect and export** copies them into
the folder and then exports. **Cancel** keeps the links and exports nothing.

The command line can export and import project files too. See the [CLI reference](cli.md#nodetool-projects).

## Link or copy media

On the desktop app, importing files into the asset browser asks **Copy into
the project folder** or **Link in place**. Copy writes the file into the
folder's `Imported/` directory. Link copies nothing: the asset reads the file
where it is, which suits large footage. A file of 1 GiB or more
starts on Link. In a browser and on a production server, import always copies.

**Collect files** on a project card copies every linked file into
`Imported/` and points its asset at the copy. Asset ids stay the same, so
every document that uses them keeps working, and the original files are left
where they were. Each copy is checked against the original before the link
is dropped. A linked file that is missing or changed is skipped. When it
finishes, a notice reports how many files were copied, skipped, and failed.
Running it again after an interruption finishes the rest without copying a
file twice.

## Archive, restore, and delete

Each card carries **Export**, **Collect files**, **Archive**, and **Delete** buttons. They are absent for Personal.

- **Archive** hides the project from the selector and deletes nothing. The project folder stays in place. Archived projects are listed under **Archived projects** at the end of the list, where **Restore** brings one back.
- **Delete** asks for confirmation in a dialog titled "Delete *name*?". It removes the project and all of its documents, conversations, jobs, and assets stored outside the project folder. This cannot be undone. The dialog shows the folder's path and states what happens to the folder.

What delete does to the project folder depends on who made it:

| Folder | On delete |
|---|---|
| NodeTool created it on this machine | The folder moves to the OS trash. When the server cannot reach the OS trash, the folder moves to `.trash/<name>-<timestamp>` inside the projects folder, and a notice names the new place. On Windows the folder always goes to `.trash`. |
| NodeTool created it in cloud storage | The folder and every file in it are deleted. |
| You brought it | Every file stays where it is. NodeTool removes only the `.nodetool` folder inside it. |

NodeTool marks each folder it creates. A folder without that mark counts as one you brought. That includes a folder you added by hand before projects had folders and a project folder created before NodeTool marked folders.

To rename a project, double-click its name at the left of the tab bar, or right-click it and choose **Rename**. The Personal project cannot be renamed. You can also ask the agent to rename, archive, or find a project.

## The agent and projects

A project's conversations are chats filed under it, and each project can have its own agent thread, created the first time it is needed and titled with the project's name. The agent can manage projects for you. Try asking:

- "Rename this project to Spring campaign."
- "Archive my old projects about the product launch."

The agent confirms with you before deleting and prefers archiving. Builders can find the tool names and arguments in [Project tools](developer/creative-agent-tools.md#projects).
