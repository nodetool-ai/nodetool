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

## Where the time of a save goes (medians, native hash)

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
- `probe-entry.mjs`: the unchanged contract's problem list (`--unmodified`).
- `bench.mjs`: `check` and `bench`. Output in `native/graph-runner/build/host-r1`.
- `check-compiled.mjs`: compiled parse against Zod.

## Not measured

Two projects open at once. A load through a second guest. `cancelCall` and
`query_only`. A document whose clips are all single-take. A schema built lazily.
Non-Apple and non-release builds.
