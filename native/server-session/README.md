# Server Session (`nodetool_server_session`)

`native/server-session` is a Qt-free, QuickJS-free C++20 static library providing NodeTool's shared HTTP transport, pinned instance identity proof, WebSocket `resource_change` feed, single-flight authorization coordinator, and tRPC call helpers over `nodetool_core` and `nodetool_net`.

Domain clients (`native/documents`, `native/rows`, `native/media-store`, `native/settings`, and `native/timeline`) share one `ServerSession` via `std::shared_ptr` so HTTP connections, token refreshes, sign-out revocation, and the `/ws` change feed are multiplexed across modules.

## Targets & Dependencies

`CMakeLists.txt` disables Qt auto-tools (`CMAKE_AUTOMOC/AUTOUIC/AUTORCC OFF`), builds C++20 with `-Wall -Wextra -Wpedantic` (`/W4` on MSVC), and defines no `ALIAS` targets.

| Target | Kind | Dependencies | Sources |
|---|---|---|---|
| `nodetool_server_session` | `STATIC` library | `PUBLIC`: `nodetool_core`, `nodetool_net`<br>`PRIVATE`: `nlohmann_json::nlohmann_json`, `Threads::Threads` (`ws2_32` on Windows) | `src/transport.cpp`, `src/identity.cpp`, `src/change_feed.cpp`, `src/session.cpp` |
| `tst_server_session` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_server_session`, `nlohmann_json::nlohmann_json`, `Threads::Threads` (`ws2_32` on Windows) | `tests/tst_server_session.cpp` |

When `nodetool_core` or `nodetool_net` is absent from the parent build, `CMakeLists.txt` adds `../core` and `../net` with `EXCLUDE_FROM_ALL` and `BUILD_TESTING OFF`. `nlohmann_json` is found via `find_package` or fetched (v3.11.3) via `FetchContent`.

## Architecture & Public API

All public symbols live in `namespace nodetool::session` under `include/nodetool/session/` (plus test-only `detail::createSessionWithClientForTest` in `session.h`).

| Header | Key Types & Functions | Responsibility |
|---|---|---|
| `transport.h` | `Authorization`, `Authorizer`, `Request`, `Response`, `Sink`, `Reply`, `Send`, `Transport`, `makeTransport` | Buffered `GET`/`HEAD`/`POST` and backpressured streaming HTTP transport over `nodetool::net::Client`, with session sign-out polling and stream inactivity timeouts. |
| `identity.h` | `hmacSha256Hex`, `pinnedIdentityExchange`, `pinnedIdentityRequest` | RFC 2104 / FIPS 180-4 HMAC-SHA256 helper and two-step pinned HTTP/1.1 instance identity verification on `GET /ready`. |
| `change_feed.h` | `EventKind`, `ResourceChangeEvent`, `ChangeFeedOptions`, `ResourceChangeFeed` | Lazy reconnecting WebSocket client for `/ws` delivering coalesced `Created`, `Updated`, `Deleted`, and `Resync` events onto caller `Receiver`s. |
| `session.h` | `SessionOptions`, `ServerSession`, `percentEncode`, `trpcQueryUrl`, `trpcMutationUrl`, `isHttpOrigin`, `isLoopbackOrigin`, `parseTrpcDataJson` | Shared session facade owning one `net::Client`, one `Transport`, one single-flight `AuthCoordinator`, one `ResourceChangeFeed`, and tRPC query/mutation execution. |

### Wire Protocols & Security Invariants

- **Origin and loopback policy**: `ServerSession::create()` requires an `http://` or `https://` origin and rejects `authorizer` without `accountKey`. An `https://` origin opens with or without credentials. A loopback `http://` origin opens with or without credentials. A non-loopback `http://` origin opens only without `token` and `authorizer`. `accountKey` alone is no credential. Plaintext `http://` or `ws://` requests carrying credentials enforce `net::EgressPolicy::loopbackOnly()`, intersected with any caller `EgressPolicy` so caller rules can only further restrict URL and resolved peer-address checks.
- **Transport defaults and backpressure**: `makeTransport()` disables redirects (`maxRedirects = 0`), sets a 15 s connect timeout, 30 s buffered request timeout (none for a `POST` whose `Request::bodyReader` streams the body, with an optional `contentLength`), 64 MiB default buffered cap (`Errc::Corrupt` on overflow), and `Content-Type: application/json` for `POST` when unset. Streaming transfers (`Sink` or `Request::accept` set) pause libcurl with `net::SinkAction::Pause` while a chunk acknowledgement is in flight, settle abandoned or throwing `Sink` acks via RAII, and abort stalled streams after `streamInactivityTimeout` (default 30 s).
- **Pinned identity exchange**: Step 1 issues a credential-free `GET /ready?challenge=<64-hex-nonce>` with `x-nodetool-instance-nonce` (`credentialFreeProbe = true`, stripping auth/cookie headers and suppressing `EgressPolicy` header injection). Step 2 runs strictly on the same pinned HTTP/1.1 connection with `Connection: close` only after Step 1 returns 2xx, HTTP framing, no `Connection: close`, and exactly one `x-nodetool-instance-proof` header matching constant-time `hmacSha256Hex(expectedInstance, challenge)` (otherwise `Errc::WrongServer` or `Errc::Offline`).
- **Extra headers**: `SessionOptions::extraHeaders` adds each header to each `Transport` request for the session's base origin that does not already set that name (matched without case), such as `x-user-id`. A request to another origin gets none. Requests sent through `client()` and the `/ws` feed do not send them. `create()` refuses a name that is not an ASCII RFC 7230 token, the names `Authorization`, `Proxy-Authorization`, `Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Cookie`, `x-api-key`, `api-key`, `x-goog-api-key`, `TE`, `Upgrade`, `Expect`, `x-nodetool-*` and `x-forwarded-*` (without case), and a value byte below 0x20 other than HTAB, or 0x7F.
- **WebSocket `/ws` feed**: Opens lazily on the first `subscribe()` call, sends `x-nodetool-client: native-session/0.1.0`, and attaches `Authorization: Bearer` only on `wss://` or loopback `ws://`. Pinned sessions (`!expectedInstance.empty()`) return an inert `Subscription` without opening `/ws` so bearer tokens are never sent before instance proof. On open, the feed sends `{"command":"set_mode","data":{"mode":"text"}}` then `{"command":"set_open_project","data":{"project_id":...}}` when `setOpenProject()` holds a project (also sent at once on each change while connected), and emits `EventKind::Resync` on mode acknowledgement, reconnect, or late subscription after `modeReady`. Frames are decoded as JSON text or MsgPack binary after pre-DOM bounds checks (depth <= 32, items <= 100,000); `{"type":"ping"}` gets `{"type":"pong"}`. Per-subscriber coalescing queues hold up to 256 `{resourceType, id, projectId}` keys and promote to `EventKind::Resync` on overflow or when coalescing events with `ops`. Reconnects use exponential backoff (`initialBackoff` clamped >= 10 ms, doubling to `maxBackoff`).
- **tRPC framing and error mapping**: `callTrpc()` validates that `inputJson` is a JSON object, sends `GET /trpc/<proc>?input=<encoded>` or `POST /trpc/<proc>` with `accept-encoding: identity` and `x-nodetool-client: native-session/0.1.0`, and extracts `result.data` via `parseTrpcDataJson()`. Error mapping: `CONFLICT`/`ALREADY_EXISTS` -> `Errc::Conflict` (with `currentUpdatedAt`), `NOT_FOUND` -> `Errc::NotFound`, `UNKNOWN_FIELDS` -> `Errc::Invalid` (with `unknownFields`), `BAD_REQUEST` -> `Errc::Invalid`, `UNAUTHORIZED` -> `Errc::Unauthorized`, `FORBIDDEN` -> `Errc::NotGranted`, `WRONG_SERVER` -> `Errc::WrongServer`, HTTP 0 -> `Errc::Offline`, HTTP 408/429/5xx -> retryable `Errc::Internal`, missing `result.data` -> `Errc::Corrupt`.

