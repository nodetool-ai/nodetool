# Game editor on the native foundations

Implementation plan for moving the editor in `native/game` (`game-editor`) onto
the shared foundation libraries: `nodetool_core`, `nodetool_net`,
`nodetool_server_session`, `nodetool_documents`, `nodetool_media_store`,
`nodetool_secrets` and `nodetool_qt_bridge`. The sibling plan is
[node-editor-migration.md](node-editor-migration.md). Its steps are cited here
as "node A1a" and its decisions as "node D2".

Read from the code on 2026-12-05, branch `feat/host-native`. Decisions D1 to
D10 are recommendations until Matthias confirms them. Section 8 lists what
this plan did not verify.

The game editor differs from the node editor in one way that shapes the plan.
It owns no HTTP or WebSocket client. It is a file editor: it opens a JSON
path, reads assets beside that file, and writes the file back. The work is
therefore to add a host mode beside the file mode, not to replace transports.

Out of scope: the runtime, renderer, player and worker (`game_core`,
`game_render`, `game-player`, `game-worker`), every QML panel, a game browser,
asset import and asset generation, the legacy web-engine `games` router, and
`QSettings` for key bindings and chat preferences.

## 1. Current state

| Code | Finding | Evidence |
|---|---|---|
| F1 | The editor links no foundation library. `game_editor_model` links `game_core`, `game_render` and `Qt6::Network`. `game_editor_qml` adds `ui_primitives`, `dock`, `code-editor`, `media-player`, `chat` and the model-picker plugin | `native/game/cmake/Editor.cmake:80,137-146` |
| F2 | No file under `src/editor` names `QNetworkAccessManager`, `QNetworkReply` or `QWebSocket`. `Qt6::Network` serves only the agent command socket, a `QLocalServer` | `grep` over `src/`, `EditorController.cpp:1007`, `EditorController::listen` |
| F3 | The document is a file. `open(path)` and `save(path)` run on the UI thread and write with `QSaveFile`. The conflict check reads the file again and compares it with `savedBase_`. Each edit writes `<path>.draft.json` | `EditorController::open`, `save`, `draft` |
| F4 | Assets resolve against the document's directory. `PreparedAssets` takes that directory as its root and verifies size and SHA-256 for each manifest entry. The load runs in `std::async` with an atomic cancel flag | `EditorController::launchAssets`, `AssetBrowserModel.cpp:46-50`, `src/assets/README.md` |
| F5 | `--server` and `--game-id` feed only the assistant. `Main.cpp` connects `ChatSession` with the URL and `NODETOOL_TOKEN`. `EditorController` stores both values and calls no server | `Main.cpp`, `GameChatHost.cpp:232` |
| F6 | The server stores a native game as a `games` row plus workspace files at `games/<id>/native/<digest>.json`. The router has `nativeGames.create`, `get` and `save`. `save` takes an integer `expectedRevision`, has no mutation id, and starts a `game-worker` process to validate each document | `packages/websocket/src/trpc/routers/nativeGames.ts`, `packages/models/src/native-game.ts` |
| F7 | `DocumentKind` has `Workflow`, `Script`, `Storyboard`, `ImageDocument` and `Timeline`. No game kind exists in `Documents` or `Rows`. Step S10 of [service-modules.md](service-modules.md) plans it | `native/documents/include/nodetool/documents/documents.h:19` |
| F8 | The external player is a `QProcess`. The editor writes `.nodetool-play-<id>.json` beside the document, so that relative asset paths resolve in the child | `EditorController::prepareExternalPlayerDocument` |
| F9 | `QSettings` holds key bindings and chat preferences | `GameCommandRegistry.cpp:198`, `Main.cpp` |
| F10 | CI builds the editor on Linux in Debug through `scripts/check-native-game-editor.mjs`. The macOS job sets `GAME_BUILD_EDITOR=OFF`. No ASan or TSan job covers the editor. `GAME_SANITIZERS` exists as a CMake option | `.github/workflows/native-game.yml:138-142,202` |
| F11 | Host composition exists twice: `TimelineHost` and the `openLocalDocumentServices`, `openRemoteDocumentServices` and `retireDocumentHostServicesAsync` functions of the document editor. `native/app-host` does not exist yet | `timeline/src/server/TimelineHost.h`, `document-editor/src/host/DocumentEditorHost.h` |
| F12 | `EditorController.cpp` has 7,199 lines and holds file I/O, the agent socket, play sessions, asset loads and the external player. `GameChatHost.cpp` has 3,633 lines and no file I/O | `wc -l`, `grep QFile` |
| F13 | `native/chat` already has `HostProviderChatBackend` and links `nodetool_net`, `nodetool_providers`, `nodetool_secrets` and `nodetool_settings` | `native/chat/CMakeLists.txt` |

