# Node editor panels as native packages

Which panels of `native/node-editor` should become reusable packages under
`native/`, and which should stay in the editor. Read from the code on
2026-12-05, branch `feat/host-native`. Steps A0 to A8 refer to
[node-editor-migration.md](node-editor-migration.md).

## 1. Findings

| Code | Finding | Evidence |
|---|---|---|
| F1 | No QML file reads the editor window. Each panel takes interface objects as required properties | `native/node-editor/README.md` "Presentation", `docs/component-interfaces.md` |
| F2 | The interface objects live in `node_editor_interfaces`, which links `node_editor_schema`, `node_editor_output_values`, `nodetool_media`, `nodetool_account_qt` and `Qt6::Network`, not `node_editor_core` | `native/node-editor/CMakeLists.txt:36-73` |
| F3 | Transport is the main coupling. Each server-backed controller owns a `QNetworkAccessManager` and a `configure(QUrl, QString, QString)` slot | `grep QNetwork src/` |
| F4 | Only three panel controllers name editor document types: `WorkflowVersions` (`WorkflowSession`, `WorkflowDocument`), `ModelPickerController` (`WorkflowDocument`) and `DynamicPortsController` (`WorkflowDocument`) | headers under `src/server`, `src/properties` |
| F5 | `WorkerFleet` already has an injected transport, `setTransport()`, and a component test that links only `node_editor_interfaces` and `node_editor_qml` | `src/interfaces/WorkerFleet.h:49-56`, `CMakeLists.txt:155` |
| F6 | The media views register under their own URI, `NodeTool.NodeEditor.Media`, by hand | `src/media/VideoFrameView.cpp:93-101` |
| F7 | The timeline duplicates three editor panels: `ProjectFolderState` and `ProjectFolder`; `ProjectFolderNotice.qml` and `DocumentFileBanner.qml` (same names, diverged bodies); `ActivityController` and `GenerationActivity` plus `AccountJobs` (both read `jobs.list` and `generations.list`) | `native/timeline/src/server/projectfolder/`, `native/timeline/qml/assets/`, `native/timeline/src/activity/ActivityController.cpp:165-166` |
| F8 | The editor does not link `native/code-editor`. It has its own `CodeEditorSurface.qml` and `CodeHighlighter` (URI `NodeTool.Code`). Only `native/document-editor` uses `NodeTool.CodeEditor` | `grep nodetool_code_editor native/` |
| F9 | `LibraryPanel.qml` already draws with `NodeTool.Media` (`AssetGrid`, `AssetListModel`). Only its controller, `LibraryBrowser`, is editor-local. The timeline's `AssetBrowser` is the second implementation and depends on `TimelineModel` | `src/library/LibraryBrowser.h`, `native/timeline/src/assets/AssetBrowser.h` |

## 2. Package pattern

Follow `native/model-picker`, `native/files` and `native/media`:

- `native/<name>/CMakeLists.txt` with no `project()` and no `find_package`. It adds `../ui_primitives` when `nodetool_ui_primitives` is not defined.
- `qt_add_library(nodetool_<name> STATIC)` and `qt_add_qml_module(nodetool_<name> URI NodeTool.<Name>)`. The plugin target is `nodetool_<name>plugin`.
- `PUBLIC` links: `nodetool_ui_primitives` and Qt `Core`, `Qml`, `Quick`, `QuickControls2`. No `Qt6::Network`.
- The controller takes its transport by injection (`Catalog::setQuery`, `WorkerFleet::setTransport`), or it takes a foundation interface (`Rows`, `MediaStore`).
- Host wiring that needs foundations goes in a second target, as `nodetool_document_editor_host` and `nodetool_chat_host_backend` do.
- Tests in `tests/tst_<name>.cpp` behind `BUILD_TESTING`, with a fake in `tests/`. Register with `add_test`.
- A `README.md`, a rule in `native/ui_primitives/tools/check_dependencies.py` that forbids `NodeTool.NodeEditor` and `NodeTool.Timeline`, and an entry in `scripts/test-affected-native.mjs`.

## 3. Ranked table

"Net" is the transport the controller owns today. "Others" names apps that would use the panel.

