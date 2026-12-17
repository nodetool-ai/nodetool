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
3. **Un-JITted save latency.** Heavy JSON walks and serialization in QuickJS forced structural workarounds (`ctx.afterReply`, `answerAtCommit`, compiled checks, splitting Read and Write into two runtimes) and still left the 5 MB timeline save right at the 500 ms T9 limit in [host-interface-native.md §9.1](host-interface-native.md) (~490 ms request-to-COMMIT, ~898 ms median / 961 ms p95 whole call after S4).

**Post-S4 5 MB timeline save breakdown** (from [spikes/host-r1/README.md](../../../native/graph-runner/spikes/host-r1/README.md), 4,667 clips, 1,789 tracks, 319,472 JSON values, 2,274 asset refs):

| Step | Median (ms) | Root cause |
| --- | --- | --- |
| Input decode + compiled `timelineUpdateInput` | 150 | Full 5 MB JSON parse and tree validation in QuickJS |
| `prepare` (stored parse and stringify) | 72 | `row.toDocument()` parses the stored 5 MB JSON just to preserve `templateId`, `source`, and omitted keys, then re-stringifies |
| `attach rule` (`checkSaveAttach`) | 202 | [closure.ts](../../../packages/protocol/src/closure.ts) `refsOf` walks all 319k objects in QuickJS across old and new documents |
| Transaction to COMMIT | 49–55 | SQLite compare-and-set, snapshot, and `document_mutations` insert |
| `project file` (phase 3) | 7 | Native folder write and hash |
| `reference set` (phase 3) | 247–255 | [document-refs.ts](../../../packages/models/src/document-refs.ts) `writeSet` builds 4,548 Drizzle rows and UUIDs and inserts chunks without a single prepared-statement transaction |
| Host boundary outside guest | ~68 | [local.cpp](../../../native/documents/src/local.cpp) `buildLocalSaveInput` parses and re-dumps the full 5 MB JSON to inject 5 metadata keys |

*(With `answerAtCommit: true` in [documents/entry.mjs](../../../native/graph-runner/guest/modules/documents/entry.mjs), local saves already return only the small revision object rather than the 75 ms `toTimelineSequence()` payload.)*

**Custom allocator note**

Both [quickjs_engine.cpp](../../../native/graph-runner/src/js/quickjs_engine.cpp) (`kCountedMalloc`) and [providers.cpp](../../../native/providers/src/providers.cpp) (`GuestHeap`) already pass custom `JSMallocFunctions` to `JS_NewRuntime2`. Backing each runtime with a dedicated `mimalloc` heap (`mi_heap_t`, calling `mi_heap_collect(heap, true)` after `JS_RunGC()` and falling back to `std::malloc` under ASan) fixes post-save OS footprint retention and isolates QuickJS churn from Qt and FFmpeg. It does not fix idle live heap, peak save memory, or multi-app duplication.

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
- [local.cpp](../../../native/documents/src/local.cpp) `buildLocalSaveInput` parses the full 5 MB document body into `nlohmann::json` just to attach 5 envelope fields (`kind`, `id`, `baseUpdatedAt`, `mutationId`, `editingInstance`) and dumps it back to a string before QuickJS parses it again (~68 ms).
- [document-kinds.ts](../../../packages/document-services/src/document-kinds.ts) parses the stored 5 MB `row.document` on every save to carry forward `templateId`, `source`, and omitted fields (~72 ms), and `documents.load` parses stored JSON into QuickJS only to re-stringify it (183 ms vs. 9 ms as raw stored text).
- [local.cpp](../../../native/documents/src/local.cpp) hand-maps kind names (`"sketch"` vs `"image_document"`) and checks both `camelCase` and `snake_case` fields (`updatedAt`/`updated_at`, `schemaVersion`/`schema_version`).
- [local.cpp](../../../native/rows/src/local.cpp) builds request JSON with a custom `quote()` helper.

**Impact**

Local calls pay three to four serialization passes and still carry the manual field-mapping drift that code generation was meant to remove.

---

### F8 · Asymmetric security boundary

Per-origin header injection (`EgressTable`) prevents a guest from leaking an API key to an arbitrary URL. That is solid defense-in-depth for one failure mode.

