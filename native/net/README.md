# NodeTool Native Net (`native/net`)

`native/net` provides the shared HTTP/1.1, HTTP/2, and RFC 6455 WebSocket client library (`nodetool_net`) along with URL/socket egress enforcement and per-origin secret injection. It backs `native/server-session`, `native/providers`, `native/account`, `native/graph-runner` (HTTP capability), `native/chat`, `native/media-store`, `native/documents`, `native/rows`, and `native/timeline`. The library is C++20 on `libcurl` and `nodetool_core` only, with no Qt, QuickJS, or JSON dependencies.

## Targets & Dependencies

| Target | Kind | Dependencies | Contents |
|---|---|---|---|
| `nodetool_net` | `STATIC` library | `PUBLIC`: `nodetool_core` (auto-added from `../core` if absent)<br>`PRIVATE`: `CURL::libcurl`, `Threads::Threads`; Windows adds `ws2_32`, `bcrypt` | `src/egress.cpp`, `src/client.cpp`, `src/websocket.cpp`, `src/ws_outbound_queue.h`; public headers in `include/nodetool/net/` |
| `tst_net` | Test executable (`BUILD_TESTING=ON`) | `PRIVATE`: `nodetool_net` (plus `ws2_32` on Windows); private include `src/` | `tests/tst_net.cpp`, registered as 45 CTest cases (`net_<case>`, 30 s timeout each) |

All targets disable Qt autogen (`AUTOMOC`/`AUTOUIC`/`AUTORCC` off) and compile with `-Wall -Wextra -Wpedantic` (or `/W4` on MSVC).

## Architecture & Public API

All public symbols live in namespace `nodetool::net`.

### Public Headers

| Header | Key Types & Functions | Responsibility |
|---|---|---|
| `include/nodetool/net/client.h` | `Client`, `ClientOptions`, `Request`, `ResponseHead`, `Response`, `StreamHandlers`, `SinkAction`, `StreamControl`, `BodyReader`, `BodyReadResult`, `StreamOptions`, `ResponseStream`, `PinnedStepBuilder`, `NetStats` | Thread-safe HTTP client over one `curl_multi` worker thread: buffered requests, push and pull streaming with back-pressure, connection-pinned two-step exchanges, and WebSocket creation with inherited defaults |
| `include/nodetool/net/egress.h` | `EgressPolicy`, `EgressConfig`, `PublicEgressMode`, `OriginRule`, `InjectedHeader`, `EgressRoute`, `Header`, `kKeyPlaceholder`, URL/IP helpers (`originOf`, `resolveRedirectUrl`, `isAuthHeaderName`, `isBlockedIpLiteral`, `isLoopbackIpLiteral`, `isSafePublicHttpsUrl`, `isPublicSocketAddress`, `isLoopbackSocketAddress`) | URL classification, base-URL rewriting, path-prefix and traversal checks, socket-level IP filtering, per-origin header/secret injection, and cross-origin credential stripping |
| `include/nodetool/net/websocket.h` | `WebSocket`, `WsRequest`, `WsHandlers`, `WsMessage`, `WsFrameKind`, `kDefaultWsMaxMessageBytes` (16 MiB), `kDefaultWsMaxSendQueueBytes` (16 MiB), `kDefaultWsMaxSendQueueFrames` (4096) | Thread-safe RFC 6455 client over `libcurl` `CURLOPT_CONNECT_ONLY=1L` (`curl_easy_send`/`curl_easy_recv` + `curl_multi_poll`) with strict upgrade validation, framing, UTF-8 checks, and bounded queues |

### HTTP Client & Redirect/Pooling Behavior

