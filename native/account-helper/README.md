# Account helper

`nodetool-account-helper` lets the Electron desktop app share the cloud sign-in of the node editor and the timeline. It links the native account library in [`native/account`](../account/README.md) and runs as a child process of Electron main ([`electron/src/cloudAccount.ts`](../../electron/src/cloudAccount.ts)). The design is in the [technical design](../../docs/plans/native-cloud-sync/technical-design.md), section "The Electron desktop app", decision D23.

The sign-in record is guarded by `account.lock`, which `nodetool_account` acquires with `flock` or `LockFileEx`. Node cannot take that lock, so the desktop app runs the same native library in this helper instead of maintaining a second implementation.

## Targets and files

All helper symbols live in `namespace nodetool::account_helper`. Requires CMake 3.28+ and C++20.

### CMake targets

| Target | Kind | Condition | Purpose |
|---|---|---|---|
| `nodetool_account_helper_core` | Static library | Always | Core helper, pipe transport, and data-dir lookup; links `nodetool_account` and `nlohmann_json::nlohmann_json` (`shell32`, `ole32`, `ws2_32` on Windows). |
| `nodetool-account-helper` | Executable | Always | Shipped helper using the platform keychain (or in-memory fallback). Signed on macOS with `ai.nodetool.account-helper`. |
| `nodetool-account-helper-test` | Executable | `NODETOOL_ACCOUNT_HELPER_TESTS=ON` | Unshipped test binary built with `NODETOOL_ACCOUNT_HELPER_TESTING`, `FileSecretStore`, and test env hooks. |
| `account_helper_tests` | CTest executable | `NODETOOL_ACCOUNT_HELPER_TESTS=ON` | In-process test suite ([`tests/helper.cpp`](tests/helper.cpp)). |
| `account_<suite>_tests` | CTest executables | `NODETOOL_ACCOUNT_HELPER_TESTS=ON` | Six `native/account` suites (`unit`, `session`, `cloud`, `policy`, `keychain`, `project_lock`) built against each platform's keychain store. |

### Source layout

| File | Contents |
|---|---|
| [`src/account_helper.h`](src/account_helper.h), [`src/account_helper.cpp`](src/account_helper.cpp) | `HelperOptions` and `AccountHelper`: managed policy checks, browser sign-in, local/server sign-out, periodic refresh, and protocol v2 request/transfer/socket-token dispatch. |
| [`src/pipe_transport.h`](src/pipe_transport.h), [`src/pipe_transport.cpp`](src/pipe_transport.cpp) | `PipeTransport` and `TaggedTransport`: `account::HttpTransport` over stdin/stdout JSON lines with 50 ms cancel/deadline polling and `httpCancel`. |
| [`src/data_dir.h`](src/data_dir.h), [`src/data_dir.cpp`](src/data_dir.cpp) | `sharedDataDir()`: resolves `NodeTool/native` identically to Qt `QStandardPaths` without linking Qt. |
| [`src/main.cpp`](src/main.cpp) | CLI flags, Windows binary stdio setup, `KeychainStore`/`MemorySecretStore` selection, JSON line loop, and `httpResponse` routing. |
| [`src/file_secret_store.h`](src/file_secret_store.h), [`src/file_secret_store.cpp`](src/file_secret_store.cpp) | `FileSecretStore` (`NODETOOL_ACCOUNT_HELPER_TESTING` only): folder-backed atomic credential store so multi-process tests share credentials without touching the OS keychain. |

## Behavior and data directory

- **Shared sign-in**: signs in with app name `desktop` through the system browser and a loopback redirect, matching the native Qt apps.
- **Cross-app sign-out**: ends the shared record and the server session across all three apps. `signOutLocally()` clears the local record at once; `/oauth/session/end` runs on the dedicated network thread so a slow or unreachable server never delays sign-out, and retries later using `account::endSessionRetryDelay`.
- **1-second polling**: every second (`HelperOptions::tick`, default 1000 ms) reads managed policy, `session.gen`, and `accounts.json`, so sign-ins or sign-outs in another app appear within a second. One `AccountSession` is reused per user ID so unchanged generations use the cached status without re-reading the keychain.
- **Request authorization**: authorizes desktop cloud requests, local transfer calls, and WebSocket upgrade tokens (protocol version 2). Before each send it runs the library's request rule (`authorizeRequest()`), so a sign-out in another app stops the next request at once; the ticker calls `checkGenerationFile()` to cancel in-flight requests after an external sign-out. On HTTP 401 it renews the token once under `account.lock` and retries once.
- **No refresh on read**: reading account state never renews a token. Electron's renderer receives account state and call answers, never a token or revocation handle.

### Command-line interface

