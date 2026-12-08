# Daemon native store: document storage and validation

This design replaces the QuickJS lane backend of the
[daemon plan](daemon.md) with C++ for documents, reads and lifecycle. It is
decision Q25 in [section 13](daemon.md#13-decisions-after-review), and it
merges steps S8 and S9.

The local daemon serves one user from SQLite and runs writes on one serial
lane. It owns structural validity, project scope, concurrency control,
durability and project-file sync.

## Scope

### Removed from the local daemon

1. The QuickJS guest for documents and reads. Saves, reads and lifecycle run
   in C++ beside the existing native store (`gap_store.cpp`).
2. Multi-user authorization: `mayEdit`, collaborator lookups, `isOwner`,
   `allowPublic` and `lockAccessEpochs`. Access control is the session's
   `ProjectScope` plus host folder confinement. Rows are still filtered by
   `user_id = <daemon owner>` (D2).
3. The asset attach check and ref sets: no content hashing, `checkSaveAttach`,
   `DocumentRefs.admit` or `publishSave`. Each save and remove deletes the
   document's `document_refs` sets (D1).
4. Semantic validation. The daemon checks structure only. Semantic rules that
   the generator can express become Zod refinements in the shared schema (D4).

### Kept in the Node server

The Node server keeps multi-user access, the attach check, ref sets and the
semantic checks. Both sides use one schema source,
`packages/protocol/src/api-schemas/`, checked by `protocol-cpp-parity.test.ts`.

## Amendments

| | Rule | Reason |
|---|---|---|
| D1 | A save or remove deletes the document's current `document_refs` sets (`version_id = ''`). | A Node server can open the same folder (Q2). With no set, Node walks the stored content (`refs.ts` `storedFiles`), which is correct. A stale set would mislead storage accounting and `documentsWithFile`. |
| D2 | Rows are filtered by `user_id = <daemon owner>`. | One `WHERE` clause. A synced or imported folder can hold rows of other users, and `personal:<user_id>` needs the id. |
| D3 | A save from a new `editingInstance` keeps the stored revision of `workflow` and `timeline` (`revisionToKeep`). | The timeline, the document editor, agents and the graph runner write through one daemon at the same time. The kept revision recovers the losing client's work. |
| D4 | Semantic checks the generator can express become Zod refinements. | Agents and the graph runner write straight to the daemon and have no app layer. |

## Structural validation

The daemon links `nodetool_protocol` (`native/protocol`): C++20 validators
generated from the Zod schemas (`nlohmann::json -> ValidationResult`).

- Generated: `timeline`, `workflows`, `scripts`, `storyboards`, `sketch`, and
  the row domains `assets`, `jobs`, `threads`, `messages`, `projects`.
- Added: `jsscript` and `application`, so all 7 document kinds are covered.
- Errors: when every issue is `unrecognized_keys`, `unknownFieldPaths()` gives
  `{unknownFields}` and the daemon answers `UNKNOWN_FIELDS` (400). Other
  failures answer `INVALID_INPUT` (400) with Zod-compatible paths and messages.

## Save flow (serial write lane)

The lane is serial on one SQLite writer and has no async attach check, so the
daemon needs no load before the transaction and a second load inside it.

### Phase 1: input, before the transaction

1. Validate the payload with `nodetool::protocol::<kind>::validate_*`.
2. Check `mutationId` (32 lowercase hex characters) when present.
3. Parse `scope` (`"*"` or project ids). A malformed scope is `Invalid` (400).

### Phase 2: one SQLite write transaction

1. Load the row by exact `id` and `user_id`. Missing is 404
   (`WORKFLOW_NOT_FOUND` for workflows, `NOT_FOUND` for the other kinds).
2. Scope: the row's project (a loose row is `personal:<user_id>`) must be in
   `scope`. A workflow move also needs the target `project_id` in `scope`.
   Outside the scope is `NotGranted`.
3. Idempotency: a known `mutationId` ends the transaction and replays
   `{updatedAt, schemaVersion, projectId, replayed: true}`, then runs the
   phase 3 repair.
4. Compare-and-set: a `baseUpdatedAt` that differs from `row.updated_at` is
   409 `Conflict` with `{currentUpdatedAt}`.
5. Schema version (`workflow`, `timeline`), as `acceptedSchemaVersion`:
   written above current is 400 `INVALID_INPUT`, written below stored is 409
   `SCHEMA_DOWNGRADE` with `{stored, sent}`.
6. Kind preparation. `timeline` merges the partial document onto the stored
   one, keeps the server-owned `templateId` and `source`, and computes
   `duration_ms` when it is absent. The other kinds write the given columns.
   D3 keeps a revision when the writer instance changes.
7. Update with `WHERE id = ? AND updated_at = ?`. Zero rows is 409 `Conflict`.
8. Snapshot, best effort, in a `SAVEPOINT`: an autosave version for
   `timeline`, `sketch` and `workflow` when due. An error rolls back only the
   savepoint.
9. Delete the document's `document_refs` sets (D1).
10. Record the mutation `{updatedAt, schemaVersion, leftFile}` when
    `mutationId` is present.

The reply at commit is `{updatedAt, schemaVersion, projectId, replayed: false}`.

### Phase 3: after the reply

Phase 3 runs on the lane before the next write, from the written row. It can
run again, and a failure is logged and reported without failing the save.

1. Write the project file in the project folder under the native folder lock,
   inside the host-authorized folders. A moved workflow removes `leftFile`.
2. Publish the change event `{updatedAt, writerInstance?, schemaVersion?}`.
3. Prune old autosave versions and old `document_mutations` rows.

### Project files

All 7 kinds have a project file, written as `document-file-sync.ts` writes it.

- A project with no folder gets no file and records nothing, as on the server.
- A valid file that changed outside the app is kept as the version "File edit
  replaced by a save", then the save replaces it. A file that does not parse
  or fails the structure check stays, and the row gets `file_error`.
- A sketch is an OpenRaster zip (`sketch-file.ts`). The daemon writes and reads
  it with libvips and zlib. The entries, `stack.xml`, `nodetool/sketch.json` and
  the layer rasters match Node byte for byte. The merged image, the thumbnail
  and the composites of transformed or vector layers can differ on edge
  pixels, so tests compare the document text, not the file bytes.

## Reads, lifecycle and folders

- Reads (`load`, `get`, `getMany`, `list`, `versions.list`) query SQLite in
  C++, decode through `nodetool_protocol`, and filter by `user_id` and
  `ProjectScope`.
- Lifecycle (`create`, `remove`) checks `ProjectScope` on the target or the
  stored project, writes and cascades in C++, deletes the ref sets (D1) and
  writes or removes the project file.
- A project folder is resolved from `projects` and `workspaces`, inside the
  host-authorized folders.

## Verification

- Golden fixtures in `native/daemon/tests/fixtures/native-store/`: checked-in
  cases of stored rows, request, expected response or error, and written rows.
  A generator derives the expected values from `packages/document-services`,
  a vitest checks the file against TypeScript, and the C++ suites run every
  case. A case that the design lets differ names its amendment in
  `nativeDiffers`.
- One interop test: the daemon writes a folder, and document-services opens
  it under `node`, loads each kind and saves over it.
- No live Node server is started.
- The daemon binary links no QuickJS symbol, checked with `nm` in CI.

## Coverage gaps

The C++ stores serve every method that the QuickJS lane served. The methods
below have no backend in either. Each row names the native caller that needs
the method, or the feature that adds it. A method that no native app calls
stays out until a feature calls it.

A new method also gets its procedure in the TypeScript module when the Node
server serves the same data, so the golden fixtures stay the oracle. A
method with no Node counterpart gets C++ cases only.

### Required

| | Gap | Needed by | When | Size |
|---|---|---|---|---|
| C7 | `projects.remove` must not leave the `text_document_versions` rows of the project's assets. `gr_sqlite` sets `SQLITE_DEFAULT_FOREIGN_KEYS=1`, so the cascade runs today, but a connection with `PRAGMA foreign_keys` off leaves orphans. `removeProjectRows` deletes these rows, the generation child rows and the `document_mutations` rows explicitly. | Done with `projects.remove`. Asset delete (C1) needs the same deletes. | Done | S |
| C2 | `rows.get`, `rows.getMany` and `rows.list` for `jsscript`, `application` and `entity`, through the procedures `jsScripts.*`, `applications.*` and `entities.*` of `read_store.cpp` and of `reads/scoped.ts` in document-services ([daemon.md 7.2](daemon.md#72-rows)). | A list of mini apps or JS scripts, and the entity panel. | Done | S |
| C6 | `settings.get` reads named keys, which includes granted keys outside the catalog, and `settings.delete` deletes them ([daemon.md 7.3](daemon.md#73-settings)). `settings.list` returns catalog keys only, as `settings-module.ts` does. | A mini app with an `app.<id>.*` grant ([daemon.md 5.2](daemon.md#52-manifest)) writes its keys and reads them back. `CUSTOM_PROVIDERS` and `EXTERNAL_MCP` are also outside the catalog, but only the Node server reads them today. | Done | S |
| C4 | Get, create, rename, delete and restore of one version for `workflow`, `timeline`, `sketch`, `jsscript` and `application`: the five methods of `documents.versions.v2` ([daemon.md 7.1](daemon.md#71-documents)) in `version_store.cpp`. A restore is a save through the save flow, so the save rules apply. An application version is a release, so the daemon reads it and writes none. | The document editor calls the methods in daemon mode (`native/document-editor/src/host/DocumentKindBackend.cpp`). The node editor still calls `versions.create`, `versions.delete` and `versions.restore` on the server (`native/node-editor/src/server/WorkflowVersions.cpp`). | Done in the daemon. The node editor follows when it moves to host mode. | M |
| C1 | `assets.delete`, `name` and `parentId` on `assets.updateMetadata` (refused in `gap_store.cpp`), favorites, and folder rows. A rename or a move changes the file in the project folder: the asset file move of [daemon.md 7.6](daemon.md#76-projects-and-other-row-writes). A delete also removes the file, the text versions (C7) and the ref sets (D1). | The timeline's music cleanup calls `assets.delete` on the bundled server (`native/timeline/src/music/MusicCleanup.cpp`). | Before S10 | L |
| C5 | `projects.relocate`, `projects.restoreDocumentFile`, and archive through `archived_at` on `projects.update`. Their grant rules are `ScopeRule::NotYet` (`grants.cpp`). `messages.create` with `ensure_thread` already creates the project thread. | The timeline calls both on the bundled server (`native/timeline/src/server/projectfolder/ProjectFolderState.cpp`). S10 already lists the folder transfer. | Before S10 | M |
| C13 | Media generation for a local timeline. Replaced by the provider sidecar ([sidecar.md](sidecar.md), decision Q26 of [daemon.md](daemon.md#13-decisions-after-review)). The sidecar is the server's own generation handlers and provider classes in a small Node process that owns no data and reaches the daemon through the store port. No C++ fal client is written. It streams the result into the staging file of `assets.stage` and publishes it with `assets.import`, so the daemon needs no new asset method. It answers every caller of `generate_media`, and also `generate_text`, `transcribe_audio`, `cancel_generation` and `lookup_generations`. | `GenerationController.cpp` refuses with "Open a server timeline to generate media.". Music jobs, script voicing, shot renders, transcription and entity assist refuse the same way. | Before S10 | Steps T1 and T3 to T7 of [sidecar.md section 8](sidecar.md#8-steps) |
| C14 | Add descriptors for predictions, generation attempts, outputs and attachments. The shared TypeScript lifecycle uses conditional writes, filtered lists and lease-checked batches. The sidecar requests the new capability before using these operations. The existing row-list contract continues to serve native clients. See the [row operations and compatibility tests](sidecar.md#42-generic-row-operations-in-the-daemon-gap-c14). | Recover a bound fal request, replay an interrupted import and attach the ready output to its timeline clip. See the [packaged restart tests](sidecar.md#45-milestone-1). | Before S10, step T2 | M |

Order: C2 and C6, then C4, then C1, C5, C13 and C14 before S10. C13 and
C14 ship together as milestone 1 of [sidecar.md](sidecar.md#45-milestone-1).

### On demand

| | Gap | Added when | Size |
|---|---|---|---|
| C8 | `messages.rewind`, `messages.update`, `messages.delete`, and the memory and skill rows | Local chat gets Edit and Retry, which call `messages.rewind` (`native/chat/src/runtime/ChatSession.cpp`). Memories and skills come with tier 2 of [sidecar.md](sidecar.md#5-tier-2-and-gate-g1), when the native assistant keeps the memory and skill tools. | S for the rewind, M for the rest |
| C9 | `DocumentKind::NativeGame` for `games`, with draft and revision history | The game editor moves to host mode: G2 and step A3 of [game-editor-migration.md](game-editor-migration.md#4-gaps-in-the-foundations). | M |
| C3 | `jobs.create`, `jobs.update`, `jobs.cancel`, and a sweep of interrupted jobs at start | A workflow run in the app keeps a run history. Generation does not need jobs. | M |
| C10 | Run traces, cost on generation records, and their history views. The record that recovery needs is C14. | A local run exposes its trace, or the app shows a cost history. | L |
| C11 | The search index, reconciliation of folder changes on disk, and the deleted-document list | Local search, a watch on project folders, or a restore view for deleted documents. A save already keeps a valid outside edit as a version. The timeline's asset browser, entity chooser and production review call `assets.search` on the server today, and [sidecar.md Q1](sidecar.md#7-open-questions) asks whether a name and tag search moves before S10. | L |
| C12 | `app_instances` | A user saves more than one configured instance of a mini app. | S |
