# Settings (`nodetool_settings`)

`native/settings` is a C++20 static library that exposes the `nodetool::Settings` async interface for reading and writing catalog settings and saved per-tool approval rules (`ToolRule::Ask` and `ToolRule::AlwaysAllow`). It provides three backends behind one interface: a local service-module adapter (`settings::module`), a server tRPC adapter (`settings::server`), and a thread-safe in-memory fake (`settings::memory`).

Consumers are `native/chat-local` (`HostProviderChatBackend` for tool approval persistence and `TestAppHost`) and `native/timeline` (`TimelineHost` and `ProviderSettings`). The library is Qt-free (`CMAKE_AUTOMOC OFF`), QuickJS-free, and SQLite-free; public headers depend only on `nodetool_core` while `nodetool_server_session` and `nlohmann_json` stay `PRIVATE`. Secret values are out of scope here and live in `native/secrets`.

## Targets & Dependencies

`CMakeLists.txt` requires CMake 3.28+, builds C++20 with `-Wall -Wextra` on non-MSVC compilers, and defines no `ALIAS` targets.

| Target | Kind | Dependencies | Sources |
|---|---|---|---|
| `nodetool_settings` | `STATIC` library | `PUBLIC`: `nodetool_core`<br>`PRIVATE`: `nodetool_server_session`, `nlohmann_json::nlohmann_json` | `src/settings.cpp` |
| `tst_settings` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_settings`, `nodetool_server_session`, `nlohmann_json::nlohmann_json` | `tests/tst_settings.cpp` |

When configured standalone, `CMakeLists.txt` adds `../core` (if `nodetool_core` is missing), adds `../server-session` with `EXCLUDE_FROM_ALL` and `BUILD_TESTING OFF` (if `nodetool_server_session` is missing), and fetches `nlohmann_json` v3.11.3 via `FetchContent` (`EXCLUDE_FROM_ALL`) if absent.

## Architecture & Public API

The single public header is `include/nodetool/settings/settings.h`. Interface types and callback aliases live in `namespace nodetool`; backend factories and `MemoryStore` live in `namespace nodetool::settings`.

| Symbol | Kind | Responsibility |
|---|---|---|
| `ToolRule` | `enum class : std::uint8_t` | `Ask` (`"ask"`) or `AlwaysAllow` (`"always_allow"`). |
| `Settings` | Abstract interface | Async facade with `list()`, `update(values)`, `alwaysAllowed()`, and `setToolRule(name, rule)`. |
| `ModuleCall` | `std::function` alias | `Op<Bytes>(std::string procedure, std::string input, Priority priority)` — matches `Datastore::writeCaller()`. |
| `SettingsCall` | `std::function` alias | `Op<std::string>(std::string procedure, std::string input, bool mutation)` — matches `ServerSession::callTrpc()`. |
| `settings::module(ModuleCall)` | Factory | Local backend calling `settings.*` procedures on a module instance at `Priority::Interactive`. |
| `settings::server(SettingsCall)` | Factory | Server backend calling tRPC procedures through a caller-supplied transport callback. |
| `settings::server(std::shared_ptr<session::ServerSession>)` | Factory | Server backend bound to a shared `ServerSession`. A null session fails every call with `Errc::Invalid` (`"settings session is null"`). |
| `settings::MemoryStore` / `memoryStore()` | Opaque state + factory | Shared in-memory backing store (`values` map and `alwaysAllow` set) used to simulate persistence across restarts. |
| `settings::memory(std::shared_ptr<MemoryStore>)` | Factory | In-memory `Settings` implementation backed by `MemoryStore` on a dedicated 1-thread `Lane`. |

### Procedure & Wire Mapping

| `Settings` method | `settings::module` (`Priority::Interactive`) | `settings::server` (tRPC) | `settings::memory` |
|---|---|---|---|
| `list()` | `settings.list`, input `{}` | `settings.list` (`mutation = false`), input `{}` | Returns `{"settings":[{"env_var":k,"value":v,"is_secret":false}, ...]}`. |
| `update(values)` | `settings.update`, input `{"settings": values}` | `settings.update` (`mutation = true`), input `{"settings": values}` | Upserts each key/value pair into `MemoryStore::values`. |
| `alwaysAllowed()` | `settings.toolRules`, input `{}`; reads `alwaysAllow` string array | `settings.toolPermissions.list` (`mutation = false`), input `{}`; collects `rule == "always_allow"` from `groups[].tools[]` into a sorted `std::set` | Returns sorted `MemoryStore::alwaysAllow`. |
| `setToolRule(name, rule)` | `settings.setToolRule`, input `{"name": name, "rule": "always_allow"\|"ask"}`; reads `alwaysAllow` | `settings.toolPermissions.set` (`mutation = true`), same input; collects sorted `always_allow` tools from `groups` | Inserts or erases `name` in `MemoryStore::alwaysAllow`, returns sorted list. |

### Validation & Error Propagation

- **Empty tool names**: `setToolRule("", rule)` fails immediately across all three backends with `Errc::Invalid` (`subject = "name"`) without calling the transport or lane.
- **Reply validation**: `module` and `server` parse replies non-throwingly with `nlohmann::json::parse`. Malformed JSON, a module reply lacking an `alwaysAllow` array, or a server reply lacking `groups` returns `Errc::Corrupt`. Non-string entries in `alwaysAllow` are ignored.
- **Backend error passthrough**: Errors from the underlying module or server (such as `Errc::Unauthorized` when attempting to write a host-configured key, `Errc::NotFound`, or `Errc::Offline`) propagate unchanged.

## Ownership, Threading & Lifecycle

Follow [native/AGENTS.md](../AGENTS.md). Key rules enforced in `src/settings.cpp`:

- **Thread safety**: All `Settings` implementations are thread-safe. `ModuleSettings` and `ServerSettings` store an immutable callable that callers must keep thread-safe. `MemorySettings` serializes jobs on an internal 1-thread `Lane` and protects `MemoryStore::values` and `MemoryStore::alwaysAllow` with `MemoryStore::mutex`, allowing multiple `MemorySettings` instances to share one `MemoryStore` concurrently.
- **Execution thread & UI discipline**: Operations run on the backend's lane rather than the calling thread (except immediate validation failures such as an empty tool name or null `ServerSession`, which return a pre-failed `Op`). Reply JSON parsing runs inline on the backend's completing thread via `Op::forward()`. On UI, render, realtime, or host-lane threads, attach `.then(receiver, fn)` instead of calling `.wait()`.
- **Cancellation propagation**: `ModuleSettings` and `ServerSettings` bridge the outer `Completion`'s `std::stop_token` to the inner backend `Op` via `std::stop_callback`, so calling `Task::cancel()` or dropping an unconsumed `Op` cancels the in-flight module or tRPC call.
- **Ownership**: Factories return `std::unique_ptr<Settings>`. `settings::server(std::shared_ptr<ServerSession>)` retains a shared reference to the session so domain modules share one connection pool and auth coordinator. `settings::memory(std::shared_ptr<MemoryStore>)` shares `MemoryStore` so a later `Settings` instance reads rows written by an earlier one.
- **Shutdown**: `~MemorySettings()` calls `m_lane.shutdown(now + 2s)` to drain its single worker thread. `ModuleSettings` and `ServerSettings` own no threads; callers shut down the underlying `Datastore` or `ServerSession` separately.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_settings)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../settings"
                     "${CMAKE_CURRENT_BINARY_DIR}/nodetool_settings" EXCLUDE_FROM_ALL)
endif()

target_link_libraries(my_target PRIVATE nodetool_settings)
```