```text
nodetool-account-helper --server <https-origin> [--data-dir <folder>]
```

- `--server <origin>`: canonical HTTPS origin of the cloud server. An empty or non-HTTPS value disables sign-in and emits an explanatory `state.message`.
- `--data-dir <folder>`: overrides `sharedDataDir()`. If the data directory cannot be resolved, the helper emits `fatal` and exits with code `2`.
- Closing stdin triggers shutdown: the helper closes `PipeTransport`, cancels any waiting sign-in and in-flight requests, joins all threads, and exits `0`.

### Shared data directory

The data folder is `NodeTool/native` under the platform generic data location, matching the native apps:

| Platform | Default location |
|---|---|
| Linux | `$XDG_DATA_HOME/NodeTool/native` (when absolute), otherwise `~/.local/share/NodeTool/native` |
| macOS | `~/Library/Application Support/NodeTool/native` |
| Windows | `FOLDERID_LocalAppData\NodeTool\native` (fallback `%LOCALAPPDATA%\NodeTool\native`) |

Without a working OS credential store, the helper falls back to `MemorySecretStore` and reports `keychainAvailable: false`. It then shows only accounts stored in its own memory and skips accounts from `accounts.json` that it cannot read, so the repair rule never mistakes another app's unreadable keychain entry for a sign-out.

## Protocol (version 2)

Messages are newline-delimited JSON objects on stdin and stdout (binary mode on Windows). Input lines over 1 MiB (`1 << 20` bytes), non-object JSON, and unknown message types are dropped.

### Electron main to helper

| `type` | Fields | Behavior |
|---|---|---|
| `signIn` | — | Checks policy and starts loopback OAuth flow on the sign-in thread. |
| `cancelSignIn` | — | Cancels the active sign-in attempt (or ends the session if cancelled during code exchange). |
| `signOut` | — | Signs out locally on the task thread and schedules server revocation on the network thread. |
| `reload` | — | Re-reads managed policy, invalidates cached statuses, and refreshes immediately. |
| `browserResult` | `opened` (bool) | Cancels the active sign-in with a default-browser error when `opened` is not `true`. |
| `httpResponse` | `id`, `status`, `body` | Delivers a forwarded HTTP response to `PipeTransport`. Unknown IDs are ignored. |
| `request` | `id`, `method`, `path`, `timeoutMs` (optional) | Authorizes one cloud HTTP request for the renderer. |
| `transfer` | `id`, `procedure`, `input`, `localOrigin` | Calls a procedure on the local server's `cloudTransfer` router. |
| `socketToken` | `id` | Requests an access token for a single WebSocket upgrade (D25). |
| `requestCancel` | `id` | Cancels an in-flight `request`, `transfer`, or `socketToken`. |

### Helper to Electron main

| `type` | Fields | Meaning |
|---|---|---|
| `ready` | `protocol` (`2`) | Emitted once after startup before reading stdin. |
| `state` | `state` (`signedOut`, `signingIn`, `signedIn`), `displayName`, `accountId` (empty unless signed in), `serverOrigin`, `serverEndPending`, `cloudAvailable`, `keychainAvailable`, `message` | Emitted only after the first record read and whenever any field changes. |
| `openBrowser` | `url` | Ask main to open `<origin>/oauth/authorize?...` in the user's browser. |
| `http` | `id`, `method`, `url`, `headers` (`[[name, value], ...]`), `body`, `timeoutMs`, `requiredOrigin`, and optional `request` or `transfer` (parent ID) | Forward one HTTP call through Chromium's network stack. |
| `httpCancel` | `id` | Abort a previously emitted `http` call whose deadline elapsed or whose caller cancelled. |
| `response` | `id`, `status`, `error` (`""`, `SIGNED_OUT`, `OFFLINE`, `CANCELLED`, `INVALID`, `BUSY`) | Final outcome of a `request`. |
| `transferResult` | `id`, `status` (`ok`, `signedOut`, `offline`, `refused`, `localUnavailable`, `cancelled`), `reason`, `data` | Final outcome of a `transfer`. |
| `socketTokenResult` | `id`, `token` or `error` | Access token for one WebSocket upgrade, or an error code. |
| `fatal` | `message` | Unrecoverable startup error before exiting. |

### Forwarding and validation rules

