# nodetool_rows

Read-only row queries, document reads, and change-watch subscriptions for native NodeTool apps (`native/rows`). One abstract C++20 `Rows` interface backs three interchangeable implementations: scripted in-memory (`nodetool_rows_fake`), local QuickJS/SQLite over `nodetool_datastore` (`nodetool_rows_local`), and remote tRPC/WebSocket over `nodetool_server_session` (`nodetool_rows_server`).

Current consumers are `native/timeline` (`TimelineHost`, `AssetBrowser`, `EntityLibrary`, `SourceMonitor`, `TimelineListController`) and native test harnesses. Every library target is Qt-free (`CMAKE_AUTOMOC/AUTOUIC/AUTORCC OFF`). `nodetool_rows` and `nodetool_rows_fake` are also QuickJS-free, JSON-free, and network-free (linking only `nodetool_core`); `nodetool_rows_local` is network-free with QuickJS, SQLite, and `nlohmann_json` kept private; `nodetool_rows_server` is QuickJS-free and SQLite-free with `nlohmann_json` kept private.

## Targets & Dependencies

CMake project `NodeToolRows` requires C++20, compiles with `-Wall -Wextra` on non-MSVC, and defines no `ALIAS` targets. Two options gate optional backends: `NODETOOL_ROWS_BUILD_LOCAL` (default `ON`) and `NODETOOL_ROWS_BUILD_SERVER` (default `ON`). Standalone builds pull in `../core`, `../datastore`, `../server-session`, and (when testing) `../documents` with `EXCLUDE_FROM_ALL`, and fetch `nlohmann_json` 3.11.3 if not installed.