However, guests still run in-process without OS sandboxing and hold broad ambient authority over user data (writable SQLite, project folder writes, and driving agent tool loops) with no per-session spend cap. That model works for first-party signed code, but the manifest and third-party framing in [service-modules.md §8](service-modules.md) overstates how strong the isolation boundary actually is.

## Refactor Plan

Target direction across F1, F2, F3, F4, F5, F6, and F7:

- **F1 (Exports):** Replace per-module `dist/` slices with real `"sideEffects": false` subpath exports in `packages/{models,runtime,config}`, pass Node-only folder lock hooks through `Env`, and enforce guest-export cleanliness with `npm run check:guest-exports`.
- **F2 & F7 (C++ hot paths on QuickJS):** Keep QuickJS-ng instead of replacing the JS engine, and move the four measured save/load bottlenecks to C++ (`mimalloc` heap per runtime, single-pass C++ `refsOf` JSON scanner, transactional batched `DocumentRefs.writeSet`, zero-reparse save/load passthrough, and optional native timeline input check if T9 still needs headroom).
- **F3 (Single writer):** Enforce one SQLite writer per data folder. When a local server is running, native apps route writes to it over loopback and never open SQLite for writes. When offline, the native app holds an OS advisory `writer.lock`. Delete `change_log` triggers, the 250 ms poll loop, and the POSIX probe. (Promote to a shared local daemon later only if multi-app local usage requires it.)
- **F4 (Kill `Host`):** Delete the umbrella `Host` class and split `native/host/*` into flat CMake domain libraries (`native/core`, `native/net`, `native/media-store`, `native/documents`, `native/rows`, `native/providers`). Apps compose only the interfaces they use at `main()`.
- **F5 (One network stack):** Extract `provider_net.{h,cpp}` into a shared Qt-free `native/net` (`nodetool_net`) library on `libcurl` (`curl_multi`) and migrate server backends and probes onto it.
- **F6 (Remove legacy):** Delete unused `#8138` top-level `native/host/` immediately, quarantine `Legacy*` Qt files into `native/legacy-server-client/`, and replace the QML surface with a minimal `native/qt-bridge/`.

### Reasoning Tiers

- **low** — Mechanical deletions, file moves, CMake/CI wiring, or straightforward checks with 1-to-1 mappings.
- **mid** — Localized refactors within one library or package, subpath export splits, or swapping one transport/allocator behind an existing seam.
- **high** — Cross-boundary C++ or TypeScript interface design, streaming back-pressure/cancellation transport work, or splitting tightly coupled components without regressions.
- **xhigh** — Subtle cross-process concurrency, lock handoff, and crash-recovery state transitions.

### Dependency Graph

```mermaid
flowchart TD
    T1["T1 low: Delete #8138 native/host"] --> T2["T2 low: Delete callService dispatcher"]
    T1 --> T5["T5 mid: Slim native/core, kill Host"]
    T3["T3 mid: Quarantine Legacy* client"] --> T6["T6 high: Split native/media-store"]
    T3 --> T7["T7 high: Split native/documents and rows"]
    T5 --> T4["T4 mid: Add native/qt-bridge"]
    T1 --> T4
    T5 --> T6
    T5 --> T7
    T5 --> T8["T8 low: Move native/providers"]
    T6 --> T8
    T6 --> T9["T9 mid: Migrate timeline callers"]
    T7 --> T9
    T5 --> T10["T10 high: Extract native/net (libcurl)"]
    T8 --> T11["T11 mid: Rewire providers to net"]
    T10 --> T11
    T6 --> T12["T12 high: Move server backends off Qt"]
    T7 --> T12
    T10 --> T12
    T7 --> T18["T18 high: Single-writer lock and probe"]
    T10 --> T18
    T18 --> T19["T19 xhigh: Writer handoff and recovery"]
    T18 --> T20["T20 mid: Delete change_log machinery"]
    T19 --> T20
    T8 --> T21["T21 mid: Per-runtime mimalloc"]
    T7 --> T22["T22 high: C++ refsOf JSON scanner"]
    T15 --> T22
    T7 --> T23["T23 mid: Batched DocumentRefs.writeSet"]
    T7 --> T24["T24 mid: Cut redundant 5 MB JSON passes"]
    T17 --> T24
    T22 --> T25["T25 high: Native timeline input check (opt)"]
    T24 --> T25

    T13["T13 mid: Split models subpath exports"] --> T14["T14 mid: Split runtime/config exports"]
    T13 --> T15["T15 high: Move folder locks to Env"]
    T14 --> T15
    T13 --> T16["T16 low: Add check:guest-exports"]
    T14 --> T16
    T15 --> T17["T17 mid: Delete guest slices"]
    T16 --> T17
```

