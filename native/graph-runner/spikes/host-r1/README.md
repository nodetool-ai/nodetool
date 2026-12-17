# R1/R3 spike: document save and load in the QuickJS guest

Throwaway code for R1 and R3 of `docs/plans/native-apps/host-interface-native.md`.
It changes no file outside this directory. The changes the guest needs are copies
in `guest/` and edits of the in-memory module contract in `contract-changes.mjs`.

## Result

Machine: Apple M4 Pro, 12 cores, 24 GB, macOS 27.0, Node 24.22.1 (Node only as
reference). Guest: QuickJS bytecode, release archives of the runner. Fixture: 5.0 MB
timeline, 4,667 clips, 1,789 tracks, 319,472 JSON values, 2,274 referenced assets,
migrated database of 106 tables. Memory free 52% at the start. One process per
benchmark step, on a fresh copy of the fixture.

| Target | Measured (median / p95, runs) | Verdict |
|---|---|---|
| T12 start, at most 200 ms | 534 / 552 ms (25). With the lean bundle 286 / 292 ms (25) | Miss |
| T12 resident, at most 40 MB | 193 MB footprint added, 208 MB resident (25). Lean 134 MB and 149 MB | Miss |
| T9 save acknowledged in 500 ms at p95 | 975 / 1004 ms (25), native hash and UTF-8 | Miss |
| T9, same with the alternatives A, B and C below | 482 / 500.1 ms (25) | Miss by 0.1 ms. No margin: ack starts after the request text is a JavaScript string. The call takes about 9 ms more than the guest total |
| Whole save with the project file and the reference set | 1556 / 1701 ms (25). Alternatives 1023 / 1131 ms (25) | Not a target |
| T13 load in 250 ms | 428 / 543 ms with output Zod (25). 83 / 87 ms without it (25). 9.0 / 9.4 ms as stored text (25) | Miss with output Zod |
| T7 small row get, p99 10 ms | median 0.2, p95 0.2 ms (200), idle guest | p99 not computed. Not measured under a job or a save |
| Zod parse of 5 MB | QuickJS 335 / 357 ms. Node 66 / 80 ms (25 each) | |
| Compiled parse of the same schema | QuickJS 77 / 154 ms. Node 17 / 22 ms (25 each) | |
| JSON.parse, JSON.stringify of 5 MB | QuickJS 29 / 43 ms, Node 11 / 8 ms (25 each, medians) | |

The write guest holds 392 MB footprint after 25 saves and 360 MB with the
alternatives. The pure-JavaScript variant reaches 861 MB.

Functional checks (`bench.mjs check`): one transaction, rollback, stale base refused,
project file equals the stored document and its hash, no partial file, folder lock free.

## Second run, 2026-12-03

Tree: compiled schema checks in place of Zod (merge 05a5cf7da9,
`docs/schema-checks.md`) and one reference walk per save (b1e08f1d3d). The save in
`service.mjs` now follows `saveDocument`: the router input goes through
`timelineUpdateInput` of `@nodetool-ai/protocol/schema-checks/timeline.js`, the
stripped report always runs, `checkSaveAttach` takes the stored text and the sent
document, and `publishSave` reuses its `refs`. The load checks its output with the
compiled `timelineSequenceResponse`. The fixture uses the migrated
`document_mutations` table and writes the current reference set, as an earlier save
would. Bundle 4.06 MB (3.6 MB bytecode). `bench.mjs check` passes all 7 checks.

Method: `node bench.mjs <out> save`. 5 processes of 25 saves each (125 samples), native
hash and UTF-8, `service.bin`. Memory free 51 to 60 percent at each process start.

| What | Median / p95 (125) |
|---|---|
| T9 ack (request text to COMMIT) | 527 / 565 ms |
| Whole save, with project file and reference set | 918 / 1042 ms. Host call 931 / 1057 ms |
| request JSON.parse | 28 / 32 ms |
| read row, authorize | 7 / 7 ms |
| check (compiled `timelineUpdateInput`) | 99 / 101 ms |
| stored JSON.parse, JSON.stringify | 28 / 29, 45 / 47 ms |
| stripped report | 110 / 115 ms |
| attach rule | 166 / 179 ms |
| compare and set | 42 / 44 ms |
| COMMIT | 0.2 / 9.7 ms |
| project file | 165 / 263 ms |
| reference set | 222 / 229 ms |
| GC threshold 64 MB (`SPIKE_GC_THRESHOLD`): ack, whole save | 532 / 572, 940 / 1098 ms |
| T13 load with the compiled output check | 183 / 202 ms (check 99 ms). Without it 83 / 104 ms |

