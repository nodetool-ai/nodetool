# Native Media Store

`nodetool_media_store` provides media resolution, grant enforcement, RAII file leases (`MediaLease`), positioned byte readers (`ByteReader`), a crash-safe disk cache (`Cache`), HTTP byte-range streaming (`Partial`, `RangeScheduler`), and local, fake, and remote `MediaStore` implementations. It is consumed by `native/timeline-player`, `native/timeline`, `native/providers`, and `native/legacy-server-client`.

The library targets C++20 and stays free of Qt and QuickJS (`CMAKE_AUTOMOC`, `CMAKE_AUTOUIC`, and `CMAKE_AUTORCC` are all `OFF`). It depends publicly on `nodetool_core` and `nodetool_server_session` (which provides `nodetool_net`), and privately on `nlohmann_json`.

## Targets & Dependencies

| Target | Kind | Dependencies | Contents |
|---|---|---|---|
| `nodetool_media_store` | `STATIC` (`cxx_std_20`) | `PUBLIC`: `nodetool_core`, `nodetool_server_session`; `PRIVATE`: `nlohmann_json::nlohmann_json` | `media.cpp`, `cache.cpp`, `partial.cpp`, `local.cpp`, `fake.cpp`, `range_fetcher.cpp`, `remote_store.cpp` |
| `nodetool_media_store_remote` | `ALIAS` | `nodetool_media_store` | Compatibility alias for callers that previously linked the split remote target |
| `tst_media_store` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_media_store` | Lease, `ByteReader`, local store, fake store, thread-role guards, and `RangeFetcher` back-pressure tests |
| `tst_cache` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_media_store` | Disk cache layout, locking, recovery, LRU eviction, cancel, and sign-out tests |
| `tst_partial` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_media_store` | `Partial` range validation, bitmap recovery, `RangeScheduler` priority, and promotion tests |
| `tst_remote_media_store` | Test executable (`BUILD_TESTING`) | `PRIVATE`: `nodetool_media_store`, `nlohmann_json::nlohmann_json` (`ws2_32` on `WIN32`) | Mock-transport protocol tests and TCP loopback streaming/range tests |

In standalone builds, `CMakeLists.txt` adds `../core` and `../server-session` with `BUILD_TESTING=OFF` and `EXCLUDE_FROM_ALL` if those targets do not exist, and fetches `nlohmann_json` v3.11.3 via `FetchContent` if `find_package(nlohmann_json)` does not find it. On UNIX, `nodetool_media_store` sets `_FILE_OFFSET_BITS=64` and compiles with `-Wall -Wextra` on non-MSVC toolchains.

## Architecture & Public API

### Headers & Namespaces

| Header | Namespace | Key Types & Functions | Responsibility |
|---|---|---|---|
| `include/nodetool/media/media.h` | `nodetool` | `MediaRef`, `MediaVariant`, `MediaUse`, `MediaRequest`, `MediaGrants`, `ByteReader`, `MediaLease`, `MediaProgress`, `MediaStore` | Core value types, grant checks, local descriptor opening (`MediaLease::openLocal`), and abstract store/reader interfaces |
| `include/nodetool/media/cache.h` | `nodetool::media::cache` | `Cache`, `Options`, `Key`, `RangeSource`, `Writer`, `Admission`, `sha256Raw`, `hmacSha256Raw`, `hmacSha256Hex`, `digest`, `variantName` | Multi-process disk cache, atomic publication, LRU eviction, in-place local wrapping, and portable SHA-256/HMAC helpers |
| `include/nodetool/media/partial.h` | `nodetool::media::cache` | `Partial`, `PartialOptions`, `PartialStats`, `RangeFetcher`, `RangeScheduler`, `RangeCall`, `RangeHead`, `RangeHandlers` | Sparse part-file streaming, durable block bitmaps, read-ahead/fill planning, and priority-capped range scheduling |
| `include/nodetool/media/local.h` | `nodetool::media::local` | `ResolvedFile`, `Options`, `open(Options, MediaGrants)` | Read-only local `MediaStore` enforcing `MediaGrants` with optional `resolveAsset` and `resolvePackage` hooks |
| `include/nodetool/media/fake.h` | `nodetool::media::fake` | `Media`, `Link`, `Options`, `make(Options, MediaGrants)` | Deterministic in-memory scripted `MediaStore` supporting incremental `Link::append` chunk delivery |
| `include/nodetool/media/remote.h` | `nodetool::media::remote` | `Options`, `AsyncRefresh`, `makeRangeFetcher`, `makeRangeFetcherAsync`, `makeNetTransport`, `open(Options, MediaGrants)` | Remote HTTP/tRPC `MediaStore`, `Transport`/`Send` range-fetcher adapters, and `nodetool::session` type aliases |

### Storage Layout & Range Streaming

- **Cache directory layout**: Complete entries live at `<root>/<serverKey>/<userKey>/<asset>/<variant>/<revision>.media` (default budget 20 GiB; `root` is set to `owner_all`). Path segments outside `[A-Za-z0-9_.-]`, longer than 80 characters, or starting with `~` are replaced by `~<sha256>`.
- **Cross-process locking & atomic publish**: Each `Cache` creates `<account>/.parts/<random>/` locked with `.lock` (`flock` on POSIX, `LockFileEx` on Windows) and removes unlocked orphan staging directories at startup. Complete downloads flush and sync (`F_FULLFSYNC`/`fsync`/`FlushFileBuffers`) before renaming over the final path under a folder `.lock` and `.pin` lock. `evict()` deletes least-recently-accessed unlocked `.media` files across `root` until total size fits within `budget`.
- **Sparse part files & bitmaps**: `Partial` tracks present byte intervals in 256 KiB blocks (`kBlockSize`) and persists durable blocks to `<part>.bitmap` (`NTPBMP01` magic, block size, total size, ETag, `Last-Modified`, bitset, CRC32) after syncing the part file, throttled to at most once per second and forced before promotion.
- **Validator & scheduling rules**: Ranged mode requires a strong quoted `ETag`, or `Last-Modified` when `immutableUrl` is set. If an origin replies `200` or lacks a strong validator, `Partial` switches to one sequential stream. `RangeScheduler` (default 6 slots) reserves 2 slots for `Priority::Interactive` over `Default`, caps `Background` at 2 slots, starts `Background` only when no higher-priority work waits, and preempts running `Background` tasks on non-background submission. Sequential readers trigger 2 MiB (`kReadAheadRange`) read-ahead up to an 8 MiB window (`kReadAheadWindow`) with at most 2 concurrent ranges per reader (`kReaderRanges`).

### Remote Protocol & Co-located Proof

- **Resolution endpoints**: `MediaRef::Kind::Asset` queries tRPC `GET /trpc/assets.get` (selecting `Proxy` or `Thumbnail` when present for `Picture`/`Thumbnail` requests); `Package` issues `HEAD /api/assets/packages/<key>`; `File` resolves locally. A `File` ref named `workspace://<workspaceId>/games/<gameId>/assets/<sha256>`, with both ids in the 32-hex resource id shape, downloads whole from `GET /api/workspaces/<workspaceId>/download/<path>` with the digest as its revision and needs `MediaGrants::projectId`. The store refuses any other workspace path, and it refuses downloaded bytes whose SHA-256 differs from the digest before the cache keeps them. The local store refuses such refs with `Errc::Unsupported`, because a local host names the file by its absolute path under a media root. Metadata responses are capped at 8 MiB.
- **Co-located folder proof**: For loopback base URLs with `sharedFolders`, the remote store reads 0600 `server.instance.json`, sends `GET /ready` with a fresh 256-bit hex `x-nodetool-folder-nonce`, and verifies HMAC-SHA256 (`folder-v1` derived key over `<nonce>\n<path>`) in `x-nodetool-folder-proof`. Proved stores batch up to 200 URIs per `storage.localPaths` query and wrap verified files via `Cache::inPlace`. Disconnects or `Errc::WrongServer` advance `proofEpoch` and clear cached resolutions.
- **Transfer modes**: `MediaUse::Picture` and `MediaUse::Audio` use `Cache::acquireRanged` unless the origin previously answered `200`; `Export` and `Thumbnail` use whole-file download (up to 3 retries on retryable/5xx/429 errors before the first byte, up to 5 redirects). Expired signed URLs (`401`/`403`) trigger one asynchronous `refreshAsync` without blocking a single-worker `Lane`.

