# Unified Headless Document State (O1) — Specification

Related architecture: [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md).

## Problem Statement

Live document state in NodeTool is split across private GUI memory, an optional 3-kind C++ sidecar, and whole-document database saves. That split creates four failure modes for creators, developers, and external agents:

1. **Private GUI drafts and isolated undo stacks.** Each editor holds its own unsaved state and undo history: `web/src/stores/NodeStore.ts` uses `temporal` (limit 1000), `native/node-editor/src/document/WorkflowDocument.cpp` uses `QUndoStack`, `web/src/stores/documentHistory.ts` holds per-tab stacks for `script`, `storyboard`, and `jsscript`, `web/src/components/sketch/state/slices/historySlice.ts` holds 30 raster delta frames, `web/src/components/workspace/TextDocumentEditor.tsx` relies on Monaco's tab-local buffer, and `native/timeline/src/model/TimelineModel.cpp` uses a local `QUndoStack` whenever `timeline-document-service` is not attached. Edits made by an agent, CLI command, or second window cannot be undone from the active editor, trigger three-way merge conflicts (`web/src/stores/workflowMerge.ts`, `native/node-editor/src/document/WorkflowMerge.cpp`), or vanish on crash or tab reload.
2. **A 3-of-10 live-session sidecar with separate persistence.** `timeline-document-service` (`native/timeline/src/documentservice/`) handles only `timeline`, `script`, and `storyboard` (and only `moveShot` for storyboards). It runs a separate TCP JSON protocol (protocol v2), writes separate 128 MiB checkpoint files (`Checkpoint.h`) outside SQLite, and forces `nodetool-daemon` to carry connection-scoped `DraftAssetReferences` (`documents.draft-assets.v1`) so asset deletion does not break unpersisted drafts held outside the database.
3. **Three separate MCP servers and GUI-bound editing.** `packages/websocket/src/mcp-client-config.ts` and `packages/cli-mcp/src/commands/timeline-relay.ts` register three entries per agent client: `nodetool`, `nodetool-timeline` (`nodetool-mcp-relay --app timeline` -> `TimelineMcpHost`), and `nodetool-node-editor` (`nodetool-mcp-relay --app node-editor` -> `EditorMcpHost`). Tool calls against `nodetool-node-editor` and `nodetool-timeline` fail or degrade whenever the corresponding Qt window is closed, and `EditorMcpHost` has to open `QUndoStack::beginMacro` on the UI thread to group agent edits.
4. **Duplicated reducers across TypeScript and C++.** Workflow graph mutations exist in three separate implementations (`packages/node-sdk/src/workflow-document-tools.ts`, `web/src/stores/NodeStore.ts`, and `native/node-editor/src/document/WorkflowDocument.cpp`), while timeline, script, and storyboard reducers are duplicated between `web/src/stores/` and `native/`. (`packages/mutator` is a TypeScript mutation-testing runner, not a workflow reducer.)

## Solution

Move all live document state, monotonic integer revisions, atomic operation batches, shared undo/redo history, and incremental change deltas into one headless data layer: `nodetool-daemon` on local single-user hosts and `@nodetool-ai/document-services` (`WorkspaceDocumentBackend`) on cloud, PostgreSQL, multi-tenant, or `NODETOOL_DAEMON=0` deployments. This mirrors the `AssetBackend` O1 architecture in [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md).

Under this model:

- **One live state owner per deployment.** Every accepted edit, batch, undo, or redo commits synchronously to the database (SQLite via `nodetool-daemon`, or PostgreSQL/SQLite via `WorkspaceDocumentBackend`), increments a monotonic integer `revision`, updates the undo stack (`document_undo_entries`), appends a revision transition to `document_revision_deltas`, runs the full save authorization and side-effect pipeline, and broadcasts an incremental `ChangeEvent` delta to subscribed clients.
- **Storage-authority persistence rules.** File-authoritative kinds (`text-document`, `model3d`, `game`, and `.sketch.ora` binary package writes) stage and publish bytes synchronously via `filebatch::PreparedBatch` under `savefiles::FolderLock` on every commit. Column-backed JSON kinds (`workflow`, `timeline`, `script`, `storyboard`, `application`, `jsscript`, plus `sketch` JSON metadata) commit SQLite synchronously with `file_hash = NULL` as the dirty marker, debounce project-folder sync by 500 ms, and flush synchronously on `documents.checkpoint`, `Daemon::beginDrain`, and startup recovery.
- **Thin reactive GUIs across local and cloud modes.** Web UI stores and native Qt apps (routed through `nodetool::documents::Documents` for local daemon, Cloud `ServerSession`, and `NODETOOL_DAEMON=0`) keep only ephemeral view state (viewport pan/zoom, selection, drag previews, playhead position) in memory. Pointer-up or confirmed gestures submit one atomic operation or batch and apply confirmed deltas from the change feed.
- **No separate draft daemon.** `timeline`, `script`, and `storyboard` command engines fold into Qt-free C++20 libraries linked by `nodetool-daemon` alongside pure TypeScript backend reducers in `packages/` for Cloud parity, retiring `timeline-document-service`, `Checkpoint.h`, `SharedEndpoint.h`, and `documents.draft-assets.v1`.
- **One headless MCP server.** All document authoring, undo/redo, workflow runs, asset operations, timeline generation tools, and headless timeline frame rendering move onto the single `nodetool` MCP server (with a bundled stdio launcher in standalone desktop `.app` installs), allowing `nodetool-node-editor`, `nodetool-timeline`, and `nodetool-mcp-relay` to retire.

```mermaid
flowchart LR
  subgraph Clients["Thin Reactive Clients"]
    Web["Web UI (React / Zustand)"]
    NativeNE["nodetool-node-editor (Qt)\nvia nodetool::documents::Documents"]
    NativeTL["nodetool-timeline (Qt)\nvia nodetool::documents::Documents"]
    CLI["CLI (nodetool)"]
    MCP["Single Headless MCP (nodetool)"]
  end

  subgraph Server["Node Server (@nodetool-ai/websocket)"]
    Routes["REST / tRPC / WS / /mcp"]
    DocRes["DocumentBackend Resolver\n(R8 single-user vs multi-tenant)"]
  end

  subgraph LocalDaemon["Local Single-User (nodetool-daemon, Qt-free C++20)"]
    LiveRPC["documents.live.v1\n(applyOp / applyBatch / commitPatch / undo / redo / checkpoint / uiHint)"]
    CoreLibs["Qt-free C++20 Op Cores\n(workflow, script, storyboard, timeline + savejson::Ordered)"]
    Feed["Feed (changes.subscribe + 16 MiB delta cap + uiHint bypass)"]
    SQLite["SQLite (rows + document_undo_entries + document_revision_deltas + document_mutations)"]
    Folder["Project Folder\n(sync PreparedBatch for file-auth kinds;\n500ms debounced + file_hash=NULL for JSON kinds)"]
  end

  subgraph CloudBackend["Cloud / Postgres / Multi-Tenant / NODETOOL_DAEMON=0"]
    WsDoc["WorkspaceDocumentBackend\n(@nodetool-ai/document-services + injected TS reducers)"]
    CloudDB["PostgreSQL / SQLite"]
    ObjStore["Workspace Storage + project_blobs + ResourceChangeBus"]
  end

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

  LiveRPC --> CoreLibs
  LiveRPC --> SQLite
  LiveRPC --> Feed
  LiveRPC --> Folder

  WsDoc --> CloudDB
  WsDoc --> ObjStore
```

## User Stories

1. **Cross-client live workflow editing.** As a creator with the same workflow open in both the Web UI and `nodetool-node-editor`, when I move nodes in one drag or add a node from an MCP agent, every open window updates within one event round-trip without reloading the whole graph, losing viewport pan/zoom, or showing a merge conflict banner.
2. **Shared undo and redo across GUI and agents.** As a creator, when an MCP agent or CLI command applies a multi-step edit (`ui_apply_graph_patch` or a timeline batch), pressing Cmd+Z in either the Web UI or a native Qt app undoes the entire agent batch in one step, and Cmd+Shift+Z redoes it.
3. **Zero-loss crash recovery.** As a creator, if a native Qt app, browser tab, or `nodetool-daemon` crashes immediately after an edit is acknowledged, reopening the document restores the exact revision and full undo/redo stack from SQLite (and atomic `PreparedBatch` files for file-authoritative kinds) without needing a separate checkpoint file.
4. **Headless MCP without open GUI windows.** As a developer using Claude Code, Codex, OpenCode, or Antigravity, I configure one `nodetool` MCP server and can inspect, edit, undo, and run all ten document kinds even when no desktop app window is running.
5. **Optimistic concurrency and idempotent retries.** As an API or GUI client, when I submit an edit with a stale `expectedRevision`, the backend refuses it with `CONFLICT` and the current `revision` (unless `allowIndependent: true` permits a proven-disjoint rebase on timelines). Retrying a committed `mutationId` with identical arguments returns the full replayed `DocumentMutationOutcome` (`replayed: true`, `baseRevision`, `revision`, `delta`, `history`, `idMap`) without duplicating the edit or undo entry. Reusing a `mutationId` with different arguments returns `MUTATION_ID_REUSED`.
6. **Cloud and multi-tenant parity.** As a NodeTool Cloud developer or creator on PostgreSQL (using either Web UI or native Qt apps over `ServerSession`), every live document RPC, undo/redo step, asset-attach check (`checkSaveAttach`/`publishSave`), access-epoch lock, workflow trigger sync, and incremental delta works through `WorkspaceDocumentBackend` with strict `(userId, projectId)`, `WorkflowCollaborator`, and `DocumentCollaborator` isolation (rule R8) and zero daemon dependency.