### C++

```cpp
#include "nodetool/settings/settings.h"

#include <memory>
#include <string>
#include <vector>

using namespace nodetool;

// Local datastore backend:
// auto settings = settings::module(datastore->writeCaller());
//
// Remote server backend:
// auto settings = settings::server(serverSession);
//
// In-memory fake shared across simulated restarts:
auto store = settings::memoryStore();
std::unique_ptr<Settings> settings = settings::memory(store);

// On a ThreadRole::Worker thread (use .then(receiver, ...) on UI threads):
auto updated = settings->update({{"FONT_PATH", "/usr/share/fonts"}}).wait();
auto allowed = settings->setToolRule("web_fetch", ToolRule::AlwaysAllow).wait();
if (allowed) {
    const std::vector<std::string>& tools = allowed.value();
    // tools contains "web_fetch"
}
```

## Build & Test

Configure, build, and run the 6 settings CTest cases standalone from the repository root (filtering with `-R '^settings_'` skips the `core` tests brought in by `../core`):

```bash
cmake -S native/settings -B native/settings/build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/settings/build
ctest --test-dir native/settings/build -R '^settings_' --output-on-failure
```

Sanitizer builds:

```bash
# ASan + UBSan
cmake -S native/settings -B native/settings/build-asan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/settings/build-asan
ctest --test-dir native/settings/build-asan -R '^settings_' --output-on-failure

# TSan
cmake -S native/settings -B native/settings/build-tsan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer"
cmake --build native/settings/build-tsan
ctest --test-dir native/settings/build-tsan -R '^settings_' --output-on-failure
```

