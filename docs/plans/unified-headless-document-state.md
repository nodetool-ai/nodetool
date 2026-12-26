# Unified Headless Document State (O1) — Specification

Related architecture: [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md).

## Problem Statement

Live document state in NodeTool is split across private GUI memory, an optional 3-kind C++ sidecar, and whole-document database saves. That split creates four failure modes for creators, developers, and external agents:

1. **Private GUI drafts and isolated undo stacks.** Each editor holds its own unsaved state and undo history: `web/src/stores/NodeStore.ts` uses `temporal` (limit 1000), `native/node-editor/src/document/WorkflowDocument.cpp` uses `QUndoStack`, `web/src/stores/documentHistory.ts` holds per-tab stacks for `script`, `storyboard`, and `jsscript`, `web/src/components/sketch/state/slices/historySlice.ts` holds 30 raster delta frames, `web/src/components/workspace/TextDocumentEditor.tsx` relies on Monaco's tab-local buffer, and `native/timeline/src/model/TimelineModel.cpp` uses a local `QUndoStack` whenever `timeline-document-service` is not attached. Edits made by an agent, CLI command, or second window cannot be undone from the active editor, trigger three-way merge conflicts (`web/src/stores/workflowMerge.ts`, `native/node-editor/src/document/WorkflowMerge.cpp`), or vanish on crash or tab reload.
2. **A 3-of-10 live-session sidecar with separate persistence.** `timeline-document-service` (`native/timeline/src/documentservice/`) handles only `timeline`, `script`, and `storyboard` (and only `moveShot` for storyboards). It runs a separate TCP JSON protocol (protocol v2), writes separate 128 MiB checkpoint files (`Checkpoint.h`) outside SQLite, and forces `nodetool-daemon` to carry connection-scoped `DraftAssetReferences` (`documents.draft-assets.v1`) so asset deletion does not break unpersisted drafts held outside the database.
3. **Three separate MCP servers and GUI-bound editing.** `packages/websocket/src/mcp-client-config.ts` and `packages/cli-mcp/src/commands/timeline-relay.ts` register three entries per agent client: `nodetool`, `nodetool-timeline` (`nodetool-mcp-relay --app timeline` -> `TimelineMcpHost`), and `nodetool-node-editor` (`nodetool-mcp-relay --app node-editor` -> `EditorMcpHost`). Tool calls against `nodetool-node-editor` and `nodetool-timeline` fail or degrade whenever the corresponding Qt window is closed, and `EditorMcpHost` has to open `QUndoStack::beginMacro` on the UI thread to group agent edits.
4. **Duplicated reducers across TypeScript and C++.** Workflow graph mutations exist in three separate implementations (`packages/node-sdk/src/workflow-document-tools.ts`, `web/src/stores/NodeStore.ts`, and `native/node-editor/src/document/WorkflowDocument.cpp`), while timeline, script, and storyboard reducers are duplicated between `web/src/stores/` and `native/`. (`packages/mutator` is a TypeScript mutation-testing runner, not a workflow reducer.)

## Solution

Move all authoritative live document state, monotonic integer revisions, atomic operation batches, shared undo/redo history, and incremental change deltas into one headless data layer: `nodetool-daemon` on local single-user hosts and `@nodetool-ai/document-services` (`WorkspaceDocumentBackend`) on cloud, PostgreSQL, multi-tenant, or `NODETOOL_DAEMON=0` deployments. Execute all document transitions through **one Qt-free C++20 document core (`native/document-cores/`)** compiled to three targets (static native libraries, a Node N-API addon with WASM fallback, and a browser WebAssembly module), paired with **optimistic local apply** in GUI clients. This mirrors the `AssetBackend` O1 architecture in [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md).

Under this model:

- **One live state owner per deployment.** Every accepted edit, batch, undo, or redo commits synchronously to the database (SQLite via `nodetool-daemon`, or PostgreSQL/SQLite via `WorkspaceDocumentBackend`), increments a monotonic integer `revision`, updates the undo stack (`document_undo_entries`), appends a revision transition to `document_revision_deltas`, runs the full save authorization and side-effect pipeline, and broadcasts an incremental `ChangeEvent` delta to subscribed clients.
- **One Qt-free C++20 document core compiled to three targets (`native/document-cores/`).**
  1. **Static C++20 libraries** linked directly into `nodetool-daemon` and native Qt apps (`nodetool-node-editor`, `nodetool-timeline`) for 0 ms in-process execution with zero Node dependency in both local/offline mode and optimistic Cloud `ServerSession` mode.
  2. **Native N-API addon (`@nodetool-ai/document-cores-<target>`, with WASM fallback)** loaded by Node / `WorkspaceDocumentBackend` on Cloud, PostgreSQL, multi-tenant, and `NODETOOL_DAEMON=0` hosts. Every surface executes the exact same C++20 code, removing dual TypeScript reducer rewrites and C++/TS parity drift while guaranteeing identical state transitions, undo/redo inverses, deltas, `savejson::Ordered` serialization, and `file_hash`.
  3. **WebAssembly module (`@nodetool-ai/document-cores-wasm`)** loaded in the browser Web UI (code-split and lazy-loaded per document kind). Each open tab holds the live document inside WASM linear memory (`DocumentHandle`), crossing the JS/WASM boundary only with compact ops and incremental deltas rather than re-serializing whole documents per edit.
- **Optimistic local apply and pipelined confirmation.** Web UI stores (via browser WASM `DocumentHandle`) and native Qt apps on Cloud `ServerSession` (via statically linked C++20 `DocumentHandle`, routed through `nodetool::documents::Documents`) apply discrete edits, pointer-up batches, and undo/redo locally in 0 ms on top of `confirmedDoc`. A single in-flight RPC plus coalesced pending queue eliminates `409 CONFLICT` storms and `N * RTT` stalls over 30–150+ ms Cloud links, and deterministically rebases queued local mutations when remote deltas arrive.
- **Storage-authority persistence rules.** File-authoritative kinds (`text-document`, `model3d`, and `game`) stage and publish bytes synchronously via `filebatch::PreparedBatch` under `savefiles::FolderLock` on every commit. Column-backed JSON kinds (`workflow`, `timeline`, `script`, `storyboard`, `application`, `jsscript`) commit SQLite synchronously with `file_hash = NULL` as the dirty marker, debounce project-folder sync by 500 ms, and flush synchronously on `documents.checkpoint`, `Daemon::beginDrain`, and startup recovery. `sketch` (`image_documents`) is column+blob-backed during live edits (`file_hash = NULL` + content-addressed `ntlayer:<sha256>` layer blobs), and a host OpenRaster materializer packs `Sketches/<name>.sketch.ora` outside the daemon on 500 ms debounce, `documents.checkpoint`, and startup dirty-row reconciliation.
- **No separate draft daemon.** `timeline`, `script`, and `storyboard` command engines fold into `native/document-cores/` and compile to static libraries (for `nodetool-daemon` and native Qt), N-API (for Cloud), and WASM (for Web), retiring `timeline-document-service`, `Checkpoint.h`, `SharedEndpoint.h`, and `documents.draft-assets.v1`.
- **One headless MCP server.** All document authoring, undo/redo, workflow runs, asset operations, timeline generation tools, and headless timeline frame rendering move onto the single `nodetool` MCP server (with a bundled stdio launcher in standalone desktop `.app` installs), allowing `nodetool-node-editor`, `nodetool-timeline`, and `nodetool-mcp-relay` to retire.

```mermaid
flowchart LR
  subgraph SingleCore["Single Qt-free C++20 Document Core (native/document-cores/)"]
    CoreSrc["workflow / script / storyboard / timeline + Phase 5 cores\n(savejson::Ordered + immer + DocumentHandle)"]
  end

  subgraph Clients["Reactive Clients with Optimistic Local Apply"]
    Web["Web UI (React / Zustand)\n+ @nodetool-ai/document-cores-wasm\n(WASM DocumentHandle + pending queue)"]
    NativeNE["nodetool-node-editor (Qt)\nvia nodetool::documents::Documents\n+ static C++20 DocumentHandle"]
    NativeTL["nodetool-timeline (Qt)\nvia nodetool::documents::Documents\n+ static C++20 DocumentHandle"]
    CLI["CLI (nodetool)"]
    MCP["Single Headless MCP (nodetool)"]
  end

  subgraph Server["Node Server (@nodetool-ai/websocket)"]
    Routes["REST / tRPC / WS / /mcp"]
    DocRes["DocumentBackend Resolver\n(R8 single-user vs multi-tenant)"]
  end

  subgraph LocalDaemon["Local Single-User (nodetool-daemon, Qt-free C++20)"]
    LiveRPC["documents.live.v1\n(applyOp / applyBatch / commitPatch / undo / redo / checkpoint / uiHint)"]
    StaticCores["Linked Static C++20 Cores\n(0 ms in-process)"]
    Feed["Feed (changes.subscribe + 16 MiB delta cap + uiHint bypass)"]
    SQLite["SQLite (rows + document_undo_entries + document_revision_deltas + document_mutations)"]
    Folder["Project Folder\n(sync PreparedBatch for file-auth kinds,\n500ms debounced + file_hash=NULL for JSON kinds)"]
  end

  subgraph CloudBackend["Cloud / Postgres / Multi-Tenant / NODETOOL_DAEMON=0"]
    WsDoc["WorkspaceDocumentBackend\n(@nodetool-ai/document-services)"]
    NapiCores["@nodetool-ai/document-cores-target\n(N-API addon + WASM fallback)"]
    CloudDB["PostgreSQL / SQLite"]
    ObjStore["Workspace Storage + project_blobs + ResourceChangeBus"]
  end

  CoreSrc -.->|"WASM build"| Web
  CoreSrc -.->|"Static lib"| NativeNE
  CoreSrc -.->|"Static lib"| NativeTL
  CoreSrc -.->|"Static lib"| StaticCores
  CoreSrc -.->|"N-API / WASM"| NapiCores

  Web --> Routes
  CLI --> DocRes
  MCP --> Routes
  NativeNE -->|"Local daemon\n(nodetool_documents_local)"| LiveRPC
  NativeTL -->|"Local daemon\n(nodetool_documents_local)"| LiveRPC
  NativeNE -->|"Cloud / ServerSession\n(nodetool_documents_server)"| Routes
  NativeTL -->|"Cloud / ServerSession\n(nodetool_documents_server)"| Routes

  Routes --> DocRes
  DocRes -->|"Local single-user\n(DaemonDocumentBackend)"| LiveRPC
  DocRes -->|"Cloud / Postgres /\nNODETOOL_DAEMON=0"| WsDoc

  LiveRPC --> StaticCores
  LiveRPC --> SQLite
  LiveRPC --> Feed
  LiveRPC --> Folder

  WsDoc --> NapiCores
  WsDoc --> CloudDB
  WsDoc --> ObjStore
```

## User Stories

1. **Cross-client live workflow editing.** As a creator with the same workflow open in both the Web UI and `nodetool-node-editor`, when I move nodes in one drag or add a node from an MCP agent, every open window updates without reloading the whole graph, losing viewport pan/zoom, or showing a merge conflict banner.
2. **Zero-latency optimistic editing over Cloud RTT.** As a creator editing on NodeTool Cloud over a 30–150+ ms connection, rapid deletes, connections, splits, nudges, property edits, and Cmd+Z bursts update the canvas in 0 ms via the local WASM or native C++20 `DocumentHandle`, pipeline cleanly without `409 CONFLICT` storms, and rebase deterministically if a collaborator edits concurrently.
3. **Shared undo and redo across GUI and agents.** As a creator, when an MCP agent or CLI command applies a multi-step edit (`ui_apply_graph_patch` or a timeline batch), pressing Cmd+Z in either the Web UI or a native Qt app undoes the entire agent batch in one step, and Cmd+Shift+Z redoes it.
4. **Zero-loss crash recovery.** As a creator, if a native Qt app, browser tab, or `nodetool-daemon` crashes immediately after an edit is acknowledged, reopening the document restores the exact revision and full undo/redo stack from SQLite (and atomic `PreparedBatch` files for file-authoritative kinds) without needing a separate checkpoint file.
5. **Headless MCP without open GUI windows.** As a developer using Claude Code, Codex, OpenCode, or Antigravity, I configure one `nodetool` MCP server and can inspect, edit, undo, and run all ten document kinds even when no desktop app window is running.
6. **Optimistic concurrency and idempotent retries.** As an API or GUI client, when I submit an edit with a stale `expectedRevision`, the backend refuses it with `CONFLICT` and the current `revision` (unless `allowIndependent: true` permits a proven-disjoint rebase on timelines). Retrying a committed `mutationId` with identical arguments returns the full replayed `DocumentMutationOutcome` (`replayed: true`, `baseRevision`, `revision`, `delta`, `history`, `idMap`) without duplicating the edit or undo entry. Reusing a `mutationId` with different arguments returns `MUTATION_ID_REUSED`.
7. **Cloud and multi-tenant parity.** As a NodeTool Cloud developer or creator on PostgreSQL (using either Web UI or native Qt apps over `ServerSession`), every live document RPC, undo/redo step, asset-attach check (`checkSaveAttach`/`publishSave`), access-epoch lock, workflow trigger sync, and incremental delta works through `WorkspaceDocumentBackend` executing the same C++20 core (via N-API or WASM) with strict `(userId, projectId)`, `WorkflowCollaborator`, and `DocumentCollaborator` isolation (rule R8) and zero daemon dependency.

## Document-Kind & Qt-Coupling Audit Matrix

NodeTool manages **ten document kinds**: **eight dedicated document-table kinds** (`workflow`, `timeline`, `storyboard`, `script`, `sketch`, `application`, `jsscript`, `game`) plus **two asset-backed document kinds** (`model3d` and `text-document` stored on `nodetool_assets`). Every file path, table name, and Qt dependency below was verified directly in the repository.

