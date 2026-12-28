# NodeTool Core (`native/core`)

`nodetool_core` provides the C++20 async operation, error, byte-buffer, thread-role, and worker-lane primitives shared by the native host libraries. Ten sibling packages link it directly (`net`, `datastore`, `server-session`, `media-store`, `documents`, `rows`, `providers`, `qt-bridge`, `secrets`, and `settings`), and desktop apps consume it through those modules. It depends only on C++20 and `Threads::Threads` — no Qt, QuickJS, JSON, network stack, or domain modules.

## Targets and Dependencies

| Target | Kind | Sources | Dependencies | Notes |
|---|---|---|---|---|
| `nodetool_core` | `STATIC` library | `src/lane.cpp` | `PUBLIC Threads::Threads` | `cxx_std_20`, public include dir `include/`; adds `-fexperimental-library` (compile and link) on `AppleClang` for `std::jthread` / `std::stop_token`. `AUTOMOC`, `AUTOUIC`, and `AUTORCC` are forced `OFF`. |
| `tst_core` | Executable | `tests/tst_core.cpp` | `PRIVATE nodetool_core` | Built when `BUILD_TESTING` is on (`include(CTest)` when configured top-level). |

No `ALIAS` target is defined; consumers link `nodetool_core` directly.

## Architecture and Public API

All public symbols live in `namespace nodetool` (internal helpers in `namespace nodetool::detail`).

### Headers

| Header | Purpose |
|---|---|
| `nodetool/core/result.h` | `Errc`, `Error`, `Result<T>`, `Result<void>`, `Bytes`, `Priority`, `ThreadRole`, `setThreadRole`, `Receiver`, `Task`, `Subscription`, `Op<T>`, `Completion<T>`. |
| `nodetool/core/lane.h` | `ShutdownStatus`, `Lane` priority worker pool. |
| `nodetool/core/stop_link.h` | `StopLink` (one `stop_source` stopped by up to four tokens) and `ForwardStop`, which stops a stack copy so a callback may destroy the link mid-stop. `~StopLink` blocks while another thread runs a forwarded stop, so destroy a link outside any lock a downstream callback takes. `server-session`, `rows` and `documents` use it. |
| `nodetool/core/folder_roots.h` | `FolderRoots`, a header-only set of project folders that an embedder replaces while its readers run. The graph runner names it `gr::FolderRoots`. |
| `nodetool/core/detail/thread_role.h` | Declares `detail::threadRole()` for internal guards and tests. |
| `nodetool/core/detail/tsan.h` | `NT_TSAN_RELEASE(addr)` and `NT_TSAN_ACQUIRE(addr)` macros for happens-before edges across uninstrumented Qt queues. |

### Core Types