| Target | Kind | Dependencies | Purpose |
| --- | --- | --- | --- |
| `nodetool_rows` | `STATIC` library | `PUBLIC`: `nodetool_core`, `nodetool_protocol_rows`, `nodetool_protocol_workflows` | Core `Rows` interface, domain types, wire-name helpers, `ListOptions` serialization (`src/rows.cpp`) and typed row decoders (`src/typed.cpp`) |
| `nodetool_rows_fake` | `STATIC` library | `PUBLIC`: `nodetool_rows` | Scripted in-memory `RowServer` and `fake::make` backend (`src/fake.cpp`) |
| `nodetool_rows_local` | `STATIC` library (`NODETOOL_ROWS_BUILD_LOCAL`) | `PUBLIC`: `nodetool_rows`, `nodetool_datastore`<br>`PRIVATE`: `nlohmann_json::nlohmann_json`, `Threads::Threads` | Local `LocalRows` backend (`src/local.cpp`); exposes target property `NODETOOL_ROWS_MODULE_DIR` (`<bin>/modules`) |
| `rows_compile_module` | Executable (`NODETOOL_ROWS_BUILD_LOCAL`) | `PRIVATE`: `nodetool_graph_runner` | Compiles bundled JS into QuickJS bytecode (`tests/compile_module.cpp`: `compile --bundle <x.js> --out <x.bin>`) |
| `rows_read_module_bundle` | Custom target (`NODETOOL_ROWS_BUILD_LOCAL`) | `rows_compile_module`, `node` | Runs `../graph-runner/guest/modules/reads/build.mjs` to generate `modules/reads.bin` and `modules/reads.manifest.json` |
| `nodetool_rows_server` | `STATIC` library (`NODETOOL_ROWS_BUILD_SERVER`) | `PUBLIC`: `nodetool_rows`, `nodetool_server_session`<br>`PRIVATE`: `nlohmann_json::nlohmann_json`, `Threads::Threads` | Remote tRPC HTTP + WebSocket `server::open` backend (`src/server.cpp`) |
| `tst_rows_fake` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_rows_fake` | 10 CTest cases (`rows_fake_*`) |
| `tst_rows_local` | Test executable (`BUILD_TESTING` + local) | `PRIVATE`: `nodetool_rows_local`, `nodetool_documents_local`, `gr_sqlite`, `nlohmann_json::nlohmann_json`, `Threads::Threads`; depends on `rows_read_module_bundle`, `documents_write_module_bundle` | 7 CTest cases (`rows_local_*`) against real migrated SQLite fixtures |
| `tst_rows_server_loopback` | Test executable (`BUILD_TESTING` + server) | `PRIVATE`: `nodetool_rows_server`, `nodetool_documents_server`, `nlohmann_json::nlohmann_json`, `Threads::Threads` (`ws2_32` on Windows) | 14 CTest cases (`rows_server_loopback_*`, label `loopback`) against an in-process HTTP/1.1 + WS server |

## Architecture & Public API

Core types reuse `Op<T>`, `Result<T>`, `Bytes`, `Error`, `Errc`, `Priority`, `Lane`, `Receiver`, `Subscription`, and `ShutdownStatus` from `nodetool_core`.

| Header | Namespace | Public Types & Functions | Responsibility |
| --- | --- | --- | --- |
| `include/nodetool/rows/rows.h` | `nodetool::rows` | `Kind` (12 values), `DocumentKind` (5 values), `Revision`, `ChangeEvent`, `RowEvent`, `ListOptions`, `RowPage`, `RowGrants`, `Rows`, `kindProcedurePrefix`, `trpcRouterName`, `documentKindName`, `documentTrpcRouterName`, `listNextCursorKey`, `serializeListOptions` | Backend-neutral read interface, immutable DTOs, wire/procedure name maps, and per-kind list query serialization |
| `include/nodetool/rows/typed.h` | `nodetool::rows` | `Asset`, `Project`, `Job`, `Thread`, `Message`, `Workflow` and their pages; `decode<Row>` and `decode<Row>Page` | Decodes row JSON into the generated protocol types. `"null"` maps to `Errc::NotFound`, a bad payload to `Errc::Corrupt` |
| `include/nodetool/rows/fake.h` | `nodetool::rows::fake` | `RowServer` (`put`, `remove`, `putDocument`, `failNext`, `hold`, `publish`, `reading`, `reads`), `FakeOptions`, `make` | Scripted in-memory backend with deterministic pagination, fault injection, hold gates, and watch publishing |
| `include/nodetool/rows/local.h` | `nodetool::rows::local` | `ReadOptions`, `ReadStats`, `ReadLane`, `WatchCallback`, `LocalOptions`, `LocalRows` (`open`, `datastore`, `started`), free `open` overloads | Local `Datastore` `ReadLane` adapter and in-process `ChangeBus` watch filter |
| `include/nodetool/rows/server.h` | `nodetool::rows::server` | `Authorization`, `Authorizer`, `Request`, `Response`, `Sink`, `Reply`, `Transport`, `ServerOptions`, `open`, `requestStop`, `makeTransport` | Remote tRPC query client, pinned-identity exchange, and shared `ServerSession` WebSocket watch adapter |

### `Rows` Operations

- **`get(kind, id, priority)`**: returns the row JSON as `Bytes`, or literal `"null"` when absent (the server backend converts tRPC `NOT_FOUND` to `"null"`).
- **`getMany(kind, ids, priority)`**: returns a JSON array preserving caller `ids` order and omitting missing rows. `LocalRows` calls `<prefix>.getMany`; `ServerRows` fans out `<router>.get` requests in parallel (returning `"[]"` immediately for empty `ids`).
- **`list(kind, query, priority)`**: passes `query` as a JSON object (empty becomes `"{}"`) to `<prefix>.list` or `<router>.list`.
- **`listPage(kind, options, priority)`**: serializes `ListOptions` via `serializeListOptions(kind, options)` (forwarding `rawQueryJson` verbatim if non-empty), calls list, and extracts `RowPage::nextCursor` from `listNextCursorKey(kind)` with fallback to `"next_cursor"` and `"nextCursor"`.
- **`loadDocument(kind, id, priority = Priority::Interactive)`**: loads full document JSON (`documents.load` locally; `<documentTrpcRouterName>.get` remotely). Missing documents fail with `Errc::NotFound`.
- **`watch(kind, on, fn)`**: delivers `RowEvent` values on `Receiver` `on`. Echoes match `event.writerInstance == rows.instanceId()` (an empty `writerInstance` never matches).
- **Metadata & control**: `backend()` (`"fake"`, `"local"`, or `"server"`), `instanceId()`, `grants()`, `setProject(projectId)`, and `shutdown(deadline)`.

### Wire & Guest Procedure Mapping

Local reads execute the 31-procedure `reads` QuickJS bundle (`reads.bin` + `reads.manifest.json`, mirrored in `src/generated/reads_module.h`) on `Datastore`'s `ReadLane` under SQLite `query_only`. Server reads send tRPC `GET /trpc/<router>.<op>` queries with `x-nodetool-client: native-rows/0.1.0` and `accept-encoding: identity`.

| `Kind` | Local Prefix | tRPC Router | `ListOptions` Keys | Next Cursor Key | WS `resource_type` |
| --- | --- | --- | --- | --- | --- |
| `Asset` | `assets` | `assets` | `project_id`, `cursor`, `page_size` | `next` | `asset` |
| `Workflow`, `Thread` | `workflows`, `threads` | `workflows`, `threads` | `project_id`, `cursor`, `limit` | `next` | `workflow`, `thread` |
| `Job` | `jobs` | `jobs` | `project_id`, `start_key`, `limit` | `next_start_key` | `job` |
| `Message` | `messages` | `messages` | `cursor`, `limit` | `next` | `message` |
| `Script`, `Storyboard` | `scripts`, `storyboards` | `scripts`, `storyboards` | `projectId` | *(none)* | `script`, `storyboard` |
| `ImageDocument` | `imageDocuments` | `sketch` | `projectId` | *(none)* | `imagedocument` |
| `Timeline` | `timelines` | `timeline` | `projectId` | *(none)* | `timelinesequence` |
| `Project` | `projects` | `projects` | *(none)* | *(none)* | `project` |
| `Entity`, `Setting` | *(none)* | *(none)* | *(none)* | *(none)* | `entity`, `setting` |

- **Unsupported server kinds**: `Entity` and `Setting` have empty router names; server reads return `Errc::Unsupported`, while `watch()` still subscribes to their change events.
- **Document routers**: `DocumentKind` maps to `workflow`/`workflows`, `script`/`scripts`, `storyboard`/`storyboards`, `image_document`/`sketch`, and `timeline`/`timeline`.
- **Server error mapping**: tRPC `error.data.code` maps `NOT_FOUND` to `Errc::NotFound` (`"null"` on `get`), `FORBIDDEN` to `Errc::NotGranted`, `UNAUTHORIZED` to `Errc::Unauthorized`, `BAD_REQUEST` to `Errc::Invalid`, `WRONG_SERVER` to `Errc::WrongServer`, and others to `Errc::Internal` (retryable on HTTP 408/429/5xx). Missing `result.data` yields `Errc::Corrupt`.
- **Pinned server identity**: when `ServerOptions::expectedInstance` (or an injected `ServerSession`'s pin) is set, every query runs through `session::pinnedIdentityExchange` (`/ready?challenge=` proof and authenticated query on the same HTTP/1.1 socket). Passing a conflicting `expectedInstance` with a shared `ServerSession` fails `server::open()` with `Errc::Invalid`; pinned sessions also refuse `/ws` bearer connections.

## Ownership, Threading & Lifecycle

- **Thread safety**: `FakeRows`, `LocalRows`, `ServerRows`, and `fake::RowServer` are thread-safe. Queries never execute on the calling thread; `watch()` callbacks run on the caller-supplied `Receiver`.
- **Grant checks**: row queries verify `RowGrants::readRows` (`Errc::NotGranted`, subject `"readRows"`) and document loads verify `RowGrants::readDocuments` (`Errc::NotGranted`, subject `"readDocuments"`). `setProject()` updates `grants.projectId` under the backend mutex.
- **Watch isolation**: `LocalRows::watch` enforces `ownerId` matching (dropping foreign or unlabeled ID-bearing events; only ID-free `Resync` with empty `ownerId` passes), checks `readRows`, and for non-`Setting` kinds drops events whose `projectId` mismatches a non-empty `grants.projectId` (except ID-free `Resync` with empty `projectId`). `ServerRows::watch` connects WebSocket lazily on the first watch, checks `readRows`, forwards `Resync`, and drops non-`Resync` events whose `projectId` is empty or differs from a non-empty `grants.projectId`.
- **Borrowed vs. owned `Datastore`**: `LocalRows::open(shared_ptr<Datastore>, RowGrants)` requires a non-null store and non-empty `ownerId` (`Errc::Invalid`), and never shuts down the borrowed store. `LocalRows::open(LocalOptions, RowGrants)` opens and owns a read-only `Datastore` (holding `writer.lock` until shutdown; returns `Errc::NotFound` if the database file is missing). Watch lambdas capture only `std::weak_ptr<LocalRows::Shared>`, so an undropped `Subscription` never pins `Datastore` or `writer.lock`.
- **Borrowed vs. owned `ServerSession`**: when `ServerOptions::session` is supplied, multiple domains (`ServerRows`, `ServerDocuments`) share one HTTP pool and one WebSocket feed, and the caller owns `session->shutdown()`. Otherwise `ServerRows` creates and shuts down its own `ServerSession`.
- **Cancellation & shutdown order**:
  - `LocalRows::shutdown(deadline)` blocks new calls (`Errc::Cancelled`), silences watch delivery (`stop`), cancels only this facade's queued/in-flight ops (`opsStop`, leaving sibling `LocalRows` facades on the same `Datastore` unaffected), waits for `activeOps == 0` until `deadline`, then shuts down an owned `Datastore`. `~LocalRows()` calls `shutdown(now + 2s)`.
  - `server::requestStop(Rows&)` cancels tracked completions without joining threads. `ServerRows::shutdown(deadline)` calls `requestStop()`, shuts down an owned `ServerSession`, then shuts down its `work` lane. `~ServerRows()` calls `shutdown(now + 500ms)`. Sign-out or session revocation fails ops with `Errc::SignedOut` via a linked `StopLink` combining facade stop, session revocation, and per-op `stop_token`.
  - `FakeRows::shutdown(deadline)` signals session stop (waking held reads with `Errc::Cancelled`) and shuts down its `work` lane. `~FakeRows()` calls `shutdown(now)`.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_rows_local)
    set(NODETOOL_ROWS_BUILD_LOCAL ON CACHE BOOL "" FORCE)
    set(NODETOOL_ROWS_BUILD_SERVER ON CACHE BOOL "" FORCE)
    add_subdirectory(../rows ${CMAKE_CURRENT_BINARY_DIR}/rows EXCLUDE_FROM_ALL)
endif()

target_link_libraries(my_app PRIVATE nodetool_rows_local nodetool_rows_server)
```

