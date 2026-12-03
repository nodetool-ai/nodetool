# Native Architecture Critique

Review of the native Host and service-module architecture documented in [native-architecture.md](../../native-architecture.md), [host-interface-native.md](host-interface-native.md), and [service-modules.md](service-modules.md), grounded in the current implementation under `native/host/` and `native/graph-runner/`.

Two parts of the design stand on strong ground:

- **Media path.** `MediaLease`, `ByteReader`, and the Qt-free `host/cache` range scheduler handle local zero-copy playback, revision pinning, and partial remote fetches cleanly.
- **Concurrency and testability.** `Op<T>`, `setThreadRole`, one-way lane ordering (`caller -> read/write/work -> net`), and sanitizer-tested CMake components keep threading discipline explicit.

The structural problems sit in the middle layers: running Node-shaped TypeScript inside multiple QuickJS runtimes, coordinating dual SQLite writers, and stretching one `Host` interface across unrelated domains.

## Summary

| Code | Area | Severity | Core issue |
| --- | --- | --- | --- |
| F1 | QuickJS slices and shims | High | Re-exporting deep `dist/` files and faking Node APIs builds a fragile compatibility layer |
| F2 | QuickJS memory and CPU | Medium | Post-save OS footprint retention, multi-app duplication, and un-JITted save latency |
| F3 | Dual-writer SQLite | High | Local server plus direct native SQLite writes create distributed-systems complexity on one machine |
| F4 | `Host` god-interface | Medium | Nine unrelated subsystems on core `Host` fight D26's small-library split |
| F5 | Network stacks and POSIX | Medium | Three HTTP/socket stacks and raw POSIX calls break uniformity and Windows portability |
| F6 | Split `native/host` stacks | High | Legacy `#8138` QML module and new `host/core` libraries coexist with no QML bridge yet |
| F7 | Serialization boundary | Medium | Multiple JSON round-trips and hand-coded field glue remain despite code generation |
| F8 | Security boundary | Low | Strong key isolation paired with broad ambient file/DB authority weakens third-party framing |

## Findings

### F1 · Custom Node runtime and manual `dist/` slicing

The central bet of the architecture is running server TypeScript unchanged in QuickJS to avoid rewriting business rules in C++. In practice, that cost has shifted into maintaining a bespoke Node compatibility layer and hand-written bundle slices.

**Evidence**

- `native/graph-runner/guest/modules/documents/slices/` holds 13 shim and slice files, `reads/slices/` holds 6, [module-contract.mjs](../../../native/graph-runner/guest/module-contract.mjs) is 607 lines, and `native/host/providers/guest/` keeps its own trims and slices.
- [documents/slices/models.mjs](../../../native/graph-runner/guest/modules/documents/slices/models.mjs) re-exports more than 35 deep internal `packages/models/dist/*.js` paths solely to avoid pulling migrations and game runtime code into the bundle.
- QuickJS emulates Node internals: a single-slot `AsyncLocalStorage` (safe only under serial execution), `fs/promises` exclusive descriptors plus `link`/`readlink` folder locks ([fs-promises.mjs](../../../native/graph-runner/guest/modules/documents/slices/fs-promises.mjs)), `better-sqlite3`, and Web Streams.

**Impact**

Every refactor of internal files in `packages/models` or `packages/document-services` can break a guest slice. Adding the next six modules (`settings`, `chat`, `library`, `appState`, expanded `documents`, and `providers`) multiplies this coupling linearly.

---

### F2 · QuickJS memory footprint and interpreter latency

Idle base memory inside one heavy desktop editor (`timeline` or `node-editor`) is manageable: roughly 35 MiB heap (`reads`), 48 MiB heap (`documents`), and 47 MB RSS (`providers`), with no leak across repeated saves. The real cost shows up in three narrower places:

