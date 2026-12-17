# nodetool_datastore

Shared local SQLite datastore foundation for native NodeTool apps (`native/datastore`). It owns cross-process single-writer locking (`WriterLock`), local write schema verification, dedicated serial QuickJS guest lanes for writes and reads (`WriteLane`, `ReadLane`), and an in-process mutation notification bus (`ChangeBus`), combined under `Datastore`.

Consumers are `nodetool_documents_local` (`LocalDocuments`), `nodetool_rows_local` (`LocalRows`), `settings::module` (via `Datastore::writeCaller()`), and native app hosts (`native/timeline`, `native/chat`). The library is Qt-free (`CMAKE_AUTOMOC/AUTOUIC/AUTORCC OFF`), network-free (`NODETOOL_GRAPH_RUNNER_ENABLE_HTTP OFF` in standalone builds), and keeps QuickJS and SQLite strictly `PRIVATE` so callers depend only on `nodetool_core`.

## Targets & Dependencies

No `ALIAS` targets are defined. Standalone builds add `../core` and `../graph-runner` with `EXCLUDE_FROM_ALL` if not already present.

| Target | Kind | Dependencies | Purpose |
| --- | --- | --- | --- |
| `nodetool_datastore` | `STATIC` library | `PUBLIC`: `nodetool_core`<br>`PRIVATE`: `nodetool_graph_runner`, `gr_sqlite`, `nlohmann_json::nlohmann_json`, `Threads::Threads` | Core library (`writer_lock.cpp`, `change_bus.cpp`, `datastore.cpp`), C++20, `-Wall -Wextra` on non-MSVC |
| `datastore_compile_module` | Executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_graph_runner` | Compiles bundled JS into QuickJS bytecode (`compile --bundle <x.js> --out <x.bin>`) |
| `datastore_write_module_bundle` | Custom target (`BUILD_TESTING`) | `datastore_compile_module`, `node` | Builds `modules/documents.bin` and `documents.manifest.json` via `../graph-runner/guest/modules/documents/build.mjs` |
| `datastore_read_module_bundle` | Custom target (`BUILD_TESTING`) | `datastore_compile_module`, `node` | Builds `modules/reads.bin` and `reads.manifest.json` via `../graph-runner/guest/modules/reads/build.mjs` |
| `tst_datastore` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_datastore`, `gr_sqlite`, `nlohmann_json::nlohmann_json`, `Threads::Threads`; depends on both module bundle targets | Runs 9 CTest cases against built bytecode modules (`NODETOOL_DATASTORE_MODULE_DIR`) |

## Architecture & Public API

All public symbols live in `namespace nodetool::datastore` and reuse `Op<T>`, `Result<T>`, `Bytes`, `Error`, `Errc`, `Priority`, `Receiver`, `Subscription`, and `ShutdownStatus` from `nodetool_core`.

| Header | Public Types & Functions | Responsibility |
| --- | --- | --- |
| `include/nodetool/datastore/writer_lock.h` | `WriterLock` (`kFileName = "writer.lock"`, `acquire`, `release`, `isLocked`, `path`) | Move-only RAII exclusive advisory OS lock on `<dbDir>/writer.lock` |
| `include/nodetool/datastore/change_bus.h` | `ChangeEvent`, `ChangeBus` (`subscribe`, `publish`, `subscriberCount`) | Thread-safe in-process change pub/sub dispatched asynchronously via `Receiver::post()` |
| `include/nodetool/datastore/datastore.h` | `hasLocalWriteSchema`, `LaneStats`, `WriteLaneOptions`, `WriteLane`, `ReadLaneOptions`, `ReadLane`, `DatastoreOptions`, `Datastore` | Schema check, serial QuickJS guest lanes, migrations, RPC dispatch, and unified lifecycle |

### Lock File Protocol (`<dbDir>/writer.lock`)

- **POSIX**: opens with `O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW` (`0600`), verifies `S_ISREG`, and acquires `flock(LOCK_EX | LOCK_NB)`. Symlinks (`ELOOP`) and non-regular files fail with `Errc::Invalid` (subject `"writer_locked"`).
- **Windows**: opens with `FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE` and `FILE_FLAG_OPEN_REPARSE_POINT`, rejects reparse points, directories, and non-disk handles, and locks a 1-byte sentinel at offset `0x40000000` via `LockFileEx(LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY)`. Keeping the lock byte outside `[0, 4096)` lets contending processes read holder diagnostics on `ERROR_LOCK_VIOLATION` and matches `packages/config/src/writer-lock.ts`.
- **Holder metadata and contention**: successful acquisition writes JSON (`pid`, `acquiredAtMs`, optional `instanceId` and `appName`). Contenders receive `Errc::Busy` (`subject = "writer_locked"`, `retryable = false`) formatted with the holder's `appName` and `pid` when available.
- **Inode retention**: `release()` truncates metadata to 0 bytes, unlocks, and closes the descriptor without unlinking the file so concurrent contenders synchronize on the same inode. Process crashes or `SIGKILL`/`TerminateProcess` release the OS lock immediately.