After C++ changes, run affected tests and static analysis from the repository root:

```bash
npm run test:affected:native
npm run lint:native -- --build native/settings/build
```

### Test Cases (`tst_settings`)

All cases run with a 60 s CTest timeout:

| CTest Name | Coverage |
|---|---|
| `settings_module` | `settings::module` procedure names, `setToolRule` (`AlwaysAllow` and `Ask`), `alwaysAllowed`, empty-name `Errc::Invalid`, `update`, and `list`. |
| `settings_corrupt` | Missing `alwaysAllow` mapped to `Errc::Corrupt`; module `Errc::Unauthorized` error passthrough. |
| `settings_server` | `settings::server(SettingsCall)` parsing `groups[].tools[]`, filtering `always_allow`, and marking `settings.toolPermissions.set` as a mutation. |
| `settings_session` | `settings::server(std::shared_ptr<ServerSession>)` end-to-end over a scripted `session::Transport` and clean session shutdown. |
| `settings_memory` | Rule persistence across two `settings::memory` instances sharing one `MemoryStore`. |
| `settings_concurrent` | 8 threads x 50 iterations of `setToolRule`, `alwaysAllowed`, and `update` across two `MemorySettings` instances sharing one `MemoryStore` (TSan target). |

## Related

- [native/AGENTS.md](../AGENTS.md) — ownership, threading, lifetime, sanitizer, and lint rules for all `native/` packages
- [nodetool_core](../core/README.md) — `Op<T>`, `Result<T>`, `Bytes`, `Error`, `Errc`, `Priority`, and `Lane`
- [nodetool_server_session](../server-session/README.md) — shared `ServerSession` backing `settings::server`
- [nodetool_datastore](../datastore/README.md) — local SQLite write lane providing `Datastore::writeCaller()` and `ChangeBus` events for `settings.update` / `settings.setToolRule`
- [nodetool_secrets](../secrets/README.md) — provider API keys and secret storage (kept separate from `nodetool_settings`)
- [native/chat](../chat/README.md) — consumes `Settings` for agent tool approval persistence
- [native/timeline](../timeline/README.md) — composes `Settings` in `TimelineHost` and `ProviderSettings`
- [Service Modules Plan](../../docs/plans/native-apps/service-modules.md) — shared TypeScript module architecture
- [settings-module.ts](../../packages/document-services/src/settings-module.ts) — TypeScript `settings` service module defining `tool_permissions.always_allow`