Track D (`T13`–`T17`) has zero dependencies on the C++ refactor (`T1`–`T12`, `T18`–`T25`) and can execute in parallel from day one.

### Tasks

#### Track A · Legacy Cleanup (F6)

| ID | Reasoning | Depends on | Task | Done when |
| --- | --- | --- | --- | --- |
| T1 | `low` | — | Delete unused `#8138` top-level `native/host/{CMakeLists.txt,include,src,tests}` (`HostClient`, `HostDbModel`, `HostCallResult`, `HostQmlSingleton`, `RemoteHostTransport`, `HostApi.cpp`). Remove top-level `native/host` from `scripts/test-affected-native.mjs`, `.github/workflows/native-graph-runner.yml`, and `native/AGENTS.md`. | `npm run test:affected:native -- --dry-run` and `npm run check:agents-docs` pass with no reference to legacy `nodetool_host`. |
| T2 | `low` | T1 | Remove the dead `callService` and `host.db.*` dispatcher from `native/graph-runner/guest/host/context.mjs` and its unused tests. | `graph-runner` ctest suite passes in Release and ASan. |
| T3 | `mid` | — | Move `LegacyAssetCache.cpp`, `LegacyServerClient.cpp`, `LegacyServerIdentity.cpp`, and `compat/` headers out of `native/host/server/` into `native/legacy-server-client/`, linked only by `native/timeline` and `native/timeline-player`. | `timeline` and `timeline-player` tests pass. `native/host/server/` contains zero `Legacy*` files. |
| T4 | `mid` | T1, T5 | Add `native/qt-bridge/` (`nodetool_qt_bridge`): `qt::Receiver` adapting `Op<T>::then` via `QPointer` + `Qt::QueuedConnection` and a thin typed `QAbstractListModel` diff helper. | Unit tests pass under ASan and TSan, verifying receiver destruction silences queued callbacks. |

#### Track B · Kill `Host`, Split Into Normal Modules (F4)

| ID | Reasoning | Depends on | Task | Done when |
| --- | --- | --- | --- | --- |
| T5 | `mid` | T1 | Slim `native/host/core/` into `native/core/` (`nodetool_core`): retain only `Result`, `Error`, `Op`, `Task`, `Receiver`, `Priority`, `ThreadRole`, `Lane`, and `ShutdownStatus`. Delete `host.h` (`Host` class). | `nodetool_core` builds with no Qt, QuickJS, JSON, or media/document headers. `tst_core` passes under ASan and TSan. |
| T6 | `high` | T3, T5 | Create `native/media-store/` (`nodetool_media_store`): own `MediaStore`, `MediaLease`, `ByteReader`, `MediaGrants`, `Cache`, `Partial`, `RangeScheduler`, local-file store, remote range store, and fake store. | `tst_media_store`, `tst_cache`, and `tst_partial` pass in Release, ASan+UBSan, and TSan. |
| T7 | `high` | T3, T5 | Create `native/documents/` (`nodetool_documents`) and `native/rows/` (`nodetool_rows`): each owns its abstract interface, grant struct, local guest impl, server tRPC impl, and fake. | Local, server loopback, and fake suites pass for both libraries under ASan and TSan. |
| T8 | `low` | T5, T6 | Move `native/host/providers/` to `native/providers/` (`nodetool_providers`), linking `nodetool_core` and `nodetool_media_store` directly. | `tst_host_providers` and `native/chat` tests pass. |
| T9 | `mid` | T6, T7 | Update `native/timeline` and `native/timeline-player` (`AutosaveController`, `ServerTimelineMedia`, `TimelineMediaHost`, `TimelineHostContext`, tests) to accept narrow `MediaStore&` and `Documents&` handles. Update `scripts/test-affected-native.mjs` and CI component matrix for the flat modules. Delete empty `native/host/`. | `timeline` and `timeline-player` test suites pass. `npm run test:affected:native -- --components native/core/src/lane.cpp` selects all domain libraries. |

#### Track C · Consolidate Networking Stacks (F5)

