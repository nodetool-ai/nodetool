# NodeTool Qt Bridge (`native/qt-bridge`)

`nodetool_qt_bridge` bridges Qt-free C++20 async operations from `nodetool_core` onto Qt event loops and provides an incremental, key-based diff helper for `QAbstractListModel`. `native/chat` links it directly (`nodetool_chat` and `nodetool_chat_host_backend`) to marshal `ChatClient` and `HostProviderChatBackend` completions onto Qt threads, and `native/timeline` consumes it through `native/chat`. It depends only on `nodetool_core` and `Qt6::Core` (plus `Qt6::Test` for tests) — no `Qt6::Gui`, `Qt6::Qml`, `Qt6::Quick`, network stack, or domain modules.

## Targets and Dependencies

| Target | Kind | Sources | Dependencies | Notes |
|---|---|---|---|---|
| `nodetool_qt_bridge` | `STATIC` library | `src/receiver.cpp` | `PUBLIC nodetool_core Qt6::Core` | `cxx_std_20`, public include dir `include/`, target `AUTOMOC ON` (global `AUTOMOC`/`AUTOUIC`/`AUTORCC` are `OFF`). Adds `../core` automatically when `nodetool_core` is not yet defined. |
| `tst_qt_bridge` | Executable | `tests/tst_qt_bridge.cpp` | `PRIVATE nodetool_qt_bridge Qt6::Test` | Built when `BUILD_TESTING` is on (`include(CTest)` when configured top-level). Target `AUTOMOC ON`; registered in CTest as `qt_bridge` with `QT_QPA_PLATFORM=offscreen` and `TIMEOUT 60`. |

No `ALIAS` target or QML module is defined; consumers link `nodetool_qt_bridge` directly.

## Architecture and Public API

All public symbols live in `namespace nodetool::qt` (internal key-promotion helpers live in `namespace nodetool::qt::detail`).

### Headers

| Header | Purpose |
|---|---|
| `nodetool/qt/receiver.h` | `Receiver`: thread-safe `nodetool::Receiver` adapter that queues callbacks onto a `QObject`'s owning thread. |
| `nodetool/qt/list_model_diff.h` | Header-only incremental list diff (`ListDiffResult`, `ListModelCallbacks`, `applyListDiff`, `applyListDiffWithRoles`, `TypedListModel<T>`). |

### Public Types and Functions

| Symbol | Role |
|---|---|
| `Receiver` | `final` subclass of `nodetool::Receiver`. Construct via `Receiver(QObject* target)` or `Receiver::create(QObject* target)` on `target`'s owning thread. Implements `post(std::function<void()>)`, `callbackThread()`, and `isAlive()`, and inherits `isCurrentThread()`. Passing `nullptr` creates a dead receiver (`isAlive() == false`) that silently drops posted callbacks. |
| `ListDiffResult` | Summary returned by diff functions: `inserted`, `removed`, `moved`, `updated` counts (`int`) and `bool reset`. `changed()` and `explicit operator bool()` return `true` when `reset` is set or any counter is non-zero. |
| `ListModelCallbacks` | Owning-thread-only callback table wrapping a `QAbstractListModel`'s protected hooks: `beginInsertRows`, `endInsertRows`, `beginRemoveRows`, `endRemoveRows`, `beginMoveRows` (returns `bool`), `endMoveRows`, `emitDataChanged`, `beginResetModel`, `endResetModel`. |
| `applyListDiffWithRoles(current, next, keyOf, diffRoles, ops)` | Mutates `std::vector<T>& current` to match `next` by stable key. Removes departed items in contiguous runs back-to-front, inserts contiguous new runs, emits block moves (`std::rotate` + `beginMoveRows`/`endMoveRows`), and updates changed rows where `diffRoles(oldItem, newItem)` returns `{changed, roles}` (an empty `QList<int>` means all roles). Falls back to `beginResetModel`/`endResetModel` only if keys in `current` or `next` are not unique. |
| `applyListDiff(current, next, keyOf, equal, ops, changedRoles = {})` | Convenience wrapper around `applyListDiffWithRoles` taking an equality predicate (default `std::equal_to<>`) and an optional fixed role list. |
| `TypedListModel<T>` | Thin `QAbstractListModel` base backed by `std::vector<T>`. Implements `rowCount()`, exposes `items()`, `count()`, `empty()`, `at(row)`, protected `mutableItems()`, and provides `applyDiff(...)` and `applyDiffWithRoles(...)` wired to its own protected model hooks. Subclasses only implement `data()` and `roleNames()`. |

