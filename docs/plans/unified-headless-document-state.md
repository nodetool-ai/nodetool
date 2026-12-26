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

- **One live state owner per deployment.** Every accepted edit, batch, undo, or redo commits synchronously to the database (SQLite via `nodetool-daemon`, or PostgreSQL/SQLite via `WorkspaceDocumentBackend`), increments a monotonic integer `revision`, appends an undo entry to `document_undo_entries`, and broadcasts an incremental `ChangeEvent` delta to all subscribed clients.
- **Thin reactive GUIs.** Native Qt apps and Web UI stores keep only ephemeral view state (viewport pan/zoom, selection, drag previews, playhead position) in memory. Pointer-up or confirmed gestures submit one atomic operation or batch and apply confirmed deltas from the change feed.
- **No separate draft daemon.** `timeline`, `script`, and `storyboard` command engines fold into Qt-free C++20 libraries linked by `nodetool-daemon`, retiring `timeline-document-service`, `Checkpoint.h`, `SharedEndpoint.h`, and `documents.draft-assets.v1`.
- **One headless MCP server.** All document authoring, undo/redo, workflow runs, asset operations, and headless timeline frame rendering move onto the single `nodetool` MCP server, allowing `nodetool-node-editor`, `nodetool-timeline`, and `nodetool-mcp-relay` to retire.

