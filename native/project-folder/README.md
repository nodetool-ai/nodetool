# NodeTool.ProjectFolder (`native/project-folder`)

`NodeTool.ProjectFolder` shows the folder of the open project and the state of the open document's file in it. `ProjectFolderNotice` shows the folder's path with a file manager button, "Folder not found" with Locate, or "No project folder". `DocumentFileBanner` shows "This file has an error" or "File missing" with Restore. [`native/node-editor`](../node-editor/README.md) and [`native/timeline`](../timeline/README.md) both show them.

The QML takes plain properties and emits signals, so any folder model can back it. The node editor binds `ProjectFolder` from this package. The timeline binds its own `ProjectFolderState`. The package owns no network access.

## Targets

[CMakeLists.txt](CMakeLists.txt) is a subproject for `add_subdirectory`. It declares no `project()` and adds `../ui_primitives` when `nodetool_ui_primitives` is not defined.

| Target | Kind | Contents |
|---|---|---|
| `nodetool_project_folder` | `STATIC` library and QML module `NodeTool.ProjectFolder` | [qml/ProjectFolderNotice.qml](qml/ProjectFolderNotice.qml), [qml/DocumentFileBanner.qml](qml/DocumentFileBanner.qml). Links only `nodetool_ui_primitives` and Qt Core, Gui, Qml, Quick and QuickControls2 |
| `nodetool_project_folderplugin` | Static QML plugin | Import it with `Q_IMPORT_QML_PLUGIN(NodeTool_ProjectFolderPlugin)` |
| `nodetool_project_folder_host` | `STATIC` library, `EXCLUDE_FROM_ALL` | [src/ProjectFolder.h](src/ProjectFolder.h). Links `nodetool_rows`, `nodetool_qt_bridge` and `nodetool_account_qt`, which the host adds first |
| `project-folder-tests` | Test executable (`BUILD_TESTING`) | [tests/tst_project_folder.cpp](tests/tst_project_folder.cpp): both components over plain properties |
| `project-folder-rows-tests` | Test executable, when `nodetool_rows_fake` is a target | [tests/tst_project_folder_rows.cpp](tests/tst_project_folder_rows.cpp): `ProjectFolder` over the scripted row backend and an injected call |

The node editor adds the directory after its row and Qt bridge targets. The timeline links `nodetool_project_folder` only.

## Interface

`ProjectFolderNotice.qml` takes `folderState` (empty while unknown, `none`, `missing` or `ok`), `folderPath`, `projectName`, `revealable`, `revealLabel`, `locateError` and `busy`. `showRevealButton` and `showNoFolder` hide the file manager button and the "No project folder" banner. It emits `revealRequested()` and `locateRequested(url folder)`. The read-only `shown` says whether it has anything to show.

`DocumentFileBanner.qml` takes `fileState` (empty, `ok`, `invalid` or `missing`), `filePath`, `fileError`, `restoreError` and `busy`, and emits `restoreRequested()`. It is invisible while `shown` is false.

`nodetool::project_folder::ProjectFolder` is a `QObject` for the tab's project. Only the newest `projects.documents` reply applies, so a quick switch from A to B and back to A cannot show an old reply for A. Contracts: `projects.list`, `projects.documents`, `projects.relocate` and `projects.restoreDocumentFile` in `packages/websocket/src/trpc/routers/projects.ts`.

| Call | Purpose |
|---|---|
| `setRows(rows, call, userId)` | Reads the project list through `Rows::listPage(Project)`. The other three procedures go to `call`, which completes with the tRPC `result.data`. `userId` names the account whose Personal project an empty project key selects. Null rows leave the folder unknown |
| `setProject(key)`, `setDocument(workflowId)` | The tab's project, empty for Personal, and the open workflow |
| `refresh()`, `reveal()`, `locate(url)`, `restoreFile()` | Reads again, opens the file manager, relocates the folder, writes the missing file again |
| `documentFileChanged(resource)` | A `documentfile` push. Reads the file state again when it names the open workflow |
| `setLocks(locks)`, `lock()` | The project lock `.nodetool/open.lock` of a folder on this computer |

The node editor binds it with `setProjectFolderHost` ([src/server/ProjectFolder.h](../node-editor/src/server/ProjectFolder.h)): rows from `EditorHost::rows()`, calls through `EditorRpc`.

## Ownership and threading

| Object | Owner | Thread | Destruction |
|---|---|---|---|
| `ProjectFolder` | The host, by value (one per editor window) | UI thread only | With its owner. In-flight tasks drop first, then the receiver, so no completion runs after |
| `ProjectLockState` | `ProjectFolder`, by value | UI thread | With `ProjectFolder` |
| `Rows` | Shared with the host by `std::shared_ptr` | Its own lane | When the last owner releases it |
| QML components | The QML engine | UI thread | With their parent item |

A completion holds a `QPointer` to the model and the epoch of its request. A project change, a rows change or the model's destruction drops it.

## Tests

```bash
ctest --test-dir <build> -R '^project-folder' --output-on-failure
```

The node editor keeps `node_editor_workflow_browser_component` as the wire test against a local HTTP server. The timeline's `tst_assetbrowser` and `tst_projectfiles` cover its bindings.