- **Transfer modes**: `Client::send` buffers up to `Request::maxResponseBytes` (`kDefaultMaxResponseBytes`, 512 MiB). `Client::stream` delivers headers and body chunks via `StreamHandlers` with `SinkAction::Pause` (`CURL_WRITEFUNC_PAUSE`) and `StreamControl::resume()`. `Client::openStream` wraps `stream` in a pull-based `ResponseStream` whose buffer cap clamps to at least `kMinStreamBufferedBytes` (16 KiB, matching `CURL_MAX_WRITE_SIZE`) and resumes at `resumeThreshold` (default half of `maxBufferedBytes`). Streaming uploads use `Request::bodyReader` with `CURL_READFUNC_PAUSE` and `StreamControl::resumeSend()`.
- **Manual redirect loop**: `CURLOPT_FOLLOWLOCATION` is disabled so each redirect hop (up to `Request::maxRedirects`, default 5) runs through `EgressPolicy::classify` and `buildHopHeaders`. Cross-origin redirects strip auth headers (`Authorization`, `X-API-Key`, `X-Goog-Api-Key`, `API-Key`, `Proxy-Authorization`, `Cookie`, and rule credential headers) and drop request bodies and entity headers on 307/308. `maxResponseBytes` applies to discarded 3xx bodies as well.
- **Connection-pinned exchange**: `Client::pinnedExchange(probe, buildNext, stop)` runs Step 1 on a dedicated single-socket `CURLM` (`CURLOPT_FRESH_CONNECT=1`, HTTP/1.1, redirects disabled), calls `buildNext(probeResponse)` on the worker thread, verifies Step 2 matches the probe origin and peer address policy, and sends Step 2 strictly over the same socket (refusing new sockets via `CURLOPT_OPENSOCKETFUNCTION` and requiring `CURLINFO_NUM_CONNECTS == 0`).
- **Pool and proxy isolation**: Connections use `CURLOPT_FRESH_CONNECT` + `CURLOPT_FORBID_REUSE` when a request overrides `ClientOptions::egress`, uses a custom `addressAllowed` predicate, or changes address permissions for a pooled origin. System proxies are disabled for loopback targets, pinned exchanges, and routes that restrict destination IPs.

### Egress Policy & Secret Injection