| Kind | Storage Authority & DB Tables | Current `revision` Col | Current Persistence Path | Current Undo Owner | Current Mutation Engine (Files / Lang) | Exact Qt / C++ Coupling | Target Migration Strategy |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `workflow` | Column-backed JSON (`nodetool_workflows`, `nodetool_workflow_versions`) | Missing (`updated_at` + `schema_version`) | `document-services/save.ts`, `rows.write`, `WorkflowStore.cpp` (2s debounce) | Web: `NodeStore.ts` (`temporal`, 1000). Native: `WorkflowDocument.cpp` (`QUndoStack`). Agent: none. | TS: `packages/node-sdk/src/workflow-document-tools.ts`, `web/src/stores/NodeStore.ts`. C++: `native/node-editor/src/document/WorkflowDocument.cpp`. | `WorkflowDocument.{h,cpp}` and generated `NodeEditorSchema.h` use `QObject`, `QUndoStack`, `QString`, `QJson*`, `QHash`, `QSet`, `QPointF`, `QUuid`, `immer`. | **Phase 1–2 (vertical proof).** Build Qt-free C++20 `nodetool_workflow_core` (`savejson::Ordered`) compiled to static lib (`nodetool-daemon` + `nodetool-node-editor`), N-API addon (`WorkspaceDocumentBackend`), and browser WASM (`NodeStore` optimistic handle). Route `nodetool-node-editor` via `nodetool::documents::Documents` (daemon + Cloud `ServerSession` + `NODETOOL_DAEMON=0`). Migrate MCP `ui_*` tools and retire `EditorMcpHost`. |
| `timeline` | Column-backed JSON (`timeline_sequences`, `timeline_sequence_versions`) | Present (`revision INT DEFAULT 0`) | `save.ts` + optional `timeline-document-service` (`Checkpoint.h`) | `timeline-document-service` (`Session.h`, 64 entries) when attached, else `TimelineModel` (`QUndoStack`) and `TimelineStore.ts` (`temporal`). | C++: `timeline_edit_core` + `Registrars.cmake` (`CommandCatalogue.h`). TS: `web/src/stores/timeline/TimelineStore.ts`. | `Registrars.cmake` (`timeline_document_service_objs`) currently pulls `timeline_core`, 6 Fable DSP `.cpp` files, static mutable `EditRegistry` singletons, and `nodetool_timeline_scene` (`AUTOMOC`/`QObject` `TimelineSource.h`, `nodetool_audio_io`/miniaudio, `yogacore`/Yoga, 3D glTF/meshopt via `DocumentEdit.cpp` `projectTimeline`). `main.cpp`/`Checkpoint.h` add `Qt6::Network`/`QCoreApplication`/`QLockFile`/`QSaveFile`. | **Phase 4.** Decouple `DocumentEdit.cpp` from `projectTimeline`/DSP/scene eval, replace static `EditRegistry` with immutable `CommandRegistry`, unify Qt-free schema codegen via `zod-cpp-portable-emitter.js` + `savejson::Ordered` into `nodetool_timeline_core`, and compile to static C++20, N-API (`WorkspaceDocumentBackend`), and browser WASM (`TimelineStore`). Fold into `nodetool-daemon` and retire `timeline-document-service`, `Checkpoint.h`, `SharedEndpoint.h`, and `documents.draft-assets.v1`. |
| `script` | Column-backed JSON (`scripts`, no draft version table) | Missing | `save.ts` + optional `timeline-document-service --script` | `timeline-document-service` (optional), Web `ScriptStore.ts` (`documentHistory.ts`, limit 100, 500ms coalesce). | C++: `native/script/src/ScriptAuthoring.cpp`. TS: `web/src/stores/script/ScriptStore.ts`. | `nodetool_script_authoring` links `Qt6::Core` only (`QJsonObject`, `QJsonArray`, `QString`, `QUuid`, `QUrl`, `QRegularExpression`). | **Phase 3.** Port `ScriptAuthoring.cpp` ops to Qt-free `nodetool_script_core` (`savejson::Ordered`) compiled to static C++20, N-API (`WorkspaceDocumentBackend`), and browser WASM (`ScriptStore`). Keep thin Qt wrapper for `NodeTool.Script` QML and fold into `nodetool-daemon`. |
| `storyboard` | Column-backed JSON (`storyboards`, no draft version table) | Present (`revision INT DEFAULT 0`) | `save.ts` + optional `timeline-document-service --storyboard` | `timeline-document-service` (`moveShot` only), Web `StoryboardStore.ts` (`documentHistory.ts`, limit 100), Native `StoryWorkspace.cpp`. | C++: `native/storyboard/src/StoryDrafts.cpp`. TS: `web/src/stores/storyboard/StoryboardStore.ts`. | `StoryDrafts.{h,cpp}` uses `Qt6::Core` value types only (`QJsonObject`, `QJsonValue`, `QString`, `QHash`, `QSet`). | **Phase 3.** Port all `StoryDrafts.cpp` ops to Qt-free `nodetool_storyboard_core` (`savejson::Ordered`) compiled to static C++20, N-API (`WorkspaceDocumentBackend`), and browser WASM (`StoryboardStore`). Keep thin Qt wrapper for `StoryWorkspace` and fold into `nodetool-daemon`. |
| `sketch` (`image_document` canonical wire kind) | Column+blob-backed JSON metadata + host-materialized `.sketch.ora` (`image_documents`, `image_document_versions`) | Present (`revision INT DEFAULT 0`) | `save.ts`, `.sketch.ora` zip sync | Web `web/src/components/sketch/state/slices/historySlice.ts` (inline base64/`ntlayer:` delta layer snapshots, `MAX_HISTORY_SIZE = 30`). | TS: `packages/image-editor/src/`, `web/src/components/sketch/state/`, `packages/agents/src/capabilities/sketches.ts`. | None (pure TS/Web). | **Phase 5.** Externalize raster layer blobs out of inline base64 into content-addressed `project_blobs` / `.nodetool/undo-blobs/<sha256>` (`ntlayer:<sha256>` refs), commit JSON+blob edits with `file_hash = NULL` while the host OpenRaster materializer packs `.sketch.ora` outside `nodetool-daemon` via `documents.checkpoint` / `filebatch::PreparedBatch`, onboard via `documents.commitPatch` first, then move pure layer-tree/metadata reducers into `native/document-cores/`. |
| `application` | Column-backed JSON (`applications`. `application_versions` is strictly immutable published releases, never draft checkpoints) | Missing | `save.ts`, `Apps/<name>.app.json` | Web `ApplicationAppBuilder.tsx` (Puck internal history, not shared with `AppDocMeta`). | TS: `packages/app-runtime/src/doc-ops.ts` (operations, resources, variables) + Puck UI tree mutations. | None (pure TS/Web). | **Phase 5.** Onboard via `documents.commitPatch` unifying Puck UI tree and `AppDocMeta` into one revision and `document_undo_entries` stack, then move pure `AppDocMeta`/tree ops into `native/document-cores/`. Never write draft autosaves or checkpoints into `application_versions`. |
| `jsscript` | Column-backed JSON (`js_scripts`, `js_script_versions`) | Missing | `save.ts`, `JsScripts/<name>.jsscript.json` | Web `JsScriptStore.ts` (`documentHistory.ts`, limit 100) + Monaco local undo. | TS: `web/src/stores/jsScript/JsScriptStore.ts`, `packages/protocol/src/api-schemas/js-scripts.ts`. | None (pure TS/Web). | **Phase 5.** Onboard via `documents.commitPatch` with 500 ms `groupId` coalescing for code typing, then move pure source/metadata patching into `native/document-cores/`. |
| `game` | File-authoritative (`source_root/draft.json` + `games`, `game_draft_changes`) | Missing (`draft_updated_at`, `draft_version_id`) | Workspace files under `source_root/` + `games` / `game_draft_changes` rows | Web `GameDraftStore.ts` (`GameCommand` with `ops` + `inverseOps`) backed by `game_draft_changes` (`before_digest`). | TS: `packages/game-runtime/src/document-ops.ts` (2D), `document-ops3d.ts` (3D). C++ runtime in `native/game/` (separate worker). | None in daemon (`native/game` is independent C++/Luau/Jolt worker). | **Phase 5.** Add integer `revision` to `games`, write draft files synchronously via `filebatch::PreparedBatch`, unify `game_draft_changes` into `document_undo_entries` via `documents.commitPatch`, then move pure 2D/3D document ops into `native/document-cores/` while keeping Luau/Jolt runtime in `native/game/`. |
| `model3d` | File-authoritative asset-backed (`nodetool_assets`, `.glb`/`.gltf`, no draft version table) | Missing | Asset bytes in project folder (`.glb`/`.gltf`) via `AssetBackend` (`replaceBytes` overwrites in place) | Web `Model3DEditor.tsx` (local React/Three.js state, no shared undo). | TS: `packages/model3d/src/operations.ts` shared by `Model3DEditor.tsx` and `packages/agents/src/capabilities/model3d.ts`. | None (pure TS/Web + Blender headless render). | **Phase 5.** Add `revision` to `nodetool_assets` (bumped only on byte-changing edits), write `.glb` synchronously via `filebatch::PreparedBatch`, preserve prior `.glb` bytes in `.nodetool/undo-blobs/<sha256>` / `project_blobs` via `documents.commitPatch`, then move pure scene-graph/transform metadata reducers into `native/document-cores/` while keeping Blender outside the core. |
| `text-document` | File-authoritative asset-backed (`nodetool_assets`, `.md`/`.txt`/`.csv`, `text_document_versions`) | Missing | `AssetBackend` + `daemon-text-documents.ts` (`rows.write` + staged file) | Web `TextDocumentEditor.tsx` (`useMonacoHistory`, tab-local). | TS: `TextDocumentEditor.tsx`, `packages/asset-services/src/text-documents.ts`. | None (pure TS/Web). | **Phase 5.** Client-coalesced range/line patches committed synchronously via `filebatch::PreparedBatch` + `documents.commitPatch` with compact unified-diff inverses in `document_undo_entries` and `text_document_versions` checkpoints, then move pure text-patch application into `native/document-cores/`. |

## Implementation Decisions

### D1 — Schema, Revision Delta Log & Undo Model

#### 1. Monotonic integer `revision` on every document table and migration owners

`timeline_sequences`, `image_documents`, and `storyboards` already declare `revision INTEGER NOT NULL DEFAULT 0`. Add the identical column (`revision INTEGER NOT NULL DEFAULT 0`) to the remaining six tables covering the other seven document kinds:

- `nodetool_workflows`
- `scripts`
- `applications`
- `js_scripts`
- `games`
- `nodetool_assets` (used by `model3d` and `text-document`)

**Required schema and migration owners (Phase 0):** Because `packages/database-sqlite` (`createSqliteRepository`) and `packages/database-postgres` (`createPostgresRepository`) build `SELECT`/`INSERT` column lists dynamically via Drizzle `getTableColumns(table)`, every schema surface must be updated together so `npm run test:minimal:packed` and `initTestDb()` stay green:

1. `packages/models-core/src/schema/{workflows,assets}.ts` and `packages/models-core/src/schema-pg/{workflows,assets}.ts`
2. `packages/models-core/src/sqlite-baseline.ts` (`WORKFLOW_REVISION_DDL`, `ASSET_REVISION_DDL`)
3. `packages/database-sqlite/src/migrations.ts` and `packages/database-postgres/src/index.ts`
4. `packages/models/src/schema/`, `packages/models/src/schema-pg/`, and `packages/models/src/migrations/versions.ts` (including `POST_BASELINE_TABLE_DDL`)
5. `native/daemon/server/descriptors.json` and regenerated `modules/migrate.bin` (`datastore_migrate_bundle`)

**Resolving the `descriptors.json` `"revision"` collision and `nodetool_assets` bumps:**

- In `native/daemon/server/descriptors.json` and `generic_write.cpp`, `TableDescriptor.revision = "updated_at"` defines the CAS `expect` column for legacy `rows.write` callers (`daemon-store`, `daemon-text-documents.ts`, CLI). Keep `TableDescriptor.revision = "updated_at"` unchanged and add a separate descriptor field `"liveRevisionColumn": "revision"` for the monotonic integer revision column. Wire and API schemas expose both `revision` (integer) and `updatedAt` (ISO-8601 string) as distinct fields.
- Every accepted live write (`applyOp`, `applyBatch`, `commitPatch`, `undo`, `redo`, `saveLegacy`) atomically increments `revision = revision + 1` and updates `updated_at` in the same database transaction.
- On `nodetool_assets`, increment `revision` **only** on content-changing document writes (`assets.replaceBytes`, `documents.commitPatch`, `text-document` byte writes). Library metadata patches (`favorite`, `parent_id`, `content_hash` backfill, duration/thumbnail updates, `assets.rescan` metadata sync) must never bump `nodetool_assets.revision`, preventing spurious `409 CONFLICT`s and broken undo chains in open `model3d` and `text-document` sessions.

#### 2. Separate `document_undo_entries` (mutable stack) and `document_revision_deltas` (append-only catch-up log)

Separating the undo/redo stack from the append-only revision delta log guarantees `documents.getDeltasSince` contiguity across undo and redo cycles. Both tables are added to SQLite (`packages/models/src/schema/`), PostgreSQL (`packages/models/src/schema-pg/`), `POST_BASELINE_TABLE_DDL`, `packages/database-sqlite/src/migrations.ts`, and `descriptors.json`.

**Table A: `document_undo_entries` (undo/redo stack + head cursor)**

```sql
CREATE TABLE IF NOT EXISTS document_undo_entries (
  id TEXT PRIMARY KEY,                      -- 32-hex generated id
  kind TEXT NOT NULL,                       -- workflow | timeline | script | storyboard | image_document | application | jsscript | game | model3d | text-document
  document_id TEXT NOT NULL,                -- canonical 32-hex document or asset id
  user_id TEXT NOT NULL,                    -- document owner id (R8 tenant scope)
  actor_user_id TEXT NOT NULL,              -- authenticated user id who authored this entry (Q4)
  seq INTEGER NOT NULL,                     -- monotonic per (kind, document_id), starting at 1
  state TEXT NOT NULL CHECK (state IN ('applied', 'undone')), -- 'applied' (undo stack) | 'undone' (redo stack)
  group_id TEXT,                            -- optional coalescing key (e.g. typing or slider burst within 500ms)
  mutation_id TEXT,                         -- 32-hex mutation id from the originating request
  base_revision INTEGER NOT NULL,           -- document revision before this entry
  result_revision INTEGER NOT NULL,         -- document revision produced by this entry
  label TEXT NOT NULL DEFAULT '',           -- human-readable label (<= 128 chars) for UI Undo/Redo text
  actor_instance TEXT NOT NULL DEFAULT '',  -- caller editingInstance (client/agent session id)
  payload_format TEXT NOT NULL,             -- 'delta' | 'patch' | 'snapshot_ref'
  forward_payload TEXT NOT NULL,            -- JSON: forward delta, RFC 6902/unified-diff patch, or content-addressed blob ref
  inverse_payload TEXT NOT NULL,            -- JSON: inverse delta, inverse patch, or content-addressed blob ref
  payload_bytes INTEGER NOT NULL DEFAULT 0, -- UTF-8 byte length of forward_payload + inverse_payload
  created_at TEXT NOT NULL                  -- ISO-8601 UTC timestamp
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_due_doc_seq
  ON document_undo_entries (kind, document_id, seq);
CREATE INDEX IF NOT EXISTS idx_due_doc_state_seq
  ON document_undo_entries (kind, document_id, state, seq);
CREATE INDEX IF NOT EXISTS idx_due_owner
  ON document_undo_entries (user_id, kind, document_id);
```

**Table B: `document_revision_deltas` (strictly monotonic append-only catch-up log)**

```sql
CREATE TABLE IF NOT EXISTS document_revision_deltas (
  kind TEXT NOT NULL,                       -- canonical wire document kind
  document_id TEXT NOT NULL,                -- canonical 32-hex document or asset id
  user_id TEXT NOT NULL,                    -- document owner id (R8 tenant scope)
  revision INTEGER NOT NULL,                -- strictly monotonic resulting document revision (never mutated/deleted on undo/redo)
  base_revision INTEGER NOT NULL,           -- revision - 1
  transition_type TEXT NOT NULL,            -- 'apply' | 'undo' | 'redo' | 'legacy_save'
  mutation_id TEXT,                         -- originating mutation id
  actor_instance TEXT NOT NULL DEFAULT '',  -- caller editingInstance
  delta_json TEXT,                          -- pre-serialized UTF-8 delta JSON (NULL when omitted > 256 KiB)
  delta_omitted INTEGER NOT NULL DEFAULT 0, -- 1 when delta exceeded cap and requires getSnapshot
  delta_bytes INTEGER NOT NULL DEFAULT 0,   -- UTF-8 byte length of delta_json
  created_at TEXT NOT NULL,                 -- ISO-8601 UTC timestamp
  PRIMARY KEY (kind, document_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_drd_owner
  ON document_revision_deltas (user_id, kind, document_id);
```

Undo, redo, and delta-log mechanics inside one write transaction:

- **Apply op / batch / patch**: Delete all `document_undo_entries` rows where `(kind, document_id)` has `state = 'undone'` (clears redo branch and triggers GC of any unreferenced undo blobs). If `group_id` matches the highest `'applied'` row for the same `(actor_user_id, actor_instance)` within `500 ms` (`COALESCE_WINDOW_MS`), update that undo row in place (preserving its original `inverse_payload` and `base_revision`, composing `forward_payload` to the net change, updating `result_revision` and `created_at`). Otherwise insert a new `'applied'` row with `seq = COALESCE(MAX(seq), 0) + 1`. Always append a new row `(base_revision = prevRev, revision = prevRev + 1, transition_type = 'apply')` to `document_revision_deltas`.
- **Undo**: Select the `'applied'` row with maximum `seq`. If the caller supplied `targetSeq` or `targetMutationId` and the top `'applied'` row does not match, refuse with `409 CONFLICT` (`code: "undo_target_changed"`). On `WorkspaceDocumentBackend`, if `row.actor_user_id !== callerUserId` and `allowCrossUserUndo !== true` (default `false`), refuse with `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` (`409 CONFLICT`). Apply `inverse_payload` to the current document, increment document `revision` to `prevRev + 1`, flip the undo row's `state` to `'undone'` (without deleting it), append a **new** row `(base_revision = prevRev, revision = prevRev + 1, transition_type = 'undo')` to `document_revision_deltas`, and broadcast the resulting delta.
- **Redo**: Select the `'undone'` row with minimum `seq`. If the caller supplied `targetSeq` or `targetMutationId` and the lowest `'undone'` row does not match, refuse with `409 CONFLICT` (`code: "undo_target_changed"`). Apply `forward_payload` to the current document, increment document `revision` to `prevRev + 1`, flip the undo row's `state` to `'applied'`, append a **new** row `(base_revision = prevRev, revision = prevRev + 1, transition_type = 'redo')` to `document_revision_deltas`, and broadcast the resulting delta.
- **`getDeltasSince(fromRevision)`**: Queries `document_revision_deltas` for `revision > fromRevision ORDER BY revision ASC`. Because undo and redo each append a new strictly monotonic `revision` row rather than rewriting history, any sequence of edits, undos, and redos stays contiguous. If the earliest returned row has `base_revision !== fromRevision` or any row has `delta_omitted = 1`, return `{ fullReloadRequired: true }`.
- **Retention bounds and asset-delete pruning**: Prune oldest `'applied'` rows in `document_undo_entries` exceeding either the per-kind entry cap (`100` default, `30` for `sketch`) or the per-document undo byte budget (`16 MiB`), retaining at least the newest 1 entry. When `assets.delete` runs with `clearUndoReferences: true` (D3 §3), keep the linear stack contiguous with zero holes by deleting the unreachable `'applied'` prefix (`state = 'applied' AND seq <= maxReferencingAppliedSeq`) and unreachable `'undone'` suffix (`state = 'undone' AND seq >= minReferencingUndoneSeq`) for each affected document, preserving strictly newer `'applied'` and strictly earlier `'undone'` entries while releasing pruned undo blobs immediately for GC. Prune `document_revision_deltas` to the newest 64 revisions per `(kind, document_id)`. Deleting a document (including an asset-backed `model3d` or `text-document` asset) cascades deletes to both `document_undo_entries` and `document_revision_deltas` in the same transaction (added to `descriptors.json` `cascadeDelete` and Drizzle delete helpers) and schedules unreferenced undo-blob cleanup.