| Type / Function | Role |
|---|---|
| `Errc` | `uint8_t` error enum with 17 codes: `NotFound`, `Conflict`, `NotGranted`, `Invalid`, `Cancelled`, `Timeout`, `Offline`, `Unauthorized`, `SignedOut`, `WrongServer`, `SchemaMismatch`, `Busy`, `Corrupt`, `Unsupported`, `WrongThread`, `ServerOwnsFolder`, `Internal`. |
| `Error` | Immutable error payload carrying `code` (default `Internal`), `message`, `subject`, `retryable`, and `unknownFields` (document paths rejected by the server for undeclared keys). |
| `Result<T>` / `Result<void>` | `[[nodiscard]]` value-or-`Error` sum type (`has_value()`, `operator bool()`, `value()`, `error()`). Accessing the inactive branch throws `std::bad_variant_access`. |
| `Bytes` | Copyable immutable byte slice pairing a `std::shared_ptr<const void>` owner with `std::span<const std::byte>`. Construct from an owned `std::vector<std::byte>` or call `Bytes::adopt(owner, view)` for zero-copy views. |
| `Priority` | Scheduling tiers ordered highest to lowest: `Interactive` (0), `Default` (1), `Background` (2). |
| `ThreadRole` / `setThreadRole()` | `thread_local` role tag (`Worker`, `Ui`, `Render`, `Realtime`, `HostLane`). Defaults to `Worker`; `Lane` sets `HostLane` on its worker threads. |
| `Receiver` | Abstract callback-thread dispatcher (`post(fn)`, `callbackThread()`, `isCurrentThread()`). Captures the constructing thread ID by default; implementations (such as `nodetool_qt_bridge`) must drop queued thunks when their target dies. |
| `Completion<T>` | Copyable, thread-safe producer endpoint. Creates a single-consumer `Op<T>` via `operation()`, resolves it via `complete()` or `cancel()`, and exposes `stopToken()` and `weakState()`. |
| `Op<T>` | `[[nodiscard]]` move-only async handle consumed once via `wait(stop_token) &&`, `then(receiver, fn) &&`, or module-internal `forward(fn) &&` (runs `fn` inline on the completing thread; must not block). |
| `Task` | `[[nodiscard]]` move-only handle returned by `Op<T>::then()`. Supports `cancel()` and `pending()`. |
| `Subscription` | `[[nodiscard]]` move-only RAII token wrapping `std::shared_ptr<void>`. Publishers keep weak pointers, so destroying the token stops delivery. |
| `Lane` | Non-copyable bounded priority thread pool backed by `std::jthread`. Exposes `workThreads(cores)` (`clamp(cores / 2, 2, 4)`), `submit<T>(priority, fn)`, `post(priority, fn)`, `stop()`, `shutdown(deadline)`, and `liveThreads()`. |
| `ShutdownStatus` | `Complete` when all lane workers exited and joined before the deadline; `TimedOut` otherwise. |

## Ownership, Threading, and Lifecycle

Follow [native/core/AGENTS.md](AGENTS.md) and [native/AGENTS.md](../AGENTS.md). Key invariants enforced by the code:

- **Blocking wait guard:** `Op<T>::wait()` is valid only on `ThreadRole::Worker`. Calling it on `Ui`, `Render`, `Realtime`, or `HostLane` trips an `assert` in debug builds and returns `Errc::WrongThread` (while cancelling and silencing the op) in release builds.
- **Task thread affinity:** `Task` belongs to its `Receiver`'s `callbackThread()`. Destroying or reassigning a `Task` on another thread asserts in debug builds (`!NDEBUG`).
- **Cancellation vs. silencing:** `Task::cancel()` requests stop on the producer's `std::stop_source` and delivers `Errc::Cancelled` to the callback (even if the producer already completed before delivery). Destroying a `Task` or dropping an unconsumed `Op<T>` silences delivery, destroys the callback and result outside `OpState::mutex`, and requests stop.
- **At-most-once delivery and receiver lifetime:** `Completion<T>::complete()` ignores duplicate calls. `OpState` holds `std::weak_ptr<Receiver>`, so a thunk posted to a destroyed receiver does not run and `Task::pending()` becomes `false`.
- **Lane priority, reservation, and queue bounds:** `Lane` drains `Interactive`, then `Default`, then `Background` in FIFO order per tier. When `threads > 1`, `Background` jobs start only while `busy < threads - 1`, keeping at least one worker free for `Interactive` and `Default` work. Enqueueing fails with retryable `Errc::Busy` when total queued depth reaches `1024`, or `256` for `Background` jobs; enqueueing after `stop()` fails with `Errc::Cancelled`.
- **Lock-free user destruction:** `Lane` resets finished jobs outside its queue mutex, and `Lane::stop()` cancels queued and active jobs after releasing the lock. Exceptions thrown by `submit()` callables are caught and completed as `Errc::Internal`.
- **Bounded shutdown and retention:** `Lane::shutdown(deadline)` reserves `min(remaining / 2, 2 ms)` for wakeup and join, dispatches job cancellation on a dedicated thread, and waits for a thread-exit notifier that fires only after every user `thread_local` destructor on each worker and cancellation thread finishes. Joinable handles live in `Lane::Handles` (separate from `State` to avoid ownership cycles). `~Lane()` runs `shutdown(now + 20 ms)` and, on timeout, transfers `Handles` to a cleanup thread that joins them once exit completes (or detaches them cleanly if cleanup-thread creation fails).

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_core)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../core"
        "${CMAKE_CURRENT_BINARY_DIR}/nodetool_core" EXCLUDE_FROM_ALL)
