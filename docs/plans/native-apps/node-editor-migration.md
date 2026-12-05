# Node editor on the native foundations

Implementation plan for moving `native/node-editor` off its private Qt
network clients and onto the shared foundation libraries: `nodetool_core`,
`nodetool_net`, `nodetool_server_session`, `nodetool_documents`,
`nodetool_rows`, `nodetool_media_store`, `nodetool_settings`,
`nodetool_secrets` and `nodetool_qt_bridge`. The timeline migration
([architecture-review.md](architecture-review.md), tasks T9 and T12) is the
template.

Read from the code on 2026-12-05, branch `feat/host-native`. Decisions D1 to
D10 are recommendations until Matthias confirms them. Section 9 lists what
this plan did not verify.

Out of scope: a typed `WorkflowDocument` (it keeps `QJsonObject`), any change
to canvas, panels or QML, the cloud account library (`native/account`), and
`QSettings` for window and panel state.

## 1. Current state

| Code | Finding | Evidence |
|---|---|---|
| F1 | The editor links no foundation library. It links `account`, `chat`, `model-picker`, `media`, `files`, `storyboard`, `script`, `media-player` and `graph-runner` | `native/node-editor/CMakeLists.txt` |
| F2 | 24 classes own Qt network clients: 27 files hold a `QNetworkAccessManager`, 34 files use `QNetworkReply` (154 uses). Two classes use `QWebSocket`: `WorkflowSession` (`/ws`) and `ModelPickerController` (`/ws/download`) | `grep` over `src/` |
| F3 | `Documents` has the `Workflow` kind on local and server backends. `Rows` has `Workflow`, `Asset`, `Job`, `Project` and `Setting`. `DocumentEvent` carries `ops` | `documents.h`, `rows.h` |
| F4 | No library exists for runs, generations, the node catalog, workers, ComfyUI, packs or asset writes | no `Runs` class under `native/` |
| F5 | Local runs work in process through `WorkflowSession` and `gr::GraphRunner`. Storage and the catalog need a server | `WorkflowSession.h:275`, README "Local runs" |
| F6 | 50 test files start Qt fake HTTP or WebSocket servers on loopback. `tests/ui/FakeRunServer.h` is the shared run fake | `grep QTcpServer\|QWebSocketServer tests/` |
| F7 | `native/files/src/ProjectFiles.h` holds a Qt network client. The timeline uses the module too | `grep` |
| F8 | `WorkflowSession` (1,982 lines) owns six jobs: connection and credentials, node catalog, workflow load and save, autosave and conflicts, runs on `/ws` and in process, and generation and pricing reads | `WorkflowSession.h` |
| F9 | Credentials reach every controller through one signal, `WorkflowSession::credentialsChanged(QUrl, QString, QString)`. 14 controllers connect a `configure` slot to it | `EditorWindow.cpp:251-677` |
| F10 | The server `Documents` backend saves a workflow with `workflows.update`. The editor autosaves with `workflows.autosave`, which takes `save_type`, `force` and version-retention inputs, and rate-limits at 30 s | `documents/src/server.cpp:606`, [documents README](../../../native/documents/README.md) |
| F11 | `rows/typed.h` has no workflow decoder. `nodetool_protocol` has generated workflow types | `typed.h`, `protocol/include/nodetool/protocol/generated/workflows_*.h` |
| F12 | `setProject` on the server `Documents` and `Rows` only sets a grant field. The editor sends `set_open_project` on `/ws` to get `workspacefile` and `documentfile` events. `native/chat` already sends that command over `nodetool_net` | `documents/src/server.cpp:496`, `chat/tests/ChatClientTests.cpp:313` |
| F13 | CI builds the editor in Release only, inside `native-graph-runner.yml`, and runs selected tests. No ASan or TSan job covers it | `.github/workflows/native-graph-runner.yml:407-451` |
| F14 | The timeline's `SessionRpc.h` (1,372 lines) is a blocking client with thread-interruption bridges. The editor's callers are asynchronous callbacks on the UI thread | `timeline/src/server/SessionRpc.h` outline |

## 2. Decisions