```mermaid
flowchart LR
  subgraph Clients["Thin Reactive Clients"]
    Web["Web UI (React / Zustand)"]
    NativeNE["nodetool-node-editor (Qt)"]
    NativeTL["nodetool-timeline (Qt)"]
    CLI["CLI (nodetool)"]
    MCP["Single Headless MCP (nodetool)"]
  end

  subgraph Server["Node Server (@nodetool-ai/websocket)"]
    Routes["REST / tRPC / WS / /mcp"]
    DocRes["DocumentBackend Resolver\n(R8 single-user vs multi-tenant)"]
  end

  subgraph LocalDaemon["Local Single-User (nodetool-daemon, Qt-free C++20)"]
    LiveRPC["documents.live.v1\n(applyOp / applyBatch / undo / redo / checkpoint)"]
    CoreLibs["Qt-free C++20 Op Cores\n(workflow, script, storyboard, timeline)"]
    Feed["Feed (changes.subscribe + deltas)"]
    SQLite["SQLite (rows + document_undo_entries + document_mutations)"]
    Folder["Project Folder (debounced file_batch sync)"]
  end

  subgraph CloudBackend["Cloud / Postgres / Multi-Tenant / NODETOOL_DAEMON=0"]
    WsDoc["WorkspaceDocumentBackend\n(@nodetool-ai/document-services)"]
    CloudDB["PostgreSQL / SQLite"]
    ObjStore["Workspace Storage + ResourceChangeBus"]
  end

  Web --> Routes
  CLI --> DocRes
  MCP --> Routes
  NativeNE -->|"documents.live.v1 + changes.subscribe"| LiveRPC
  NativeTL -->|"documents.live.v1 + changes.subscribe"| LiveRPC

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
3. **Zero-loss crash recovery.** As a creator, if a native Qt app, browser tab, or `nodetool-daemon` crashes immediately after an edit is acknowledged, reopening the document restores the exact revision and full undo/redo stack from SQLite without needing a separate checkpoint file.
4. **Headless MCP without open GUI windows.** As a developer using Claude Code, Codex, OpenCode, or Antigravity, I configure one `nodetool` MCP server and can inspect, edit, undo, and run workflows, timelines, scripts, storyboards, sketches, mini apps, JS scripts, games, 3D models, and Markdown documents even when no desktop app window is running.
5. **Optimistic concurrency and idempotent retries.** As an API or GUI client, when I submit an edit with a stale `expectedRevision`, the backend refuses it with `CONFLICT` and the current `revision` (unless `allowIndependent: true` permits a proven-disjoint rebase on timelines). Retrying a committed `mutationId` with identical arguments returns `{ replayed: true, revision }` without duplicating the edit or undo entry. Reusing a `mutationId` with different arguments returns `MUTATION_ID_REUSED`.
6. **Cloud and multi-tenant parity.** As a NodeTool Cloud developer or creator on PostgreSQL, every live document RPC, undo/redo step, and incremental delta works through `WorkspaceDocumentBackend` with strict `(userId, projectId)` and `DocumentCollaborator` isolation (rule R8) and zero daemon dependency.

## Document-Kind & Qt-Coupling Audit Matrix

Every file path, table name, and Qt dependency below was verified directly in the repository.

| Kind | DB Table & Version Table | Current `revision` Col | Current Persistence Path | Current Undo Owner | Current Mutation Engine (Files / Lang) | Exact Qt / C++ Coupling | Target Migration Strategy |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `workflow` | `nodetool_workflows`, `nodetool_workflow_versions` | Missing (`updated_at` + `schema_version`) | `document-services/save.ts`, `rows.write`, `WorkflowStore.cpp` (2s debounce) | Web: `NodeStore.ts` (`temporal`, 1000). Native: `WorkflowDocument.cpp` (`QUndoStack`). Agent: none. | TS: `packages/node-sdk/src/workflow-document-tools.ts`, `web/src/stores/NodeStore.ts`. C++: `native/node-editor/src/document/WorkflowDocument.cpp`. | `WorkflowDocument.{h,cpp}` and generated `NodeEditorSchema.h` use `QObject`, `QUndoStack`, `QString`, `QJson*`, `QHash`, `QSet`, `QPointF`, `QUuid`, `immer`. | **Phase 1–2 (first kind).** Build Qt-free C++20 `nodetool_workflow_core` + TS parity engine. Migrate `nodetool-node-editor`, Web `NodeStore`, and MCP `ui_*` tools. Retire `EditorMcpHost`. |
| `timeline` | `timeline_sequences`, `timeline_sequence_versions` | Present (`revision INT DEFAULT 0`) | `save.ts` + optional `timeline-document-service` (`Checkpoint.h`) | `timeline-document-service` (`Session.h`, 64 entries) when attached, else `TimelineModel` (`QUndoStack`) and `TimelineStore.ts` (`temporal`). | C++: `timeline_edit_core` (canonical commands across registrars in `Registrars.cmake`). TS: `web/src/stores/timeline/TimelineStore.ts`. | `timeline_edit_core` links `Qt6::Core` + `immer` + `nodetool_timeline_scene` (no GUI, no QtNetwork, no FFmpeg). Uses Qt value types (`QString`, `QJson*`, `QHash`, `QSet`, `QUuid`) in `TimelineSchema.h` (generated by `generate:timeline-cpp`) and registrars. `main.cpp`/`Checkpoint.h` add `Qt6::Network`/`QCoreApplication`/`QLockFile`/`QSaveFile`. | **Phase 4.** Re-target `generate:timeline-cpp` and `timeline_edit_core` from Qt value types to `std::string`/`nlohmann::json`/`std::unordered_map` (`nodetool_timeline_core`). Fold into `nodetool-daemon`. Retire `timeline-document-service` and `documents.draft-assets.v1`. |
| `script` | `scripts` (no version table) | Missing | `save.ts` + optional `timeline-document-service --script` | `timeline-document-service` (optional), Web `ScriptStore.ts` (`documentHistory.ts`, limit 100, 500ms coalesce). | C++: `native/script/src/ScriptAuthoring.cpp`. TS: `web/src/stores/script/ScriptStore.ts`. | `nodetool_script_authoring` links `Qt6::Core` only (`QJsonObject`, `QJsonArray`, `QString`, `QUuid`, `QUrl`, `QRegularExpression`). | **Phase 3.** Port `ScriptAuthoring.cpp` ops to Qt-free `nodetool_script_core` (`nlohmann::json`). Keep thin Qt wrapper for `NodeTool.Script` QML. Fold into `nodetool-daemon`. |
| `storyboard` | `storyboards` (no version table) | Present (`revision INT DEFAULT 0`) | `save.ts` + optional `timeline-document-service --storyboard` | `timeline-document-service` (`moveShot` only), Web `StoryboardStore.ts` (`documentHistory.ts`, limit 100), Native `StoryWorkspace.cpp`. | C++: `native/storyboard/src/StoryDrafts.cpp`. TS: `web/src/stores/storyboard/StoryboardStore.ts`. | `StoryDrafts.{h,cpp}` uses `Qt6::Core` value types only (`QJsonObject`, `QJsonValue`, `QString`, `QHash`, `QSet`). | **Phase 3.** Port all `StoryDrafts.cpp` ops to Qt-free `nodetool_storyboard_core` (`nlohmann::json`). Keep thin Qt wrapper for `StoryWorkspace`. Fold into `nodetool-daemon`. |
| `sketch` (`image_document`) | `image_documents`, `image_document_versions` | Present (`revision INT DEFAULT 0`) | `save.ts`, `.sketch.ora` zip sync | Web `web/src/components/sketch/state/slices/historySlice.ts` (delta layer snapshots, `MAX_HISTORY_SIZE = 30`). | TS: `packages/image-editor/src/`, `web/src/components/sketch/state/`, `packages/agents/src/capabilities/sketches.ts`. | None (pure TS/Web). | **Phase 5.** Uniform `documents.commitPatch` path on `DocumentBackend`. Keep raster layer blobs asset-referenced rather than inlined in undo rows. |
| `application` | `applications`, `application_versions` | Missing | `save.ts`, `Apps/<name>.app.json` | Web `ApplicationAppBuilder.tsx` (Puck internal history, not shared with `AppDocMeta`). | TS: `packages/app-runtime/src/doc-ops.ts` (operations, resources, variables) + Puck UI tree mutations. | None (pure TS/Web). | **Phase 5.** Uniform `documents.commitPatch` path on `DocumentBackend` unifying Puck UI tree and `AppDocMeta` into one revision and undo timeline. |
| `jsscript` | `js_scripts`, `js_script_versions` | Missing | `save.ts`, `JsScripts/<name>.jsscript.json` | Web `JsScriptStore.ts` (`documentHistory.ts`, limit 100) + Monaco local undo. | TS: `web/src/stores/jsScript/JsScriptStore.ts`, `packages/protocol/src/api-schemas/js-scripts.ts`. | None (pure TS/Web). | **Phase 5.** Uniform `documents.commitPatch` path with 500ms `groupId` coalescing for code typing. |
| `game` | `games`, `game_draft_changes` | Missing (`draft_updated_at`, `draft_version_id`) | Workspace files under `source_root/` + `games` / `game_draft_changes` rows | Web `GameDraftStore.ts` (`GameCommand` with `ops` + `inverseOps`) backed by `game_draft_changes` (`before_digest`). | TS: `packages/game-runtime/src/document-ops.ts` (2D), `document-ops3d.ts` (3D). C++ runtime in `native/game/` (separate worker). | None in daemon (`native/game` is independent C++/Luau/Jolt worker). | **Phase 5.** Add integer `revision` to `games`, unify `game_draft_changes` into `document_undo_entries` (`payload_format = 'ops'` / `'snapshot_ref'`), emit `ChangeEvent` deltas. |
| `model3d` | `nodetool_assets` (`model/gltf-binary`, `model/gltf+json`) | Missing | Asset bytes in project folder (`.glb`/`.gltf`) via `AssetBackend` | Web `Model3DEditor.tsx` (local React/Three.js state, no shared undo). | TS: `packages/model3d/src/operations.ts` shared by `Model3DEditor.tsx` and `packages/agents/src/capabilities/model3d.ts`. | None (pure TS/Web + Blender headless render). | **Phase 5.** Asset-backed `DocumentBackend` adapter: add `revision` to `nodetool_assets`, store `model3d` ops + content-addressed blob inverse refs in `document_undo_entries`. |
| `text-document` | `nodetool_assets` (`text/markdown`, `.md`, `.txt`, `.csv`), `text_document_versions` | Missing | `AssetBackend` + `daemon-text-documents.ts` (`rows.write` + staged file) | Web `TextDocumentEditor.tsx` (`useMonacoHistory`, tab-local). | TS: `TextDocumentEditor.tsx`, `packages/asset-services/src/text-documents.ts`. | None (pure TS/Web). | **Phase 5.** Range/line text-patch ops committed via `documents.commitPatch` with compact unified-diff inverses in `document_undo_entries` and `text_document_versions` checkpoints. |

## Implementation Decisions

### D1 — Schema & Undo Model

#### 1. Monotonic integer `revision` on every document table

`timeline_sequences`, `image_documents`, and `storyboards` already declare `revision INTEGER NOT NULL DEFAULT 0`. Add the identical column (`revision INTEGER NOT NULL DEFAULT 0`) to the remaining six tables (covering the other seven document kinds) in one Drizzle + SQLite + PostgreSQL migration (`packages/models/src/migrations/versions.ts`, `packages/models/src/schema/`, `packages/models/src/schema-pg/`, `packages/models-core/src/schema/{workflows,assets}.ts`, `packages/database-postgres/src/index.ts`, and `native/daemon/server/descriptors.json`):

- `nodetool_workflows`
- `scripts`
- `applications`
- `js_scripts`
- `games`
- `nodetool_assets` (used by `model3d` and `text-document`, and incremented on document-backed byte edits)

Every accepted write (live op, batch, undo, redo, or legacy `saveDocument`) atomically increments `revision = revision + 1` and updates `updated_at` in the same database transaction.

#### 2. `document_undo_entries` table (SQLite + PostgreSQL parity)

Add `document_undo_entries` to both `packages/models/src/schema/document-undo-entries.ts` (SQLite) and `packages/models/src/schema-pg/document-undo-entries.ts` (PostgreSQL), plus `descriptors.json`:

```sql
CREATE TABLE IF NOT EXISTS document_undo_entries (
  id TEXT PRIMARY KEY,                      -- 32-hex generated id
  kind TEXT NOT NULL,                       -- workflow | timeline | script | storyboard | sketch | application | jsscript | game | model3d | text-document
  document_id TEXT NOT NULL,                -- canonical 32-hex document or asset id
  user_id TEXT NOT NULL,                    -- document owner id (R8 tenant scope)
  seq INTEGER NOT NULL,                     -- monotonic per (kind, document_id), starting at 1
  state TEXT NOT NULL,                      -- 'applied' (undo stack) | 'undone' (redo stack)
  group_id TEXT,                            -- optional coalescing key (e.g. typing or slider burst within 500ms)
  mutation_id TEXT,                         -- 32-hex mutation id from the originating request
  base_revision INTEGER NOT NULL,           -- document revision before this entry
  result_revision INTEGER NOT NULL,         -- document revision produced by this entry
  label TEXT NOT NULL DEFAULT '',           -- human-readable label (<= 128 chars) for UI Undo/Redo text
  actor_instance TEXT NOT NULL DEFAULT '',  -- writerInstance (client/agent session id)
  payload_format TEXT NOT NULL,             -- 'delta' | 'ops' | 'snapshot_ref'
  forward_payload TEXT NOT NULL,            -- JSON: forward delta, canonical ops array, or blob ref
  inverse_payload TEXT NOT NULL,            -- JSON: inverse delta, inverse ops array, or blob ref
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

Undo and redo mechanics inside one write transaction:

- **Apply op / batch**: Delete all rows where `(kind, document_id)` has `state = 'undone'` (clears redo branch). If `group_id` matches the highest `'applied'` row for the same `actor_instance` within `500 ms` (`COALESCE_WINDOW_MS`), update that row in place (preserving its original `inverse_payload` and `base_revision`, composing its `forward_payload` to the net delta, updating `result_revision` and `created_at`). Otherwise insert a new `'applied'` row with `seq = COALESCE(MAX(seq), 0) + 1`.
- **Undo**: Select the `'applied'` row with maximum `seq`. Apply `inverse_payload` to the current document, increment document `revision`, flip the row's `state` to `'undone'`, and broadcast the resulting delta.
- **Redo**: Select the `'undone'` row with minimum `seq`. Apply `forward_payload` to the current document, increment document `revision`, flip the row's `state` to `'applied'`, and broadcast the resulting delta.
- **Retention bounds**: After each insert, prune the oldest `'applied'` rows exceeding either the per-kind entry cap (`100` default, `30` for `sketch` when raster metadata is large) or the per-document undo byte budget (`16 MiB`), always retaining at least the newest 1 entry. Deleting a document deletes its `document_undo_entries` in the same transaction (added to `descriptors.json` `cascadeDelete` and Drizzle delete helpers).

#### 3. Interaction with `document_mutations` and version snapshot tables

- **`document_mutations` extension**: Add `result_revision INTEGER NOT NULL DEFAULT 0` and `request_hash TEXT` (SHA-256 hex of canonical request fields excluding transport metadata) to `document_mutations` (SQLite + PostgreSQL + `descriptors.json`). Keep the last 128 mutation receipts per document (matching `timeline-document-service`'s `m_recent` bound). On retry:
  - Same `mutation_id` + matching `request_hash` -> return `{ replayed: true, revision: result_revision, updatedAt: result_updated_at }` without mutating state or emitting a duplicate event.
  - Same `mutation_id` + differing `request_hash` -> refuse with `MUTATION_ID_REUSED` (HTTP `409` / wire `conflict`).
- **Version snapshot tables** (`nodetool_workflow_versions`, `timeline_sequence_versions`, `image_document_versions`, `js_script_versions`, `application_versions`, `text_document_versions`): These remain long-lived milestone history (explicit `checkpoint`, 5-minute `autosave` cadence, `keepPrevious` cross-writer protection on legacy full-document saves, and `restore` backups). Restoring an older version still inserts a pre-restore version row and now also pushes one reversible entry onto `document_undo_entries` so an accidental restore can be undone with Cmd+Z.

---

### D2 — `DocumentBackend` & Wire Protocol (`documents.live.v1`)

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
  readonly scope?: ProjectScope;
}

export interface DocumentMutationOutcome {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly baseRevision: number;
  readonly revision: number;
  readonly rebasedFrom?: number;
  readonly updatedAt: string;
  readonly delta: DocumentDelta;
  readonly history: DocumentHistorySummary;
  readonly idMap?: Readonly<Record<string, string>>;
  readonly replayed: boolean;
}

export interface DocumentBackend {
  getSnapshot(req: { userId: string; kind: LiveDocumentKind; id: string; scope?: ProjectScope }): Promise<DocumentSnapshotResult>;
  getDeltasSince(req: { userId: string; kind: LiveDocumentKind; id: string; fromRevision: number; scope?: ProjectScope }): Promise<DocumentDeltasSinceResult>;
  applyOp(req: ApplyDocumentOpRequest): Promise<DocumentMutationOutcome>;
  applyBatch(req: ApplyDocumentBatchRequest): Promise<DocumentMutationOutcome>;
  undo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome>;
  redo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome>;
  checkpoint(req: DocumentCheckpointRequest): Promise<DocumentCheckpointOutcome>;
  saveLegacy(req: SaveDocumentRequest): Promise<SaveDocumentResult>;
}
```

Process-wide routing (`packages/websocket/src/lib/document-backend.ts`, enforcing rule R8):

1. **`DaemonDocumentBackend`**: Selected only when `selectServerDatabaseBackend()` returns `"daemon"` and `userId === LOCAL_DAEMON_OWNER_ID` (`"1"`). Connects with a dedicated trusted `DaemonClient` (`identity: { kind: "trusted", name: "nodetool-server-documents" }`) requiring capability `documents.live.v1` (plus `changes.v1`, `rows.read.v1`, `store.generic.v1`). Uses the same §6.5 `retire` upgrade handoff and whole-backend fallback to `WorkspaceDocumentBackend` as `AssetBackend` Q3 if an older daemon binary lacks `documents.live.v1`.
2. **`WorkspaceDocumentBackend`**: Selected for NodeTool Cloud, PostgreSQL/Supabase, multi-tenant servers, `:memory:` SQLite, `NODETOOL_DAEMON=0`, or any `userId !== LOCAL_DAEMON_OWNER_ID`. Contains zero daemon imports. Locks the document row via `lockDocumentRow` (`SELECT ... FOR UPDATE` on Postgres, immediate tx on SQLite), verifies `hasDocumentRole(kind, row, userId, "editor")` and `ProjectScope`, executes the TypeScript op reducer, updates `document_undo_entries` and `document_mutations`, syncs `Workspace` files, and publishes delta events onto `ResourceChangeBus`.

#### 2. Daemon wire RPCs (`documents.live.v1`)

Add capability `wire::capability::kDocumentsLive = "documents.live.v1"` (`native/daemon/wire/include/nodetool/daemon/wire/messages.h`) and register these methods in `native/daemon/server/grants.cpp`:

| Wire Method | Class | Grant Rule | Scope Rule | Behavior |
| --- | --- | --- | --- | --- |
| `documents.getSnapshot` | `ProjectScoped` | `DocumentsRead` | `OperationInput` | Read-lane (`ReadStore`). Returns document, integer `revision`, `updatedAt`, `schemaVersion`, `history`, and current `Feed::cursor()`. |
| `documents.getDeltasSince` | `ProjectScoped` | `DocumentsRead` | `OperationInput` | Read-lane. Returns ordered deltas for `(fromRevision, currentRevision]` from `document_undo_entries` if contiguous, else `{ fullReloadRequired: true }`. |
| `documents.applyOp` | `ProjectScoped` | `DocumentsWrite` | `OperationInput` | Write-lane (`GenericWriteStore`). Validates CAS, idempotency, optional `requiresMutationId`, executes op core, writes row + undo entry + mutation receipt, schedules debounced file sync, emits `ChangeEvent` with delta. |
| `documents.applyBatch` | `ProjectScoped` | `DocumentsWrite` | `OperationInput` | Write-lane. Runs 1..64 ops against an in-memory working copy, commits net state as 1 revision and 1 undo entry, or rejects atomically with `failedIndex`. |
| `documents.commitPatch` | `ProjectScoped` | `DocumentsWrite` | `OperationInput` | Write-lane (TrustedOnly or `DocumentsWrite` for JS-authored kinds in D5). Atomically applies a caller-validated document replacement/patch with explicit `expectedRevision`, `forwardPayload`, `inversePayload`, and `delta` under `writer.lock`. |
| `documents.undo` | `ProjectScoped` | `DocumentsWrite` | `OperationInput` | Write-lane. Pops top `'applied'` undo entry, applies inverse, increments `revision`, emits delta. |
| `documents.redo` | `ProjectScoped` | `DocumentsWrite` | `OperationInput` | Write-lane. Reapplies lowest `'undone'` entry, increments `revision`, emits delta. |
| `documents.checkpoint` | `ProjectScoped` | `DocumentsWrite` | `OperationInput` | Write-lane. Writes version snapshot row (`manual` or `checkpoint`) and flushes project folder file synchronously. |

#### 3. Incremental `changes.subscribe` deltas and backward compatibility

- Extend `wire::Revision` (`messages.h`) with `std::optional<std::int64_t> rev` (the monotonic integer revision).
- Extend `wire::ChangeEvent` with optional fields: `baseRev` (`int64_t`), `mutationId` (`string`), `delta` (`nlohmann::json`), `history` (`nlohmann::json`), and `deltaOmitted` (`bool`).
- **Frame header budget (N25)**: `wire::kMaxHeaderBytes` is 1 MiB. When a serialized `delta` exceeds `256 KiB`, the daemon sets `deltaOmitted: true` and omits `delta` from the `ChangeEvent` header. Subscribers seeing `deltaOmitted: true` or a revision gap (`event.baseRev != localRevision`) call `documents.getDeltasSince(localRevision)` or fall back to `documents.getSnapshot`.
- **Legacy `documents.save` / `rows.write` compatibility**: Existing callers (`saveDocument`, `rows.write`, `cli-*`) keep working unchanged. Any `rows.write` updating a document table row automatically bumps `revision = revision + 1`, emits `ChangeEvent` with `deltaOmitted: true`, and (when `recordUndo` is not false) appends a whole-document diff undo entry so legacy writes never corrupt the revision sequence.
- **Error mapping**: Mirrors `AssetBackend` (`CONFLICT` -> HTTP `409` with `{ currentRevision, currentUpdatedAt, code: "revision_conflict" | "mutation_id_reused" | "dependency_failed" }`, `BAD_REQUEST` -> `400` with `{ failedIndex }`, `NOT_FOUND` -> `404`, `FORBIDDEN` -> `403`).

---

### D3 — Folding `timeline-document-service` into `nodetool-daemon`

#### 1. Verified Qt-dependency audit

Inspecting `native/timeline/CMakeLists.txt`, `native/timeline/src/documentservice/`, `native/script/CMakeLists.txt`, and `native/storyboard/src/StoryDrafts.{h,cpp}` shows two distinct layers of Qt coupling:

1. **Transport, event loop, and checkpointing (removable)**: `documentservice/main.cpp`, `Checkpoint.h`, and `SharedEndpoint.h` use `QCoreApplication`, `QTcpServer`, `QTcpSocket`, `QLockFile`, `QSaveFile`, `QTimer`, `QSocketNotifier`, `QMetaObject`, and `QCommandLineParser`. None of this code is needed once live sessions run inside `nodetool-daemon`, which already owns wire v2 sockets, `WriterLock`, SQLite transactions, and `Feed`.
2. **Domain models and reducers (Qt6::Core value types only, zero GUI/FFmpeg/QtNetwork)**:
   - `nodetool_script_authoring` (`native/script/src/ScriptAuthoring.cpp`): uses `QJsonObject`, `QJsonArray`, `QString`, `QUuid`, `QRegularExpression`.
   - `StoryDrafts.cpp` (`native/storyboard/src/StoryDrafts.cpp`): uses `QJsonObject`, `QJsonValue`, `QString`, `QHash`, `QSet`.
   - `timeline_edit_core` (`native/timeline/CMakeLists.txt`): links `nodetool_timeline_scene`, `immer`, and `Qt6::Core` only (no GUI, no FFmpeg, no QtNetwork). Its generated `TimelineSchema.h` (from `generate:timeline-cpp`) and registrars in `Registrars.cmake` use `QString`, `QJsonObject`, `QJsonArray`, `QJsonValue`, `QHash`, `QSet`, and `QUuid` alongside `immer::box` / `immer::flex_vector`.

**Hard constraint**: `nodetool-daemon` must remain 100% Qt-free (`native/daemon/server/CMakeLists.txt`). Linking `Qt6::Core` into `nodetool-daemon` would break `@nodetool-ai/daemon-<target>` packaging (`GLIBC <= 2.28`, `linux-arm64` support, small standalone binary footprint) and tie the resident datastore daemon to Qt 6.12.

#### 2. Concrete Qt-decoupling plan

Extract three Qt-free C++20 static libraries under `native/document-cores/` that depend only on the C++20 standard library, `nlohmann::json`, and `immer` (already header-only in `native/cmake/Immer.cmake`):

1. **`nodetool_script_core`** (Phase 3): Port the authoring operations in `ScriptAuthoring.cpp` and `documentservice/Script.h` (`deltaTo`, `validPayload`) to `nlohmann::json` + `std::string`. Keep a thin Qt adapter in `native/script/src/ScriptAuthoring.cpp` converting `QJsonObject <-> nlohmann::json` so QML tests and `nodetool-timeline` continue calling `nt::script::*` unchanged.
2. **`nodetool_storyboard_core`** (Phase 3): Port all operations in `StoryDrafts.cpp` (not just `moveShot`) and `Storyboard::deltaTo` to `nlohmann::json` + `std::string`. Keep a thin Qt adapter in `native/storyboard/src/StoryDrafts.cpp`.
3. **`nodetool_timeline_core`** (Phase 4):
   - Extend the `generate:timeline-cpp` code generator to emit `TimelineSchemaCore.h` using `std::string`, `nlohmann::json`, `immer::box`, and `immer::flex_vector` (replacing `QString`, `QJsonObject`, `QJsonArray`, `QJsonValue`).
   - Port `timeline_edit_core` (the registrars in `Registrars.cmake`, `CommandCatalogue.h`, `Delta.h`, `ApplyDelta.h`, `DocumentEdit`, `DocumentDiff`, and validation) to `nodetool_timeline_core` using `std::string`, `std::unordered_map`, `std::unordered_set`, and `nlohmann::json`. Preserve `allowIndependent` disjoint-domain rebase (`markers` vs `clips`) and `requiresMutationId` semantics verbatim inside `nodetool-daemon`'s `documents.applyOp` handler.
   - Keep `nodetool-timeline` UI compiling via a thin adapter converting `TimelineSchemaCore` <-> Qt view models (or updating `nodetool-timeline` to consume `nodetool_timeline_core` directly, eliminating double JSON serialization on deltas).
   - Validate behavioral parity by running the existing `timeline-ops` differential conformance suite (`native/timeline/scripts/op-conformance.mjs`) and the `tst_timeline_document_*` protocol test suites in `native/timeline/CMakeLists.txt` adapted to `nodetool-daemon`'s `documents.live.v1` before retiring `timeline-document-service`.

#### 3. Clean retirement of `timeline-document-service`, `Checkpoint.h`, and `documents.draft-assets.v1`

Once Phase 4 passes conformance:

- Delete `timeline-document-service` from `native/timeline/CMakeLists.txt`, `scripts/release/native-services.mjs`, `@nodetool-ai/native-runtime-<target>`, and `@nodetool-ai/service-runtime`.
- Delete `native/timeline/src/documentservice/{main.cpp, Checkpoint.h, SharedEndpoint.h}`, `packages/document-services/src/native-session.ts`, and `packages/websocket/src/lib/native-document-sessions.ts`.
- Retire `documents.draft-assets.v1` (`DraftAssetReferences` in `native/daemon/server/asset_reference_store.{h,cpp}`, `documents.draft.register` / `documents.draft.release` in `grants.cpp`). Because live edits commit directly to SQLite rows and `document_undo_entries`, `requireAssetsUnreferenced` automatically protects every asset referenced by either the live document or any retained undo entry without ephemeral connection-pinned draft handles.

---

### D4 — First Migrated Kind: `workflow` (`nodetool-node-editor` + Web + MCP)

`workflow` is the first new kind migrated to `documents.live.v1` because it has no existing `timeline-document-service` dependency and immediately eliminates the 3-way reducer duplication across `WorkflowDocument.cpp`, `NodeStore.ts`, and `workflow-document-tools.ts`.

#### 1. Canonical Workflow Operation Set

Define one typed discriminated union in `packages/protocol/src/document-ops/workflow.ts` and implement the identical pure reducer in both TypeScript (`@nodetool-ai/document-services/ops/workflow`) and Qt-free C++20 (`native/document-cores/workflow/`, `nodetool_workflow_core`):

| Category | Canonical Ops | Notes & Alignment |
| --- | --- | --- |
| Nodes | `addNode`, `removeNodes`, `moveNodes`, `renameNode`, `setProperty`, `removeProperty`, `setNodeField`, `setDisabled`, `setComment`, `setCommentColor`, `setGroupColor`, `paste` | Covers every `WorkflowDocument.cpp` node verb plus `ui_add_node`, `ui_update_node_data`, `ui_delete_node`, `ui_move_node`, `ui_set_node_title`. `moveNodes` accepts `{ positions: Record<id, {x,y}>, space: "relative" \| "absolute" }`. |
| Connections | `addEdge`, `removeEdge`, `reconnectEdge`, `insertReroute`, `addLink`, `linkNodes`, `removeLink` | Covers `ui_connect_nodes`, `ui_delete_edge`, and native reroute/link ops. Replaces existing single-value input edge atomically and rejects cycles (loop-feedback ports excluded). |
| Grouping | `groupNodes`, `ungroupNodes`, `detachNodes` | Returns generated group ID in `idMap.group`. |
| Dynamic ports & subgraphs | `addDynamicInput`, `renameDynamicInput`, `removeDynamicInput`, `setDynamicInputType`, `addDynamicOutput`, `renameDynamicOutput`, `removeDynamicOutput`, `setChildGraph`, `setChildSnapshot`, `patchChatData` | Preserves unknown keys on nodes/edges verbatim. |
| Metadata & escape hatch | `setWorkflowMeta` (`name`, `description`, `tags`, `settings`, `access`), `replaceGraph` | `replaceGraph` handles workflow import, auto-layout, and template loading as one undoable step. |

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
- **Typing bursts**: Editing a node title, comment, or string property passes a deterministic `groupId` (such as `"prop:<nodeId>:<propName>"`). The backend folds consecutive updates with the same `(actor_instance, groupId)` within `500 ms` into one undo entry.

#### 3. Shared undo/redo across Web, Native Node Editor, and MCP

- **Native Node Editor (`native/node-editor/`)**:
  - `WorkflowDocument` delegates mutations on daemon-backed workflows to `documents.applyOp` / `documents.applyBatch`, and delegates `undo()` / `redo()` to `documents.undo` / `documents.redo`. `QUndoStack` remains only for unbound offline `--file` scratch mode.
  - `WorkflowStore` replaces its 2000ms debounced full-snapshot autosave and `WorkflowMerge` conflict state machine with a `changes.subscribe` delta consumer that patches `WorkflowDocument` in place by node/edge ID while preserving canvas viewport, selection, and in-flight drag overlays.
- **Web UI (`web/src/stores/NodeStore.ts`)**:
  - For server-backed workflows, removes `temporal` (zundo) undo wrapping and `workflowMerge.ts` autosave conflict merging. Cmd+Z / Cmd+Shift+Z invoke `documents.undo` / `documents.redo` via tRPC (`workflows.liveOp` / `workflows.liveUndo` / `workflows.liveRedo`), and incoming `ResourceChangeBus` deltas patch ReactFlow `nodes`/`edges` without resetting `viewport`.
- **Agents & MCP (`packages/agents/src/capabilities/ui.ts`)**:
  - `ui_add_node`, `ui_connect_nodes`, `ui_update_node_data`, `ui_delete_node`, `ui_delete_edge`, `ui_move_node`, `ui_set_node_title`, and `ui_apply_graph_patch` translate directly into `DocumentBackend.applyOp` / `applyBatch` (wrapping `ui_apply_graph_patch` as one atomic batch labeled `"Agent edit"`).
  - `ui_get_graph` reads `DocumentBackend.getSnapshot`, returning the integer `revision` (alongside `document_revision` for backward compatibility).
  - `EditorMcpHost` (`native/node-editor/src/mcp/EditorMcpHost.{h,cpp}`) and `EditorMcpProxy` are retired because every `workflow.*` tool and `run_workflow` now run headlessly through the single `nodetool` MCP server.

---

### D5 — Remaining Document Kinds (`sketch`, `game`, `application`, `jsscript`, `model3d`, `text-document`)

Rewriting six TypeScript-only editors in C++ inside `nodetool-daemon` would duplicate large domain libraries (`@nodetool-ai/image-editor`, `@nodetool-ai/game-runtime`, `@nodetool-ai/app-runtime`, `@nodetool-ai/model3d`) with no native Qt consumer. Instead, all six use the uniform `documents.commitPatch` path on `DocumentBackend`:

1. **Single reducer in TypeScript, atomic commit in `DocumentBackend`**:
   - On local hosts, the Node server (or CLI/MCP host) validates and executes the existing TypeScript op engine (`packages/game-runtime/src/document-ops{,3d}.ts`, `packages/app-runtime/src/doc-ops.ts`, `packages/model3d/src/operations.ts`, `packages/image-editor`, `packages/protocol/src/api-schemas/js-scripts.ts`, `packages/asset-services/src/text-documents.ts`) against the loaded document at `expectedRevision`, produces `(nextDocument, forwardPayload, inversePayload, delta)`, and submits one atomic `documents.commitPatch` RPC to `nodetool-daemon`.
   - `nodetool-daemon` executes `documents.commitPatch` under `writer.lock`: verifies `revision == expectedRevision`, checks `mutationId` idempotency, writes the updated row (or staged asset/workspace file via `file_batch`), inserts the `document_undo_entries` row, increments `revision`, and broadcasts `ChangeEvent` with `delta` and `history` to all subscribers.
   - `documents.undo` and `documents.redo` for these kinds apply stored JSON merge-patch / inverse-op / blob-ref payloads directly (for `sketch`, `application`, `jsscript`, `text-document`, `model3d`) or dispatch the inverse through `WorkspaceDocumentBackend` / daemon patch applier, giving every kind shared undo/redo and live deltas across Web, CLI, and MCP without C++ rewrites.
2. **Binary and large-blob discipline**:
   - **`sketch`**: Raster layer pixel payloads stay stored as content-addressed blobs or asset IDs (`serializedLayerData` references). `document_undo_entries` stores layer structure diffs and blob ID swaps (`payload_format = 'delta'`), keeping undo rows small and bounded.
   - **`game`**: Unifies existing `game_draft_changes` (`before_digest` -> `source_root/drafts/<digest>.json`) with `document_undo_entries` (`payload_format = 'ops'` for small edits, `'snapshot_ref'` for structural/prefab replacements) and adds integer `revision` to `games`.
   - **`model3d`**: Stores `.glb`/`.gltf` scene bytes via `AssetBackend` (`nodetool_assets`) and records `model3d` ops (`packages/model3d/src/operations.ts`) plus previous content-hash blob refs in `document_undo_entries`, so Web `Model3DEditor` and headless `edit_model3d` share one live revision and undo stack.
   - **`text-document`**: Commits line/range patches (`{ startLine, endLine, text }`) with compact unified-diff inverses in `document_undo_entries`, keeping `text_document_versions` for explicit/interval/pre-agent snapshots.

---

### D6 — MCP Consolidation

Today, `packages/websocket/src/mcp-client-config.ts` and `packages/cli-mcp/src/commands/timeline-relay.ts` manage three separate MCP server entries: `nodetool`, `nodetool-timeline`, and `nodetool-node-editor`.

#### 1. Tool classification and migration target

| Tool Surface | Current Owner | Target Owner | Notes |
| --- | --- | --- | --- |
| Workflow read/edit/undo + `run_workflow` | `EditorMcpHost` (`nodetool-node-editor`) + `mcp-agent-tools.ts` (`nodetool`) | **`nodetool` MCP (headless)** | Uses `DocumentBackend` (`workflow` live ops) + workflow runner. Zero GUI dependency. |
| Timeline / Script / Storyboard read/edit/undo | `TimelineMcpHost` (`nodetool-timeline`) + `mcp-agent-tools.ts` | **`nodetool` MCP (headless)** | Uses `DocumentBackend` (`nodetool-daemon` locally, `WorkspaceDocumentBackend` on cloud). Zero GUI dependency. |
| Assets, Entities, Generations, Providers | Duplicated in `TimelineMcpStore` / `TimelineMcpProxy` / `EditorMcpProxy` / `mcp-agent-tools.ts` | **`nodetool` MCP (headless)** | Uses unified `AssetBackend` and server provider registry. Removes `TimelineMcpProxy` and `EditorMcpProxy`. |
| Timeline frame capture (`capture_frame`, `preview_timeline_frame`) | `TimelineMcpHost` (requires open Qt window) | **`nodetool` MCP -> `nodetool-timeline-render`** | Delegates to headless `nodetool-timeline-render stills` / `frame-server` (per [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md)). |
| Viewport/focus hints (`ui_focus_nodes`, `ui_timeline_seek`, `ui_switch_tab`) | `EditorMcpHost` / `TimelineMcpHost` | **Optional `ui_hint` feed event** | Non-mutating advisory event on `changes.subscribe` that an open GUI may follow, and a no-op when no GUI is open. |
| Automated GUI driving (`ui_tree`, `ui_click`, `ui_screenshot`, `ui_wait`) | `TimelineMcpUi` (`NT_UI_CONTROL=1`) | **Internal dev/CI QA runner only** | Never registered in user MCP configs or shipped in npm packages. |

#### 2. Explicit retirement criteria for `nodetool-mcp-relay`

1. **Retire `nodetool-node-editor` entry (end of Phase 2)**: Once `workflow` live ops, shared undo/redo, and headless `run_workflow` pass conformance on `nodetool` MCP, delete `native/node-editor/src/mcp/EditorMcpHost.{h,cpp}` and `EditorMcpProxy.{h,cpp}`, remove `--node-editor` from `packages/cli-mcp/src/commands/mcp.ts` and `timeline-relay.ts`, and teach `nodetool mcp install` to clean up stale `nodetool-node-editor` entries from Claude Code, Codex, OpenCode, and Antigravity configs.
2. **Retire `nodetool-timeline` entry and `nodetool-mcp-relay` binary (Phase 6)**: Permitted only when both preconditions hold: (a) Phase 4 has folded `timeline`/`script`/`storyboard` into `nodetool-daemon`, and (b) `nodetool-timeline-render` ships headless frame capture on all supported targets. Then remove `TimelineMcpHost`, `TimelineMcpStore`, `TimelineMcpProxy`, `TimelineMcpGenerate`, `packages/cli-mcp/src/commands/timeline-relay.ts`, and drop `nodetool-mcp-relay` from `@nodetool-ai/daemon-<target>` in `scripts/release/native-services.mjs`. Keep `TimelineMcpUiServer` strictly behind `NT_UI_CONTROL=1` in dev/CI builds.

---

### D7 — Phased Rollout Plan

Each phase ships as one or more self-contained PRs that keep existing clients and CI suites green:

| Phase | Scope | Deliverables | Exit Gate |
| --- | --- | --- | --- |
| **Phase 0** | Schema & `DocumentBackend` foundation | Add `revision` column to the remaining 6 tables, `document_undo_entries`, and `document_mutations.{result_revision,request_hash}` across SQLite, PostgreSQL, and `descriptors.json`. Add `@nodetool-ai/document-services/backend` (`DocumentBackend` interface, `WorkspaceDocumentBackend`, `DaemonDocumentBackend` skeleton) and conformance suite. | Migrations pass SQLite + Postgres tests. Existing `DOCUMENT_SAVE_CONTRACT` stays green. |
| **Phase 1** | Daemon `documents.live.v1` + `workflow` op core | Add Qt-free C++20 `nodetool_workflow_core` + TS workflow op reducer + daemon `documents.{getSnapshot,getDeltasSince,applyOp,applyBatch,commitPatch,undo,redo,checkpoint}` RPCs + extended `ChangeEvent` deltas + `grants.cpp` rules. | Differential C++/TS conformance suite passes across the canonical workflow ops. Loopback daemon tests pass. |
| **Phase 2** | Migrate `workflow` surfaces + retire `EditorMcpHost` | Wire `packages/agents/src/capabilities/ui.ts`, `packages/websocket` tRPC routes, Web `NodeStore.ts` (drag-preview -> atomic batch, drop `temporal`), and Native `nodetool-node-editor` (`WorkflowDocument`/`WorkflowStore`). Delete `EditorMcpHost` and retire `nodetool-node-editor` MCP entry. | Cross-client Web + Native + MCP undo/redo E2E passes. `nodetool` MCP edits and runs workflows with zero GUI open. |
| **Phase 3** | Fold `script` & `storyboard` into `nodetool-daemon` | Port `ScriptAuthoring.cpp` and `StoryDrafts.cpp` into Qt-free `nodetool_script_core` and `nodetool_storyboard_core`. Wire into `nodetool-daemon`, `WorkspaceDocumentBackend`, Web `ScriptStore`/`StoryboardStore`, and Native `nodetool-timeline` script/storyboard views. | Existing `tst_document_script` and `tst_document_storyboard` suites pass against `nodetool-daemon` + `WorkspaceDocumentBackend`. |
| **Phase 4** | Port `timeline_edit_core` to Qt-free C++20 + retire `timeline-document-service` | Re-target `generate:timeline-cpp` and `timeline_edit_core` to Qt-free `nodetool_timeline_core`. Wire into `nodetool-daemon`, `nodetool-timeline`, and Web `TimelineStore`. Delete `timeline-document-service`, `Checkpoint.h`, `SharedEndpoint.h`, `native-session.ts`, `native-document-sessions.ts`, and `documents.draft-assets.v1`. | `timeline-ops` conformance and the `tst_timeline_document_*` suites pass on `nodetool-daemon`. `nodetool-daemon` links zero Qt libraries. |
| **Phase 5** | Remaining 6 kinds (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`) | Wire all 6 kinds through `DocumentBackend` (`documents.commitPatch` + shared `document_undo_entries` + incremental deltas + blob-safe inverse refs). | Shared `DocumentBackend` conformance suite passes for all 10 kinds on SQLite, Postgres, and loopback daemon. |
| **Phase 6** | Final MCP consolidation & `nodetool-mcp-relay` retirement | Wire `nodetool-timeline-render` headless frame capture into `nodetool` MCP, migrate `nodetool-timeline` configs to `nodetool`, remove `TimelineMcpHost` and `nodetool-mcp-relay` from release packaging. | Single `nodetool` MCP server passes full tool suite without any desktop app open. `npm run test:minimal:packed` and `npm run test:scripts` pass. |