## 2. Decisions

| Code | Decision | Reason |
|---|---|---|
| D1 | File mode stays as a permanent mode. Host mode is added beside it | `npm run game-editor`, the agent socket tools, the harness and every editor test open a path |
| D2 | One seam, `GameStore`, sits between `EditorController` and storage. It has two implementations: `FileGameStore` and `HostGameStore`. Its interface is asynchronous from the first commit | F3. `EditorController` moves once. The file store gets off the UI thread in the same step |
| D3 | Host mode stores the document through `Documents` with a new `DocumentKind::NativeGame`. Only the `nativeGames` part of S10 is pulled forward | F6, F7. The editor needs no other S10 kind |
| D4 | The editor validates in process before each save, as it does today. The server keeps its worker validation. The local backend accepts the host's validation | A QuickJS guest cannot start `game-worker` |
| D5 | Assets reach the editor through a staged directory. In host mode `MediaStore` leases fill it. `PreparedAssets` does not change | F4, F8. One directory serves the loader, the thumbnails and the external player. The digest check already guards the content |
| D6 | The editor uses `nodetool_app_host` (node D2). The plan that starts first builds it | F11. A third copy would drift |
| D7 | The assistant takes its connection from the host. Local mode uses `HostProviderChatBackend` with `Secrets` | F5, F13. `main` stops reading `NODETOOL_TOKEN` |
| D8 | `QSettings` and the agent socket stay. `Qt6::Network` stays linked for `QLocalServer` only | F2, F9. Both are local UI and IPC state |
| D9 | The agent socket commands `open` and `save` answer when the operation completes | D2 makes both asynchronous. A tool must not see success before the write lands |
| D10 | No game browser, no asset import and no generation in this plan | They need `Rows` for games and the asset writes of M14 |

## 3. Target structure

```text
main
 ├─ GameHost                 src/editor/host/GameHost.{h,cpp}    thread-safe, shared_ptr
 │   └─ nodetool_app_host     openLocal / openRemote (D6)
 │       ├─ session()         nodetool::session::ServerSession (remote only)
 │       ├─ documents()       nodetool::documents::Documents
 │       ├─ media()           nodetool::MediaStore
 │       └─ secrets()         nodetool::Secrets
 │
 └─ EditorController (UI thread)
     ├─ GameStore             load, save, watch, drafts
     │   ├─ FileGameStore     a path on disk (D1)
     │   └─ HostGameStore     Documents, kind NativeGame
     └─ GameAssetStage        manifest -> verified directory
         ├─ file mode         the document's directory, no copy
         └─ host mode         MediaStore leases in a session directory
```

Ownership and threads:

- `GameHost` is created on a worker thread and held by `std::shared_ptr`.
  Sharing is required because the store, the stage and the chat backend hold
  it past a reconnect.
- `GameStore` and `GameAssetStage` are UI-thread objects owned by
  `EditorController` through `std::unique_ptr`. Each owns one
  `nodetool::qt::Receiver` and one `nodetool::Task` per request. The `Task`
  members are declared after the receiver, so they are destroyed first.
- File reads, file writes and asset staging run on a `Lane`. A completion
  captures a `QPointer`, never `this`.
- The new code lives in a new target, `game_editor_host`. The headless
  libraries (`game_document`, `game_core`, `game_assets` and the rest) link no
  foundation library. `scripts/check-layer-boundaries.mjs` gets the new layer.

## 4. Gaps in the foundations

