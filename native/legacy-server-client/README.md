# NodeTool Legacy Server Client (`nodetool_legacy_server_client`)

Quarantined Qt 6 Network compatibility library extracted from `native/host/server/` during refactor task T3 ([architecture-review.md](../../docs/plans/native-apps/architecture-review.md)). It provides the blocking `Qt6::Network` tRPC and asset-upload client (`nt::server::ServerClient`), the Range-resuming disk cache (`nt::server::AssetCache` and `nt::server::AssetCacheRoot`), and the same-connection HMAC-SHA256 write-proof transport (`nt::server::identity::write`).

`native/timeline` and `native/timeline-player` have migrated to the Qt-free replacements in `nodetool_server_session` (over `nodetool_net`), `nodetool_media_store`, and `timeline-player`'s `CacheRoot`; no active target in `native/` currently links `nodetool_legacy_server_client`.

Dependency boundaries: requires C++20, `Qt6::Core`, and `Qt6::Network` (`CMAKE_AUTOMOC OFF`, no `Q_OBJECT` types, no Qt Gui/Qml/WebSockets). QuickJS-free and SQLite-free. Links `nodetool_media_store` privately for `.media` publication and digesting, and reads the header-only `nodetool/account/qt/ServerToken.h` privately from `../account/qt/include`.

## Targets & Dependencies

Defined in [CMakeLists.txt](CMakeLists.txt) under project `NodeToolLegacyServerClient`:

| Target | Kind | Dependencies | Sources |
| --- | --- | --- | --- |
| `nodetool_legacy_server_client` | `STATIC` | `PUBLIC`: `Qt6::Core`, `Qt6::Network`, `cxx_std_20`, `include/`<br>`PRIVATE`: `nodetool_media_store`, `../account/qt/include` | `src/LegacyAssetCache.cpp`, `src/LegacyServerClient.cpp`, `src/LegacyServerIdentity.cpp` |

No `ALIAS` targets or test targets are defined in `CMakeLists.txt`. If `nodetool_media_store` is not already present in the build, `CMakeLists.txt` adds `../media-store` into `${CMAKE_CURRENT_BINARY_DIR}/media-store`.

## Architecture & Public API

All public headers live under `include/nodetool/legacy/compat/`.

| Header | Namespace | Key Symbols | Responsibility |
| --- | --- | --- | --- |
| [ServerClient.h](include/nodetool/legacy/compat/ServerClient.h) | `nt::server` | `ServerClient`, `HttpRequest`, `HttpResponse`, `TrpcError`, `QueryResult`, `RequestAuthorization`, `RequestAuthorizer`, `parseTrpcResponse`, `kClientHeader`, `kInstanceHeader` | Blocking HTTP/tRPC reads, concurrent `queryAll`/`sendAll`, streaming `download`, JSON and multipart writes, origin-scoped auth headers |
| [ServerIdentity.h](include/nodetool/legacy/compat/ServerIdentity.h) | `nt::server::identity` | `WriteResult`, `BeforeWriteHook`, `write`, `setBeforeWriteHook`, `beforeWrite` | Raw `QTcpSocket`/`QSslSocket` HTTP/1.1 writer that proves server identity on `/ready` before sending a `POST` on the same socket |
| [AssetCache.h](include/nodetool/legacy/compat/AssetCache.h) | `nt::server` | `AssetCacheRoot`, `AssetCache`, `RemoteFile`, `FetchResult`, `ContentRange`, `parseContentRange`, `safePathPart` | Range-resuming downloader with `.part` state, in-process/OS `.pin` leases, LRU eviction, and publication into `nodetool::media::cache::Cache` |

### Wire Protocols & Error Codes