#### 3. Full `document_mutations` replay metadata and version snapshot tables

- **`document_mutations` extension**: Add `result_revision INTEGER NOT NULL DEFAULT 0`, `request_hash TEXT` (SHA-256 hex of canonical request fields including `idSeed` and excluding transport metadata), and `outcome_json TEXT` to `document_mutations` (SQLite + PostgreSQL + `descriptors.json`), keyed by `(kind, document_id, mutation_id)` and pruned to 128 rows per document. `outcome_json` stores the full replay envelope (`baseRevision`, `rebasedFrom`, `idMap`, `history`, and either `delta` when `<= 64 KiB` or `deltaOmitted: true`). On retry:
  - Same `mutation_id` + matching `request_hash` -> return the full `DocumentMutationOutcome` with `replayed: true` (preserving `baseRevision`, `revision`, `updatedAt`, `delta`, `history`, and generated `idMap` entries for `groupNodes`, `insertReroute`, or `paste`) without mutating state or emitting a duplicate event.
  - Same `mutation_id` + differing `request_hash` -> refuse with `MUTATION_ID_REUSED` (HTTP `409` / wire `conflict`).
- **Draft version snapshot tables vs. immutable published releases**:
  - Draft milestone/autosave/checkpoint version tables are strictly the five tables that support draft snapshots: `nodetool_workflow_versions`, `timeline_sequence_versions`, `image_document_versions`, `js_script_versions`, and `text_document_versions`. Restoring an older version still inserts a pre-restore version row and pushes one reversible entry onto `document_undo_entries` so an accidental restore can be undone with Cmd+Z.
  - **`application_versions` is excluded from live undo and draft checkpoints.** `application_versions` stores immutable published mini-app releases (`capabilities TEXT NOT NULL`, `released INTEGER NOT NULL`, pinned `workflow_graphs`, no `save_type` or `name` column) written exclusively by `publishApplication`. Live undo and checkpoints for `application` route through `document_undo_entries` and synchronous project-folder flush on `documents.checkpoint`, never inserting draft checkpoints or autosaves into `application_versions`.
  - For kinds without a draft version table (`script`, `storyboard`, `application`, `game`, `model3d`), `documents.checkpoint` flushes project-folder files synchronously and returns the committed `revision` without writing a version-table row.

---

### D2 — `DocumentBackend`, Single C++20 Core Targets, Optimistic Client State Machine & Wire Protocol (`documents.live.v1`)

Mirror `AssetBackend` (`packages/asset-services/src/backend/index.ts` and `packages/websocket/src/lib/asset-backend.ts`):

#### 1. TypeScript `DocumentBackend` contract (`@nodetool-ai/document-services/backend`)

```ts
export interface DocumentHistorySummary {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string;
  readonly redoLabel: string;
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly topUndoSeq?: number;
  readonly topRedoSeq?: number;
  readonly topUndoMutationId?: string;
  readonly topRedoMutationId?: string;
}

export interface DocumentSnapshotResult<TDoc = unknown> {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly projectId: string;
  readonly document: TDoc;
  readonly revision: number;
  readonly updatedAt: string;
  readonly schemaVersion: number;
  readonly history: DocumentHistorySummary;
  readonly cursor?: { readonly epoch: string; readonly seq: number };
}

export interface DocumentRevisionDeltaEntry {
  readonly baseRevision: number;
  readonly revision: number;
  readonly transitionType: "apply" | "undo" | "redo" | "legacy_save";
  readonly mutationId?: string;
  readonly actorInstance: string;
  readonly delta?: DocumentDelta;
  readonly deltaOmitted?: boolean;
}

export interface DocumentDeltasSinceResult {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly currentRevision: number;
  readonly updatedAt: string;
  readonly fullReloadRequired: boolean;
  readonly deltas: readonly DocumentRevisionDeltaEntry[];
  readonly history: DocumentHistorySummary;
}

export interface ApplyDocumentOpRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly op: DocumentOperation;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly idSeed?: string; // 32-hex immutable seed for deterministic core-minted IDs (defaults to mutationId, preserved across 409 retries)
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly scope?: ProjectScope;
}

export interface ApplyDocumentBatchRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly ops: readonly DocumentOperation[]; // 1..64 atomic ops
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly idSeed?: string; // 32-hex immutable seed for deterministic core-minted IDs (defaults to mutationId, preserved across 409 retries)
  readonly label?: string;
  readonly groupId?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly scope?: ProjectScope;
}

export interface CommitDocumentPatchRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly payloadFormat: "patch" | "snapshot_ref";
  readonly nextDocumentJson?: string;
  readonly fileBytes?: Uint8Array; // synchronous PreparedBatch payload for file-authoritative kinds
  readonly forwardPayload: string; // RFC 6902 / unified diff patch or sha256 undo-blob ref
  readonly inversePayload: string; // daemon-applicable inverse patch or sha256 undo-blob ref
  readonly delta?: DocumentDelta;
  readonly label?: string;
  readonly groupId?: string;
  readonly editingInstance?: string;
  readonly scope?: ProjectScope;
}

export interface DocumentUndoRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly targetSeq?: number; // CAS guard against concurrent edits shifting the top undo/redo entry
  readonly targetMutationId?: string; // CAS guard paired with inFlight or confirmed entry mutationId
  readonly allowCrossUserUndo?: boolean; // defaults to false on multi-user Cloud
  readonly editingInstance?: string;
  readonly scope?: ProjectScope;
}

export interface DocumentCheckpointRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly name?: string;
  readonly saveType?: "autosave" | "manual" | "checkpoint";
  readonly materializedFileBytes?: Uint8Array; // host-packed .sketch.ora bytes for sketch materialization
  readonly materializedFileHash?: string;
  readonly scope?: ProjectScope;
}

export interface DocumentCheckpointOutcome {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly fileHash?: string;
  readonly versionId?: string; // omitted for kinds without a draft version table (never application_versions)
}

export interface DocumentUiHintRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly hintType: "focus_nodes" | "timeline_seek" | "switch_tab";
  readonly payload: Readonly<Record<string, unknown>>;
  readonly editingInstance?: string;
  readonly scope?: ProjectScope;
}

export interface DocumentMutationOutcome {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly baseRevision: number;
  readonly revision: number;
  readonly rebasedFrom?: number;
  readonly updatedAt: string;
  readonly delta?: DocumentDelta;
  readonly deltaOmitted?: boolean;
  readonly history: DocumentHistorySummary;
  readonly idMap?: Readonly<Record<string, string>>;
  readonly replayed: boolean;
}

export interface DocumentBackend {
  getSnapshot(req: { userId: string; kind: LiveDocumentKind; id: string; scope?: ProjectScope }): Promise<DocumentSnapshotResult>;
  getDeltasSince(req: { userId: string; kind: LiveDocumentKind; id: string; fromRevision: number; scope?: ProjectScope }): Promise<DocumentDeltasSinceResult>;
  applyOp(req: ApplyDocumentOpRequest): Promise<DocumentMutationOutcome>;
  applyBatch(req: ApplyDocumentBatchRequest): Promise<DocumentMutationOutcome>;
  commitPatch(req: CommitDocumentPatchRequest): Promise<DocumentMutationOutcome>;
  undo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome>;
  redo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome>;
  checkpoint(req: DocumentCheckpointRequest): Promise<DocumentCheckpointOutcome>;
  emitUiHint(req: DocumentUiHintRequest): Promise<void>;
  saveLegacy(req: SaveDocumentRequest): Promise<SaveDocumentResult>;
}
```

Process-wide routing (`packages/websocket/src/lib/document-backend.ts`, enforcing rule R8):

1. **`DaemonDocumentBackend`**: Selected only when `selectServerDatabaseBackend()` returns `"daemon"` and `userId === LOCAL_DAEMON_OWNER_ID` (`"1"`). Connects with a dedicated trusted `DaemonClient` (`identity: { kind: "trusted", name: "nodetool-server-documents" }`) requiring capability `documents.live.v1` (plus `changes.v1`, `rows.read.v1`, `store.generic.v1`). Uses the same §6.5 `retire` upgrade handoff and whole-backend fallback to `WorkspaceDocumentBackend` as `AssetBackend` Q3 if an older daemon binary lacks `documents.live.v1`.
2. **`WorkspaceDocumentBackend`**: Selected for NodeTool Cloud, PostgreSQL/Supabase, multi-tenant servers, `:memory:` SQLite, `NODETOOL_DAEMON=0`, or any `userId !== LOCAL_DAEMON_OWNER_ID`. Contains zero daemon imports. For every live mutation (`applyOp`, `applyBatch`, `commitPatch`, `undo`, `redo`):
   - Authorizes via `DOCUMENT_KINDS[kind].mayEdit(row, userId)` (enforcing `WorkflowCollaborator` on `nodetool_workflow_collaborators` for `workflow` and `hasDocumentRole` on `nodetool_document_collaborators` for other shared kinds), plus owner checks for `game`, `model3d`, and `text-document`, and verifies `ProjectScope`.
   - Locks the document row via `lockDocumentRow` (`SELECT ... FOR UPDATE` on Postgres, immediate tx on SQLite) AND acquires `lockAccessEpochs([{ kind, id }, ...projectAccessKey(row.project_id)])` so share revocations or project moves cannot race an in-flight live edit.
   - Runs `checkSaveAttach` whenever an op, batch, patch, undo, or redo introduces asset IDs not already present in the current document's reference set (refusing unauthorized third-party asset IDs with `FILE_NOT_READABLE`), and calls `publishSave` post-commit so `nodetool_document_ref_sets` stays accurate for collaborators and shared viewers.
   - Executes the shared C++20 document core through the native N-API addon `@nodetool-ai/document-cores-<target>` (automatically falling back to `@nodetool-ai/document-cores-wasm` when no prebuilt N-API binary matches the host), or invokes the DI-registered patch reducer for Phase 5 kinds not yet extracted into `native/document-cores/`. Updates `document_undo_entries`, `document_revision_deltas`, and `document_mutations`, syncs `Workspace` files per the storage-authority rule below, invokes `host.workflowSaved` when `kind === "workflow"` so Node `TriggerService` stays synchronized, and publishes delta events onto `ResourceChangeBus`.
3. **Native Qt client routing (`nodetool::documents::Documents`)**: Native Qt editors (`nodetool-node-editor`, `nodetool-timeline`) do not call `nodetool_daemon_client` directly from UI models. They call extended live-op methods on `nodetool::documents::Documents` (`native/documents/`), which dispatches across all three native modes:
   - **Local daemon mode (`nodetool_documents_local`)**: `nodetool-daemon` `documents.live.v1` + `changes.subscribe`.
   - **Cloud / remote mode (`nodetool_documents_server` over `ServerSession`)**: server REST/tRPC `documents.live.*` + WebSocket `ResourceChangeBus` delta stream, paired with the statically linked C++20 `DocumentHandle` for 0 ms optimistic local apply and deterministic reconciliation (D2 §3).
   - **`NODETOOL_DAEMON=0` local mode (`nodetool_documents_local`)**: executes the statically linked C++20 `native/document-cores/` directly in C++ over local SQLite, or falls back to local `QUndoStack` + `saveLegacy` when live-op persistence is disabled. QuickJS `documents.bin` (`native/graph-runner/guest/modules/documents/entry.mjs`) has neither Node N-API nor `WebAssembly` and must never import `@nodetool-ai/document-services/backend` or `@nodetool-ai/document-cores`.

#### 2. Single Qt-Free C++20 Core Architecture & Three Compilation Targets (`native/document-cores/`)

Every document core lives under `native/document-cores/` and compiles cleanly with C++20 standard library headers, `nlohmann::ordered_json` (`savejson::Ordered`), and header-only `immer` (`native/cmake/Immer.cmake`). Core libraries contain zero Qt, zero Fable DSP, zero Yoga, zero miniaudio, zero Node/V8/QuickJS headers, zero media codecs, and zero ambient RNG or wall-clock calls.

- **`native/document-cores/common/`**: Shared `savejson::Ordered`, locale-independent `savejson::jsNumber` (replacing C-locale-sensitive `std::snprintf`/`std::strtod` in `native/daemon/server/save_json.cpp` with `<charconv>` `std::to_chars`/`std::from_chars` or V8 `double-conversion`/Dragonbox so desktop Qt locales such as `de_DE.UTF-8` never alter float formatting), `savejson::stringify`, deterministic SHA-256 ID minting, canonical delta/error/result envelopes, and the `DocumentHandle` base contract managing immutable `immer` snapshots plus optimistic rebase state.
- **Deterministic ID minting (zero ambient RNG):** Every `applyOp` / `applyBatch` call passes an immutable 32-hex `idSeed` (defaulting to the initial `mutationId` and preserved unchanged when `mutationId` rotates on `409 CONFLICT` rebase retries) plus `batchOpIndex` into the core context. Whenever a core mints an omitted or generated entity ID (`paste`, `insertReroute`, `groupNodes`, `addNode`, `addEdge`, `addLink`/`linkNodes`, script line/section/speaker ops, timeline clip/marker/MIDI ops), it derives `SHA-256(idSeed || ":" || batchOpIndex || ":" || mintOrdinal)[0..32)` (32 lowercase hex characters per Resource ID Principles), while also accepting optional explicit caller IDs on `insertReroute` (`rerouteId?`, `upstreamEdgeId?`) and `paste`, and recording **all** minted node, edge, and link IDs in `idMap`. Client `DocumentHandle` and server cores therefore produce byte-identical IDs across optimistic apply, rebase, and confirmation with zero post-hoc `pending` queue ID rewriting.
- **Per-kind cores (`native/document-cores/{workflow,script,storyboard,timeline,...}/`)**: Pure reducers, op validators, inverse generators, incremental delta encoders, and `savejson::Ordered` serializers.

One CMake/build pipeline compiles these libraries into three targets:

| Target | Artifact / Package | Consumer | Boundary & Packaging Rules |
| --- | --- | --- | --- |
| **Static C++20 libraries** | `nodetool_workflow_core`, `nodetool_script_core`, `nodetool_storyboard_core`, `nodetool_timeline_core` (plus Phase 5 cores) | `nodetool-daemon`, `nodetool-node-editor`, `nodetool-timeline` | Direct C++ calls with 0 ms overhead and zero Node dependency. Preserves `nodetool-daemon` `GLIBC <= 2.28`, zero `libvips`, zero JS engine, and `linux-arm64` packaging budgets. |
| **Native N-API addon (+ WASM fallback)** | `@nodetool-ai/document-cores` + optional platform packages `@nodetool-ai/document-cores-<target>` (`darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-x64`) | `@nodetool-ai/document-services/backend` (`WorkspaceDocumentBackend`), `@nodetool-ai/websocket`, optional `cli-*` authoring command features | Thin Node-API (N-API v8+, ABI-stable across Node releases, `GLIBC <= 2.28`) wrapper with zero postinstall scripts (`--ignore-scripts` compatible). `@nodetool-ai/document-cores` declares `@nodetool-ai/document-cores-wasm` in `dependencies` (for Alpine/musl fallback and `check-workspace-deps.mjs`) and `@nodetool-ai/document-cores-<target>` in `optionalDependencies`. Never imported by lean `@nodetool-ai/cli`, `@nodetool-ai/server-minimal` (`scripts/minimal-dependency-guard.mjs`), or QuickJS `documents.bin`. Added to `COMMON_EXTERNAL_PACKAGES` in `scripts/bundle-backend.mjs` so `.node` and `.wasm` assets resolve in Docker and Electron bundles. |
| **WebAssembly module** | `@nodetool-ai/document-cores-wasm` | Browser Web UI (`web/src/stores/`) and Node fallback | Code-split per document kind (`workflow.wasm`, `script.wasm`, `storyboard.wasm`, `timeline.wasm`) and lazy-loaded when an editor opens. Holds the live document inside WASM linear memory behind a `DocumentHandle`, passing only compact ops in and incremental deltas out (never re-serializing the full document per edit). |