## Ownership, Threading & Lifecycle

- **Thread safety**: `ServerSession`, `Transport`, and `ResourceChangeFeed` are thread-safe. User callbacks (`Sink`, `Reply`, `accept`, `signedOut`, `expired`, `onRevoked`, `authorize` waiters, and `Receiver::post`) never run while holding an internal mutex.
- **Thread-role guard**: `pinnedIdentityRequest()` blocks synchronously and returns `Errc::WrongThread` if called on `ThreadRole::Ui`, `Render`, `Realtime`, or `HostLane`. Use `pinnedIdentityExchange()` or `ServerSession::callTrpc()` on those threads.
- **Single-flight auth and fail-closed revocation**: `ServerSession` serializes `Authorizer` refreshes on a lazy 1-thread `Lane`; concurrent `authorize()` calls and `ResourceChangeFeed`'s WS auth join the same in-flight refresh. Cancelling a single waiter completes it promptly with `Errc::Cancelled`; cancelling the last waiter aborts the refresh `stop_source`. A `signedOut()` callback returning `true` or throwing marks the shared atomic `revoked` flag, fires `revocationStop`, cancels active transfers and WebSockets, suppresses queued feed deliveries, and returns `Errc::SignedOut`.
- **External source**: a client that already owns a `/ws` socket calls `ResourceChangeFeed::useExternalSource()` (through `ServerSession::changeFeed()`) before the first `subscribe()`. The feed then opens no socket and starts no supervisor thread. The socket owner passes each decoded `resource_change` to `deliver()` and calls `deliverResync()` on each socket (re)open. Both run on any thread and use the same filtered, coalescing subscriber queues. `setOpenProject()` only records the id, because the owner sends `set_open_project` itself. The switch fails with `false` after the feed started its own socket, and on a pinned session (`expectedInstance` set), whose events must come from the socket that proved the instance. The node editor's `WorkflowSession` uses this mode, so each editor session keeps one `/ws`.
- **Background threads**: `NetTransport` spawns a lazy session watcher (5 ms poll) when `watchSession()` is registered and a lazy stream inactivity watchdog (10–500 ms interval) when streaming starts. `ResourceChangeFeed` spawns a lazy supervisor thread on the first `subscribe()` unless it uses an external source, and `ServerSession` lazily creates its `authLane` (1 thread) and `m_work` (`Lane::workThreads()`) on demand. Internal polling and supervisor threads are tagged `ThreadRole::HostLane`.
- **Shutdown order**: `ServerSession::shutdown(deadline)` calls `requestStop()`, acquires `m_shutdownMutex` within `deadline`, then shuts down subsystems in order: `m_changeFeed` -> `m_transport` -> `m_auth` -> `m_work` -> `m_client`, and waits for tracked asynchronous cancellation dispatches to drain. Returns `ShutdownStatus::Complete` or `ShutdownStatus::TimedOut`.
- **Owned-thread teardown safety**: `isOwnedThread()` tracks supervisor, watcher, watchdog, work/auth lane, and active callback threads. Calling `shutdown()` from an owned thread signals `requestStop()` and returns without self-joining. Destructors (`~ServerSession`, `~NetTransport`, `~ResourceChangeFeed`) run a 2 s shutdown on external threads; if destroyed on an owned thread, they signal stop and hand off lanes, transport, and client to a short-lived reaper thread (or detach threads retaining `shared_ptr` state) to prevent self-join deadlocks.
- **RAII subscriptions**: Dropping a `Subscription` unsubscribes immediately and destroys callback captures outside the feed lock. When the last subscriber drops, the supervisor closes the idle WebSocket cleanly.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_server_session)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../server-session"
                     "${CMAKE_CURRENT_BINARY_DIR}/nodetool_server_session" EXCLUDE_FROM_ALL)