- **tRPC & HTTP reads (`ServerClient`)**: `query`/`queryAll` issue `GET /trpc/<procedure>?input=<percent-encoded-json>` and parse `{"result":{"data":...}}` or `{"error":{"message","data":{"code","apiCode","httpStatus"}}}`. `sendAll` and `download` run with `ManualRedirectPolicy` and `QNetworkProxy::NoProxy`. `decorate()` sends `X-Nodetool-Client: native-timeline/0.1.0` and `Authorization: Bearer <token>` only when `isServerOrigin()` matches the configured base URL; it never sends an `Origin` header. `download()` streams 2xx responses straight into `QIODevice& out` and keeps up to 64 KiB of non-2xx bodies in `HttpResponse::body`.
- **Writes & instance proof (`ServerClient`, `identity::write`)**: `mutate()` posts JSON to `/trpc/<procedure>`, `createAsset()` posts plain JSON to `/api/assets`, `preflightWorkflow()` posts static preflight JSON (`interface_version: 1`, `level: "static"`) to `/api/sdk/v1/preflight`, and `upload()` posts `multipart/form-data` (`json` + `file` parts) to `/api/assets` (or a custom endpoint). When `setExpectedInstance(secret)` is non-empty, `identity::write()` opens a `QTcpSocket` (or `QSslSocket` for `https`), sends `GET /ready` with `Connection: keep-alive` and a 64-hex-char random `x-nodetool-instance-nonce`, and verifies `x-nodetool-instance-proof` in constant time against `HMAC-SHA256(secret, nonce)`. The secret never leaves the client. After proof succeeds, the `POST` body and optional 64 KiB-chunked `QIODevice` stream go over that same socket with `Connection: close`. A closed connection fails without reconnecting. HTTP responses are capped at 64 MiB (headers, lines, and trailers at 64 KiB).
- **Client-generated error codes**: `NETWORK`, `TIMEOUT`, `CANCELLED`, `REDIRECT` (any 3xx on a write or `/ready` proof), `WRONG_SERVER` (failed or non-2xx `/ready` proof), `BAD_RESPONSE`, `HTTP` (non-2xx upload or plain-JSON write), `FILE`, `DISK`, and `INVALID_INPUT`.

### Disk Cache Layout & Interoperability

`AssetCache` writes completed payloads into the `nodetool::media::cache::Cache` layout:

```text
<root>/<serverKey>/<userKey>/<assetId>/<variant>/<revision>.media
```

- **Key sanitization**: `cachePart()` keeps `[A-Za-z0-9._-]` up to 80 characters (rejecting `.`, `..`, and leading `~`) and hashes anything else to `~<sha256-digest>`. For `variant == "proxy"`, `revision` is `nodetool::media::cache::digest(file.version)`. `ServerClient::serverKey()` builds a 46-char readable origin prefix plus a 16-hex SHA-256 suffix; `userKey()` uses `account-<24-hex>` (from `RequestAuthorization::accountKey`), `token-<12-hex>`, or `"1"` for unauthenticated loopback.
- **Range resume**: in-flight downloads write `<finalPath>.part` and `<finalPath>.part.total` with `Accept-Encoding: identity`, following up to 5 `http`/`https` redirects manually and re-decorating each hop. Before resuming a `.part`, `fetch()` invokes the optional `Recheck` callback, validates `206 Content-Range`, `200`, or `416` across up to 4 attempts (`kMaxAttempts`), then streams the verified `.part` in 64 KiB chunks into `nodetool::media::cache::Cache::acquire()` + `publish()` and deletes the `.part` files.
- **Eviction & pins**: default budget comes from `NODETOOL_TIMELINE_CACHE_BUDGET_MB` (MiB) or defaults to 20 GiB (`<= 0` disables eviction). Cache hits update `FileAccessTime` without changing modification time. `AssetCacheRoot::evict()` orders payload files by `max(lastRead, lastModified)` (skipping `.*`, `*.part`, `*.total`, `*.json`, `*.pin`) and refuses to delete any file held by an in-process lease, active folder mutex, `.compat.lock`, Host cache `.lock`, or shared OS `.pin` lock (`flock` on Unix, `LockFileEx` on Windows).

## Ownership, Threading & Lifecycle

- **`ServerClient` thread affinity**: one owning thread per instance. Each instance owns a `std::unique_ptr<QNetworkAccessManager>` and blocks on a local `QEventLoop` per call. `cancelled()` and `decorate()` guard `m_signedOut` with `m_authMutex` so an `AssetCache` on a worker thread can safely share them.
- **`AssetCacheRoot` & `AssetCache` thread safety**: thread-safe after construction. `AssetCacheRoot` holds a `std::shared_ptr<Registry>` whose `mutex` guards in-process lease refcounts and per-folder `std::weak_ptr<std::mutex>` locks. Each `Lease` (`std::shared_ptr<const QString>`) aliases a `LeaseHolder` that retains `Registry` and a shared OS `PayloadPin`, so decoders may outlive the `AssetCacheRoot` handle. `AssetCache` copies share `m_protected` (guarded by `Protected::mutex`). Every `fetch()` constructs its own local `QNetworkAccessManager` and `QEventLoop`; callbacks (`Decorate`, `Recheck`, `OnReady`, `Cancelled`) must tolerate concurrent invocations.
- **Cross-process locking**: `AssetCache::fetch()` acquires the in-process folder mutex first, then `QLockFile` on `.compat.lock` (30 s stale-lock recovery only for zero-byte abandoned locks; non-empty locks use `staleLockTime = 0` so long downloads are never broken). `evict()` uses non-blocking `try_lock` / `tryLock(0)` and an exclusive `PayloadPin` on `.lock` and `<file>.pin`.
- **Upload & reply ownership**: `ServerClient::upload()` creates a `QFile` parented to `QHttpMultiPart`. On unpinned writes, `QHttpMultiPart` is reparented to the `QNetworkReply` returned by `QNetworkAccessManager::post()`, and replies are scheduled for deletion with `deleteLater()` before returning.
- **Cancellation & deadlines**: `ServerClient` and `AssetCache` poll `QThread::currentThread()->isInterruptionRequested()` and the sign-out/cancel callback every 25 ms inside their event loops. `identity::write()` checks `std::stop_token` and thread interruption every 5 ms (when `stop.stop_possible()`) or 25 ms, enforcing both idle (`timeoutMs`) and elapsed (`deadlineMs`) bounds. Cancelled `AssetCache` fetches keep `.part` and `.part.total` on disk for resume.
- **Known rule exception**: `LegacyServerIdentity.cpp` keeps a `thread_local BeforeWriteHook` (`// native-rules #14`) used by tests to fault-inject between `/ready` proof and `POST`.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_legacy_server_client)
    add_subdirectory(../legacy-server-client ${CMAKE_CURRENT_BINARY_DIR}/legacy-server-client)