| Code | Panel | QML | Controller | Editor-only types | Others | Net | Recommendation |
|---|---|---|---|---|---|---|---|
| P1 | GPU workers | `WorkersPanel`, `WorkerProfilesDialog`, `WorkerApiKeyCard` | `interfaces/WorkerFleet` (676 lines) | None | Timeline, host shell | tRPC `worker.*`, `settings.secrets.*`; replaceable through `setTransport` | Extract now |
| P2 | Run trace | `RunTracePanel`, `TraceSpanLane`, `TraceSpanPicker`, `TraceSpanDetails`, `TraceLogList`, `TraceLogDetails`, `TraceAttributeList` | `run/RunTraceController` (1,334 lines) | None. Takes `setWorkflow(id, name)` | Timeline, chat, host shell | tRPC `runs.get`, `list`, `logs`, `trace` | Extract at A6, in place of the `EditorRpc` move |
| P3 | Output and media views | `MediaPreview`, `MediaGallery`, `ImageViewer`, `ImageComparisonOutput`, `Model3DOutput`, `ChartOutput`, `DataframeOutput`, `TextOutput`, `ObjectOutput`, `DocumentOutput`, `SketchOutput`, `TimelineOutput`, `RichOutput` | `media/AudioWaveform`, `VideoFrameView`, `Model3DView`, `ChartView`, `MediaGalleryModel`, `LiveAudioVisualizer`, `PcmStream`, `MediaResolver`; `run/OutputValues` | `PcmStream` includes `NodeEditorSchema.h`. Five QML files read `OutputStyle`, `TypeIcons` or `EditorRoles` | Chat, document editor, timeline | `MediaResolver`: `assets.get`, `/api/assets`, `/api/files/local` | Extract after A2 |
| P4 | Asset library | `LibraryPanel` | `library/LibraryBrowser` (348 lines) | QML takes `PanelLayout`, `StatusModel`. `dragAsset` starts an editor drag | Timeline, chat, host shell | tRPC `assets.*`, `POST /api/assets` | Extract after A2 |
| P5 | Activity: generations and job queue | `GenerationsPanel`, `QueueOverlay`, `QueuePanel`, `JobOutputThumb` | `interfaces/GenerationActivity`, `GenerationRowsModel`, `server/AccountJobs`, part of `interfaces/RunState` | `GenerationActivity` includes `NodeEditorSchema.h`. `RunState` mixes the queue with run output and authored commands | Timeline (F7), host shell | `jobs.list`, `jobs.cancel`, `generations.list` (through `WorkflowSession`) | Extract after A5 |
| P6 | Project folder | `ProjectFolderNotice`, `DocumentFileBanner` | `server/ProjectFolder` (325 lines) | None. Uses `ProjectLockState` from `native/account` | Timeline (F7), document editor | tRPC `projects.list`, `documents`, `relocate`, `restoreDocumentFile` | Extract after A2 |
| P7 | Model picker transport | `ModelPropertyEditor` (stays) | `properties/ModelPickerController` (493 lines) | `fillWorkflowDefaults(WorkflowDocument*)` | Chat, timeline, storyboard | tRPC `models.*`, `QWebSocket` `/ws/download` | Extract the transport half after A5d |
| P8 | Code editor | `CodeEditorSurface`, `CodeEditorDialog`, `CodePropertyEditor`, `CodeSyntax` | `properties/CodeHighlighter`, `CodeInference`, `ui/CodeEditorDialog` | `CodeInference` reads the schema | Covered by `native/code-editor` | None | Do not extract. Adopt `NodeTool.CodeEditor` (F8) |
| P9 | Notifications | `NotificationsPanel` | `interfaces/Notifications` (51 lines) | None | Host shell | None | Keep until a host shell exists |
| P10 | Workflow browser | `WorkflowBrowser`, `WorkflowDetails` | `server/WorkflowBrowser` (694 lines) | Workflow rows, tags, graph preview | Host shell only | `GET /api/workflows`, `projects.list` | Keep. Moves to `Rows` in A2 |
| P11 | Examples | `ExamplesPanel` | `interfaces/ExampleGallery` | Schema, bundled workflow examples | Host shell only | `/api/workflows/examples` | Keep |
| P12 | Version history | `VersionHistoryPanel`, `VersionGraphPreview` | `server/WorkflowVersions` | `WorkflowSession`, `WorkflowDocument` | None | `workflows.versions.*` | Keep |
| P13 | Server sync | `ServerSyncPanel` | `WorkflowSession` | `WorkflowSession` passed as `var` | None | Through the session | Keep. A3 owns it |
| P14 | Setup and packs | `SetupPanel`, `SetupGuide`, `OptionalPacksSection`, `ComfyWorkflowDialog` | `server/SetupController`, `PackSetup`, `ComfyBackend`, `BundledServer` | Schema, workflow templates | Host shell (packs only) | `packs.*`, `settings.*`, `/api/comfy/*`, `QProcess` | Keep |
| P15 | Inspector and property editors | `Inspector`, `PropertyField`, 20 `*PropertyEditor` files, `DataTableEditor`, `ColumnsEditor`, `RecordTypeEditor`, `GenerationHistory` | `interfaces/NodeInspector`, `PropertyHost`, `properties/*Picker*`, `PropertyFields.h`, `run/GenerationHistory` | Node metadata, `ChildPorts`, `PartialRunPlanner` | None today | Pickers: `assets.*`, `workflows.*`, `collections.list`, `fonts.list` | Keep |
| P16 | Node catalog and menus | `Catalog`, `NodeMenu`, `CompatibleNodePicker`, `NodeInfoPanel`, `ProviderPriceChip`, `CommandMenu`, `FindPanel` | `interfaces/NodeCatalog`, `NodeInfo`, `PriceChip`, `graph/CatalogSearch` | Node metadata | None | None in the panels | Keep |
| P17 | Canvas chrome | `Toolbar`, `SelectionToolbar`, `AuthoredControls`, `MiniMap*`, `ViewportIndicator`, `TabBar`, `CanvasTabStrip`, `HeaderRow`, `Rail`, `StatusBar`, `Inline*`, `DynamicPort*`, `CompositorLayoutPanel`, `CanvasMedia`, `CardMediaPlayer`, `ContextMenuPanel`, `ActionPanel`, `CanvasDropPanel`, `ShortcutKeyboard` | `EditorCommands`, `Selection`, `Viewport`, `DocumentTabs`, `WorkflowHeader`, `PanelLayout`, `StatusModel` | Canvas and graph model | None | None | Keep |
| P18 | Run output | `RunOutput` | `run/RunOutputModel` (1,532 lines), `OutputCollectionModel`, `NodeRuntimeModel` | Node ids, run messages | None | None | Keep. Its renderers leave with P3 |
| P19 | Chat window and files dock | `EditorChat`, `ProjectFilesDock` | `interfaces/ChatWindow`, `ui/EditorChat*.cpp` | Canvas overlay, editor chat tools | Already `NodeTool.Chat` and `NodeTool.Files` | In the packages | Keep the thin hosts |

