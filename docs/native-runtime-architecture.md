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
    CLI["CLI & MCP (nodetool / nodetool-mcp)"]
    NativeApps["Native Qt Apps\n(timeline, node-editor, chat, game)"]
  end

  subgraph Server["Node Server (@nodetool-ai/websocket)"]
    Routes["REST / tRPC / WS / MCP"]
    MediaHooks["withAssetMediaHooks\n(duration, thumbnails, proxies)"]
    AssetRes["AssetBackend Resolver\n(R8 single-user vs multi-tenant)"]
    DocRes["DocumentBackend Resolver\n(DaemonDocumentBackend vs\nWorkspaceDocumentBackend)"]
  end

  subgraph LocalRuntime["Local Native Runtime"]
    Daemon["nodetool-daemon\n(resident single writer +\ndocuments.live.v1 C++20 cores)"]
    Migrate["nodetool-migrate\n(schema child)"]
    Scheduler["nodetool-scheduler\n(triggers.v1 child)"]
    GraphRunner["nodetool-graph-runner\n+ guest.bin / guest.assets"]
    Helpers["On-demand & Desktop Helpers\n(realtime, timeline-ops,\ntimeline-render, VstHost, account-helper)"]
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
  NativeApps --> Helpers

  Routes --> MediaHooks
  Routes --> DocRes
  MediaHooks --> AssetRes

  AssetRes -->|"Local single-user\n(DaemonAssetBackend,\nnodetool-server-assets)"| Daemon
  AssetRes -->|"Cloud / Postgres /\nNODETOOL_DAEMON=0"| WorkspaceBackend

  DocRes -->|"Local single-user\n(documents.live.v1)"| Daemon
  DocRes -->|"Cloud / Postgres /\nNODETOOL_DAEMON=0\n(N-API / WASM cores)"| CloudDB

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

NodeTool builds nine headless C++ binaries across two npm platform package families and standalone or desktop-bundled targets, plus a dev/CI-only `nodetool-mcp-relay` helper.

| Binary | Source directory | npm distribution family | Launch mode | Protocol | Invoking surfaces |
| --- | --- | --- | --- | --- | --- |
| `nodetool-daemon` | `native/daemon/server/` | `@nodetool-ai/daemon-<target>` | Resident (auto-started on demand, idle exit) | Binary framed RPC (wire v2) over Unix socket or Windows named pipe | `@nodetool-ai/websocket`, `@nodetool-ai/cli`, `@nodetool-ai/cli-mcp`, `@nodetool-ai/asset-services`, `@nodetool-ai/sidecar`, Electron, Native Qt apps, `nodetool-graph-runner` |
| `nodetool-scheduler` | `native/daemon/scheduler/` | `@nodetool-ai/daemon-<target>` | Supervised child of `nodetool-daemon` | Internal supervisor channel + daemon client (`triggers.v1`) | `nodetool-daemon` (`SchedulerSupervisor`) only |
| `nodetool-migrate` | `native/datastore/migrate/` | `@nodetool-ai/daemon-<target>` | Short-lived child (`--parent-locked`) | CLI args + exit codes (`0`..`4`), runs `modules/migrate.bin` | `nodetool-daemon` while holding `writer.lock` |
| `nodetool-realtime` | `native/realtime/` | `@nodetool-ai/daemon-<target>` | One-shot CLI | JSON plan input, manifest + WAV output, `live bench` JSON report (`0`/`1`/`2`) | `@nodetool-ai/realtime-compiler/native`, CLI |
| `nodetool-mcp-relay` | `native/mcp/` | Dev/CI only (`NODETOOL_MCP_BUILD_RELAY`; removed from `@nodetool-ai/daemon-<target>` release packaging) | Dev/CI stdio process for `NT_UI_CONTROL=1` QA harnesses | JSON-RPC MCP over stdio (relays to `TimelineMcpUiServer` behind `NT_UI_CONTROL=1`) | `native/timeline/scripts/ui-drive.mjs`, `tst_timeline_mcp_ui`, `tst_mcp_relay` |
| `nodetool-graph-runner` (+ `guest.bin` / `guest.js`) | `native/graph-runner/` | `@nodetool-ai/native-runtime-<target>` (assets in `@nodetool-ai/native-runtime`) | One-shot CLI or `module-serve` worker | NDJSON `ProcessingMessage` stream on stdout (`0`/`1`/`2`), NDJSON module RPC | `@nodetool-ai/native-runtime`, `nodetool-scheduler`, native `gr::ModuleRuntime` hosts |
| `timeline-ops` | `native/timeline/` (`CMakeLists.txt` target `timeline-ops`) | Standalone dev/CI conformance binary (not published to npm) | One-shot or `--jsonl` CLI | JSON / JSONL stdin and stdout over `timeline_edit_core` | `native/timeline/scripts/op-conformance.mjs`, Vitest differential suites |
| `nodetool-timeline-render` | `native/timeline-render/` | Planned O1 addition to `@nodetool-ai/native-runtime-<target>` (desktop apps bundle CMake target directly) | One-shot CLI (`capabilities`, `probe`, `export`, `stills`, `render-audio`) or persistent `frame-server --stdio` | Versioned job manifest JSON, JSONL stderr progress, JSON stdout summary, exit codes `0`..`5` | Headless MCP frame capture (`capture_frame`, `ui_timeline_capture_frame`, `preview_timeline_frame`), plus planned unified renderer for `nodetool-timeline`, `@nodetool-ai/cli-timeline`, `RenderTimeline` |
| `NodeToolVstHost` | `native/vst-host/` | Desktop app bundle / standalone build (not in core npm families; JUCE AGPLv3/commercial) | On-demand child process (`--scan` spawns isolated scanner) | JSON-line stdin/stdout (`protocol: 1`) + file-backed `MAP_SHARED` audio/MIDI ring + Unix wakeup socket | Electron (`electron/src/vstHost.ts`), `nodetool-timeline`, `@nodetool-ai/agents` |
| `nodetool-account-helper` | `native/account-helper/` | Signed desktop app bundle only (`electron/src/cloudAccount.ts` refuses external paths) | Resident child of Electron main | Newline-delimited JSON stdin/stdout (`protocol: 2`) forwarding HTTPS calls via Electron `net.fetch` | Electron main process (`electron/src/cloudAccount.ts`), sharing `account.lock` with native Qt apps |