- **No network stack in helper**: Electron main executes every `http` message with `net.fetch` and replies with `httpResponse`. Main sends token-bearing requests only over HTTPS to the canonical server origin, never follows redirects, and replies with `status: 0` on refusal, failure, or timeout. Main opens `openBrowser` only for `<origin>/oauth/authorize`.
- **Cloud `request`**: carries no body or headers on `request` or `response`. The helper emits `http` with `Authorization: Bearer <token>` only and `"request": <id>`. Main sends the renderer's method, headers, and body, retains the response headers and body, and answers the helper with `status` alone. Valid methods: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`. Valid paths: 1 to 4096 printable ASCII bytes (`0x21`–`0x7e`), starting with a single `/` (not `//`), with no space, `\`, `#`, dot segments (`/./`, `/../`, trailing `/.` or `/..` before `?`), `/oauth`, or `/oauth/...`. Main applies the route allowlist. `timeoutMs` defaults to 30000 ms and clamps to 1000–120000 ms. Because a 401 renews once and re-emits `http`, main keeps the request body until `response` arrives.
- **Local `transfer`**: sends to `<localOrigin>/trpc/<procedure>`, requiring a loopback `http` origin (`account::isLoopbackHttpOrigin`), a procedure accepted by `account::LocalTransferClient::carriesToken`, and a JSON object `input`. The helper injects `origin`, `account_id`, and (for procedures reaching the cloud) `access_token`, overwriting any values the renderer passed. Its `http` messages carry `"transfer": <id>`. Main sends them only to the local server it started, with its local client token; `data` is the parsed procedure result (or `null`).
- **Concurrency and IDs**: 6 request threads (`kRequestThreads = 6`) serve `request`, `transfer`, and `socketToken`, with up to 256 queued (`kMaxQueuedRequests = 256`; overflow answers `BUSY`). Request IDs must be non-negative integers; reusing an in-flight ID answers `INVALID` (for `transfer`, `status: "refused"`, `reason: "INVALID"`).

### Wire example

Helper to main (`stdout`) on startup, followed by a `request` round trip:

```text
<- {"type":"ready","protocol":2}
<- {"type":"state","state":"signedIn","displayName":"Ada","accountId":"u1","serverOrigin":"https://api.nodetool.ai","serverEndPending":false,"cloudAvailable":true,"keychainAvailable":true,"message":""}
-> {"type":"request","id":7,"method":"GET","path":"/trpc/workflows.list"}
<- {"type":"http","id":1,"method":"GET","url":"https://api.nodetool.ai/trpc/workflows.list","headers":[["Authorization","Bearer <token>"]],"body":"","timeoutMs":30000,"requiredOrigin":"https://api.nodetool.ai","request":7}
-> {"type":"httpResponse","id":1,"status":200,"body":""}
<- {"type":"response","id":7,"status":200,"error":""}
```

## Threading, locks, and ownership

| Thread | Responsibility |
|---|---|
| Main (stdin) | Reads stdin lines, routes `httpResponse` to `PipeTransport::deliver()`, calls `AccountHelper::handle()` and `~AccountHelper()`. |
| Task (`taskThread_`, 1) | Runs policy reads, `accounts.json`/`session.gen` refreshes, keychain reads, `signOutLocally()`, and `state` emissions in order. |
| Network (`networkThread_`, 1) | Runs `endPendingSessions()` server revocation calls independently of the task queue; coalesces overlapping sign-outs via `serverEndAgain`. |
| Ticker (`tickerThread_`, 1) | Wakes every `options.tick` (1000 ms) and queues a policy + refresh task only when the task queue is empty. |
| Sign-in (`signInThread_`, 0–1) | Runs one `account::SignInFlow` attempt (loopback listener + code exchange), joined on the next `signIn` or in `~AccountHelper()`. |
| Request pool (`requestThreads_`, 6) | Executes `request`, `transfer`, and `socketToken` jobs; blocks in `PipeTransport::send()`, polling cancellation flags every 50 ms. |

### Invariants

- `Core::mutex` guards all shared helper state, queues, and the `inFlight` cancel map. `emitStateLocked()` releases `Core::mutex` before invoking `emit`. `Core::policyAllows` is `std::atomic<bool>` (release/acquire) read by `AccountSession` credential callbacks on any thread.
- `main.cpp` serializes all writes to `stdout` with `outMutex` and flushes every line.
- `AccountHelper` borrows `store`, `endpoint`, and `transport` from `HelperOptions`; all three must outlive `AccountHelper`.
- On EOF, `main.cpp` calls `PipeTransport::close()` before destroying `AccountHelper` so blocked worker threads return status `0` immediately.
- `~AccountHelper()` sets `stopping`, cancels any active `SignInFlow` and all `inFlight` requests, notifies all condition variables, joins every thread, and clears pending task queues to break `std::shared_ptr<Core>` cycles. `AccountSession` callbacks hold `std::weak_ptr<Core>`.
- Cross-process `account.lock` waits up to `HelperOptions::lockTimeout` (15 s default) during sign-out before proceeding via `signout.gen`.

## Build, test, and CI

