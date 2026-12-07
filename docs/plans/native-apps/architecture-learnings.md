# Native apps: architecture learnings and the deferred simplification

This document records what the review of the daemon and the server taught,
which rules follow, and which simplifications wait. It explains the decisions
of [sidecar.md](sidecar.md) and Q26 of the
[daemon plan](daemon.md#13-decisions-after-review). Read it before you add a
method to the daemon or move logic between C++ and TypeScript.

## 1. Target architecture

| Part | Owns | Language |
|---|---|---|
| Daemon | All local data: rows, documents, files, secrets, the change feed. It is the only owner of the folder for every local client. | C++ |
| Node | Provider calls and agent logic. One implementation serves every product. | TypeScript |
| Native apps | Editing, playback and rendering. | C++ and QML |

Three statements complete the picture:

1. A native app has two backends. Data goes to the daemon locally, or to a
   server remotely. AI goes to a Node endpoint over the `/ws` messages of
   `ServerSession` in both cases.
2. The sidecar is a build profile of the server, not a second program. It is
   the server with fewer features and with the daemon as its store.
3. The Node server in local mode moves onto the daemon later. Electron and the
   native apps then open one folder at the same time, and `better-sqlite3`
   leaves the desktop bundle. The cloud server keeps Drizzle, Postgres and the
   multi-user rules.

## 2. Learnings

| | Learning | Evidence |
|---|---|---|
| L1 | "No Node on the desktop" was the wrong goal. The right goal is "edit with Node stopped". | The first goal led to a planned fal client in C++ (C13) and to an agent loop in QuickJS (D24). Both copied TypeScript that must exist anyway. The QuickJS provider guest was built, packaged and deleted. |
| L2 | The daemon is right as a storage engine and wrong as a second backend. | Its cost comes from the parts that know what a row means: the sketch file renderer (about 2 050 lines with libvips), the entity marker search, the settings catalog, and one hand-written store per group of tables. |
| L3 | A second implementation of a rule is a permanent cost. | The cloud keeps the TypeScript save rules. The daemon has amendments D1 to D4 where it differs on purpose. Golden fixtures catch only the drift that has a case. |
| L4 | Provider code and agent code have different coupling to storage. Plan them apart. | No file in `packages/runtime/src` imports `@nodetool-ai/models`. 36 files in `packages/agents/src` do, and `chat-turn.ts` and `media-generation.ts` call the model classes directly. |
| L5 | A store interface exists already, and half the code does not use it. | `ProcessingContextModelInterfaces` in `packages/runtime-core/src/model-interfaces.ts` has a Drizzle side (`packages/websocket/src/session/model-interfaces.ts`) and a daemon side (`models-daemon.mjs`). Nodes and scripts use it. Agent capabilities and session handlers do not. That is the defect to fix, not a reason for a new interface. |
| L6 | The size of the Node package comes from native addons, not from JavaScript. | The full backend is 555 MB, and 347 MB of it is `_modules/`. The Node binary is 117 MB. A sidecar with no addon is the binary plus one bundle. |
| L7 | A paid provider request needs a durable record before the provider answers. | `MusicJobs.cpp` polls `lookup_generations` after a disconnect. A process that keeps jobs in memory loses a request that the user paid for. |
| L8 | Recovery that exists must not be written twice. | The server records predictions and provider attempts, saves individual outputs and tracks their destination attachments. Its recovery worker uses leases to resume this work. A second recovery in C++ (option O6 of the review) would have copied it. |
| L12 | "The daemon writes one row" was too small a picture of C14. | A recovered timeline edit needs conditional updates, filtered lists and atomic writes across generation, attempt, output and attachment records. That is a generic engine, not one method, and it is the reason S1a moves forward. |
| L9 | A design that follows a premise step by step can be wrong at the end although each step was sound. | Q5 and Q24 removed the server, C13 and D24 followed from that, and each looked small. Check a new step against section 1, not only against the step before it. |
| L10 | Several independent reviews of one plan found what one review missed. | The second review found D24 and the in-memory download. The third found that `models-daemon.mjs` does not serve the agent tools and that `server-core` is the wrong base. |
| L11 | The performance gain of the daemon is not measured. | No comparison of cold open and a 5 MB save between the daemon and the Node server exists. Section 5 holds the measurement. |

## 3. Rules

| | Rule |
|---|---|
| P1 | A method belongs in the daemon only when it needs the atomicity of the write lane (a transaction, compare-and-set, a file publish) or must work with Node stopped. Everything else is built from generic methods by the caller. |
| P2 | No new hand-written store with product logic. A new table gets generic reads and writes with a generated validator, the scope check and compare-and-set. |
| P3 | Rules beyond structure live in TypeScript only, above the store interface. |
| P4 | A session handler is written once, against the store interface. The server and the sidecar run the same file. |
| P5 | The sidecar owns no data and holds no native addon. |
| P6 | No provider client and no agent loop in C++ or in a guest. |
| P7 | A gap of size L in the daemon is a warning. Question the gap before the schedule. |

C14 is the first case of P2: the daemon serves generic row operations on the
generation tables, and TypeScript owns the states and the recovery
([sidecar.md 4.2](sidecar.md#42-generic-row-operations-in-the-daemon-gap-c14)).

## 4. Deferred simplification of the daemon

The decision is to ship on the current daemon and simplify later. The one
exception is S1a, which C14 needs. The old
stores work and have fixtures, so their cost does not grow while they wait.
The server code is about 17 900 lines and its tests are about 12 700.

| | Simplification | Removes | Agent hours | Do it when |
|---|---|---|---|---|
| S1a | A row engine driven by descriptors: table, columns, scope (direct or inherited), validator, cascade list, and the flags "has versions" and "has a project file". Generated from the schema. | Nothing yet. It stops new stores. | 3 to 4 | Now, as step T2 of [sidecar.md](sidecar.md#8-steps). C14 needs it. |
| S1b | Fold `read_store`, `row_write_*`, `lifecycle_store` and the row parts of `gap_store` into the engine. | Most of about 6 700 lines | 8 to 12 | A change touches the store |
| S2 | The writer supplies the sketch file. The native editor has the pixels and Node has `sketch-file.ts`. The daemon publishes the staged file atomically under the folder lock. | `sketch_render.cpp`, `sketch_file.cpp`, `sketch_zip.cpp` and libvips in the daemon | 4 to 6 | After milestone 1 of the sidecar. It changes the save protocol. |
| S3 | Entity logic moves to the app and the graph-runner guest. The daemon keeps the metadata write with compare-and-set. | `row_write_entities.cpp` | 2 to 3 | A change touches entities |
| S4 | Grants stay at "trusted plus project scope". No new grant rule per method until a native mini app ships. | Nothing. It stops growth. | 0 | Now, as a rule |
| S5 | One versions engine for document versions and text versions. "One version per agent turn" is the caller's rule. | Part of `version_store.cpp` and `text_versions.cpp` | 3 to 4 | With S1b |
| S6 | The oracle tests the engine once and one parity case per descriptor. | Suites per method | 2 to 3 | With each step above |

The whole list is 25 to 35 agent hours. The estimate comes from file sizes
and not from a read of the stores, so a read comes first. Builds run one at a
time under the memory rule, and each fold needs the daemon suite under ASan
and TSan.

Two costs grow while the list waits:

1. Each open gap built the old way (C1, C5, C11) adds to S1b.
2. The server migration multiplies the number of tables. Each of them must
   be a descriptor of the engine, not a store.

Not part of the list: the wire protocol, the lifecycle, the Windows pipe, the
upgrade handoff, crash recovery, the three-phase save flow and secrets. They
are the reason a single owner is safe.

One candidate needs a measurement before a decision: `native/protocol` is
about 252 000 lines of generated C++ validators. An interpreter over schemas
exported from Zod could replace them, at a possible cost in speed on a 5 MB
timeline and in error parity.

## 5. Open measurements

| | Measurement | Decides |
|---|---|---|
| M1 | Cold open and a 5 MB timeline save, through the daemon and through the Node server | Whether performance is a reason to grow the daemon. Below a factor of 2, the reasons that remain are "edit with Node stopped" and the single owner. |
| M2 | The size of the sidecar bundle in a package | Whether the estimate of 15 to 25 MB holds. Milestone 1 records it. |
| M3 | The call sites of `@nodetool-ai/models` that the native assistant's tools reach, by capability module | The methods of the store interface and the first tool set of tier 2. |

## 6. Order of the remaining work

The steps T1 to T11 are in [sidecar.md section 8](sidecar.md#8-steps).
In short: the daemon client, the generic row operations and the grown store
port come first. Then the generation code moves onto the port, the sidecar
profile ships tier 1, the chat turn and the capabilities follow, and the
local Node server moves its store to the daemon last.

## 7. Options that were rejected

| Option | Why not |
|---|---|
| A C++ client of the fal queue API (the first C13) | A copy of `fal-provider.ts`, kept in step by fixtures. Rule P6. |
| The agent loop in a QuickJS guest (D24) | A second agent runtime with a smaller tool set. Rule P6. |
| A `generate` call on the stdio child with the record and the recovery in C++ (O6) | It needs no TypeScript daemon client, but the server needs that client anyway, and the recovery would exist twice. Rules P4 and L8. |
| A sidecar on `server-core` or `server-minimal` | Both are workflow-job hosts on their own SQLite repository. They serve none of the messages the timeline sends. |
| A port of `models-daemon.mjs` alone for the agent tools | The agent tools do not read through `modelInterfaces` yet (L5). |
| A full rewrite of the daemon stores now | 25 to 35 agent hours with no gain for the user. Section 4 defers it. |