## Document-Kind & Qt-Coupling Audit Matrix

NodeTool manages **ten document kinds**: **eight dedicated document-table kinds** (`workflow`, `timeline`, `storyboard`, `script`, `sketch`, `application`, `jsscript`, `game`) plus **two asset-backed document kinds** (`model3d` and `text-document` stored on `nodetool_assets`). Every file path, table name, and Qt dependency below was verified directly in the repository.

| Kind | Storage Authority & DB Tables | Current `revision` Col | Current Persistence Path | Current Undo Owner | Current Mutation Engine (Files / Lang) | Exact Qt / C++ Coupling | Target Migration Strategy |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `workflow` | Column-backed JSON (`nodetool_workflows`, `nodetool_workflow_versions`) | Missing (`updated_at` + `schema_version`) | `document-services/save.ts`, `rows.write`, `WorkflowStore.cpp` (2s debounce) | Web: `NodeStore.ts` (`temporal`, 1000). Native: `WorkflowDocument.cpp` (`QUndoStack`). Agent: none. | TS: `packages/node-sdk/src/workflow-document-tools.ts`, `web/src/stores/NodeStore.ts`. C++: `native/node-editor/src/document/WorkflowDocument.cpp`. | `WorkflowDocument.{h,cpp}` and generated `NodeEditorSchema.h` use `QObject`, `QUndoStack`, `QString`, `QJson*`, `QHash`, `QSet`, `QPointF`, `QUuid`, `immer`. | **Phase 1–2 (first kind).** Build Qt-free C++20 `nodetool_workflow_core` (`savejson::Ordered`) + TS parity engine. Route `nodetool-node-editor` via `nodetool::documents::Documents` (daemon + Cloud + `NODETOOL_DAEMON=0`). Migrate Web `NodeStore` and MCP `ui_*` tools. Retire `EditorMcpHost`. |
| `timeline` | Column-backed JSON (`timeline_sequences`, `timeline_sequence_versions`) | Present (`revision INT DEFAULT 0`) | `save.ts` + optional `timeline-document-service` (`Checkpoint.h`) | `timeline-document-service` (`Session.h`, 64 entries) when attached, else `TimelineModel` (`QUndoStack`) and `TimelineStore.ts` (`temporal`). | C++: `timeline_edit_core` + `Registrars.cmake` (`CommandCatalogue.h`). TS: `web/src/stores/timeline/TimelineStore.ts` (no pure backend TS reducer yet). | `Registrars.cmake` (`timeline_document_service_objs`) currently pulls `timeline_core`, 6 Fable DSP `.cpp` files, static mutable `EditRegistry` singletons, and `nodetool_timeline_scene` (`AUTOMOC`/`QObject` `TimelineSource.h`, `nodetool_audio_io`/miniaudio, `yogacore`/Yoga, 3D glTF/meshopt via `DocumentEdit.cpp` `projectTimeline`). `main.cpp`/`Checkpoint.h` add `Qt6::Network`/`QCoreApplication`/`QLockFile`/`QSaveFile`. | **Phase 4.** Decouple `DocumentEdit.cpp` from `projectTimeline`/DSP/scene eval, replace static `EditRegistry` with an immutable passed registry, unify Qt-free schema codegen via `zod-cpp-portable-emitter.js` + `savejson::Ordered` into `nodetool_timeline_core`, and ship a pure TS backend reducer in `packages/` for Cloud parity. Fold into `nodetool-daemon` and retire `timeline-document-service` + `documents.draft-assets.v1`. |
| `script` | Column-backed JSON (`scripts`, no draft version table) | Missing | `save.ts` + optional `timeline-document-service --script` | `timeline-document-service` (optional), Web `ScriptStore.ts` (`documentHistory.ts`, limit 100, 500ms coalesce). | C++: `native/script/src/ScriptAuthoring.cpp`. TS: `web/src/stores/script/ScriptStore.ts` (no pure backend TS reducer yet). | `nodetool_script_authoring` links `Qt6::Core` only (`QJsonObject`, `QJsonArray`, `QString`, `QUuid`, `QUrl`, `QRegularExpression`). | **Phase 3.** Port `ScriptAuthoring.cpp` ops to Qt-free `nodetool_script_core` (`savejson::Ordered`) + pure TS backend reducer in `packages/` for Cloud. Keep thin Qt wrapper for `NodeTool.Script` QML. Fold into `nodetool-daemon`. |
| `storyboard` | Column-backed JSON (`storyboards`, no draft version table) | Present (`revision INT DEFAULT 0`) | `save.ts` + optional `timeline-document-service --storyboard` | `timeline-document-service` (`moveShot` only), Web `StoryboardStore.ts` (`documentHistory.ts`, limit 100), Native `StoryWorkspace.cpp`. | C++: `native/storyboard/src/StoryDrafts.cpp`. TS: `web/src/stores/storyboard/StoryboardStore.ts` (no pure backend TS reducer yet). | `StoryDrafts.{h,cpp}` uses `Qt6::Core` value types only (`QJsonObject`, `QJsonValue`, `QString`, `QHash`, `QSet`). | **Phase 3.** Port all `StoryDrafts.cpp` ops to Qt-free `nodetool_storyboard_core` (`savejson::Ordered`) + pure TS backend reducer in `packages/` for Cloud. Keep thin Qt wrapper for `StoryWorkspace`. Fold into `nodetool-daemon`. |
| `sketch` (`image_document` canonical wire kind) | Column-backed JSON metadata + file-authoritative `.sketch.ora` (`image_documents`, `image_document_versions`) | Present (`revision INT DEFAULT 0`) | `save.ts`, `.sketch.ora` zip sync | Web `web/src/components/sketch/state/slices/historySlice.ts` (inline base64/`ntlayer:` delta layer snapshots, `MAX_HISTORY_SIZE = 30`). | TS: `packages/image-editor/src/`, `web/src/components/sketch/state/`, `packages/agents/src/capabilities/sketches.ts`. | None (pure TS/Web). | **Phase 5.** Externalize raster layer blobs out of inline base64 into content-addressed `project_blobs` / `.nodetool/undo-blobs/<sha256>` (`ntlayer:` refs) first, write `.sketch.ora` synchronously via `filebatch::PreparedBatch`, and route metadata + layer diffs through `documents.commitPatch`. |
| `application` | Column-backed JSON (`applications`. `application_versions` is strictly immutable published releases, never draft checkpoints) | Missing | `save.ts`, `Apps/<name>.app.json` | Web `ApplicationAppBuilder.tsx` (Puck internal history, not shared with `AppDocMeta`). | TS: `packages/app-runtime/src/doc-ops.ts` (operations, resources, variables) + Puck UI tree mutations. | None (pure TS/Web). | **Phase 5.** Uniform `documents.commitPatch` path unifying Puck UI tree and `AppDocMeta` into one revision and `document_undo_entries` stack. Never write draft autosaves/checkpoints into `application_versions`. |
| `jsscript` | Column-backed JSON (`js_scripts`, `js_script_versions`) | Missing | `save.ts`, `JsScripts/<name>.jsscript.json` | Web `JsScriptStore.ts` (`documentHistory.ts`, limit 100) + Monaco local undo. | TS: `web/src/stores/jsScript/JsScriptStore.ts`, `packages/protocol/src/api-schemas/js-scripts.ts`. | None (pure TS/Web). | **Phase 5.** Uniform `documents.commitPatch` path with 500ms `groupId` coalescing for code typing. |
| `game` | File-authoritative (`source_root/draft.json` + `games`, `game_draft_changes`) | Missing (`draft_updated_at`, `draft_version_id`) | Workspace files under `source_root/` + `games` / `game_draft_changes` rows | Web `GameDraftStore.ts` (`GameCommand` with `ops` + `inverseOps`) backed by `game_draft_changes` (`before_digest`). | TS: `packages/game-runtime/src/document-ops.ts` (2D), `document-ops3d.ts` (3D). C++ runtime in `native/game/` (separate worker). | None in daemon (`native/game` is independent C++/Luau/Jolt worker). | **Phase 5.** Add integer `revision` to `games`, write draft files synchronously via `filebatch::PreparedBatch`, unify `game_draft_changes` into `document_undo_entries` (`payload_format = 'patch'` / `'snapshot_ref'`), emit `ChangeEvent` deltas. |
| `model3d` | File-authoritative asset-backed (`nodetool_assets`, `.glb`/`.gltf`, no draft version table) | Missing | Asset bytes in project folder (`.glb`/`.gltf`) via `AssetBackend` (`replaceBytes` overwrites in place) | Web `Model3DEditor.tsx` (local React/Three.js state, no shared undo). | TS: `packages/model3d/src/operations.ts` shared by `Model3DEditor.tsx` and `packages/agents/src/capabilities/model3d.ts`. | None (pure TS/Web + Blender headless render). | **Phase 5.** Add `revision` to `nodetool_assets` (bumped only on byte-changing edits), write `.glb` synchronously via `filebatch::PreparedBatch`, preserve prior `.glb` bytes in content-addressed `.nodetool/undo-blobs/<sha256>` / `project_blobs` referenced by `document_undo_entries`. |
| `text-document` | File-authoritative asset-backed (`nodetool_assets`, `.md`/`.txt`/`.csv`, `text_document_versions`) | Missing | `AssetBackend` + `daemon-text-documents.ts` (`rows.write` + staged file) | Web `TextDocumentEditor.tsx` (`useMonacoHistory`, tab-local). | TS: `TextDocumentEditor.tsx`, `packages/asset-services/src/text-documents.ts`. | None (pure TS/Web). | **Phase 5.** Client-coalesced range/line patches committed synchronously via `filebatch::PreparedBatch` + `documents.commitPatch` with compact unified-diff inverses in `document_undo_entries` and `text_document_versions` checkpoints. |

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
  payload_format TEXT NOT NULL,             -- 'delta' | 'patch' | 'ops' | 'snapshot_ref'
  forward_payload TEXT NOT NULL,            -- JSON: forward delta, RFC 6902/merge patch, canonical ops, or content-addressed blob ref
  inverse_payload TEXT NOT NULL,            -- JSON: inverse delta, inverse patch, inverse ops, or content-addressed blob ref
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
- **Undo**: Select the `'applied'` row with maximum `seq`. On `WorkspaceDocumentBackend`, if `row.actor_user_id !== callerUserId` and `allowCrossUserUndo !== true` (default `false`), refuse with `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` (`409 CONFLICT`). Apply `inverse_payload` to the current document, increment document `revision` to `prevRev + 1`, flip the undo row's `state` to `'undone'` (without deleting it), append a **new** row `(base_revision = prevRev, revision = prevRev + 1, transition_type = 'undo')` to `document_revision_deltas`, and broadcast the resulting delta.
- **Redo**: Select the `'undone'` row with minimum `seq`. Apply `forward_payload` to the current document, increment document `revision` to `prevRev + 1`, flip the undo row's `state` to `'applied'`, append a **new** row `(base_revision = prevRev, revision = prevRev + 1, transition_type = 'redo')` to `document_revision_deltas`, and broadcast the resulting delta.
- **`getDeltasSince(fromRevision)`**: Queries `document_revision_deltas` for `revision > fromRevision ORDER BY revision ASC`. Because undo and redo each append a new strictly monotonic `revision` row rather than rewriting history, any sequence of edits, undos, and redos stays contiguous. If the earliest returned row has `base_revision !== fromRevision` or any row has `delta_omitted = 1`, return `{ fullReloadRequired: true }`.
- **Retention bounds and asset-delete pruning**: Prune oldest `'applied'` rows in `document_undo_entries` exceeding either the per-kind entry cap (`100` default, `30` for `sketch`) or the per-document undo byte budget (`16 MiB`), retaining at least the newest 1 entry. When `assets.delete` runs with `clearUndoReferences: true` (D3 §3), keep the linear stack contiguous with zero holes by deleting the unreachable `'applied'` prefix (`state = 'applied' AND seq <= maxReferencingAppliedSeq`) and unreachable `'undone'` suffix (`state = 'undone' AND seq >= minReferencingUndoneSeq`) for each affected document, preserving strictly newer `'applied'` and strictly earlier `'undone'` entries while releasing pruned undo blobs immediately for GC. Prune `document_revision_deltas` to the newest 64 revisions per `(kind, document_id)`. Deleting a document (including an asset-backed `model3d` or `text-document` asset) cascades deletes to both `document_undo_entries` and `document_revision_deltas` in the same transaction (added to `descriptors.json` `cascadeDelete` and Drizzle delete helpers) and schedules unreferenced undo-blob cleanup.