### Standard build and test

```bash
# Build into native/account-helper/build-release and stage into electron/account-helper/
node electron/scripts/build-account-helper.mjs

# Build, run ctest (helper + native/account suites), run process tests, and stage
node electron/scripts/build-account-helper.mjs --test
```

### Direct CMake and sanitizers

```bash
# Configure and run CTest directly
cmake -S native/account-helper -B native/account-helper/build \
  -DCMAKE_BUILD_TYPE=Debug \
  -DNODETOOL_ACCOUNT_HELPER_TESTS=ON
cmake --build native/account-helper/build --parallel
ctest --test-dir native/account-helper/build --output-on-failure

# Process tests against the built test binary
NODETOOL_ACCOUNT_HELPER_TEST_BINARY=native/account-helper/build/nodetool-account-helper-test \
  node --test native/account-helper/tests/process.test.mjs
```

| CMake option | Default | Effect |
|---|---|---|
| `NODETOOL_ACCOUNT_HELPER_TESTS` | `OFF` | Builds `nodetool-account-helper-test`, `account_helper_tests`, and the six `native/account` CTest executables. |
| `NODETOOL_ACCOUNT_HELPER_SANITIZE` | `OFF` | Enables `-fsanitize=address,undefined -fno-omit-frame-pointer`. |
| `NODETOOL_ACCOUNT_HELPER_TSAN` | `OFF` | Enables `-fsanitize=thread` and forces `NODETOOL_ACCOUNT_TSAN=ON` (omits `libsecret` because GLib is uninstrumented). |

### Platform notes

- **Linux**: install `libsecret-1-dev` to link the OS keyring. Without it, `nodetool-account-helper` uses `MemorySecretStore` and reports `keychainAvailable: false`.
- **macOS**: `build-account-helper.mjs` builds a universal (`arm64;x86_64`, macOS 11.0+) binary; CMake dev-signs `nodetool-account-helper` via `../account/cmake/MacCodeSign.cmake` (`ai.nodetool.account-helper`).
- **Windows**: links `shell32`, `ole32`, and `ws2_32`, and switches stdin/stdout to `_O_BINARY`.

### Test suites and test-only hooks

- [`tests/helper.cpp`](tests/helper.cpp) (`account_helper_tests`): 23 in-process tests against `FakeTokenServer` and `FakeMain`, covering cross-app sign-in/sign-out, held-refresh races, offline sign-out retry, keychain denial caching, path/method validation, 401 single-retry, cancellation, transfer injection, socket tokens, and three-app coordinated refresh.
- [`tests/process.test.mjs`](tests/process.test.mjs): 4 child-process tests (`node --test`) verifying two-process sync (TC109), redirect rejection (TC110), crash-recovery repair after mid-write exits (TC113), and no secret leakage outside `http` messages (TC114).

Only `nodetool-account-helper-test` reads these environment variables (the shipped binary ignores them):

| Environment variable | Purpose |
|---|---|
| `NODETOOL_ACCOUNT_HELPER_TEST_STORE` | Directory for `FileSecretStore` (`<sha256>.item` files). |
| `NODETOOL_ACCOUNT_HELPER_TEST_FAULT` | `AfterGenerationWrite` or `AfterRecordWrite`; flushes stdout and calls `std::_Exit(70)`. |
| `NODETOOL_ACCOUNT_HELPER_TEST_TICK_MS` | Overrides the 1000 ms ticker interval. |
| `NODETOOL_ACCOUNT_HELPER_TEST_POLICY` | Path to a managed policy JSON file passed to `account::readPolicyFile`. |

### CI and packaging

- [`.github/workflows/account-helper.yml`](../../.github/workflows/account-helper.yml) builds and tests on `ubuntu-latest`, `macos-latest`, and `windows-2022` when `native/account/`, `native/account-helper/`, or `electron/scripts/build-account-helper.mjs` changes.
- [`.github/workflows/release.yaml`](../../.github/workflows/release.yaml) builds the helper before desktop packaging; `electron-builder` ships `electron/account-helper/` as `resources/account-helper/`.

## Related

- [`native/account/README.md`](../account/README.md) — shared credential library, file layout, locking, and repair rules
- [`electron/src/cloudAccount.ts`](../../electron/src/cloudAccount.ts) — Electron main-process host for the helper
- [`electron/scripts/build-account-helper.mjs`](../../electron/scripts/build-account-helper.mjs) — CMake build, test, and staging script
- [Native cloud technical design](../../docs/plans/native-cloud-sync/technical-design.md) — decision D23 and Electron protocol design
- [`.github/workflows/account-helper.yml`](../../.github/workflows/account-helper.yml) — cross-platform build and test workflow
