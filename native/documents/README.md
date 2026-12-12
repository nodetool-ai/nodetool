# nodetool_documents

Document persistence, optimistic-concurrency saves, and change subscriptions for native NodeTool apps (`native/documents`). It defines the abstract `Documents` interface and domain types, plus three backends: a scripted in-memory fake (`nodetool_documents_fake`), a local SQLite + QuickJS guest backend over `nodetool_datastore` (`nodetool_documents_local`), and a remote tRPC + WebSocket backend over `nodetool_server_session` (`nodetool_documents_server`).

Consumers are `native/timeline` (local, server, and fake), `native/timeline-player` (server), `native/chat` (local and compiled `documents.bin` module path), and `native/rows` tests (local and server). Every library target is Qt-free (`CMAKE_AUTOMOC/AUTOUIC/AUTORCC OFF`). `nodetool_documents` and `nodetool_documents_fake` are also QuickJS-free, JSON-free, and network-free; `nodetool_documents_local` is network-free; `nodetool_documents_server` is QuickJS-free.

## Targets & Dependencies

`CMakeLists.txt` compiles as C++20 with `-Wall -Wextra` on non-MSVC and defines no `ALIAS` targets. Two options gate optional backends: `NODETOOL_DOCUMENTS_BUILD_LOCAL` (default `ON`) and `NODETOOL_DOCUMENTS_BUILD_SERVER` (default `ON`).