#### 3. Full `document_mutations` replay metadata and version snapshot tables

- **`document_mutations` extension**: Add `result_revision INTEGER NOT NULL DEFAULT 0`, `request_hash TEXT` (SHA-256 hex of canonical request fields excluding transport metadata), and `outcome_json TEXT` to `document_mutations` (SQLite + PostgreSQL + `descriptors.json`), keyed by `(kind, document_id, mutation_id)` and pruned to 128 rows per document. `outcome_json` stores the full replay envelope (`baseRevision`, `rebasedFrom`, `idMap`, `history`, and either `delta` when `<= 64 KiB` or `deltaOmitted: true`). On retry:
  - Same `mutation_id` + matching `request_hash` -> return the full `DocumentMutationOutcome` with `replayed: true` (preserving `baseRevision`, `revision`, `updatedAt`, `delta`, `history`, and generated `idMap` entries for `groupNodes`, `insertReroute`, or `paste`) without mutating state or emitting a duplicate event.
  - Same `mutation_id` + differing `request_hash` -> refuse with `MUTATION_ID_REUSED` (HTTP `409` / wire `conflict`).
- **Draft version snapshot tables vs. immutable published releases**:
  - Draft milestone/autosave/checkpoint version tables are strictly the five tables that support draft snapshots: `nodetool_workflow_versions`, `timeline_sequence_versions`, `image_document_versions`, `js_script_versions`, and `text_document_versions`. Restoring an older version still inserts a pre-restore version row and pushes one reversible entry onto `document_undo_entries` so an accidental restore can be undone with Cmd+Z.
  - **`application_versions` is excluded from live undo and draft checkpoints.** `application_versions` stores immutable published mini-app releases (`capabilities TEXT NOT NULL`, `released INTEGER NOT NULL`, pinned `workflow_graphs`, no `save_type` or `name` column) written exclusively by `publishApplication`. Live undo and checkpoints for `application` route through `document_undo_entries` and synchronous project-folder flush on `documents.checkpoint` — never inserting draft checkpoints or autosaves into `application_versions`.
  - For kinds without a draft version table (`script`, `storyboard`, `application`, `game`, `model3d`), `documents.checkpoint` flushes project-folder files synchronously and returns the committed `revision` without writing a version-table row.

---

### D2 — `DocumentBackend`, Persistence Authority & Wire Protocol (`documents.live.v1`)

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

export interface ApplyDocumentOpRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly op: DocumentOperation;
  readonly expectedRevision: number;
  readonly mutationId: string;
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
  readonly label?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly scope?: ProjectScope;
}

export interface DocumentUndoRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly allowCrossUserUndo?: boolean; // defaults to false on multi-user Cloud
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
   - Executes the pure TypeScript reducer (or injected per-kind patch reducer for D5 kinds), updates `document_undo_entries`, `document_revision_deltas`, and `document_mutations`, syncs `Workspace` files per the storage-authority rule below, invokes `host.workflowSaved` when `kind === "workflow"` so Node `TriggerService` stays synchronized, and publishes delta events onto `ResourceChangeBus`.
3. **Native Qt client routing (`nodetool::documents::Documents`)**: Native Qt editors (`nodetool-node-editor`, `nodetool-timeline`) do not call `nodetool_daemon_client` directly from UI models. They call extended live-op methods on `nodetool::documents::Documents` (`native/documents/`), which dispatches cleanly across all three native modes:
   - **Local daemon mode (`nodetool_documents_local`)**: `nodetool-daemon` `documents.live.v1` + `changes.subscribe`.
   - **Cloud / remote mode (`nodetool_documents_server` over `ServerSession`)**: server REST/tRPC `documents.live.*` + WebSocket `ResourceChangeBus` delta stream.
   - **`NODETOOL_DAEMON=0` local mode (`nodetool_documents_local`)**: invokes `documents.bin` (`WorkspaceDocumentBackend`) over local SQLite, or falls back to local `QUndoStack` + `saveLegacy` when the backing `Documents` implementation does not advertise live-op capability.

#### 2. Persistence Authority Split & Daemon Wire RPCs (`documents.live.v1`)

**File-sync persistence split (`nodetool-daemon` and `WorkspaceDocumentBackend`):**

- **File-authoritative kinds (`text-document`, `model3d`, `game`, and `.sketch.ora` binary package writes):** `nodetool_assets` and `games` store no document body column in SQLite/PostgreSQL. Every `applyOp`, `applyBatch`, `commitPatch`, `undo`, and `redo` stages and publishes bytes **synchronously** inside the write transaction via `filebatch::PreparedBatch` under `savefiles::FolderLock` (never 500 ms debounced), guaranteeing read-your-writes consistency and crash durability. High-frequency typing bursts coalesce on the client before `commitPatch`.
- **Column-backed JSON kinds (`workflow`, `timeline`, `script`, `storyboard`, `application`, `jsscript`, plus `sketch` JSON metadata):** Every live commit updates SQLite synchronously and sets `file_hash = NULL` on the document row (the existing schema invariant meaning "database row is newer than project-folder file"). Project-folder writes debounce by 500 ms via `filebatch::PreparedBatch` under `savefiles::FolderLock`, flush immediately on `documents.checkpoint` and inside `Daemon::beginDrain` (before stopping `GenericWriteStore`), and repair any row with `file_path IS NOT NULL AND file_hash IS NULL` on daemon startup under `FolderLock`.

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
| `documents.applyOp` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane (`GenericWriteStore`). Validates `scope`, CAS, idempotency, optional `requiresMutationId`, runs op core, updates row (`file_hash = NULL` for JSON kinds) + `document_undo_entries` + `document_revision_deltas` + `document_mutations` (`outcome_json`) + `replaceRefs` + `syncWorkflowTriggers`, commits file sync per storage authority, emits `ChangeEvent` with delta. |
| `documents.applyBatch` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Runs 1..64 ops against an in-memory working copy, commits net state as 1 revision, 1 undo entry, and 1 revision-delta row, or rejects atomically with `failedIndex`. |
| `documents.commitPatch` | `ProjectScoped` | `DocumentsWrite` (or `AssetsWrite`/`TrustedOnly` for asset-backed kinds) | `WorkerLoadedRowProject` | Write-lane. Atomically applies a caller-validated patch/replacement under `writer.lock` with `expectedRevision`, `forwardPayload`, `inversePayload`, `delta`, synchronous `filebatch::PreparedBatch` for file-authoritative kinds, and undo-blob staging for `model3d`/`sketch`. |
| `documents.commitUndoTransition` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Used by `DaemonDocumentBackend` when a `commitPatch` kind computes its inverse/forward state in TypeScript (`payload_format = 'ops'`), atomically flipping the top undo row's `state`, incrementing `revision`, appending `document_revision_deltas`, and persisting bytes. |
| `documents.undo` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Pops top `'applied'` entry (for C++ cores and daemon-applicable `'delta'`/`'patch'`/`'snapshot_ref'` payloads), applies inverse, increments `revision`, flips row to `'undone'`, appends `document_revision_deltas`, syncs triggers/refs, emits delta. |
| `documents.redo` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Reapplies lowest `'undone'` entry, increments `revision`, flips row to `'applied'`, appends `document_revision_deltas`, syncs triggers/refs, emits delta. |
| `documents.checkpoint` | `ProjectScoped` | `DocumentsWrite` | `WorkerLoadedRowProject` | Write-lane. Flushes project-folder file synchronously via `filebatch::PreparedBatch` (updating `file_hash`) for all 10 kinds, and inserts a draft version row only for kinds with a draft version table (never `application_versions`). |
| `documents.uiHint` | `ProjectScoped` | `DocumentsRead` | `WorkerLoadedRowProject` | Non-mutating advisory RPC. Validates `scope` and broadcasts an ephemeral `Change::UiHint` directly to live subscribers without writing SQLite or buffering in `Feed::m_ring`. |