| Code | Gap | Work | Step |
|---|---|---|---|
| G1 | No shared host composition (F11) | `native/app-host`, as node A1a describes | A3 |
| G2 | No game document kind (F7) | Add `DocumentKind::NativeGame` to the interface, the fake, the server backend and the local backend. The server backend maps `load`, `create` and `save` to the `nativeGames` procedures. The `documents` service module gets the `nativeGames` slice of S10. R3 decision: `Revision::updatedAt` is the integer document revision as a decimal string, which the `games` row already stores in `current_revision`, and `schemaVersion` is 0. All three backends and `document_mutations` use it. The server backend sends `expectedRevision` from the base and reads the revision from the answered document. The candidate carries the revision it writes. `remove` is `Unsupported`, because `nativeGames` has no delete | A3 |
| G3 | `nativeGames.save` has no mutation id (F6). A lost acknowledgement turns a retry into a conflict | The S10 slice routes the save through `documents.save`, which replays a known mutation id. Done: `documents.save` takes the kind `nativegame` and records its mutations in `document_mutations`. The router keeps its inputs and outputs (R2) and derives the mutation id from the game id, the base revision and the document, so a retry of the same payload replays. The local backend passes the Host's own mutation id | A3 |
| G4 | No `MediaRef` form is proven for game assets under `games/<id>/assets/` | Verify whether `MediaRef::Kind::File` with a project grant resolves them. If not, add the resolution to the local and remote stores. Done: the local store resolves the absolute path under the project folder as it was. The remote store resolves `workspace://<workspaceId>/games/<id>/assets/<sha256>` through `GET /api/workspaces/<id>/download/<path>`, with the digest as the revision and `MediaGrants::projectId` as the grant | A3 |
| G5 | No sanitizer CI for the editor (F10) | Add ASan+UBSan and TSan jobs for `game-editor-tests`, `game-chat-host-tests` and the new store tests | A0 |

## 5. Steps

A1, A2 and A3 are independent and can run in parallel. A4 needs all three.
A5 and A6 need A4. Each lettered sub-step is one commit that builds and passes
its tests.

### A0. Baseline and guard

1. Add `tests/check_editor_io.py`, modelled on
   `native/timeline/tests/check_host_readers.py`. It fails when a file under
   `src/editor` outside `src/editor/host` names `QFile`, `QSaveFile`,
   `QDir`, `std::async`, `QNetworkAccessManager` or `QWebSocket` and is not on
   the allowlist. The allowlist starts with the current files. The check
   fails when it inspected zero files, and when an allowlisted file no longer
   names a token.
2. Register it as a ctest. Prove that it fails by adding a `QSaveFile` to an
   unlisted file, then revert.
3. Record the baseline: the editor ctest pass list, the open time and the
   save time of the largest fixture document, and the time from open to the
   first frame with assets.
4. Add the sanitizer jobs of G5. Record their current findings before any
   change.

Done when: the guard runs in CI and both sanitizer jobs report.

### A1. Store seam and file store

1. **A1a.** Add `src/editor/host/GameStore.h`. The interface has `load`,
   `save`, `saveAs`, `writeDraft`, `discardDraft` and a change signal. Each
   call returns through a completion on the UI thread. `save` carries the
   typed document and the base it was loaded from.
2. **A1b.** Add `FileGameStore`. It takes `read`, `write`, the external-change
   check, the draft file and the recovery path out of `EditorController`. All
   file access runs on one `Lane`.
3. **A1c.** `EditorController::open` and `save` call the store. The save state
   gets a `saving` value, so the status bar shows a save in progress. A second
   save waits for the first.
4. **A1d.** The agent socket answers `open` and `save` on completion (D9).
   `GameChatHost` already supports deferred tool results and uses the same
   path.

Done when: `game-editor-tests`, `game-editor-gesture-tests`,
`game-chat-host-tests` and `tests/editor_ui_test.py` pass. A new
`GameStoreTest` covers save, the external-change conflict, draft write,
draft recovery, discard, and a document switch during a save.

### A2. Asset stage

1. **A2a.** Add `GameAssetStage`. Its input is the document's asset manifest.
   Its output is a root directory plus a generation number. The file-mode
   implementation returns the document's directory without a copy.
2. **A2b.** `launchAssets` runs on a `Lane` and is cancelled through its
   `Task`. This replaces `std::async`, `assetLoad_` and `assetCancel_`.
3. **A2c.** `AssetBrowserModel`, `GameAssetThumbnailProvider` and
   `prepareExternalPlayerDocument` take the root from the stage, not from
   `path_`.

Done when: `tests/AssetsTest.cpp` and the editor tests pass unchanged, a
document switch during an asset load leaves no running work, and TSan reports
no finding in the asset path.

### A3. Foundations

Close G1 to G4. G1 is node A1a and lands alone, with the timeline suites as
the gate. For G2 and G3, the save and lost-acknowledgement suite of the
`documents` module runs for the new kind on the local, server and fake
backends, as S10 requires.

Done when: `tst_app_host` passes, the `Documents` contract suite passes for
`NativeGame` on three backends, and one game asset resolves to a lease on the
local and remote media stores.

### A4. Host mode