### C++

```cpp
#include <nodetool/rows/local.h>

#include <chrono>

using namespace nodetool;
using namespace nodetool::rows;

// Borrow an app-level Datastore (or pass LocalOptions for standalone read-only access).
RowGrants grants;
grants.ownerId = "u1";
grants.projectId = "p1";
grants.readRows = {Kind::Asset, Kind::Timeline};
grants.readDocuments = {DocumentKind::Timeline};

auto opened = local::open(sharedDatastore, grants);
if (!opened) return;
auto rows = std::move(opened).value();

ListOptions opts;
opts.projectId = "p1";
opts.limit = 50;
if (auto page = rows->listPage(Kind::Asset, opts, Priority::Interactive).wait()) {
    const Bytes& body = page.value().body;
    // Use body and page.value().nextCursor while page.value().hasMore is true.
}

auto sub = rows->watch(Kind::Asset, receiver, [](const RowEvent& ev) {
    // Runs on receiver; compare ev.writerInstance == rows->instanceId() to skip echoes.
});

sub = Subscription{};
(void)rows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
```

## Build & Test

`NODETOOL_ROWS_BUILD_LOCAL=ON` requires `node` on `PATH` and built workspace JS bundles under `packages/document-services/dist/reads/` and `packages/models/dist/`.