| Code | Decision | Reason |
|---|---|---|
| D1 | Move each caller once, directly to its final interface | A temporary transport layer would be migrated a second time |
| D2 | Extract the generic part of `TimelineHost` into `native/app-host` (`nodetool_app_host`): `openLocal`, `openRemote`, the writer lock, lazy secrets, shutdown order and `retireAsync`. `TimelineHost` keeps `createChangeClient` and the autosave paths | The open and shutdown logic is 1,073 lines. A second copy would drift |
| D3 | Workflows load, save, autosave and sync through `Documents`. `WorkflowMerge`, `WorkflowAutosave` and the conflict dialog stay | They hold editor rules, not transport |
| D4 | Build `native/runs` (`nodetool_runs`) with local, server and fake backends. This is M15 of [host-interface-native.md](host-interface-native.md) | The editor is the first consumer and the timeline needs it next |
| D5 | `WorkflowDocument` keeps `QJsonObject` | A typed document is a separate project |
| D6 | `QSettings` stays for window, tab and panel state | It is UI state |
| D7 | Calls with no domain interface go through one asynchronous helper, `EditorRpc`, over `ServerSession::callTrpc` and `Transport::send`. Do not reuse `SessionRpc.h` | F14. `EditorRpc` becomes the list of interfaces still to build |
| D8 | Replace the `credentialsChanged` fan-out with `hostChanged(std::shared_ptr<EditorHost>)`. A controller holds the host and cancels its `Task`s when the host changes | One seam replaces 14 copies of URL and token |
| D9 | Keep the wire-level tests as contract tests against loopback. Add fake-backed tests for each moved class | F6. The wire tests prove the new transport sends the same requests |
| D10 | `WorkflowSession` stays as a facade with its signals. Its jobs move into four members behind it | 14 controllers and the QML interfaces keep their connections |

## 3. Target structure

```text
EditorWindow
 └─ EditorHost            src/host/EditorHost.{h,cpp}     thread-safe, shared_ptr
     ├─ nodetool_app_host  openLocal / openRemote (D2)
     │   ├─ session()      nodetool::session::ServerSession (remote only)
     │   ├─ documents()    nodetool::documents::Documents
     │   ├─ rows()         nodetool::rows::Rows
     │   ├─ media()        nodetool::MediaStore
     │   ├─ settings()     nodetool::Settings
     │   └─ secrets()      nodetool::Secrets
     ├─ runs()             nodetool::runs::Runs (D4)
     └─ rpc()              EditorRpc (D7, remote only)

WorkflowSession (facade, UI thread, D10)
 ├─ WorkflowStore          load, save, autosave, conflicts   -> Documents
 ├─ RunController          submit, cancel, events            -> Runs
 ├─ CatalogSource          node metadata                     -> EditorRpc, guest snapshot
 └─ ActivityReads          generations, pricing, preflight   -> EditorRpc
```

Ownership and threads:

- `EditorHost` is created on a worker thread by `openLocal` or `openRemote`
  and held by `std::shared_ptr`. Sharing is required because controllers on
  the UI thread and lanes on worker threads hold it past a reconnect.
- Every controller is a UI-thread `QObject`. It owns one
  `nodetool::qt::Receiver` created on itself and one `nodetool::Task` per
  request. The `Task` members are declared after the receiver, so they are
  destroyed first.
- A completion captures a `QPointer` to the controller, never `this`.
- A replaced host is retired through `retireAsync`, off the UI thread.

## 4. Gaps in the foundations

Each gap is closed in the step named in the last column.

| Code | Gap | Work | Step |
|---|---|---|---|
| G1 | No shared host composition (D2) | New `native/app-host` from `TimelineHost.cpp`. `tst_app_host` covers local open, remote open, writer-lock contention and shutdown within the deadline | A1 |
| G2 | No workflow row decoder (F11) | Add `decodeWorkflow` and `decodeWorkflowPage` to `rows/typed.h` from the generated protocol types | A2 |
| G3 | Workflow autosave differs from `workflows.update` (F10) | Add an optional `SaveOptions` to `SaveRequest` (`saveType`, `force`, retention inputs). The server backend calls `workflows.autosave` when `saveType` is `autosave`. The local backend maps it in the `documents` module. Map the rate-limit reply to `Errc::Busy` with a retry-after value | A3 |
| G4 | No folder-watch scope on the change feed (F12) | Add `ResourceChangeFeed::setOpenProject(std::string)`. It sends `set_open_project` on connect and on each change. Port the frame builder from `native/chat` | A2 |
| G5 | No `Runs` (F4) | New `native/runs`, section 6 | A5 |
| G6 | No interface for versions, generations, catalog, workers, ComfyUI, packs, examples, pricing, asset writes | `EditorRpc` now. Each becomes a library in M14 to M16 | A6 |
| G7 | No sanitizer CI for the editor (F13) | Add ASan+UBSan and TSan jobs for the editor's non-render tests to `native-graph-runner.yml` | A0 |