| Target | Kind | Dependencies | Purpose |
| --- | --- | --- | --- |
| `nodetool_documents` | `STATIC` library | `PUBLIC`: `nodetool_core` | Abstract `Documents` API, domain types, `DocumentCodec<Doc>`, and wire-name mappings (`src/documents.cpp`). |
| `nodetool_documents_fake` | `STATIC` library | `PUBLIC`: `nodetool_documents` | Scripted in-memory `DocumentServer` and `fake::make` backend (`src/fake.cpp`). |
| `nodetool_documents_local` | `STATIC` library (`BUILD_LOCAL`) | `PUBLIC`: `nodetool_documents`, `nodetool_datastore`<br>`PRIVATE`: `nlohmann_json::nlohmann_json`, `Threads::Threads` | `LocalDocuments` over `Datastore` and `writer.lock` (`src/local.cpp`). Exports `NODETOOL_DOCUMENTS_MODULE_DIR`. |
| `nodetool_documents_server` | `STATIC` library (`BUILD_SERVER`) | `PUBLIC`: `nodetool_documents`, `nodetool_server_session`<br>`PRIVATE`: `nlohmann_json::nlohmann_json`, `Threads::Threads` | Remote tRPC and WebSocket backend (`src/server.cpp`). |
| `documents_compile_module` | Executable (`BUILD_LOCAL`) | `PRIVATE`: `nodetool_graph_runner` | Compiles bundled JS into QuickJS bytecode (`tests/compile_module.cpp`). |
| `documents_write_module_bundle` | Custom target (`BUILD_LOCAL`) | `documents_compile_module`, `node` | Runs `../graph-runner/guest/modules/documents/build.mjs` to emit `modules/documents.bin` and `modules/documents.manifest.json`. |
| `tst_documents_fake` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_documents_fake` | Runs 11 CTest cases covering fake CRUD, replay, conflict, codec, grants, watch, shutdown, workflow autosaves and versions, and the native game revision mapping. |
| `tst_writer_lock` | Test executable (`BUILD_TESTING` + `BUILD_LOCAL`) | `PRIVATE`: `nodetool_documents_local`, `nlohmann_json::nlohmann_json` (`ws2_32` on Win32) | Runs 6 CTest cases (and child helper modes) for `WriterLock` contention, crash recovery, and symlink refusal. |
| `tst_documents_local` | Test executable (`BUILD_TESTING` + `BUILD_LOCAL`) | `PRIVATE`: `nodetool_documents_local`, `nodetool_graph_runner`, `gr_sqlite`, `nlohmann_json::nlohmann_json`, `Threads::Threads`; depends on `documents_write_module_bundle`, `tst_writer_lock` | Runs 12 CTest cases against live SQLite, QuickJS bytecode, and `ChangeBus`. |
| `tst_documents_server_loopback` | Test executable (`BUILD_TESTING` + `BUILD_SERVER`) | `PRIVATE`: `nodetool_documents_server`, `nlohmann_json::nlohmann_json`, `Threads::Threads` (`ws2_32` on Win32) | Runs 18 `loopback`-labeled CTest cases against an in-process HTTP/1.1 + WebSocket server. |

Standalone builds automatically add `../core`, `../datastore` (`EXCLUDE_FROM_ALL`, `BUILD_TESTING OFF`), and `../server-session` (`EXCLUDE_FROM_ALL`, `BUILD_TESTING OFF`) when absent. `nlohmann_json` is located via `find_package` or fetched (v3.11.3) via `FetchContent`. `NODETOOL_DOCUMENTS_BUILD_LOCAL` requires `node` on `PATH` and built JS outputs under `packages/*/dist/`.

## Architecture & Public API

Core types live in `namespace nodetool::documents`, with backend APIs in `::fake`, `::local`, and `::server`. Async operations return `Op<T>` and `Result<T>` from `nodetool_core`.

| Header | Key Types & Functions | Responsibility |
| --- | --- | --- |
| `include/nodetool/documents/documents.h` | `DocumentKind`, `Revision`, `ChangeEvent`, `DocumentEvent` (`Change`), `DocumentEnvelope` (`Document`), `SaveOptions`, `SaveRequest` (`DocumentSave`), `SaveResult`, `DocumentGrants`, `DocumentCodec<Doc>`, `Loaded<Doc>`, `Documents`, `kDocumentKinds`, `documentKindName`, `documentKindFromName`, `saveKindName`, `trpcRouterName` | Abstract `Documents` contract (`load`, `create`, `save`, `remove`, `watch`, `loadAs<Doc>`, `saveAs<Doc>`, `grants`, `setProject`, `shutdown`) and 32-hex `mutationId` validator (`detail::mutationIdValid`). A workflow save with `SaveOptions::saveType` `autosave` or `checkpoint` goes to `workflows.autosave` on the server, where a rate-limited reply is `Errc::Busy` with `Error::retryAfterMs`. The local backend adds the version row through the module's `body.version`. |
| `include/nodetool/documents/fake.h` | `DocumentServer`, `FakeOptions`, `fake::make` | Deterministic scripted backend with `r0`/`r1` revisions, fault injection (`loseNextReply`, `failNext`, `hold`, `writeConcurrently`, `moveToProject`), scripted version replies (`scriptVersions`, `versionCalls`), `publish`, and thread-role recording. |
| `include/nodetool/documents/local.h` | `hasLocalWriteSchema`, `migrateDatabase`, `LocalOptions`, `LocalDocumentsOptions`, `WatchFilter`, `WatchCallback`, `WriteStats`, `LocalDocuments`, `local::open` | Local backend over `Datastore::callWriteAs` and `Datastore::changes()`, exposing `writeCaller()`, `datastore()`, `holdsWriterLock()`, and filtered `watch(WatchFilter, ...)`. |
| `include/nodetool/documents/server.h` | `ServerOptions`, `server::open`, `requestStop`, `callTrpc`, `makeTransport`, session type aliases | Remote tRPC backend over `ServerSession` with optional `/ready` instance pinning and `/ws` change-feed watches. |
| `include/nodetool/documents/writer_lock.h` | `WriterLock` | Compatibility alias to `nodetool::datastore::WriterLock`. |

### Kind Wire Names

| `DocumentKind` | `documentKindName` | `saveKindName` | `trpcRouterName` | Server WS `resourceType` |
| --- | --- | --- | --- | --- |
| `Workflow` | `"workflow"` | `"workflow"` | `"workflows"` | `"workflow"` |
| `Script` | `"script"` | `"script"` | `"scripts"` | `"script"` |
| `Storyboard` | `"storyboard"` | `"storyboard"` | `"storyboards"` | `"storyboard"` |
| `ImageDocument` | `"image_document"` | `"sketch"` | `"sketch"` | `"imagedocument"` |
| `Timeline` | `"timeline"` | `"timeline"` | `"timeline"` | `"timelinesequence"` |
| `NativeGame` | `"native_game"` | `"nativegame"` | `"nativeGames"` | `"game"` |
| `JsScript` | `"jsscript"` | `"jsscript"` | `"jsScripts"` | `"jsscript"` |
| `Application` | `"application"` | `"application"` | `"applications"` | `"application"` |

`kDocumentKinds` lists every kind, and `documentKindFromName` maps a `documentKindName` back to its kind.
`validateSaveRequest` checks the save input of `Timeline`, `JsScript` and `Application` with the
`nodetool_protocol` validators. The local write module saves a JS script and a mini app, and its `load`,
`create` and `remove` do not know the two kinds. The daemon and the server serve all four operations for them.

`NativeGame` maps its integer document revision to `Revision::updatedAt` as a decimal string, with `schemaVersion` 0, on every backend. A save writes the revision its candidate carries, also on the fake backend, which refuses a candidate that does not advance with `Errc::Invalid`. `refsOf` returns no refs for it: a native game is no reference-set kind. The server backend calls `nativeGames.get`, `nativeGames.create` and `nativeGames.save` (`{id, expectedRevision, document}`, no mutation id: the server derives one from the payload and replays a retry) and reads the revision from the answered document. Its save body is `{"document": {...}}`. `remove` returns `Errc::Unsupported`. Server watch events for a game carry no revision, because the `game` change event holds the row's timestamp. The local backend loads the game's source from its granted workspace folder and saves through the write guest's `documents.save`, which records the mutation id in `document_mutations`.

### Backend Protocols & Boundaries

- **Local QuickJS guest (`LocalDocuments`)**: Dispatches `load`, `save`, `create`, `remove`, and arbitrary `writeCaller()` calls through `Datastore::callWriteAs(ownerId, ...)` on the serial `WriteLane` running `documents.bin` (manifest v6, `hostApi` 1, procedures `migrate`, `save`, `load`, `create`, `remove`, `versions.list`, `versions.get`, `versions.create`, `versions.restore`, `versions.delete`, `settings.list`, `settings.update`, `settings.toolRules`, `settings.setToolRule`; internal dispatch wrappers live in `src/generated/documents_module.h`). `save` wraps `Workflow` bodies under `{"body": ...}` and merges all other kinds at the top level with `kind` (`saveKindName`), `id`, `baseUpdatedAt`, `mutationId`, and `editingInstance`. `create`, `remove` and `workflowVersions` check `store->hasWriteProcedure(...)` first and return `Errc::Unsupported` when absent from the bundle. The module's `create` takes only the `Workflow` kind (`createDocument` of `@nodetool-ai/document-services/lifecycle`, a `projectId` becomes `project_id`). A retried create with the same `id` answers the existing row. Other kinds fail with `Errc::Invalid`. The module's `remove` also takes only the `Workflow` kind (`removeDocument` of the same file), and removes the row with its versions, grants and file. A `Workflow` load answers `{role, workflow}`, so `load` and `create` read the revision from the nested `workflow` row. `workflowVersions(call, input)` runs `versions.<call>` with the JSON of `workflows.versions.*` on the server. `list` and `get` need the caller to be the owner, an editor, or a viewer with the history option, as `requireHistory` of the server's router checks it. The other procedures need the workflow as editor. `restore` writes the version's graph with a compare-and-set and keeps the replaced graph as a `checkpoint` version, as the server does. It refuses a workflow saved in a newer schema version than this app writes (`acceptedSchemaVersion`). `create` drops a caller's `checkAttach` field, so the attach check always runs. `delete` takes the owner's versions, or an editor's own. `list` and `get` are read procedures on the write instance, as `load` is. A 12-character workflow ID prefix resolves to the full ID, which every `versions.*` call then uses. On a read-only datastore, which has no write module, `load` runs the read module's `documents.load`, which reads the same row. `workflowVersions` stays `Errc::Unsupported` there, because the read module has no version procedures.
- **Local schema & migration**: `hasLocalWriteSchema(path)` checks SQLite `document_mutations` (including `left_file_json`). Databases lacking that schema still open, but local writes fail with `Errc::SchemaMismatch` and `holdsWriterLock()` is `false`. `migrateDatabase(LocalOptions)` runs the write module's `migrate` procedure on a worker thread, creating a missing database and returning the count of applied migrations.
- **Server tRPC (`ServerDocuments`)**: Sends `GET /trpc/<router>.get`, `POST /trpc/<router>.create`, `POST /trpc/<router>.update`, and `POST /trpc/<router>.delete` (or arbitrary procedures via `server::callTrpc`) with `accept-encoding: identity` and same-origin header `x-nodetool-client: native-documents/0.1.0`. `save` emits `expected_updated_at`, `mutation_id`, and `editing_instance` for `Workflow`, and `baseUpdatedAt`, `mutationId`, and `editingInstance` for all other kinds; replies accept both camelCase and snake_case revision/project fields. `workflowVersions` calls `workflows.versions.*` through `ServerSession::callTrpc`, as `EditorRpc` does. The server has no `get`, so `Get` lists the versions and picks the one with the given `version_id` or `version`. It lists a page of 100 first. The list has no cursor, so a miss on a full page lists the whole history once.
- **Pinned server identity**: When `ServerOptions::expectedInstance` is set (or inherited from a shared `ServerSession`; conflicting values fail `open()` with `Errc::Invalid`), every tRPC query and mutation executes via `session::pinnedIdentityExchange` (`GET /ready` HMAC-SHA256 proof followed by the authenticated request on the same HTTP/1.1 socket, 30 s timeout). Pinned sessions suppress `/ws` connections so bearer tokens are never sent before instance proof.
- **Server error mapping**: `CONFLICT` / `ALREADY_EXISTS` -> `Errc::Conflict` (`Error::subject = currentUpdatedAt`); `NOT_FOUND` -> `Errc::NotFound`; `apiCode == "UNKNOWN_FIELDS"` -> `Errc::Invalid` (`subject` comma-joined, `Error::unknownFields` populated with unknown field paths); `BAD_REQUEST` -> `Errc::Invalid`; `UNAUTHORIZED` -> `Errc::Unauthorized`; `FORBIDDEN` -> `Errc::NotGranted`; `WRONG_SERVER` -> `Errc::WrongServer`; HTTP 0 -> retryable `Errc::Offline`; HTTP 408/429/5xx -> retryable `Errc::Internal`; missing `result.data` or missing save `updatedAt` -> `Errc::Corrupt`.
- **Grants & watch filtering**: Write methods (`create`, `save`, `remove`, and `workflowVersions` other than `List` and `Get`) require the kind in `grants.writeDocuments`. In `LocalDocuments` and `ServerDocuments`, reads and watches accept kinds in either `readDocuments` or `writeDocuments` (`FakeDocuments` requires `readDocuments` for `load`). `LocalDocuments::watch()` filters `Datastore::changes()` by `WatchFilter`, `grants.ownerId` (dropping foreign or unlabeled ID-bearing events while allowing ownerless ID-free `Resync`), and `grants.projectId`. `ServerDocuments::watch()` filters `ServerSession::watch()` by kind, `id`, and `grants.projectId` (forwarding kind-wide `Resync` unconditionally) and passes through `DocumentEvent::ops`. Both clear `revision` on `ChangeEvent::Deleted`.

## Ownership, Threading & Lifecycle

- **Thread safety & lanes**: All `Documents` backends and `fake::DocumentServer` are thread-safe. Operations never execute on the calling thread: `FakeDocuments` runs on its `work` `Lane`; `LocalDocuments` runs DB/guest work on `Datastore`'s serial `WriteLane` and `loadAs`/`saveAs` codecs on `m_work` (a private 1-thread `Lane` unless injected); `ServerDocuments` runs JSON handling and codecs on `m_state->work` (`workThreads` or `Lane::workThreads()`) and network I/O on `ServerSession`.
- **Idempotent saves & unknown outcomes**: `save()` validates upfront that `mutationId` is 32 lowercase hex characters and `base.updatedAt` is non-empty (`Errc::Invalid`). Cancelling an in-flight `save` does not guarantee it did not commit; `Cancelled`, `Timeout`, `Offline`, and retryable `Internal` leave the outcome unknown. Retrying the same payload with the same `mutationId` and `base` returns `SaveResult::replayed = true` with the committed revision.
- **Borrowed vs. owned backends**: `LocalDocuments::open(shared_ptr<Datastore>, ...)` borrows `Datastore` and never shuts it down on `LocalDocuments::shutdown()`; `LocalDocuments::open(LocalOptions, ...)` owns its `Datastore` and shuts it down (releasing `writer.lock`). `server::open` with `options.session` borrows `ServerSession`; without it, `ServerDocuments` owns the session and shuts it down before `m_state->work`.
- **Shutdown order & destructors**: `LocalDocuments::shutdown(deadline)` blocks admission (`Errc::Cancelled`), signals `stop` (watches) and `opsStop` (this facade's in-flight ops), waits on `ActiveOpGuard` count (`activeOps == 0`) until `deadline`, then shuts down owned `Datastore` and owned `m_work`. `ServerDocuments::shutdown(deadline)` calls `requestStop()` (cancelling tracked completions), shuts down owned `ServerSession`, then `m_state->work`. Destructors call `shutdown` with fixed budgets: `~FakeDocuments` (0 ms), `~LocalDocuments` (2 s), `~ServerDocuments` (500 ms). Call `shutdown(deadline)` explicitly before destruction when draining in-flight work matters.
- **No raw `this` & watch lifetime**: `saver()`, `writeCaller()`, codec jobs, and in-flight operations retain shared backend state and `codecLane()`, never the `Documents` facade. `LocalDocuments::watch()` captures `std::weak_ptr<Shared>` so an undropped `Subscription` never keeps `Datastore` or `writer.lock` alive after `LocalDocuments` and the last `shared_ptr<Datastore>` drop.
- **Stop propagation & revocation**: `loadAs`/`saveAs` and `LocalDocuments` forward caller `std::stop_token` cancellation to inner ops. `ServerDocuments` combines facade `stop`, `ServerSession::revocationStopToken()`, and per-op `stop_token` via `StopLink`; sign-out or revocation fails pending/new calls with `Errc::SignedOut` and silences watch callbacks.
- **Qt header compatibility**: Public headers avoid the identifier `emit` so callers can include `<QObject>` before `<nodetool/documents/*.h>`.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_documents_local)
    add_subdirectory(../documents documents EXCLUDE_FROM_ALL)
endif()

# Link only the backends needed: nodetool_documents, _local, _server, or _fake.
target_link_libraries(my_target PRIVATE nodetool_documents_local nodetool_documents_server)
```

### C++

```cpp
#include <nodetool/documents/local.h>

#include <chrono>
#include <memory>
#include <string>

struct TimelineDoc { std::string json; };

template<> struct nodetool::documents::DocumentCodec<TimelineDoc> {
    static constexpr DocumentKind kind = DocumentKind::Timeline;
    static nodetool::Result<TimelineDoc> decode(std::span<const std::byte> data) {
        return TimelineDoc{std::string(reinterpret_cast<const char*>(data.data()), data.size())};
    }
    static nodetool::Result<nodetool::Bytes> encode(const TimelineDoc& doc) {
        auto view = std::as_bytes(std::span(doc.json));
        return nodetool::Bytes(std::vector<std::byte>(view.begin(), view.end()));
    }
};

using namespace nodetool;
using namespace nodetool::documents;

DocumentGrants grants;
grants.ownerId = "u1";
grants.projectId = "p1";
grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};

// Compose onto a shared app-level Datastore (caller keeps Datastore::shutdown ownership).
auto opened = local::open(sharedDatastore, local::LocalDocumentsOptions{grants, sharedWorkLane});
if (!opened) { /* handle opened.error() */ }
std::unique_ptr<local::LocalDocuments> docs = std::move(opened).value();

