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

## Open draft asset references

A trusted native host can request `documents.draft-assets.v1` in
`ConnectOptions::want`. Use a daemon client for the editor's database and
owner. Take its `connectionGeneration()` and use that client and generation
for `registerDraftAssets`, the save request, and `releaseDraftAssets`. A
generation of zero means the client is disconnected.

Register the candidate document and await success before accepting an edit
that adds references. Use a distinct draft ID for each open draft on the
connection. Pass the UTF-8 JSON document as the payload, without wrapping it
in a request object. Registration replaces the entire previous reference set
for that draft. A failed registration leaves the previous set in place. The
daemon validates newly registered asset rows and checks that their files are
reachable. The ID is limited to 256 bytes and the payload to the negotiated
daemon payload limit.

Keep the reference set registered until the daemon confirms the save or the
draft is discarded. Issue dependent saves through `rowsWrite` or
`Client::call` with `CallOptions::connectionGeneration` set to the same generation. That check
also applies to requests queued for credit. A pinned save cannot replay onto
a replacement connection. If its reply is lost, reload the stored revision
to resolve the save's outcome. A disconnect releases every draft registration
on that connection. If the client is idle and disconnected, an unpinned
`daemon.status` call can reopen it. Re-register the current document on the new
generation before resuming edits or saves.

The helpers are opt-in. The host owns the draft lifecycle, and a standalone
file checkpoint does not publish to the daemon. The guard covers
`assets.delete`, asset row deletion through `rows.write`, and missing-row
pruning through `assets.rescan`. Direct filesystem changes and privileged raw
SQL can bypass those paths.