**Memory lifetime, multi-tenant WASM safety, and C ABI exception trapping:**

- **Stateless server evaluation:** `WorkspaceDocumentBackend` (on both N-API and the WASM fallback) executes stateless per-transaction core calls (or a bounded LRU with strict `try / finally` `dispose()`), never retaining unbounded per-tenant resident handles inside a shared server `WebAssembly.Instance` whose linear memory cannot shrink back to the OS.
- **Bounded client `DocumentHandle`:** Client sessions cap `pending` at `256` queued mutations and cap `confirmedUndoMirror + pending` payload bytes at `16 MiB` (flushing or refusing further offline queueing beyond cap). `dispose()` is idempotent across React `StrictMode` mount/unmount cycles and guarded by `FinalizationRegistry` leak checks in dev tests.
- **No uncaught C++ exceptions across C ABI:** Both N-API and WASM entrypoints wrap every core call in `try { ... } catch (const std::bad_alloc&) ... catch (...)` and return structured error envelopes rather than trapping the WASM instance (`RuntimeError: unreachable`).

Because every surface executes the same C++20 source with locale-independent number formatting and deterministic `idSeed` derivation, state transitions, minted IDs, undo/redo inverses, incremental deltas, V8-compatible `savejson::stringify` output, `file_hash`, and `content_hash` stay byte-identical across local daemon, native Qt, Node Cloud, and browser Web UI with zero dual TypeScript reducer maintenance.

#### 3. Optimistic Local Apply, Pipelined Confirmation & Reconciliation

Waiting on a 30–150+ ms Cloud RTT for every discrete edit stalls interactive editing, and firing concurrent RPCs against `expectedRevision` causes `409 CONFLICT` storms. Both browser Web UI (via `@nodetool-ai/document-cores-wasm` `DocumentHandle`) and Native Qt apps on Cloud `ServerSession` (via statically linked C++20 `DocumentHandle`) run the exact same client state machine:

**Handle state (`OptimisticDocumentSession`):**

- `confirmedDoc` and `confirmedRevision`: last authoritative document snapshot and integer revision acknowledged by `DocumentBackend` or applied in-order from the change feed.
- `confirmedHistory` and `confirmedUndoMirror`: latest `DocumentHistorySummary` (including `topUndoSeq`, `topRedoSeq`, `topUndoMutationId`, `topRedoMutationId`) plus a bounded local mirror of recent confirmed undo/redo entries (`{ seq, mutationId, groupId, timestamp, forwardDelta, inverseDelta }`, capped at the server entry cap and `16 MiB` shared budget). Whenever `DocumentHandle` applies a contiguous local confirmation or remote `ChangeEvent.delta` (including MCP agent or collaborator edits) to `confirmedDoc`, it computes and pushes the exact `inverseDelta` onto `confirmedUndoMirror` so live remote edits also support 0 ms local `Cmd+Z` preview.
- `inFlight`: at most **one** RPC currently awaiting server acknowledgment (`{ mutationId, idSeed, kind: "op" | "batch" | "undo" | "redo", payload, baseConfirmedRevision, groupId, timestamp, label, localInverse, targetSeq?, targetMutationId?, settledByFeed: boolean }`), or `null`.
- `pending`: ordered FIFO queue of unsent local mutations (`QueuedMutation[]`, capped at `256` entries), each carrying its immutable `idSeed` and already applied locally.
- `catchUpBuffer`: temporary buffer of live WebSocket `ChangeEvent`s received while an async `getDeltasSince` or `getSnapshot` catch-up request is in flight (single-flight).
- `optimisticDoc`: derived deterministically inside the C++20/WASM `DocumentHandle` as `apply(confirmedDoc, [inFlight (unless settledByFeed)?, ...pending])`. Only incremental deltas between successive `optimisticDoc` states cross into ReactFlow/Zustand or Qt models.

**Protocol rules (single in-flight + coalesced pending queue):**

