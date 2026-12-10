# native/daemon

`nodetool-daemon` is the local data owner for native NodeTool applications and
the provider sidecar. It holds the single writer lock on the local SQLite
database, serves documents, rows, assets, projects, settings, and encrypted
secrets over a same-user Unix domain socket (or named pipe), and coordinates
database migrations through `nodetool-migrate`.

## Layout

- `wire/` — wire version 1 frame codec, error codes, path helpers, and message
  vocabulary (`nodetool_daemon_wire`).
- `client/` — C++ client library (`nodetool_daemon_client`) implementing
  discovery, auto-start, reconnect, and the `Documents`, `Rows`, `Assets`,
  `Settings`, and `Secrets` service interfaces.
- `server/` — the `nodetool-daemon` executable, capability grants, SQLite read
  and write stores, asset management, and encrypted secret storage.
- `tests/` — wire protocol, fault-injection, text version, and server-parity
  tests.

## Build and test

```bash
cmake -S native/daemon -B native/daemon/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build native/daemon/build
ctest --test-dir native/daemon/build --output-on-failure
```

Pass `-DNODETOOL_DAEMON_SANITIZE=ON` for ASan/UBSan or
`-DNODETOOL_DAEMON_TSAN=ON` for ThreadSanitizer.