```bash
# Default standalone configure, build, and test
cmake -S native/rows -B native/rows/build -G Ninja \
    -DCMAKE_BUILD_TYPE=RelWithDebInfo \
    -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/rows/build
ctest --test-dir native/rows/build --output-on-failure

# ASan + UBSan
cmake -S native/rows -B native/rows/build-asan -G Ninja \
    -DCMAKE_BUILD_TYPE=RelWithDebInfo \
    -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
    "-DCMAKE_CXX_FLAGS=-fsanitize=address,undefined -fno-omit-frame-pointer"
cmake --build native/rows/build-asan
ctest --test-dir native/rows/build-asan --output-on-failure

# TSan (CMake adds TSAN_OPTIONS=ignore_noninstrumented_modules=0 on loopback watch tests)
cmake -S native/rows -B native/rows/build-tsan -G Ninja \
    -DCMAKE_BUILD_TYPE=RelWithDebInfo \
    -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
    "-DCMAKE_CXX_FLAGS=-fsanitize=thread -fno-omit-frame-pointer"
cmake --build native/rows/build-tsan
ctest --test-dir native/rows/build-tsan --output-on-failure
```

Pass `-DNODETOOL_ROWS_BUILD_LOCAL=OFF` or `-DNODETOOL_ROWS_BUILD_SERVER=OFF` to build a single backend. From the repo root, run `npm run test:affected:native` for affected tests and `npm run lint:native -- --build native/rows/build` for clang-tidy checks (requires `compile_commands.json`).