| ID | Reasoning | Depends on | Task | Done when |
| --- | --- | --- | --- | --- |
| T10 | `high` | T5 | Extract `provider_net.{h,cpp}` into `native/net/` (`nodetool_net`): one `libcurl` (`curl_multi`) worker thread, priority queue, bounded-back-pressure streaming sink, `std::stop_token` cancellation, optional `EgressPolicy` and auth header injection. | `tst_net` loopback tests (streaming, back-pressure, cancel within 20 ms, egress block, header injection) pass under ASan and TSan. |
| T11 | `mid` | T8, T10 | Rewire `native/providers/` onto `nodetool_net` and delete `provider_net.{h,cpp}` from `providers`. | All `tst_providers` cases pass unchanged under ASan and TSan. |
| T12 | `high` | T6, T7, T10 | Replace `Qt6::Network`, `QJsonDocument`, `QFile`, and `QCryptographicHash` in `native/media-store/` and `native/documents/` server backends (`transport.cpp`, `server.cpp`) with `nodetool_net`, `nlohmann::json`, `std::filesystem`, and portable SHA-256/HMAC. Drop all `Qt6::*` links from server backends. | `media-store` and `documents` server loopback tests pass with zero Qt headers or links. |

#### Track D · Fix Package Exports and Delete Slices (F1)

| ID | Reasoning | Depends on | Task | Done when |
| --- | --- | --- | --- | --- |
| T13 | `mid` | — | Add `"sideEffects": false` and subpath exports to `packages/models/package.json`: `./db-sqlite`, `./db-postgres`, `./reads`, and `./documents`. Keep `.` as the full Node barrel. Remove `postgres`, `migrations`, `Secret`, and `game-runtime` edges from `./db-sqlite` and `./reads`. | `npm run build:packages`, `npm run typecheck`, and `packages/models` tests pass. |
| T14 | `mid` | T13 | Add `"sideEffects": false` and subpath exports to `packages/runtime` (`./providers`, `./chat`, `./workspace`, `./media-ref`) and `packages/config` (`./paths`, `./types`). Update `packages/document-services` to import subpath exports and `@nodetool-ai/protocol/schema-checks/*`. | `packages/document-services`, `packages/runtime`, and `packages/websocket` tests pass. |
| T15 | `high` | T13, T14 | Move folder lock operations (`openExclusive`, `link`, `readlink`) and secret/cache hooks onto `SaveHost` (`Env`) in `packages/document-services` and `packages/models/src/document-file-sync.ts`. Provide the `node:fs/promises` adapter on Node and the `globalThis.__host.folders` adapter in QuickJS. | Document save contract suite passes identically on Node and QuickJS without `fs-promises.mjs` or `Secret` shims. |
| T16 | `low` | T13, T14 | Add `npm run check:guest-exports` (esbuild `platform: "neutral"` bundle check over each guest-safe subpath export failing on `postgres`, `zod`, migrations, or unapproved `node:*` imports) and wire it into `npm run check`. | `npm run check:guest-exports` passes and fails when a disallowed import is introduced in a test. |
| T17 | `mid` | T15, T16 | Switch `native/graph-runner/guest/modules/{reads,documents}` and `native/providers/guest/` onto the new subpath exports. Delete `modules/*/slices/` and `providers/guest/*-slice.mjs`. | `module-build.test.mjs`, `generate:service-modules:check`, and all guest C++ tests pass without regression in guest heap size. |

#### Track E · Simplify Dual-Writer SQLite (F3)

| ID | Reasoning | Depends on | Task | Done when |
| --- | --- | --- | --- | --- |
| T18 | `high` | T7, T10 | Implement single-writer ownership per data folder: add cross-platform OS advisory `writer.lock` (`flock` on POSIX, `LockFileEx` on Windows) in `native/documents/` and check `server.instance.json` via `nodetool_net` `/ready` (deleting the raw POSIX socket probe in `documents.cpp`). Route writes to the server backend whenever a local server answers. | Offline local saves acquire `writer.lock`. With a local server running, native apps never open SQLite for writes. |
| T19 | `xhigh` | T18 | Handle live ownership transitions: flush and settle pending autosaves when switching between local SQLite and local server (server starts while app is open, or server stops while app is open) without dropping edits or breaking `document_mutations` idempotency. | Crash and transition tests pass under TSan with zero lost edits or lock leaks. |
| T20 | `mid` | T18, T19 | Remove dual-writer `change_log` machinery: delete `change_log` SQLite triggers, the 250 ms server poll loop, `PRAGMA data_version` server cache invalidation, and `x-nodetool-change-log` probe headers/tests. | Server and native document tests pass with `change_log` triggers removed. |