endif()

target_link_libraries(my_target PRIVATE nodetool_server_session)
```

### C++

```cpp
#include <nodetool/session/session.h>

#include <chrono>
#include <memory>
#include <string>

using namespace nodetool;
using namespace nodetool::session;

SessionOptions opts;
opts.baseUrl = "http://127.0.0.1:7777";
opts.token = "local-dev-token";

auto created = ServerSession::create(std::move(opts));
if (!created) {
    // Handle created.error()
}
std::shared_ptr<ServerSession> session = std::move(created).value();

// Watch resource_change events delivered onto a Receiver.
Subscription sub = session->watch(
    {"timelinesequence"},
    myReceiver,
    [](const ResourceChangeEvent& ev) {
        if (ev.event == EventKind::Resync) {
            // Refetch authoritative state.
        }
    });

// Invoke a tRPC query and wait from a worker thread.
Result<std::string> dataJson =
    session->callTrpc("project.list", R"({"limit":20})", /*mutation=*/false).wait();

sub = {};
(void)session->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
```

## Build & Test

Configure, build, and run all 23 CTest cases standalone from the repository root:

```bash
cmake -S native/server-session -B native/server-session/build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/server-session/build
ctest --test-dir native/server-session/build --output-on-failure
```

Sanitizer builds:

```bash
# ASan + UBSan
cmake -S native/server-session -B native/server-session/build-asan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/server-session/build-asan
ctest --test-dir native/server-session/build-asan --output-on-failure

