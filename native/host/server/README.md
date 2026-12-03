# Server media Host

[M2 media backend](../../../docs/plans/native-apps/host-interface-native.md#73-server-and-a-shared-folder).
`server::open` is a worker-thread factory. It returns a thread-safe `Host`.
Public options and transport seams use standard C++ types.

Work performs authorization, JSON parsing, path checks and cache writes.
Authorization is single-flight. Net owns a Qt event loop, HTTP manager and
replies. Transfers are admitted by priority and acknowledge bounded buffers
before reading more. Net performs no file I/O and waits on no Host operation.
A timed-out shutdown retains thread state for a later shutdown retry.

Folder proof uses fresh nonces and the UTF-8 secret from the private instance
file. Only an exact canonical data-folder match permits `storage.localPaths`.
Paths are resolved in batches capped at the server's limit. An opened handle
must match the resolved size and truncated millisecond mtime. A changed file
or failed proof falls back to HTTP. File references always require root grants.
Granted file references open without a server lookup or folder proof.

Configure with `cmake -S native/host/server -B <build>` and build
`tst_host_cache`, `tst_host_server`, `tst_host_server_loopback`,
`tst_host_media`, `tst_host_operations` and `tst_host_fake`.
Run `ctest --test-dir <build> -LE loopback --output-on-failure` without sockets.
Tests labeled `loopback` own their local test server in the test process.