## 4. Extractions

### P1. `native/workers`

- Target `nodetool_workers`, URI `NodeTool.Workers`.
- Public interface: `nodetool::workers::WorkerFleet` (the current class) and `WorkersPanel.qml` with `required property WorkerFleet fleet`.
- Cut first: remove the `QNetworkAccessManager` member and the default tRPC transport. The host must call `setTransport`. Move the API key calls behind a second injected function, so A4 can point it at `Secrets::set` and `Secrets::check`.
- Tests: move `tests/ui/WorkersPanelTest.cpp` to `native/workers/tests/tst_workers.cpp`.
- Follow-up: `ComfyBackend` rents workers through the same `worker.*` calls. Make it use `WorkerFleet` in A6.

### P2. `native/run-trace`

- Target `nodetool_run_trace`, URI `NodeTool.RunTrace`.
- Public interface: `nodetool::runtrace::RunTraceController` with `setQuery(Query)`, `setWorkflow(id, name)`, `setActive(bool)`; `RunTracePanel.qml` with a typed `required property RunTraceController controller` (today it is `var`).
- Cut first: replace `configure` and the network manager with the injected query function. Do this as the A6 commit for this class, so the class moves once (decision D1).
- Tests: move `node_editor_run_trace_tests` and keep the wire test in the editor as a contract test (D9).

### P3. `native/output-views`

- Target `nodetool_output_views`, URI `NodeTool.OutputViews` (replaces `NodeTool.NodeEditor.Media`). `node_editor_output_values` moves in as its value library.
- Public interface: the QML output components, the registered items (`AudioWaveform`, `VideoFrameView`, `Model3DView`, `ChartView`, `ImageThumbnail`, `MediaGalleryModel`, `LiveAudioVisualizer`), and a `MediaSource` QObject interface with the calls the views use today: `resolve`, `release`, `suggestedFilename`, `saveResolved`, `saveToAssets`.
- Cut first: finish the `MediaResolver` move to `MediaStore` (A2, last, R7). Remove `NodeEditorSchema.h` from `PcmStream.h`. Move the `OutputStyle` and `TypeIcons` singletons into the package, or pass their values as properties. Replace manual `qmlRegisterType` with `QML_ELEMENT`.
- `CanvasMedia.qml` and `CardMediaPlayer.qml` stay in the editor and import the package.