# TSan (CMakeLists.txt sets TSAN_OPTIONS=ignore_noninstrumented_modules=0 on 16 threaded cases)
cmake -S native/server-session -B native/server-session/build-tsan -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer" \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/server-session/build-tsan
ctest --test-dir native/server-session/build-tsan --output-on-failure
```

Repo-level lint and affected-test commands:

```bash
npm run lint:native -- --build native/server-session/build
npm run test:affected:native -- --build server-session=native/server-session/build
```

### Test Coverage (`tst_server_session`)

All 23 cases use in-process loopback HTTP/WebSocket servers (30 s CTest timeout each, no external network):

- **Transport (5 cases)**: `server_session_transport_buffered_stream`, `server_session_transport_backpressure_cancel`, `server_session_transport_shutdown_watcher`, `server_session_transport_drain_and_size_cap`, `server_session_transport_a4r2_sink_and_reaper`.
- **Pinned identity (2 cases)**: `server_session_identity_happy_wrong_drop`, `server_session_identity_hardening`.
- **Change feed (7 cases)**: `server_session_feed_text_msgpack_ping`, `server_session_feed_resync_reconnect`, `server_session_feed_open_project`, `server_session_feed_external_source`, `server_session_feed_unsubscribe_shutdown`, `server_session_feed_hardening`, `server_session_feed_a4r2_hardening`.
- **Session, auth, egress, and hardening (9 cases)**: `server_session_session_shared_trpc`, `server_session_session_origin_credentials`, `server_session_session_extra_headers`, `server_session_session_auth_revocation_cancel`, `server_session_session_a4r2_loopback_and_shutdown`, `server_session_session_a4r2_auth_coordinator`, `server_session_session_a4r3_egress_and_probe`, `server_session_session_a4r3_concurrency_and_lifetime`, `server_session_transport_and_feed_a4r3_hardening`.

## Related

- [Native C++ & Qt Agent Rules](../AGENTS.md)
- [Core (`nodetool_core`)](../core/README.md) — `Result`, `Op`, `Lane`, `Receiver`, `Subscription`
- [Net (`nodetool_net`)](../net/README.md) — libcurl `Client`, `WebSocket`, `EgressPolicy`
- [Datastore (`nodetool_datastore`)](../datastore/README.md) — local SQLite store counterpart
- Consumers: [Documents](../documents/README.md), [Rows](../rows/README.md), [Media Store](../media-store/README.md), [Settings](../settings/README.md), [Timeline](../timeline/README.md)