1. **A4a.** Add `GameHost` over `nodetool_app_host` and link
   `nodetool_core`, `nodetool_net`, `nodetool_server_session`,
   `nodetool_documents`, `nodetool_media_store` and `nodetool_qt_bridge` into
   `game_editor_host`.
2. **A4b.** Add `HostGameStore`. `load` calls `Documents::load`. `save`
   validates in process (D4), then calls `Documents::save` with the base
   revision. The mutation id is created once per payload and reused on retry.
3. **A4c.** `Documents::watch` drives external changes. An event from the
   editor's own `instanceId` is dropped. A change to a clean document reloads
   it. A change to a dirty document shows the existing conflict notice.
   `Deleted` blocks writes. `Resync` loads and compares.
4. **A4d.** Drafts in host mode go to the application data folder, keyed by
   game id and base revision. A draft whose base revision is no longer
   current opens as a conflict, not as a recovery.
5. **A4e.** The host-mode `GameAssetStage` acquires one `MediaLease` per
   manifest entry and places the files in a session directory. It holds the
   leases while the stage generation is current. `PreparedAssets` rejects
   symlinks that leave the root, so the stage uses a copy-on-write clone or a
   hard link, and a copy where neither works.
6. **A4f.** The external player gets the staged directory. The editor holds
   the leases until the child exits (D30 of
   [host-interface-native.md](host-interface-native.md)).
7. **A4g.** `main` selects the mode. A positional path gives file mode.
   `--game-id` gives host mode. Both together are an error. `--server` picks
   the remote backend.

Done when: the editor opens a game by id from a server, edits, saves, and a
second client sees the new revision. A save from the second client reaches
the first editor as a reload or a conflict. A new `HostGameStoreTest` on
`nodetool_documents_fake` covers the revision advance, replay after a lost
acknowledgement, echo drop, reload, conflict, deletion, and a host switch
during a save. Replacing the host does not block the UI thread.

### A5. Assistant

1. **A5a.** In host mode with a server, `ChatSession` takes the URL and the
   authorizer from `GameHost`. `main` no longer reads `NODETOOL_TOKEN` or
   `NODETOOL_SERVER_URL` for chat. The session options read them once.
2. **A5b.** With no server, `ChatSession` uses `HostProviderChatBackend` with
   `Secrets` from the host. Tests use `nodetool::secrets::memoryItems()`.
3. **A5c.** File mode keeps the current behavior: chat connects when a server
   answers, and the panel shows its existing disconnected state otherwise.

Done when: `game-chat-host-tests` pass, a sign-out revokes the chat
connection, and no secret value reaches QML or a log.

### A6. Local mode

1. **A6a.** `GameHost::openLocal` through `nodetool_app_host`: the datastore,
   the `documents` module bundle with the `NativeGame` kind, `writer.lock`,
   local media roots and `keychainItems`.
2. **A6b.** Startup order for `--game-id`: `--server` wins. Otherwise probe
   `http://localhost:7777`. A live server gives remote mode. No server gives
   local mode. This matches node A7b.
3. **A6c.** A writer-lock failure shows `formatWriterLockError` in the notices
   bar, and the game opens read-only.

Done when: with no server process, the editor opens a game by id, edits,
saves, restarts with the edit present, and starts the external player with
its assets.

### A7. Documentation and cleanup

1. Shrink the allowlist of `check_editor_io.py` to `src/editor/host`.
2. Update `native/game/README.md`, `native/game/docs/ARCHITECTURE.md` (the
   module layers), the `game` row of
   [native-architecture.md](../../native-architecture.md), section 12.1 of
   [host-interface-native.md](host-interface-native.md), the editor flags in
   `docs/cli.md` and `native/game/scripts/run-editor.mjs`.

Done when: Release, ASan+UBSan and TSan runs of the editor tests pass, and
`node native/game/scripts/check-layer-boundaries.mjs` passes with the new
layer.