Memory after 25 saves, the same in all 5 processes (`JS_ComputeMemoryUsage`,
`malloc_zone_statistics`, `phys_footprint`): QuickJS malloc 308 MB of which 264 MB
in use, malloc in use 382 MB, footprint 934 to 1062 MB. With the 64 MB GC threshold:
217, 174, 284 MB and 937 to 1022 MB. The footprint is 2.5 to 3.5 times the live malloc
heap, so most of it is freed pages the allocator keeps.

`sample` of one process, 25 s at about 1.7 ms, scaled to a 931 ms save (`sample` shows
C frames only, QuickJS functions are inside `JS_CallInternal`). Above 10 ms per save:
`js_array_every` with callees 254, `js_json_parse` 149, `JS_JSONStringify` 94, host
operations 77 (of them the spike host functions 31, SHA-256 about 13), `JS_GetOwnPropertyNames2` 57,
regular expressions (`js_regexp_test`, `lre_exec`) 52, SQLite `sqlite3_step` 38
(checkpoint and `fsync` 14 and 12), property and atom creation 30 to 46 each, object
free 30 to 44. `JS_RunGC` is under 10 ms per save, which is why the higher threshold
does not change the time.

Changes in this run: the bundle entry and fixture as above, `host_r1.cpp` prints
`after` memory and reads `SPIKE_GC_THRESHOLD`, `bench.mjs` has the `save` mode.

## Smaller write guest, idle collection, 2026-12-03

Changes: `"sideEffects": false` in `@nodetool-ai/protocol`. The Zod timeline
schema and alternative A moved from `service.mjs` to `alternatives.mjs`, which only
`lean.bin` bundles (`alternatives-entry.mjs`). The save passes the merged document
and its duration to `updateFieldsIfUnchanged`, so the write does not parse the
text again. The runner collects garbage only when no call is queued for 100 ms and
the heap is above 1.25 times its size after the last collection. `host_r1.cpp`
applies the same bound after each call and leaves the collection out of the
call's time, because in the runner no waiting call pays it.

Method: `node bench.mjs <out> save` (5 processes of 25 saves), 25 `start` runs, and
one memory plan of 4 saves with the heap before a forced collection, then one save
with `setLive("1")`. Memory free 48 to 54 percent. Before: binaries built before
commit 9172413303 (no collection after a call), except the heap between saves, which is
from commit 9172413303 (a collection after each call).

| What | Before | After |
|---|---|---|
| Bundle, bytecode | 4.06 MB, 3.63 MB | 3.90 MB, 3.50 MB |
| T9 ack, median / p95 (125) | 522 / 550 ms | 491 / 502 ms |
| Whole save (guest total) | 908 / 1025 ms | 879 / 901 ms |
| compare and set (the write no longer parses the document) | 41 / 46 ms | 11 / 12 ms |
| T13 load, compiled output check | 182 / 188 ms. 259 ms with a collection after each call | 181 / 185 ms |
| Start, median / p95 (25) | 429 / 435 ms | 362 / 371 ms |
| Base heap after open (QuickJS malloc, forced GC) | 151.8 MB | 116.2 MB |
| Malloc in use after open | 182.7 MB | 138.7 MB |
| Peak live heap in a save | 241 MB | 196 MB |
| Heap between saves (QuickJS malloc, no forced GC) | 157 to 212 MB, 308 MB after 25 saves. 152 MB with a collection after each call | 116 to 136 MB, 116 MB after 25 saves |
| Footprint after 25 saves | 985 to 1079 MB | 638 to 691 MB |

The sideEffects flag alone cuts `service.js` from 4,055,525 to 3,899,050 bytes
(767 to 741 modules). The protocol schemas that `models` and the checks use stay.
A collection cannot be interrupted once it starts, so a call that arrives during
the idle collection still waits for it.

## Memory of the save, 2026-12-03

Method: `SPIKE_HEAP=1` and a plan step with `"heap": true` print every
`JSMemoryUsage` field after a forced `JS_RunGC`, and `malloc_zone_statistics`.
`setLive("1")` records the live heap (`__spike.liveHeap`, forced GC) at each mark
of a save. `setStop(name)` ends a save after one mark.