### Test Coverage (31 CTest cases)

- **`tst_rows_fake`** (10 cases): `rows_fake_{drop,get,getmany,list,listpage,document,grants,watch,shutdown,typed}`; `drop` checks that dropping an op stops its parked read; also compiles `<nodetool/rows/fake.h>` with Qt's `emit` macro defined.
- **`tst_rows_local`** (7 cases): `rows_local_{loose,listpage,cancel,shutdown,grants,watch,cross_domain}` — verifies loose rows under `query_only`, pagination, lock cancellation, shutdown deadlines, grant checks and `writer.lock` contention, owner/project watch isolation and weak-ptr non-pinning, and live `LocalDocuments::save` -> `LocalRows::watch` delivery on a shared `Datastore`.
- **`tst_rows_server_loopback`** (14 cases, label `loopback`): `rows_server_loopback_{drop,get,getmany,list,listpage,document,grants,errors,transport,shutdown,watch,watch_shared_session,pinned,typed}` — covers tRPC queries, per-kind pagination, error mapping, transport shutdown re-entrancy, lazy WebSocket watches with `setProject` switching, single-WS sharing with `ServerDocuments`, and `/ready?challenge=` pinned-instance verification. `drop` drops ops parked at the auth waiter, the transfer, and the pinned identity exchange, and checks that each drop reaches the parked stage.

## Related

- [Native C++ & Qt Agent Rules](../AGENTS.md)
- [nodetool_core](../core/README.md) — `Op<T>`, `Lane`, `Receiver`, `Subscription`, `Result<T>`, and `Bytes`
- [nodetool_datastore](../datastore/README.md) — local SQLite `Datastore`, `ReadLane`, `WriterLock`, and `ChangeBus`
- [nodetool_server_session](../server-session/README.md) — `ServerSession`, HTTP `Transport`, pinned `Identity`, and WS `ChangeFeed`
- [nodetool_documents](../documents/README.md) — sibling document write/load package sharing `Datastore` and `ServerSession`
- [nodetool_graph_runner](../graph-runner/README.md) — QuickJS module compiler and `guest/modules/reads` bundle builder
- [native/timeline](../timeline/README.md) — primary native app consumer (`TimelineHost`)
- [Native C++ Host Interface Plan](../../docs/plans/native-apps/host-interface-native.md)
- [Service Modules Plan](../../docs/plans/native-apps/service-modules.md)