#### 3. Bounded `Feed::m_ring` deltas, `ResourceChangeBus`, `editingInstance`, and compatibility

- **Wire fields**: Extend `wire::Revision` (`messages.h`) with `std::optional<std::int64_t> rev`. Extend `wire::ChangeEvent` with `baseRev` (`int64_t`), `mutationId` (`string`), pre-serialized `std::optional<std::string> deltaJson`, `history` (`nlohmann::json`), and `deltaOmitted` (`bool`).
- **Frame header budget (N25) and `Feed::m_ring` RAM cap**: `wire::kMaxHeaderBytes` is 1 MiB. Any single transition whose serialized delta exceeds `256 KiB` emits `deltaOmitted: true` (omitting `deltaJson`). Inside `Feed::m_ring` (4,096 events), deltas are stored as pre-serialized UTF-8 strings (`std::optional<std::string>`) rather than `nlohmann::json` DOM trees, bounded by a **total ring delta budget of `16 MiB`** across the 4,096-entry ring. When adding a new event would exceed `16 MiB`, `Feed` evicts `deltaJson` from the oldest ring entries (flipping those ring headers to `deltaOmitted = true`) while keeping their headers intact so late subscribers fall back cleanly to `documents.getDeltasSince` without pinning multi-GiB RAM or overflowing `maxOutboundBytes`.
- **Per-tab `editingInstance` preservation**: In `Daemon::onRowWriteDone` and live-op completions (`native/daemon/server/daemon.cpp`), stamp the caller-supplied `editingInstance` onto `ChangeEvent.writerInstance` (falling back to `conn.hello.instance` only when `editingInstance` is omitted). Two browser tabs sharing the `nodetool-server-documents` daemon connection can then distinguish self-echoes from peer edits accurately.
- **`ResourceChangeBus` and `local-daemon-mode.ts` forwarding**: Extend `resourceChangePayloadSchema` (`packages/websocket/src/lib/resource-change-bus.ts`) and `daemonChangeEventToResourceBusSignal` (`packages/websocket/src/lib/local-daemon-mode.ts`) to declare and forward `revision`, `base_revision`, `mutation_id`, `delta`, `delta_omitted`, `history`, and `ui_hint` across both local daemon and multi-replica Cloud Redis/pub-sub deployments.
- **Write-free `ui_hint` fanout**: `documents.uiHint` fans out live to `changes.subscribe` clients and `ResourceChangeBus` subscribers and bypasses `Feed::m_ring` storage, so reconnecting clients never replay stale viewport seeks or tab switches.
- **Legacy `documents.save` / `rows.write` compatibility**: Existing callers (`saveDocument`, `rows.write`, `cli-*`) keep working unchanged. Any `rows.write` updating a document table's content column automatically bumps `revision = revision + 1`, appends a `document_revision_deltas` row (`delta_omitted = 1`), emits `ChangeEvent` with `deltaOmitted: true`, and (when `recordUndo` is not false) appends a whole-document diff undo entry. Non-content `nodetool_assets` metadata writes skip `revision` increments.
- **Error mapping**: Mirrors `AssetBackend` (`CONFLICT` -> HTTP `409` with `{ currentRevision, currentUpdatedAt, code: "revision_conflict" | "mutation_id_reused" | "dependency_failed" | "cross_user_undo_confirmation_required" }`, `BAD_REQUEST` -> `400` with `{ failedIndex, code }`, `NOT_FOUND` -> `404`, `FORBIDDEN` -> `403`).

---

### D3 — Folding `timeline-document-service` into `nodetool-daemon` + Cloud TS Parity

#### 1. Verified Qt & native dependency audit

Inspecting `native/timeline/CMakeLists.txt`, `native/timeline-player/CMakeLists.txt`, `native/timeline/src/documentservice/`, `native/timeline/src/app/EditRegistry.h`, `native/timeline/src/model/DocumentEdit.cpp`, `native/script/CMakeLists.txt`, and `native/storyboard/src/StoryDrafts.{h,cpp}` shows three distinct coupling layers that must be separated:

1. **Transport, event loop, and checkpointing (removable)**: `documentservice/main.cpp`, `Checkpoint.h`, and `SharedEndpoint.h` use `QCoreApplication`, `QTcpServer`, `QTcpSocket`, `QLockFile`, `QSaveFile`, `QTimer`, `QSocketNotifier`, `QMetaObject`, and `QCommandLineParser`. None of this code is needed once live sessions run inside `nodetool-daemon`, which already owns wire v2 sockets, `WriterLock`, SQLite transactions, and `Feed`.
2. **Scene, audio, DSP, and static global registry coupling in `Registrars.cmake` (must be decoupled)**: While `timeline_edit_core` compiles 10 low-level clip/MIDI files for `timeline-ops`, compiling the full command set in `Registrars.cmake` (`timeline_document_service_objs`) currently pulls in `timeline_core`, 6 Fable DSP files (`FableDsp.cpp`, `FableParametricEq.cpp`, `FableDynamics*.cpp`, `FableColorTime*.cpp`), static mutable `EditRegistry` singletons (`EditRegistry.h`, forbidden in new daemon libraries by `native/AGENTS.md` Rule 14), and `nodetool_timeline_scene` — which enables `AUTOMOC` (`QObject` `TimelineSource.h`), links `nodetool_audio_io` (miniaudio) and `yogacore` (Yoga), and compiles 3D glTF/meshopt scene evaluation (`DocumentEdit.cpp` includes `ClipScene.h` for `projectTimeline`).
3. **Qt6::Core value types and schema codegen**: `ScriptAuthoring.cpp`, `StoryDrafts.cpp`, and `TimelineSchema.h` use `QString`, `QJsonObject`, `QJsonArray`, `QJsonValue`, `QHash`, `QSet`, and `QUuid`, while `nodetool-daemon` already links `nodetool_protocol` generated by `packages/protocol/scripts/generate-protocol-cpp.ts` (`zod-cpp-portable-emitter.js`).

**Hard constraint**: `nodetool-daemon` must remain 100% Qt-free (`native/daemon/server/CMakeLists.txt`), DSP-free, Yoga-free, and miniaudio-free to preserve `@nodetool-ai/daemon-<target>` packaging (`GLIBC <= 2.28`, `linux-arm64` support, small standalone binary footprint).

#### 2. Concrete decoupling, `savejson::Ordered` parity, and Cloud TS reducer plan

Extract `native/daemon/server/save_json.{h,cpp}` (`savejson::Ordered` / `nlohmann::ordered_json`, `savejson::jsNumber`, `savejson::stringify`) into a shared Qt-free utility library under `native/document-cores/common/`. Every C++ core below must store opaque JSON bags (`extras`, `node.data`, `dynamic_properties`, script/storyboard payloads) in `savejson::Ordered` and serialize persisted columns and project-folder JSON files via `savejson::stringify` so C++ output matches V8 `JSON.stringify` key ordering (integer indices numerically first, insertion order for remaining keys) and ECMA-262 float formatting byte-for-byte — guaranteeing identical `file_hash` and `content_hash` between C++ and TypeScript.

Build three Qt-free C++20 static libraries under `native/document-cores/` depending only on the C++20 standard library, `savejson::Ordered`, and header-only `immer` (`native/cmake/Immer.cmake`), paired with pure TypeScript backend reducers in `packages/` for `WorkspaceDocumentBackend` on Cloud (never importing browser Zustand stores from `web/src/stores/`, keeping `check-workspace-deps.mjs` green):