Ownership rules across these binaries:

- `nodetool-daemon` is the only process that starts `nodetool-migrate` and `nodetool-scheduler`. Clients never spawn them directly.
- External MCP clients connect to one headless `nodetool` MCP server via direct-daemon stdio (`nodetool-mcp serve`), the bundled desktop `.app` or Windows `backend/runtime` stdio launcher (without `npx`), or HTTP `/mcp`. Native app MCP hosts (`EditorMcpHost`, `TimelineMcpHost`, `TimelineMcpStore`, `TimelineMcpProxy`, `TimelineMcpGenerate`) are retired. `TimelineMcpUiServer` and `nodetool-mcp-relay` stay strictly behind `NT_UI_CONTROL=1` in dev and CI.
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

### Layer 2: Unified Live Document Sessions (`documents.live.v1` and C++20 Cores)

Live collaborative editing across all ten document kinds (`workflow`, `script`, `storyboard`, `timeline`, `sketch`/`image_document`, `application`, `jsscript`, `game`, `model3d`, and `text-document`) runs on Qt-free C++20 document cores under `native/document-cores/`, retiring `timeline-document-service`, `documents.draft-assets.v1`, and native app MCP hosts (see [Unified Headless Document State (O1) — Specification](plans/unified-headless-document-state.md)):

- **Three compiled targets from one C++20 reducer**: `native/document-cores/` builds static native libraries linked into `nodetool-daemon` and native Qt apps, a Node N-API v8 addon (`@nodetool-ai/document-cores`) with WebAssembly fallback for Cloud / `NODETOOL_DAEMON=0`, and code-split browser WebAssembly modules (`@nodetool-ai/document-cores-wasm`: `workflow.wasm`, `script.wasm`, `storyboard.wasm`, `timeline.wasm`, plus patch-engine cores for the remaining six kinds) for optimistic local apply.
- **Shared `DocumentBackend` contract (`packages/document-services/src/backend/`, `packages/websocket/src/lib/document-backend.ts`)**: `DaemonDocumentBackend` talks to `nodetool-daemon` over `documents.live.v1` RPCs (`documents.getSnapshot`, `documents.getDeltasSince`, `documents.applyOp`, `documents.applyBatch`, `documents.commitPatch`, `documents.undo`, `documents.redo`, `documents.checkpoint`, `documents.uiHint`). `WorkspaceDocumentBackend` runs the same reducers in Node over Drizzle SQLite/PostgreSQL.
- **Persistent shared undo/redo and incremental deltas**: Every committed live mutation records `document_undo_entries` and `document_revision_deltas` rows, supports deterministic `idSeed` ID minting, idempotent `mutationId` replay, 500 ms `groupId` coalescing, disjoint-domain `allowIndependent` rebasing (`timeline` markers vs clips), and synchronous folder + version snapshots on `checkpoint`.
- **Undo-history asset-delete protection**: Because edits commit live to SQLite/PostgreSQL rather than holding out-of-band drafts, `documents.draft-assets.v1` is retired. Both `DaemonAssetBackend.delete` and `WorkspaceAssetBackend.delete` scan `document_undo_entries` alongside live document rows and version snapshots: live/version references return hard `409` (`in_use`), while undo-only references return structured `409` `{ reason: "undo_history_only", documents }` and allow opt-in `clearUndoReferences: true` contiguous prefix/suffix pruning with zero sequence holes.
- **Single headless `nodetool` MCP server**: `nodetool-mcp serve` runs directly against `nodetool-daemon` over `documents.live.v1` and `assets.unified.v1`, exposing live document operations, timeline generation and clip tools, write-free advisory `uiHint` tools (`ui_focus_nodes`, `ui_timeline_seek`, `ui_switch_tab`), and headless frame capture (`capture_frame`, `ui_timeline_capture_frame`, `preview_timeline_frame`) delegated to `nodetool-timeline-render`. When global `nodetool-mcp` is absent from `PATH`, `stdioLaunch()` discovers the bundled desktop `.app` or Windows `backend/runtime` launcher without `npx`, and `nodetool mcp install` removes stale `nodetool-node-editor` and `nodetool-timeline` entries across Claude Code, Codex, OpenCode, and Antigravity.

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
| **Q1** | Saved-document and undo-history reference refusal on both backends | `DaemonAssetBackend.delete` runs `requireAssetsUnreferenced` (`native/daemon/server/asset_reference_store.cpp`) across saved document tables, versions, thumbnails, Markdown files, entities, and `document_undo_entries`. `WorkspaceAssetBackend.delete` runs `findSavedAssetReferences` (`packages/asset-services/src/asset-references.ts`). Both reject referenced deletes with `AssetInUseError` (HTTP `409` / tRPC `CONFLICT`), returning `reason: "undo_history_only"` with opt-in `clearUndoReferences` contiguous range pruning when only undo history holds a reference. |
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
| `NODETOOL_REALTIME_PATH` | `nodetool-realtime` | Used by `@nodetool-ai/realtime-compiler/native` |
| `NODETOOL_TIMELINE_RENDER_PATH` | `nodetool-timeline-render` | Explicit binary path for headless MCP frame capture and timeline rendering |
| `NODETOOL_VST_HOST` | `NodeToolVstHost` | Used by Electron (`electron/src/vstHost.ts`), `nodetool-timeline`, `@nodetool-ai/agents` |
| `NODETOOL_NODE` / `NT_SIDECAR_SCRIPT` | Node runtime and `sidecar.mjs` | Passed by TypeScript hosts to `nodetool-graph-runner` |
| `NODETOOL_TIMELINE_FONTS_DIR` | Bundled timeline fonts | Reuses `modules/guest.assets/fonts/` for `nodetool-timeline-render` |

