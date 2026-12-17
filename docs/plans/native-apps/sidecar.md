# Provider sidecar: provider calls and agent turns for the native apps

The native apps edit, play and store data with no Node process. Provider
calls and agent turns stay in TypeScript, in a small Node process that the
app starts when a feature needs it. This is decision Q26 of the
[daemon plan](daemon.md#13-decisions-after-review). The reasons are in
[architecture-learnings.md](architecture-learnings.md).

The sidecar is not a program of its own. It is the NodeTool server with fewer
features and with the daemon as its store. Every handler it runs is the file
that the full server runs.

## 1. Rules

| | Rule | Reason |
|---|---|---|
| R1 | The sidecar owns no data. It opens no SQLite database, takes no `writer.lock`, runs no migration and serves no document route. | The daemon is the only owner of local data in the apps (Q24). A Node process that takes `writer.lock` becomes the owner, and the app then opens remote mode. |
| R2 | The sidecar reaches data only through the store port of section 3, and the port's only implementation in the sidecar is the daemon client. | One owner, one set of save rules. |
| R3 | An app opens and edits a project with the sidecar stopped. A feature that needs the sidecar starts it. | Start time and memory of the editor do not depend on Node. |
| R4 | The sidecar holds no native addon. | No ABI rebuild, no unsigned Mach-O file in the package, and a small package. Section 6 has the measurements. |
| R5 | The sidecar serves the `/ws` MsgPack messages that `ServerSession` sends today, with the same names and shapes. | The app calls the sidecar with the client it uses for a full server. `GenerationTransport` needs no local mode: it gets the sidecar URL. |
| R6 | A handler is written once, against the store port. The full server and the sidecar run the same file. | A native feature and a server feature cannot drift. |
| R7 | The daemon gets no method that knows what a generation or a chat turn is. It gets generic row operations, and TypeScript owns the states. | Rule P2 of the learnings. |
| R8 | The Electron app keeps the full server. A full server that holds `writer.lock` stays a valid owner of the folder (Q24), until step T11 moves its local store to the daemon. | The sidecar is for the native packages. |

## 2. What the timeline asks a server today

The table lists every server call of `native/timeline/src` that a local
timeline refuses, and the owner of the call under this design.

| Feature | Call | Source | Owner |
|---|---|---|---|
| Generate toolbar, clip operations | `generate_media`, `lookup_generations`, `cancel_generation` | `ai/GenerationController.cpp` | Sidecar, tier 1 |
| Music jobs | `generate_media`, `lookup_generations`, `cancel_generation` | `music/MusicJobs.cpp` | Sidecar, tier 1 |
| Script and beat voicing | `generate_media`, `lookup_generations` | `aiassist/ScriptVoicing.cpp`, `aiassist/BeatVoicing.cpp` | Sidecar, tier 1 |
| Shot renders | `generate_media`, `lookup_generations`, script and storyboard reads | `aiassist/ShotWorkflow.cpp` | Sidecar, tier 1. The reads go to the daemon. |
| Transcription | `transcribe_audio`, then `assist.applyTranscription` in the app | | Sidecar, tier 1 |
| Entity assist | `generate_text` | `entities/EntityAssist.cpp` | Sidecar, tier 1 |
| Provider list in settings | Provider queries | `providersettings/TimelineProviderSource.cpp` | Sidecar, tier 1 |
| Entity chooser, asset browser, production review | `assets.search` | `assets/AssetBrowser.cpp`, `entities/EntityLibrary.cpp`, `aiassist/ShotWorkflow.cpp` | Daemon, gap C11 |
| Assistant | `chat_message`, conversation queries | `aiassist/AssistantSession.cpp` | Sidecar, tier 2 |
| Local music model setup | `acestep_install`, `acestep_download_models`, `acestep_setup_cancel`, `acestep_setup_status` | `music/MusicSetup.cpp` | Not served. The panel states that it needs a full server (Q3). |

All generation calls of the timeline go through one class,
`nt::ai::GenerationTransport`, with `configure(server, token)` and
`send(command, data, requestId)`. In a local timeline the app configures it
with the sidecar URL, and the "Open a server timeline" refusals are removed.

## 3. The store port

### 3.1 What exists

`ProcessingContextModelInterfaces` in
`packages/runtime-core/src/model-interfaces.ts` is the persistence port of a
run. It is a set of optional functions with the user id as an argument. It
has two implementations today:

| Implementation | File | Used by |
|---|---|---|
| Drizzle | `packages/websocket/src/session/model-interfaces.ts`, installed once with `setDefaultModelInterfaces` in `server.ts` | The full server |
| Daemon | `native/graph-runner/guest/host/models-daemon.mjs`, over the host function `models.call` | The graph-runner guest |

It covers settings, assets, jobs, threads, messages, workflows, projects,
entities and the four document kinds. Workflow nodes and scripts read data
through it.

### 3.2 The defect

The session handlers and the agent capabilities do not use the port. They
call the model classes of `@nodetool-ai/models` directly:

| Code | Direct calls |
|---|---|
| `packages/websocket/src/session/media-generation.ts` | `Prediction.findForUser`, `Asset.find`, `saveProjectAsset`, `deleteProjectAssetFile`, `getAssetAdapter` |
| `packages/execution/src/generation-tracker.ts`, `generation-lifecycle.ts`, `generation-recovery-worker.ts` | The lifecycle creates predictions and attempts, binds provider requests, records outputs and tracks destination attachments. Recovery claims leases and retries due work. |
| `packages/websocket/src/generation-recovery.ts`, `timeline-generation-recovery.ts` | The recovery worker's adapters save output assets and apply recovered media edits to timeline clips. |
| `packages/websocket/src/session/chat-turn.ts` | 16 operations on `Thread`, `Message`, `Project`, `Job`, `Workflow`, `Skill`, `Memory`, `Prediction`, `Asset` |
| `packages/agents/src` | 36 files import `@nodetool-ai/models` |

### 3.3 The design

1. The port stays in `runtime-core`, which has no dependency on a database.
   It grows where a handler needs a method it lacks.
2. The handlers and the generation lifecycle move onto the port. Their
   imports of `@nodetool-ai/models` and `asset-services` go.
3. The Drizzle implementation gets the new methods. It is what the cloud
   runs, with Postgres and the multi-user rules.
4. A new workspace `packages/daemon-store` holds the daemon implementation
   for Node. It takes one function `call(method, params, payload)`. The
   mapping of `models-daemon.mjs` moves into it, and the guest file is built
   from it, so the guest and Node share one mapping.
5. A new workspace `packages/daemon-client` supplies `call` in Node. It
   speaks wire version 1 of [daemon.md section 4](daemon.md#4-wire-protocol).

The daemon filters rows by its owner (D2 of the native store). The daemon
implementation refuses a call whose user id is not that owner.

### 3.4 What the port needs for tier 1

| Group | Methods | Daemon side |
|---|---|---|
| Generation records | Accept once, bind the provider request, claim and renew leases, find due attempts, save each output and track its attachment. | The four row kinds in section 4.2 |
| Asset from a stream | A variant of `createAsset` that takes a readable stream or a file path, not `content: Uint8Array` | `assets.stage`, then `assets.import` |
| Timeline attachment | Read the destination timeline and save the recovered take against the revision read. | Existing document load and compare-and-set save |
| Keys | Provider keys | `secrets.get` |
| Settings | `getSetting`, `listSettings` | `settings.list` |

Use one local fal video edit with a `timeline_clip` destination as the case
for T2 and T3. `GenerationController::submitMediaEdit` sends `generate_media`.
The shared handler records the prediction and attempt before submission, then
binds the fal request ID. For each decoded output it records the output key
and index, imports the asset and marks the output ready. For the requested
clip, recovery reads the saved edit and the timeline, adds the take using
the generation ID, and marks the attachment complete. A retry recognizes
that take if the document save already committed. Run this case against
both store implementations, including a retry after the document save.

## 4. Tier 1 design

### 4.1 Process

| Topic | Design |
|---|---|
| Package | A new workspace `packages/sidecar` with the executable `nodetool-sidecar`. It is a composition: the WebSocket host, the tier 1 handlers, `daemon-store` and `daemon-client`. It depends on no package that depends on `@nodetool-ai/models`, `models-core` or `database-sqlite`. A dependency guard checks this, as the guard of `server-minimal` does. |
| Handlers | `generate_media`, `lookup_generations`, `cancel_generation`, `generate_text` and `transcribe_audio` move out of `packages/websocket/src/session/commands.ts` and `media-generation.ts` into a package that both compositions import. `packages/websocket` keeps its routes and calls the moved handlers. |
| Generation lifecycle | Move the tracker, lifecycle and recovery worker onto the port. Both hosts supply output and attachment adapters through the port. The full server also supplies the webhook inbox that the worker reads before polling. The sidecar runs the polling pass with the inbox disabled. |
| Not `server-core` | `packages/server-core/src/index.ts` is a workflow-job host on the `Repository` of `models-core`. It knows `run_job`, `cancel_job` and `reconnect_job` and none of the messages of section 2. |
| Start | The app starts the sidecar at the first call of section 2, with the code path of `BundledServer` (`native/timeline/src/server/BundledServer.{h,cpp}`): a free loopback port, the log file, the owner process and the user lock files. The app passes `--data-dir`, so the sidecar finds the daemon endpoint of that folder. |
| Stop | The owner stops the sidecar as `stopBundledServer` does today, and at quit, which SIGTERM and SIGINT also start (`native/app-host/include/nodetool/app_host/quit_signals.h`). The app passes `--exit-on-stdin-close` and holds the write end of the sidecar's stdin, so a sidecar whose app crashed or was killed exits by itself and releases its daemon session. A request in flight is left to the recovery of 4.4. |
| Access | Loopback only. The app passes a bearer token of 32 or more characters in the environment, and the sidecar refuses a connection without it. The one user of the sidecar is the owner of the daemon. |
| Webhook token | `media-generation.ts` encrypts the token of a fal webhook with `getMasterKey()`. The lifecycle builds that webhook only when the server has a public HTTPS address (`NODETOOL_PUBLIC_URL`, `generation-lifecycle.ts:289`). The sidecar has none, so it passes no `publicUrl` and no `encryptCallbackToken`, and recovery uses the lease and the poll. In step T5 the encrypt function becomes an option that the composition injects, so the sidecar bundle does not import `@nodetool-ai/security` and never reads the master key. |
| Package layout | `backend/` holds `sidecar.mjs` and the Node binary in `runtime/`. A check on the unpacked package asserts that no `.node` file exists. |

### 4.2 Generic row operations in the daemon (gap C14)

T2 adds descriptors for `prediction`, `generation_attempt`,
`generation_output` and `generation_attachment` over the server's existing
tables. Each descriptor names its columns, validator and owner and project
scope. Child rows inherit scope through the prediction. Reads and writes
check parent links so an output, attempt and attachment belong to the same
generation. TypeScript owns the transitions (R7).

| Method | Meaning |
|---|---|
| `rows.put {kind, row}` | Insert a validated row. `conflict` when the id exists. |
| `rows.patch {kind, id, expect, set}` | Update the columns of `set` only when every column of `expect` has the given value. It answers the row, or `conflict` with the current values of the `expect` columns. A transition and a lease claim are both this call. |
| `rows.list` | Extend the existing request with optional `where` and `order` for descriptor-backed kinds. Each filter names a filterable column, an operator (`=`, `in`, `<`, `>` or `is null`) and a value when needed. Order by declared columns with the row ID as the final tie-breaker. |
| `rows.batch {ops}` | Run `put` and `patch` in one transaction. A batch can include a read-only `check {kind, id, expect}` with the same equality test as `patch`. An output or attachment update includes a check on the owning attempt's lease owner and version. A failed check or write rolls back the batch. |

T2 adds the capability `rows.generic.v1` for these operations. The sidecar
requires it in `hello.want` before sending filtered requests. The existing
`rows.read.v1` request keeps `kind`, `projectId`, `query`, `limit` and
`cursor` with their existing semantics. Both forms return the page payload
and `{nextCursor, hasMore}` of [daemon.md section 7.2](daemon.md#72-rows).
Test a legacy client paging through a project on the new daemon and a
sidecar paging through filtered, ordered rows with equal sort values.
Against a daemon advertising only the old capability, the sidecar handshake
must fail before it issues a query.

These four are the first form of the row engine, S1a of
[architecture-learnings.md](architecture-learnings.md#4-deferred-simplification-of-the-daemon).
C14 needs it now, so S1a moves forward. The other simplifications of that
list still wait.

A Node server that opens the same folder reads these rows with its own model
classes, because they are the same tables (Q2 of the daemon plan).

### 4.3 Daemon client in TypeScript

`packages/daemon-client` implements the frame layout of
[daemon.md 4.2](daemon.md#42-framing), `hello` and `welcome`, request,
response, cancel and `goodbye`, discovery of the endpoint from the data
folder, and the start of the daemon on demand. Tier 1 needs requests with a
payload. The change feed comes with tier 2.

The oracle is the C++ codec. A fixture file of encoded frames from
`tst_daemon_wire` is decoded by the TypeScript client, and frames from the
TypeScript client are decoded by the C++ test. A loopback test runs the
TypeScript client against a real `nodetool-daemon`.

The sidecar says `{kind: "trusted", name: "sidecar"}` in `hello`. Q2 holds
the question of a narrower grant set.

### 4.4 Recovery

The sidecar writes no recovery code. The durable generation lifecycle of the
server runs on the port: the record is written before the provider call, the
provider's request is bound to the attempt when the provider returns it, a
lease marks the worker, and reconcile and sweep find interrupted work.

| Case | Result |
|---|---|
| fal accepted the paid POST, but the sidecar exited before storing the provider request ID | The worker records `submission_unknown` and preserves the generation for lookup. It never repeats an ambiguous paid POST. |
| The request ID is bound to the attempt, but the sidecar exits before import | The worker claims the lease, polls that request ID, saves the output and applies its destination attachment. |
| Two app processes each start a sidecar on one folder | The lease claim is a conditional update, so one sidecar recovers a generation and the other gets `conflict`. |
| The app asks `lookup_generations` with request ids | The handler answers from the records. `MusicJobs.cpp` already polls this way after a disconnect. |
| Import committed, but the output still says `saving` | Replay the saved handle. The daemon returns the committed asset with `replayed: true`. Mark the output ready and resume the attachment. |
| `cancel_generation` | Record the cancellation request. The worker asks the provider to cancel the bound request and records the observed result. |

T3 adds a nullable `pending_import` field to the shared generation output
schema and its migrations. For a daemon import, finish streaming into the
staging file, then persist its `{handle, assetId}` on the output under the
attempt lease **before** calling `assets.import`. On success, check the
returned asset ID and atomically set `asset_id`, mark the output ready and
clear `pending_import`. Existing rows and Drizzle imports leave the field
null. This keeps a reserved ID distinct from a published asset.

On restart, resolve a pending import with its recorded handle first. If the
daemon reports that the handle was never published, fetch the bound output
again, stage it and record the replacement handle before importing. If the
reply was lost, retry the same handle. The daemon's journal and replay rules
are specified in [daemon.md section 4.10](daemon.md#410-reconnect).

The result is streamed into the staging file of `assets.stage`. That changes
both the live download in `packages/runtime/src/providers/fal-provider.ts`
and the recovery download in `packages/websocket/src/generation-recovery.ts`.
Each uses the existing checked fetch and streams the response to the asset
adapter. The full server runs the same handlers.

`fal_ai` is the first provider. It serves video, speech and music with one
key. Every provider of `packages/runtime` that needs no native addon follows
with no design change.

### 4.5 Milestone 1

Open and edit a local project in the packaged timeline with Node stopped.
Start the clip edit from section 3.4. The app starts the sidecar and obtains
the provider key from the daemon. Use a loopback fal queue and a fresh edit
for each test. Stop the sidecar at the indicated boundary, restart it on the
same folder and check the persisted result.

| Stop the sidecar | Expected after restart |
|---|---|
| After the fake accepts the submission, before the provider request ID is persisted | Exactly one paid POST. Lookup returns the original generation with an unknown submission. Recovery creates no output asset. |
| After the request ID is bound, before import | The worker polls that ID. The destination clip gains one take linked to the ready output. Exactly one POST, one generated asset row and one generated file. |
| After the daemon commits the import, before the output is marked ready | Replay returns the original asset ID. The output is ready, the attachment is complete and the clip contains one generated take. A further recovery pass leaves the counts at one POST, one generated asset row and one generated file. |

Run the full server's generation suites on the shared handlers and worker
with Drizzle. Record the packaged size of `backend/` and verify one edit
manually against the real provider.

## 5. Tier 2 and gate G1

Gate G1 is decided: the agent turn moves to the sidecar, and no agent loop
runs in a guest. D24 of the [host interface plan](host-interface-native.md)
is replaced when step T9 ships.

Today `native/providers` is the client of a stateless Node child on stdio,
which runs `processChat` with `web_fetch` and the host tools.
`HostProviderChatBackend` keeps the thread and message storage in C++. This
is a step and not the end:

| Part | At T9 |
|---|---|
| `native/providers/sidecar/agent-turn.mjs` | Its turn logic is reused in the `chat_message` handler where the server's handler lacks it. |
| The stdio protocol and the child start in `native/providers/src/providers.cpp` | Deleted. The chat UI calls `chat_message` on the sidecar through `ServerSession`. |
| `HostProviderChatBackend` | Deleted. The handler stores threads and messages through the port. |

`chat-turn.ts` moves onto the port first. The port has the thread and message
methods. It lacks these, which the handler calls today: the project of a
thread, the ownership check of a project, the skill list, the memory list,
and job creation. Each becomes a port method with a Drizzle side and a daemon
side on the generic operations of 4.2. Memories and skills need gap C8.

The capabilities of `packages/agents` follow by module. The first task of
that step is a count: the call sites of `@nodetool-ai/models` that the tools
of the native assistant reach, by capability module. A module whose storage
the daemon does not serve stays off in the native assistant. Until a module
moves, the assistant of a server timeline has more tools than the assistant
of a local timeline, and the app states that where the assistant opens.

## 6. Size

Measured on macOS arm64 in this repository:

| Item | Size |
|---|---|
| `electron/backend-bundle`, the full backend | 555 MB |
| Its `_modules/` folder | 347 MB, most of it native addons: `webgpu`, `node-av`, `better-sqlite3`, `sharp`, `pdfium` and others |
| The Node binary, v24.22.1 | 117 MB |

The sidecar is the Node binary plus one JavaScript bundle. The estimate for
the bundle is 15 to 25 MB. No one has built it, so milestone 1 records the
real number. A packed-size budget check then guards it, as
`scripts/minimal-packed-consumer.mjs` does for `server-minimal`.

## 7. Open questions

| | Question | Recommendation |
|---|---|---|
| Q1 | Do the entity chooser, the asset browser search and the production review work at S10? They need `assets.search`, which is part of gap C11 (size L, on demand). | Port the name and tag search of C11 before S10, and leave the content index on demand. |
| Q2 | Does the sidecar get a grant set in place of `trusted`? The daemon reads grants from a manifest file ([daemon.md 5.3](daemon.md#53-identity)). | Yes, after milestone 1. |
| Q3 | Who serves the `acestep_*` setup commands, which install local Python models? | No one in the native package. The panel names the full server. |
| Q4 | Does the full bundled server stay in the release channel during the transition? | Yes, until the S10 test passes. Then it leaves the native package. |
| Q5 | Do several app processes share one sidecar per data folder, with a record in the folder and an idle exit, as the daemon has? | After milestone 1. Until then the `BundledServer` owner rules apply. |

## 8. Steps

Sizes are S, M and L as in the native store design. Each step leaves the full
server's suites green, because the server runs the moved code.

| | Step | Depends on | Size |
|---|---|---|---|
| T1 | `packages/daemon-client`, with the frame fixtures and the loopback test (4.3) | | M |
| T2 | Add the four C14 row descriptors, lease-checked batches and list interoperability tests for the clip edit in sections 3.4 and 4.2. | | M |
| T3 | Add the port methods for the same edit, the pending import migration and streamed asset persistence. Implement the Drizzle side. | | M |
| T4 | `packages/daemon-store`: the daemon side of the port in Node, and the guest file built from it | T1, T2, T3 | M |
| T5 | Move the lifecycle, recovery worker, output and attachment adapters, and tier 1 handlers onto the port. Stream both live and recovered downloads (4.1, 4.4). | T3 | M |
| T6 | `packages/sidecar`: the composition, the bundle, the dependency guard, the start through `BundledServer`, and `GenerationTransport` on the sidecar URL | T4, T5 | M |
| T7 | Milestone 1 (4.5) on a package | T6 | S |
| T8 | `chat-turn.ts` on the port, with the missing methods | T4 | M |
| T9 | The sidecar serves `chat_message`. The stdio child and `HostProviderChatBackend` are deleted. | T8, C8 | M |
| T10 | Capabilities onto the port, by module | T9 | L, in parts |
| T11 | The full server in local mode uses `daemon-store` and stops opening SQLite. | T10, the gaps for every table it uses | L |

T1, T2 and T3 have no dependency on each other and can run at the same time.
T2 is C++ and needs the daemon build. T1 and T3 are TypeScript.