endif()

target_link_libraries(my_target PRIVATE nodetool_legacy_server_client)
```

### C++

```cpp
#include <nodetool/legacy/compat/AssetCache.h>
#include <nodetool/legacy/compat/ServerClient.h>

nt::server::ServerClient client(QUrl("http://127.0.0.1:7777"), token, 30000);
client.setExpectedInstance(instanceSecret);

const nt::server::QueryResult asset = client.getAsset("asset-123");
if (!asset.ok()) {
    return;
}

nt::server::AssetCacheRoot root("/tmp/nodetool-cache");
nt::server::AssetCache cache(
    root,
    client.serverKey(),
    client.userKey(),
    [&client](QNetworkRequest& req) { client.decorate(req); },
    [&client]() { return client.cancelled(); });

nt::server::RemoteFile remote{
    client.resolve("/api/storage/1/asset-123.mp4"),
    "rev-1",
    expectedBytes,
    "mp4",
};
const nt::server::FetchResult fetched = cache.fetch("asset-123", "original", remote);
if (fetched.ok()) {
    const nt::server::AssetCacheRoot::Lease lease = root.lease(fetched.path);
    // Keep `lease` alive while readers use `*lease`.
}
```

## Build & Test

Configure and build standalone (adjust `-DCMAKE_PREFIX_PATH` to your Qt 6 prefix):

```sh
cmake -S native/legacy-server-client -B native/legacy-server-client/build \
  -DCMAKE_PREFIX_PATH=/opt/homebrew/opt/qt \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/legacy-server-client/build --target nodetool_legacy_server_client
```

- **Unit tests**: `native/legacy-server-client/CMakeLists.txt` defines no `ctest` targets of its own. `scripts/test-affected-native.mjs` maps `legacy-server-client` as `partOf: "timeline"` with `dependsOn: ["media-store"]`, so `npm run test:affected:native` runs the `timeline` and `media-store` suites when files in this package change.
- **Historical test files**: `native/timeline/tests/tst_assetcache.cpp`, `native/timeline/tests/tst_serverclient.cpp`, and `native/timeline/tests/tst_serveridentity.cpp` exercised `AssetCache`, `ServerClient`, and `identity::write`, but were unregistered from `native/timeline/CMakeLists.txt` when `timeline-player` dropped its `server/*.h` forwarding headers.
- **Lint**: run `npm run lint:native -- --build native/legacy-server-client/build` to run `clang-tidy` (`native/.clang-tidy`) and `clazy` checks against the generated `compile_commands.json`.

## Related

- [Native C++ & Qt Rules](../AGENTS.md) — ownership, threading, sanitizer, and lint rules for `native/`
- [Media Store](../media-store/README.md) ([AGENTS.md](../media-store/AGENTS.md)) — Qt-free `.media` cache, range scheduling, and lease store linked by this package
- [Server Session](../server-session/README.md) — Qt-free `Session`, instance `Identity`, and HTTP/WebSocket transport replacing `ServerClient` and `ServerIdentity`
- [Net](../net/README.md) — shared `libcurl`-based HTTP and WebSocket layer
- [Account](../account/README.md) — provides `nodetool/account/qt/ServerToken.h` (`sameServerOrigin`, `attachServerToken`)
- [Timeline Player](../timeline-player/README.md) — former consumer; now uses `CacheRoot`, `nodetool_media_store`, and `nodetool_documents_server`
- [Timeline](../timeline/README.md) — former consumer; now routes RPCs through `nodetool_server_session` and `nodetool_net`
- [Native Apps Architecture Review](../../docs/plans/native-apps/architecture-review.md) — task T3 quarantine plan and replacement architecture
