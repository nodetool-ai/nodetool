---
layout: page
title: "Native Runtime & Asset Service Architecture"
description: "System topology, headless native binaries, two-layer document sessions, unified AssetBackend, native graph runner, and binary packaging."
---

NodeTool executes local storage, workflow runs, live document drafts, audio rendering, and desktop integration through headless C++ binaries paired with a single `AssetBackend` contract across local and cloud deployments.

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    Web["Web UI"]
    Electron["Electron Desktop"]
    CLI["CLI (nodetool)"]
    NativeApps["Native Qt Apps\n(timeline, node-editor, chat, game)"]
  end

  subgraph Server["Node Server (@nodetool-ai/websocket)"]
    Routes["REST / tRPC / WS / MCP"]
    MediaHooks["withAssetMediaHooks\n(duration, thumbnails, proxies)"]
    AssetRes["AssetBackend Resolver\n(R8 single-user vs multi-tenant)"]
    DocMgr["NativeDocumentSessionManager\n(protocol v2 + fallback)"]
  end

  subgraph LocalRuntime["Local Native Runtime"]
    Daemon["nodetool-daemon\n(resident single writer)"]
    Migrate["nodetool-migrate\n(schema child)"]
    Scheduler["nodetool-scheduler\n(triggers.v1 child)"]
    GraphRunner["nodetool-graph-runner\n+ guest.bin / guest.assets"]
    DocSvc["timeline-document-service\n(live drafts, protocol v2)"]
    Helpers["On-demand & Desktop Helpers\n(realtime, mcp-relay, timeline-ops,\ntimeline-render, VstHost, account-helper)"]
  end

  subgraph LocalStore["Local Persistence"]
    SQLite["SQLite\n(nodetool.sqlite3 + vectorstore.db)"]
    ProjectDir["Project Folders\n(PinnedDir, FolderLock, .nodetool/staging)"]
  end

  subgraph CloudStore["Cloud / Multi-Tenant / NODETOOL_DAEMON=0"]
    WorkspaceBackend["WorkspaceAssetBackend\n(strict tenant isolation)"]
    CloudDB["PostgreSQL / Supabase / SQLite"]
    ObjStore["Object Storage Workspace\n(S3 / R2 / Supabase Storage)"]
  end

  Web --> Routes
  Electron --> Routes
  Electron --> Helpers
  CLI --> AssetRes
  CLI --> Daemon
  NativeApps --> Daemon
  NativeApps --> DocSvc
  NativeApps --> Helpers

  Routes --> MediaHooks
  Routes --> DocMgr
  MediaHooks --> AssetRes

  AssetRes -->|"Local single-user\n(DaemonAssetBackend,\nnodetool-server-assets)"| Daemon
  AssetRes -->|"Cloud / Postgres /\nNODETOOL_DAEMON=0"| WorkspaceBackend

  DocMgr -->|"Optional live session"| DocSvc
  DocMgr -.->|"documents.draft-assets.v1"| Daemon

  Daemon --> Migrate
  Daemon --> Scheduler
  Scheduler --> GraphRunner
  Daemon --> SQLite
  Daemon --> ProjectDir
  GraphRunner --> Daemon

  WorkspaceBackend --> CloudDB
  WorkspaceBackend --> ObjStore