1. **`nodetool_script_core` + `@nodetool-ai/document-services` / `@nodetool-ai/script` TS reducer (Phase 3)**: Port all authoring operations in `ScriptAuthoring.cpp` and `documentservice/Script.h` (`deltaTo`, `validPayload`) to `savejson::Ordered` + `std::string`, and deliver the matching pure TypeScript command+delta reducer in `packages/` validated by shared golden parity vectors. Keep a thin Qt adapter in `native/script/src/ScriptAuthoring.cpp` converting `QJsonObject <-> savejson::Ordered` for `NodeTool.Script` QML.
2. **`nodetool_storyboard_core` + `@nodetool-ai/storyboard` TS reducer (Phase 3)**: Port all operations in `StoryDrafts.cpp` (not just `moveShot`) and `Storyboard::deltaTo` to `savejson::Ordered` + `std::string`, and deliver the matching pure TypeScript command+delta reducer in `@nodetool-ai/storyboard` validated by shared golden parity vectors. Keep a thin Qt adapter in `native/storyboard/src/StoryDrafts.cpp`.
3. **`nodetool_timeline_core` + `@nodetool-ai/timeline` TS reducer (Phase 4)**:
   - **Unify Qt-free schema codegen**: Share `zod-cpp-portable-emitter.js` with `packages/protocol/scripts/generate-protocol-cpp.ts` (extending it to emit `immer::box`, `immer::flex_vector`, `ColdPart`, and `savejson::Ordered` extras for `TimelineSchemaCore.h`) instead of maintaining two incompatible Qt-free C++ emitters.
   - **Sever scene/DSP/audio/Qt dependencies**: Split `DocumentEdit.cpp` into pure document-model validation and structural reconciliation inside `nodetool_timeline_core` versus `projectTimeline` scene/audio/3D evaluation kept in `nodetool-timeline` and `nodetool-timeline-render`. Exclude Fable DSP, Yoga, miniaudio, `TimelineSource.h`, and `ClipScene.h` completely from `nodetool_timeline_core`.
   - **Replace static mutable `EditRegistry`**: Replace `EditRegistry.h`'s static mutable global registration singletons with an immutable passed registry (`const CommandRegistry&` / `const` dispatch table) compliant with `native/AGENTS.md` Rule 14.
   - **Preserve protocol semantics**: Port all registrars in `Registrars.cmake`, `CommandCatalogue.h`, `Delta.h`, `ApplyDelta.h`, `DocumentDiff`, `allowIndependent` disjoint-domain rebase (`markers` vs `clips`), and `requiresMutationId` into `nodetool_timeline_core`.
   - **Pure TS Cloud reducer**: Implement the matching pure TypeScript command+delta reducer for all `CommandCatalogue.h` commands in `@nodetool-ai/timeline` (injected into `WorkspaceDocumentBackend`) so Cloud/PostgreSQL timelines execute identical ops and deltas without `nodetool-daemon`.
   - **Differential conformance**: Expand `native/timeline/scripts/op-conformance.mjs` to cover the entire `CommandCatalogue.h` command set with shared golden parity vectors run against both `nodetool_timeline_core` (C++) and `@nodetool-ai/timeline` (TS), and run the `tst_timeline_document_*` suites against `nodetool-daemon` before retiring `timeline-document-service`.

#### 3. Clean retirement of `timeline-document-service`, `Checkpoint.h`, and `documents.draft-assets.v1`

Once Phase 4 passes conformance:

- Delete `timeline-document-service` from `native/timeline/CMakeLists.txt`, `scripts/release/native-services.mjs`, `@nodetool-ai/native-runtime-<target>`, and `@nodetool-ai/service-runtime`.
- Delete `native/timeline/src/documentservice/{main.cpp, Checkpoint.h, SharedEndpoint.h}`, `packages/document-services/src/native-session.ts`, and `packages/websocket/src/lib/native-document-sessions.ts`.
- Retire `documents.draft-assets.v1` (`DraftAssetReferences` in `native/daemon/server/asset_reference_store.{h,cpp}`, `documents.draft.register` / `documents.draft.release` in `grants.cpp`) and enforce the explicit asset-reference and undo-entry contract below:
  - **Live rows and draft version snapshots**: `requireAssetsUnreferenced` (`native/daemon/server/asset_reference_store.cpp`) and `findSavedAssetReferences` (`packages/asset-services/src/asset-references.ts`) strictly block `assets.delete` with `409 AssetInUseError` whenever an asset is referenced by any live document row or version snapshot.
  - **`document_undo_entries` scan without creator deletion deadlock**: Both `requireAssetsUnreferenced` and `findSavedAssetReferences` also scan `document_undo_entries`, skipping self-owned rows where `kind IN ('model3d', 'text-document') AND document_id IN (deletedAssetIds)` (matching `asset_reference_store.cpp:130` for `text_document_versions`) so deleting an unreferenced `model3d` or `text-document` asset cascades delete to its own `document_undo_entries` and `document_revision_deltas` rows instead of blocking on its own undo history. When an asset is referenced **only** in other documents' `document_undo_entries` (and in zero live documents or version snapshots), default `assets.delete` returns a structured `409 AssetInUseError` carrying `{ reason: "undo_history_only", documents: [...] }` so programmatic deletes do not silently corrupt undo stacks, while the Library UI offers one-click confirmation (`clearUndoReferences: true`). Passing `clearUndoReferences: true` runs contiguous range pruning inside the delete transaction: for each affected `(kind, document_id)`, `DELETE` the unreachable `'applied'` prefix (`state = 'applied' AND seq <= maxReferencingAppliedSeq`) and the unreachable `'undone'` suffix (`state = 'undone' AND seq >= minReferencingUndoneSeq`), preserving `'applied'` entries strictly newer than `maxReferencingAppliedSeq` and `'undone'` entries strictly earlier than `minReferencingUndoneSeq`. Deleting these rows releases referenced undo blobs immediately for normal reference-counted GC and keeps the linear undo/redo stack contiguous with zero holes, zero silent edit drops, and zero dangling `asset://<id>` restores on `Cmd+Z` or `Cmd+Shift+Z`.

---

### D4 — First Migrated Kind: `workflow` (`nodetool-node-editor` + Web + MCP)

`workflow` is the first new kind migrated to `documents.live.v1` because it has no existing `timeline-document-service` dependency and eliminates the 3-way reducer duplication across `WorkflowDocument.cpp`, `NodeStore.ts`, and `workflow-document-tools.ts`.

#### 1. Canonical Workflow Operation Set, Semantic Reconciliation & `NodeTypeContract`

Define one typed discriminated union in `packages/protocol/src/document-ops/workflow.ts` and implement the identical pure reducer in both TypeScript (`@nodetool-ai/document-services/ops/workflow`) and Qt-free C++20 (`native/document-cores/workflow/`, `nodetool_workflow_core` using `savejson::Ordered` + `savejson::stringify`):

| Category | Canonical Ops | Notes & Reconciled Canonical Semantics |
| --- | --- | --- |
| Nodes | `addNode`, `removeNodes`, `moveNodes`, `renameNode`, `setProperty`, `removeProperty`, `setNodeField`, `setDisabled`, `setComment`, `setCommentColor`, `setGroupColor`, `paste` | Covers every `WorkflowDocument.cpp` node verb plus `ui_add_node`, `ui_update_node_data`, `ui_delete_node`, `ui_move_node`, `ui_set_node_title`. `moveNodes` accepts `{ positions: Record<id, {x,y}>, space: "relative" \| "absolute" }`. `removeNodes` carries explicit `cascadeChildren: boolean` (default `true` for GUI Delete matching `WorkflowDocument.cpp` and `NodeStore.deleteNodes`, while `false` promotes group children to top-level with preserved absolute positions, used by `ui_delete_node` on group frames so agents never silently destroy child nodes). |
| Connections | `addEdge`, `removeEdge`, `reconnectEdge`, `insertReroute`, `addLink`, `linkNodes`, `removeLink` | Covers `ui_connect_nodes`, `ui_delete_edge`, and native reroute/link ops. Exact duplicate edges `(source, sourceHandle, target, targetHandle)` are an idempotent no-op (`changed: false`, never aborting `applyBatch`). When `collectsEdges` is false (scalar or `list[any]` target port), connecting atomically replaces existing incoming edges on `targetHandle`. Rejects cycles (loop-feedback ports excluded). Preserves `node.data[prop]` on connected inputs (stopping `NodeStore.getWorkflow()` from stripping inline values) so disconnecting restores the prior value across Web, Native, and agents. |
| Grouping | `groupNodes`, `ungroupNodes`, `detachNodes` | Returns generated group ID in `idMap.group` (persisted in `document_mutations.outcome_json` for idempotent retry). |
| Dynamic ports & subgraphs | `addDynamicInput`, `renameDynamicInput`, `removeDynamicInput`, `setDynamicInputType`, `addDynamicOutput`, `renameDynamicOutput`, `removeDynamicOutput`, `setChildGraph`, `setChildSnapshot`, `patchChatData` | Preserves unknown keys on nodes/edges verbatim via `savejson::Ordered`. `nodetool.code.Code` AST port inference and stale-edge pruning use one shared deterministic rule set in both C++ and TypeScript. |
| Metadata & escape hatch | `setWorkflowMeta` (`name`, `description`, `tags`, `settings`, `access`), `replaceGraph` | `replaceGraph` handles workflow import, auto-layout, and template loading as one undoable step. |

**Caller-supplied `NodeTypeContract` (for all 6 graph-mutating metadata families):**

Because node metadata varies with installed custom node packs and must not be frozen inside `nodetool-daemon`, callers (Web, Native Node Editor, Node server) attach a compact `nodeTypeContracts` map for the node types touched by metadata-dependent ops (`addNode`, `addEdge`, `reconnectEdge`, `insertReroute`, `addDynamicInput`, `addDynamicOutput`, `setDynamicInputType`, `setChildGraph`, `setChildSnapshot`). Each `NodeTypeContract` supplies:

1. `properties` (field names, value types, default values — seeding `addNode`/`insertReroute` defaults and determining `collectsEdges` for `list[ConcreteT]` vs `list[any]`/scalars)
2. `outputs` (output slot names and types for edge validation)
3. `inline_fields` and `input_fields` (driving `exposeConnectedInput` mutations to `ui_properties.exposed_inputs`)
4. `supports_dynamic_inputs` and `supports_dynamic_outputs` (driving `declareDynamicInput` auto-declaration and dynamic port validation)
5. `allowed_dynamic_slot_types` (validating `addDynamicInput`/`setDynamicInputType` and seeding typed defaults)
6. Static port names (preventing dynamic/static port collisions)

If a metadata-dependent op touches a node type whose `NodeTypeContract` was omitted, `nodetool_workflow_core` and the TS reducer refuse deterministically with `BAD_REQUEST` (`code: "missing_node_type_contract"`) rather than silently skipping `collectsEdges`, `exposeConnectedInput`, or default seeding. Both C++ and TS also run identical `nodetool.code.Code` port-inference rules when `setProperty` mutates a `Code` node's source.