1. **OS allocator retention after large saves.** QuickJS uses a non-compacting GC backed by system `malloc`. In the R1 spike, saving a 5 MB timeline spiked live heap by ~100 MB (four 10 MB UTF-16 copies of the document text plus two ~19 MB parsed trees plus the 11 MB check output). Even after `collectIfIdle` returned live heap to baseline, macOS `phys_footprint` remained at 638–691 MB because the allocator held fragmented freed pages.
2. **Multi-app duplication.** [vision.md](vision.md) expects users to keep three or four small native tools open at once. Embedding `reads`, `documents`, and `providers` in every process duplicates ~130–160 MB of JS heaps per app, making small tools (`chat`, `files`, `model-picker`) disproportionately heavy.
3. **Un-JITted save latency.** Heavy JSON validation and walks in QuickJS already forced structural workarounds (`ctx.afterReply`, `answerAtCommit`, compiled Zod checks, splitting Read and Write into two runtimes) and still missed the 500 ms T9 save target in [host-interface-native.md §9.1](host-interface-native.md).

**Custom allocator note**

Both [quickjs_engine.cpp](../../../native/graph-runner/src/js/quickjs_engine.cpp) (`kCountedMalloc`) and [providers.cpp](../../../native/host/providers/src/providers.cpp) (`GuestHeap`) already pass custom `JSMallocFunctions` to `JS_NewRuntime2`. Backing each runtime with a dedicated `mimalloc` heap (`mi_heap_t`, calling `mi_heap_collect(heap, true)` after `JS_RunGC()` and falling back to `std::malloc` under ASan) fixes post-save OS footprint retention and isolates QuickJS churn from Qt and FFmpeg. It does not fix idle live heap, peak save memory, or multi-app duplication.

---

### F3 · Dual-writer SQLite and local-server coexistence

Allowing both a native write guest and a running local server to mutate the same SQLite database and project folders (D14, D17) introduces distributed-systems machinery for a single-machine problem.

**Required moving parts**

- SQLite triggers on every watched table writing to a bounded `change_log` (with `Resync` fallback on pruning).
- A 250 ms server poll plus `PRAGMA data_version` cache invalidation.
- `server.instance.json` HMAC folder proofs (D17) and an older-server `x-nodetool-change-log` probe.
- Folder lock files, `document_mutations` replay, and `withHeldEffects` / `afterReply` project-file synchronization.

**Impact**

Every new table, migration, or server instance edge case must preserve dual-writer invariants. All of this exists only because native apps open SQLite directly even when a local server or sibling native app is already running.

---

### F4 · `Host` as a god-interface vs D26 componentization

The planned `Host` surface spans nine unrelated domains: `media`, `documents`, `rows`, `providers`, `secrets`, `settings`, `runs`, `generations`, and `files` (where `files` itself mixes workspace files, fonts, examples, storage retention, vector stores, and model/node/pack catalogs per D33).

**Tension**

D26 aims for small, independent CMake libraries so an app links only what it needs. Adding nine domain accessors to core `Host` pulls every domain type into `native/host/core`, where any header change already triggers rebuilds across every Host component. Either `Host` turns into a monolith, or apps compose narrow interfaces directly and leave `Host` as an unnecessary wrapper.

---

### F5 · Three networking stacks and unabstracted POSIX calls

The C++ tree maintains three separate networking implementations:

| Component | Stack |
| --- | --- |
| `host/server` | `Qt6::Network` and `Qt6::WebSockets` |
| `host/providers` | `libcurl` (`curl_multi`) |
| `host/local` server probe | Raw POSIX sockets (`<sys/socket.h>`, `<poll.h>`) in [documents.cpp](../../../native/host/local/src/documents.cpp) |

**Impact**

Each stack has separate TLS trust stores, proxy handling, cancellation semantics, and platform behavior. The raw POSIX headers in [documents.cpp](../../../native/host/local/src/documents.cpp) and the `link`/`readlink` lock calls in [fs-promises.mjs](../../../native/graph-runner/guest/modules/documents/slices/fs-promises.mjs) are direct Windows portability hazards despite Windows being a planned target.

