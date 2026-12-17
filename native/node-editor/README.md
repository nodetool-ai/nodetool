# Native workflow editor

The standalone C++20 workflow editor uses a Qt Quick canvas inside a Qt Widgets
window. `WorkflowDocument` owns editing, canonical NodeTool JSON and undo history.

[CanvasSurface](src/ui/CanvasSurface.h) supplies coordinate mapping, selection,
viewport navigation, hit testing and capture. [QuickCanvas](src/ui/QuickCanvas.h)
hosts the scene in the window.

**Sections:** [Targets and dependencies](#targets-and-dependencies) · [Presentation](#presentation) · [Build and run](#build-and-run) · [Application menu](#application-menu) · [Examples](#examples) · [Local runs](#local-runs) · [Project folders](#project-folders) · [Interaction](#interaction) · [Headless use](#headless-use) · [Acceptance gaps](#acceptance-gaps) · [Live backend verification](#live-backend-verification) · [Compare presentation with the web editor](#compare-presentation-with-the-web-editor) · [Property picker verification](#property-picker-verification)

## Targets and dependencies

| Target | Kind | Role |
|---|---|---|
| `nodetool-node-editor` | Executable | Desktop app (`src/main.cpp`); set `-DNT_MACOS_BUNDLE=ON` for a macOS `.app` bundle |
| `node_editor_core` | Static library | `WorkflowDocument`, Quick canvas/scene, server session, `MediaResolver`, `EditorWindow`, and vendored QtNodes model headers |
| `node_editor_qml` | QML module | `NodeTool.NodeEditor` (`qml/*.qml`, shared account QML from `../account/qt/qml`, `TypeIcons` singleton) |
| `node_editor_interfaces` | Static library | Narrow `QObject` panel interfaces (`src/interfaces/`), catalog search, and browser models |
| `node_editor_schema` | Static library | Generated immutable C++ schema (`immer`; regenerate with `npm run generate:node-editor-cpp`) |

The build integrates sibling native modules: [`ui_primitives`](../ui_primitives/README.md), [`model-picker`](../model-picker/README.md), [`media`](../media/README.md), [`media-player`](../media-player/README.md), [`output-views`](../output-views/README.md) (the run output and media views), [`files`](../files/README.md), [`storyboard`](../storyboard/README.md), [`script`](../script/README.md), [`chat`](../chat/README.md), [`account`](../account/README.md), [`graph-runner`](../graph-runner/README.md) (private to `node_editor_core`), and [`parity`](../parity/README.md) (`NODETOOL_PARITY_HOST=ON` by default). Configure with `-DNODETOOL_NODE_EDITOR_COMPONENTS_ONLY=ON` to build only `node_editor_interfaces`, `node_editor_qml`, `chat`, and the parity host with Qt alone.

## Presentation

The editor follows the web workflow editor's layout, colors, and geometry. A
left rail, workflow tab strip, status bar, and resizable docks frame the canvas.
The floating toolbar and zoom readout are transparent Quick overlays. All panels
share one QML engine and therefore one `Ui.Theme`.

[`EditorCanvasScene`](src/canvas/EditorCanvasScene.h) draws the grid and prepares
paint state for [`NodePainter`](src/canvas/NodePainter.h) and
[`WirePainter`](src/canvas/WirePainter.h).
[`CanvasInteraction`](src/canvas/CanvasInteraction.h) handles canvas input.
`wireCurve` supplies the data-wire path for painting and hit testing. The
reverse tangent is capped to keep the curve inside the connection bounds.

[`node_metrics`](src/graph/NodeLayout.h) and
[`EditorRoles`](qml/EditorRoles.qml) hold the web values scoped to this editor.
`Ui.EditorButton.Outlined` is the web's button style, and `Ui.ListRow` with `flat: true`
is the web's row style. Other native apps keep
the [native design](../ui_primitives/DESIGN.md).

The panels form the `NodeTool.NodeEditor` QML module. No panel reads the editor
window. The panels take small interface objects as required properties, such
as [`NodeCatalog`](src/interfaces/NodeCatalog.h) for the node library and the node menu, and
[`NodeInspector`](src/interfaces/NodeInspector.h) for the inspector, its
property fields and its History tab. The tab bar and the subgraph strips take
[`DocumentTabs`](src/interfaces/DocumentTabs.h), and the tab bar's bell and the
notification list take [`Notifications`](src/interfaces/Notifications.h). The document bar takes
[`WorkflowHeader`](src/interfaces/WorkflowHeader.h), and it and the icon rail
take [`PanelLayout`](src/interfaces/PanelLayout.h). The status bar takes
[`StatusModel`](src/interfaces/StatusModel.h) and `PanelLayout`. The canvas
toolbars and the group controls take
[`EditorCommands`](src/interfaces/EditorCommands.h),
[`Selection`](src/interfaces/Selection.h) and
[`RunState`](src/interfaces/RunState.h). The zoom readout and the mini-map
buttons and popups take [`Viewport`](src/interfaces/Viewport.h). The
first-workflow guide takes
[`FirstWorkflowGuide`](src/interfaces/FirstWorkflowGuide.h).
The workflow browser takes
[`WorkflowBrowser`](src/server/WorkflowBrowser.h), and it and the asset library
take `PanelLayout` and `StatusModel`. The run output takes `PanelLayout`,
`StatusModel` and `RunState`, and the type icons and Markdown output read the
`TypeIcons` and `OutputStyle` singletons.
The canvas chat window takes [`ChatWindow`](src/interfaces/ChatWindow.h) for
its drag and resize.
The queue overlay takes `RunState`. Its `jobs` member is the job queue, a
`JobQueue` from [`native/activity`](../activity/README.md), and it also carries
the run output's runs and models. The Generations panel takes
`GenerationActivity` and `GenerationRowsModel` from the same package, and
`EditorWindow` gives the activity the builder that turns a recorded
generation into a workflow (`run/GenerationWorkflow.h`), and the asset library dock, [`LibraryDock`](qml/LibraryDock.qml),
binds the shared `LibraryPanel` of `NodeTool.Media` to
[`LibraryBrowser`](src/library/LibraryBrowser.h). The window starts the
platform drag on `dragRequested`.
The property editors take the media resolver and the pickers from
[`PropertyHost`](src/interfaces/PropertyHost.h), and the media and output views
take the resolver from their parent.
[Component interfaces](docs/component-interfaces.md) documents the panel
interface inventory; `scripts/component-interfaces.mjs --check` verifies that
no QML file reads a root context property.

## Build and run

Install CMake, a C++20 compiler, Git, and Qt 6.12 with Widgets, QuickWidgets,
Quick, Qml, QuickControls2, Svg, Multimedia, and Test. Tests that run fake servers
also need Network and WebSockets. If Qt is outside
the system prefix, supply `-DCMAKE_PREFIX_PATH=/path/to/Qt/6.12/gcc_64`.

`npm run node-editor` builds the guest bundle when it is missing, builds the
editor in `native/node-editor/build` (`build-windows` on Windows), and starts
it with that bundle. Put editor arguments after `--`, for example
`npm run node-editor -- -- --offline`.
Add `--rebuild-guest` before them to rebuild a stale guest bundle. When no
server answers on `http://localhost:7777`, the script starts the development
server (`npm run dev:server`) there and stops it when the editor quits. The
server log is `server.log` in the build directory. The server uses the
database in the NodeTool data folder, `nodetool/nodetool.sqlite3`, which holds
the assets and workspaces that local runs read. A `DB_PATH` or `DATABASE_URL`
in the shell selects another database. `--no-server`, and the
editor options `--offline`, `--server`, `--screenshot`, `--dump`, `--save` and
`--replay`, skip the server.

```sh
cmake -S native/node-editor -B /tmp/node-editor-build -DCMAKE_BUILD_TYPE=Debug
cmake --build /tmp/node-editor-build --parallel 6
/tmp/node-editor-build/nodetool-node-editor --open workflow.json
ctest --test-dir /tmp/node-editor-build --output-on-failure
```

### Windows

Use the Qt MSVC 2022 kit, Visual Studio's C++ workload, and CMake 3.28 or
newer. The Qt installation must include Multimedia. The
[graph runner dependencies](../graph-runner/README.md#build) are also required.
With vcpkg, enable libvips's `cplusplus`, `jpeg`, `png`, and `webp` features.
Use a shared FFmpeg development distribution and the Windows Wasmtime C API
distribution, including `wasmtime.dll.lib`.

Set `CMAKE_PREFIX_PATH` to the Qt kit, vcpkg's `installed/x64-windows`, and
the FFmpeg prefix, separated by semicolons. Set `PKG_CONFIG_EXECUTABLE` to
the installed pkg-config executable and `WASMTIME_ROOT` to the C API directory.
Configure once from PowerShell:

```powershell
cmake -S native/node-editor -B native/node-editor/build-windows `
  -G "Visual Studio 17 2022" -A x64 `
  "-DCMAKE_PREFIX_PATH=$env:CMAKE_PREFIX_PATH" `
  "-DPKG_CONFIG_EXECUTABLE=$env:PKG_CONFIG_EXECUTABLE" `
  "-DWASMTIME_ROOT=$env:WASMTIME_ROOT"
npm run node-editor
```

The launcher reuses the configured CMake executable and generator, builds
the Release configuration, and starts `Release/nodetool-node-editor.exe`.
The build deploys Qt DLLs, QML plugins, transitive native DLL dependencies,
the compiler runtime, and `guest.js` beside the executable. You can open
`Release/nodetool-node-editor.exe` directly without rebuilding or changing PATH.
Direct launch does not start the backend; use an existing server or offline mode.
The launcher adds the configured
native dependency `bin` directories to its process PATH. Closing the editor
also stops a development server that this launcher started.
The launcher and test script also use the configured Qt plugins, including
the offscreen platform plugin for headless checks.

Local runs accept drive-letter workspace paths. UNC and device-namespace
paths are refused by the filesystem boundary.

The build uses the [vendored QtNodes model interface](third_party/qtnodes/README.md)
for graph model, geometry and port types. The macOS packager includes the
[BSD-3-Clause notice](licenses/QtNodes-BSD-3-Clause.txt). The editor requires Qt 6.12.

## Application menu

[`EditorAppMenu.cpp`](src/ui/EditorAppMenu.cpp) builds the menu bar of the
desktop app ([`electron/src/menu.ts`](../../electron/src/menu.ts)): File,
Edit, View, Tools, Window and Help. It adds a Node menu for the node, layout
and group commands, and a Workflow menu for the run and server commands.
These two menus bind no keys, so the canvas keeps Ctrl+F and Ctrl+Return. On macOS it is the global menu bar, and
Qt moves About, Settings and Quit into the application menu. On other
platforms it draws above the tab strip in the theme colors. An entry that
names an editor command runs on the active tab. An
open menu disables the commands the active tab cannot run. A closed menu
leaves them enabled, so each shortcut reaches its command, which checks its
own state.

The menu owns the shortcuts with a modifier: Save, Open, New Workflow, Close
Tab, the edit commands, zoom and the tab switch keys. A second binding of one
of these keys makes both ambiguous, and Qt then runs neither. Ctrl+1 to
Ctrl+9 stay window shortcuts, and keys without a modifier stay canvas keys.
The Tools menu has the native panels only. The desktop app's Performance
Monitor, Model Manager, Downloads and Vaults have no native surface yet.

## Examples

The audio signal examples cover [live synthesis](examples/live-synth.json),
[offline rendering](examples/render-synth.json) and
[a clip through a live phaser](examples/live-clip-phaser.json). The Sampler
examples cover [a live drum kit](examples/sampler-drum-kit.json),
[a live arpeggio from one note](examples/sampler-arpeggio.json),
[a rendered pad from a looped region](examples/sampler-pad.json) and
[notes that a switch plays by hand](examples/sampler-trigger.json).

A property edit during a run goes to that run as a live property change, in
process and on the server. A node that reads its properties while it runs,
such as a synthesis node, uses the value from its next block. Inspector
edits, card edits, slider drags, undo and redo all go to the run.

The File menu's Open Example lists the workflows in [`examples/`](examples). The files are canonical
NodeTool JSON, compiled into the editor as Qt resources. The menu groups them
by their first tag. An example opens in a tab of its own with no file, so Save
asks for a path.

The Examples entry of the rail and the command menu open the Examples panel
(`qml/ExamplesPanel.qml`). It lists the same bundled examples under Built in,
and, with a server connected, the server's workflow and ComfyUI examples. A
server example opens as the account's own copy in a workflow tab.

Each example runs in process with no server, file, model or key. Its sources
are draw nodes or Code nodes that synthesize WAV bytes, and its results go to
Preview nodes. A Code node's audio stays in the run's temporary store, so a
dry preview takes it through a 0 dB Gain node first. The
`runsEveryBundledExampleInProcess` case of `node_editor_local_run` runs every
file and fails when a node of an example leaves the local runner's admission
list. A new example needs an entry in the `editor_examples` resource list in
`CMakeLists.txt`.

Local clips use at most 128 MiB in the shared store. Adding a clip above the
remaining capacity evicts the oldest runs until it fits.

## Local runs

The editor links [`native/graph-runner`](../graph-runner/README.md) and loads
its guest bundle in the background at startup. A graph runs inside the editor
process, with or without a server connection, when the runner supports every
node: the core workflow nodes and the nodes the parity suite shows match the
server, as `native/graph-runner/guest/local-nodes.mjs` selects them. Comment
and Group nodes do not count, because the runner drops them as the server does. Other graphs go to the server as before. Local run messages go
through the same session handling as server messages, including the job summary
that puts the run's outputs on the Output panel's job row. Stop cancels a local
run, and the run status text ends with "(local)". The bundle comes from `--guest-bundle <path>`, then
`NODETOOL_GUEST_BUNDLE`, then a `guest.bin` or `guest.js` next to the
executable. Ship the `guest.assets/` directory next to the bundle: fonts,
tokenizer ranks, encoding tables and the node type snapshot load from it. `NODETOOL_LOCAL_RUNNER=0` turns local runs off.

A workflow of a project other than Personal always runs on the server. The
local runner writes into Personal's folder, and the server gives the run its
project's folder. The run request names the project as `project_id`, because
the server reads the workflow row only for a request without a graph. The
workflow's project is its `project_id`, otherwise the tab's project. Empty,
`default` and `personal:<user>` name Personal. Without a server connection such
a run fails with "Connect to the server to run workflows of a project. Local
runs write only to Personal's folder." A card preview of such a workflow does
not start, as for any graph the runner cannot run, and its cards show no local
badge.

Local runs use the local user's workspace, the folder the server keeps:
`$NODETOOL_WORKSPACES_DIR/1`, otherwise `nodetool/workspaces/1` in
`$XDG_DATA_HOME` (`~/.local/share`) or, on Windows, `%APPDATA%`. They read
`asset://` refs from the server's local asset store: `$ASSET_FOLDER`,
`$STORAGE_PATH`, otherwise `nodetool/assets` in the same data directory. They
may use the GPU, decode media through the native media host, and encode with libx264,
aac, libmp3lame and libopus.

Image outputs of local runs stay in the editor's process
(`src/media/LocalMediaStore.h`): the runner hands each one over as pixels and
run messages carry a `local-media://` URI, which `MediaResolver` resolves
without a server. A card preview scales these pixels directly. A run's images
are released when the session drops the run. Saving one writes a PNG.

`node_editor_slider_preview_profile` measures a card slider drag on
`[Image] → [Color Grade] → [Gaussian Blur]` with a 2560×1440 photo, offscreen.
It prints the time from each slider value to each card image and the main
thread stalls. `--sample <file>` also writes a macOS `sample` call tree of the
drag. The hidden Output panel builds no rows, and the runner keeps the last
two decoded source images, so a preview run does not decode its input again.

```sh
native/node-editor/build/node_editor_slider_preview_profile --seconds 4 --sample /tmp/slider.txt
```

The local runner gets no context operation and no provider endpoint jobs.
[Grants of the in-repo embedders](../graph-runner/README.md#grants-of-the-in-repo-embedders)
lists the callbacks it does get and why each stays synchronous. On exit the
editor destroys its windows, and with the last session the runner, which
cancels its run and joins its worker thread. Then it gives the graph runner's
host lanes 2 s to finish a running native job. If one is still running, the
editor prints a warning and exits with `std::quick_exit`, so static destructors
never run under a live job.

For the in-process runner, CMake fetches QuickJS-ng, nlohmann/json, the SQLite
and sqlite-vec amalgamations, stb_image, wgpu-native (unless
`-DNODETOOL_GRAPH_RUNNER_GPU=OFF`), and Wasmtime (unless `WASMTIME_ROOT` is
set); see [graph runner build dependencies](../graph-runner/README.md#build)
and supply `FETCHCONTENT_SOURCE_DIR_*` overrides for offline builds. The
`node_editor_local_run` test loads `native/graph-runner/build/guest.js`. Build
it first with `node native/graph-runner/guest/build.mjs`, or point the
`NODETOOL_GUEST_BUNDLE` CMake variable at another bundle.

```sh
/tmp/node-editor-build/nodetool-node-editor --server http://localhost:7777 --workflow FULL_WORKFLOW_ID
```

Authentication reads `NODETOOL_TOKEN` from the environment into the session.
Credentials are not written into a workflow. Server Open and Server Save use
the server session. The bottom status bar's Connect action lets you enter a
server URL (default `http://localhost:7777`) and an optional access token without
restarting. Tokens stay in memory and are never saved in preferences. Remote
authentication requires HTTPS. Connection errors appear in the status bar.
An interactive start connects to `http://localhost:7777` with `NODETOOL_TOKEN`
when that server answers `/health`, unless `--server` names another server or
`--offline` is given. With no live server it opens local mode (below).
`--offline` keeps its meaning: no storage at all. Screenshot, dump,
save, and replay runs skip this default. Restored tabs that show a server workflow
still reconnect to their own server.
Use More → Reconnect to retry the current server, or Connect to change it.
Connecting and failed connections preserve the current document. Open, the
Workflows rail button, and More → Server Open show the workflow browser. Search
filters loaded pages. Choose a project or load more pages to extend the list.
Create, rename, and delete act on the server. Delete requires confirmation.
Opening a workflow prompts to save, discard, or keep unsaved work. More → Open
file and Save operate on local files. Saving locally uses `QSaveFile`.

`src/host` holds the editor's services for one server and account.
`EditorHost` wraps the shared `nodetool::app::AppHost`
([native/app-host](../app-host/README.md)) and one `ServerSession`.
`EditorRpc` sends the server calls that have no domain library yet:
`query`, `mutate`, `rest` and `upload`. `upload` streams the multipart body
from the file through `session::Request::bodyReader`, so a large file is never
held in memory. `node_editor_rpc` tests both against
the window tests' loopback fake (`tests/ui/FakeRunServer.h`).

Each Connect opens an `EditorHost` on a helper thread. `WorkflowSession`
emits `hostChanged` when it opens and `hostChanged(nullptr)` on a
disconnect. When the host does not open, it emits `hostFailed(message)`, and
`EditorWindow` fails each load that waits for a host with that message. `serverChanged` (no arguments) reports a
Connect or a disconnect, so controllers drop the old account's work. A disconnect or a new Connect revokes the old host's session,
so its requests fail as signed out. The token, from `NODETOOL_TOKEN` or the
status bar, is the session's authorizer. When the host has a user id, its
session adds `x-user-id` (`SessionOptions::extraHeaders`) to each `Transport`
request for the host's own origin, to match the old Qt clients. The full
server ignores a client `x-user-id` and reads the account from the token.
Requests sent through `session->client()` (pinned rows and document calls,
and `EditorRpc::fetchExternal`) and the `/ws` feed send no extra header.
`EditorRpc::fetchExternal` downloads only `https://` URLs, with its own
public-https egress policy, so it refuses loopback, private and link-local
hosts whatever the session's policy. The host opens for `https://`, for
loopback `http://`, and for a remote `http://` server without a token. A token
over remote plain `http://` is refused, and the status bar detail names the
reason.

Local mode (A7 of the
[migration plan](../../docs/plans/native-apps/node-editor-migration.md)):
`EditorHost::openLocal` opens `AppHost` on the data folder
(`QStandardPaths::AppLocalDataLocation`). It creates
`nodetool.sqlite3` on a first start and migrates it on every start, so an
older database gains the tables saves need. A migration that finds the
writer lock taken leaves the migration to the lock holder. The `documents` and `reads` module
bundles come from beside the executable, where the build stages them
(`NODETOOL_NODE_EDITOR_STAGE_MODULES`, on when `packages/document-services/dist`
exists). The editor holds `writer.lock`. When another app holds it, the host
opens read-only (`DatastoreOptions::readOnly`) and the status bar shows
`formatWriterLockError`. A live local server keeps the writer role, because
the start picks remote mode whenever one answers. `EditorRpc` fails every call
with `Errc::Unsupported` in local mode, so pack setup, workers, ComfyUI, the
cloud account and generations keep their "Connect to a server" state.
`EditorWindow::openLocal` owns the local host and binds the host panels
(`bindHost`). It emits `localHostOpened`, which `WorkflowSession` must take
as its host for workflow open and save. An open asked for before the local
host opens waits for it (`WorkflowSession::expectLocalHost`). A read-only host
loads documents through `Rows::loadDocument`, because `Documents::load` runs on
the write module, and refuses saves with the writer-lock message.
`node_editor_host_local` covers the host, and `node_editor_session_local`
covers `WorkflowSession` open, autosave, reload after a restart and the
read-only load, on a temporary folder with `secrets::memoryItems()`.

The editor names no Qt network class under `src/` (`node_editor_io_guard`,
empty allowlist). `node_editor_core` and the executable link no Qt network
module of their own. `BundledServer`'s `/health` probe uses `nodetool_net`.
QtNetwork still loads at run time, because Qt's own `Qt6::Qml` links it.

Runs go through [native/runs](../runs/README.md). `EditorHost` opens the
server backend on its `ServerSession` (`RemoteOptions::runSocket`), so the run
socket is the change feed's external source and a tab keeps one `/ws`.
`EditorHost::runs()` returns it, and the host's shutdown stops it before the
session. `src/run/RunController` holds the local backend on the process's one
`gr::GraphRunner` and the host's server backend. It keeps the routing rule: a
graph runs in process when the local backend admits it (the runner supports
every node, its assets are in the local store and the project is Personal),
otherwise on the server. It tracks each run (`TrackedRun`, the in-process
set) under the client job ID that `RunRequest::jobId` carries. Stop returns
at once: the backend cancels a run it tracks on the calling thread. A
server start that fails before the backend sends it settles the run as
failed, so it blocks no later run. A host change drops the old backend's
pending starts, and each host keeps its own reconnect jitter draws. `WorkflowSession` owns one
controller and keeps its signals; it maps the server link state to the status
bar and the reconnect schedule. A cancel from the queue goes to the run
backend for this tab's runs and through `jobs.cancel` for other jobs of the
account. `main.cpp` keeps the exit sequence: `finishLocalRunJobs` calls
`runs::local::finishHostJobs`, and a timeout ends with `std::quick_exit`.

| Object | Owner | Thread | Destruction |
|---|---|---|---|
| `RunController` | `WorkflowSession`, as a member | UI thread; backend callbacks arrive through a `nodetool::qt::Receiver` on it | Drops its subscriptions, then the local backend's destructor cancels its runs and waits up to 2 s |
| Server `Runs` | `EditorHost`, shared with the controller | Its own lane, supervisor and socket threads | The host's shutdown, on the host deleter's helper thread |

The wire fakes decode frames with the library's codec through
`tests/support/MsgPack.h`.

Controllers that read through the host take `setHost(host)`, and
`EditorWindow` passes them each `hostChanged`. They read and write only
through the host's `Rows`, `Documents` and `EditorRpc`, and name no Qt
network type. The host opens after the Connect, so a load or refresh asked
for between a Connect and its host runs when `setHost` delivers one. The
workflow browser, the resource picker and `ChildSourceLoader` take
`expectHost(coming)` on each `serverChanged`. Before any Connect, after a
disconnect and after `hostFailed`, their loads fail at once with a "Connect to
a server" error until the next Connect. A waiting trigger badge fails without
an error. A user action without a host fails with a "Connect to a server"
error. The asset, document and
resource pickers queue a describe, search, list or check per key, and a load in flight on a
replaced host runs again on the next one. Each has `setRows` (or the matching seam) for its test
on `nodetool_rows_fake`. `RowJson` re-encodes typed rows in the server's
field names, so each controller keeps its decoder.

| Controller | Host path | Test on the fake |
|---|---|---|
| `PreviewSourceAssets` | `Rows::listPage(Asset)` | `node_editor_preview_source_assets_rows` |
| `AccountJobs` (in `native/activity`, `nodetool_activity_host`) | `WorkflowSession` adds each host as an `AccountJobsHost`: its `Rows` and an EditorRpc mutation, held weakly. `Rows::listPage(Job)`, `Rows::get(Workflow)` for names, `Rows::listPage(Asset)` for outputs. An injected mutation (EditorRpc) for `jobs.cancel` of jobs that are not this tab's runs; a tab's own run cancels through `Runs`. `Rows::watch(Job)` on the Rows of every open tab with these credentials refreshes the list, debounced, on job changes and resyncs, so closing one tab keeps the others' events. The host's server run backend is the session change feed's external source: it forwards each `resource_change` to the feed, so a session opens one `/ws`. A list that fails as cancelled or signed out lists again only when the host was replaced, else it shows the error. One tab's failed host open fails a waiting list only when no other tab's host is live | `node_editor_account_jobs_rows` |
| `AssetPickerController` | `Rows::listPage(Asset)` to browse, `Rows::get` to describe, an injected query for `assets.search`. Uploads go to `EditorRpc::upload`, which reports no progress | `node_editor_asset_picker_rows` |
| `DocumentPickerController` | `Rows::list(Script, Storyboard, ImageDocument, Timeline)` | `node_editor_document_picker_rows` |
| `LibraryBrowser` (`AssetLibrary` in `native/media`) | `Rows::listPage(Asset)` for folders. An injected call (EditorRpc, bound by `setLibraryHost`) for `assets.search` and the writes (`assets.update`, `relinkExternal`, `POST /api/assets`). A project or host change cancels the REST call in flight | `media-library-tests` |
| `ProjectFolder` (in `native/project-folder`) | `Rows::listPage(Project)`. An injected call (EditorRpc, bound by `setProjectFolderHost`) for `projects.documents`, `relocate` and `restoreDocumentFile` | `project-folder-rows-tests` |
| `StoryDocumentSource` | `Documents::load` and `Documents::save(Script, Storyboard)`, then a load for the new revision. The account is the base URL, token and user id. A save dropped by a host change on the same account loads the document again, so a retry uses the current revision | `node_editor_story_document_source` (on `nodetool_documents_fake`) |
| `WorkflowStore` | `Documents::load`, `save` and `watch(Workflow)` for one open workflow: debounced autosave, manual save, checkpoint, CAS revision, one `mutationId` per payload (a lost acknowledgement replays), rate-limit retry after `retryAfterMs`, echo drop, ops merge, conflict, deletion and `Resync`. A new workflow saves through `Documents::create`. `WorkflowSession` owns one store and keeps its signals and properties: it hands the store the host's `Documents` when the host opens, and a load or save asked for before then runs at that time. The host's run socket forwards `resource_change` and resyncs to the host's change feed, which drives the store's watch | `node_editor_workflow_store` (on `nodetool_documents_fake`), `node_editor_autosave_tests`, `node_editor_server_tests`, `node_editor_server_sync_panel`, `node_editor_server_sync_host`, `node_editor_autosave_host` (loopback tRPC fakes) |
| `GenerationHistory` | `Rows::listPage(Asset)`. Text and JSON outputs download through `EditorRpc::rest` from the host's server, or through `EditorRpc::fetchExternal` without credentials from another https origin, such as a signed storage URL. Storage on a private or loopback address, or a URL the client refuses, skips that asset and lists the rest. Serve such storage through the server's own origin to restore those outputs | `node_editor_generation_history_rows` |
| `ChildSourceLoader` | `Documents::load(Workflow)` for a Workflow node's source and an App node's workflow, an injected query (EditorRpc) for `applications.get`. `EditorWindow` owns one per tab, keeps the cycle check and snapshot in `EditorChildSources.cpp`, and clears it on `serverChanged`, which drops its waiting loads | `node_editor_child_source_loader` (on `nodetool_documents_fake`) |
| `ResourcePickerController` | `Rows::listPage(Workflow)` and `Rows::get(Workflow)` for workflow pickers, `Rows::listPage(Asset)` for folders and `Rows::get(Asset)` to check an asset. An injected call (EditorRpc) for `applications.list`, `collections.list`, `fonts.list`, `assets.search` (entities), `models.*ByProvider` and a new folder (`POST /api/assets`). Lists and checks wait for a host. A new folder without one fails. `EditorWindow` also clears it on `serverChanged`. A Connect emits `cleared` once | `node_editor_resource_picker_rows`, `node_editor_rpc` for the folder POST |
| `WorkflowBrowser` | `Rows::listPage(Workflow, Project)`, an injected query (EditorRpc) for `jobs.triggersRunning`, and `Documents::create`, `load`, `save` and `remove(Workflow)` to create, rename, edit, duplicate and delete. A `documentfile` push or a tab save reloads the list. `EditorWindow` also clears it on `serverChanged`, because a new Connect sends no null host | `node_editor_workflow_browser_rows` (also on `nodetool_documents_fake`) |
| `PackSetup` | `Secrets::list` for provider key state, an injected call (EditorRpc) for `packs.listBuiltins` and `packs.setBuiltinEnabled`. Tabs on one server and account share its state | `node_editor_pack_setup_host` (memory secrets) |
| `SetupController` | `Rows::listPage(Workflow)` for the first-workflow check, an injected call (EditorRpc) for `packs.*`, `workflows.examples` and `workflows.create` (the example seed has no `Documents` field). Runtimes stay on the `nodetool` CLI | `node_editor_runtime_install` |
| `ComfyBackend` | `Settings::list` and `Settings::update` for `COMFY_TARGET`, `COMFY_SERVER_URL` and `COMFY_WORKER_URL`, `Secrets::set` for `COMFY_WORKER_TOKEN`. Injected calls (EditorRpc) for `/api/comfy/*`, `POST /api/workflows` and `worker.*`. Tabs on one server and account share its state | `node_editor_comfy_backend_host` (memory settings and secrets) |
| `WorkflowVersions` | An injected query and mutation (EditorRpc) for `workflows.versions.*`, taken from the session's host on `hostChanged` | `node_editor_versions` |
| `ComfyWorkflowLoader` | An injected REST call (EditorRpc) for `POST /api/comfy/resolve-workflow`, from the window's last host | `node_editor_card_bodies` |
| `ExampleGallery` | An injected REST call (EditorRpc) for `GET /api/workflows/examples` and the copy `POST /api/workflows?from_example_*` | `node_editor_examples_panel` |
| `CanvasDropController` | Injected calls (EditorRpc) for `assets.get`, `assets.list` and `projects.documentByFile`, `EditorRpc::rest` for the server's text content, `EditorRpc::fetchExternal` without credentials for another `https://` origin. Uploads go through `AssetPickerController` | `node_editor_canvas_drop` |
| `EditorChatTools` | The window's last host: an injected REST call (EditorRpc) for `ui_new_workflow` (`POST /api/workflows`) and a query for `models.availableForKind` | `node_editor_chat_tools` |
| `EditorTabs` | Opening an App node loads `applications.get`, and a linked child refresh loads `Documents::load(Workflow)`, both through the tab's `ChildSourceLoader` | `node_editor_subgraph` (baseline failures) |
| `ActivityReads` (`WorkflowSession` member) | An injected query (EditorRpc) for `generations.list` and REST calls for `GET /api/<provider>/credits`, `POST /api/fal/pricing/estimate` and `POST /api/sdk/v1/preflight`. A request asked for while the host opens runs when it opens, and fails with the host error when it does not. A disconnect silences the replies in flight | `node_editor_server_tests`, `node_editor_generations_panel`, `node_editor_price_chip` |
| `CatalogSource` (`WorkflowSession` member) | An injected REST call (EditorRpc) for `GET /api/nodes/metadata?fields=full`. With no server chosen, it reads the guest's node type snapshot, `guest.assets/types.json` beside the guest bundle, on a lane thread (A7d). The snapshot holds every type in the bundle, but only the resolver's fields: type strings for properties and outputs, the title, property descriptions and limits, and the flags. It has no property defaults, node descriptions or layout. Types whose flags list `requires` cannot run in process and are left out. `nodetool-graph-runner compile` writes the snapshot, and a rebuild of `guest.js` removes it | `node_editor_server_tests` |
| `MediaResolver` | `EditorHost::media()` for asset, file and package refs: `MediaStore::acquire` with `MediaUse::Export` on two private worker threads. The store's file reaches QML as a link with an extension in the resolver's cache, and the cache entry holds the `MediaLease` until a key no longer leases it and the cache evicts it, or `clear()` runs. A file outside the store's media roots goes through `EditorRpc::rest` (`/api/files/local`). Server paths and server URLs go through `EditorRpc::rest`, other `https://` URLs through `EditorRpc::fetchExternal`. Uploads go to `EditorRpc::upload`. `local-media://` stays in `LocalMediaStore`. `EditorHost` opens the store with a cache under `QStandardPaths::CacheLocation` | `node_editor_media_tests` (on the fake and local stores) |

## Project folders

Every project has a folder ([project folders](../../docs/workspaces.md)). Each
tab's socket sends `set_open_project` with the tab's project when it opens and
whenever that project changes: another workflow opens, a save files the
workflow under another project, or the tab joins a project. Personal is sent as
`default`. The server watches that folder for the connection and pushes
`resource_change` events:

- `workspacefile` lists the Library's open folder again when the workspace is
  the tab project's folder, or when either id is unknown.
- `documentfile` reloads a loaded workflow list and the open workflow's file
  state from `projects.documents`.

The workflow list and the Library show the folder of the tab's project
([`ProjectFolder`](../project-folder/src/ProjectFolder.h) and
[`ProjectFolderNotice`](../project-folder/qml/ProjectFolderNotice.qml) from
[`native/project-folder`](../project-folder/README.md)).
[`setProjectFolderHost`](src/server/ProjectFolder.h) binds the model to the
tab's `EditorHost`. With a path that exists
on this machine they show it and "Show in file manager" ("Reveal in Finder" on
macOS, "Show in File Explorer" on Windows). A folder the server cannot reach
shows "Folder not found" with Locate, which picks a folder and calls
`projects.relocate`. A server that refuses, such as a production server, shows
"Could not locate the folder" with its reason. A project without a folder says
so. A cloud folder has no path and shows nothing.

Above the canvas, [`DocumentFileNotice`](qml/DocumentFileNotice.qml) shows the
project lock banner and the shared `DocumentFileBanner` for the open workflow's
file in its project folder: "This file has an error" with the
error, or "File missing" with Restore, which calls
`projects.restoreDocumentFile`. It takes no space while the file is fine.

A selected Library asset whose file is missing (`offline`) shows "Missing" with
Relink, which picks a file and calls `assets.relinkExternal` with its path. The
tiles of the shared `NodeTool.Media` grid draw no badge for it yet.

A project folder's workflow file, `Workflows/<name>.workflow.json`, keeps its
`format`, `version` and `id` and its body when the editor saves it, and gets no
`name` field. The tab shows the file name, and the tab and header offer no
rename, because renaming it would move the file. Every other file keeps the
editor's own format.

## Interaction

Search the Nodes panel or pick a namespace, then click a result or drag it onto
the canvas to add it with metadata defaults. Drag placement follows canvas zoom
and pan. More → Auto layout arranges the graph. More → Layout selection arranges
selected nodes. Both use current card dimensions, fit the result, and undo in one
step. Unsupported documents remain read-only.

Select nodes to show Run selected and Enable/Disable selected in the toolbar.
These actions also appear in More, including on compact canvases. Run selected
submits those nodes and the upstream dependencies that need execution. Live
constant/input values are inlined. Completed upstream generations can be reused,
with signatures and metadata TTLs checking computed values. Saved single pins
and ordered multi-generation selections are honored. A missing generation
blocks an unselected generator, while explicitly selecting it authorizes a new
run. Reusing a generation from an edited generator shows a status notice.
Downstream and unrelated nodes are excluded. Opening a saved server workflow
hydrates its durable generations. The inspector
History tab previews text and media, pins a value or returns to latest, and adds
ordered replay items. Pin/replay edits undo in one step. Missing or deleted pins
remain visible with a recovery message and block reuse. History refresh itself
does not edit the workflow.
Disabled nodes
retain their properties and connections in the document, but are omitted with
attached edges from submitted execution graphs. Enable/disable is one undo step.

More → Instant Update reruns a node and its downstream nodes after each property
edit. Card body controls preview without it when the in-process runner can run
the edited node. A card slider drag reruns each draft value and commits one undo
step on release. A rerun reuses the latest generation of every upstream node, so
in `[image] → [transform a] → [transform b]` an edit of transform b runs only
transform b. A node the runner does not support ends the preview, and the nodes
before it still run. The queue overlay, the Run buttons, the inspector run
controls and each card's running ring show a change only after it holds for
300 ms. A preview run leaves the inspector message as it is, except when it
fails. Cards keep their last result and image until the next run replaces them.

Click a card's text, multiline, numeric, boolean, or choice field to edit it.
A shared-primitives Quick overlay follows the field through canvas zoom, pan,
and resize. Enter commits single-line text and numbers. Ctrl+Enter commits
multiline text. Expand and Collapse keep the draft. Escape cancels it, and
canvas shortcuts stay inactive while typing. Each commit creates one undo step.
Connected inputs and handle-only fields have no inline editor. Clicking back
onto the canvas commits a valid draft before selecting another node. Workflow,
server, and programmatic selection changes invalidate drafts and queued writes.

Select a node to open the inspector's Params, I/O, and Help tabs for the full
metadata-driven property controls. Titles, help, constraints, nullable values, and defaults come
from the property descriptors. Ordinary strings use multiline editing unless metadata requests a single line.
Single-line fields also offer multiline editing. Escape cancels the draft. Each committed field
edit creates one undo step and is bound to its original node. Connected inputs are disabled with an explanation.
Lists, dictionaries, records, and JSON have validated editors where their entry
types are supported. Image/audio/video and generic asset properties offer authenticated library
search, pagination, file upload/drop, progress, cancel/retry, and previews through
the shared media resolver. Selection stores canonical `asset://` references with
full asset IDs. Media lists append, remove, and reorder references while retaining
unknown metadata. File-picker/drop batches append once after all uploads succeed.
A failed batch leaves property references unchanged, and successful uploads remain
in the library. Metadata-declared static append lists stay editable while
connected. Other connected fields remain locked. Model properties open the shared model picker with search, provider
groups, favorites, recents, provider restrictions, node task filters, provider
setup rows, recommended downloads, Ollama pulls, and download progress over
`/ws/download`. `ModelPickerController::setHost` takes the account from the
host and fills workflow model defaults. `nodetool_model_picker_host` in
[native/model-picker](../model-picker/README.md) owns the catalogs, sends their
tRPC calls through the host's `EditorRpc` and opens `/ws/download` on
`nodetool::net::WebSocket`. Language, embedding, image, video, TTS, ASR, music,
audio-to-audio, rerank, `llama_model`, `model_3d_model`, `hf.*`, and `tjs.*`
fields are selectable. Other model types remain preserved without a selector. Workflow single/list fields offer authorized selection,
loaded-page search, pagination, missing-target checks, and list ordering/removal.
Collection fields select the caller's visible collection names. Existing wrapper
metadata survives selection, undo, and reopen. In the I/O
tab, metadata-enabled dynamic ports can be added, renamed, and deleted. Renaming
updates connected handles. Deleting a connected port also deletes its connections
in the same undo step. Drag named ports to connect matching known
types. Drop a new wire on the canvas or a group backdrop, or click its starting
handle, to search compatible nodes. Arrow keys and Enter choose a node/port,
and Escape cancels. Multiple compatible ports remain explicit choices. Creation
uses metadata defaults and one undoable add-node/add-edge batch. Output starts
place the receiver to the right and align its input with the drop anchor. Input
starts place the producer to the left. Native card geometry and vertical
clearance keep new cards near that anchor. Creation over a group keeps the new
node at the root level. Account, document, metadata, and read-only changes
invalidate the picker. Reconnecting existing edges does not open this creation
picker. Dropping onto an existing card body connects its single compatible port
or opens a port chooser. Scalar inputs replace their previous wire. Typed list
inputs keep existing contributors. Nodes supporting dynamic outputs create an
output first. Dynamic inputs are added when no compatible input exists, except
on schema-only providers. Slot changes, inferred types, exposed handles and the
wire undo together. Invalid cycles leave the graph unchanged.

Unknown nodes retain their JSON and incident named ports. Unsupported
semantics open read-only with the document module's reason in the inspector.

Drag nodes or rubber-band a selection. A pointer gesture commits one document
transaction. Undo and Redo use the document stack. Delete includes selected
connections. Copy, Paste, and Duplicate use document fragments and remap IDs.

On macOS a two-finger swipe pans, a pinch, Cmd scroll, or physical mouse wheel zooms, and
a left drag box-selects, with no setting. On other platforms More → Canvas navigation selects
Mouse, the default, where the wheel zooms and a left drag pans, or Trackpad, which follows
the macOS scheme. A pinch, the corner readout, and a middle-button drag always work. Fit shows every
node above the floating toolbar, up to 100%, and refits when panels open or close
until you pan, zoom, or move a node. After that, selecting a node keeps the zoom
and scrolls the node into the free canvas area. The More menu of the toolbar and the header holds the
document's settings and views: Instant Update, Save, version history, sharing,
metadata, server sync, canvas uploads and the command menu. Below 1000 logical pixels, the inspector replaces the catalog until it
closes or the window widens. Canvas shortcuts
include Ctrl/Cmd+C/V/Z, platform Redo, Delete, F, Space for Add node, Ctrl+D,
and Ctrl/Cmd+O/S. These accelerators only intercept canvas events, leaving Quick
text fields' editing shortcuts intact. Escape cancels a canvas gesture.
Reconnect restores the transport and reconciles existing run IDs without
resubmitting jobs. Run and Stop delegate to the server. Output opens a resizable bottom panel, initially
collapsed, and appears when a run starts or a session error occurs. Select a run
to inspect text, JSON, node status, and logs. The rail and status bar toggle this panel. Clear history removes completed runs and clears output entries from active runs.
New output continues to appear, and Stop and Reconnect still track active jobs. Typed image, video, and audio outputs resolve through the authenticated session into a private bounded cache. Images preserve their aspect ratio. Video and audio use Qt Multimedia with play, pause, seek, timestamps, volume, and mute. A `QVideoSink` feeds an aspect-preserving painted Quick surface so decoded video also appears in the software scenegraph. Playback starts only after an explicit action. Changing history or server configuration stops playback. Loading and failures appear beside a Retry action. Live node cards show status, progress, streamed text, results, errors, and image previews without changing the workflow or undo history. The rail's theme button switches presentation without changing data.

## Headless use

```sh
QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software \
  /tmp/node-editor-build/nodetool-node-editor \
  --open workflow.json --metadata metadata.json --replay commands.json \
  --dump result.json --screenshot editor.png \
  --select FULL_NODE_ID --theme light
```

`metadata.json` is the node metadata array. `commands.json` is an array of
`WorkflowDocument` commands, with `{"op":"undo"}` and `{"op":"redo"}` also
accepted. Replay exits nonzero on a rejected command. The dump uses canonical
JSON. `--save` exports a workflow and checks write completion. Screenshot mode
waits for initial layout and uses the software Quick renderer. `--select` selects
a node before capture, and `--theme` takes `dark` or `light`.

## Acceptance gaps

Presentation parity is measured per component, not claimed for the whole app. The
[comparison guide](../../docs/native-node-editor-visual-comparison.md#known-deviations)
lists the differences that remain. This is an initial editor, not full web parity. Live execution and branch
overlays, grouped history thumbnails and the single-view history pager remain
deferred. Existing unsupported data is preserved by the document module. The
inspector provides scalar, structured, table, color, image-size, code,
media-parameter, path/file, tool-list, resource/document, 3D-asset,
image/audio/video asset, and model editors. Media recording, crop/trim,
internal library drag payloads, connected upstream-list previews, and legacy
nested-list flattening remain unavailable. In-card editing currently covers
scalar properties. Model, media, workflow, collection, list, dictionary,
record, and JSON controls remain in the inspector. See the
[parity checklist](docs/parity.md) for supported authoring, browsing, runtime,
and media behavior.

Offscreen tests cover QML panel creation, metadata defaults, typed connection
commands, document history, file round trips, and pointer movement as one undo
entry. They do not establish real-platform IME, accessibility, mixed-renderer
input, installed-app behavior, high-DPI behavior, or large-graph frame latency.
Those require separate acceptance.
[CompatibleNodePickerTest](tests/graph/CompatibleNodePickerTest.cpp) checks
filtering, defaults, port choice, placement, undo, and stale popup callbacks.
[CompatiblePickerHostTest](tests/ui/CompatiblePickerHostTest.cpp) drives actual
EditorWindow wire drags and top-level popup clicks, including toolbar stacking
and wheel/padding isolation. Run them with `ctest --test-dir <build> -R
'node_editor_compatible_picker(_host)?$' --output-on-failure`.
`NODETOOL_COMPATIBLE_CAPTURE=/path/prefix` captures that EditorWindow fixture in
both themes. [BodyConnectionTest](tests/graph/BodyConnectionTest.cpp) and
[BodyDropHostTest](tests/ui/BodyDropHostTest.cpp) cover existing-card body matching,
dynamic slots, scalar replacement/list fan-in, rollback and stale active-drag
scope changes. Run them with `ctest --test-dir <build> -R
'node_editor_body_(connection|drop_host)$' --output-on-failure`.
[CatalogTest](tests/ui/CatalogTest.cpp) drives catalog search, keys, the
provider chip and pointer placement. Run it with `ctest --test-dir <build> -R
'node_editor_catalog$' --output-on-failure`. `NODETOOL_CATALOG_CAPTURE_DIR`
writes its captures in both themes.
[NodeMenuComponentTest](tests/ui/NodeMenuComponentTest.cpp) loads `NodeMenu.qml`
with a fixture catalog and no `EditorWindow`, so it links no graph runner or media. Run it with `ctest --test-dir <build> -R
'node_editor_node_menu_component$' --output-on-failure`.
[InspectorComponentTest](tests/ui/InspectorComponentTest.cpp) loads
`Inspector.qml` with a fixture inspector and no `EditorWindow`, commits a field,
blocks a read-only edit and sends the run and close requests. Run it with
`ctest --test-dir <build> -R 'node_editor_inspector_component$'
--output-on-failure`.
[TabBarComponentTest](tests/ui/TabBarComponentTest.cpp) loads `TabBar.qml`,
`CanvasTabStrip.qml` and `NotificationsPanel.qml` with fixture tabs and
notifications and no `EditorWindow`. It activates, closes, renames and drops
tabs, opens the notifications and copies one. Run it with `ctest --test-dir
<build> -R 'node_editor_tab_bar_component$' --output-on-failure`.
[HeaderRowComponentTest](tests/ui/HeaderRowComponentTest.cpp) loads
`HeaderRow.qml`, `Rail.qml` and `StatusBar.qml` with fixture interfaces and no
`EditorWindow`.
Run it with `ctest --test-dir <build> -R 'node_editor_header_row_component$'
--output-on-failure`.
Complete successful-reconnect acceptance, inferred Code ports, dedicated canvas
add-variable targets, full Agent-control presentation, value/code convenience
actions remain outside these subsets.
[NodeCreation](src/graph/NodeCreation.h) shares metadata defaults, property
overrides, unique input names, rich-preview and per-type creation sizes, optional
model pins, and palette Concat starters across creation entry points. The
output-side picker also applies receiving-name and metadata-style rules.
[NodeCreationTest](tests/graph/NodeCreationTest.cpp) checks this policy and
canonical undo. Run `ctest --test-dir <build> -R 'node_editor_creation$'
--output-on-failure`. User-script/snippet materialization, the virtual AI code
entry, and native model-preference persistence remain open.
[InlinePropertyTest](tests/graph/InlinePropertyTest.cpp) drives real card mouse
activation and Quick typing, popup choice navigation, expansion, range
validation, shortcut isolation, and viewport alignment. Its optional
`NODETOOL_INLINE_CAPTURE=/path/prefix` writes dark/light fixture screenshots.
[InlineHostTest](tests/ui/InlineHostTest.cpp) checks actual EditorWindow click,
commit, undo, and credential-change rejection. Fixture captures do not establish
EditorWindow visual parity. Run both with `ctest --test-dir <build> -R
'node_editor_inline_(property|host)' --output-on-failure`.
A separate synthetic test projects 1,000 nodes
and 2,000 edges and checks their adjacency, without measuring input-to-paint
latency. No performance target is claimed.

### Quick canvas

[QuickCanvas](src/ui/QuickCanvas.h) hosts a
[GraphCanvas](src/canvas/GraphCanvas.h) in a `QQuickWidget`. Card, wire and foreground painters
fill raster tiles up to 512 device pixels per side. The software scene graph
composites visible tiles in bounded regions. On RHI each tile gets its own
texture. A grid index answers hit tests and culling. Settled tiles use the
exact device scale and land on whole device pixels. The 64 MiB retention
limit applies to offscreen tiles, including foreground tiles. Polish paints
visible tiles first regardless of that limit, keeps queued edits in order
across frames and keeps the old tiles visible until a replacement grid is ready.
A running card repaints only its ring and status text, and a model reset keeps
the cards on screen. Offscreen tests and software-fallback runs use the
software backend; interactive launches use Qt's default RHI backend (see
[Composition](#composition)). Each live card editor or media
player follows its card through a [CardOverlay](src/canvas/CardOverlay.h).
Software draws individual tiles while a card overlay is visible so Quick
can interleave cards and their controls. The toolbar, picker, mini-map,
queue, chat, node information and pricing use the canvas overlay layer.
`node_editor_quick_canvas` tests hit testing, gestures, culling and raster
publication. The `node_editor_quick_canvas_dpr*` registrations exercise title
and grid pixels at fractional display scales. The DPR 2 gate also checks
large-raster timing, wide foreground labels and long wires.
Configure `tests/lineage` as a standalone CMake source to build and run
`node_editor_lineage` against the shared editor core.

`node_editor_large_graph` times input handling, canvas polish, software
scene graph sync and render, and the widget blit. It excludes the wait for
the frame timer. Run it serially with
`ctest --test-dir <build> -R '^node_editor_large_graph$' -V -j 1`.

| Measure | Quick canvas software gate |
|---|---|
| Card drag, 72 cards, per move | 16 ms limit, with a 4 ms mean limit |
| Warm pan at zoom 1 | Under 2 ms, zero card and wire rasters |
| Cold pan at fit zoom | Under 2 ms for input and polish |
| Warm pan at fit zoom | Under 16 ms per step and under 2 ms for input and polish, zero card and wire rasters |
| Zoom settle, slowest raster pass | At most 4 ms a frame |

The cold pan jumps to an evicted view. The warm pan lets background polish
prefetch the route before timing it.

AddressSanitizer CTest runs use the Qt and driver leak suppressions in
[`cmake/sanitizers/lsan.supp`](cmake/sanitizers/lsan.supp). Screenshot and
multimedia tests request full allocation stacks for the Qt pixmap reader and
the FFmpeg plugin caller.

### Composition

[CompositionTest](tests/ui/CompositionTest.cpp) compares a scene capture
(`QWidget::grab()`) with a screen capture (`QScreen::grabWindow()`) through
[`CanvasCapture`](src/ui/CanvasCapture.h). It covers a decoded media preview
under a stacked card, under the chat window and under the inline note editor,
and the translucent header controls of a group. `node_editor_composition`
runs it on the software backend. On Linux, configure the build with
`-DNODETOOL_NODE_EDITOR_RHI_TESTS=ON` to add the OpenGL and Vulkan cases and
the GPU startup and fallback checks. They require Xvfb, xauth, and working
OpenGL and Vulkan drivers. Build `node_editor_composition_tests` and
`nodetool-node-editor`, then run the checks with
`ctest --test-dir <build> -L render --output-on-failure`.

The desktop editor uses Qt's default graphics API. Set
`QT_QUICK_BACKEND=software` to use software rendering explicitly, or
`QSG_RHI_BACKEND` to select another Qt graphics API. If the graphics API
cannot initialize, the editor retries once with software rendering.

## Live backend verification

The separate live test creates a workflow on the supplied backend, edits and
reopens it, checks a stale-save conflict, and runs `nodetool.text.Concat`. Use a
disposable backend because the workflow remains stored after the test.

```sh
cmake -S native/node-editor/tests/live -B /tmp/node-editor-live \
  -DCMAKE_PREFIX_PATH=/path/to/Qt/6.12/gcc_64
cmake --build /tmp/node-editor-live --parallel 2
NODETOOL_LIVE_URL=http://127.0.0.1:7777 \
  ctest --test-dir /tmp/node-editor-live --output-on-failure
```

An authenticated backend also needs `NODETOOL_TOKEN`. Missing backend
configuration fails the test. This test exercises the native server session.
Host-level identity and local-path behavior are covered by the UI tests.

## Compare presentation with the web editor

The [visual comparison tool](../../docs/native-node-editor-visual-comparison.md)
captures matching production controls and graph elements in both themes. Its
report compares colors, borders, typography, and spacing and links each case
to its owning source. Differences are diagnostic until explicitly checked.

Offscreen UI tests cover the node card geometry, wire and grid painting, shell
panel state, shared theme changes, catalog filtering, and the narrow layout.

## Property picker verification

[AssetPickerTest](tests/models/AssetPickerTest.cpp) checks authenticated library
search, pagination, streaming multipart upload, failure/cancellation,
QML dispatch, connected/read-only controls, stale node/server isolation,
canonical full-ID references, undo, and reopen.
[ModelPickerTest](tests/models/ModelPickerTest.cpp) checks authenticated catalog
queries, provider and task filters, typed values per model family, cancellation, undo, and reopen.

Run `ctest --test-dir <build> -R 'node_editor_(models|asset_picker)'
--output-on-failure` after building the native host. The fixtures run without
npm or live providers. They do not establish platform file-dialog acceptance,
cross-window desktop drops, or live-provider availability.

[ResourcePickerTest](tests/models/ResourcePickerTest.cpp) checks workflow
single/list selection and collection names against deterministic authenticated
HTTP fixtures. It covers workflow pagination and missing targets, ordered list
changes, preserved wrapper metadata, empty/error responses, cancellation, undo,
and reopen. Run `ctest --test-dir <build> -R node_editor_resource_picker
--output-on-failure`. [RemainingPropertyTest](tests/ui/RemainingPropertyTest.cpp)
(`node_editor_remaining_property`) covers document assets, font/folder/entity
selectors, file and folder paths, tool lists, and media parameters.
[DocumentPropertyTest](tests/ui/DocumentPropertyTest.cpp)
(`node_editor_document_property`) covers document references (`sketch`,
`timeline`, `script`, `storyboard`, `application`, `jsscript`) and 3D model
properties.

[PropertyPickerHostTest](tests/models/PropertyPickerHostTest.cpp) renders populated
media-list and generic-asset inspectors in dark/light and wide/narrow layouts.
Set `NODETOOL_PROPERTY_CAPTURE_DIR` and run
`node_editor_property_picker_host_tests` to save its captures. Focused picker
tests also check ordered batch upload, failure without reference changes,
metadata-preserving list operations, generic file MIME handling, and cancellation
after replacing a workflow with the same node IDs.

[PresentationPropertyTest](tests/models/PresentationPropertyTest.cpp) verifies
color and image-size values, custom controls, canceled/invalid drafts, metadata
defaults, connected descriptors, undo, and reopen. It also checks the mirrored
preset data against the web source. The host property test exercises real keyboard commits and dark/light
wide/narrow captures. The web color modal's saved swatches/history,
harmony/contrast tools, eyedropper, and gradients remain unavailable.

Inspector field delegates persist across value updates. Their identity and
workflow/credential epochs cancel stale drafts and queued commands when the
scope changes, including when conditional fields replace a same-kind slot.
Image-size ratio lock survives ordinary dimension commits.