## 5. Steps

Status on 2026-12-05, branch `feat/node-editor-foundations`:

| Step | Status |
|---|---|
| A0 | Done. `node_editor_io_guard` runs. The allowlist is empty since A8 |
| A1 | Done (A1a to A1d) |
| A2 | Done. The 12 classes read through the host |
| A3 | Done (A3a to A3f). `WorkflowStore` owns persistence |
| A4 | Done |
| A5 | Done (A5a to A5e) |
| A6 | Done |
| A7 | Done. `node_editor_host_local` and `node_editor_session_local` cover open, autosave, restart and the read-only second instance |
| A8 | Done. `credentialsChanged` became the argument-free `serverChanged`. No `configure(QUrl, QString, QString)` is left. `node_editor_core` and the executable link no Qt network module of their own. QtNetwork still loads through `Qt6::Qml`. TSan is not run, so the A8 TSan condition stays open |
| P1 | Done. The editor links `nodetool_workers` |
| P2 | Done with A6 |
| P3 | Done |
| P4 | Done |
| P5 | Done |
| P6 | Done |
| P7 | Done with A5d |
| P8 | Done. The editor links `native/code-editor` |

A2, A4 and A6 depend only on A1 and can run in parallel. A3 and A5 both cut
`WorkflowSession`, so A3 lands before A5. Each lettered sub-step is one commit
that builds and passes its tests.

### A0. Baseline and guard

1. Add `tests/check_editor_io.py`, modelled on
   `native/timeline/tests/check_host_readers.py`. It fails when a file under
   `src/` names `QNetworkAccessManager`, `QNetworkReply`, `QNetworkRequest`
   or `QWebSocket` and is not on the allowlist. The allowlist starts with the
   34 current files. It also fails when it inspected zero files, and when an
   allowlisted file no longer names a token, so the list only shrinks.
2. Register it as ctest `node_editor_io_guard`. Prove it fails by adding a
   `QNetworkAccessManager` to an unlisted file, then revert.
3. Record the baseline: the ctest pass list, the open time of the large-graph
   fixture (`node_editor_large_graph_tests`), and the time from Connect to the
   first workflow list.
4. Add the sanitizer jobs of G7. Record their current failures before any
   change, so later findings are attributable.

Done when: the guard runs in CI and both sanitizer jobs report.

### A1. Host and session

1. **A1a.** Create `native/app-host` (G1). Move the generic code out of
   `TimelineHost.cpp`. `TimelineHost` wraps `AppHost`. Add the library to
   `scripts/test-affected-native.mjs` and the CI component list.
   Done when: `tst_app_host` and the timeline's `tst_timeline_host` pass in
   Release, ASan+UBSan and TSan.
2. **A1b.** Add `src/host/EditorHost` and `src/host/EditorRpc`. `EditorRpc`
   has four calls, each returning `Op<QJsonValue>` or `Op<QByteArray>`:
   `query(procedure, input)`, `mutate(procedure, input)`,
   `rest(method, path, body)` and `upload(path, file, json)`. It parses tRPC
   errors into `nodetool::Error` and sends the editor's client header.
   Add `tests/host/EditorRpcTest.cpp` against a loopback server.
3. **A1c.** Link `nodetool_core`, `nodetool_net`, `nodetool_server_session`,
   `nodetool_qt_bridge` and `nodetool_app_host` into `node_editor_core`.
4. **A1d.** `WorkflowSession::connectToServer` opens an `EditorHost` on a
   worker thread and emits `hostChanged` (D8) beside `credentialsChanged`.
   Both signals exist until A8. The status bar's Connect, Reconnect and token
   entry do not change. `NODETOOL_TOKEN` and the account authorizer feed
   `SessionOptions::authorizer`.

Done when: the editor connects through `ServerSession`, a sign-out revokes
the session, and replacing the host does not block the UI thread.

### A2. Reads

Add G2 and G4 first. Then move one class per commit:

| Class | Lines | Today | Target |
|---|---|---|---|
| `server/WorkflowBrowser` | 694 | `GET /api/workflows`, `jobs.triggersRunning` | `Rows::listPage(Workflow)`, `Rows::watch`. Create, rename and delete go to `Documents::create`, `save`, `remove` |
| `library/LibraryBrowser` | 348 | `assets.list`, `assets.search` | `Rows::listPage(Asset)` with `rawQueryJson`. Writes (`assets.update`, `relinkExternal`, `POST /api/assets`) go to `EditorRpc` |
| `properties/AssetPickerController` | 166 | `assets.get`, `assets.search` | `Rows::get`, `Rows::listPage` |
| `properties/ResourcePickerController` | 255 | `assets.*`, `workflows.*`, `applications.list`, `collections.list`, `fonts.list`, `models.*` | `Rows` for assets and workflows. `EditorRpc` for the rest |
| `properties/DocumentPickerController` | 128 | tRPC document lists | `Rows::listPage(Script, Storyboard, ...)` |
| `server/ProjectFolder` | 325 | `projects.list`, `projects.documents` | `Rows::listPage(Project)`. `relocate` and `restoreDocumentFile` go to `EditorRpc` |
| `server/StoryDocumentSource` | 105 | `scripts.update`, `storyboards.update` | `Documents::save` |
| `ui/ChildSourceLoader` | 186 | `GET /api/workflows/:id`, `applications.get` | `Documents::load(Workflow)`. `EditorRpc` for applications |
| `run/PreviewSourceAssets` | 176 | `assets.list` | `Rows::listPage(Asset)` |
| `run/GenerationHistory` | 215 | `assets.list` | `Rows::listPage(Asset)` |
| `server/AccountJobs` | 280 | `jobs.list`, `jobs.cancel` | `Rows::listPage(Job)`, `Rows::watch(Job)`. Cancel goes to `Runs` in A5, `EditorRpc` until then |
| `media/MediaResolver` | 558 | `assets.get`, `/api/assets`, `/api/assets/packages/`, `/api/files/local` | `MediaStore::resolve` and `acquire` with `MediaRef::Kind` `Asset`, `File`, `Package`. `local-media://` stays in `LocalMediaStore` |

Rules for every class in the table:

- `configure(QUrl, QString, QString)` becomes `setHost(std::shared_ptr<EditorHost>)`.
- The stale-reply epochs stay. A `Task` reset on host or document change
  replaces the reply-abort code.
- List refreshes on `resource_change` become `Rows::watch` callbacks.
  `Resync` reloads the list.
- `MediaResolver` returns a lease-backed local path to QML. The lease lives
  as long as the item that shows the media.

Done when: the 12 classes leave the allowlist, each has a test on
`nodetool_rows_fake` or the fake media store, and its wire test passes
unchanged.

### A3. Workflow persistence

1. **A3a.** Close G3 in `native/documents`, with cases on the local, server
   and fake backends.
2. **A3b.** Add `src/server/WorkflowStore`. It takes the load, manual save,
   autosave submit, revision tracking and conflict state out of
   `WorkflowSession`. It calls `Documents::load`, `save` and `watch`.
3. **A3c.** `mutationId` is created once per payload and reused on retry, so
   a lost acknowledgement replays instead of raising a conflict.
4. **A3d.** `DocumentEvent` drives live sync. An event whose
   `writerInstance` equals `Documents::instanceId()` is an echo and is
   dropped. An event with `ops` goes to `WorkflowMerge`. An event without
   `ops` on a dirty document opens the conflict dialog. `Deleted` blocks
   writes. `Resync` refetches and compares, as the reconnect path does today.
5. **A3e.** The guard for unknown root graph fields stays in `WorkflowStore`
   until the server schema passes them through.
6. **A3f.** `checkpointBeforeRun` saves with `saveType: checkpoint` through
   the same path.

Done when: `WorkflowAutosaveTests`, `WorkflowSessionTests` (save cases),
`ServerSyncHostTest`, `ServerSyncPanelTest`, `AutosaveHostTest` and
`WorkflowMergeTest` pass. A new `WorkflowStoreTest` on `nodetool_documents_fake`
covers debounce, CAS advance, replay after a lost acknowledgement, rate limit,
echo drop, ops merge, conflict, deletion and a host switch during a save.

### A4. Settings and secrets