## Ownership, Threading & Lifecycle

- **Worker-only I/O guard**: `MediaLease::openLocal` and `ByteReader::read` (local, cache, and fake readers) assert `ThreadRole::Worker` in debug builds and return `Errc::WrongThread` on `Ui`, `Render`, `Realtime`, or `HostLane` threads.
- **Descriptor pinning & revision identity**: Local readers retain the opened OS descriptor and issue positioned reads (`pread` on POSIX, `OVERLAPPED` `ReadFile` on Windows). `cacheKey` is derived from the opened handle (device, inode, mtime, ctime, size on POSIX; volume serial, 128-bit file ID, change/write times, size on Windows). `MediaLease` is move-only; `clone()` and `openReader()` independently pin the `LeaseSource` and may end in any order, even after store shutdown or sign-out.
- **Single-reader affinity & stop propagation**: One reading thread owns each `ByteReader`, while any thread may signal its `std::stop_token`. Readers combine the caller's token with the store's stop token. Both local and remote stores re-check the canonical path of opened `File` descriptors against `MediaGrants::mediaRoots` to block TOCTOU symlink escapes.
- **Work-lane isolation & back-pressure**: `Authorizer`, tRPC/JSON parsing, and `Partial` file I/O (`Options::post`) execute on the Work `Lane`, never on the Net thread. `TransportRangeFetcher` uses `RangeHandlers::dataAsync` so chunk acknowledgement waits until the disk write finishes. `watchProgress` posts snapshots to the caller's `Receiver` and stops once the `Subscription` or `Receiver` expires.
- **Stop, sign-out & shutdown**: `requestStop()` signals the store stop token, cancels tracked operations, and stops active cache and partial transfers. `signOut()` permanently rejects future admission, wakes blocked readers with `Errc::SignedOut`, waits for active `Partial` file jobs via `Partial::abort()`, and removes `.media` and `.part` files under the account folder. `shutdown(deadline)` calls `requestStop()`, shuts down `Transport` (remote), and shuts down an owned `Lane` or drains only this store's tracked jobs when sharing an external `Lane`. Store destructors run a bounded shutdown (`20ms` for local and remote; immediate for fake).