Delta format emitted on `ChangeEvent.delta` for `workflow`:

```json
{
  "kind": "workflow",
  "nodes": { "removed": ["n2"], "upserted": [{ "id": "n1", "...": "..." }] },
  "edges": { "removed": ["e1"], "upserted": [{ "id": "e2", "...": "..." }] },
  "links": { "removed": [], "upserted": [] },
  "meta": { "set": { "name": "New name" }, "unset": [] }
}
```

#### 2. Drag-preview vs. pointer-up atomic batch commit

- **Interactive drag / resize / rubber-band**: `NodeStore.ts` (ReactFlow `onNodesChange` while `change.dragging === true`) and `WorkflowGraphModel.cpp` update a transient local overlay map (`draftPositions`) at 60–120 FPS with zero RPCs to `nodetool-daemon` or the server.
- **Pointer-up commit**: When the drag ends, the client sends one `documents.applyOp` (`moveNodes`) or `documents.applyBatch` (`label: "Move nodes"`), clears the transient overlay once the confirmed `revision` arrives, and records one shared undo step.
- **Typing bursts**: Editing a node title, comment, or string property passes a deterministic `groupId` (such as `"prop:<nodeId>:<propName>"`). The backend folds consecutive updates with the same `(actor_user_id, actor_instance, groupId)` within `500 ms` into one undo entry.

#### 3. Shared undo/redo across Web, Native Node Editor (Local + Cloud), and MCP

- **Native Node Editor (`native/node-editor/` via `nodetool::documents::Documents`)**:
  - `WorkflowDocument` delegates mutations and `undo()`/`redo()` to `nodetool::documents::Documents` whenever the active transport advertises live-op capability — covering both local `nodetool_documents_local` (`documents.live.v1`) and remote Cloud `nodetool_documents_server` (`ServerSession` HTTP/tRPC + WebSocket delta stream).
  - `WorkflowStore` replaces its 2000ms debounced full-snapshot autosave and `WorkflowMerge` conflict state machine with a delta subscriber on `Documents` that patches `WorkflowDocument` in place by node/edge ID while preserving canvas viewport, selection, and in-flight drag overlays.
  - `QUndoStack` and `saveLegacy` remain strictly for unbound offline `--file` scratch mode and `NODETOOL_DAEMON=0` hosts where `Documents` does not advertise live-op capability. Neither `QUndoStack` nor `WorkflowMerge` is retired for remote sessions until `nodetool_documents_server` passes live-op Cloud conformance.
- **Web UI (`web/src/stores/NodeStore.ts`)**:
  - For server-backed workflows, removes `temporal` (zundo) undo wrapping, `workflowMerge.ts` autosave conflict merging, and `getWorkflow()`'s connected-property stripping. Cmd+Z / Cmd+Shift+Z invoke `documents.undo` / `documents.redo` via tRPC (`workflows.liveOp` / `workflows.liveUndo` / `workflows.liveRedo`), and incoming `ResourceChangeBus` deltas patch ReactFlow `nodes`/`edges` without resetting `viewport`.
- **Agents & MCP (`packages/agents/src/capabilities/ui.ts`)**:
  - `ui_add_node`, `ui_connect_nodes`, `ui_update_node_data`, `ui_delete_node` (passing `cascadeChildren: false` for group nodes), `ui_delete_edge`, `ui_move_node`, `ui_set_node_title`, and `ui_apply_graph_patch` translate directly into `DocumentBackend.applyOp` / `applyBatch` (wrapping `ui_apply_graph_patch` as one atomic batch labeled `"Agent edit"` and attaching `nodeTypeContracts` from the node registry).
  - `ui_get_graph` reads `DocumentBackend.getSnapshot`, returning integer `revision` alongside `document_revision` for backward compatibility.
  - Every workflow mutation triggers `triggers::syncWorkflowTriggers` + `m_triggers->notify()` (daemon) or `host.workflowSaved` (`WorkspaceDocumentBackend`).
  - `EditorMcpHost` (`native/node-editor/src/mcp/EditorMcpHost.{h,cpp}`) and `EditorMcpProxy` are retired once Phase 2 passes conformance because every `workflow.*` tool and `run_workflow` run headlessly through the single `nodetool` MCP server.

---

### D5 — Remaining Document Kinds (`sketch`, `game`, `application`, `jsscript`, `model3d`, `text-document`)

Rewriting six TypeScript-only editors in C++ inside `nodetool-daemon` would duplicate large domain libraries (`@nodetool-ai/image-editor`, `@nodetool-ai/game-runtime`, `@nodetool-ai/app-runtime`, `@nodetool-ai/model3d`) with no native Qt consumer. Instead, all six use the uniform `documents.commitPatch` path on `DocumentBackend`:

1. **Single reducer in TypeScript (DI-registered to preserve lean package closure)**:
   - `@nodetool-ai/document-services` compiles into `documents.bin` inside the lean server closure (`check-workspace-deps.mjs`) and must never import `@nodetool-ai/image-editor`, `@nodetool-ai/game-runtime`, `@nodetool-ai/app-runtime`, or `@nodetool-ai/model3d` directly. Per-kind TypeScript patch reducers register via dependency injection in `@nodetool-ai/websocket` and the respective `cli-*` feature packages.
   - On local hosts, the Node server or CLI validates and executes the injected TypeScript reducer against the loaded document at `expectedRevision`, produces `(nextDocument, forwardPayload, inversePayload, delta)`, and submits one atomic `documents.commitPatch` RPC to `nodetool-daemon`.
   - `nodetool-daemon` executes `documents.commitPatch` under `writer.lock`: verifies `scope`, `revision == expectedRevision`, `mutationId` idempotency, and `replaceRefs`, writes the updated row (plus synchronous `filebatch::PreparedBatch` for file-authoritative kinds or `file_hash = NULL` + 500ms debounced sync for column-backed JSON kinds), inserts the `document_undo_entries` and `document_revision_deltas` rows, increments `revision`, and broadcasts `ChangeEvent` with `delta` and `history`.
   - **Daemon-free JS execution on `undo`/`redo`**: Because `nodetool-daemon` contains no JavaScript runtime (`native/AGENTS.md`), `commitPatch` kinds must either store daemon-applicable payloads (`payload_format = 'patch'` RFC 6902/merge patch or `'snapshot_ref'` content-addressed blob swap so `documents.undo`/`redo` executes natively in C++) or have `DaemonDocumentBackend.undo`/`redo` compute the inverse transition in TypeScript and commit it atomically under `expectedRevision` via `documents.commitUndoTransition`.
2. **Historical blob retention and storage-authority contracts**:
   - **`sketch`**: Prerequisite before Phase 5 migration: externalize raster layer pixel payloads out of inline base64 data URLs inside `image_documents.document` into content-addressed layer blobs stored in `.nodetool/undo-blobs/<sha256>` (local) or `project_blobs` / object storage (Cloud), referenced by `ntlayer:` / content-hash blob IDs. Never store inline base64 pixel data inside `document_undo_entries`. `.sketch.ora` binary package writes commit synchronously via `filebatch::PreparedBatch`, while `image_documents` JSON metadata diffs and blob-ID swaps keep undo rows small and bounded.
   - **`model3d`**: Never overwrite live `.glb` bytes in place without preserving the prior revision for undo. Before `commitPatch` / `replaceBytes` writes new `.glb` bytes synchronously via `filebatch::PreparedBatch`, copy/stage the prior `.glb` bytes into the content-addressed undo blob store (`.nodetool/undo-blobs/<sha256>` locally, `project_blobs` on Cloud) and store the before/after `sha256` blob refs in `document_undo_entries` (`payload_format = 'snapshot_ref'`). `documents.undo` and `documents.redo` atomically swap the live `.glb` from the referenced undo blob via `filebatch::PreparedBatch`.
   - **`game`**: Write `<source_root>/draft.json` synchronously via `filebatch::PreparedBatch` on every commit, unify `game_draft_changes` (`before_digest` -> content-addressed draft blobs) with `document_undo_entries` (`payload_format = 'patch'` or `'snapshot_ref'`), and add integer `revision` to `games`.
   - **`text-document`**: Coalesce typing bursts on the client before submitting line/range patches via `documents.commitPatch`. Write bytes synchronously to `workspace_path` via `filebatch::PreparedBatch`, store compact unified-diff inverses in `document_undo_entries`, and keep `text_document_versions` for explicit/interval/pre-agent snapshots.
   - **`application` & `jsscript`**: Column-backed JSON kinds committing SQLite synchronously with `file_hash = NULL` + 500ms debounced project-folder sync. `application` never writes live undo or draft checkpoints to `application_versions`.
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
   - **(a) Daemon & Cloud live-op parity**: Phase 4 has folded `timeline`/`script`/`storyboard` into `nodetool-daemon` and `WorkspaceDocumentBackend`.
   - **(b) Headless frame capture**: `nodetool-timeline-render` ships headless frame capture on all supported targets.
   - **(c) `TimelineMcpGenerate` tool parity and standalone `.app` stdio launcher**: 100% parity audit passes for `TimelineMcpHost::buildCatalog()`, `TimelineMcpGenerate::directTools()`, `AssistantCommands`, and `TimelineChatHost` on the headless `nodetool` MCP server, AND standalone macOS `.app` and Windows desktop bundles ship a self-contained stdio MCP launcher (invoking the bundled `backend/runtime` Node + backend bundle) registered by `mcp-client-config.ts` so desktop users without global Node or `npx` on `PATH` can attach external MCP clients directly.
   - Once (a), (b), and (c) pass, remove `TimelineMcpHost`, `TimelineMcpStore`, `TimelineMcpProxy`, `TimelineMcpGenerate`, `packages/cli-mcp/src/commands/timeline-relay.ts`, and drop `nodetool-mcp-relay` from `@nodetool-ai/daemon-<target>` in `scripts/release/native-services.mjs`. Keep `TimelineMcpUiServer` strictly behind `NT_UI_CONTROL=1` in dev/CI builds.