### npm Platform Package Split

`scripts/release/native-services.mjs` generates two optional platform package families at release time under `AGPL-3.0-only` with `THIRD-PARTY-NOTICES.txt` and zero postinstall scripts (compatible with `--ignore-scripts`):

| Family | Host package | Targets (`platforms.json`) | Linux glibc / libstdc++ ceilings | Bundled payloads |
| --- | --- | --- | --- | --- |
| `@nodetool-ai/daemon-<target>` | `@nodetool-ai/daemon-client` | `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-x64` | `GLIBC <= 2.28`, `GLIBCXX <= 3.4.25` | `nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`, `nodetool-realtime`, `modules/descriptors.json`, `modules/migrate.bin` |
| `@nodetool-ai/native-runtime-<target>` | `@nodetool-ai/native-runtime` | `darwin-arm64`, `darwin-x64`, `linux-x64`, `win32-x64` (`protocolVersion: 2`) | `GLIBC <= 2.34`, `GLIBCXX <= 3.4.29` | `nodetool-graph-runner` and shared `bin/lib/`. Platform-independent `modules/guest.js` and `modules/guest.assets/` ship once in `@nodetool-ai/native-runtime` |

On `linux-arm64` (glibc), `@nodetool-ai/daemon-linux-arm64` resolves normally while `@nodetool-ai/native-runtime` is unavailable, so triggers remain on Node while live document sessions run through `nodetool-daemon` (`documents.live.v1`).

### Verification Commands

Run these commands from the repository root to verify each boundary rather than relying on static counts:

```bash
# Unified AssetBackend unit tests and live nodetool-daemon loopback conformance
npm test --workspace=@nodetool-ai/asset-services
npm run test:loopback --workspace=@nodetool-ai/asset-services

# Native C++ suites (document-cores, daemon, graph-runner, affected targets)
ctest --test-dir native/document-cores/build --output-on-failure
ctest --test-dir native/daemon/build --output-on-failure
ctest --test-dir native/graph-runner/build --output-on-failure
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
- [Unified Headless Document State (O1) — Specification](plans/unified-headless-document-state.md) -- Unified Qt-free C++20 document cores (Native, N-API, WASM) with optimistic local apply, `DocumentBackend`, shared undo/redo, incremental deltas, and headless MCP
- [Native Runtime and Binary Management Architecture](https://github.com/nodetool-ai/nodetool/blob/main/docs/plans/native-runtime-management.md) -- Unified locator plan (`@nodetool-ai/native-services`), process primitives, diagnostics, and rollout phases
- [Native Service Distribution Architecture](https://github.com/nodetool-ai/nodetool/blob/main/docs/research/native-service-distribution-architecture.md) -- Platform package sizing, licensing boundaries, and distribution trade-offs
- [Standalone Timeline Renderer Binary Architecture](https://github.com/nodetool-ai/nodetool/blob/main/docs/research/timeline-renderer-binary-architecture.md) -- `nodetool-timeline-render` extraction boundary, D2 codec matrix, and `A1`–`A6` gates
- [Native Architecture (Qt Apps & Host Libraries)](https://github.com/nodetool-ai/nodetool/blob/main/docs/native-architecture.md) -- Qt Quick applications, `Host` interfaces, and QuickJS service modules