## Usage

### CMake Integration

```cmake
if(NOT TARGET nodetool_media_store)
    add_subdirectory(../media-store "${CMAKE_CURRENT_BINARY_DIR}/media-store" EXCLUDE_FROM_ALL)
endif()

target_link_libraries(my_target PRIVATE nodetool_media_store)
```

### C++ Example

```cpp
#include <nodetool/media/local.h>
#include <nodetool/media/media.h>

#include <array>
#include <chrono>
#include <filesystem>

using namespace nodetool;

Result<std::size_t> readHeader(const std::filesystem::path& root, const std::filesystem::path& file) {
    MediaGrants grants;
    grants.mediaRoots.push_back(root);

    auto store = media::local::open({}, std::move(grants));
    if (!store) return store.error();

    auto lease = store.value()->acquire({MediaRef::Kind::File, file.string()}, {MediaUse::Picture, Priority::Interactive}).wait();
    if (!lease) return lease.error();

    std::array<std::byte, 64> buf{};
    auto reader = lease.value().openReader();
    auto got = reader->read(0, buf);
    (void)store.value()->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    return got;
}
```

## Build & Test

### Standalone Configure, Build & Run

```bash
# Release build with compile_commands.json
cmake -S native/media-store -B native/media-store/build \
  -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_TESTING=ON \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/media-store/build --parallel
ctest --test-dir native/media-store/build --output-on-failure
```

### Sanitizers & Linting

```bash
# AddressSanitizer + UndefinedBehaviorSanitizer
cmake -S native/media-store -B native/media-store/build-asan \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DBUILD_TESTING=ON \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer"
cmake --build native/media-store/build-asan --parallel
ctest --test-dir native/media-store/build-asan --output-on-failure

# ThreadSanitizer
cmake -S native/media-store -B native/media-store/build-tsan \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DBUILD_TESTING=ON \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer"
cmake --build native/media-store/build-tsan --parallel
ctest --test-dir native/media-store/build-tsan --output-on-failure
```

From the repository root, run affected native tests with `npm run test:affected:native` and run `clang-tidy` checks on changed translation units with `npm run lint:native -- --build native/media-store/build`.

### Test Coverage (96 CTest Cases)

- **`tst_media_store` (7 tests)**: `media_store`, `media_store_wrong_thread_{open,read}`, and `media_store_fake_wrong_thread_{Ui,Render,Realtime,HostLane}` verify replacement-safe descriptor pinning, positional reads, local/fake grant enforcement, external-lane drain, progress subscription races, thread-role guards, and `RangeFetcher` back-pressure.
- **`tst_cache` (8 tests, `media_cache_*`, 20s timeout)**: Covers path sanitization, cancellation, sign-out cleanup, crash recovery of orphan staging directories, cross-process locking, LRU eviction, publish lock contention, and failed part-file cleanup.
- **`tst_partial` (22 tests, `media_partial_*`, 60s timeout)**: Covers ETag/`Last-Modified` validation, weak/missing validator fallback, `200` sequential fallback, short-body retries, signed URL refresh (`401`/`403`), bitmap crash recovery, stop, promotion, fast-start and trailing-index read patterns (`t5a-faststart`, `t5a-trailing`, `t5b`, `t5c`, `t11`), work-lane offloading, prefetch, priority preemption, and `Cache::acquireRanged`.
- **`tst_remote_media_store` (59 tests, `media_remote_*`, 60s timeout)**: Covers grants, local-folder HMAC proof/reprove/forged/replay/symlink checks, workspace file downloads, tRPC errors, batching and deduplication, 8 MiB metadata cap, single-worker async URL refresh, shared external `Lane`, cancellation, shutdown, sign-out, and TCP loopback tests (proxy, chunked/unframed transfers, inactivity timeout, priority, and ranged streaming).

## Related

- [AGENTS.md](AGENTS.md) and [native/AGENTS.md](../AGENTS.md) — package and native C++ ownership/threading rules
- [native/core](../core/README.md) — `Op<T>`, `Result<T>`, `Lane`, `Priority`, `Receiver`, `Subscription`, and `ThreadRole`
- [native/server-session](../server-session/README.md) and [native/net](../net/README.md) — `Transport`, `Authorizer`, and HTTP/egress primitives
- [native/providers](../providers/README.md), [native/timeline-player](../timeline-player/README.md), [native/timeline](../timeline/README.md), and [native/legacy-server-client](../legacy-server-client/README.md) — downstream consumers
- [Architecture Review](../../docs/plans/native-apps/architecture-review.md) and [Native Host Interface](../../docs/plans/native-apps/host-interface-native.md) — design background for `MediaStore` and the `nodetool_media_store` split