1. **0 ms local apply on user action.** When a creator triggers a discrete edit (Delete, connect, split, nudge, property edit, or pointer-up drag batch), the client assigns an immutable 32-hex `idSeed` (equal to the initial `mutationId`), applies the op inside `DocumentHandle` in 0 ms, emits the resulting incremental `DocumentDelta` straight to ReactFlow/Zustand or Qt, and appends the mutation (along with its computed `localInverse` and `idSeed`) to `pending`.
2. **Coalescing while `inFlight !== null` (preserving undo granularity).** Only one RPC is ever in flight per open document, eliminating out-of-order responses and stale `expectedRevision` storms under arbitrary edit burst speeds. While `inFlight !== null`, consecutive `pending` ops sharing the **same non-empty `groupId` within `500 ms`** coalesce into one queued op or `applyBatch` (preserving the first op's `localInverse` and passing `groupId` so the server folds it with any matching `inFlight` entry). Distinct ungrouped user actions (empty or different `groupId`) are **never** collapsed into a single `applyBatch` at drain time. They remain separate `pending` entries so Cloud RTT never alters undo-step granularity relative to local daemon mode.
3. **Dispatch, confirmation, early WS self-echo, and `deltaOmitted` handling.** Whenever `inFlight === null` and `pending` is non-empty, the session pops the head mutation, stamps `expectedRevision = confirmedRevision`, moves it to `inFlight` (`settledByFeed = false`), and sends one RPC (`applyOp`, `applyBatch`, `undo`, or `redo`) over `documents.live.*`.
   - **Early WebSocket self-echo:** If a `ChangeEvent` arrives on `ResourceChangeBus` / `changes.subscribe` with `event.mutationId === inFlight.mutationId && event.baseRevision === confirmedRevision` before the HTTP RPC resolves, advance `confirmedDoc` and `confirmedRevision = event.revision`, push the entry onto `confirmedUndoMirror`, and set `inFlight.settledByFeed = true`. Any subsequent remote delta arriving before the HTTP response replays only `[...pending]` (never re-applying `inFlight`). When the HTTP response resolves (or immediately once `event` carries `history` and no caller awaits `idMap`), clear `inFlight` and dispatch `pending[0]`. Self-echo `ChangeEvent`s matching an already-settled `mutationId` are ignored idempotently.
   - **HTTP confirmation (`DocumentMutationOutcome` at `revision = R`):** If `inFlight.settledByFeed` is already true, refresh `confirmedHistory` from `outcome.history`, clear `inFlight`, and dispatch `pending[0]`. Otherwise, if `outcome.baseRevision === confirmedRevision`: advance `confirmedDoc` using `outcome.delta` when present, or promote `DocumentHandle`'s already-computed post-`inFlight` `immer` root when `outcome.deltaOmitted === true` (zero extra round-trip). If `outcome.rebasedFrom` is present (server `allowIndependent` rebase): apply intervening confirmed deltas (or trigger `getSnapshot()` catch-up when `outcome.deltaOmitted === true`), advance `confirmedDoc` to `R`, replay remaining `pending` mutations inside `DocumentHandle`, and emit the minimal corrective delta to the UI. Refresh `confirmedHistory`, clear `inFlight`, and immediately dispatch `pending[0]` with `expectedRevision = R`.
4. **Remote deltas, single-flight catch-up buffering, and `409 CONFLICT` reconciliation.**
   - When an unrecognized remote `ChangeEvent` arrives while catch-up is active, append it to `catchUpBuffer`. Otherwise, if `event.baseRevision === confirmedRevision && !event.deltaOmitted`, apply the remote delta to `confirmedDoc` inside `DocumentHandle` (recording its computed `inverseDelta` in `confirmedUndoMirror`) and set `confirmedRevision = event.revision`. If `event.deltaOmitted === true` or a revision gap exists, start single-flight `documents.getDeltasSince(confirmedRevision)` (falling back to `documents.getSnapshot()` on `fullReloadRequired`), apply the catch-up result and its `history`, then drain `catchUpBuffer` strictly for events with `event.revision > catchUpRevision`.
   - Deterministically replay `[inFlight (if !settledByFeed)?, ...pending]` with their preserved `idSeed` values on top of the new `confirmedDoc` inside `DocumentHandle`, compute `nextOptimisticDoc`, and emit the minimal delta (`diff(prevOptimisticDoc, nextOptimisticDoc)`) to the UI. Queued ops that still validate remain queued and automatically pick up the updated `confirmedRevision` when dispatched. Ops that genuinely conflict (such as editing a node deleted by a collaborator) are dropped from `pending` (along with any queued `undo` whose `targetMutationId` matched the dropped entry), rolled back in the emitted UI delta, and surfaced via a non-blocking conflict notice naming the dropped edit.
   - When `inFlight` fails with `409 CONFLICT` (`code: "revision_conflict"`, `currentRevision`), run the same single-flight catch-up (`getDeltasSince` -> `getSnapshot` + `catchUpBuffer`) to bring `confirmedDoc` to `currentRevision`, then replay `[inFlight, ...pending]` inside `DocumentHandle`. If `inFlight` replays cleanly, re-submit it with `expectedRevision = currentRevision`, a fresh transport `mutationId`, and the **same immutable `idSeed`** (preserving all optimistic IDs referenced by `pending`). If `inFlight` fails validation against the remote state (or returns `400 BAD_REQUEST`), drop `inFlight` AND any queued `undo` in `pending` bound to `inFlight.mutationId`, emit the rollback delta, notify the creator, and continue draining valid `pending` entries.
   - On network drop or timeout, retry the exact same `inFlight.mutationId` and `idSeed` with bounded backoff. Server idempotency (`document_mutations.outcome_json`) returns `replayed: true` if the write already committed.
5. **Optimistic Undo/Redo (`Cmd+Z` / `Cmd+Shift+Z`) over a single virtual undo cursor.**
   - Model one virtual undo cursor across `[...confirmedUndoMirror, inFlight?, ...pending]`:
   - **Cancel unsent pending edit:** If `pending` ends with an unsent forward edit (`op` or `batch`):
     - If that tail does **not** share `(groupId, <= 500 ms)` with `inFlight`, `Cmd+Z` pops it locally, applies its cached `localInverse` inside `DocumentHandle` in 0 ms, and pushes it onto a local optimistic redo buffer with zero RPCs.
     - If that tail **does** share a non-empty `groupId` within `500 ms` with `inFlight` (a split typing/slider burst), `Cmd+Z` pops the `pending` tail **and** simultaneously applies `inFlight.localInverse` + enqueues `{ kind: "undo", targetMutationId: inFlight.mutationId }` so one `Cmd+Z` reverts the entire coalesced burst.
   - **Undo against `inFlight` or `confirmedUndoMirror`:** When `pending` has no trailing forward edit:
     - If `inFlight` is an un-undone forward edit, `Cmd+Z` applies `inFlight.localInverse` in 0 ms and enqueues `{ kind: "undo", mutationId, targetMutationId: inFlight.mutationId }` behind `inFlight`. If `inFlight` later fails and drops, this bound `undo` drops with it instead of reverting the prior confirmed revision.
     - Otherwise, if `confirmedUndoMirror` has a next entry, `Cmd+Z` pops it locally, applies its `inverseDelta` in 0 ms, and enqueues `{ kind: "undo", mutationId, targetSeq: entry.seq, targetMutationId: entry.mutationId }`.
     - If `confirmedHistory.undoDepth > 0` but `confirmedUndoMirror` is empty (pre-open or post-snapshot history), dispatch `documents.undo` with `targetSeq = confirmedHistory.topUndoSeq` without blind local preview and apply `outcome.delta` on response.
   - **Symmetric `Cmd+Shift+Z` Redo & unsent `undo` cancellation:** If `pending` ends with an unsent `{ kind: "undo" }`, `Cmd+Shift+Z` pops and cancels that unsent `undo` locally in 0 ms (re-applying its forward delta inside `DocumentHandle`) with zero RPCs. Otherwise, `Cmd+Shift+Z` restores from the local optimistic redo buffer (if cancelling a popped unsent edit) or pops the next entry from `confirmedRedoMirror` and enqueues `{ kind: "redo", mutationId, targetSeq, targetMutationId }` behind `inFlight`. Any new forward edit clears the local redo buffer immediately.
   - **Cross-user undo or `undo_target_changed` rollback:** If the server rejects a queued `undo`/`redo` with `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` (`409`), the client drops that optimistic undo, recomputes `optimisticDoc` from `confirmedDoc` plus remaining valid queued mutations, emits the corrective rollback delta, and prompts the creator. Confirming re-submits `documents.undo` with `allowCrossUserUndo: true` and the confirmed `targetSeq`. If a concurrent same-user or collaborator edit shifted the stack before the queued `undo` landed (`409` `undo_target_changed` or `revision_conflict`), the client reconciles `confirmedDoc` via catch-up and cancels the stale optimistic undo rather than silently reverting a newer remote/agent edit.

#### 4. Persistence Authority Split & Daemon Wire RPCs (`documents.live.v1`)

**File-sync persistence split (`nodetool-daemon` and `WorkspaceDocumentBackend`):**

- **File-authoritative kinds (`text-document`, `model3d`, and `game`):** `nodetool_assets` and `games` store no document body column in SQLite/PostgreSQL. Every `applyOp`, `applyBatch`, `commitPatch`, `undo`, and `redo` stages and publishes bytes **synchronously** inside the write transaction via `filebatch::PreparedBatch` under `savefiles::FolderLock` (never 500 ms debounced), guaranteeing read-your-writes consistency and crash durability. High-frequency typing bursts coalesce on the client before `commitPatch`.
- **Column-backed JSON kinds (`workflow`, `timeline`, `script`, `storyboard`, `application`, `jsscript`):** Every live commit updates SQLite synchronously and sets `file_hash = NULL` on the document row (the existing schema invariant meaning "database row is newer than project-folder file"). Project-folder writes debounce by 500 ms via `filebatch::PreparedBatch` under `savefiles::FolderLock`, flush immediately on `documents.checkpoint` and inside `Daemon::beginDrain` (before stopping `GenericWriteStore`), and auto-repair any of these six JSON kinds with `file_path IS NOT NULL AND file_hash IS NULL` on daemon startup under `FolderLock`.
- **Column+blob-backed OpenRaster kind (`sketch` / `image_documents`):** Live edits commit `image_documents.document` (JSON metadata + `ntlayer:<sha256>` blob refs, zero inline base64) synchronously to SQLite/PostgreSQL with `file_hash = NULL` while layer pixels live in content-addressed `.nodetool/undo-blobs/<sha256>` / `project_blobs`. Neither `native/document-cores/sketch` nor `nodetool-daemon` links `libvips` or packs `.sketch.ora` zips (`native/daemon/server/CMakeLists.txt` Q24/T13). Instead, the host materializer decorator (`packages/daemon-store/src/sketch-ora.ts` / `packages/project-services/src/sketch-file.ts` on Node, `native/documents/src/sketch_file.cpp` in native apps, mirroring `withAssetMediaHooks`) packs `Sketches/<name>.sketch.ora` outside the daemon on 500 ms debounce, `documents.checkpoint`, and host startup reconciliation of `image_documents` rows with `file_hash IS NULL`, passing the pre-packed `.sketch.ora` bytes + `file_hash` to `documents.checkpoint` for atomic `filebatch::PreparedBatch` publication under `FolderLock`.

**Daemon wire kind normalization & `Scope` enforcement (`grants.cpp` / `daemon.cpp`):**

- Canonicalize `"image_document"` in `grants.cpp` and `descriptors.json` while accepting `"sketch"` as an explicit wire alias normalized to `"image_document"` across `grants.cpp`, `descriptors.json`, and `local-daemon-mode.ts`.
- Extend `kDocumentKinds` in `grants.cpp` and `isDocumentKind` in `daemon.cpp` to cover `"game"`, `"model3d"`, and `"text-document"` (requiring `DocumentsWrite` for dedicated-table kinds and `AssetsWrite` or `TrustedOnly` for asset-backed `model3d`/`text-document` on mini-app manifest sessions).
- All `documents.*` RPCs below accept `{ kind, id, ... }` without requiring the caller to pass `projectId`. On the worker thread, before executing or returning existence details, the daemon loads the target row's `project_id`, normalizes `"default"` on `nodetool_workflows` and `nodetool_assets` to `personal:<ownerId>` (matching `daemon-text-documents.ts`), and enforces `scope.covers(normalizedProjectId)`.
- Every daemon workflow commit (`applyOp`, `applyBatch`, `undo`, `redo`) runs `triggers::syncWorkflowTriggers` inside the SQLite transaction, calls `m_triggers->notify()`, and updates document asset reference sets (`replaceRefs`).

Add capability `wire::capability::kDocumentsLive = "documents.live.v1"` (`native/daemon/wire/include/nodetool/daemon/wire/messages.h`) and register these methods in `native/daemon/server/grants.cpp`:

| Wire Method | Class | Grant Rule | Scope Rule | Behavior |
| --- | --- | --- | --- | --- |
| `documents.getSnapshot` | `ProjectScoped` | `DocumentsRead` | `WorkerLoadedRowProject` | Read-lane (`ReadStore`). Verifies `scope` on loaded row's normalized `project_id`. Returns document, integer `revision`, `updatedAt`, `schemaVersion`, `history`, and current `Feed::cursor()`. |
| `documents.getDeltasSince` | `ProjectScoped` | `DocumentsRead` | `WorkerLoadedRowProject` | Read-lane. Returns strictly contiguous transitions for `(fromRevision, currentRevision]` from `document_revision_deltas`, or `{ fullReloadRequired: true }` if pruned or any transition had `delta_omitted = 1`. |
| `documents.applyOp` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane (`GenericWriteStore`). Validates `scope`, CAS, idempotency, optional `requiresMutationId`, runs op core with deterministic `idSeed`, updates row (`file_hash = NULL` for JSON and `sketch` kinds) + `document_undo_entries` + `document_revision_deltas` + `document_mutations` (`outcome_json`) + `replaceRefs` + `syncWorkflowTriggers`, commits file sync per storage authority, emits `ChangeEvent` with delta. |
| `documents.applyBatch` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Runs 1..64 ops against an in-memory working copy with deterministic `(idSeed, batchOpIndex)`, supports optional `groupId` coalescing within 500 ms, commits net state as 1 revision, 1 undo entry, and 1 revision-delta row, or rejects atomically with `failedIndex`. |
| `documents.commitPatch` | `ProjectScoped` | `DocumentsWrite` (or `AssetsWrite`/`TrustedOnly` for asset-backed kinds) | `WorkerLoadedRowProject` | Write-lane. Atomically applies a caller-validated patch/replacement under `writer.lock` with `expectedRevision`, daemon-applicable `forwardPayload`/`inversePayload` (`'patch'` or `'snapshot_ref'`), `delta`, synchronous `filebatch::PreparedBatch` for file-authoritative kinds, and undo-blob staging for `model3d`/`sketch`/`game`. |
| `documents.undo` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Validates optional `targetSeq`/`targetMutationId` CAS, pops top `'applied'` entry (native C++ execution for all 10 kinds via core `'delta'`, RFC 6902 / unified-diff `'patch'`, or `'snapshot_ref'` blob swap), applies inverse, increments `revision`, flips row to `'undone'`, appends `document_revision_deltas`, syncs triggers/refs, emits delta. |
| `documents.redo` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Validates optional `targetSeq`/`targetMutationId` CAS, reapplies lowest `'undone'` entry natively in C++ for all 10 kinds, increments `revision`, flips row to `'applied'`, appends `document_revision_deltas`, syncs triggers/refs, emits delta. |
| `documents.checkpoint` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Flushes project-folder file synchronously via `filebatch::PreparedBatch` (updating `file_hash`, accepting host-packed `materializedFileBytes` for `sketch`), and inserts a draft version row only for kinds with a draft version table (never `application_versions`). |
| `documents.uiHint` | `ProjectScoped` | `DocumentsRead` | `WorkerLoadedRowProject` | Non-mutating advisory RPC. Validates `scope` and broadcasts an ephemeral `Change::UiHint` directly to live subscribers without writing SQLite or buffering in `Feed::m_ring`. |

#### 5. Bounded `Feed::m_ring` deltas, `ResourceChangeBus`, `editingInstance`, and compatibility

- **Wire fields**: Extend `wire::Revision` (`messages.h`) with `std::optional<std::int64_t> rev`. Extend `wire::ChangeEvent` with `baseRev` (`int64_t`), `mutationId` (`string`), pre-serialized `std::optional<std::string> deltaJson`, `history` (`nlohmann::json`), and `deltaOmitted` (`bool`).
- **Frame header budget (N25) and `Feed::m_ring` RAM cap**: `wire::kMaxHeaderBytes` is 1 MiB. Any single transition whose serialized delta exceeds `256 KiB` emits `deltaOmitted: true` (omitting `deltaJson`). Inside `Feed::m_ring` (4,096 events), deltas are stored as pre-serialized UTF-8 strings (`std::optional<std::string>`) rather than `nlohmann::json` DOM trees, bounded by a **total ring delta budget of `16 MiB`** across the 4,096-entry ring. When adding a new event would exceed `16 MiB`, `Feed` evicts `deltaJson` from the oldest ring entries (flipping those ring headers to `deltaOmitted = true`) while keeping their headers intact so late subscribers fall back cleanly to `documents.getDeltasSince` without pinning multi-GiB RAM or overflowing `maxOutboundBytes`.
- **Per-tab `editingInstance` preservation**: In `Daemon::onRowWriteDone` and live-op completions (`native/daemon/server/daemon.cpp`), stamp the caller-supplied `editingInstance` onto `ChangeEvent.writerInstance` (falling back to `conn.hello.instance` only when `editingInstance` is omitted). Two browser tabs sharing the `nodetool-server-documents` daemon connection can then distinguish self-echoes from peer edits accurately.
- **`ResourceChangeBus` and `local-daemon-mode.ts` forwarding**: Extend `resourceChangePayloadSchema` (`packages/websocket/src/lib/resource-change-bus.ts`) and `daemonChangeEventToResourceBusSignal` (`packages/websocket/src/lib/local-daemon-mode.ts`) to declare and forward `revision`, `base_revision`, `mutation_id`, `delta`, `delta_omitted`, `history`, and `ui_hint` across both local daemon and multi-replica Cloud Redis/pub-sub deployments.
- **Write-free `ui_hint` fanout**: `documents.uiHint` fans out live to `changes.subscribe` clients and `ResourceChangeBus` subscribers and bypasses `Feed::m_ring` storage, so reconnecting clients never replay stale viewport seeks or tab switches.
- **Legacy `documents.save` / `rows.write` compatibility**: Existing callers (`saveDocument`, `rows.write`, `cli-*`) keep working unchanged. Any `rows.write` updating a document table's content column automatically bumps `revision = revision + 1`, appends a `document_revision_deltas` row (`delta_omitted = 1`), emits `ChangeEvent` with `deltaOmitted: true`, and (when `recordUndo` is not false) appends a whole-document diff undo entry. Non-content `nodetool_assets` metadata writes skip `revision` increments.
- **Error mapping**: Mirrors `AssetBackend` (`CONFLICT` -> HTTP `409` with `{ currentRevision, currentUpdatedAt, code: "revision_conflict" | "mutation_id_reused" | "dependency_failed" | "cross_user_undo_confirmation_required" | "undo_target_changed" }`, `BAD_REQUEST` -> `400` with `{ failedIndex, code }`, `NOT_FOUND` -> `404`, `FORBIDDEN` -> `403`).

---

### D3 — Folding `timeline-document-service` into `nodetool-daemon` + Single-Core Cloud & Web Execution

#### 1. Verified Qt & native dependency audit

Inspecting `native/timeline/CMakeLists.txt`, `native/timeline-player/CMakeLists.txt`, `native/timeline/src/documentservice/`, `native/timeline/src/app/EditRegistry.h`, `native/timeline/src/model/DocumentEdit.cpp`, `native/script/CMakeLists.txt`, and `native/storyboard/src/StoryDrafts.{h,cpp}` shows three distinct coupling layers that must be separated:

1. **Transport, event loop, and checkpointing (removable)**: `documentservice/main.cpp`, `Checkpoint.h`, and `SharedEndpoint.h` use `QCoreApplication`, `QTcpServer`, `QTcpSocket`, `QLockFile`, `QSaveFile`, `QTimer`, `QSocketNotifier`, `QMetaObject`, and `QCommandLineParser`. None of this code is needed once live sessions run inside `nodetool-daemon`, which already owns wire v2 sockets, `WriterLock`, SQLite transactions, and `Feed`.
2. **Scene, audio, DSP, and static global registry coupling in `Registrars.cmake` (must be decoupled)**: While `timeline_edit_core` compiles 10 low-level clip/MIDI files for `timeline-ops`, compiling the full command set in `Registrars.cmake` (`timeline_document_service_objs`) currently pulls in `timeline_core`, 6 Fable DSP files (`FableDsp.cpp`, `FableParametricEq.cpp`, `FableDynamics*.cpp`, `FableColorTime*.cpp`), static mutable `EditRegistry` singletons (`EditRegistry.h`, forbidden in new daemon libraries by `native/AGENTS.md` Rule 14), and `nodetool_timeline_scene` — which enables `AUTOMOC` (`QObject` `TimelineSource.h`), links `nodetool_audio_io` (miniaudio) and `yogacore` (Yoga), and compiles 3D glTF/meshopt scene evaluation (`DocumentEdit.cpp` includes `ClipScene.h` for `projectTimeline`).
3. **Qt6::Core value types and schema codegen**: `ScriptAuthoring.cpp`, `StoryDrafts.cpp`, and `TimelineSchema.h` use `QString`, `QJsonObject`, `QJsonArray`, `QJsonValue`, `QHash`, `QSet`, and `QUuid`, while `nodetool-daemon` already links `nodetool_protocol` generated by `packages/protocol/scripts/generate-protocol-cpp.ts` (`zod-cpp-portable-emitter.js`).

**Hard constraint**: `nodetool-daemon` must remain 100% Qt-free (`native/daemon/server/CMakeLists.txt`), DSP-free, Yoga-free, and miniaudio-free to preserve `@nodetool-ai/daemon-<target>` packaging (`GLIBC <= 2.28`, `linux-arm64` support, small standalone binary footprint).

#### 2. Concrete decoupling, `savejson::Ordered` serialization, and three-target core plan

Extract `native/daemon/server/save_json.{h,cpp}` (`savejson::Ordered` / `nlohmann::ordered_json`, `savejson::jsNumber`, `savejson::stringify`) into `native/document-cores/common/`. Every C++ core below stores opaque JSON bags (`extras`, `node.data`, `dynamic_properties`, script/storyboard payloads) in `savejson::Ordered` and serializes persisted columns and project-folder JSON files via `savejson::stringify` so C++ output matches V8 `JSON.stringify` key ordering (integer indices numerically first, insertion order for remaining keys) and ECMA-262 float formatting byte-for-byte, guaranteeing identical `file_hash` and `content_hash` across static C++, N-API, and WASM.

Build three Qt-free C++20 libraries under `native/document-cores/` depending only on the C++20 standard library, `savejson::Ordered`, and header-only `immer` (`native/cmake/Immer.cmake`). Each compiles into static C++20 (for `nodetool-daemon` and native Qt), the `@nodetool-ai/document-cores-<target>` N-API addon (with WASM fallback) loaded by `WorkspaceDocumentBackend` on Cloud, and the code-split `@nodetool-ai/document-cores-wasm` module loaded by browser Web stores. Zero separate TypeScript backend reducers are written or maintained for these kinds:

1. **`nodetool_script_core` (Phase 3)**: Port all authoring operations in `ScriptAuthoring.cpp` and `documentservice/Script.h` (`deltaTo`, `validPayload`) to `savejson::Ordered` + `std::string`. Expose via static lib (for `nodetool-daemon` and `nodetool-timeline`), N-API/WASM (for `WorkspaceDocumentBackend`), and browser WASM `DocumentHandle` (for `ScriptStore.ts`). Keep a thin Qt adapter in `native/script/src/ScriptAuthoring.cpp` converting `QJsonObject <-> savejson::Ordered` for `NodeTool.Script` QML.
2. **`nodetool_storyboard_core` (Phase 3)**: Port all operations in `StoryDrafts.cpp` (not just `moveShot`) and `Storyboard::deltaTo` to `savejson::Ordered` + `std::string`. Expose via static lib (for `nodetool-daemon` and `nodetool-timeline`), N-API/WASM (for `WorkspaceDocumentBackend`), and browser WASM `DocumentHandle` (for `StoryboardStore.ts`). Keep a thin Qt adapter in `native/storyboard/src/StoryDrafts.cpp`.
3. **`nodetool_timeline_core` (Phase 4)**:
   - **Unify Qt-free schema codegen**: Share `zod-cpp-portable-emitter.js` with `packages/protocol/scripts/generate-protocol-cpp.ts` (extending it to emit `immer::box`, `immer::flex_vector`, `ColdPart`, and `savejson::Ordered` extras for `TimelineSchemaCore.h`) instead of maintaining two incompatible Qt-free C++ emitters.
   - **Sever scene/DSP/audio/Qt dependencies**: Split `DocumentEdit.cpp` into pure document-model validation and structural reconciliation inside `nodetool_timeline_core` versus `projectTimeline` scene/audio/3D evaluation kept in `nodetool-timeline` and `nodetool-timeline-render`. Exclude Fable DSP, Yoga, miniaudio, `TimelineSource.h`, and `ClipScene.h` completely from `nodetool_timeline_core`.
   - **Replace static mutable `EditRegistry`**: Replace `EditRegistry.h`'s static mutable global registration singletons with an immutable passed registry (`const CommandRegistry&` / `const` dispatch table) compliant with `native/AGENTS.md` Rule 14.
   - **Preserve protocol semantics**: Port all registrars in `Registrars.cmake`, `CommandCatalogue.h`, `Delta.h`, `ApplyDelta.h`, `DocumentDiff`, `allowIndependent` disjoint-domain rebase (`markers` vs `clips`), and `requiresMutationId` into `nodetool_timeline_core`.
   - **Cloud and Web via N-API / WASM**: Compile `nodetool_timeline_core` into `@nodetool-ai/document-cores-<target>` (N-API, with WASM fallback) for `WorkspaceDocumentBackend` on Cloud/PostgreSQL and into `@nodetool-ai/document-cores-wasm` for optimistic local editing in `TimelineStore.ts`.
   - **Cross-target conformance**: Expand `native/timeline/scripts/op-conformance.mjs` to cover the entire `CommandCatalogue.h` command set across static C++20, N-API, and WASM targets, and run the `tst_timeline_document_*` suites against `nodetool-daemon` and `WorkspaceDocumentBackend` before retiring `timeline-document-service`.

#### 3. Clean retirement of `timeline-document-service`, `Checkpoint.h`, and `documents.draft-assets.v1`

Once Phase 4 passes conformance:

- Delete `timeline-document-service` from `native/timeline/CMakeLists.txt`, `scripts/release/native-services.mjs`, `@nodetool-ai/native-runtime-<target>`, and `@nodetool-ai/service-runtime`.
- Delete `native/timeline/src/documentservice/{main.cpp, Checkpoint.h, SharedEndpoint.h}`, `packages/document-services/src/native-session.ts`, and `packages/websocket/src/lib/native-document-sessions.ts`.
- Retire `documents.draft-assets.v1` (`DraftAssetReferences` in `native/daemon/server/asset_reference_store.{h,cpp}`, `documents.draft.register` / `documents.draft.release` in `grants.cpp`) and enforce the explicit asset-reference and undo-entry contract below:
  - **Live rows and draft version snapshots**: `requireAssetsUnreferenced` (`native/daemon/server/asset_reference_store.cpp`) and `findSavedAssetReferences` (`packages/asset-services/src/asset-references.ts`) strictly block `assets.delete` with `409 AssetInUseError` whenever an asset is referenced by any live document row or version snapshot.
  - **`document_undo_entries` scan without creator deletion deadlock**: Both `requireAssetsUnreferenced` and `findSavedAssetReferences` also scan `document_undo_entries`, skipping self-owned rows where `kind IN ('model3d', 'text-document') AND document_id IN (deletedAssetIds)` (matching `asset_reference_store.cpp:130` for `text_document_versions`) so deleting an unreferenced `model3d` or `text-document` asset cascades delete to its own `document_undo_entries` and `document_revision_deltas` rows instead of blocking on its own undo history. When an asset is referenced **only** in other documents' `document_undo_entries` (and in zero live documents or version snapshots), default `assets.delete` returns a structured `409 AssetInUseError` carrying `{ reason: "undo_history_only", documents: [...] }` so programmatic deletes do not silently corrupt undo stacks, while the Library UI offers one-click confirmation (`clearUndoReferences: true`). Passing `clearUndoReferences: true` runs contiguous range pruning inside the delete transaction: for each affected `(kind, document_id)`, `DELETE` the unreachable `'applied'` prefix (`state = 'applied' AND seq <= maxReferencingAppliedSeq`) and the unreachable `'undone'` suffix (`state = 'undone' AND seq >= minReferencingUndoneSeq`), preserving `'applied'` entries strictly newer than `maxReferencingAppliedSeq` and `'undone'` entries strictly earlier than `minReferencingUndoneSeq`. Deleting these rows releases referenced undo blobs immediately for normal reference-counted GC and keeps the linear undo/redo stack contiguous with zero holes, zero silent edit drops, and zero dangling `asset://<id>` restores on `Cmd+Z` or `Cmd+Shift+Z`.

---

### D4 — First Migrated Kind: `workflow` (`nodetool-node-editor` + Web + MCP)

`workflow` is the vertical-proof kind migrated first to `documents.live.v1` and `native/document-cores/`. It has no existing `timeline-document-service` dependency and immediately eliminates the 3-way reducer duplication across `WorkflowDocument.cpp`, `NodeStore.ts`, and `workflow-document-tools.ts`.

#### 1. Canonical Workflow Operation Set, Semantic Reconciliation & `NodeTypeContract`

Define one typed discriminated union in `packages/protocol/src/document-ops/workflow.ts` and implement **one** reducer in Qt-free C++20 (`native/document-cores/workflow/`, `nodetool_workflow_core` using `savejson::Ordered` + `savejson::stringify`), compiled into static C++20 (`nodetool-daemon` + `nodetool-node-editor`), N-API (`WorkspaceDocumentBackend`), and browser WASM (`NodeStore.ts`):

| Category | Canonical Ops | Notes & Reconciled Canonical Semantics |
| --- | --- | --- |
| Nodes | `addNode`, `removeNodes`, `moveNodes`, `renameNode`, `setProperty`, `removeProperty`, `setNodeField`, `setDisabled`, `setComment`, `setCommentColor`, `setGroupColor`, `paste` | Covers every `WorkflowDocument.cpp` node verb plus `ui_add_node`, `ui_update_node_data`, `ui_delete_node`, `ui_move_node`, `ui_set_node_title`. `moveNodes` accepts `{ positions: Record<id, {x,y}>, space: "relative" \| "absolute" }`. `removeNodes` carries explicit `cascadeChildren: boolean` (default `true` for GUI Delete matching `WorkflowDocument.cpp` and `NodeStore.deleteNodes`, while `false` promotes group children to top-level with preserved absolute positions, used by `ui_delete_node` on group frames so agents never silently destroy child nodes). `paste` derives deterministic node, edge, and link IDs from `idSeed` (or accepts explicit caller overrides) and records every minted node, edge, and link ID in `idMap`. |
| Connections | `addEdge`, `removeEdge`, `reconnectEdge`, `insertReroute`, `addLink`, `linkNodes`, `removeLink` | Covers `ui_connect_nodes`, `ui_delete_edge`, and native reroute/link ops. `insertReroute` derives deterministic `reroute` and `upstreamEdge` IDs from `idSeed` (or accepts optional caller `rerouteId`/`upstreamEdgeId`) and records both in `idMap`. Exact duplicate edges `(source, sourceHandle, target, targetHandle)` are an idempotent no-op (`changed: false`, never aborting `applyBatch`). When `collectsEdges` is false (scalar or `list[any]` target port), connecting atomically replaces existing incoming edges on `targetHandle`. Rejects cycles (loop-feedback ports excluded). Preserves `node.data[prop]` on connected inputs (stopping `NodeStore.getWorkflow()` from stripping inline values) so disconnecting restores the prior value across Web, Native, and agents. |
| Grouping | `groupNodes`, `ungroupNodes`, `detachNodes` | Derives deterministic group ID from `idSeed` and returns it in `idMap.group` (persisted in `document_mutations.outcome_json` for idempotent retry). |
| Dynamic ports & subgraphs | `addDynamicInput`, `renameDynamicInput`, `removeDynamicInput`, `setDynamicInputType`, `addDynamicOutput`, `renameDynamicOutput`, `removeDynamicOutput`, `setChildGraph`, `setChildSnapshot`, `patchChatData` | Preserves unknown keys on nodes/edges verbatim via `savejson::Ordered`. On `addNode`, `setProperty("code")`, and `patchChatData`, a zero-dependency Qt-free/QuickJS-free C++20 ECMAScript lexer and lexical-scope/return analyzer (`native/document-cores/workflow/code_inference.{h,cpp}`) unions inferred inputs into `dynamic_properties` (preserving manually added inputs) and replaces `dynamic_outputs` with inferred outputs **plus** any currently connected outgoing handles so mid-keystroke edits never sever wires. Stale-edge pruning (`removeStaleChildEdges`) applies strictly to `setChildGraph` and `setChildSnapshot`. |
| Metadata & escape hatch | `setWorkflowMeta` (`name`, `description`, `tags`, `settings`, `access`), `replaceGraph` | `replaceGraph` handles workflow import, auto-layout, and template loading as one undoable step. |

**Caller-supplied `NodeTypeContract` (for all 6 graph-mutating metadata families):**

Because node metadata varies with installed custom node packs and must not be frozen inside `nodetool-daemon`, callers (Web, Native Node Editor, Node server) attach a compact `nodeTypeContracts` map for the node types touched by metadata-dependent ops (`addNode`, `addEdge`, `reconnectEdge`, `insertReroute`, `addDynamicInput`, `addDynamicOutput`, `setDynamicInputType`, `setChildGraph`, `setChildSnapshot`). Each `NodeTypeContract` supplies:

1. `properties` (field names, value types, default values — seeding `addNode`/`insertReroute` defaults and determining `collectsEdges` for `list[ConcreteT]` vs `list[any]`/scalars)
2. `outputs` (output slot names and types for edge validation)
3. `inline_fields` and `input_fields` (driving `exposeConnectedInput` mutations to `ui_properties.exposed_inputs`)
4. `supports_dynamic_inputs` and `supports_dynamic_outputs` (driving `declareDynamicInput` auto-declaration and dynamic port validation)
5. `allowed_dynamic_slot_types` (validating `addDynamicInput`/`setDynamicInputType` and seeding typed defaults)
6. Static port names (preventing dynamic/static port collisions)

If a metadata-dependent op touches a node type whose `NodeTypeContract` was omitted, `nodetool_workflow_core` refuses deterministically across all three targets with `BAD_REQUEST` (`code: "missing_node_type_contract"`) rather than silently skipping `collectsEdges`, `exposeConnectedInput`, or default seeding. `nodetool_workflow_core` runs its Qt-free/QuickJS-free C++20 `code_inference.{h,cpp}` ECMAScript lexer and lexical-scope/return analyzer (handling comments, string/template literals with nested `${...}`, regex literal vs. division `/` disambiguation, destructuring shadowing of `inputs` and `stream`, nested function boundary exclusion for `return`, ternary `returnShapes`, and `emit`/`output` calls) whenever `addNode`, `setProperty("code")`, or `patchChatData` mutates a `nodetool.code.Code` node, retiring `CodeInference.cpp`'s `QJSEngine` + `acorn.js` (`native-rules #14`).

Delta format emitted on `ChangeEvent.delta` (and returned from local WASM/C++20 `DocumentHandle`) for `workflow`:

```json
{
  "kind": "workflow",
  "nodes": { "removed": ["n2"], "upserted": [{ "id": "n1", "...": "..." }] },
  "edges": { "removed": ["e1"], "upserted": [{ "id": "e2", "...": "..." }] },
  "links": { "removed": [], "upserted": [] },
  "meta": { "set": { "name": "New name" }, "unset": [] }
}
```

#### 2. Drag-preview vs. pointer-up atomic batch commit & optimistic handle

- **Interactive drag / resize / rubber-band**: `NodeStore.ts` (ReactFlow `onNodesChange` while `change.dragging === true`) and `WorkflowGraphModel.cpp` update a transient local overlay map (`draftPositions`) at 60–120 FPS with zero RPCs and zero `DocumentHandle` mutations.
- **Pointer-up commit**: When the drag ends, the client applies one `moveNodes` op (or `applyBatch` labeled `"Move nodes"`) through its local optimistic `DocumentHandle` (0 ms), clears the transient drag overlay immediately, and lets the single in-flight pipeline (D2 §3) confirm the revision and record one shared undo step in the background.
- **Typing bursts**: Editing a node title, comment, or string property passes a deterministic `groupId` (such as `"prop:<nodeId>:<propName>"`). Both the client `pending` queue and the backend fold consecutive updates with the same `(actor_user_id, actor_instance, groupId)` within `500 ms` into one undo entry.

#### 3. Shared undo/redo across Web, Native Node Editor (Local + Cloud), and MCP

- **Native Node Editor (`native/node-editor/` via `nodetool::documents::Documents`)**:
  - Links `nodetool_workflow_core` statically in-process and wraps it in `OptimisticDocumentSession` (D2 §3).
  - `WorkflowDocument` delegates authoritative commits and `undo()`/`redo()` to `nodetool::documents::Documents` whenever the active transport advertises live-op capability, covering both local `nodetool_documents_local` (`documents.live.v1`) and remote Cloud `nodetool_documents_server` (`ServerSession` HTTP/tRPC + WebSocket delta stream with 0 ms in-process optimistic apply).
  - `WorkflowStore` replaces its 2000 ms debounced full-snapshot autosave and `WorkflowMerge` conflict state machine with a delta subscriber on `Documents` that feeds remote deltas into `DocumentHandle` and patches `WorkflowDocument` in place by node/edge ID while preserving canvas viewport, selection, and in-flight drag overlays.
  - `QUndoStack` and `saveLegacy` remain strictly for unbound offline `--file` scratch mode and `NODETOOL_DAEMON=0` hosts where `Documents` does not advertise live-op capability. Neither `QUndoStack` nor `WorkflowMerge` is retired for remote sessions until `nodetool_documents_server` passes live-op Cloud conformance.
- **Web UI (`web/src/stores/NodeStore.ts`)**:
  - Lazy-loads the code-split `workflow` module from `@nodetool-ai/document-cores-wasm`, instantiating one `DocumentHandle` + `OptimisticDocumentSession` per open workflow tab.
  - For server-backed workflows, removes `temporal` (zundo) undo wrapping, `workflowMerge.ts` autosave conflict merging, and `getWorkflow()`'s connected-property stripping. Discrete edits, pointer-up batches, and Cmd+Z / Cmd+Shift+Z execute locally inside WASM in 0 ms, patch ReactFlow `nodes`/`edges` from the incremental delta without resetting `viewport`, and confirm in the background via the unified kind-parameterized tRPC/REST router (`documents.live.{getSnapshot,getDeltasSince,applyOp,applyBatch,commitPatch,undo,redo,checkpoint,uiHint}`).
- **Agents & MCP (`packages/agents/src/capabilities/ui.ts`)**:
  - `ui_add_node`, `ui_connect_nodes`, `ui_update_node_data`, `ui_delete_node` (passing `cascadeChildren: false` for group nodes), `ui_delete_edge`, `ui_move_node`, `ui_set_node_title`, and `ui_apply_graph_patch` translate directly into `DocumentBackend.applyOp` / `applyBatch` (wrapping `ui_apply_graph_patch` as one atomic batch labeled `"Agent edit"` and attaching `nodeTypeContracts` from the node registry).
  - `ui_get_graph` reads `DocumentBackend.getSnapshot`, returning integer `revision` alongside `document_revision` for backward compatibility.
  - Every workflow mutation triggers `triggers::syncWorkflowTriggers` + `m_triggers->notify()` (daemon) or `host.workflowSaved` (`WorkspaceDocumentBackend`).
  - `EditorMcpHost` (`native/node-editor/src/mcp/EditorMcpHost.{h,cpp}`) and `EditorMcpProxy` are retired once Phase 2 passes conformance because every `workflow.*` tool and `run_workflow` run headlessly through the single `nodetool` MCP server.

---

### D5 — Remaining Document Kinds (`sketch`, `game`, `application`, `jsscript`, `model3d`, `text-document`)

All six remaining document kinds follow a two-stage Phase 5 path so they gain unified live revisions, shared undo/redo, and crash-safe persistence without delaying Phases 1–4 or pulling heavy runtimes into `native/document-cores/`:

#### 1. Stage A (`documents.commitPatch`) -> Stage B (`native/document-cores/` extraction)

1. **Stage A — Uniform `documents.commitPatch` onboarding (DI-registered to preserve lean package closure)**:
   - `@nodetool-ai/document-services` compiles into `documents.bin` inside the lean server closure (`check-workspace-deps.mjs`) and must never import `@nodetool-ai/image-editor`, `@nodetool-ai/game-runtime`, `@nodetool-ai/app-runtime`, or `@nodetool-ai/model3d` directly. Per-kind TypeScript patch reducers register via dependency injection in `@nodetool-ai/websocket` and the respective `cli-*` feature packages.
   - On local hosts, the Node server or CLI validates and executes the injected reducer against the loaded document at `expectedRevision`, produces `(nextDocument, forwardPayload, inversePayload, delta)`, and submits one atomic `documents.commitPatch` RPC to `nodetool-daemon`.
   - `nodetool-daemon` executes `documents.commitPatch` under `writer.lock`: verifies `scope`, `revision == expectedRevision`, `mutationId` idempotency, and `replaceRefs`, writes the updated row (plus synchronous `filebatch::PreparedBatch` for file-authoritative kinds or `file_hash = NULL` + 500 ms debounced sync for column-backed JSON kinds), inserts the `document_undo_entries` and `document_revision_deltas` rows, increments `revision`, and broadcasts `ChangeEvent` with `delta` and `history`.
   - **Native C++ daemon `undo`/`redo` for all 10 kinds from Day 1**: Because `nodetool-daemon` contains no JavaScript runtime (`native/AGENTS.md`), Stage A `commitPatch` callers must always persist daemon-applicable payloads: `'patch'` (RFC 6902 JSON Patch or unified text diff) or `'snapshot_ref'` (content-addressed undo-blob swap). `nodetool-daemon` therefore executes `documents.undo` and `documents.redo` natively in C++ for all 10 kinds without requiring any separate TS undo-transition RPC.
2. **Stage B — Extracting pure document reducers into `native/document-cores/`**:
   - Once each kind's op schema and persistence contract are proven on `documents.commitPatch`, its pure document state transitions move into Qt-free C++20 libraries under `native/document-cores/` (compiled to static C++20, N-API, and browser WASM) so all ten kinds converge onto the same single-core execution and optimistic WASM `DocumentHandle`:
     - `sketch`: layer tree, visibility, blend mode, transform, and blob-reference ops
     - `application`: `AppDocMeta` (operations, resources, variables) and Puck UI tree ops
     - `jsscript`: source patching and script metadata ops
     - `game`: 2D and 3D entity/scene/draft JSON ops
     - `model3d`: scene-graph node/material/transform metadata ops
     - `text-document`: range/line patch application and unified-diff inverse computation
   - **Strict core boundary (mirroring `withAssetMediaHooks`)**: Media codecs, image/PDF/video decoding, `.sketch.ora` zip packing/unpacking, Blender headless rendering, and the Luau/Jolt `native/game` worker never enter `native/document-cores/` or `nodetool-daemon`. Host decorators and dedicated worker processes keep owning all heavy binary media, zip packaging, rendering, and simulation.

#### 2. Historical blob retention and storage-authority contracts

- **`sketch`**: Prerequisite before Phase 5 migration: externalize raster layer pixel payloads out of inline base64 data URLs inside `image_documents.document` into content-addressed layer blobs stored in `.nodetool/undo-blobs/<sha256>` (local) or `project_blobs` / object storage (Cloud), referenced by `ntlayer:<sha256>` blob IDs. Never store inline base64 pixel data inside `document_undo_entries`. Live edits commit `image_documents.document` synchronously with `file_hash = NULL` while the host OpenRaster materializer (`packages/daemon-store/src/sketch-ora.ts` / `native/documents/src/sketch_file.cpp`, never inside `nodetool-daemon` or `native/document-cores/sketch`) packs `Sketches/<name>.sketch.ora` on 500 ms debounce, `documents.checkpoint`, and host startup dirty-row reconciliation, publishing atomically via `documents.checkpoint` (`filebatch::PreparedBatch` under `FolderLock`).
- **`model3d`**: Never overwrite live `.glb` bytes in place without preserving the prior revision for undo. Before `commitPatch` / `replaceBytes` writes new `.glb` bytes synchronously via `filebatch::PreparedBatch`, copy/stage the prior `.glb` bytes into the content-addressed undo blob store (`.nodetool/undo-blobs/<sha256>` locally, `project_blobs` on Cloud) and store the before/after `sha256` blob refs in `document_undo_entries` (`payload_format = 'snapshot_ref'`). `documents.undo` and `documents.redo` atomically swap the live `.glb` from the referenced undo blob via `filebatch::PreparedBatch`.
- **`game`**: Write `<source_root>/draft.json` synchronously via `filebatch::PreparedBatch` on every commit, unify `game_draft_changes` (`before_digest` -> content-addressed draft blobs) with `document_undo_entries` (`payload_format = 'patch'` or `'snapshot_ref'`), and add integer `revision` to `games`.
- **`text-document`**: Coalesce typing bursts on the client before submitting line/range patches via `documents.commitPatch`. Write bytes synchronously to `workspace_path` via `filebatch::PreparedBatch`, store compact unified-diff inverses in `document_undo_entries`, and keep `text_document_versions` for explicit/interval/pre-agent snapshots.
- **`application` & `jsscript`**: Column-backed JSON kinds committing SQLite synchronously with `file_hash = NULL` + 500 ms debounced project-folder sync. `application` never writes live undo or draft checkpoints to `application_versions`.
- **Reference-counted undo-blob garbage collection**: Whenever `document_undo_entries` rows are pruned (retention cap, `16 MiB` byte cap, clearing `'undone'` branches, `clearUndoReferences: true` asset deletion, or document deletion), unreferenced `.nodetool/undo-blobs/<sha256>` / `project_blobs` files are swept safely under `FolderLock` (or object-storage GC on Cloud).

---

### D6 — MCP Consolidation

Today, `packages/websocket/src/mcp-client-config.ts` and `packages/cli-mcp/src/commands/timeline-relay.ts` manage three separate MCP server entries: `nodetool`, `nodetool-timeline`, and `nodetool-node-editor`.

#### 1. Tool classification and migration target

| Tool Surface | Current Owner | Target Owner | Notes |
| --- | --- | --- | --- |
| Workflow read/edit/undo + `run_workflow` | `EditorMcpHost` (`nodetool-node-editor`) + `mcp-agent-tools.ts` (`nodetool`) | **`nodetool` MCP (headless)** | Uses `DocumentBackend` (`workflow` live ops + `NodeTypeContract`) + workflow runner. Zero GUI dependency. |
| Timeline / Script / Storyboard read/edit/undo | `TimelineMcpHost` (`nodetool-timeline`) + `mcp-agent-tools.ts` | **`nodetool` MCP (headless)** | Uses `DocumentBackend` (`nodetool-daemon` locally, `WorkspaceDocumentBackend` on cloud). Zero GUI dependency. |
| Timeline authoring & paid generation (`TimelineMcpGenerate`, `AssistantCommands`, `TimelineChatHost`) | `TimelineMcpHost` (`generate_clip`, `generatively_edit_clip`, `generate_from_beats`, `plan_beats`, `set_clip_binding`, `music_generate`, `music_regenerate`, `music_add_instrument`) | **`nodetool` MCP (headless)** | Ported with 100% tool parity onto the single `nodetool` MCP server using `DocumentBackend` + server provider registry. |
| Assets, Entities, Generations, Providers | Duplicated in `TimelineMcpStore` / `TimelineMcpProxy` / `EditorMcpProxy` / `mcp-agent-tools.ts` | **`nodetool` MCP (headless)** | Uses unified `AssetBackend` and server provider registry. Removes `TimelineMcpProxy` and `EditorMcpProxy`. |
| Timeline frame capture (`capture_frame`, `preview_timeline_frame`) | `TimelineMcpHost` (requires open Qt window) | **`nodetool` MCP -> `nodetool-timeline-render`** | Delegates to headless `nodetool-timeline-render stills` / `frame-server` (per [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md)). |
| Viewport/focus hints (`ui_focus_nodes`, `ui_timeline_seek`, `ui_switch_tab`) | `EditorMcpHost` / `TimelineMcpHost` | **Write-free `documents.uiHint` RPC** | Advisory event broadcast to live `changes.subscribe` / `ResourceChangeBus` subscribers without writing SQLite or buffering in `Feed::m_ring`. No-op when headless. |
| Automated GUI driving (`ui_tree`, `ui_click`, `ui_screenshot`, `ui_wait`) | `TimelineMcpUi` (`NT_UI_CONTROL=1`) | **Internal dev/CI QA runner only** | Never registered in user MCP configs or shipped in npm packages. |

#### 2. Explicit retirement criteria for `nodetool-mcp-relay` and desktop `.app` stdio launcher

1. **Retire `nodetool-node-editor` entry (end of Phase 2)**: Once `workflow` live ops, shared undo/redo, and headless `run_workflow` pass conformance on `nodetool` MCP, delete `native/node-editor/src/mcp/EditorMcpHost.{h,cpp}` and `EditorMcpProxy.{h,cpp}`, remove `--node-editor` from `packages/cli-mcp/src/commands/mcp.ts` and `timeline-relay.ts`, and teach `nodetool mcp install` to clean up stale `nodetool-node-editor` entries from Claude Code, Codex, OpenCode, and Antigravity configs.
2. **Retire `nodetool-timeline` entry and `nodetool-mcp-relay` binary (Phase 6)**: Permitted only when all three preconditions hold:
   - **(a) Daemon & Cloud live-op parity**: Phase 4 has folded `timeline`/`script`/`storyboard` into `nodetool-daemon` and `WorkspaceDocumentBackend` (via `native/document-cores/` N-API / WASM).
   - **(b) Headless frame capture**: `nodetool-timeline-render` ships headless frame capture on all supported targets.
   - **(c) `TimelineMcpGenerate` tool parity and standalone `.app` stdio launcher**: 100% parity audit passes for `TimelineMcpHost::buildCatalog()`, `TimelineMcpGenerate::directTools()`, `AssistantCommands`, and `TimelineChatHost` on the headless `nodetool` MCP server, AND standalone macOS `.app` and Windows desktop bundles ship a self-contained stdio MCP launcher (invoking the bundled `backend/runtime` Node + backend bundle) registered by `mcp-client-config.ts` so desktop users without global Node or `npx` on `PATH` can attach external MCP clients directly.
   - Once (a), (b), and (c) pass, remove `TimelineMcpHost`, `TimelineMcpStore`, `TimelineMcpProxy`, `TimelineMcpGenerate`, `packages/cli-mcp/src/commands/timeline-relay.ts`, and drop `nodetool-mcp-relay` from `@nodetool-ai/daemon-<target>` in `scripts/release/native-services.mjs`. Keep `TimelineMcpUiServer` strictly behind `NT_UI_CONTROL=1` in dev/CI builds.

---

### D7 — Phased Rollout Plan

Each phase ships as one or more self-contained PRs that keep existing clients and CI suites green:

| Phase | Scope | Deliverables | Exit Gate |
| --- | --- | --- | --- |
| **Phase 0** | Schema, `DocumentBackend`, C++20/N-API/WASM harness & optimistic client contract | Add `revision` column to the remaining 6 tables, `document_undo_entries` (with `actor_user_id`), `document_revision_deltas`, and `document_mutations.{result_revision,request_hash,outcome_json}` across `packages/models-core/src/schema/`, `packages/models-core/src/schema-pg/`, `packages/models-core/src/sqlite-baseline.ts`, `packages/database-sqlite/src/migrations.ts`, `packages/database-postgres/src/index.ts`, `packages/models/src/migrations/versions.ts` (`POST_BASELINE_TABLE_DDL`), `descriptors.json` (`liveRevisionColumn`), and regenerated `modules/migrate.bin`. Add `@nodetool-ai/document-services/backend` (`DocumentBackend`, `WorkspaceDocumentBackend` with `mayEdit`/`lockAccessEpochs`/`checkSaveAttach`/`publishSave`/`host.workflowSaved`, `DaemonDocumentBackend` skeleton). Extract `native/document-cores/common/` (`savejson::Ordered` with locale-independent `<charconv>`/Dragonbox `savejson::jsNumber` + deterministic SHA-256 `idSeed` minting + C ABI exception trapping). Stand up the C++20 + N-API (`@nodetool-ai/document-cores` declaring `@nodetool-ai/document-cores-wasm` in `dependencies` and `@nodetool-ai/document-cores-<target>` in `optionalDependencies`) + WASM build/packaging/test harness, add `@nodetool-ai/document-cores` and `@nodetool-ai/document-cores-wasm` to `COMMON_EXTERNAL_PACKAGES` in `scripts/bundle-backend.mjs`, extend platform release packaging (`GLIBC <= 2.28`, N-API v8 symbol checks), keep `documents.bin` and lean `@nodetool-ai/cli`/`server-minimal` free of document cores, implement `OptimisticDocumentSession`, and update `docs/native-runtime-architecture.md`. | Migrations pass SQLite + Postgres + `initTestDb()` + `npm run test:minimal:packed` + `npm run backend:smoke`. C++20/N-API/WASM smoke harness builds and passes across targets (including non-`"C"` `LC_NUMERIC`). Existing `DOCUMENT_SAVE_CONTRACT` stays green. |
| **Phase 1** | Vertical proof (core & daemon): `nodetool_workflow_core` + `documents.live.v1` | Build Qt-free C++20 `nodetool_workflow_core` (`savejson::Ordered` + `savejson::stringify` + `NodeTypeContract` + deterministic `idSeed` minting + zero-dependency C++20 `code_inference.{h,cpp}` ECMAScript lexer and lexical-scope/return analyzer) compiled to static C++20, N-API addon, and browser WASM. Wire N-API/WASM into `WorkspaceDocumentBackend`. Add daemon `documents.{getSnapshot,getDeltasSince,applyOp,applyBatch,commitPatch,undo,redo,checkpoint,uiHint}` RPCs (including `targetSeq`/`targetMutationId` undo CAS), `Feed::m_ring` `16 MiB` delta cap, `editingInstance` preservation, `ResourceChangeBus` delta fields, `grants.cpp` kind alignment + worker-side normalized `project_id` `Scope` checks, `syncWorkflowTriggers`, and `Daemon::beginDrain` dirty-row flush. | Cross-target equivalence suite (static C++20 vs N-API vs WASM, plus `code_inference.{h,cpp}` differential corpus against `packages/node-sdk/src/code-analysis.ts`) passes with byte-identical `savejson::stringify` output, minted IDs, and hashes across canonical workflow ops. Loopback daemon and Cloud `WorkspaceDocumentBackend` conformance tests pass. |
| **Phase 2** | Vertical proof (clients & MCP): migrate `workflow` surfaces + retire `EditorMcpHost` | Extend `nodetool::documents::Documents` (`nodetool_documents_local` + Cloud `nodetool_documents_server` with in-process C++20 optimistic handle + `NODETOOL_DAEMON=0` static C++20 / fallback). Wire `packages/agents/src/capabilities/ui.ts`, unified `documents.live.*` tRPC/REST routes, Web `NodeStore.ts` (lazy-loaded WASM `DocumentHandle` + optimistic queue/reconciler, drag-preview -> atomic batch, drop `temporal` and `workflowMerge.ts`, preserve connected `node.data[prop]`), and Native `nodetool-node-editor`. Delete `CodeInference.cpp`'s `QJSEngine` + `acorn.js`, delete `EditorMcpHost`, and retire `nodetool-node-editor` MCP entry. Update `scripts/check-document-sync-boundary.mjs` and `docs/document-sync.md`. | Cross-client Web + Native (local + Cloud RTT) + MCP optimistic edit, rebase, and undo/redo E2E passes. `nodetool` MCP edits and runs workflows with zero GUI open. `npm run check:document-sync` passes. |
| **Phase 3** | Fold `script` & `storyboard` into `native/document-cores/` + optimistic Web stores | Port `ScriptAuthoring.cpp` and `StoryDrafts.cpp` into Qt-free `nodetool_script_core` and `nodetool_storyboard_core` (`savejson::Ordered` + deterministic `idSeed`) compiled to static C++20, N-API addon (for `WorkspaceDocumentBackend`), and code-split browser WASM. Keep thin Qt adapters for QML, wire into `nodetool-daemon`, optimistic Web `ScriptStore`/`StoryboardStore`, and Native `nodetool-timeline` via `nodetool::documents::Documents`. Update `scripts/check-document-sync-boundary.mjs` and `docs/document-sync.md`. | Cross-target equivalence (static C++20 vs N-API vs WASM) and `tst_document_script` / `tst_document_storyboard` suites pass against `nodetool-daemon` + `WorkspaceDocumentBackend`. `npm run check:document-sync` passes. |
| **Phase 4** | Decouple `timeline_edit_core` into `native/document-cores/` + retire `timeline-document-service` | Split `DocumentEdit.cpp` from `projectTimeline`/Fable DSP/Yoga/miniaudio/`ClipScene`, replace static `EditRegistry` with immutable `CommandRegistry`, unify schema codegen via `zod-cpp-portable-emitter.js` + `savejson::Ordered` + deterministic `idSeed` into `nodetool_timeline_core` compiled to static C++20, N-API addon (`WorkspaceDocumentBackend`), and browser WASM (`TimelineStore`). Wire into `nodetool-daemon`, `nodetool-timeline` (`Documents`), and optimistic Web `TimelineStore`. Update `requireAssetsUnreferenced`/`findSavedAssetReferences` for `document_undo_entries` (skipping self-owned `model3d`/`text-document` rows) + contiguous prefix/suffix pruning on `clearUndoReferences: true`. Delete `timeline-document-service`, `Checkpoint.h`, `SharedEndpoint.h`, `native-session.ts`, `native-document-sessions.ts`, and `documents.draft-assets.v1`. Update `scripts/check-document-sync-boundary.mjs`, `docs/document-sync.md`, and `docs/native-runtime-architecture.md`. | Expanded `op-conformance.mjs` (full `CommandCatalogue.h`) passes cross-target equivalence (static C++20 vs N-API vs WASM), and `tst_timeline_document_*` suites pass on `nodetool-daemon` + Cloud. `nodetool-daemon` links zero Qt/DSP/Yoga/miniaudio libraries. `npm run check:document-sync` passes. |
| **Phase 5** | Remaining 6 kinds (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`) | Externalize `sketch` raster layer blobs and ship content-addressed undo blob store + GC (`.nodetool/undo-blobs/<sha256>` / `project_blobs`) for `sketch`, `model3d`, and `game`. Stage A: onboard all 6 kinds onto `documents.commitPatch` with DI-registered reducers persisting daemon-applicable `'patch'`/`'snapshot_ref'` payloads (preserving lean `documents.bin`, synchronous `filebatch::PreparedBatch` for file-authoritative `text-document`/`model3d`/`game`, host-side `.sketch.ora` materialization via `documents.checkpoint`, and `application_versions` exclusion). Stage B: move pure document reducers into `native/document-cores/` (C++20 + N-API + WASM) while keeping media codecs, `.sketch.ora` zip, Blender, and Luau/Jolt outside the core and daemon. Update `scripts/check-document-sync-boundary.mjs` and `docs/document-sync.md`. | Shared `DocumentBackend` conformance suite passes for all 10 kinds on SQLite, Postgres, and loopback daemon. `npm run check:document-sync` and `check:deps` pass. |
| **Phase 6** | Final MCP consolidation & `nodetool-mcp-relay` retirement | Complete `TimelineMcpGenerate` / `AssistantCommands` / `TimelineChatHost` parity on `nodetool` MCP, wire `nodetool-timeline-render` headless frame capture, ship bundled stdio MCP launcher in standalone `.app` / Windows installs (no global `npx` dependency), migrate `nodetool-timeline` configs to `nodetool`, remove `TimelineMcpHost` and `nodetool-mcp-relay` from release packaging, and update `docs/native-runtime-architecture.md`. | Single `nodetool` MCP server passes full tool suite (including standalone `.app` stdio smoke without `npx` on `PATH`) with zero desktop app open. `npm run test:minimal:packed` and `npm run test:scripts` pass. |

## Testing Decisions

Mirror the `AssetBackend` conformance pattern (`npm test --workspace=@nodetool-ai/asset-services` and `npm run test:loopback --workspace=@nodetool-ai/asset-services`) and extend `packages/document-services/src/contract.ts`:

1. **Shared `DocumentBackend` conformance suite** (`packages/document-services/tests/document-backend-conformance.test.ts`): Runs the same contract table against three targets:
   - `WorkspaceDocumentBackend` on local SQLite (exercising both N-API addon and WASM fallback)
   - `WorkspaceDocumentBackend` on PostgreSQL (embedded/container Postgres)
   - `DaemonDocumentBackend` over live `nodetool-daemon` loopback socket
   Cases covered:
   - Monotonic `revision` increment on `applyOp`, `applyBatch`, `commitPatch`, `undo`, `redo`, and `saveLegacy`, and zero `revision` increment on `nodetool_assets` library metadata updates (`favorite`, `parent_id`, `content_hash` backfill)
   - Optimistic concurrency (`expectedRevision` mismatch returns `CONFLICT` with `currentRevision`, and `allowIndependent: true` timeline rebase succeeds only across disjoint `markers`/`clips` domains)
   - Idempotent `mutationId` replay (`replayed: true`, restoring full `baseRevision`, `delta`, `history`, and `idMap` from `outcome_json` with zero duplicate undo entry or event) and `MUTATION_ID_REUSED` rejection on payload mismatch
   - Atomic batch rollback (`applyBatch` with failing member at `failedIndex` leaves document, `revision`, `document_revision_deltas`, and undo stack unchanged)
   - Undo/redo and `getDeltasSince` contiguity: applying ops -> undo -> redo -> new op appends strictly monotonic rows in `document_revision_deltas` so `getDeltasSince` replays across undo/redo cycles without spurious `fullReloadRequired`, 500 ms `groupId` coalescing folds into one undo step, retention caps and the 16 MiB byte budget prune oldest entries cleanly, and cross-user undo defaults to `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` unless `allowCrossUserUndo: true`
   - `Feed::m_ring` `16 MiB` delta cap, `256 KiB` single-event `deltaOmitted: true` fallback, `editingInstance` preservation across shared daemon connections, `ResourceChangeBus` delta forwarding, and write-free `documents.uiHint` bypassing `Feed::m_ring` replay
2. **Cross-target C++20 / N-API / WASM equivalence, locale-safe `savejson::Ordered`, and `code_inference` parity**:
   - Feed identical randomized and edge-case op sequences (covering `cascadeChildren`, duplicate edges, single-input replacement, connected property preservation, deterministic `idSeed` minting on `paste`/`insertReroute`/`groupNodes`/`addNode`/`addEdge`, all 6 `NodeTypeContract` mutation families, missing-contract refusal, and `Code` port inference for `workflow`, plus full `CommandCatalogue.h` for `timeline` and golden vectors for `script` and `storyboard`) into all three compiled targets: static C++20 CLI (`workflow-ops`, expanded `op-conformance.mjs`), Node N-API addon (`@nodetool-ai/document-cores-<target>`), and WebAssembly (`@nodetool-ai/document-cores-wasm`). Assert byte-identical `savejson::stringify` output, `idMap` entries, `file_hash`, `content_hash`, incremental deltas, and undo/redo inverses across every target, including under a non-`"C"` `LC_NUMERIC` locale (`de_DE.UTF-8`) covering `-0.0`, subnormals, midpoint ties, `1e-6`, `1e-7`, `1e20`, `1e21`, `1e23`, and `9007199254740991`.
   - Run a differential corpus/fuzz suite comparing `native/document-cores/workflow/code_inference.{h,cpp}` against `packages/node-sdk/src/code-analysis.ts` (`acorn`), covering template literals with nested `${...}`, regex vs. division `/` disambiguation, destructuring shadowing, nested function `return` exclusion, ternary `returnShapes`, and connected outgoing handle preservation.
   - Verify WASM `DocumentHandle` boundary discipline (only compact ops and deltas cross JS/WASM per edit), C ABI exception trapping (`std::bad_alloc` returns structured error instead of `RuntimeError: unreachable`), stateless server WASM fallback disposal, client queue memory caps (`256` ops / `16 MiB`), and idempotent `dispose()` across React `StrictMode` remounts.
3. **Optimistic local apply, pipelining, rebase, and undo/redo tests (30–150+ ms simulated RTT)**:
   - Run the shared `OptimisticDocumentSession` test suite against both browser WASM `DocumentHandle` and native C++20 `DocumentHandle`:
     - Pipelined `paste`/`insertReroute`/`groupNodes` followed immediately by `pending` ops referencing the minted IDs converge identically across `409 CONFLICT` rebase and `mutationId` rotation because `idSeed` stays immutable.
     - Burst discrete edits apply locally in 0 ms, maintain at most one in-flight RPC, coalesce matching `groupId` bursts without collapsing distinct ungrouped user edits into one `applyBatch`, produce zero `409 CONFLICT` storms, and converge byte-identically to the server `confirmedRevision`.
     - Early WebSocket self-echo arriving before HTTP RPC resolution (`settledByFeed = true`) followed by a remote delta never double-applies `inFlight`. `outcome.deltaOmitted: true` promotes the local post-`inFlight` root cleanly, and live WS events arriving during async `getDeltasSince`/`getSnapshot` catch-up buffer and replay strictly for `revision > catchUpRevision`.
     - Concurrent remote deltas and injected `409 CONFLICT` responses advance `confirmedDoc`, deterministically replay non-conflicting queued local mutations, and cleanly roll back only genuinely conflicting ops (and any queued `undo` bound to a dropped `inFlight` mutation).
     - Rapid `Cmd+Z` / `Cmd+Shift+Z` bursts cancel unsent pending edits (including split `groupId` bursts spanning `inFlight` + `pending[0]`), cancel unsent `pending` `undo` entries on `Cmd+Shift+Z` with 0 RPCs, preview live MCP agent/remote edits via computed `inverseDelta`, fall back cleanly on empty pre-open mirrors, and roll back cleanly on `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` or `undo_target_changed`.
4. **Cross-client live sync, Cloud native parity, and drag-batch E2E**:
   - Simultaneous subscribers (Web UI + `nodetool-node-editor` via `nodetool::documents::Documents` in both local daemon and Cloud `ServerSession` modes + MCP agent) editing one workflow: verify drag moves emit one atomic `moveNodes` revision, agent `ui_apply_graph_patch` appears in all subscribers and undoes from any subscriber in one Cmd+Z, and `nodetool_documents_local` + `NODETOOL_DAEMON=0` paths remain green.
5. **R8 multi-tenant isolation, security pipeline, and capability-gating tests**:
   - Verify `resolveDocumentBackend` never selects `DaemonDocumentBackend` on Postgres, Supabase, OIDC, `enforceAuth`, `NODETOOL_DAEMON=0`, or `userId !== "1"`.
   - Verify `WorkflowCollaborator` editor access works on Cloud workflows while non-collaborators are refused (`403`/`404`), `checkSaveAttach` rejects unauthorized third-party asset IDs on `applyOp`/`undo`/`redo`, `publishSave` updates `nodetool_document_ref_sets`, `lockAccessEpochs` serializes concurrent share revocation, and workflow trigger edits synchronize `trigger_registrations` on both daemon and `WorkspaceDocumentBackend`.
   - Verify mini-app manifest sessions without `DocumentsWrite` (using canonical `"image_document"` and alias `"sketch"`, plus `"game"`, `"model3d"`, `"text-document"`) are refused with `GrantDenied`, and worker-side `Scope` checks enforce normalized `project_id` on all ID-only `documents.*` RPCs.
6. **Storage-authority crash recovery, undo-blob retention, and asset-reference protection tests**:
   - **Column-backed JSON kinds**: Using `NODETOOL_DAEMON_TEST_HOOKS` (`crashAfterCommit`), kill `nodetool-daemon` right after SQLite commit (with `file_hash = NULL`) and before the 500 ms debounced flush, then verify restart recovers exact revision + undo stack and repairs the project-folder file under `FolderLock`. Verify `Daemon::beginDrain` flushes pending dirty JSON rows before exit.
   - **File-authoritative kinds (`text-document`, `model3d`, `game`) and host-materialized `sketch`:** Verify immediate read-your-writes consistency right after `commitPatch` for `text-document`, `model3d`, and `game` (zero stale-disk window), atomic `filebatch::PreparedBatch` recovery on crash, `model3d`/`sketch` undo restoring prior bytes/layer refs from `.nodetool/undo-blobs/<sha256>` / `project_blobs` with GC sweeping unreferenced blobs on prune, and host-side `.sketch.ora` materialization reconciling `image_documents` rows with `file_hash IS NULL` without linking `libvips` or zip codecs into `nodetool-daemon`.
   - **Asset-delete guard without deadlock**: Verify `assets.delete` returns hard `409 AssetInUseError` when referenced by any live document or version snapshot, skips self-owned `document_undo_entries` rows (`kind IN ('model3d', 'text-document') AND document_id IN (deletedAssetIds)`) so deleting an unreferenced edited `model3d` or `text-document` asset succeeds directly and cascades delete to its own undo and delta rows without a false `409 undo_history_only`, returns structured `409` (`reason: "undo_history_only"`) when referenced solely in another document's `document_undo_entries`, and succeeds with `clearUndoReferences: true` by running contiguous range pruning (`DELETE` of `state = 'applied' AND seq <= maxReferencingAppliedSeq` and `state = 'undone' AND seq >= minReferencingUndoneSeq` per affected document), preserving strictly newer `'applied'` and strictly earlier `'undone'` entries, releasing pruned undo blobs for GC, and keeping `Cmd+Z` / `Cmd+Shift+Z` linear with zero holes, silent edit drops, or broken `asset://<id>` restores.

## Out of Scope

- **CRDTs or real-time character-level operational transformation (Yjs / Automerge).** Live concurrency stays linear with monotonic integer revisions, optimistic local apply with deterministic queued-op rebase, optimistic CAS, and explicit bounded server rebase (`allowIndependent` for disjoint timeline domains).
- **Pulling media codecs, archive packers, renderers, or game runtimes into `native/document-cores/` or `nodetool-daemon`.** Image/PDF/video decoding, `.sketch.ora` zip packaging, Blender headless rendering, and the Luau/Jolt `native/game` worker stay strictly outside the pure document cores (same separation as `withAssetMediaHooks`).
- **Multi-user concurrent `nodetool-daemon` hosting.** `nodetool-daemon` remains strictly single-user local (`userId === "1"`, rule R8). Multi-user cloud workloads always run on `WorkspaceDocumentBackend` + PostgreSQL.
- **Timeline video/audio rendering architecture.** `nodetool-timeline-render` stays on its separate gated rollout track ([Native Runtime & Asset Service Architecture](../native-runtime-architecture.md)), referenced here only as a Phase 6 prerequisite for headless frame capture on `nodetool` MCP.
- **Removing local `--file` offline scratch mode or `NODETOOL_DAEMON=0` fallback from native Qt apps.** Opening an unregistered local JSON file without a daemon or running under `NODETOOL_DAEMON=0` continues to work cleanly through `nodetool::documents::Documents`.

## Resolved Design Questions (`Q1`–`Q7`)

- **Q1 — Single Qt-free C++20 document core (Native + N-API + WASM) vs. dual C++/TS reducers or a Qt worker.**
  - *Decision*: Build one Qt-free C++20 document core under `native/document-cores/` (`savejson::Ordered` + `immer`) compiled to three targets: static C++20 libraries (linked by `nodetool-daemon` and native Qt apps), a native N-API addon (`@nodetool-ai/document-cores-<target>`, with WASM fallback) loaded by `WorkspaceDocumentBackend` on Cloud/PostgreSQL/`NODETOOL_DAEMON=0`, and a per-kind code-split browser WASM module (`@nodetool-ai/document-cores-wasm`). `nodetool-daemon` stays 100% Qt-free, DSP-free, Yoga-free, and miniaudio-free (`GLIBC <= 2.28`, `linux-arm64`), and no dual TypeScript reducers need to be written or kept in parity. For `timeline`, split `projectTimeline` scene/audio code out of `DocumentEdit.cpp`, replace static mutable `EditRegistry` singletons with an immutable `CommandRegistry` (`native/AGENTS.md` Rule 14), and unify Qt-free schema codegen via `zod-cpp-portable-emitter.js`.

- **Q2 — Migration path for the remaining six kinds (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`).**
  - *Decision*: Onboard all six onto `documents.commitPatch` first (Stage A) with per-kind reducers registered via dependency injection in `@nodetool-ai/websocket` and `cli-*` so `@nodetool-ai/document-services` (`documents.bin`) stays lean and passes `check-workspace-deps.mjs`. Stage A callers always persist daemon-applicable `'patch'` or `'snapshot_ref'` payloads so `nodetool-daemon` executes `documents.undo` and `documents.redo` natively in C++ for all 10 kinds from Day 1. Then extract each kind's pure document reducers into `native/document-cores/` (Stage B) while keeping media codecs, `.sketch.ora` zip packing (owned by the host materializer decorator), Blender headless rendering, and the Luau/Jolt `native/game` worker outside both the cores and `nodetool-daemon`.

- **Q3 — Project-folder file sync cadence under live op commits.**
  - *Decision*: Split strictly by storage authority rather than applying a universal 500 ms debounce. File-authoritative kinds (`text-document`, `model3d`, and `game`) commit bytes synchronously via `filebatch::PreparedBatch` under `savefiles::FolderLock` on every commit (coalescing rapid typing on the client). Column-backed JSON kinds (`workflow`, `timeline`, `script`, `storyboard`, `application`, `jsscript`) commit SQLite synchronously with `file_hash = NULL`, debounce project-folder writes by 500 ms, and flush synchronously on `documents.checkpoint`, `Daemon::beginDrain`, and startup dirty-row repair. `sketch` (`image_documents`) commits JSON metadata + `ntlayer:<sha256>` blob refs synchronously with `file_hash = NULL`, while the host OpenRaster materializer packs `.sketch.ora` outside `nodetool-daemon` on 500 ms debounce, `documents.checkpoint`, and startup dirty-row reconciliation.

- **Q4 — Undo scope for multi-user cloud documents.**
  - *Decision*: Use a shared linear undo stack for O1 with `actor_user_id TEXT NOT NULL` stored on every `document_undo_entries` row from Day 1, and default `allowCrossUserUndo` to `false` on `WorkspaceDocumentBackend.undo`. Attempting to undo another collaborator's top entry without explicit confirmation returns `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` (`409 CONFLICT`), leaving room for selective per-actor undo later.

- **Q5 — `NodeMetadata` availability and `nodetool.code.Code` port inference inside `nodetool-daemon` and `nodetool_workflow_core`.**
  - *Decision*: Require a caller-supplied `NodeTypeContract` map covering all six graph-mutating metadata families (`collectsEdges`, `exposeConnectedInput`, `declareDynamicInput`, `addNode`/`insertReroute` defaults, dynamic port type rules/collisions, and subgraph/Code port sync) without shipping a stale static catalog inside `nodetool-daemon` or the WASM/N-API cores. Refuse metadata-dependent ops deterministically with `missing_node_type_contract` when omitted, and run a zero-dependency Qt-free/QuickJS-free C++20 ECMAScript lexer and lexical-scope/return analyzer (`native/document-cores/workflow/code_inference.{h,cpp}`) inside `nodetool_workflow_core` (differential-tested against `packages/node-sdk/src/code-analysis.ts`), preserving connected outgoing handles while replacing disconnected `dynamic_outputs`.

- **Q6 — Handling ephemeral GUI-only commands (`ui_focus_nodes`, `ui_timeline_seek`, `ui_switch_tab`) after retiring `nodetool-mcp-relay`.**
  - *Decision*: Add a write-free `documents.uiHint` RPC that fans out advisory `ui_hint` events to live `changes.subscribe` and `ResourceChangeBus` subscribers without writing SQLite or buffering in `Feed::m_ring` (so reconnecting clients never replay old viewport jumps). Retire inbound GUI MCP servers (`EditorMcpHost`, `TimelineMcpHost`) and keep `TimelineMcpUiServer` strictly behind `NT_UI_CONTROL=1` for automated QA runners.

- **Q7 — Client responsiveness over Cloud RTT (30–150+ ms) and rapid edit bursts.**
  - *Decision*: Run the same C++20 `DocumentHandle` locally inside the browser Web UI (via lazy-loaded `@nodetool-ai/document-cores-wasm`) and inside native Qt apps (statically linked in-process for Cloud `ServerSession`). Apply edits and undo/redo locally in 0 ms on top of `confirmedDoc`, pipeline confirmations through a single in-flight RPC plus coalesced pending queue (`expectedRevision` CAS, zero out-of-order hazards), and deterministically rebase queued local mutations on incoming remote deltas or `409 CONFLICT` snapshots.

## Related

- [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md) -- Current native runtime topology, two-layer document sessions, unified `AssetBackend`, and packaging