### P4. Asset library in `native/media`

- New target `nodetool_media_library` beside `nodetool_media`, so `nodetool_media` stays free of foundations. URI stays `NodeTool.Media`, or `NodeTool.Media.Library` if the plugin split needs it.
- Public interface: `nodetool::media::AssetLibrary` (today `LibraryBrowser`) over `Rows` with an injected write function, and `LibraryPanel.qml`.
- Cut first: A2 moves reads to `Rows::listPage(Asset)`. Replace `PanelLayout` and `StatusModel` in the QML with plain properties and signals. Turn `dragAsset` into a signal the host handles.
- The timeline's `AssetBrowser` can then wrap `AssetLibrary` and keep only track drop and import.

### P5. `native/activity`

- Target `nodetool_activity`, URI `NodeTool.Activity`.
- Public interface: `GenerationActivity`, `GenerationRowsModel`, a new `JobQueue` object split out of `RunState`, `GenerationsPanel.qml`, `QueueOverlay.qml`.
- Cut first: A2 moves `AccountJobs` to `Rows::watch(Job)`, and A5 moves cancel to `Runs`. Split the queue members out of `RunState`. Replace the schema include in `GenerationActivity.h` with plain value structs.
- Then replace the timeline's `ActivityController` reads with the package.

### P6. `native/project-folder`

- Target `nodetool_project_folder`, URI `NodeTool.ProjectFolder`.
- Public interface: `ProjectFolder` with `setProject(id)`, `setDocument(kind, id)`, and the two QML components.
- Cut first: A2 moves the reads to `Rows::listPage(Project)`. `relocate` and `restoreDocumentFile` go through an injected mutation. Merge the timeline's QML variants into one before the move.

### P7. `nodetool_model_picker_host`

- A second target in `native/model-picker`, as `nodetool_chat_host_backend` is in `native/chat`.
- Public interface: a class that wires `nt::modelpicker::Catalog` queries, mutations and the download handler to an injected RPC function and a `nodetool::net::WebSocket`.
- Cut first: A5d. `fillWorkflowDefaults` stays in the editor.

## 5. Top 3 recommendations

1. **Extract P1 (workers) now.** It has no editor types, an injected transport and a standalone component test. Workers bill by the minute, so every app that starts a generation needs the same Stop control. It is also the cheapest way to prove the package pattern for an editor panel.
2. **Extract P2 (run trace) as its A6 step.** It is the largest self-contained panel. A6 already touches it. Moving it to an injected query function costs the same as moving it to `EditorRpc`, and the second option would need a later move.
3. **Extract P3 (output views) after A2.** Chat and the document editor both show images, audio, video, tables and 3D models. The views already have their own QML URI. The only hard dependency is `MediaResolver`, which A2 rewrites anyway.

Two cheap follow-ups: adopt `native/code-editor` in the editor (P8), and merge the two project folder implementations (P6).

## 6. Open questions

| # | Question |
|---|---|
| Q1 | Is a host shell planned that owns the rail, status bar, tab bar, notifications and a document browser? If yes, P9 and P10 become extractions and `Rail`, `StatusBar` and `TabBar` leave P17 |
| Q2 | Will chat and the document editor render run outputs with P3? This was assumed, not verified |
| Q3 | Should injected functions (P1, P2) or a shared RPC interface carry tRPC calls? `EditorRpc` lives in the editor and a package cannot link it. A shared `nodetool_rpc_qt` would remove one callback per package |
| Q4 | Does P4 go into `native/media` as a second target, or into a new `native/library`? `SHARED_PANELS_PLAN.md` put `AssetBrowser` in `NodeTool.Media`, but it is still in the timeline |
| Q5 | Does `QueueOverlay` (871 lines) fit the timeline's design, or does only the model part of P5 move? |
| Q6 | Does `native/code-editor` cover what `CodeEditorSurface` does (line numbers, inference hints, the dialog)? Not compared |
| Q7 | Should the schema-driven property form (P15) serve the timeline's generation parameters later? Not examined |