| Class | Lines | Today | Target |
|---|---|---|---|
| `server/SetupController` | 716 | `workflows.create`, `workflows.examples`, `workflows.list`, `QProcess` | `Documents::create`, `Rows`, `EditorRpc`. `QProcess` stays |
| `server/PackSetup` | 368 | `packs.listBuiltins`, `packs.setBuiltinEnabled`, `settings.secrets.list` | `Secrets::list`. Packs go to `EditorRpc` |
| `interfaces/WorkerFleet` (keys only) | 676 | `settings.secrets.upsert`, `settings.secrets.validate` | `Secrets::set`, `Secrets::check` |
| `server/ComfyBackend` (settings only) | 1,012 | `settings.list`, `settings.update` | `Settings::list`, `Settings::update` |

Tests use `nodetool::secrets::memoryItems()` and
`nodetool::settings::memoryStore()`. No test reads the keychain.

Done when: a key saved in the editor survives a restart in local mode with no
environment variable, and no secret value reaches QML or a log.

### A5. Runs

Build `native/runs` as in section 6, then:

1. **A5a.** `runs::local` takes `LocalRunRelay`, the guest bundle lookup,
   `runsLocally`, `assetsAreLocal`, `finishLocalRunJobs` and the exit
   sequence out of `WorkflowSession.cpp`.
2. **A5b.** `runs::server` takes `openSocket`, `send`, `receive`,
   `scheduleReconnect` and `ReconnectPolicy`. It uses
   `nodetool::net::WebSocket` and the editor's `MsgPack` codec, moved into the
   library. It sends `set_open_project` through G4.
3. **A5c.** Add `src/run/RunController`. It keeps the routing rule: a graph
   runs locally when the runner admits every node and the project is
   Personal, otherwise on the server. It keeps `TrackedRun` and
   `m_inProcessRuns`.
4. **A5d.** `ModelPickerController` moves `/ws/download` to
   `nodetool::net::WebSocket` and its tRPC calls to `EditorRpc`.
5. **A5e.** `tests/ui/FakeRunServer.h` stays as the wire fake. Add
   `runs::fake` for controller tests.

Done when: `LocalRunTests`, `WorkflowSessionTests` (run cases),
`RunReconnectTest`, `QueueUiTest`, `RunTraceTest` and `node_editor_local_run`
pass. Stop cancels a local and a server run within the T10 budget (20 ms to
return, shutdown within its deadline). `node_editor_exit_tests` still proves
the exit sequence.

### A6. Remaining server features

Mechanical moves to `EditorRpc`, one class per commit:

| Class | Lines | Calls |
|---|---|---|
| `server/WorkflowVersions` | 670 | `workflows.versions.*` |
| `run/RunTraceController` | 1,334 | `runs.get`, `runs.list`, `runs.logs`, `runs.trace` |
| `interfaces/WorkerFleet` | 676 | `worker.*` |
| `server/ComfyBackend` | 1,012 | `/api/comfy/*`, `worker.*` |
| `properties/ComfyWorkflowLoader` | 179 | `/api/comfy/resolve-workflow` |
| `interfaces/ExampleGallery` | 421 | `/api/workflows/examples` |
| `graph/CanvasDropController` | 702 | `/api/content/`, `projects.documentByFile`, uploads |
| `ui/EditorChatTools` | 1,145 | `/api/workflows`, `models.availableForKind` |
| `ui/EditorTabs` | 1,345 | `/api/workflows/:id`, `applications.get` |
| `WorkflowSession` (`ActivityReads`, `CatalogSource`) | n/a | `generations.list`, `/api/fal/pricing/estimate`, `/api/sdk/v1/preflight`, `/api/nodes/metadata` |
| `native/files` `ProjectFiles` | n/a | `workspace.listFiles`. Give it an injected fetch function, so the module stays free of `nodetool_net`. Update the timeline's caller in the same commit |

`EditorTabs` and `ChildSourceLoader` workflow loads use `Documents::load`
from A2 and A3, not `EditorRpc`.

Done when: the allowlist holds only `server/BundledServer.cpp`.

### A7. Local mode

1. **A7a.** `EditorHost::openLocal` through `AppHost`: the datastore, the
   `reads` and `documents` module bundles, `writer.lock`, local media roots
   and `keychainItems`. The module bundles are staged beside the executable,
   as `guest.js` is today.
2. **A7b.** Startup order: `--server` wins. Otherwise probe
   `http://localhost:7777`. A live server gives remote mode. No server gives
   local mode. `--offline` keeps its meaning: no storage at all.
3. **A7c.** A live local server holds the single writer role. The editor
   never opens SQLite for writes while one answers (architecture review T18).
   A writer-lock failure shows `formatWriterLockError` in the status bar.