---

### D7 — Phased Rollout Plan

Each phase ships as one or more self-contained PRs that keep existing clients and CI suites green:

| Phase | Scope | Deliverables | Exit Gate |
| --- | --- | --- | --- |
| **Phase 0** | Schema & `DocumentBackend` foundation | Add `revision` column to the remaining 6 tables, `document_undo_entries` (with `actor_user_id`), `document_revision_deltas`, and `document_mutations.{result_revision,request_hash,outcome_json}` across `packages/models-core/src/schema/`, `packages/models-core/src/schema-pg/`, `packages/models-core/src/sqlite-baseline.ts`, `packages/database-sqlite/src/migrations.ts`, `packages/database-postgres/src/index.ts`, `packages/models/src/migrations/versions.ts` (`POST_BASELINE_TABLE_DDL`), `descriptors.json` (`liveRevisionColumn`), and regenerated `modules/migrate.bin`. Add `@nodetool-ai/document-services/backend` (`DocumentBackend`, `WorkspaceDocumentBackend` with `mayEdit`/`lockAccessEpochs`/`checkSaveAttach`/`publishSave`/`host.workflowSaved`, `DaemonDocumentBackend` skeleton), `savejson::Ordered` shared native helper, and conformance suite. | Migrations pass SQLite + Postgres + `initTestDb()` + `npm run test:minimal:packed`. Existing `DOCUMENT_SAVE_CONTRACT` stays green. |
| **Phase 1** | Daemon `documents.live.v1` + `workflow` op core | Add Qt-free C++20 `nodetool_workflow_core` (`savejson::Ordered` + `savejson::stringify`) + TS workflow op reducer with full `NodeTypeContract` support and reconciled group-delete/edge/property semantics. Add daemon `documents.{getSnapshot,getDeltasSince,applyOp,applyBatch,commitPatch,commitUndoTransition,undo,redo,checkpoint,uiHint}` RPCs, `Feed::m_ring` `16 MiB` delta cap, `editingInstance` preservation, `ResourceChangeBus` delta fields, `grants.cpp` kind alignment + worker-side normalized `project_id` `Scope` checks, `syncWorkflowTriggers`, and `Daemon::beginDrain` dirty-row flush. | Differential C++/TS conformance suite passes with byte-identical hashes across canonical workflow ops. Loopback daemon tests pass. |
| **Phase 2** | Migrate `workflow` surfaces + retire `EditorMcpHost` | Extend `nodetool::documents::Documents` (`nodetool_documents_local` + Cloud `nodetool_documents_server` + `NODETOOL_DAEMON=0`). Wire `packages/agents/src/capabilities/ui.ts`, `packages/websocket` tRPC routes, Web `NodeStore.ts` (drag-preview -> atomic batch, drop `temporal`, preserve connected `node.data[prop]`), and Native `nodetool-node-editor`. Delete `EditorMcpHost` and retire `nodetool-node-editor` MCP entry. Update `scripts/check-document-sync-boundary.mjs` and `docs/document-sync.md`. | Cross-client Web + Native (local + Cloud) + MCP undo/redo E2E passes. `nodetool` MCP edits and runs workflows with zero GUI open. `npm run check:document-sync` passes. |
| **Phase 3** | Fold `script` & `storyboard` into `nodetool-daemon` + Cloud TS reducers | Port `ScriptAuthoring.cpp` and `StoryDrafts.cpp` into Qt-free `nodetool_script_core` and `nodetool_storyboard_core` (`savejson::Ordered`) plus pure TS backend reducers in `packages/` for `WorkspaceDocumentBackend`. Wire into `nodetool-daemon`, Web `ScriptStore`/`StoryboardStore`, and Native `nodetool-timeline` via `nodetool::documents::Documents`. Update `scripts/check-document-sync-boundary.mjs` and `docs/document-sync.md`. | Golden C++/TS parity vectors and existing `tst_document_script` / `tst_document_storyboard` suites pass against `nodetool-daemon` + `WorkspaceDocumentBackend`. `npm run check:document-sync` passes. |
| **Phase 4** | Decouple `timeline_edit_core` + Cloud TS reducer + retire `timeline-document-service` | Split `DocumentEdit.cpp` from `projectTimeline`/Fable DSP/Yoga/miniaudio/3D scene eval, replace static `EditRegistry` with immutable passed registry, unify schema codegen via `zod-cpp-portable-emitter.js` + `savejson::Ordered` into `nodetool_timeline_core`, and ship pure TS backend reducer in `@nodetool-ai/timeline` for Cloud. Wire into `nodetool-daemon`, `nodetool-timeline` (`Documents`), and Web `TimelineStore`. Update `requireAssetsUnreferenced`/`findSavedAssetReferences` for `document_undo_entries` + `clearUndoReferences`. Delete `timeline-document-service`, `Checkpoint.h`, `SharedEndpoint.h`, `native-session.ts`, `native-document-sessions.ts`, and `documents.draft-assets.v1`. Update `scripts/check-document-sync-boundary.mjs` and `docs/document-sync.md`. | Expanded `op-conformance.mjs` (full `CommandCatalogue.h`) passes C++/TS parity, and `tst_timeline_document_*` suites pass on `nodetool-daemon` + Cloud. `nodetool-daemon` links zero Qt/DSP/Yoga/miniaudio libraries. `npm run check:document-sync` passes. |
| **Phase 5** | Remaining 6 kinds (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`) | Externalize `sketch` raster layer blobs and implement content-addressed undo blob store + GC (`.nodetool/undo-blobs/<sha256>` / `project_blobs`) for `sketch`, `model3d`, and `game`. Register DI patch reducers in `@nodetool-ai/websocket` and `cli-*`. Enforce synchronous `filebatch::PreparedBatch` for file-authoritative kinds and keep `application_versions` strictly for published releases. Update `scripts/check-document-sync-boundary.mjs` and `docs/document-sync.md`. | Shared `DocumentBackend` conformance suite passes for all 10 kinds on SQLite, Postgres, and loopback daemon. `npm run check:document-sync` and `check:deps` pass. |
| **Phase 6** | Final MCP consolidation & `nodetool-mcp-relay` retirement | Complete `TimelineMcpGenerate` / `AssistantCommands` / `TimelineChatHost` parity on `nodetool` MCP, wire `nodetool-timeline-render` headless frame capture, ship bundled stdio MCP launcher in standalone `.app` / Windows installs (no global `npx` dependency), migrate `nodetool-timeline` configs to `nodetool`, and remove `TimelineMcpHost` and `nodetool-mcp-relay` from release packaging. | Single `nodetool` MCP server passes full tool suite (including standalone `.app` stdio smoke without `npx` on `PATH`) with zero desktop app open. `npm run test:minimal:packed` and `npm run test:scripts` pass. |

## Testing Decisions

Mirror the `AssetBackend` conformance pattern (`npm test --workspace=@nodetool-ai/asset-services` and `npm run test:loopback --workspace=@nodetool-ai/asset-services`) and extend `packages/document-services/src/contract.ts`:

1. **Shared `DocumentBackend` conformance suite** (`packages/document-services/tests/document-backend-conformance.test.ts`): Runs the same contract table against three targets:
   - `WorkspaceDocumentBackend` on local SQLite
   - `WorkspaceDocumentBackend` on PostgreSQL (embedded/container Postgres)
   - `DaemonDocumentBackend` over live `nodetool-daemon` loopback socket
   Cases covered:
   - Monotonic `revision` increment on `applyOp`, `applyBatch`, `commitPatch`, `undo`, `redo`, and `saveLegacy` — and zero `revision` increment on `nodetool_assets` library metadata updates (`favorite`, `parent_id`, `content_hash` backfill)
   - Optimistic concurrency (`expectedRevision` mismatch returns `CONFLICT` with `currentRevision`, and `allowIndependent: true` timeline rebase succeeds only across disjoint `markers`/`clips` domains)
   - Idempotent `mutationId` replay (`replayed: true`, restoring full `baseRevision`, `delta`, `history`, and `idMap` from `outcome_json` with zero duplicate undo entry or event) and `MUTATION_ID_REUSED` rejection on payload mismatch
   - Atomic batch rollback (`applyBatch` with failing member at `failedIndex` leaves document, `revision`, `document_revision_deltas`, and undo stack unchanged)
   - Undo/redo and `getDeltasSince` contiguity: applying ops -> undo -> redo -> new op appends strictly monotonic rows in `document_revision_deltas` so `getDeltasSince` replays across undo/redo cycles without spurious `fullReloadRequired`, 500ms `groupId` coalescing folds into one undo step, retention caps and the 16 MiB byte budget prune oldest entries cleanly, and cross-user undo defaults to `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` unless `allowCrossUserUndo: true`
   - `Feed::m_ring` `16 MiB` delta cap, `256 KiB` single-event `deltaOmitted: true` fallback, `editingInstance` preservation across shared daemon connections, `ResourceChangeBus` delta forwarding, and write-free `documents.uiHint` bypassing `Feed::m_ring` replay
2. **C++ / TypeScript differential op conformance and `savejson::Ordered` hash parity**:
   - New `workflow-ops` CLI runner (mirroring `native/timeline/scripts/op-conformance.mjs`) feeding identical randomized and edge-case op sequences (covering `cascadeChildren`, duplicate edges, single-input replacement, connected property preservation, all 6 `NodeTypeContract` mutation families, missing-contract refusal, and `Code` port inference) to both `nodetool_workflow_core` (C++) and `@nodetool-ai/document-services/ops/workflow` (TS), asserting byte-identical `savejson::stringify` output, `file_hash`, `content_hash`, and deltas.
   - Expanded `op-conformance.mjs` (full `CommandCatalogue.h`), `tst_timeline_document_*`, `tst_scriptauthoring`, and storyboard golden parity vectors run against both C++ cores (`nodetool_timeline_core`, `nodetool_script_core`, `nodetool_storyboard_core`) and backend TypeScript reducers (`WorkspaceDocumentBackend`) plus live `nodetool-daemon`.
3. **Cross-client live sync, Cloud native parity, and drag-batch E2E**:
   - Simultaneous subscribers (Web UI + `nodetool-node-editor` via `nodetool::documents::Documents` in both local daemon and Cloud `ServerSession` modes + MCP agent) editing one workflow: verify drag moves emit one atomic `moveNodes` revision, agent `ui_apply_graph_patch` appears in all subscribers and undoes from any subscriber in one Cmd+Z, and `nodetool_documents_local` + `NODETOOL_DAEMON=0` paths remain green.
4. **R8 multi-tenant isolation, security pipeline, and capability-gating tests**:
   - Verify `resolveDocumentBackend` never selects `DaemonDocumentBackend` on Postgres, Supabase, OIDC, `enforceAuth`, `NODETOOL_DAEMON=0`, or `userId !== "1"`.
   - Verify `WorkflowCollaborator` editor access works on Cloud workflows while non-collaborators are refused (`403`/`404`), `checkSaveAttach` rejects unauthorized third-party asset IDs on `applyOp`/`undo`/`redo`, `publishSave` updates `nodetool_document_ref_sets`, `lockAccessEpochs` serializes concurrent share revocation, and workflow trigger edits synchronize `trigger_registrations` on both daemon and `WorkspaceDocumentBackend`.
   - Verify mini-app manifest sessions without `DocumentsWrite` (using canonical `"image_document"` and alias `"sketch"`, plus `"game"`, `"model3d"`, `"text-document"`) are refused with `GrantDenied`, and worker-side `Scope` checks enforce normalized `project_id` on all ID-only `documents.*` RPCs.
5. **Storage-authority crash recovery, undo-blob retention, and asset-reference protection tests**:
   - **Column-backed JSON kinds**: Using `NODETOOL_DAEMON_TEST_HOOKS` (`crashAfterCommit`), kill `nodetool-daemon` right after SQLite commit (with `file_hash = NULL`) and before the 500 ms debounced flush, then verify restart recovers exact revision + undo stack and repairs the project-folder file under `FolderLock`. Verify `Daemon::beginDrain` flushes pending dirty JSON rows before exit.
   - **File-authoritative kinds (`text-document`, `model3d`, `game`, `.sketch.ora`)**: Verify immediate read-your-writes consistency right after `commitPatch` (zero stale-disk window), atomic `filebatch::PreparedBatch` recovery on crash, and `model3d`/`sketch` undo restoring prior bytes from `.nodetool/undo-blobs/<sha256>` / `project_blobs` with GC sweeping unreferenced blobs on prune.
   - **Asset-delete guard without deadlock**: Verify `assets.delete` returns hard `409 AssetInUseError` when referenced by any live document or version snapshot, skips self-owned `document_undo_entries` rows (`kind IN ('model3d', 'text-document') AND document_id IN (deletedAssetIds)`) so deleting an unreferenced edited `model3d` or `text-document` asset succeeds directly and cascades delete to its own undo and delta rows without a false `409 undo_history_only`, returns structured `409` (`reason: "undo_history_only"`) when referenced solely in another document's `document_undo_entries`, and succeeds with `clearUndoReferences: true` by running contiguous range pruning (`DELETE` of `state = 'applied' AND seq <= maxReferencingAppliedSeq` and `state = 'undone' AND seq >= minReferencingUndoneSeq` per affected document), preserving strictly newer `'applied'` and strictly earlier `'undone'` entries, releasing pruned undo blobs for GC, and keeping `Cmd+Z` / `Cmd+Shift+Z` linear with zero holes, silent edit drops, or broken `asset://<id>` restores.

## Out of Scope

- **CRDTs or real-time character-level operational transformation (Yjs / Automerge).** Live concurrency stays linear with monotonic integer revisions, optimistic CAS, and explicit bounded rebase (`allowIndependent` for disjoint timeline domains).
- **Rewriting JS-only editors (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`) into C++.** They use `documents.commitPatch` with DI-registered TypeScript reducers (D5).
- **Multi-user concurrent `nodetool-daemon` hosting.** `nodetool-daemon` remains strictly single-user local (`userId === "1"`, rule R8). Multi-user cloud workloads always run on `WorkspaceDocumentBackend` + PostgreSQL.
- **Timeline video/audio rendering architecture.** `nodetool-timeline-render` stays on its separate gated rollout track ([Native Runtime & Asset Service Architecture](../native-runtime-architecture.md)), referenced here only as a Phase 6 prerequisite for headless frame capture on `nodetool` MCP.
- **Removing local `--file` offline scratch mode or `NODETOOL_DAEMON=0` fallback from native Qt apps.** Opening an unregistered local JSON file without a daemon or running under `NODETOOL_DAEMON=0` continues to work cleanly through `nodetool::documents::Documents`.

## Resolved Design Questions (`Q1`–`Q6`)

- **Q1 — Qt-free C++20 port of `timeline_edit_core` vs. daemon-supervised Qt worker.**
  - *Decision*: Port `timeline_edit_core` to Qt-free C++20 (`nodetool_timeline_core`) so `nodetool-daemon` stays 100% Qt-free, DSP-free, Yoga-free, and miniaudio-free (`GLIBC <= 2.28`, `linux-arm64`). Split `projectTimeline` scene/audio code out of `DocumentEdit.cpp`, replace static mutable `EditRegistry` singletons with an immutable passed registry (`native/AGENTS.md` Rule 14), unify Qt-free schema codegen via `zod-cpp-portable-emitter.js` (shared with `generate-protocol-cpp.ts`) using `savejson::Ordered`, and deliver pure TypeScript backend reducers in `packages/` for `timeline`, `script`, and `storyboard` on Cloud (`WorkspaceDocumentBackend`) verified by golden parity vectors.

- **Q2 — Execution site for JS-authored kinds (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`) in local daemon mode.**
  - *Decision*: Route all six through TypeScript reducers + atomic daemon `documents.commitPatch`, subject to two constraints: (1) register per-kind reducers via dependency injection in `@nodetool-ai/websocket` and `cli-*` so `@nodetool-ai/document-services` (`documents.bin`) stays lean and passes `check-workspace-deps.mjs`, and (2) keep daemon `undo`/`redo` JS-free by storing daemon-applicable `'patch'`/`'snapshot_ref'` payloads or committing TS-computed inverses atomically via `documents.commitUndoTransition`.

- **Q3 — Project-folder file sync cadence under live op commits.**
  - *Decision*: Split strictly by storage authority rather than applying a universal 500 ms debounce. File-authoritative kinds (`text-document`, `model3d`, `game`, `.sketch.ora`) commit bytes synchronously via `filebatch::PreparedBatch` under `savefiles::FolderLock` on every commit (coalescing rapid typing on the client). Column-backed JSON kinds (`workflow`, `timeline`, `script`, `storyboard`, `application`, `jsscript`, `sketch` metadata) commit SQLite synchronously with `file_hash = NULL`, debounce project-folder writes by 500 ms, and flush synchronously on `documents.checkpoint`, `Daemon::beginDrain`, and startup dirty-row repair.

- **Q4 — Undo scope for multi-user cloud documents.**
  - *Decision*: Use a shared linear undo stack for O1 with `actor_user_id TEXT NOT NULL` stored on every `document_undo_entries` row from Day 1, and default `allowCrossUserUndo` to `false` on `WorkspaceDocumentBackend.undo`. Attempting to undo another collaborator's top entry without explicit confirmation returns `CROSS_USER_UNDO_CONFIRMATION_REQUIRED` (`409 CONFLICT`), leaving room for selective per-actor undo later.

- **Q5 — `NodeMetadata` availability for workflow mutations inside `nodetool-daemon`.**
  - *Decision*: Upgrade optional port hints to a required caller-supplied `NodeTypeContract` map covering all six graph-mutating metadata families (`collectsEdges`, `exposeConnectedInput`, `declareDynamicInput`, `addNode`/`insertReroute` defaults, dynamic port type rules/collisions, and subgraph/Code port sync) without shipping a stale static catalog inside `nodetool-daemon`. Refuse metadata-dependent ops deterministically with `missing_node_type_contract` when omitted, and run identical C++ and TypeScript `Code` AST port-inference rules.

- **Q6 — Handling ephemeral GUI-only commands (`ui_focus_nodes`, `ui_timeline_seek`, `ui_switch_tab`) after retiring `nodetool-mcp-relay`.**
  - *Decision*: Add a write-free `documents.uiHint` RPC that fans out advisory `ui_hint` events to live `changes.subscribe` and `ResourceChangeBus` subscribers without writing SQLite or buffering in `Feed::m_ring` (so reconnecting clients never replay old viewport jumps). Retire inbound GUI MCP servers (`EditorMcpHost`, `TimelineMcpHost`) and keep `TimelineMcpUiServer` strictly behind `NT_UI_CONTROL=1` for automated QA runners.

## Related

- [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md) -- Current native runtime topology, two-layer document sessions, unified `AssetBackend`, and packaging