Non-owning key types returned by `keyOf` (`std::basic_string_view`, `QStringView`, `QByteArrayView`, `QLatin1StringView`, `const char*`, `char*`) are promoted to owning types (`std::basic_string`, `QString`, `QByteArray`, `std::string`) inside internal hash sets, with transparent lookup for `std::basic_string`. Keys cannot dangle if `current` reallocates or `next` moves during diffing.

## Ownership, Threading, and Lifecycle

Follow [native/AGENTS.md](../AGENTS.md). Key invariants enforced by the implementation:

- **Construction and Qt ownership:** Construct `Receiver(target)` on `target`'s owning thread (`Q_ASSERT(QThread::currentThread() == target->thread())`). `Receiver` creates a private `ReceiverRelay` parented to `target` so Qt destroys the relay with `target`, and holds a `std::shared_ptr<State>` shared across `Receiver`, the `QObject::destroyed` connection (`std::weak_ptr<State>`), and queued drain invocations.
- **Cross-thread posting and nested event loops:** `Receiver::post(fn)` is thread-safe under `State::mutex`. It appends to `State::pending` and posts a single `QMetaObject::invokeMethod(relay, "drain", Qt::QueuedConnection)` when no drain is queued. `drain()` pops one callback, queues a continuation drain if `pending` is still non-empty, releases `State::mutex`, and runs the callback so nested `QEventLoop::exec()` calls still drain queued completions.
- **Teardown and post-destruction silence:** A `Qt::DirectConnection` on `QObject::destroyed` sets `alive = false`, clears `target` and `relay`, and swaps `pending` out so dropped closures destroy outside `State::mutex`. `~Receiver()` does the same, and disconnects `m_destroyedConnection` and calls `relay->deleteLater()` only if destruction runs on `target`'s owning thread (if the last `std::shared_ptr<Receiver>` drops on a worker thread, `target` still owns the relay). Destroying `target` inside a callback stops all remaining queued callbacks immediately.
- **`moveToThread` rebinding:** `ReceiverRelay::event()` catches `QEvent::ThreadChange`, sets `threadChanging = true`, and clears `ownerThreadId`. If `drain()` sees `QThread::currentThread() != relay->thread()` (including mid-drain), it stops on the old thread and reposts `drain` to the new thread. Both `drain()` and `callbackThread()` refresh `ownerThreadId` on the new thread so `nodetool::Task`'s debug thread-affinity check stays accurate after a move.
- **List model thread affinity:** `TypedListModel<T>`, `applyListDiff`, and `applyListDiffWithRoles` run only on the model's owning Qt thread.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_qt_bridge)
    set(prev_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../qt-bridge"
        "${CMAKE_CURRENT_BINARY_DIR}/qt-bridge" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${prev_build_testing})
endif()

target_link_libraries(my_qt_module PUBLIC nodetool_qt_bridge)
```

### Delivering `nodetool::Op<T>` onto a `QObject`

```cpp
#include "nodetool/core/lane.h"
#include "nodetool/qt/receiver.h"

#include <QPointer>

class Controller : public QObject {
    Q_OBJECT
public:
    explicit Controller(nodetool::Lane& lane, QObject* parent = nullptr)
        : QObject(parent)
        , m_lane(lane)
        , m_receiver(nodetool::qt::Receiver::create(this)) {}

    void loadCount() {
        QPointer<Controller> self(this);
        m_task = m_lane.submit<int>(nodetool::Priority::Interactive,
            [](std::stop_token) -> nodetool::Result<int> { return 42; })
            .then(m_receiver, [self](nodetool::Result<int> result) {
                if (self && result) {
                    self->handleCount(result.value());
                }
            });
    }

private:
    void handleCount(int count);
    nodetool::Lane& m_lane;
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    nodetool::Task m_task; // Destroyed on this QObject's thread before m_receiver.
};
```

### Incremental updates with `TypedListModel<T>`

```cpp
#include "nodetool/qt/list_model_diff.h"