4. **A7d.** `CatalogSource` reads node metadata from the guest's node type
   snapshot in `guest.assets/` when there is no server.
5. **A7e.** Panels with no local backend (workers, ComfyUI, packs, cloud
   account, generations) show their existing "Connect to a server" state.
   `EditorRpc` returns `Errc::Unsupported` in local mode.

Done when: with no server process, the editor lists workflows, opens one,
edits, autosaves, restarts with the edit present, and runs a graph the local
runner admits. A second editor instance on the same data folder reports the
writer lock and opens read-only.

### A8. Removal

1. Delete `credentialsChanged` and every `configure(QUrl, QString, QString)`.
2. Move the `/health` probe of `BundledServer` to `nodetool_net`.
3. Remove `Qt6::Network` and `Qt6::WebSockets` from `find_package` and every
   `target_link_libraries` in `native/node-editor/CMakeLists.txt`. Tests that
   run fake servers keep them as test-only links.
4. Empty the allowlist of `check_editor_io.py`.
5. Update `native/node-editor/README.md`, the
   [documents README](../../../native/documents/README.md),
   [native-architecture.md](../../native-architecture.md) (the per-app
   table), section 12.1 of [host-interface-native.md](host-interface-native.md)
   and the `node-editor` entry of `scripts/test-affected-native.mjs`.

Done when: `node_editor_core` links no Qt network module, and Release,
ASan+UBSan and TSan runs pass.

### Panel packages (P1 to P8)

Confirmed by Matthias on 2026-12-05. Details and interfaces are in
[node-editor-panel-packages.md](node-editor-panel-packages.md). Each package
follows its section 2 pattern. Its controller takes an injected transport or a
foundation interface. It never links `EditorRpc`.

| Code | Package | Lands | Replaces |
|---|---|---|---|
| P1 | `native/workers` | After A1, as its own step | The `WorkerFleet` key moves of A4 go into the package |
| P8 | Adopt `native/code-editor` | After A1 | The editor's `CodeEditorSurface` and `CodeHighlighter` |
| P3 | `native/output-views` | After A2 | `NodeTool.NodeEditor.Media` |
| P4 | `nodetool_media_library` in `native/media` | After A2 | The `LibraryBrowser` row of A2 moves into the package |
| P6 | `native/project-folder` | After A2 | The `ProjectFolder` row of A2, and the timeline copy |
| P5 | `native/activity` | After A5, and after the package is committed on `feat/host-native` | Adopt the package from `feat/host-native`. Do not create a second one. Add `GenerationActivity`, `AccountJobs` and the queue part of `RunState` to it |
| P7 | `nodetool_model_picker_host` | With A5d | The A5d move of `ModelPickerController` |
| P2 | `native/run-trace` | In A6 | The `RunTraceController` row of A6 |

## 6. `native/runs`

Qt-free, C++20, on `nodetool_core`. Targets: `nodetool_runs` (interface and
types), `nodetool_runs_local` (links `nodetool_graph_runner`),
`nodetool_runs_server` (links `nodetool_server_session`), `nodetool_runs_fake`.

```cpp
namespace nodetool::runs {

enum class RunMode : std::uint8_t { Full, Selected, Preview };

// Immutable value, safe to hand to another thread.
struct RunRequest {
    std::string workflowId;
    std::string projectId;             // empty: Personal
    Bytes graph;                       // workflow JSON
    Bytes params;                      // JSON object
    std::vector<std::string> nodeIds;  // Selected and Preview
    RunMode mode = RunMode::Full;
};

struct RunEvent {
    std::string jobId;
    Bytes message;                     // one run message as JSON
};

enum class LinkState : std::uint8_t { Ready, Connecting, Reconnecting, Down };

// Thread-safe. Callbacks arrive on the given Receiver.
class Runs {
public:
    virtual ~Runs() = default;
    virtual bool admits(const RunRequest& request) const = 0;
    virtual Op<std::string> start(RunRequest request) = 0;       // job id
    virtual Op<void> cancel(std::string jobId) = 0;
    virtual Op<void> updateNode(std::string jobId, std::string nodeId, Bytes properties) = 0;
    virtual Subscription watch(std::shared_ptr<Receiver> on,
                               std::function<void(const RunEvent&)> fn) = 0;
    virtual Subscription watchLink(std::shared_ptr<Receiver> on,
                                   std::function<void(LinkState, int attempt)> fn) = 0;
    virtual std::string_view backend() const noexcept = 0;
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
};

} // namespace nodetool::runs
```