endif()

target_link_libraries(my_module PUBLIC nodetool_core)
```

### Submitting work to a `Lane`

```cpp
#include "nodetool/core/lane.h"
#include <chrono>

using namespace nodetool;

Lane lane(Lane::workThreads());

// On a Worker thread: block until done or cancelled.
auto syncResult = lane.submit<int>(Priority::Default, [](std::stop_token stop) -> Result<int> {
    if (stop.stop_requested()) return Error{Errc::Cancelled, "cancelled", {}};
    return 42;
}).wait();

// On a UI/event-loop thread: deliver onto a Receiver and keep the Task alive.
Task task = lane.submit<int>(Priority::Interactive, [](std::stop_token) -> Result<int> {
    return 7;
}).then(myReceiver, [](Result<int> result) {
    if (!result) { /* inspect result.error().code */ }
});

auto status = lane.shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
```

## Build and Test

Standalone configure, build, and test from the repository root:

```bash
cmake -S native/core -B native/core/build -DCMAKE_BUILD_TYPE=Debug -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/core/build
ctest --test-dir native/core/build --output-on-failure
```

Sanitizer builds:

```bash
# ASan + UBSan
cmake -S native/core -B native/core/build-asan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=address,undefined"
cmake --build native/core/build-asan && ctest --test-dir native/core/build-asan --output-on-failure

# TSan
cmake -S native/core -B native/core/build-tsan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer" \
  -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=thread"
cmake --build native/core/build-tsan && ctest --test-dir native/core/build-tsan --output-on-failure
```

Repo-level checks (respects `NODETOOL_CORE_BUILD_DIR`, defaulting to `native/core/build`):

```bash
npm run test:affected:native -- --build core=native/core/build
npm run lint:native -- --build native/core/build
```

### Test Coverage (`tst_core`)

CTest registers 6 tests:

- `core`: runs 13 cases (`callbacks`, `silence`, `cancel`, `receiver`, `wait-stop`, `priority`, `reserved`, `busy`, `ui`, `bytes`, `lane-drop`, `stop-link`, `stop-link-threads`) covering at-most-once delivery, cancellation/silencing, weak receiver expiry, `< 20 ms` stop wakeup, strict priority + FIFO, background worker reservation, 256/1024 queue limits, `< 200 us` UI `submit+then`, `Bytes::adopt` and `NT_TSAN_*` macros, destructor join of idle workers, a `StopLink` destroyed by a downstream callback during its forwarded stop, a link dropped on a second thread while a forward runs, and two linked tokens fired at once. The `Core` job in `.github/workflows/native-realtime.yml` runs `stop-link`, `stop-link-threads` and `lane-drop` under ASan with UBSan and under TSan.
- `core_task_wrong_thread`: verifies the debug `SIGABRT` assertion when destroying a `Task` off its receiver thread.
- `core_wait_wrong_thread_{Ui,Render,Realtime,HostLane}` (4 tests): verify that `Op::wait()` aborts in debug builds and returns `Errc::WrongThread` in release builds on each non-worker `ThreadRole`.

## Related

- [native/core/AGENTS.md](AGENTS.md) — module dependency boundary rules
- [native/AGENTS.md](../AGENTS.md) — native ownership, threading, sanitizer, and lint rules
- [native/.clang-tidy](../.clang-tidy) — clang-tidy checks applied by `npm run lint:native`
- [docs/plans/native-apps/architecture-review.md](../../docs/plans/native-apps/architecture-review.md) — flat native module layout (`T5`)
- [docs/plans/native-apps/host-interface-native.md](../../docs/plans/native-apps/host-interface-native.md) — native host interface specification
- Direct sibling consumers: [qt-bridge](../qt-bridge/README.md), [net](../net/README.md), [datastore](../datastore/README.md), [server-session](../server-session/README.md), [media-store](../media-store/README.md), [documents](../documents/README.md), [rows](../rows/README.md), [providers](../providers/README.md), [secrets](../secrets/README.md), [settings](../settings/README.md)