struct Item {
    QString id;
    QString name;
    int value = 0;
};

class ItemListModel final : public nodetool::qt::TypedListModel<Item> {
    Q_OBJECT
public:
    enum Role { IdRole = Qt::UserRole + 1, NameRole, ValueRole };

    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

    nodetool::qt::ListDiffResult sync(std::vector<Item> next) {
        return applyDiffWithRoles(
            std::move(next),
            [](const Item& item) { return item.id; },
            [](const Item& a, const Item& b) -> std::pair<bool, QList<int>> {
                QList<int> roles;
                if (a.name != b.name) roles.append(NameRole);
                if (a.value != b.value) roles.append(ValueRole);
                return {!roles.isEmpty(), roles};
            });
    }
};
```

## Build and Test

Standalone configure, build, and test from the repository root:

```bash
cmake -S native/qt-bridge -B native/qt-bridge/build -DCMAKE_BUILD_TYPE=Debug -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/qt-bridge/build
ctest --test-dir native/qt-bridge/build --output-on-failure
```

CTest runs `tst_qt_bridge` (registered as `qt_bridge`) with `QT_QPA_PLATFORM=offscreen`. To invoke the binary directly on a headless host:

```bash
QT_QPA_PLATFORM=offscreen ./native/qt-bridge/build/tst_qt_bridge
```

Sanitizer builds:

```bash
# ASan + UBSan
cmake -S native/qt-bridge -B native/qt-bridge/build-asan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=address,undefined"
cmake --build native/qt-bridge/build-asan && ctest --test-dir native/qt-bridge/build-asan --output-on-failure

# TSan
cmake -S native/qt-bridge -B native/qt-bridge/build-tsan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer" \
  -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=thread"
cmake --build native/qt-bridge/build-tsan && ctest --test-dir native/qt-bridge/build-tsan --output-on-failure
```

Repo-level checks (respects `NODETOOL_QT_BRIDGE_BUILD_DIR`, defaulting to `native/qt-bridge/build`):

```bash
npm run test:affected:native -- --build qt-bridge=native/qt-bridge/build
npm run lint:native -- --build native/qt-bridge/build
```

### Test Coverage (`tst_qt_bridge`)

`tst_qt_bridge` uses `QTEST_GUILESS_MAIN` and runs 22 test slots in a single CTest case (`qt_bridge`):

- **`Receiver` delivery and lifecycle (13 slots):** delivery onto the main thread and a dedicated `QThread`, `nullptr` target drop, target destroyed before completion or while queued in the event loop, receiver destroyed while queued, `Task` destruction silencing delivery, callback destroying target mid-drain, 120-iteration concurrent completion races against target and receiver destruction, nested `QEventLoop` draining for both worker-posted and already-queued ops, `moveToThread` mid-drain rebind and repost, and `Task` destruction on a moved target's new thread.
- **List model diff (9 slots, verified under `QAbstractItemModelTester`):** empty/no-op transitions, contiguous and non-contiguous inserts and removals, role-filtered `dataChanged`, block moves and full reversals, combined insert/remove/move/update diffs, duplicate-key reset fallback, 500-row mixed diffs, and `std::string_view` keys across vector reallocation, moves, and removals.

## Related

- [native/core/README.md](../core/README.md) — `nodetool_core` (`Op<T>`, `Task`, `Receiver`, `Lane`)
- [native/chat/README.md](../chat/README.md) and [native/chat-local/README.md](../chat-local/README.md) — direct consumers (`ChatClient`, `HostProviderChatBackend`)
- [native/timeline/README.md](../timeline/README.md) — transitive consumer via `native/chat`
- [native/AGENTS.md](../AGENTS.md) — native ownership, threading, sanitizer, and lint rules
- [native/.clang-tidy](../.clang-tidy) — clang-tidy checks applied by `npm run lint:native`
- [docs/plans/native-apps/architecture-review.md](../../docs/plans/native-apps/architecture-review.md) — flat native module layout (`T4`)
- [docs/plans/native-apps/host-interface-native.md](../../docs/plans/native-apps/host-interface-native.md) — native host interface specification
