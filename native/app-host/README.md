# nodetool_app_host

`nodetool::app::AppHost` opens the foundation services that a native app
uses. It has two modes:

- **Local.** One `Datastore` on a data folder holds `writer.lock`. The local
  backends of `Documents`, `Rows`, `MediaStore`, `Settings` and `Secrets` use
  it. No Node.js server is necessary. `LocalOptions::readOnly` opens without
  `writer.lock` and without the write module, on a read-only SQLite handle,
  for an app that found the lock held (`Errc::Busy`).
- **Remote.** One `ServerSession` serves the server backends of the same
  services. A caller can lend its own session with
  `RemoteOptions::session`. `RemoteOptions::extraHeaders` goes to the
  session that `AppHost` creates (`SessionOptions::extraHeaders`).

The timeline's `TimelineHost` wraps `AppHost` and adds its change client.
The node editor's `EditorHost` wraps it and adds `EditorRpc`. See
[the node editor migration plan](../../docs/plans/native-apps/node-editor-migration.md)
(decision D2).

## Ownership and threads

- Callers hold an `AppHost` by `std::shared_ptr`. It is thread-safe after
  construction. A mutex guards the service handles.
- `shutdown()` joins worker lanes. Call it off the UI thread. Use
  `retireAsync(host)` to shut a host down on a helper thread.
- `shutdown()` stops `Rows` and `Documents` first, then the `Datastore` or
  the owned `ServerSession`. The `MediaStore` shuts down on its own thread
  when its last user releases it.

## Build and test

```bash
cmake -S native/app-host -B native/app-host/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build native/app-host/build --target tst_app_host
QT_QPA_PLATFORM=offscreen ctest --test-dir native/app-host/build -R app_host
```

`tst_app_host` covers a local open, writer-lock contention, a `readOnly` open
beside the lock holder, a remote open
against a loopback server, a borrowed session, and shutdown within its
deadline.