Subscription sub = docs->watch(DocumentKind::Timeline, "tl-1", myReceiver,
    [selfId = std::string(docs->instanceId())](const DocumentEvent& ev) {
        if (ev.writerInstance == selfId) return; // local echo
        // handle Created / Updated / Deleted / Resync on myReceiver's thread
    });

auto loaded = docs->loadAs<TimelineDoc>("tl-1").wait();
if (loaded) {
    auto rev = loaded.value().revision;
    auto saved = docs->saveAs<TimelineDoc>(
        "tl-1", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", std::move(rev), std::move(loaded).value().document).wait();
    // On Errc::Conflict, saved.error().subject holds the current updatedAt.
}

sub = {};
(void)docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
```

## Build & Test

Configure, build, and run all 53 CTest cases standalone from the repository root (pass `-DNODETOOL_DOCUMENTS_BUILD_LOCAL=OFF` to build without Node.js / `documents.bin`):

```bash
cmake -S native/documents -B native/documents/build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/documents/build
ctest --test-dir native/documents/build --output-on-failure
```

Sanitizer builds:

```bash
# ASan + UBSan
cmake -S native/documents -B native/documents/build-asan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/documents/build-asan
ctest --test-dir native/documents/build-asan --output-on-failure

# TSan (CMakeLists.txt automatically sets TSAN_OPTIONS=ignore_noninstrumented_modules=0 on watch)
cmake -S native/documents -B native/documents/build-tsan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer" \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/documents/build-tsan
ctest --test-dir native/documents/build-tsan --output-on-failure
```

Repo-level affected test and static analysis runners (see `native/AGENTS.md`):

```bash
npm run test:affected:native -- --build documents=native/documents/build
npm run lint:native -- --build native/documents/build
```

### Test Coverage (38 CTest Cases)

- **`tst_documents_fake`** (12 cases, 20 s timeout): `documents_fake_{replay,conflict,invalid,shutdown,crud,codec,watch,grants,autosave,versions,native_game,kinds}` plus a `#define emit` Qt macro regression check.
- **`tst_writer_lock`** (6 cases, 30 s timeout): `documents_writer_lock_{basic,move,contention,cross_process,crash_recovery,symlink_refusal}`.
- **`tst_documents_local`** (12 cases, 180 s timeout): `documents_local_{save,schema,settings,create,lock,watch,validate,autosave,workflow,versions,history,native_game}` (`autosave` checks the version row of a workflow autosave and checkpoint; `workflow` checks the load revision, `create` with a retry and refusals, and a checkpoint save of the new row; `versions` creates, lists, gets, restores and deletes a version, uses a 12-character ID prefix, then removes the workflow; `history` reads versions as a viewer with and without the history option, and refuses a restore over a newer schema version; also includes UTF-8 DB paths, pre-`left_file_json` schema rejection, cross-process lock recovery, owner/project watch isolation, borrowed-`Datastore` shutdown, and undropped-subscription non-leak checks).
- **`tst_documents_server_loopback`** (22 cases, label `loopback`, 30 s timeout): `documents_server_loopback_{native-game,autosave,versions,drop,conflict,notfound,replayed,unknownfields,forward-compat,wire,crud,codec,grants,identity,identity-wrong,identity-close,transport,transport-reentrant,transport-watcher,watch,pin-conflict,app-kinds}`. `drop` drops 50 loads parked behind an authorizer and checks that each drop cancels it.

## Related

- [native/AGENTS.md](../AGENTS.md) — ownership, threading, sanitizer, and lint rules
- [native/core](../core/README.md) — `Op<T>`, `Result<T>`, `Lane`, `Receiver`, `Subscription`, `Bytes`, and `Error`
- [native/datastore](../datastore/README.md) — local SQLite `Datastore`, `WriterLock`, `WriteLane`, and `ChangeBus`
- [native/server-session](../server-session/README.md) — shared `ServerSession`, `Transport`, pinned `Identity`, and `/ws` `ResourceChangeFeed`
- [native/graph-runner](../graph-runner/README.md) — QuickJS `ModuleRuntime` and guest bundle toolchain (`guest/modules/documents/`)
- [native/rows](../rows/README.md) — sibling read-query domain package over `Datastore` and `ServerSession`
- [native/timeline](../timeline/README.md) · [native/timeline-player](../timeline-player/README.md) · [native/chat](../chat/README.md) — primary consumers
- [docs/native-architecture.md](../../docs/native-architecture.md) · [docs/plans/native-apps/service-modules.md](../../docs/plans/native-apps/service-modules.md) — architecture and service-module specs