```

On a local single-user host, `nodetool-daemon` holds `writer.lock` on `nodetool.sqlite3` and serializes mutations to SQLite and project folders across the server, CLI, and native apps. On cloud, PostgreSQL, multi-tenant, or `NODETOOL_DAEMON=0` hosts, the server bypasses the daemon and runs all persistence through `WorkspaceAssetBackend` and Drizzle.

## Headless Native Binaries and Ownership Boundaries

NodeTool builds eleven headless C++ binaries across two npm platform package families and three standalone or desktop-bundled targets.

| Binary | Source directory | npm distribution family | Launch mode | Protocol | Invoking surfaces |
| --- | --- | --- | --- | --- | --- |
| `nodetool-daemon` | `native/daemon/server/` | `@nodetool-ai/daemon-<target>` | Resident (auto-started on demand, idle exit) | Binary framed RPC (wire v2) over Unix socket or Windows named pipe | `@nodetool-ai/websocket`, `@nodetool-ai/cli`, `@nodetool-ai/asset-services`, `@nodetool-ai/sidecar`, Electron, Native Qt apps, `nodetool-graph-runner` |
| `nodetool-scheduler` | `native/daemon/scheduler/` | `@nodetool-ai/daemon-<target>` | Supervised child of `nodetool-daemon` | Internal supervisor channel + daemon client (`triggers.v1`) | `nodetool-daemon` (`SchedulerSupervisor`) only |
| `nodetool-migrate` | `native/datastore/migrate/` | `@nodetool-ai/daemon-<target>` | Short-lived child (`--parent-locked`) | CLI args + exit codes (`0`..`4`), runs `modules/migrate.bin` | `nodetool-daemon` while holding `writer.lock` |
| `nodetool-realtime` | `native/realtime/` | `@nodetool-ai/daemon-<target>` | One-shot CLI | JSON plan input, manifest + WAV output, `live bench` JSON report (`0`/`1`/`2`) | `@nodetool-ai/realtime-compiler/native`, CLI |
| `nodetool-mcp-relay` | `native/mcp/` | `@nodetool-ai/daemon-<target>` | Stdio process owned by external MCP client | JSON-RPC MCP over stdio (relays to native app or Node sidecar) | External MCP clients configured via `@nodetool-ai/cli-mcp`, desktop bundles |
| `nodetool-graph-runner` (+ `guest.bin` / `guest.js`) | `native/graph-runner/` | `@nodetool-ai/native-runtime-<target>` (assets in `@nodetool-ai/native-runtime`) | One-shot CLI or `module-serve` worker | NDJSON `ProcessingMessage` stream on stdout (`0`/`1`/`2`), NDJSON module RPC | `@nodetool-ai/native-runtime`, `nodetool-scheduler`, native `gr::ModuleRuntime` hosts |
| `timeline-document-service` | `native/timeline/src/documentservice/` | `@nodetool-ai/native-runtime-<target>` | Private child (`--exit-on-stdin-close`) or detached `--shared` worker | First-line JSON endpoint with secret token, then newline-delimited JSON TCP (protocol v2) | `@nodetool-ai/service-runtime`, `@nodetool-ai/websocket` (`NativeDocumentSessionManager`), `nodetool-timeline` |
| `timeline-ops` | `native/timeline/` (`CMakeLists.txt` target `timeline-ops`) | Standalone dev/CI conformance binary (not published to npm) | One-shot or `--jsonl` CLI | JSON / JSONL stdin and stdout over `timeline_edit_core` | `native/timeline/scripts/op-conformance.mjs`, Vitest differential suites |
| `nodetool-timeline-render` | `native/timeline-render/` | Planned O1 addition to `@nodetool-ai/native-runtime-<target>` (desktop apps bundle CMake target directly) | One-shot CLI (`capabilities`, `probe`, `export`, `stills`, `render-audio`) or persistent `frame-server --stdio` | Versioned job manifest JSON, JSONL stderr progress, JSON stdout summary, exit codes `0`..`5` | Planned unified renderer for `nodetool-timeline`, `@nodetool-ai/cli-timeline`, `RenderTimeline`, `preview_timeline_frame` |
| `NodeToolVstHost` | `native/vst-host/` | Desktop app bundle / standalone build (not in core npm families; JUCE AGPLv3/commercial) | On-demand child process (`--scan` spawns isolated scanner) | JSON-line stdin/stdout (`protocol: 1`) + file-backed `MAP_SHARED` audio/MIDI ring + Unix wakeup socket | Electron (`electron/src/vstHost.ts`), `nodetool-timeline`, `@nodetool-ai/agents` |
| `nodetool-account-helper` | `native/account-helper/` | Signed desktop app bundle only (`electron/src/cloudAccount.ts` refuses external paths) | Resident child of Electron main | Newline-delimited JSON stdin/stdout (`protocol: 2`) forwarding HTTPS calls via Electron `net.fetch` | Electron main process (`electron/src/cloudAccount.ts`), sharing `account.lock` with native Qt apps |

Ownership rules across these binaries:

- `nodetool-daemon` is the only process that starts `nodetool-migrate` and `nodetool-scheduler`. Clients never spawn them directly.
- `nodetool-mcp-relay` is owned by the external MCP client and exits on stdin EOF.
- `nodetool-account-helper` runs only from the signed Electron bundle because it guards OS keychain credentials and `account.lock`.
- `nodetool-timeline-render` ships on its own gated rollout track (`A1` -> `A2` -> `A4` -> `A3` -> `A5` -> `A6`), subject to per-target packaging budgets and real encoder open-and-encode probes.

## Two-Layer Document Architecture

Document persistence and live collaborative editing are separated into two layers with distinct consistency guarantees.

### Layer 1: Durable Document Persistence

NodeTool manages ten document kinds split across eight dedicated document-table kinds and two asset-backed document kinds:

- Seven dedicated-table kinds declare typed `SaveBodies` and project-folder file sync rules in `packages/document-services/src/document-kinds.ts`: `workflow`, `timeline`, `storyboard`, `script`, `sketch` (`image_document`), `application`, and `jsscript`.
- `game` documents persist through dedicated database tables (`games`, `game_draft_changes`) and project-folder game models (`native/game`, `packages/game-runtime`) under the same storage boundary.
- Two asset-backed document kinds (`model3d` and `text-document`) persist on `nodetool_assets` through `AssetBackend` (`packages/asset-services/src/text-documents.ts` and `packages/model3d/src/operations.ts`).

Every save validates optimistic concurrency (`expectedUpdatedAt` and `mutationId`), writes the database row and project-folder file atomically (via `nodetool-daemon`'s `store.generic.v1` `rows.write` + `file_batch` under `writer.lock` on local hosts, or Drizzle + `Workspace` on cloud/no-daemon hosts), records autosave or checkpoint versions, and publishes a `ChangeEvent` carrying `writerInstance`.

### Layer 2: Live Collaborative Draft Sessions (`timeline-document-service`)

For `timeline`, `script`, and `storyboard` documents, hosts can attach an optional live editing session backed by `timeline-document-service` (protocol v2):

- **Private server-managed sessions (`packages/websocket/src/lib/native-document-sessions.ts`)**: Bound server-side to the authenticated `userId`, verified owner/editor role, and full 32-hex document ID. Callers never supply raw loopback ports or connection tokens. The server writes an immutable seed and `--state` checkpoint inside a private `0o700` per-session directory, launches the service with `--exit-on-stdin-close`, and removes the directory after confirmed child exit.
- **Shared local sessions (`--shared --state CHECKPOINT SEED`)**: First process wins the discovery lock, writes a private endpoint file, listens on loopback, and exits three seconds after the final disconnect (or ten seconds with no connection). Never mix private and `--shared` modes for one live document.
- **Protocol v2 mechanics**: Clients authenticate with `open` (`token`), receive a full `snapshot` (`revision`, `savedRevision`, `history`), and submit `edit`, `edit_batch` (1 to 32 atomic operations), `undo`, `redo`, and `save` requests. The service retains 64 shared undo entries and 128 mutation receipts for idempotent `replay` and `allowIndependent` conflict checks. Protocol v1 endpoints are rejected before attach.
- **Open-draft asset protection (`documents.draft-assets.v1`)**: While a draft session is open on a daemon-backed host, the host registers the draft's referenced assets via `documents.draft.register` pinned to the client's `connectionGeneration()`. `nodetool-daemon` validates that referenced rows and files exist, refuses `assets.delete`, `rows.write` asset deletions, and `assets.rescan` pruning with `in_use` while the draft is live, and clears registrations on `documents.draft.release` or disconnect.
- **Graceful fallback**: `NativeDocumentSessionManager` lazy-imports `@nodetool-ai/document-services/native-session`. When `timeline-document-service` is absent (such as Docker, cloud, or `linux-arm64`), sessions return `{ mode: "fallback" }` and edits save through Layer 1 directly. When the daemon does not advertise `documents.draft-assets.v1`, draft protection degrades to a no-op handle without blocking startup.

For the planned consolidation of live document state onto one Qt-free C++20 document core (compiled to static native libraries for `nodetool-daemon` and Qt apps, a Node N-API addon with WASM fallback for Cloud `WorkspaceDocumentBackend`, and a browser WebAssembly module for optimistic local apply) with shared undo/redo, incremental deltas, and headless MCP, see [Unified Headless Document State (O1) — Specification](plans/unified-headless-document-state.md).

Phase 0 of that consolidation provides the shared foundation:

- **Qt-free C++20 core (`native/document-cores/common/`)**: Single `savejson` implementation (shared with `nodetool-daemon`), deterministic `idSeed` SHA-256 ID minting, and an exception-trapping C ABI (`c_abi.h`) compiled to static native libraries, a Node N-API v8 addon (`@nodetool-ai/document-cores`), and a WebAssembly fallback (`@nodetool-ai/document-cores-wasm`).
- **Document backend and optimistic session (`packages/document-services/src/backend/`, `packages/document-services/src/optimistic/`)**: Shared `DocumentBackend` contract (`WorkspaceDocumentBackend`, `DaemonDocumentBackend`), `OptimisticDocumentSession` queue/rebase/undo state machine, and revisioned schema tables (`document_undo_entries`, `document_revision_deltas`).

## Unified Asset Service (`AssetBackend`, O1)

All asset reads, uploads, generated outputs, metadata edits, byte replacements, deletes, external links, cross-project transfers, folder rescans, and Markdown text-document versions run through one `AssetBackend` interface exported from `@nodetool-ai/asset-services/backend` (`packages/asset-services/src/backend/index.ts`).

### Backends and Process-Wide Routing

`packages/websocket/src/lib/asset-backend.ts` installs one process-wide resolver (`setAssetBackendResolver` / `resolveAssetBackend`) enforced by rule R8:

1. **`DaemonAssetBackend`** (`packages/asset-services/src/backend/daemon-backend.ts`): Selected only when `selectServerDatabaseBackend()` returns `"daemon"` and `userId === LOCAL_DAEMON_OWNER_ID` (`"1"`). Opens a dedicated trusted `DaemonClient` (`identity: { kind: "trusted", name: "nodetool-server-assets" }`) requesting eight capabilities:
   `rows.read.v1`, `changes.v1`, `assets.write.v1`, `assets.manage.v1`, `assets.discard.v1`, `assets.localPath.v1`, `store.generic.v1`, and `assets.unified.v1`.
   Using a dedicated writer identity ensures `startDaemonChangeFeedBridge` delivers every asset `ChangeEvent` to `ResourceChangeBus` across web and native clients without self-echo suppression. Markdown text documents and versions run over `store.generic.v1` (`packages/asset-services/src/backend/daemon-text-documents.ts`), matching the native C++ client.
2. **`WorkspaceAssetBackend`** (`packages/asset-services/src/backend/workspace-backend.ts`): Selected for NodeTool Cloud, PostgreSQL/Supabase, multi-tenant servers, `:memory:` SQLite, `NODETOOL_DAEMON=0`, or any `userId !== LOCAL_DAEMON_OWNER_ID`. Contains zero daemon imports. Enforces R8 tenant isolation by scoping every query, directory ID, copy, move, and delete to `(userId, projectId)` and refusing local `createExternal` and absolute-path `relink` on cloud or production profiles (`AssetForbiddenError` / `AssetUnsupportedError`).

### Shared Host Media-Derivation Decorator

`withAssetMediaHooks(backend, hooks)` (`packages/asset-services/src/backend/media-hooks.ts`) wraps both `DaemonAssetBackend` and `WorkspaceAssetBackend` so `nodetool-daemon` stays free of image, PDF, and video codec dependencies while every surface gets identical media derivations:

- **Pre-commit duration probing**: Probes timed audio/video via `probeAssetDurationSeconds` before `save`, byte-replacing `update`, `createExternal`, and `relink` so `duration` commits atomically with the asset row.
- **Post-write thumbnails and proxies**: Cancels pending `thumbnail-repair` jobs, invalidates stale thumbnails on replace/relink, generates `_thumb.jpg` via `storeAssetThumbnail`, and invokes `onVideoWritten` to discard stale proxies and enqueue `scheduleVideoProxy`.
- **Pre-delete cancellation**: Invokes `onBeforeDelete(assetIds)` before unlink to cancel active `videoProxyQueue` and `thumbnail-repair` work so background jobs cannot recreate derived files after deletion.

### Resolved Architectural Invariants (`Q1`–`Q5`)

| Code | Invariant | Implementation |
| --- | --- | --- |
| **Q1** | Saved-document reference refusal on both backends | `DaemonAssetBackend.delete` runs `requireAssetsUnreferenced` (`native/daemon/server/asset_reference_store.cpp`) across saved document tables, versions, thumbnails, Markdown files, entities, and open drafts. `WorkspaceAssetBackend.delete` runs `findSavedAssetReferences` (`packages/asset-services/src/asset-references.ts`). Both reject referenced deletes with `AssetInUseError` (HTTP `409` / tRPC `CONFLICT`). |
| **Q2** | Full local folder reconciliation owned by C++ `assets.rescan` | `assets.rescan({ reconcile: true })` (`native/daemon/server/gap_store.cpp`) handles new-file discovery, hash-based move/rename matching, `workspace_offline` marking, and in-flux transfer exclusion. `reconcileProjectIndex` (`packages/project-services/src/project-index.ts`) delegates to `backend.rescan({ reconcile: true })` in daemon mode instead of mutating local folders from Node. |
| **Q3** | Single capability gate (`assets.unified.v1`) and whole-backend fallback | `connectServerAssetBackend` requires `assets.unified.v1` and allows §6.5 `retire` upgrade handoff when an older daemon is running and a newer binary is installed. If no upgraded daemon binary is available and the handshake fails with `AssetUnsupportedError`, the server falls back as a whole to `WorkspaceAssetBackend` rather than splitting routes across two writers. |
| **Q4** | Direct-to-`.part` multipart upload streaming | In `packages/websocket/src/lib/local-asset-upload.ts`, when `DaemonAssetBackend` is active and the `json`/`asset` metadata part precedes `file`, `POST /api/assets` and `POST /api/assets/replace` call `backend.stage(...)` and stream bytes directly into `.nodetool/staging/<handle>.part` via `openSafeStagingWriteStream` (one disk write). When `file` arrives first or on `WorkspaceAssetBackend`, uploads stage in `/tmp` before `save`/`update`. |
| **Q5** | Permanent `savefiles::FolderLock` in `GapStore` | `GapStore` and `assetmanage` acquire `savefiles::FolderLock` (`native/daemon/server/folder_lock.cpp`) around project-folder filesystem mutations (in sorted project order for cross-project copy and move) permanently, protecting against concurrent `NODETOOL_DAEMON=0` CLI runs. |

### Security, Confinement, and Durability Guarantees

- **`PinnedDir` no-follow confinement (`native/daemon/server/gap_files.h`)**: Opens project roots and subdirectories without following symlinks or Windows reparse points across imports, byte replacements, cross-project copies/moves, `collectLinked`, and reference scans.
- **Symlink-safe TypeScript staging and confined reads (`packages/asset-services/src/backend/safe-staging.ts`)**: `openSafeStagingFileForWrite` validates non-symlink `.nodetool/staging` parents, opens `.part` files with `O_WRONLY | O_NOFOLLOW`, verifies regular file type, `nlink === 1`, owner UID, and `(dev, ino)` stability via `fstat` before truncating. `readConfinedRegularFile` walks each path segment with `lstat` and opens the leaf with `O_RDONLY | O_NOFOLLOW`.
- **`FS-14` backup and journal crash recovery (`native/daemon/server/gap_store.cpp`)**: Imports write a `.nodetool/staging/<handle>.json` journal before placing visible files, and byte replacements journal a `.bak` copy before overwriting. On restart or SQLite commit failure, recovery cleans uncommitted staging files and restores original bytes unless a hash check shows an external edit replaced the file first.
- **`collect_path` pre-copy reservation (`native/daemon/server/asset_manage.cpp`)**: `assets.collectLinked` persists `collect_path` in asset metadata before placing visible bytes in `Imported/`, verifies partial hashes prior to switching the row from `external_path` to `workspace_path`, and reuses crash-reserved copies safely on retry.
- **Bounded wire payloads and recursion caps**: Wire framing (`packages/daemon-client/src/frame.ts`, `native/daemon/wire/include/nodetool/daemon/wire/frame.h`) enforces a 64 KiB pre-welcome frame limit, 1 MiB header limit, and 64 MiB default payload limit (negotiated in `Welcome.limits`: `maxPayloadBytes`, `maxRequests`, `maxInboundBytes`, `maxOutboundBytes`, `eventQueue`). Recursive entity copies in `asset_manage.cpp` are bounded by `kMaxCopyDepth` (64) and `kMaxCopyNodes` (1024).

### Error Mapping

`AssetBackend` implementations throw typed `AssetBackendError` subclasses mapped identically in `packages/websocket/src/lib/asset-backend.ts`:

| Backend error | HTTP status | tRPC code | Trigger |
| --- | --- | --- | --- |
| `AssetValidationError` | `400` | `BAD_REQUEST` | Invalid ID, path, cursor, or media type |
| `AssetForbiddenError` / `AssetUnsupportedError` | `403` | `FORBIDDEN` | Protected system preset, symlink violation, or local external path on cloud |
| `AssetNotFoundError` | `404` | `NOT_FOUND` | Missing asset, folder, version, or staged handle |
| `AssetInUseError` / `AssetConflictError` | `409` | `CONFLICT` | Saved-document or open-draft reference on delete, CAS mismatch (`expectedUpdatedAt` / `expectedMetadata`), folder collision |
| `AssetPayloadTooLargeError` / `UploadTooLargeError` | `413` | `PAYLOAD_TOO_LARGE` | Upload or wire frame exceeds size limit |
| `AssetUnavailableError` | `503` | `PRECONDITION_FAILED` | Backing project folder or daemon unavailable |

## Native Graph Runner (`nodetool-graph-runner`)

`nodetool-graph-runner` (`native/graph-runner/`) runs NodeTool workflow graphs and service modules natively by combining a C++20 actor kernel (`gr_kernel`) with an embedded QuickJS-ng engine (`gr_js`) executing bundled TypeScript node classes.

### Guest Bundle and Host Bridges

- **Guest bundle (`guest.bin` / `guest.js` and `guest.assets/`)**: `native/graph-runner/guest/build.mjs` bundles node modules from `packages/*/dist` into `guest.js` alongside `guest.assets/` (timeline fonts, tiktoken ranks, legacy encoding tables, Rapier Wasm). `nodetool-graph-runner compile` produces `guest.bin` bytecode prefixed with a 40-byte `NTGRBC1` header (QuickJS version + FNV-1a 64 hash) and writes `guest.assets/types.json` so non-core node modules load lazily on first type reference.
- **Host bridges**: Guest code reaches host capabilities only through explicit grants:
  - Media and image pipelines (`libav*`, `libvips`, `stb_image`, Tesseract/Leptonica, Cairo/Pango/Fontconfig) and sample/pixel `nodetool_kernels`.
  - GPU compute (`gr_gpu_device` on `wgpu-native`) and Wasmtime execution.
  - Embedded SQLite and `sqlite-vec` (`gr_sqlite`), plus daemon-backed model calls (`HostOptions::modelCall`) and `assets.localPath` resolution when connected to `nodetool-daemon`.
  - Optional HTTP egress (`nodetool_net` / `libcurl`, gated by `--allow-http`) and Node provider sidecar (`NODETOOL_NODE` + `sidecar.mjs`) for model SDKs and agent loops.

### Trigger Execution Path

Background triggers run through a three-process chain isolated from UI and web request loops:

```text
nodetool-daemon (SchedulerSupervisor, triggers.v1)
  -> nodetool-scheduler (supervised child, SchedulerStore over daemon client, zero direct SQLite)
    -> nodetool-graph-runner + guest.bin (one-shot graph execution, NDJSON messages)
```

`SchedulerSupervisor` (`native/daemon/server/scheduler_supervisor.cpp`) keeps at most one `nodetool-scheduler` per data directory inside a POSIX process group or Windows Job Object, restarts it with backoff on unexpected exit, and advertises `triggers.v1` only when both `nodetool-graph-runner` and its guest bundle resolve.

### Parity and Conformance Commands

Run from the repository root or `native/graph-runner/` (see `native/graph-runner/parity/README.md` for sandbox isolation details):

```bash
# Compare native runner output against the TypeScript reference kernel
node native/graph-runner/tools/conformance.mjs \
  --runner native/graph-runner/build/nodetool-graph-runner \
  --bundle native/graph-runner/build/guest.bin

# Check every base node against parity/baseline.json (run inside native/graph-runner/)
cd native/graph-runner
node parity/run.mjs --check

# Check shipped example workflows against parity/examples-baseline.json
node parity/examples.mjs --check
```

## Binary Discovery, Packaging, and Verification

### Environment Overrides

| Environment variable | Target binary or asset | Notes |
| --- | --- | --- |
| `NODETOOL_DAEMON_PATH` | `nodetool-daemon` | Explicit daemon executable path (`NODETOOL_DAEMON=0` disables local daemon mode) |
| `NODETOOL_SCHEDULER_PATH` | `nodetool-scheduler` | Override for the daemon-supervised scheduler binary |
| `NODETOOL_GRAPH_RUNNER_PATH` | `nodetool-graph-runner` | Legacy alias `NODETOOL_GRAPH_RUNNER` is also read by `@nodetool-ai/native-runtime` |
| `NODETOOL_GUEST_BUNDLE` | `guest.bin` or `guest.js` | Overrides guest bundle lookup (prefers `guest.bin` over `guest.js` when auto-discovered) |
| `NODETOOL_DOCUMENT_SERVICE_PATH` | `timeline-document-service` | Validated against `protocolVersion: 2` |
| `NODETOOL_REALTIME_PATH` | `nodetool-realtime` | Used by `@nodetool-ai/realtime-compiler/native` |
| `NODETOOL_MCP_RELAY_PATH` | `nodetool-mcp-relay` | Used by `@nodetool-ai/cli-mcp` (skips ephemeral `npx`/`dlx` caches when persisting configs) |
| `NODETOOL_VST_HOST` | `NodeToolVstHost` | Used by Electron (`electron/src/vstHost.ts`) and `nodetool-timeline` |
| `NODETOOL_NODE` / `NT_SIDECAR_SCRIPT` | Node runtime and `sidecar.mjs` | Passed by TypeScript hosts to `nodetool-graph-runner` and `nodetool-mcp-relay` |
| `NODETOOL_TIMELINE_FONTS_DIR` | Bundled timeline fonts | Reuses `modules/guest.assets/fonts/` for `nodetool-timeline-render` |

### npm Platform Package Split

`scripts/release/native-services.mjs` generates two optional platform package families at release time under `AGPL-3.0-only` with `THIRD-PARTY-NOTICES.txt` and zero postinstall scripts (compatible with `--ignore-scripts`):

| Family | Host package | Targets (`platforms.json`) | Linux glibc / libstdc++ ceilings | Bundled payloads |
| --- | --- | --- | --- | --- |
| `@nodetool-ai/daemon-<target>` | `@nodetool-ai/daemon-client` | `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-x64` | `GLIBC <= 2.28`, `GLIBCXX <= 3.4.25` | `nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`, `nodetool-realtime`, `nodetool-mcp-relay`, `modules/descriptors.json`, `modules/migrate.bin` |
| `@nodetool-ai/native-runtime-<target>` | `@nodetool-ai/native-runtime` | `darwin-arm64`, `darwin-x64`, `linux-x64`, `win32-x64` (`protocolVersion: 2`) | `GLIBC <= 2.34`, `GLIBCXX <= 3.4.29` | `nodetool-graph-runner`, `timeline-document-service`, and shared `bin/lib/`. Platform-independent `modules/guest.js` and `modules/guest.assets/` ship once in `@nodetool-ai/native-runtime` |

On `linux-arm64` (glibc), `@nodetool-ai/daemon-linux-arm64` resolves normally while `@nodetool-ai/native-runtime` is unavailable, so triggers remain on Node and document sessions use Layer 1 fallback.

### Verification Commands

Run these commands from the repository root to verify each boundary rather than relying on static counts:

```bash
# Unified AssetBackend unit tests and live nodetool-daemon loopback conformance
npm test --workspace=@nodetool-ai/asset-services
npm run test:loopback --workspace=@nodetool-ai/asset-services

# Native C++ suites (daemon, graph-runner, document-service, affected targets)
ctest --test-dir native/daemon/build --output-on-failure
ctest --test-dir native/graph-runner/build --output-on-failure
ctest --test-dir native/timeline/build --output-on-failure -R '^tst_timeline_document_'
npm run test:affected:native

# Packaging, boundary guards, bundled backend smoke, and docs prose check
npm run test:scripts
npm run test:minimal:packed
npm run backend:smoke
npm run check:docs-prose
npm run check
```

## Related

- [Architecture & Lifecycle](architecture.md) -- Packages, actor-based workflow engine, job messages, providers, and API server modules
- [Project folders](workspaces.md) -- Project directory layout, generated vs imported assets, and external edits
- [Unified Headless Document State (O1) — Specification](plans/unified-headless-document-state.md) -- Planned consolidation of live document state onto one Qt-free C++20 document core (Native, N-API, WASM) with optimistic local apply, `DocumentBackend`, shared undo/redo, incremental deltas, and headless MCP
- [Native Runtime and Binary Management Architecture](https://github.com/nodetool-ai/nodetool/blob/main/docs/plans/native-runtime-management.md) -- Unified locator plan (`@nodetool-ai/native-services`), process primitives, diagnostics, and rollout phases
- [Native Service Distribution Architecture](https://github.com/nodetool-ai/nodetool/blob/main/docs/research/native-service-distribution-architecture.md) -- Platform package sizing, licensing boundaries, and distribution trade-offs
- [Standalone Timeline Renderer Binary Architecture](https://github.com/nodetool-ai/nodetool/blob/main/docs/research/timeline-renderer-binary-architecture.md) -- `nodetool-timeline-render` extraction boundary, D2 codec matrix, and `A1`–`A6` gates
- [Native Architecture (Qt Apps & Host Libraries)](https://github.com/nodetool-ai/nodetool/blob/main/docs/native-architecture.md) -- Qt Quick applications, `Host` interfaces, and QuickJS service modules