Status: items 1 and 2 are done. `check_editor_io.py` has an empty allowlist,
and the file helpers moved to `src/editor/host/EditorFiles.h`. The README
section [Game editor modes](../../../native/game/README.md#game-editor-modes)
describes the modes, the flags, the drafts, read-only mode and
`exportConflictDraft`. The Release editor tests and the layer check pass.

Open items:

1. No TSan run of the editor tests yet. The Done-when condition above is not
   met until it passes.
2. `ChatSession` does not refresh the server token. A token that expires
   during a session disconnects the assistant.
3. The chat polls the sign-out state every 1 s, because `ServerSession` has no
   sign-out event.
4. `provider-guest.js` is not packaged with the editor. An installed editor in
   local mode has no provider guest.
5. Local mode does not follow `DB_PATH` or `DATABASE_URL`. It opens
   `nodetool.sqlite3` in the data folder only.
6. The `nlohmann_json` version pin of `graph-runner` is still open.
7. Jolt RTTI: the `-fno-rtti` setting of `World.cpp` is still open.
8. Server side, N6: the `nativeGames` save does not answer `projectId` and
   `replayed`.
9. A1 ports left out: the node editor `CommandMenu` and the timeline
   `ShortcutsSheet`.
10. A3: the property field row is not started.

## 6. Verification

After each sub-step:

```sh
npm run test:affected:native -- --build game=<build-dir>
npm run lint:native -- --build <build-dir>
node native/game/scripts/check-no-internal-json.mjs
node native/game/scripts/check-layer-boundaries.mjs
```

Run one build at a time. Use `native/game/scripts/configure-agent-build.sh`
and `build-agent.sh` when agents build in parallel. Agents build test targets
only and run them offscreen. Run the ASan+UBSan and TSan builds at the end of
each step A1 to A6. Every summary states who owns each new object, which
thread touches it and how it is destroyed (native rule 16).

No step changes the simulation, so the benchmark gate of the game's
definition of done applies only if a step touches `game_document`.

## 7. Risks

| Code | Risk | Handling |
|---|---|---|
| R1 | `open` and `save` become asynchronous. Tests, QML and socket tools that read state directly after the call see the old state | A1c and A1d land with every caller. `GameStoreTest` covers the ordering. The socket replies on completion (D9) |
| R2 | The S10 slice changes how the server saves a native game | The `nativeGames` router keeps its inputs and outputs. The module suite runs for the new kind before the router switches |
| R3 | Integer game revisions do not match the `Revision` type of `Documents` | Settle the mapping in G2 before A4. The fake backend uses the same mapping |
| R4 | Staging copies large assets on file systems with no clone or hard link | A4e records the copied bytes. The stage reuses entries by digest across generations |
| R5 | G1 changes `TimelineHost` | Node R5: move code without behavior change, with the timeline suites as the gate |
| R6 | No sanitizer baseline exists for the editor (F10). A0 can surface old findings | Record them in A0 and fix only those in files this plan moves |
| R7 | `EditorController` stays large after the move (F12) | Accepted. This plan removes its I/O, not its other jobs |

## 8. Not verified

- Answered: how native game assets reach a server workspace. The
  `native-cpp-game` install capability writes `games/<id>/assets/<sha256>`,
  without an extension, in the game's workspace. The manifest entry's `path`
  is `assets/<sha256>`, relative to `games/<id>`. The web-engine routes of
  `games.ts` add an extension. G4 covers both forms.
- Answered: the server emits a change event when `nativeGames.save`
  succeeds. It is a `game` resource change with the row's `updated_at`
  timestamp, not the integer revision. The server backend's `watch` for
  `NativeGame` therefore leaves the event revision empty, and A4c loads the
  game to read the revision.
- How the `nodetool game` CLI and the harness stage a game for the editor, and
  which of their flags the mode selection of A4g affects.
- Answered: the local `documents` module can store a kind whose body lives in
  workspace files. Its write guest has the `folders` need. It resolves the
  game's workspace row to a granted folder, writes the source there and moves
  the `games` row pointer in the transaction. A game whose workspace is not in
  a granted folder cannot load or save.
- Answered: `ChatSession` takes only a URL and a token (A5a).
  `GameChatConnection` asks the host's `ServerSession` for an authorization
  off the UI thread and passes its token. A revocation or a sign-out
  disconnects the chat. A token refreshed later does not reach a connected
  chat until it connects again.
- The editor's behavior under TSan.

## 9. Questions

| # | Question | Recommendation |
|---|---|---|
| Q1 | Does file mode stay permanently (D1)? | Yes |
| Q2 | Does this plan pull the `nativeGames` slice of S10 forward (D3), or wait for S10? | Pull it forward. Without it, host mode has no local backend |
| Q3 | Who builds `nodetool_app_host`: this plan or the node editor plan (D6)? | The node editor plan, as its step A1a. This plan starts with A0 to A2, which do not need it |
| Q4 | Is local mode (A6) in scope now? | Yes, as the last functional step |
| Q5 | Is a staged asset directory acceptable (D5), or should `PreparedAssets` take a resolver function? | The directory. The external player needs one in any case |
