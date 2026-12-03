# `native/host` — `NodeTool.Host` Qt/QML Module

Qt/QML and C++20 bridge for the NodeTool Host interface
([host-interface.md](../../docs/plans/native-apps/host-interface.md), Step S5).
Exposes `NodeTool.Host` to QML apps and `nodetool::host::Host` to C++20 callers
over either a local SQLite database (`openLocal` via `gr::GraphRunner::call`) or
a remote NodeTool server (`openRemote` / `Host::fromServer` over HTTP tRPC and
WebSocket `resource_change` events) with no caller changes.

## Types

| Type | QML name | Role |
|---|---|---|
| `nodetool::host::Host` | — (C++20) | Strongly-typed C++20 interface (`include/nodetool/host.h`, no Qt or JSON headers) with typed structs, `Result<T>`, `Page<T>`, sync and async `Collection<Row, Create, Patch, Query>` handles for all 12 `db.*` collections, and pluggable `Transport` (`Host::fromRunner(runner)`, `Host::fromServer(baseUrl, authToken)`, or `client.host()`) |
| `HostClient` | `HostClient` | UI-thread bridge exposing `openLocal(...)` (`backend: "native"`) and `openRemote(baseUrl, authToken)` (`backend: "server-client"`), `client.host()`, local SQLite change watching (`QFileSystemWatcher` + `PRAGMA data_version`), and live remote `/ws` `resource_change` observation |
| `HostCallResult` | `HostCallResult` | QML-bindable async result (`done`, `ok`, `value`, `rawJson`, `error`, `errorCode`, `cancel()`) |
| `HostDbModel` | `HostDbModel` | `QAbstractListModel` over any `host.db.<collection>` with cursor pagination (`fetchMore`), incremental diffing, and live refresh across both local and remote backends |
| `HostQmlSingleton` | `Host` (singleton) | Per-engine `NodeTool.Host` entry point (`client`, `ready`, `backend`, `call(service, params)`, `createModel(collection, query)`) |
| `HostDbSingleton` | `Db` (singleton) | Per-engine `Db` namespace (`model(collection, query)`, `createModel`, `get`, `list`, `create`, `update`, `remove`) |

## Local and remote modes

`HostClient` switches cleanly between local and remote backends at runtime:

- `client.openLocal(bundlePath, options)` closes any remote session, runs the
  optional `SqliteSchemaGuard`, opens an owned `gr::GraphRunner`, and sets
  `backend` to `"native"`.
- `client.openRemote(baseUrl, authToken)` closes any local runner and SQLite
  watcher, routes `host.db.*` calls over `/trpc/<router>.<procedure>` with
  optional `Authorization: Bearer <token>`, opens a `/ws` `resource_change`
  observer in JSON text mode, and sets `backend` to `"server-client"`.
- `nodetool::host::Host::fromServer(baseUrl, authToken, projectId, syncTimeout)`
  constructs a standalone C++20 `Host` backed directly by the HTTP tRPC
  transport without requiring a `HostClient`.

## Build and test

Configure reusing the cached FetchContent sources from `graph-runner` and the
local Qt 6 / ICU installations:

```bash
cmake -S native/host -B native/host/build \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
  -DCMAKE_PREFIX_PATH="/opt/homebrew/opt/qt;/opt/homebrew/opt/icu4c" \
  -DFETCHCONTENT_SOURCE_DIR_GR_WASMTIME=/path/to/_deps/gr_wasmtime-src \
  -DFETCHCONTENT_SOURCE_DIR_NLOHMANN_JSON=/path/to/_deps/nlohmann_json-src \
  -DFETCHCONTENT_SOURCE_DIR_QUICKJS=/path/to/_deps/quickjs-src \
  -DFETCHCONTENT_SOURCE_DIR_SQLITE_AMALGAMATION=/path/to/_deps/sqlite_amalgamation-src \
  -DFETCHCONTENT_SOURCE_DIR_SQLITE_VEC=/path/to/_deps/sqlite_vec-src \
  -DFETCHCONTENT_SOURCE_DIR_STB=/path/to/_deps/stb-src \
  -DFETCHCONTENT_SOURCE_DIR_WGPU_NATIVE=/path/to/_deps/wgpu_native-src

cmake --build native/host/build --parallel
ctest --test-dir native/host/build --output-on-failure
```

Each Host part under this directory (`core`, `cache`, `fake`, `local`,
`providers`, `server`) is a CMake project of its own, with its own `tst_*`
tests and build directory. Configure, build and test one part alone:

```bash
cmake -S native/host/cache -B native/host/cache/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/host/cache/build --parallel
ctest --test-dir native/host/cache/build --output-on-failure
```

`npm run test:affected:native` treats each part as a project, with the
dependencies in `PROJECTS` of `scripts/test-affected-native.mjs`. A change to
`core` selects every part, and a change to `providers` selects `providers` and
`native/chat`. List what a change selects, without a build:

```bash
npm run test:affected:native -- --components native/host/core/src/lane.cpp
```

In CI the `host` job of `.github/workflows/native-graph-runner.yml` builds
and tests each selected component in its own job, in the Release, ASan and
UBSan, and TSan legs.