## Testing Decisions

Mirror the `AssetBackend` conformance pattern (`npm test --workspace=@nodetool-ai/asset-services` and `npm run test:loopback --workspace=@nodetool-ai/asset-services`) and extend `packages/document-services/src/contract.ts`:

1. **Shared `DocumentBackend` conformance suite** (`packages/document-services/tests/document-backend-conformance.test.ts`): Runs the same contract table against three targets:
   - `WorkspaceDocumentBackend` on local SQLite
   - `WorkspaceDocumentBackend` on PostgreSQL (embedded/container Postgres)
   - `DaemonDocumentBackend` over live `nodetool-daemon` loopback socket
   Cases covered:
   - Monotonic `revision` increment on `applyOp`, `applyBatch`, `undo`, `redo`, and `saveLegacy`
   - Optimistic concurrency (`expectedRevision` mismatch returns `CONFLICT` with `currentRevision`, and `allowIndependent: true` timeline rebase succeeds only across disjoint `markers`/`clips` domains)
   - Idempotent `mutationId` replay (`replayed: true`, zero duplicate undo entry, zero duplicate event) and `MUTATION_ID_REUSED` rejection on payload mismatch
   - Atomic batch rollback (`applyBatch` with failing member at `failedIndex` leaves document, `revision`, and undo stack unchanged)
   - Undo/redo stack invariants (edit after undo clears redo branch, 500ms `groupId` coalescing folds into one undo step, retention cap and 16 MiB byte budget prune oldest entries cleanly)
   - `deltaOmitted: true` fallback and `getDeltasSince` catch-up when a delta exceeds 256 KiB or a client drops behind the 4096-event `Feed` ring