### Schema Verification & Guest Lanes

- **Schema guard**: `hasLocalWriteSchema(database)` opens SQLite read-only (`SQLITE_OPEN_READONLY`) with UTF-8 path encoding and checks `PRAGMA table_info(document_mutations)` for all 9 columns: `id`, `kind`, `document_id`, `mutation_id`, `result_updated_at`, `schema_version`, `stripped_json`, `left_file_json`, `created_at`. If missing, `Datastore::open` still succeeds (allowing `ReadLane` if configured), and write calls fail with `Errc::SchemaMismatch`.
- **`WriteLane`**: one thread (`ThreadRole::HostLane`, via `gr::runOnModuleStack`) that lazy-loads `documents.bin` + `documents.manifest.json` (default 512 MiB heap) on the first call with read-write SQLite (`SqliteGrant{database, false}`) and `projectFolders`. Requests run serially across 3 `Priority` queues (`Interactive`, `Default`, `Background`).
- **`ReadLane`**: one thread (`ThreadRole::HostLane`) that eager-loads `reads.bin` + `reads.manifest.json` (default 256 MiB heap) upon `open` with SQLite `query_only` (`SqliteGrant{database, true}`).
- **Bundle loading & path defaults**: inline `writeBytecode`/`readBytecode` take precedence over `writeModuleDir`/`readModuleDir`. When `DatastoreOptions::database` is empty and `dataDir` is set, the database path defaults to `dataDir / "nodetool.sqlite3"`.
- **Manifest validation & errors**: both lanes parse `gr::ModuleManifest` on `open`; unlisted procedures fail immediately with `Errc::Unsupported`. Guest error codes map to `Errc` (`Cancelled`, `Invalid`, `NotFound`, `NotGranted`, `Conflict`, `Unauthorized`, `Unsupported`, fallback `Internal`). On `Conflict`, `WriteLane` copies `data.currentUpdatedAt` from the guest error JSON into `Error::subject`.
- **Read-only open**: `DatastoreOptions::readOnly` skips `writer.lock` and the write module and opens only the `ReadLane`, whose SQLite handle is read-only. Write calls fail with `Errc::NotGranted`. An app uses it after `open` failed with `Errc::Busy`, so the lock holder keeps the single writer role.
- **Migrations**: `Datastore::migrateDatabase` and `migrateDatabaseApplied` (worker threads only) create missing parent directories, acquire `writer.lock` under `instanceId = "migrate"`, run the write module's `migrate` procedure at `Priority::Interactive`, shut down the temporary `WriteLane` (5 s deadline), and return the count of applied migrations.

### Commit-Path `ChangeBus` Publication

`WriteLane` holds a `std::weak_ptr<ChangeBus>` and publishes `ChangeEvent` records when mutating procedures succeed:

- **`settings.setToolRule`**: emits `kind = "setting"`, `id = "tool_permissions.always_allow"`, `change = "updated"`.
- **`settings.update`**: emits one `"updated"` event per key in `input.settings`, or a kind-wide `"resync"` if absent.
- **`save` / `*.save`**: emits `"updated"` (skips replayed writes where `output.replayed == true`).
- **`create` / `*.create`**: emits `"created"`.
- **`remove` / `delete` / `*.remove` / `*.delete`**: if the manifest exposes `load`, queries the document before deletion (normalizing `sketch` to `image_document`) to populate `projectId`, then emits `"deleted"`.
- **Fallback and attribution**: non-`setting` mutations missing `projectId` degrade to a kind-wide `"resync"` (`id` and `projectId` empty). `input.editingInstance` overrides `Datastore::instanceId()` as `writerInstanceId`.

## `nodetool-migrate`