- No leak. After load, after open and after each of 25 saves, the forced-GC heap is
  the same: QuickJS malloc 151.8 MB, 810,600 objects, 32,163 atoms, 31,167 strings.
  Malloc in use is 180.6 MB after open and 216.9 MB from the first save on (the
  SQLite and host side, outside QuickJS, grows once by 36 MB).
- The 308 MB of the second run is garbage. QuickJS runs its GC when the heap passes
  the threshold, then sets the threshold to 1.5 times the heap at that moment
  (`js_trigger_gc`). A GC inside a save sees the save's peak, about 250 MB.
- Live heap inside one save (MB): start 161.8, request parse 180.8, read row 195.8,
  check 207.1, stored parse 226.1, stringify 236.1, compare and set 251.2, then flat.
  The peak holds 100 MB above the base: four document strings and two parsed copies
  of the document, and the 11 MB check output.
- One copy: the document text as a QuickJS string is 10 MB, because 55 characters
  above U+00FF make the whole string two bytes per character. One `JSON.parse` of it
  is 19 MB malloc (14.5 MB `memory_used`), 72,000 objects and 292,000 properties.

## Where the time of a save goes (2026-12-02) (medians, native hash)

request JSON.parse 28, row and authorize 7, Zod parse 341, stored JSON.parse 29,
JSON.stringify 45, stripped report 107, attach rule 373, SQLite compare and set 42,
commit 0.2 (p95 10), snapshot 6 to 13, project file 161,
reference set 410 ms. Acknowledged time is request text to COMMIT, so it excludes the
project file and the reference set. SQLite is under 10 percent. Pure-JavaScript
SHA-256 and UTF-8 add 16 s of project file and 3 s of reference set per save
(the guest SHA-256 is `@noble/hashes`).

One `sample` profile each: JS_RunGC itself, without its callees, is the top of stack in
about 25 percent of the start, 7 percent of the Zod step and 5 percent of the save.
A higher GC threshold is not measured.

## Alternatives measured

A, B, C and E were measured together, in one run of `lean.bin`.

- A. The schema compiled to one plain function (`compile-schema.mjs`). The schema
  stays the only rule: an unknown check runs the Zod check, an unknown type runs Zod,
  a refused document goes to the full Zod parse. `check-compiled.mjs` compares verdict
  and output on the fixture, every example, 2,100 random mutations and every value
  shape, and fails when a bound check is removed from the compiler. Zod 341 to 77 ms.
- B. The stripped report runs only when the compiled parse saw an undeclared key.
  107 to 0 ms.
- C. `refsOf` takes the parsed value and remembers its key tests. Attach rule
  373 to 253 ms. A stored current set instead of `refsOf(before)` is not measured.
- D. Without output Zod the load is 83 ms. Stored text is 9 ms. The host would then
  validate nothing the row writer did not.
- E. `sideEffects: false` for protocol, timeline, models, models-core, app-runtime,
  game-runtime, security, security-core and document-services (`SPIKE_LEAN=1`) cuts the bundle
  2.7 to 2.0 MB and the start 534 to 286 ms. Schema construction at module load is
  most of the rest (protocol alone is 252 ms and 135 MB, zod is 5 ms and 14 MB,
  the env is 3 ms and 10 MB, single runs). Lazy schema construction is not measured.

## Required changes before M4

1. Contract: `@nodetool-ai/runtime` exports `NestedFolders`, `WorkspacePathError`,
   `isReservedWorkspaceKey`, `getProjectFolderResolver` and the resolver setter,
   without `guest/host/runtime.mjs` pulling in the media modules.
2. Contract: single-slot `node:async_hooks.AsyncLocalStorage`. The slot holds until
   the callback promise settles.
3. `node:os` hostname and uptime from the host. `node:fs/promises` link, readlink,
   exclusive open with a writable handle. `node:timers/promises`.
   `process.pid` and `process.kill(pid, 0)`.
4. `@nodetool-ai/asset-services` is whole-unavailable in the contract. The folder lock
   (`project-asset.ts`) must move to a module without media and thumbnail imports.
5. Folder lock file outside the project folders: `<db>.locks/`, inside
   `sqliteDirectory`, so the files capability already covers it.
6. `guest/host/workspace.mjs`: `LocalWorkspace.write` is not atomic (no temporary
   file and rename).
7. The same class: `isNestedFolder` reads `.nodetool/` in the granted folder, and
   the files capability answers EACCES for it. The save fails at that point. It needs a
   host check.