- The server backend decodes MsgPack to JSON on its own lane, so the UI
  thread receives one format from both backends.
- The local backend owns the `gr::GraphRunner` by `std::shared_ptr`, because
  the runner's lanes hold it while a native job finishes. `shutdown` keeps
  the 2 s grace and reports `Timeout`, and the editor keeps its
  `std::quick_exit` path for that case.
- Image outputs of local runs stay with the embedder: the backend takes a
  sink callback for pixels, and the editor passes `LocalMediaStore`.
- `tst_runs` runs one contract suite on the three backends: start, events in
  order, cancel within 20 ms, `updateNode`, reconnect with a resumed job,
  and shutdown within the deadline.

## 7. Verification

After each sub-step:

```sh
npm run test:affected:native -- --build node-editor=<build-dir>
npm run lint:native -- --build <build-dir>
```

Run one build at a time. Run the ASan+UBSan and TSan builds at the end of
each step A1 to A8, on the tests that touch the moved classes. Every summary
states who owns each new object, which thread touches it and how it is
destroyed (native rule 16).

The live cases behind `NODETOOL_PARTIAL_LIVE_URL` run once at the end of A3
and A5 against a disposable backend.

## 8. Risks

| Code | Risk | Handling |
|---|---|---|
| R1 | Closed. `DocumentEvent` and `ResourceChangeEvent` both carry `ops` | None needed |
| R2 | The fake servers in 50 test files answer Qt's client. `libcurl` differs in keep-alive, redirects, `Expect: 100-continue` and the WebSocket upgrade | A1b proves `EditorRpc` against the existing fakes before any class moves. Fix the fake, not the client, when the fake is stricter than the real server |
| R3 | Completions move from `QNetworkReply` signals to `Receiver` posts. A missed epoch check applies a stale reply | Each moved class keeps its epoch test. TSan runs per step |
| R4 | A local server starts while the editor is in local mode | Out of scope until architecture review T19. A7c refuses to start in local mode only at startup, and the status bar offers Reconnect |
| R5 | D2 changes `TimelineHost` | A1a moves code without behavior change and lands alone, with the timeline suites as the gate |
| R6 | G3 changes the `Documents` interface used by the timeline | `SaveOptions` is optional with defaults that keep today's behavior |
| R7 | `MediaResolver` hands URLs to QML today. Lease-backed paths change image loading and cache behavior | Move it last in A2, with `MediaResolverTests`, `MediaUiTest` and `MediaCardsTest` as the gate |
| R8 | One `WorkflowSession` per window means one run socket per window plus one change-feed socket per `ServerSession` | Share one `EditorHost` between windows of the same server and account |
| R9 | No sanitizer baseline exists for the editor (F13). A0 can surface old findings | Record them in A0 and fix only those in files this plan moves |

## 9. Not verified

- Whether `Rows::listPage` supports every filter the editor sends for
  workflows and assets (search text, project, content type, paging). If not,
  `rawQueryJson` covers the server backend, and the local `reads` module
  needs the same filters.
- Answered in A7d: the guest's node type snapshot (`guest.assets/types.json`)
  holds every type in the bundle, including types the runner cannot admit
  (their flags list `requires`). It holds only the resolver's fields: type
  strings, the title, property descriptions and limits, and the flags. It has
  no property defaults, node descriptions or layout.
- Answered by lane L2 on 2026-12-05: the local `documents` module accepts the
  `Workflow` kind end to end. Saves write version rows. Local `versions.*`
  list, read and restore are being added.
- Whether `ServerSession` accepts a token over plain HTTP on loopback only,
  as the editor does today.
- The editor's behavior under TSan.

## 10. Questions

| # | Question | Recommendation |
|---|---|---|
| Q1 | Is local mode (A7) in scope now? | Yes, as the last functional step |
| Q2 | Is `native/runs` a shared library now (D4), or a seam inside the editor? | Shared now |
| Q3 | Do you accept the extraction from `TimelineHost` (D2)? | Yes |
| Q4 | Does `Documents` get `SaveOptions` (G3), or does workflow autosave stay on `EditorRpc`? | `SaveOptions`. Otherwise the editor keeps a second save path |
| Q5 | Do the sanitizer CI jobs (G7) land in A0, or after A8? | A0, limited to non-render tests |