#### Track F · QuickJS C++ Hot-Path & Footprint Optimizations (F2, F7)

Targets on the 5 MB timeline fixture (4,667 clips, 1,789 tracks, 2,274 asset refs): T9 ack under 250 ms p95 (down from 490–502 ms), whole save under 300 ms p95 (down from 898–961 ms), T13 raw load under 20 ms p95 (down from 183 ms), and post-save macOS `phys_footprint` near live heap (down from 638–691 MB).

| ID | Reasoning | Depends on | Task | Done when |
| --- | --- | --- | --- | --- |
| T21 | `mid` | T8 | Back `JS_NewRuntime2` in [quickjs_engine.cpp](../../../native/graph-runner/src/js/quickjs_engine.cpp) and [providers.cpp](../../../native/providers/src/providers.cpp) with a per-runtime `mimalloc` heap (`mi_heap_t` created and destroyed on the owning lane thread, `mi_heap_collect(heap, true)` after `JS_RunGC()` in `collectIfIdle`, bypassed to `std::malloc` under ASan). | ASan, UBSan, and TSan suites pass, and post-save macOS `phys_footprint` drops near live heap after 25 consecutive 5 MB timeline saves. |
| T22 | `high` | T7, T15 | Add a single-pass C++ JSON SAX scanner implementing [closure.ts](../../../packages/protocol/src/closure.ts) `refsOf` rules (`asset://`, `/api/storage/`, `/(?:asset\|entity)_?ids?$/i`, `/by_?asset_?id$/i`, and `ntlayer:` envelopes) on raw JSON text. Expose it as `__host.refsOf(jsonText)` and inject via `SaveHost.refsOf` so Node keeps the TS path and `checkSaveAttach` skips parsing the stored 5 MB document into QuickJS. | Contract tests verify byte-equal sorted output between C++ and TS `refsOf` across every document kind and edge fixture (including sketches). `attach rule` drops from 202 ms to under 15 ms on the 5 MB timeline fixture. |
| T23 | `mid` | T7 | Optimize `DocumentRefs.writeSet` in [document-refs.ts](../../../packages/models/src/document-refs.ts) and `publishSave` in [refs.ts](../../../packages/document-services/src/refs.ts): wrap delete + insert in one SQLite transaction, use one prepared statement in a tight loop (or a native bulk-insert helper) instead of multi-chunk Drizzle query building for 4,548 rows, and skip rewriting unchanged ref sets when the eligible set and hash match. | `document-refs` and save contract tests pass on SQLite and Postgres. Phase-3 `reference set` drops from 247–255 ms to under 20 ms on the 5 MB timeline fixture. |
| T24 | `mid` | T7, T17 | Remove redundant 5 MB JSON round-trips across the C++/QuickJS boundary. Wrap request metadata around raw body UTF-8 bytes in [local.cpp](../../../native/documents/src/local.cpp) (`buildLocalSaveInput`) without `nlohmann::json::parse` + `dump`. Avoid full `row.toDocument()` parsing in [document-kinds.ts](../../../packages/document-services/src/document-kinds.ts) on full-document timeline saves when only `templateId`/`source` need preserving. Remove the extra `JSON.parse(JSON.stringify(value))` in [reads/entry.mjs](../../../native/graph-runner/guest/modules/reads/entry.mjs) and pass stored document text straight through on `documents.load`. | Save and load contract suites pass unchanged. Host boundary + `prepare` drop from ~140 ms to under 25 ms, and `documents.load` drops from 183 ms to under 20 ms on the 5 MB fixture. |
| T25 | `high` | T22, T24 | *(Conditional — run only if T9 p95 after `T21`–`T24` still misses target margin.)* Move `timelineUpdateInput` structural validation (currently 150 ms in QuickJS) onto a C++ validator generated from or contract-tested against `@nodetool-ai/protocol/schema-checks/timeline.js` (same error paths and `UNKNOWN_FIELDS` output). | Validator parity suite matches compiled TS check verdicts and issue paths on valid and mutated fixtures, and 5 MB T9 ack stays under 150 ms p95. |