`migrate/` holds the migration helper of the daemon
([daemon plan, section 8](../../docs/plans/native-apps/daemon.md#8-schema-ownership)).
It runs the TypeScript `MigrationRunner` of `packages/models` from the
migrate-only bundle `migrate.bin`, in a process of its own.

- `nodetool-migrate --database <path> --parent-locked <instanceId>` runs only
  when the holder record of `writer.lock` names its parent process, that
  instance and that database. It takes no lock. Exit status: 0 current,
  1 failed, 2 usage, 3 refused, 4 the parent ended.
- It links `nodetool_writer_lock`, `gr_js`, `gr_sqlite` and the graph runner's
  `sqlite` capability, and not `nodetool_graph_runner`.
- `migrate/build.mjs` bundles `migrate/entry.mjs`, and
  `nodetool-migrate compile` writes the bytecode. The CMake target
  `datastore_migrate_bundle` runs both and writes
  `NODETOOL_DATASTORE_MIGRATE_DIR/migrate.bin`.
- The bundle clears a set row of `_nodetool_migration_lock` before it calls the
  runner, because the parent's `writer.lock` proves that the row's owner died.

## Ownership, Threading & Lifecycle

- **Lock directory invariant**: `WriteLane::open` rejects an unlocked `WriterLock` or one whose canonical directory differs from `options.database.parent_path()` with `Errc::Invalid`.
- **Shared lock across SQLite handles**: `Datastore::open` acquires `writer.lock` before touching SQLite and passes one `std::shared_ptr<WriterLock>` to both `WriteLane` and `ReadLane`. Each lane thread drops its reference strictly after `runtime.reset()` closes SQLite, so `writer.lock` stays held until the last SQLite handle closes (including read-only datastores and detached timed-out lanes).
- **Thread affinity**: `WriterLock` is single-thread owned (transfer across threads requires external synchronization). Only a lane's worker thread touches `gr::ModuleRuntime`. `WriteLane`, `ReadLane`, `Datastore`, and `ChangeBus` are thread-safe.
- **`ChangeBus` locking**: `m_state->mutex` guards the subscriber list. `publish()` snapshots live `Receiver` and `SubscriberEntry` pointers under the mutex and calls `Receiver::post()` strictly outside it, so re-entrant subscribe/unsubscribe inside callbacks cannot deadlock. Destroying a `Subscription` atomically clears `alive` (silencing already-queued thunks) and removes its slot; `SubscriptionLifetime` holds a `std::weak_ptr<ChangeBus::State>`, so subscriptions outliving `ChangeBus` unregister safely. Destroying `Receiver` also halts delivery.
- **Shutdown order & timeouts**: `Datastore::shutdown(deadline)` is idempotent, rejects new calls with `Errc::Cancelled`, and shuts down `ReadLane` before `WriteLane`. Each lane calls `canceller->shutdown()`, cancels queued jobs with `Errc::Cancelled`, and waits until `deadline`; on `ShutdownStatus::TimedOut`, the worker thread is detached while its lambda keeps `std::shared_ptr<State>` (and `WriterLock`) alive until exit. Destructors of `Datastore`, `WriteLane`, and `ReadLane` invoke `shutdown(now + 2s)`.
- **Outliving callers & cancellation**: `Datastore::writeCaller()` captures `std::shared_ptr<Datastore::Shared>` (never the `Datastore` facade) and returns `Errc::Cancelled` after shutdown. `callWrite`/`callRead` check `stop.stop_requested()` before enqueueing and bridge external `std::stop_token` requests into `gr::ModuleCancel::cancel(id)`.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_datastore)
    add_subdirectory(../datastore datastore EXCLUDE_FROM_ALL)
endif()

target_link_libraries(my_target PRIVATE nodetool_datastore)
```

### C++

```cpp
#include <nodetool/datastore/datastore.h>

#include <chrono>
#include <memory>

namespace ds = nodetool::datastore;

ds::DatastoreOptions opts;
opts.dataDir = "/path/to/data";
opts.writeModuleDir = "/path/to/modules";
opts.readModuleDir = "/path/to/modules";
opts.userId = "u1";
opts.projectFolders = {"/path/to/projects"};
opts.appName = "nodetool-timeline";

// Worker thread: create DB and apply pending migrations if needed.
if (auto migrated = ds::Datastore::migrateDatabase(opts); !migrated) {
    // handle migrated.error()
}

auto opened = ds::Datastore::open(opts);
if (!opened) {
    // Errc::Busy (subject "writer_locked") if another app holds writer.lock.
}
std::shared_ptr<ds::Datastore> store = std::move(opened).value();

auto sub = store->changes().subscribe(myReceiver, [](ds::ChangeEvent ev) {
    // runs on myReceiver's thread after local write commits
});

auto rules = store->callWrite("settings.toolRules", "{}", nodetool::Priority::Interactive).wait();
auto projects = store->callRead("projects.list", R"({"query":{}})").wait();

// Pass to settings::module(store->writeCaller()) if needed.
auto caller = store->writeCaller();

(void)store->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
```

## Build & Test

Tests require `node` on `PATH` and built workspace JS bundles under `packages/*/dist` (used by `datastore_write_module_bundle` and `datastore_read_module_bundle`).

```bash
# Release standalone build + tests
cmake -S native/datastore -B native/datastore/build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/datastore/build
ctest --test-dir native/datastore/build --output-on-failure

# ASan + UBSan
cmake -S native/datastore -B native/datastore/build-asan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
  -DCMAKE_C_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer"
cmake --build native/datastore/build-asan
ctest --test-dir native/datastore/build-asan --output-on-failure

# TSan
cmake -S native/datastore -B native/datastore/build-tsan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
  -DCMAKE_C_FLAGS="-fsanitize=thread -fno-omit-frame-pointer" \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer"
cmake --build native/datastore/build-tsan
ctest --test-dir native/datastore/build-tsan --output-on-failure
```

From the repository root, run `npm run test:affected:native` to build and execute affected native tests, and `npm run lint:native -- --build native/datastore/build` for clang-tidy checks against `compile_commands.json`.

### Test Coverage (`tst_datastore`)

`tests/tst_datastore.cpp` compiles all public headers with `#define emit` active to verify Qt macro safety and registers 9 CTest cases (120 s timeout each):

- **`datastore_writer_lock_basic`**: empty-path rejection, JSON lock metadata, idempotent `release()`, inode preservation, move construction and assignment.
- **`datastore_writer_lock_contention`**: in-process and cross-process contention (`Errc::Busy`, `"writer_locked"`, `retryable = false`, `appName`/PID formatting).
- **`datastore_writer_lock_crash`**: immediate lock recovery after child `_Exit` and hard termination (`SIGKILL` / `TerminateProcess`).
- **`datastore_writer_lock_symlink`**: rejects symlinked, dangling-symlink, and directory `writer.lock` paths without modifying target files.
- **`datastore_change_bus_basic`**: multi-subscriber delivery, unsubscribe silencing queued thunks, destroyed `Receiver`, re-entrant unsubscribe inside callbacks.
- **`datastore_change_bus_concurrent`**: 4 publisher threads concurrent with subscriber churn and receiver-thread affinity checks.
- **`datastore_datastore_open`**: `NotFound` before migration, `migrateDatabaseApplied`, write/read RPCs, commit-path `ChangeEvent` delivery, `writeCaller()`, `Unsupported` procedure refusal, single-app contention, read-only datastore lock retention, a `readOnly` open beside the lock holder (reads work, writes fail `Errc::NotGranted`), shared `WriterLock` across both lanes, and reopen persistence.
- **`datastore_datastore_schema`**: rejects unlocked or mismatched-directory `WriterLock`, verifies UTF-8 paths (`café-utf8`), and refuses writes with `Errc::SchemaMismatch` when `document_mutations` is missing.
- **`datastore_datastore_cancel`**: pre-stopped `std::stop_token` fast fail without SQLite mutation, synchronous external cancellation of a queued write blocked behind an external SQLite transaction, and 40-iteration concurrent `ReadLane` cancellation stress.

## Related

- [Native C++ & Qt Agent Rules](../AGENTS.md) — ownership, threading, sanitizer, and lint requirements
- [nodetool_core](../core/README.md) — `Op<T>`, `Result<T>`, `Bytes`, `Receiver`, `Subscription`, and `Lane`
- [nodetool_graph_runner](../graph-runner/README.md) — QuickJS `ModuleRuntime`, SQLite host, and service module bundles
- [nodetool_documents](../documents/README.md) — `LocalDocuments` built on `Datastore` writes and `ChangeBus`
- [nodetool_rows](../rows/README.md) — `LocalRows` built on `Datastore` reads and `ChangeBus`
- [nodetool_settings](../settings/README.md) — `settings::module` wired through `Datastore::writeCaller()`
- [nodetool_server_session](../server-session/README.md) — remote backend counterpart (`Session`, `Transport`, `ChangeFeed`)
- [packages/config/src/writer-lock.ts](../../packages/config/src/writer-lock.ts) — Node.js writer-lock implementation sharing the `<dbDir>/writer.lock` protocol
- [Native C++ Host Interface](../../docs/plans/native-apps/host-interface-native.md) — overall Host design
- [Service Modules](../../docs/plans/native-apps/service-modules.md) — QuickJS guest module manifest and loader specification
