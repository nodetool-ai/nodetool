# A daemon with no domain knowledge: design

The daemon stores rows and files for local clients. It does not know what a
timeline, a sketch or a workflow is. Clients own the meaning of the data.

This design extends P1 and P2 of
[architecture-learnings.md](architecture-learnings.md#3-rules) and revises P3
to allow content rules in native and TypeScript writers above the store. It
replaces steps S1b, S2, S3 and S5 of the
[simplification list](architecture-learnings.md#4-deferred-simplification-of-the-daemon).

Codes: `D` is a decision, `Q` an open question, `R` a risk, `T` a step.

## 1. Decisions

| Code | Decision |
|---|---|
| D1 | The daemon has one user, the OS user that owns the data folder. It runs no edit permission check and no asset access check. |
| D2 | The daemon has no code for one kind of data. What differs between tables is a descriptor, which is data. |
| D3 | The writer computes everything that needs the content: validation, merge, derived columns, asset references and the project file. |
| D4 | The cloud server does not change. It keeps Drizzle, Postgres, its permission checks and its save rules. |
| D5 | Basic operations (`rows.get`, `rows.getMany`, `rows.list`, `rows.write`, `secrets.*`, `changes.*`) own standard data and file invariants. A guarded `sql.v1` capability handles queries and edge-case writes that basic operations do not cover (joins, aggregations, search, `sqlite-vec` and unported server or CLI tables). |

## 2. Domain knowledge in the daemon today

| Knowledge | Files in `native/daemon/server/` | New owner |
|---|---|---|
| Seven document kinds, their structural checks, the timeline merge, the timeline duration | `save_kinds.cpp` | Writer |
| Project file bodies and the import of a file the user edited | `save_kinds.cpp`, `save_files.cpp` | Writer. The daemon detects the edit (3.5). |
| Sketch rendering and the OpenRaster file | `sketch_render.cpp`, `sketch_file.cpp`, `sketch_zip.cpp` | Writer |
| Threads, messages, workflows, entities, projects | `row_write_store.cpp`, `row_write_entities.cpp`, `row_write_projects.cpp` | Writer, through `rows.write` |
| Document create, remove and cascades | `lifecycle_store.cpp` | `rows.write` and the descriptor |
| Library renames, moves, folder deletes | `asset_manage.cpp`, `asset_directories.cpp` | Writer, through `rows.write` with file operations |
| Document versions and text versions | `version_store.cpp`, `text_versions.cpp` | The version policy of the descriptor |
| Reads for each row kind, run traces, examples | `read_store.cpp`, `run_trace_reads.cpp`, `examples_store.cpp` | `rows.get` and `rows.list`. The reader builds the result. |
| Settings catalog | `settings_store.cpp` | Writer. A setting is a row. |

## 3. Design

### 3.1 What the daemon does

1. Transactions with compare-and-set.
2. Retry records.
3. Versions of a row.
4. Files in a project folder, published with the rows that name them.
5. The change feed.
6. Secrets, as names and values.

It also keeps the parts that make one owner safe: the wire protocol, the
lifecycle, `writer.lock`, the schema check, migrations and crash recovery.

### 3.2 Descriptors

The generic row engine exists for four generation tables
(`row_generic.cpp`, `row_descriptors.generated.h`). This design extends it to
tables explicitly enabled for generic access. The allowlist records the permitted
row operations for each table. New schema tables start with none. Reserve
`nodetool_secrets`, migration metadata and retry and recovery records for
their owning services. Reject descriptors that expose these tables directly
or target them through a version or cascade rule.

A descriptor names:

| Field | Meaning |
|---|---|
| `table`, `columns` | Names, wire types, not-null, defaults and fixed columns. As today. |
| `revision` | The column that compare-and-set reads. |
| `schemaVersion` | A column that a write cannot lower. Optional. |
| `writer` | The column that records the last writer id. Optional. |
| `versions` | The version table, the copied columns, the least interval between automatic versions and the number to keep. Optional. |
| `children` | The rows that a delete also removes. |

`scripts/generate-daemon-rows.mjs` generates the descriptors from the Drizzle
schema. The daemon loads the JSON file from the packaged modules directory.
The list of expected migrations moves to the same file. A new table then
needs no daemon relink or new Keychain prompt.

### 3.3 One write operation

```
rows.write {
  mutationId,
  writerId,
  ops: [
    { put:    table, values },
    { patch:  table, id, expect, set, keepPrevious },
    { delete: table, id | where, expect },
    { check:  table, id, expect }
  ],
  files: [
    { publish: path, staged, expectHash },
    { move:    from, to },
    { remove:  path, expectHash }
  ],
  events: [{ kind, id, projectId?, change, revision?, ops? }]
}
```

All operations commit together or none does. `rows.put`, `rows.patch` and
`rows.batch` of today are forms of this operation.

The daemon validates each event against the existing `ChangeEvent` envelope
and fills `ownerId` and `writerInstance` from the session. A batch that changes
a document and an asset supplies one event for each resource. The timeline
writer puts edit operations in `ops`, which the daemon checks as an array and
passes through. The daemon queues the reply, then publishes the events in
request order after commit. A rollback or a replay of a committed mutation
emits no new events. After a daemon restart, subscribers use the existing
epoch and resync protocol to reload committed state.

### 3.4 The save rules in generic form

| Rule today | Generic form |
|---|---|
| No lost update | `expect` is a map of descriptor-approved columns to typed values. Every predicate must match the stored row, including explicit nulls. Revisioned document writes must include the base revision. A mismatch answers `conflict` with the current values of the requested columns. |
| Safe retry | The daemon records `mutationId` with the result. A second request gets that result. |
| No schema downgrade | A write cannot lower the `schemaVersion` column. |
| Keep the work of others | `keepPrevious: "other_writer"` copies the stored row to the version table when `writerId` differs from the `writer` column. |
| Keep before a restore | `keepPrevious: {label}` always copies. A restore is a normal write of the old content. |
| Automatic history | The descriptor sets the interval and the number to keep. Today these are 5 minutes and 20. |
| Asset references | The writer adds the reference rows to the same write. |
| Permission, asset access | Removed (D1). |

A failed version copy rolls back to a savepoint and does not fail the write, as
today.

Generation writers keep their existing multi-column predicates. An output
attachment checks both `lease_owner` and `lease_version` on the attempt in
the same transaction as the output write. Lease renewal also checks
`lifecycle_owner`.

### 3.5 Files

The writer stages the bytes of a file, then names the staged file in
`rows.write`. The daemon publishes it under the folder lock using one durable journal entry for the whole file batch.

Before changing any project path, the daemon persists the operation list
under the mutation ID, the identities of the affected files, and enough
staged data and backups to restore each original path, including an absent
destination. It applies the batch under the lock and syncs file contents and
directory changes before committing the rows and mutation record in SQLite.
Open the shared write connection in WAL mode with `synchronous=FULL`
before serving requests. An interactive SQL transaction can first declare
files at commit, so its connection needs the same setting from the start.
Use SQLite's `fullfsync` on macOS and the matching platform durability
primitives for staged files, directories and the journal.
The daemon waits for the durable commit before acknowledging success or
discarding the journal or backups. It retains the mutation record until
journal cleanup is durable.
[SQLite synchronous modes](https://sqlite.org/pragma.html#pragma_synchronous)

Before serving clients after a crash, recovery checks that mutation record.
For an uncommitted batch it undoes applied operations in reverse order. For
a committed batch it keeps the published files and finishes cleanup. Both
paths tolerate another crash during recovery. If a path now holds a file
changed outside the daemon, preserve it and the journal and report the conflict.

`expectHash` is the hash of the file the writer last saw. If the user edited
the file on disk, the hash differs and the daemon answers `file_changed`. The
writer reads the file, validates it, merges it and writes again. Today the
daemon does this import itself.

A background process cannot make a project file for a kind it does not
understand. Every writer of a document must therefore supply its file.

### 3.6 Reads

`rows.get`, `rows.getMany` and `rows.list` with `where` and `order` check the
descriptor permission for the requested operation. `rows.list` can select columns, so a list does not load document
bodies.

Use batched row reads for independent lookups. Use `sql.query` when a read
needs a join or a single snapshot across tables.

### 3.7 Where the writer logic lives

| Writer | Library |
|---|---|
| Node: sidecar, CLI, local server | `packages/daemon-store`, above the store port |
| Native apps | `native/documents`, which links `nodetool_protocol` for validation and references |

Both languages still encode documents and project files, so shared golden
fixtures stay. The generic store enforces the same transaction, version and
file rules for both writers.

### 3.8 SQL escape hatch (`sql.v1`)

Basic operations stay the primary path for documents, projects, assets,
settings, generations and versions. `sql.v1` covers what single-table row ops
cannot express without turning `rows.list` into a query language: multi-table
joins, `COUNT`/`SUM`/`GROUP BY` aggregations (`costs`, `project-summary`),
`LIKE`/FTS search (`assets.search`, `search-services`), `sqlite-vec` queries
and unported long-tail tables in `packages/websocket` and `packages/cli-*`.

`sql.v1` is advertised only to trusted sessions (`AppIdentity::Kind::Trusted`).

| Method | Lane | Params | Result |
|---|---|---|---|
| `sql.query` | Read lane (`query_only = ON`), or write lane when `txId` is set | `{ sql, params?, txId? }` | `{ columns }` header + JSON payload bytes for `rows` |
| `sql.exec` | Write lane | Standalone `{ sql, params?, events? }` or leased `{ sql, params?, txId }` | `{ changes, lastInsertRowid, columns? }` + optional `rows` payload (`RETURNING`) |
| `sql.batch` | Write lane, one transaction | `{ statements: [{ sql, params? }], files?, events? }` | `{ results }` |
| `sql.tx.begin` | Write lane | `{}` | `{ txId, idleTimeoutMs, maxDurationMs }` |
| `sql.tx.savepoint` | Write lane (active `txId`) | `{ txId, action: "create" \| "release" \| "rollback", name }` | `{}` |
| `sql.tx.commit` | Write lane (active `txId`) | `{ txId, files?, events? }` | `{}` |
| `sql.tx.rollback` | Write lane (active `txId`) | `{ txId }` | `{}` |

Rules for `sql.v1`:

1. **Authorizer (`sqlite3_set_authorizer`).** Every `sql.v1` statement runs
   with an authorizer installed on the connection. It denies `SQLITE_ATTACH`,
   `SQLITE_DETACH`, `SQLITE_PRAGMA`, `SQLITE_TRANSACTION`, `SQLITE_SAVEPOINT`,
   `VACUUM` and `load_extension`. It denies all reads and writes on
   `nodetool_secrets` (secrets stay behind `secrets.*`) and all writes on
   `_nodetool_migrations` (migrations stay in `nodetool-migrate`).
2. **Interactive transaction lease.** `sql.tx.begin` acquires the
   `WriteScheduler` token (`BEGIN IMMEDIATE`), binds `txId` to the connection
   and starts two timers on the IO thread: 5 s idle and 30 s total. While the
   transaction is open, only requests on that connection with `txId` dispatch
   to the write worker. Other write jobs wait in `WriteScheduler`, and
   read-lane queries (`sql.query` without `txId`, `rows.get`, `rows.list`) run
   concurrently under WAL. On timeout, connection drop or daemon drain, the
   IO thread cancels the lease and rejects further requests for its ID. It
   signals the active statement through `sqlite3_interrupt`. The worker
   observes cancellation before starting another statement, finalizes the
   active statement and rolls back any open transaction. The scheduler releases
   its token only after the worker confirms cleanup. The idle clock runs
   between requests. The total deadline also covers statement execution.
   After a statement error, the write worker checks `sqlite3_get_autocommit()`
   before dispatching another statement. If SQLite ended the transaction,
   the worker marks the lease closed, discards pending effects, and reports
   the original SQLite error with `data.transactionClosed: true`. The
   daemon rejects queued requests, including commit, for that ID and
   releases the scheduler token after cleanup.
3. **Values and errors.** Parameter and column codecs handle `NULL`, `INTEGER`
   (`int64`), `REAL` (`double`), `TEXT` and `BLOB` (tagged base64 or binary
   payload slice). SQLite failures return wire code `sql_error` with
   `data: { errcode, extendedErrcode, message, transactionClosed? }` so Node helpers
   (`isSqliteBusyError`, `isSqliteUniqueError`) keep exact SQLite semantics.
4. **Change feed and files.** Standalone `sql.exec`, `sql.batch` and
   `sql.tx.commit` accept the event list from section 3.3. For an interactive
   transaction, the caller collects events until commit and drops events
   from rolled-back savepoints. An `sql.exec` with `txId` rejects an `events`
   parameter. `sql.batch` and `sql.tx.commit` accept `files`. File-bearing SQL
   commits use the durability rules and batch journal in section 3.5 with a
   daemon-generated mutation ID. The daemon keeps the commit record private.
5. **No silent retry on reconnect.** `sql.query` (without `txId`) is retryable.
   `sql.exec`, `sql.batch` and any `sql.tx.*` call fail with `offline` and
   `subject: "outcome_unknown"` on connection loss.

### 3.9 Compatibility during rollout

The daemon serves the legacy methods alongside the generic capabilities
through T12. Advertise the generic capability only when the corresponding
methods are available. New clients use the legacy path for existing actions
when connected to a daemon that lacks the generic capability. Features that
require `sql.v1` check for it before opening the daemon store.

T13 removes legacy handlers and their dependencies in a release with a
non-overlapping protocol range. Before shipping that release, test the
upgrade handoff and require any incompatible client to report
`Unsupported` before it attempts a write. Through T12, run a released
native client and Node CLI against the new daemon as well as a new client
against the previous daemon. Exercise document saves, Library operations,
and row writes from the clients that support them.
[Daemon upgrade contract](daemon.md#65-upgrade)

## 4. Triggers

`trigger_service.cpp`, `trigger_store.cpp` and `trigger_cron.cpp` run
schedules, watch files and start `nodetool-graph-runner`. This is not storage.
It must run when no app is open, and today it stops the daemon from an idle
exit.

Move it to `nodetool-scheduler`. The scheduler owns trigger RPC behavior and
uses the daemon's generic operations for registration, input and job rows.
The daemon retains the existing `triggers.v1` method names and forwards calls
to the scheduler, including start, stop, manual fire and cancellation. The
daemon reports the capability when it can start the scheduler and settles
pending calls with an error if the process exits.

The daemon starts the scheduler on startup so it can load already-enabled
registrations and resume work. The scheduler keeps its session open while
registrations or jobs are active and may exit once both are idle. A trigger
RPC starts it again on demand. Route registration enables through that
control path in both native and Node clients. Supervise one scheduler per
data folder and restart it with backoff after an unexpected exit while the
daemon is serving. Ship it with every package that advertises `triggers.v1`.

## 5. Risks

| Code | Risk | Response |
|---|---|---|
| R1 | A writer with a bug stores an invalid document, and the daemon accepts it. | Writers validate before they write. Readers report an invalid document and offer the previous version. |
| R2 | Two writers encode the same project file differently, and each sees the other's file as edited. | Compare the parsed document, not the bytes, when a hash differs. |
| R3 | A Node server on the same folder applies other rules than a daemon writer. | Both use the same tables. The save contract table (`packages/document-services/src/contract.ts`) runs against both. |
| R4 | A new daemon breaks an independently upgraded native app or CLI. | Keep the legacy methods through T12 and gate their removal on the mixed-version tests in section 3.9. |
| R5 | A Node `withTransaction` callback awaits network or disk I/O and stalls the write lane over `sql.tx.*`. | Apply the lease deadlines and worker cleanup in section 3.8. |
| R6 | A `sql.exec` or `sql.tx.commit` mutates a table watched by a native app without emitting a `ChangeEvent`. | Keep documents, projects, assets, settings and generations on `rows.write`, and forward `ModelObserver` / `withHeldEffects` notifications as `events` on SQL commits. |
| R7 | Standalone npm CLI installs (`@nodetool-ai/cli`) have no bundled `nodetool-daemon` binary. | Ship prebuilt platform binaries (optional npm packages or `runtime-install`) or retain `node:sqlite` + `writer.lock` fallback when no daemon binary exists (Q5). |
| R8 | Multi-tenant servers (`packages/websocket` cloud, multi-token `packages/server-minimal`) cannot share a single-user daemon. | Require explicit single-user local mode with owner `1`. Servers that can authenticate other owners use their configured SQLite or Postgres adapter. |
| R9 | Relinking `nodetool-daemon` invalidates macOS Keychain authorization on the next secret read. | Batch wire, T1 to T3 and `sql.v1` C++ edits into one daemon relink before restarting against real user data. Runtime `descriptors.json` avoids relinks for later table changes. |

## 6. Open questions

| Code | Question | Recommendation |
|---|---|---|
| Q1 | Do the mini app grants (`grants.cpp`, G5 of [daemon.md](daemon.md#1-fixed-inputs)) stay? | Remove them until a native mini app ships. |
| Q2 | Who owns trigger execution? | The scheduler process owns trigger RPC behavior. The daemon forwards requests as described in section 4. |
| Q3 | Does the daemon still validate content, with JSON Schema in the descriptor? | No. Add it only if R1 happens. |
| Q4 | Should the `sql.v1` authorizer also block raw SQL writes on core document and asset tables once writers move to `rows.write`? | Yes, after T4 to T6 complete, so no caller can bypass project-file sync or versioning. Keep writes open to trusted sessions during transition. |
| Q5 | How should standalone npm CLI installs obtain `nodetool-daemon`? | Publish prebuilt platform binaries via optional npm dependencies (or `runtime-install`), with a documented `node:sqlite` fallback only until binary distribution ships. |
| Q6 | How should the daemon take over local vector search? | Link `sqlite-vec` into the daemon and have it open the existing vector database through dedicated connections. Keep its file and path override. |

For Q6, resolve the vector database at daemon launch with the same precedence
as `getDefaultVectorstoreDbPath()`: `VECTORSTORE_DB_PATH`, then
`vectorstore.db` in the data directory. Register `sqlite-vec` on those
connections. Advertise the optional vector database only when it is available.
Trusted SQL callers select it with `database: "vectors"` on standalone calls
and on `sql.tx.begin`. The chosen database is fixed for the lifetime of the
`txId`. Wire callers select a database by name. Project-file operations stay
on the main database. Stop the old indexer writer before the vector cutover
and keep the existing collections and row IDs in place.

## 7. Implementation plan

### 7.1 Step table

Each step through T12 leaves the native apps and existing Node suites working.
T1 to T7 add the generic paths alongside the legacy methods. T8 adds
`sql.v1`. T9 to T12 move the Node.js servers and CLIs onto the daemon
(completing `sidecar.md` T11). T13 retires the legacy stores.

| Code | Step | Area | Depends on |
|---|---|---|---|
| T1 | Package runtime descriptors and define the shared write-event envelope | Generator + C++ daemon + wire + packaging | |
| T2 | `rows.write` with `put`/`patch`/`delete`/`check`, typed predicates, event lists, `mutationId` retries, `keepPrevious`, `schemaVersion` and `children` cascades | C++ daemon + clients + wire | T1 |
| T3 | Staged file operations (`publish`, `move`, `remove`) and `file_changed` (`expectHash`) in `rows.write` | C++ daemon + wire | T2 |
| T4 | Move `script` to `rows.write` in both `native/documents` and `packages/daemon-store` | C++ client + Node | T3, T9 |
| T5 | Move `timeline`, `storyboard`, `jsscript`, `workflow`, `application`, then `sketch` to `rows.write` | C++ client + Node | T4 |
| T6 | Move row writes, Library operations, reads and settings to generic ops | C++ daemon + clients | T2, T3 |
| T7 | Extract and ship `nodetool-scheduler` with trigger RPC forwarding and restart recovery (Q2) | C++ daemon + clients + packaging | T2 |
| T8 | Guarded `sql.v1` capability (`sql.query`, `sql.exec`, `sql.batch`, `sql.tx.*`) with authorizer, `ActiveSqlTx` lease and optional `sqlite-vec` | C++ daemon + wire | T1 |
| T9 | `@nodetool-ai/daemon-client` updates (`sql.v1`, `changes.subscribe`, Windows named pipe, binary discovery) + async Drizzle driver (`@nodetool-ai/models-core/daemon-sqlite`) | Node | T1, T8 |
| T10 | Lean CLI (`packages/cli`), `packages/server-minimal` and `packages/cli-local` (`setupLocalDb` -> daemon bootstrap) + convert the 26 sync SQLite call sites and 10 `getRawDb()` sites | Node | T2, T3, T9 |
| T11 | `packages/agents` (54 files), `chat-turn.ts` and `packages/cli-chat` on `ProcessingContextModelInterfaces` + `packages/daemon-store` (`sidecar.md` T8 to T10) | Node | T2, T3, T9 |
| T12 | Move full server and Electron local mode to `nodetool-daemon`, bridge the change feed, and hand off the vector database if Q6 ships | Node + Electron | T3, T7, T8, T10, T11 |
| T13 | Remove legacy handlers, stores and daemon-only sketch dependencies in the incompatible protocol release (section 3.9) | C++ daemon + clients + packaging | T5, T6, T12 |

T4 is the test of the generic writer design. If the script kind needs a new
daemon rule, update this page before T5.

### 7.2 Native C++ changes (`native/`)

#### Wire layer (`native/daemon/wire/`)

- `include/nodetool/daemon/wire/messages.h`: add capabilities
  `kStoreGeneric = "store.generic.v1"` (for `rows.write`) and `kSql = "sql.v1"`.
- At T1, define the shared write-event envelope using the existing
  `ChangeEvent` wire shape. Use it in T2 and T8.
- `include/nodetool/daemon/wire/errors.h` and `src/errors.cpp`: add
  `ErrorCode::FileChanged` (`"file_changed"` -> `Errc::Conflict`, `data: { path, actualHash }`)
  and `ErrorCode::SqlError` (`"sql_error"` -> `Errc::Invalid` or `Errc::Conflict`
  on constraint codes, `data: { errcode, extendedErrcode, message }`).
- Regenerate wire fixtures (`tst_daemon_wire write-fixtures` and
  `NODETOOL_WRITE_WIRE_FIXTURES=1 npm run test --workspace=packages/daemon-client`)
  if any frame header changes.

#### Descriptor generator and schema check (T1)

- `scripts/generate-daemon-rows.mjs`: read the row-operation allowlist, SQLite table definitions from
  `packages/models/src/schema/` and migration versions from
  `packages/models/src/migrations/versions.ts`. Emit
  `native/daemon/server/descriptors.json` with per-table permitted operations, `columns`, `revision`,
  `schemaVersion`, `writer`, `versions`, `children` and top-level `migrations`.
  Keep `--check` wired to CTest `daemon_row_descriptors`.
- New `native/daemon/server/descriptor_registry.{h,cpp}`: parse
  `descriptors.json` once at startup from the same modules directory used
  for `migrate.bin`. Support `--descriptors <path>` in
  `native/daemon/server/cli.cpp`. Expose an
  immutable `DescriptorRegistry` shared read-only across `ReadStore` and write
  workers.
- `native/daemon/server/schema_check.{h,cpp}`: accept the expected migration
  list from `DescriptorRegistry` instead of `migrations.generated.h`.
- `native/daemon/server/CMakeLists.txt`: add a `copy_if_different` target
  to stage `modules/descriptors.json` alongside `modules/migrate.bin`
  without relinking the daemon.
- In the T1 package scripts, require and stage the descriptor in
  `Contents/Resources/modules` on macOS and the existing packaged
  `modules` directory on Linux and Windows. Smoke-test daemon startup and a
  generic row read from each packaged layout against a temporary data
  directory. T9 binary distribution and T12 Electron packaging carry the
  same descriptor and migration bundle.

#### Generic write engine and file operations (T2 + T3)

- `native/daemon/server/row_generic.{h,cpp}` (or new `generic_write.{h,cpp}`):
  - Implement `rows.write` on the single write `store::Worker`
    (`RowWriteStore`).
  - Validate each requested operation against its table descriptor.
  - Check `mutationId` replay before executing `ops`. Record the reply in the
    same transaction.
  - Execute `put`, `patch`, `delete` and `check` inside `BEGIN IMMEDIATE` with
    typed `expect` predicates, `schemaVersion` non-downgrade, `children`
    cascades and `keepPrevious` inside a SQLite `SAVEPOINT`.
  - Bound response payload size against `maxReplyBytes` before `COMMIT`.
- Reuse staging handles and filesystem primitives from
  `native/daemon/server/gap_store.cpp` and `gap_files_{posix,win}.cpp` for
  `files` (`publish`, `move`, `remove`) inside `rows.write`:
  - Implement the batch journal, durable SQLite commit and startup recovery
    in section 3.5. Keep recovery for existing asset-import journal entries.
  - Verify every source and target path against `FolderRoots` (`m_roots` in `daemon.cpp`).
  - Hash existing files when `expectHash` is set and abort with `file_changed`
    on mismatch before committing SQLite rows.
  - Validate the event list before writing and send it to `ChangeFeed`
    (`feed.cpp`) after a successful commit as described in section 3.3.
- `native/daemon/server/read_store.cpp`: route `rows.get`, `rows.getMany` and
  `rows.list` (with `where`, `order` and column projection) through
  `DescriptorRegistry` using the per-operation allowlist.

#### Guarded SQL escape hatch (T8)

- New `native/daemon/server/sql_store.{h,cpp}`:
  - Support `NULL`, `INTEGER` (`int64`), `REAL` (`double`), `TEXT` and `BLOB`
    binding and extraction (extending beyond `savesql::Cell` in
    `native/daemon/server/save_sql.h`, which lacks `BLOB`).
  - Install a `sqlite3_set_authorizer` callback before preparing `sql.v1`
    statements and clear it afterwards. Enforce the deny list from section 3.8.
  - Execute read-only `sql.query` (no `txId`) on `ReadStore`
    (`PRAGMA query_only = ON`).
  - Execute `sql.exec`, `sql.batch` and `sql.tx.*` on the single write
    `store::Worker`.
  - Propagate `sqlite3_errcode` and `sqlite3_extended_errcode` on `sql_error`.
  - If Q6 ships, link `sqlite-vec` statically into
    `nodetool_daemon_server` and register it on the vector database's read and
    write connections. Select those connections by the fixed wire database
    name and keep lease routing bound to the selected connection.
- `native/daemon/server/daemon.cpp` and `scheduler.h`:
  - Add IO-thread state `ActiveSqlTx { connectionId, txId, openedAt, lastActivity }`.
  - `sql.tx.begin` acquires the `WriteScheduler` token as a normal write job
    and keeps it checked out until commit, rollback, timeout or disconnect.
  - Route in-transaction requests (`txId` matching `ActiveSqlTx` on the same
    connection) straight to the write worker one statement at a time. Queue
    other write jobs in `WriteScheduler`. Keep non-tx reads running on
    `ReadStore`.
  - On expiry, disconnect or drain, cancel the matching lease as in section
    3.8. Synchronize interruption with worker dispatch so a late signal cannot
    interrupt the next lease. Call `m_scheduler.settled()` on the worker's
    cleanup acknowledgement.
  - Handle automatic SQLite rollback as lease closure. Reject queued work
    for that ID before it reaches the write connection in autocommit mode.
- `native/daemon/server/grants.cpp`: register `rows.write` and all `sql.*`
  methods in `kRules` with `GrantRule::TrustedOnly`. Update `tst_daemon_grants`
  method audit inputs.

#### C++ client, writers and cleanup (T2, T4 to T7, T13)

- `native/daemon/client/src/client.cpp` and
  `include/nodetool/daemon/client.h`:
  - Treat `rows.write` (with `mutationId`) as retryable on reconnect, and
    `sql.exec`, `sql.batch` and active `sql.tx.*` as non-retryable
    (`Offline` / `outcome_unknown`).
  - Add typed helpers for `rows.write` and `sql.query`. Add the Node
    `rows.write` helper in `packages/daemon-client` in T2.
- `native/documents/` and `native/daemon/client/src/documents.cpp`:
  - Move `nodetool_protocol` validation, derived columns, asset ref extraction,
    project-file encoding and `file_changed` reload-and-merge into the C++
    writer above `rows.write` (starting with `script` in T4, then remaining
    kinds in T5).
  - Keep `native/app-host` service interfaces unchanged so `native/timeline`,
    `native/node-editor` and `native/document-editor` require no UI rewrites.
- At T7, move `trigger_service.cpp`, `trigger_store.cpp` and
  `trigger_cron.cpp` into a new `nodetool-scheduler` executable linked against
  `nodetool_daemon_client`. Replace its direct SQLite calls with daemon
  operations and add the trigger table descriptors. Keep the public RPCs
  working through the daemon's forwarding path.
- At T13, remove the legacy stores and daemon-side sketch encoding from
  `native/daemon/server/CMakeLists.txt`: `save_kinds.cpp`, `save_files.cpp`,
  `save_store.cpp`, `lifecycle_store.cpp`, `version_store.cpp`,
  `text_versions.cpp`, `row_write_store.cpp`, `row_write_entities.cpp`,
  `row_write_projects.cpp`, `asset_manage.cpp`, `asset_directories.cpp`,
  `settings_store.cpp`, `examples_store.cpp`, `run_trace_reads.cpp`,
  `sketch_file.cpp`, `sketch_render.cpp` and `sketch_zip.cpp`. Move the
  shared write worker to the generic engine before removing the legacy
  `row_write_store.cpp` implementation. Drop `PkgConfig::NODETOOL_DAEMON_VIPS`,
  `gr_host_image` and `ZLIB::ZLIB` from `nodetool_daemon_server`.

#### Native tests (`native/daemon/tests/CMakeLists.txt`)

- `tst_daemon_descriptors`: JSON descriptor loading, schema check parity and
  malformed descriptor refusal. Exercise allowed operations on a public
  table. Refuse an unlisted table, a forbidden cascade and each generic read
  and write operation on `nodetool_secrets`, even for a trusted client.
- `tst_daemon_generic_write`: `rows.write` atomicity, `mutationId` replay,
  `keepPrevious` (`other_writer`, labeled, interval prune), `schemaVersion`
  guard, `children` cascade, staged file ops, `file_changed` and crash
  recovery. Verify a former lease holder cannot attach an output after
  takeover. Subscribe to document and asset changes separately and verify a
  combined batch reaches both subscribers once. Verify refusal and replay
  publish no events. Replace an existing document file, move another and
  remove a third in one transaction. Crash after each file operation, on
  both sides of SQLite commit and during recovery. Reopen twice and verify
  row revisions, path presence and exact bytes against the committed or
  original batch. In a durability fault test, distinguish writes from syncs
  and verify SQLite's WAL is synced before journal or backup deletion.
  A process kill alone leaves the OS page cache in place.
- `tst_daemon_sql`: `sql.query` read-lane concurrency and `query_only` check,
  `sql.exec` with `RETURNING` and `events`, `sql.batch` rollback on error,
  `sql.tx.*` commit/rollback/savepoint, forced rollback on disconnect and idle
  timeout releasing `WriteScheduler`, `BLOB` round-trip, SQLite error code
  fidelity and authorizer refusals (`nodetool_secrets`, `_nodetool_migrations`,
  `ATTACH`, `PRAGMA`, untrusted session). Expire the total lease while a
  statement is running after an earlier write. Verify that the earlier write
  rolls back, the expired ID is refused and a queued writer commits.
  Repeat with a constraint failure that rolls back the transaction inside
  SQLite. Verify the next statement on that ID cannot autocommit and the
  waiting writer still commits. Test that rolled-back savepoints produce no
  change events.
- Trigger integration: restart the daemon with an enabled registration and
  no editor connected. Kill the scheduler while the daemon is serving.
  Verify the schedule resumes in both cases without two active schedulers.
  Verify the existing list, start, stop, fire and cancel RPCs through the
  forwarding path.
- Run `ctest` in `native/daemon/build` (ASan/UBSan) and
  `native/daemon/build-tsan` (TSan).

### 7.3 Node.js servers and CLIs migration (`packages/`, `electron/`)

#### Client and Drizzle bridge (T9)

- `packages/daemon-client/src/`:
  - Add Windows named-pipe transport and owner SID check in `endpoint.ts` and
    `client.ts` (parity with `native/daemon/client/src/launch_win.cpp`).
  - Implement `changes.subscribe`, `changes.unsubscribe`, cursor tracking and
    `EventFrame` dispatch in `client.ts`.
  - Add typed wrappers for `sql.v1` (`sql.query`, `sql.exec`,
    `sql.batch`, `sql.tx.*`) with the reconnect rules of section 3.8.
  - Add daemon binary resolution for npm installs (Q5).
- `packages/models-core/src/daemon-sqlite.ts`:
  - Implement an async Drizzle SQLite session (`SQLiteSession<"async", ...>`)
    over `DaemonClient` (`sql.v1`), sharing the column codecs of
    `packages/models-core/src/node-sqlite.ts`.
  - Implement `createDaemonRepository(client)` satisfying `Repository`
    (`workflows`, `assets`, `jobs`, `secrets`) over `rows.get`/`rows.list`/
    `rows.write` and `secrets.*`.

#### CLIs and minimal server (T10)

- Convert the 26 synchronous `.all()`/`.get()`/`.run()` and sync
  `db.transaction` sites across `packages/models` (such as
  `finish-storyboard.ts`, `mcp-oauth.ts`, `game.ts`, `asset.ts`,
  `cloud-local-store.ts`) to `await` and `withTransaction()`.
- Replace direct SQLite access in `packages/models/src/db-runtime.ts`. Give
  raw reads and writes separate entry points and classify existing callers
  at the call site. Use `sql.query` for reads and `pingDb`, and `sql.exec` for
  writes, including those with `RETURNING`. Pass the current transaction ID
  on either path. Move local schema migrations to `nodetool-migrate`.
- Run the Personal-project data migration and project deletion against the
  daemon adapter. Verify the IDs returned by the migration updates and force
  a deletion failure after a raw write to verify the whole deletion rolls
  back. Port affected writes before Q4 restricts their tables.
- `packages/cli/src/lean/localSecrets.ts`: call `secrets.list`, `secrets.set`
  and `secrets.get` on `nodetool-daemon` instead of acquiring `writer.lock`
  and opening `@nodetool-ai/database-sqlite`. Keep legacy `nodetool.db` import
  as a one-time read-only migration into the daemon.
- `packages/server-minimal/src/index.ts`: accept `DaemonRepository` and daemon
  secret reads in single-user local mode. Keep SQLite or Postgres for
  multi-token deployments (R8).
- `packages/cli-local/src/local-db.ts`: replace `openLocalSqliteDb()` +
  `writer.lock` + `unlockLocalSecrets()` with `initDaemonDb()` connecting
  `DaemonClient`, installing `createDaemonStore(...)` for standard ops and the
  async Drizzle `sql.v1` session for unported queries.
- Keep `packages/cli-admin` offline DB and cloud commands (`db`, `storage`,
  `deploy`, `worker`) on direct DB adapters.

#### Writers, agents and sidecar (T4, T5, T11)

- `packages/daemon-store/src/`:
  - Move document writes onto `rows.write` with staged files and `file_changed`
    reload-and-merge, reusing `packages/document-services` validation and file
    codecs and testing parity against `packages/document-services/src/contract.ts`.
  - Use `sql.query` for read-heavy aggregations and searches (`costs`,
    `project-summary`, `assets.search`, `search-services`).
- `packages/websocket/src/session/chat-turn.ts` and `packages/agents/src` (54
  files): complete `sidecar.md` T8 to T10 onto
  `ProcessingContextModelInterfaces`, backed by `daemon-store` locally and
  Drizzle on Postgres.

#### Full server and Electron local mode (T12)

- `packages/websocket/src/server.ts`:
  - Resolve the storage and authentication configuration before opening the
    store. Select `initDaemonDb()` only for an explicitly single-user local
    SQLite deployment where every authenticated request resolves to owner
    `1`. Only that branch skips the server's writer lock, database migrations
    and master-key initialization.
  - Test backend selection for single-user local SQLite, SQLite with OIDC,
    SQLite with multiple API users, and Postgres. Assert which adapter opens
    and that only the first configuration starts or connects to the daemon.
  - Flush `ModelObserver` and `withHeldEffects` notifications as `events` on
    `rows.write`, `sql.exec` and `sql.tx.commit` so open native apps receive
    live updates.
  - Subscribe `ResourceChangeChannel` to `changes.subscribe` on `DaemonClient`
    so native app edits appear live in Electron and the web UI.
  - Disable in-process local cron/file-watch triggers when `nodetool-scheduler`
    (T7) owns them.
- `electron/src/server.ts` and `electron/src/writerLockBusy.ts`: remove the
  `writer.lock` busy conflict between Electron and native apps so both share
  the same `nodetool-daemon`. Drop `keytar` when local secret reads use the
  daemon.
- `packages/vectorstore/src/sqlite-vec-store.ts`: route local vector queries
  to the daemon-owned vector database through `sql.v1` if Q6 ships. Test an
  upgrade using populated collections at both the default location and an
  explicit `VECTORSTORE_DB_PATH`. Verify collection metadata, IDs, and
  search results survive the handoff and a daemon restart. Drop the
  desktop `sqlite-vec` addon after that test passes.

### 7.4 Delivery slices

1. **Slice 1 (Foundation + SQL escape hatch):** T1 (packaged descriptors
   and shared event envelope), T8
   (`sql.v1` + `tst_daemon_sql`) and T9 (`packages/daemon-client` +
   `@nodetool-ai/models-core/daemon-sqlite`). File-bearing SQL commits become available with T3 in Slice 2.
2. **Slice 2 (Generic write engine):** T2 + T3 (`rows.write`, staged files,
   `file_changed`, `tst_daemon_generic_write`). Enable the SQL file parameters after the same crash-recovery tests pass for
   SQL batches and interactive commits. Batch with Slice 1 if possible
   to keep Keychain prompts to one (R9).
3. **Slice 3 (CLIs and minimal server off `writer.lock`):** T10 (`cli`,
   `server-minimal`, `cli-local`, 26 sync SQLite sites). Verify CLI commands
   run concurrently beside an open `nodetool-timeline` without `writer.lock`
   errors.
4. **Slice 4 (Writers on `rows.write`):** T4 (`script` and contract parity),
   then T5 (remaining document kinds) and T6 (row writes, Library, reads and
   settings). Verify released clients can still use the legacy methods.
5. **Slice 5 (Agents, chat and triggers):** T11 (`agents`, `chat-turn`,
   `cli-chat`) and T7 (`nodetool-scheduler`).
6. **Slice 6 (Full server and Electron local cutover):** T12
   (`packages/websocket` local mode, bidirectional change feed, Electron
   daemon packaging, and vector handoff if Q6 ships).
7. **Slice 7 (Legacy protocol retirement):** T13 implements and verifies
   the upgrade handoff, raises the protocol range, and removes the legacy
   stores and daemon sketch dependencies.