2. **C++ / TypeScript differential op conformance**:
   - New `workflow-ops` CLI runner (mirroring `native/timeline/scripts/op-conformance.mjs`) feeding identical randomized and edge-case op sequences to both `nodetool_workflow_core` (C++) and `@nodetool-ai/document-services/ops/workflow` (TS), asserting byte-identical normalized graphs and deltas.
   - Existing `timeline-ops`, `tst_timeline_document_*`, `tst_scriptauthoring`, and storyboard tests run against `nodetool_timeline_core`, `nodetool_script_core`, `nodetool_storyboard_core`, and live `nodetool-daemon`.
3. **Cross-client live sync & drag-batch E2E**:
   - Two simultaneous subscribers (simulating Web UI + `nodetool-node-editor` + MCP agent) editing one workflow: verify drag moves emit one atomic `moveNodes` revision, agent `ui_apply_graph_patch` appears in both subscribers and undoes from either subscriber in one Cmd+Z.
4. **R8 multi-tenant isolation & capability-gating tests**:
   - Verify `resolveDocumentBackend` never selects `DaemonDocumentBackend` on Postgres, Supabase, OIDC, `enforceAuth`, `NODETOOL_DAEMON=0`, or `userId !== "1"`.
   - Verify cross-tenant `getSnapshot`, `applyOp`, `undo`, and `redo` are refused (`404`/`403`) on `WorkspaceDocumentBackend`, and mini-app manifest sessions without `documents.write` on a kind are refused with `GrantDenied` by `nodetool-daemon`.