8. Several writable project folders. The files capability grants one `workspaceDir`.
9. SHA-256 and UTF-8 host operations. Without them a 5 MB save takes 20 s.
10. `@nodetool-ai/storage` key helpers `assetKeyOwner`, `normalizeStorageKey` and
    `setAssetFolderPathLookup`.
11. `packages/runtime-core/dist/fake-host.js` imports `InMemoryStorageAdapter` from
    `@nodetool-ai/storage`, which the contract does not classify.
12. Save rules, attach rule, `document-refs` and `publishSave` live in
    `packages/websocket/dist/lib`, and the save is in a router. `collectStrippedPaths`
    lives in `execution/timeline-debug`, which loads typegpu and yoga.
    `packages/agents` timeline-document-save pulls the compositor for the unseen file
    edit import. The service bundle must leave that import out.
13. The models index pulls `game-runtime` and `acorn`. The database lazily loads
    `postgres` and `@1password/sdk`. The bundle leaves all of these out.

## Files

- `fixture.mjs`, `request.mjs`: migrated database, 5 MB document, save requests.
- `build.sh`, `host_r1.cpp`: the host. `gr::Guest` directly, because
  `GraphRunner::call` is not on this branch. Native hash and UTF-8 with `--native`.
- `bundle.mjs`, `contract-changes.mjs`, `guest/`, `entry.mjs`, `service.mjs`: the bundle.
- `alternatives-entry.mjs`, `alternatives.mjs`: `lean.bin` (`SPIKE_LEAN=1`), the
  service plus the Zod alternatives and the `step` operation.
- `probe-entry.mjs`: the unchanged contract's problem list (`--unmodified`).
- `bench.mjs`: `check` and `bench`. Output in `native/graph-runner/build/host-r1`.
- `check-compiled.mjs`: compiled parse against Zod.

## Not measured

Two projects open at once. A load through a second guest. `cancelCall` and
`query_only`. A document whose clips are all single-take. A schema built lazily.
Non-Apple and non-release builds.

## After S4

The guest shims (guest/, packages/, contract-changes.mjs) are removed. The
documents module in guest/modules/documents/ replaces them, so build.sh and
bundle.mjs no longer run. The measurements above stay as the record.

## The write module after S4, 2026-12-03

Method: `module-serve` of the documents module (`nodetool-graph-runner`, release),
5 processes of 25 timeline saves on the fixture above (125 samples). The time is
the whole call: request text in the runtime to the end of the call. Step times
come from a build with `Date.now()` marks in `save.js`, `guest.js` and
`run-call.js` (one process of 25 saves, medians).

| Step | ms |
|---|---|
| input decode and compiled `timelineUpdateInput` | 150 |
| read row, authorize | 7 |
| prepare (stored parse and stringify) | 72 |
| attach rule | 202 |
| transaction to COMMIT | 49 to 55 |
| project file | 7 |
| reference set | 247 to 255 |
| response (`toTimelineSequence`), stringify | 31, 44 |
| runtime outside the guest (payload in, `onGuestEnd` parse and dump) | about 68 |

Request to COMMIT is about 490 ms, as in the spike's T9 ack (491 / 502 ms). The
901 / 962 ms of the first M6 run is the whole call, which also holds phase 3
(reference set, project file) and the 5 MB response. That is the spike's "whole
save" (879 / 901 ms), not a regression. The JSON boundary, the workflow graph
check (workflow saves only) and the change_log triggers add no measurable time.
T9 against the whole call needs the acknowledgement at COMMIT: phase 3 and the
response after the reply.

| What | Before | After |
|---|---|---|
| Bundle, bytecode | 5.66 MB, 5.56 MB | 3.86 MB, 3.80 MB |
| Heap after open (forced GC) | 98.0 MiB | 48.5 MiB |
| Start | 194 to 212 ms | 90 to 97 ms |
| Whole call, median / p95 (125) | 885 / 918 ms (60 % free) | 898 / 961 ms (45 % free, busier machine) |

Changes: `sketch-file` and `project-archive` import `unzipBounded` from
`unzip-bounded.ts`, so the bundle no longer builds the Zod timeline schema of
the bundle codec at load (52 MiB). Compiled checks are `/* @__PURE__ */`, so
unused ones leave the bundle. The text-encoding package is a slice: the banner
installs the encoders.