- **Modes and presets**: `PublicEgressMode::Deny` (strict `OriginRule` allowlist via `EgressPolicy::allowlist`), `PublicHttpsOnly` (`https://`/`wss://` to public unicast hosts via `EgressPolicy::publicHttps`), and `AllowAll` (used by `EgressPolicy::loopbackOnly`). URLs containing userinfo (`user:pass@host`) or control characters are refused.
- **DNS-rebinding protection**: `EgressPolicy::isAddressAllowed` runs inside `CURLOPT_OPENSOCKETFUNCTION` on the resolved `sockaddr` before `connect()`, blocking IPv4 non-public ranges (`0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4+`) and non-public IPv6 ranges (`::`, `::1`, IPv4-mapped/compatible, NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`, `100::/64`, Teredo, `2001:db8::/32`, 6to4, ULA `fc00::/7`, link-local `fe80::/10`, site-local `fec0::/10`, multicast `ff00::/8`) unless allowed by the matched route.
- **Credential boundaries**: `EgressPolicy::setSecret`/`secret` store dynamic secrets behind a mutex. `buildHopHeaders` substitutes `OriginRule::keyPlaceholder` (such as `kKeyPlaceholder`, `"host-injected"`) only in declared `authHeaders` on the matching origin and rule, drops placeholders elsewhere, and injects `InjectedHeader` entries only on the matching origin. `Request::credentialFreeProbe` keeps routing and peer checks while stripping all credentials.

### WebSocket Engine

`WebSocket` uses `libcurl` with `CURLOPT_CONNECT_ONLY=1L` for DNS, TCP, TLS, HTTP proxy `CONNECT` (`CURLOPT_HTTPPROXYTUNNEL=1L`), and `CURLOPT_OPENSOCKETFUNCTION` egress checks, then drives RFC 6455 directly on its worker thread:

- **Upgrade validation**: Generates a 16-byte OS CSPRNG `Sec-WebSocket-Key` (`arc4random_buf`, `getrandom`/`/dev/urandom`, or `BCryptGenRandom`), strips caller-supplied `Host` and hop-by-hop/upgrade headers, caps handshake headers at 64 KiB, verifies HTTP `101`, `Upgrade: websocket`, `Connection: Upgrade`, exact SHA-1 `Sec-WebSocket-Accept`, and subprotocol/extension negotiation.
- **Framing and queues**: Masks client frames with OS CSPRNG keys, rejects masked server frames, nonzero RSV bits, fragmented or >125-byte control frames, and invalid UTF-8 (RFC 3629) in text messages and close reasons. `WsOutboundQueue` tracks a single replaceable coalesced Pong slot outside user queue limits and never preempts a frame whose `curl_easy_send` has started (preserving TLS retry buffer stability). Close handshakes time out after 2000 ms.

### Error Mapping

| Condition | `nodetool::Errc` | Retryable |
|---|---|---|
| `CURLE_OPERATION_TIMEDOUT`, elapsed `Request::deadline`, WS handshake timeout | `Timeout` | Yes |
| Connect/DNS/proxy/send/recv/EOF failures, pinned socket drop, terminal `curl_multi_poll` error | `Offline` | Yes |
| Egress URL or socket-address refusal | `NotGranted` | No |
| Malformed URL, redirect limit/location error, empty handle, missing `buildNext` | `Invalid` | No |
| `Client` queue full (`maxQueued` / `maxBackgroundQueued`), WS send queue full | `Busy` | Yes |
| Response exceeds `maxResponseBytes`, WS upgrade/framing/UTF-8/size violation | `Corrupt` | No |
| `std::stop_token`, `Task` cancel, `Op` abandon, `StreamControl::abort`, `shutdown()` | `Cancelled` | No |
| `ResponseStream::waitHeaders` or `read` called off `ThreadRole::Worker` | `WrongThread` | No |
| Callback exception, `curl_easy_init`/`curl_multi_init`/CSPRNG failure | `Internal` | No |

## Ownership, Threading & Lifecycle

- **Worker-thread affinity**: `Client` and `WebSocket` each own one `std::jthread` tagged `ThreadRole::HostLane`. Every `CURL*`, `CURLM*`, and socket operation runs exclusively on that worker thread. Cross-thread submissions, cancels, pause/resume signals, outbound WS frames, and shutdown cross through mutex-guarded queues and `curl_multi_wakeup`.
- **RAII and shared state**: All C handles (`CURL*`, `CURLM*`, `CURLU*`, `curl_slist*`, sockets) are wrapped in single-owner RAII guards with custom deleters. `Client` and `WebSocket` hold `std::shared_ptr` to internal state so `StreamControl` and `std::stop_callback` notifiers hold weak references that expire cleanly. `curl_global_init(CURL_GLOBAL_DEFAULT)` runs once via `std::call_once` and remains initialized for process lifetime.
- **Priority and deadlines**: `Client` drains pending queues in strict `Priority::Interactive`, `Default`, `Background` order up to `ClientOptions::maxConcurrent` (default 6). Queued and active `Request::deadline` values are enforced on the worker thread using `std::chrono::steady_clock` with overflow-safe clamping when `CURLOPT_TIMEOUT_MS` exceeds 32-bit `long`.
- **Callback rules**: `StreamHandlers`, `BodyReader`, `PinnedStepBuilder`, and `WsHandlers` run serially on the worker thread with no internal mutex held. Callbacks must not block; exceptions are caught and converted to `Errc::Internal` errors. `WsHandlers` are moved onto the worker stack and destroyed before exit is signaled to break self-reference cycles.
- **Pull-stream affinity**: `ResponseStream::waitHeaders()` and `read()` require `ThreadRole::Worker` (asserting in debug builds, returning `Errc::WrongThread` in release). `cancel()`, `bufferedBytes()`, and `peakBufferedBytes()` are thread-safe. `~ResponseStream()` cancels the underlying transfer.
- **Shutdown and self-drop**: `Client::shutdown()` and `WebSocket::shutdown()` stop new admission, cancel queued and active work, tear down `CURLM` on the worker thread before marking `exited` (so keep-alive close callbacks run while counters are live), and join the worker thread. If `shutdown()` or a destructor runs on the worker thread itself (e.g., a callback drops the last handle), it marks stopping and detaches without deadlocking while the worker retains state until exit. After a `WebSocket::shutdown(deadline)` that timed out, the destructor does not wait again: it detaches the stalled worker, which keeps its state until it exits.
- **Poll failure recovery**: Recoverable `curl_multi_poll` errors back off 1 ms up to 8 consecutive times before failing active transfers and rebuilding `CURLM` when new work arrives (capped at 8 consecutive rebuilds; idle workers block on `queueCv` instead of spinning).

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_net)
    add_subdirectory(../net "${CMAKE_CURRENT_BINARY_DIR}/nodetool_net" EXCLUDE_FROM_ALL)
endif()

target_link_libraries(my_target PRIVATE nodetool_net)
```

### C++

```cpp
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>
#include <nodetool/net/websocket.h>

#include <chrono>

using namespace nodetool;
using namespace nodetool::net;

void fetchExample() {
    setThreadRole(ThreadRole::Worker);

    auto policy = EgressPolicy::allowlist({
        OriginRule{
            .id = "local-api",
            .origins = {"http://127.0.0.1:8080"},
            .pathPrefixes = {"/v1/"},
            .injectedHeaders = {{.name = "Authorization", .secretName = "api_token", .valuePrefix = "Bearer "}},
        },
    });
    policy->setSecret("api_token", "secret-value");

    Client client(ClientOptions{.maxConcurrent = 4, .egress = policy});

    Request req;
    req.method = "GET";
    req.url = "http://127.0.0.1:8080/v1/health";
    req.timeout = std::chrono::seconds{5};

    Result<Response> res = client.send(std::move(req)).wait();
    if (res && res->head.status == 200) {
        // Use res->body.view()
    }

    auto ws = client.connectWebSocket(
        WsRequest{.url = "ws://127.0.0.1:8080/v1/events"},
        WsHandlers{
            .onMessage = [](WsMessage msg) { /* runs on WS worker thread */ (void)msg; },
        });
    (void)ws.sendText("ping");
    ws.close(1000, "done");
    (void)ws.shutdown();
    (void)client.shutdown();
}
```

## Build & Test

### Standalone Build & CTest

```bash
cmake -S native/net -B native/net/build -DBUILD_TESTING=ON -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/net/build -j
ctest --test-dir native/net/build --output-on-failure
```

Run a single case directly or through CTest:

```bash
ctest --test-dir native/net/build -R '^net_ws_upgrade_validation$' --output-on-failure
./native/net/build/tst_net ws_upgrade_validation
```

### Sanitizers & Static Analysis

ASan + UBSan:

```bash
cmake -S native/net -B native/net/build-asan \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DBUILD_TESTING=ON -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/net/build-asan -j
ctest --test-dir native/net/build-asan --output-on-failure
```

TSan (CMake automatically sets `TSAN_OPTIONS=ignore_noninstrumented_modules=0` on the five concurrency-sensitive shutdown/handler/queue cases when `-fsanitize=thread` is present):

```bash
cmake -S native/net -B native/net/build-tsan \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer" \
  -DBUILD_TESTING=ON -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/net/build-tsan -j
ctest --test-dir native/net/build-tsan --output-on-failure
```

Repo-level affected test and `clang-tidy` checks (requires Clang `compile_commands.json`):

```bash
npm run test:affected:native
npm run lint:native -- --build native/net/build-asan
```

### Test Coverage (`tst_net`, 45 CTest Cases)

- **HTTP transfer, streaming, and scheduling**: `net_buffered_get_post`, `net_timeouts`, `net_streaming_response`, `net_streaming_request`, `net_backpressure`, `net_small_stream_buffer_bound`, `net_priority_order`, `net_queued_deadline_expiry`, `net_queued_long_deadline_no_busyloop`.
- **Cancellation and shutdown**: `net_cancel_stop_token`, `net_cancel_task`, `net_cancel_queued`, `net_shutdown_inflight`, `net_keepalive_shutdown_lifetime`, `net_self_drop_shutdown`, `net_ws_destructor_after_timed_out_shutdown`.
- **Egress, redirects, pooling, and proxies**: `net_egress_policy`, `net_egress_ip_table`, `net_auth_injection`, `net_egress_pool_isolation`, `net_egress_same_rule_cross_origin`, `net_egress_scheme_with_url_allowed`, `net_redirect_cross_origin_body`, `net_redirect_body_max_response_bytes`, `net_proxy_connect_headers`.
- **Pinned two-step exchanges**: `net_pinned_exchange_happy_path`, `net_pinned_exchange_validation_reject`, `net_pinned_exchange_drop_guard`, `net_pinned_exchange_cancel`, `net_pinned_exchange_egress_step2`, `net_pinned_exchange_candidate_socket_close`, `net_pinned_exchange_body_reader_abort`.
- **WebSocket protocol, queues, and lifecycle**: `net_ws_text_binary_echo`, `net_ws_fragmented_and_limit`, `net_ws_egress_and_auth`, `net_ws_close_and_disconnect`, `net_ws_cancel_stop_token`, `net_ws_self_drop_and_callback_close`, `net_ws_host_and_proxy_policy`, `net_ws_upgrade_validation`, `net_ws_throwing_handlers`, `net_ws_protocol_and_utf8_validation`, `net_ws_close_timeout_and_queue_bounds`, `net_ws_partial_write_order`, `net_ws_outbound_send_started_and_pong_bound`.
- **Hardening regression suite**: `net_a5r3_closure` (poll failure recovery, rebuild caps, overflow timeouts, and pending error preservation).

## Related

- [Native Ownership & Threading Rules](../AGENTS.md)
- [native/core](../core/README.md) — `Result`, `Error`, `Errc`, `Bytes`, `Op`, `Task`, `Priority`, `ThreadRole`, `ShutdownStatus`
- [native/server-session](../server-session/README.md) — server `Session`, `Transport`, and WebSocket `ChangeFeed` built on `nodetool_net`
- [native/providers](../providers/README.md) — provider HTTP/streaming client built on `nodetool_net`
- [native/account](../account/README.md) — account HTTP transport over `nodetool_net`
- [native/graph-runner](../graph-runner/README.md) — HTTP host capability backed by `nodetool_net`
- [native/media-store](../media-store/README.md), [native/documents](../documents/README.md), [native/rows](../rows/README.md), [native/chat](../chat/README.md), [native/timeline](../timeline/README.md) — downstream consumers
- [URL Egress Inventory](../../docs/url-egress-inventory.md)
- [Native Apps Architecture Review](../../docs/plans/native-apps/architecture-review.md)