---

### F6 · Two competing Host stacks and missing Qt/QML bridge

Top-level [native/host/CMakeLists.txt](../../../native/host/CMakeLists.txt) still builds the `#8138` `NodeTool.Host` QML module (`HostClient`, `HostDbModel`, `RemoteHostTransport`, `GraphRunner::call`, publicly linking `nodetool_graph_runner`). Underneath it, `host/{core,cache,server,local,fake,providers}` implement the new architecture with no `nodetool_host_qt` or `nodetool_host_qml` adapter yet.

Meanwhile, `Host::rows()` exists only on `LocalHost`, and `LocalHost::media()` returns `Unsupported`. Until the Qt/QML bridge lands and the legacy target is retired, no QML app actually talks through one backend-agnostic `Host` boundary.

---

### F7 · Redundant JSON serialization and hand-coded glue

D5 and D13 target generated typed C++ structs with no JSON string members. Today, [generate-service-modules.mjs](../../../scripts/generate-service-modules.mjs) emits JSON-string dispatch wrappers (`Op<Bytes>`).

**Evidence**

- [reads/entry.mjs](../../../native/graph-runner/guest/modules/reads/entry.mjs) calls `JSON.parse(JSON.stringify(value))` before `serveModule` stringifies the result again, and C++ parses it a third time with `nlohmann::json`.
- [documents.cpp](../../../native/host/local/src/documents.cpp) hand-maps kind names (`"sketch"` vs `"image_document"`) and checks both `camelCase` and `snake_case` fields (`updatedAt`/`updated_at`, `schemaVersion`/`schema_version`).
- [reads.cpp](../../../native/host/local/src/reads.cpp) builds request JSON with a custom `quote()` helper.

**Impact**

Local calls pay three to four serialization passes and still carry the manual field-mapping drift that code generation was meant to remove.

---

### F8 · Asymmetric security boundary

Per-origin header injection (`EgressTable`) prevents a guest from leaking an API key to an arbitrary URL. That is solid defense-in-depth for one failure mode.

However, guests still run in-process without OS sandboxing and hold broad ambient authority over user data (writable SQLite, project folder writes, and driving agent tool loops) with no per-session spend cap. That model works for first-party signed code, but the manifest and third-party framing in [service-modules.md §8](service-modules.md) overstates how strong the isolation boundary actually is.

## Design Alternatives

### O1 · Shared local Host daemon instead of per-app QuickJS runtimes

Run one lightweight local Host process per user data folder over a Unix domain socket or Windows named pipe. That process owns the SQLite writer, the service-module runtimes, and cache coordination.

- Eliminates multi-app JS heap multiplication when 3–4 native tools are open (F2).
- Removes or drastically simplifies dual-writer SQLite triggers, `change_log` polling, and folder-ownership probes (F3).
- Keeps thin native apps and generated mini-apps small and fast to launch.

### O2 · Real subpath exports in `packages/` instead of `dist/` slices

Move the slicing boundary into the TypeScript packages themselves (`@nodetool-ai/models/core`, `@nodetool-ai/models/documents`, `@nodetool-ai/runtime/providers`) with strict lint and build checks guaranteeing zero Node-only side effects in those entry points. Delete the per-module `slices/` directories that reach into `packages/*/dist/` (F1).

### O3 · Composable narrow interfaces and one HTTP stack

Keep `native/host/core` minimal (`Op`, `Result`, `Lane`, `Grants`, `MediaLease`), let each domain own its own abstract interface library, and inject only the capabilities an app uses instead of growing a 9-accessor `Host` god-interface (F4). Standardize on `libcurl` across `host/server`, `host/providers`, and local probes so `host/server` drops its `Qt6::Network` dependency and Windows networking is solved once (F5).