5. **Crash-recovery & asset-reference protection tests**:
   - Using `NODETOOL_DAEMON_TEST_HOOKS` (`crashAfterCommit`), kill `nodetool-daemon` right after SQLite commit and before project-folder file flush, then verify restart recovers the exact revision and full undo/redo stack and repairs the project-folder file on startup or replay.
   - Verify `assets.delete` returns `AssetInUseError` (`409`) when an asset is referenced by either a live uncommitted-to-file document row or a retained entry in `document_undo_entries` (replacing `documents.draft-assets.v1` coverage).

## Out of Scope

- **CRDTs or real-time character-level operational transformation (Yjs / Automerge).** Live concurrency stays linear with monotonic integer revisions, optimistic CAS, and explicit bounded rebase (`allowIndependent` for disjoint timeline domains).
- **Rewriting JS-only editors (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`) into C++.** They use `documents.commitPatch` with TypeScript reducers (D5).
- **Multi-user concurrent `nodetool-daemon` hosting.** `nodetool-daemon` remains strictly single-user local (`userId === "1"`, rule R8). Multi-user cloud workloads always run on `WorkspaceDocumentBackend` + PostgreSQL.
- **Timeline video/audio rendering architecture.** `nodetool-timeline-render` stays on its separate gated rollout track ([Native Runtime & Asset Service Architecture](../native-runtime-architecture.md)), referenced here only as the Phase 6 prerequisite for headless frame capture on `nodetool` MCP.
- **Removing local `--file` offline scratch mode from native Qt apps.** Opening an unregistered local JSON file without a daemon continues to use a thin local in-memory fallback.

## Open Questions

- **Q1 — Qt-free C++20 port of `timeline_edit_core` vs. daemon-supervised Qt worker.**
  - *Tradeoff*: Porting `generate:timeline-cpp` and `timeline_edit_core` off `Qt6::Core` value containers (`QString`, `QJson*`, `QHash`) onto `std::string`/`nlohmann::json` takes moderate Phase 4 engineering effort, but keeps `nodetool-daemon` 100% Qt-free, preserves `@nodetool-ai/daemon-<target>` (`GLIBC <= 2.28`, `linux-arm64`), and eliminates the extra process hop. Alternatively, keeping a Qt6::Core child process would avoid the port but retain a second binary, IPC latency, and the `linux-arm64` gap.
  - *Recommended default*: Port `timeline_edit_core` + `generate:timeline-cpp` to Qt-free C++20 (`nodetool_timeline_core`) verified by `timeline-ops` differential conformance.

- **Q2 — Execution site for JS-authored kinds (`sketch`, `application`, `jsscript`, `game`, `model3d`, `text-document`) in local daemon mode.**
  - *Tradeoff*: Routing those 6 kinds through TypeScript reducers + atomic daemon `documents.commitPatch` (Option A) keeps `nodetool-daemon` small and JS-free while still centralizing revisions, undo entries, locking, and delta fanout. Porting all 6 reducers to C++20 (Option B) eliminates TS execution on local CLI/native callers but duplicates six domain packages.
  - *Recommended default*: Option A (`documents.commitPatch` with atomic CAS, undo storage, and delta broadcast in `nodetool-daemon`).

- **Q3 — Project-folder file sync cadence under live op commits.**
  - *Tradeoff*: Writing project-folder JSON/ORA/MD files synchronously on every op guarantees immediate external-tool visibility but amplifies disk I/O during rapid edits. Debouncing file writes (500 ms) while committing SQLite synchronously on every op keeps edits durable across crashes with low latency, flushing immediately on `documents.checkpoint`, graceful drain, and startup dirty-file repair.
  - *Recommended default*: Synchronous SQLite commit per op + 500 ms debounced project-folder file sync + immediate flush on `documents.checkpoint` and daemon shutdown.

- **Q4 — Undo scope for multi-user cloud documents.**
  - *Tradeoff*: A single linear undo stack per document (matching `timeline-document-service`) is simple and deterministic for single-user + agent collaboration, but on shared cloud documents one collaborator's Cmd+Z could revert another collaborator's recent edit. Selective per-actor undo avoids that surprise but requires conflict-checking inverses against intervening edits.
  - *Recommended default*: Shared linear undo stack initially, recording `actor_instance` (and `actor_user_id` on cloud) on every `document_undo_entries` row, with an explicit `allowCrossUserUndo` flag on `WorkspaceDocumentBackend` so multi-user cloud UIs can warn before undoing another collaborator's edit while leaving room for selective undo later.

- **Q5 — `NodeMetadata` availability for workflow port-type validation inside `nodetool-daemon`.**
  - *Tradeoff*: `addEdge` and `reconnectEdge` check port compatibility using `NodeMetadata`, which lives in the Node server and Qt registries rather than `nodetool-daemon`. Shipping a static metadata dump in the daemon risks drift with custom node packs. Passing optional endpoint `portSchemas` hints from the caller (while `nodetool_workflow_core` unconditionally enforces all structural, ID, parent, and cycle invariants) avoids a stale daemon catalog.
  - *Recommended default*: Enforce all structural/cycle invariants unconditionally in `nodetool_workflow_core`, and accept caller-supplied `portSchemas` hints for semantic port-type validation.

- **Q6 — Handling ephemeral GUI-only commands (`ui_focus_nodes`, `ui_timeline_seek`, `ui_switch_tab`) after retiring `nodetool-mcp-relay`.**
  - *Tradeoff*: Dropping them removes agent-driven viewport navigation when someone is watching live edits. Emitting lightweight non-mutating `ui_hint` events on `changes.subscribe` preserves optional follow-along behavior in open Web and Native windows while staying a no-op when headless.
  - *Recommended default*: Emit advisory `ui_hint` events on `changes.subscribe` and retire inbound GUI MCP servers (`EditorMcpHost`, `TimelineMcpHost`), keeping `TimelineMcpUiServer` strictly behind `NT_UI_CONTROL=1` for automated QA runners.

## Related

- [Native Runtime & Asset Service Architecture](../native-runtime-architecture.md) -- Current native runtime topology, two-layer document sessions, unified `AssetBackend`, and packaging
