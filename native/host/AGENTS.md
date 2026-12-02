# Native Host Module (`NodeTool.Host`)

Follow the [native ownership and sanitizer rules](../AGENTS.md) and
[Qt Quick performance](../ui_primitives/PERFORMANCE.md). The
[host interface plan](../../docs/plans/native-apps/host-interface.md) defines
the contract this module exposes to QML apps. See the [README](README.md) for
build and test commands.

- `HostClient`, `HostDbModel`, `HostCallResult`, and the `NodeTool.Host` QML
  singletons live on the Qt UI thread only.
- `gr::GraphRunner::callAsync` callbacks run on the runner worker thread and
  must cross back to the UI thread through a mutex-guarded dispatch state plus
  `QMetaObject::invokeMethod(..., Qt::QueuedConnection)`. Never dereference a
  raw `this` or `QObject*` directly on a worker thread.
- Do not add global or static mutable state. Each `QQmlEngine` owns its own
  `Host` and `Db` singleton instances.
- `HostDbModel` must apply incremental row diffs (`beginInsertRows`,
  `beginRemoveRows`, `beginMoveRows`, `dataChanged` with changed roles) rather
  than resetting the whole model when rows change.
- Keep `native/host` free of any HTTP server dependency. Local SQLite access
  flows through `gr::GraphRunner::call("host.db.*", ...)` and respects
  `gr::SqliteSchemaGuard` (Decision D4).
- Run `ctest --test-dir native/host/build --output-on-failure` after C++ or
  QML changes here.
