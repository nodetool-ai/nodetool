# Protocol imports in the QuickJS guests

Question: how can the guests load only the `@nodetool-ai/protocol` modules they
use, so that Zod schemas are not all built at module load?

No file in `packages/` or in other native directories changed. The prototype
lives in the session scratchpad (`bundle-pi.mjs`, `pure-plugin.mjs`, probe
entries). It is a copy of `spikes/host-r1/bundle.mjs` with two extra esbuild
plugins.

## Recommendation, ranked

1. Write guest: import no Zod schema at run time. The default save path already
   uses the compiled checks only (`spikes/host-r1/service.mjs:114`,
   `updateInput = checks.timelineUpdateInput`, line 41). The Zod
   `timelineDocument` import (`service.mjs:16`) serves only the spike
   alternative A and the `zod` bench steps. Without it, together with item 2,
   the start falls from 492 to 210 ms and the QuickJS heap from 154 to 69 MB.
2. Add `"sideEffects": false` to `packages/protocol/package.json`, then to the
   other packages of the `LEAN` list (`spikes/host-r1/contract-changes.mjs:43`).
   Protocol has no top-level statement other than declarations (one regex hit,
   `dist/graph.js:203`, is inside a function), so the flag is safe for it. With
   the flag, one barrel import costs 3 ms instead of 300 ms.
3. Optional: mark top-level schema declarations `/* @__PURE__ */` in the
   protocol build output. It removes unused schemas inside a module that stays.
   Gain is small (6 MB, 36k objects, about 10 ms on the write guest).
4. Do not convert schemas to lazy getters (option b) and do not use dynamic
   `import()` (option d). Reasons below.

## Measurements

Machine: Apple M4 Pro, macOS 27.0. Guest: `build/host-r1/host-r1` (QuickJS,
release archives), `start` mode, `--native`, fixture copy. Heap is
`JS_ComputeMemoryUsage` `malloc_size` after open, objects is `obj_count`.

### Write guest (`spikes/host-r1/entry.mjs`), 5 processes each

| Variant | Bundle JS / bytecode | Start ms (5 runs) | Load ms | Footprint | QuickJS heap | Objects |
|---|---|---|---|---|---|---|
| today | 4.06 / 3.63 MB | 485-518 | 448-460 | 206 MB | 154.2 MB | 824,719 |
| pure marks only | 4.01 / 3.59 MB | 461-480 | 423-441 | 193 MB | 143.2 MB | 762,402 |
| `sideEffects: false` (`SPIKE_LEAN=1`) | 3.17 / 2.90 MB | 334-346 | 298-308 | 143 MB | 104.5 MB | 558,522 |
| lean + pure marks | 3.14 / 2.88 MB | 327-345 | 290-309 | 135 MB | 98.1 MB | 522,410 |
| lean + pure, no Zod timeline import | 3.04 / 2.81 MB | 201-212 | 169-178 | 101 MB | 69.2 MB | 358,151 |

The last variant saves and loads correctly: a plan of 3 saves and 1 load with
the compiled output check returns `ok` for all 4 calls, the same as today.
Save times are unchanged (about 920 ms whole save after the first).

### Probe bundles (env plus one import), 3 runs each

| Entry | Plain: start / heap / objects | With `sideEffects: false` + pure marks |
|---|---|---|
| env only | 31 ms / 3.3 MB / 13,034 | same |
| `schema-checks/timeline.js` (whole module) | 37 ms / 5.2 MB / 14,761 | same |
| `api-schemas/timeline.js` (Zod) | 105 ms / 36.5 MB / 195,803 | 103 ms / 36.2 MB / 194,388 |
| `import * as` the barrel | 290-309 ms / 105.2 MB / 579,849 | same (all names used) |
| `{ shortResourceId }` from the barrel | 324-335 ms / 103.8 MB / 576,646 | 30 ms / 3.3 MB / 13,038 |

The generated checks module is 1.02 MB of source but costs 2 MB of heap at
load. Its size does not matter for load. The Zod schemas do.

Node, one process per module (`--expose-gc`, heap after `gc()`, Zod loaded
first): `dist/index.js` 103 ms / 72 MB. Heaviest single modules:
`api-schemas/index.js` 95 MB, `api-schemas/host.js` 43 MB,
`api-schemas/sdk-v1-operations.js` 42 MB, `timeline-tool-contracts.js` 37 MB,
`timeline-tool-params.js` 37 MB, `ws-commands.js` 27 MB,
`api-schemas/documents.js` 25 MB, `api-schemas/timeline.js` 23 MB. Every
`schema-checks/*.js` module is under 1 MB. These include the modules each one
imports, so they overlap.

## 1. Import graph

Source: the esbuild metafiles. Protocol bytes are `bytesInOutput`.

| Guest | Metafile | Bundle | Protocol | Zod | Modules that import the barrel |
|---|---|---|---|---|---|
| Write guest (host-r1) | rebuilt, `entry.mjs` | 3.91 MB | 1.64 MB, 168 modules | 427 KB | 57 |
| Graph runner guest | `build/guest.js.meta.json` | 25.1 MB | 1.09 MB, 170 modules | 429 KB | 223 |
| Provider guest | `native/host/providers/build/provider-guest.js.meta.json` | 3.80 MB | 564 KB, 171 modules | 427 KB | 153 |

- Write guest: direct subpaths are `api-schemas/timeline.js` and
  `schema-checks/timeline.js` (`service.mjs:16,19`). Everything else arrives
  through the barrel, from `models` (base-model, job, asset, entity, storyboard,
  run-trace), `timeline`, `game-runtime` (pulled by the models index, README
  item 13 of host-r1) and `document-services`. Largest protocol modules:
  `schema-checks/timeline.js` 1,019 KB, `api-schemas/timeline.js` 98 KB,
  `api-schemas/timeline-tool-params.js` 91 KB, `native-game.js` 39 KB,
  `api-schemas/workflows.js` 26 KB, `ws-commands.js` 22 KB, `messages.js` 20 KB.
- Graph runner guest: largest are `timeline-tool-params.js` 128 KB,
  `api-schemas/timeline.js` 101 KB, `index.js` 53 KB,
  `timeline-tool-contracts.js` 46 KB, `native-game.js` 40 KB. Barrel importers
  include `runtime`, `runtime-core`, `node-sdk`, `execution-core` and the guest
  host modules (`guest/host/models.mjs`, `context.mjs`, `runtime.mjs`,
  `scheduler-support.mjs`).
- Provider guest: built from `src` (`nodetool-dev` condition). It holds
  `api-schemas/timeline.ts` 98 KB, `native-game.ts` 39 KB and
  `api-schemas/workflows.ts` 26 KB, which the agent loop does not use. All
  arrive through the barrel from `runtime` providers.

`package.json` `exports` of protocol has 104 subpath entries, including
`./api-schemas`, `./api-schemas/*.js`, `./schema-checks/*.js`, `./sha256`,
`./run-trace`, `./zod-schema`, `./native-game`. There is no `./schema-rules/*`
entry and no `sideEffects` field (only `packages/analytics` sets one).

With `sideEffects: false` the barrel stops being the problem: esbuild follows
`export *` by name. What stays is what the used names reach inside protocol:

- `closure.js` (for `refsOf`) imports `api-schemas/sketch.js`.
- `native-game.js`, `messages.js`, `graph.js`, `game3d` stay through names from
  the barrel that `game-runtime` and `models` use.
- `ws-commands.js` imports `api-schemas/timeline.js`. The pure marks drop it in
  the write guest.

## 2. What runs at load

Protocol `src` has 144 modules that import Zod at run time (outside
`schema-checks/`), 1,475 top-level `const X = z.…` declarations and 139
derived ones (`X.extend`, `.merge`, `.pick`, `.omit`, `.and`, …). There is no
`.register`, `.meta` or `globalRegistry` use and no `z.config` call. So the
load cost is plain schema object construction: each `z.object` with its shape,
checks and chained copies. A module that stays in the bundle builds every
schema it declares, because esbuild treats a `z.object(...)` call as a side
effect. The esbuild `pure` option does not help, because `z` is an import, not
a global (tested: no schema dropped).

## 3. Options

### a. Subpath imports and `sideEffects: false`

- Cost: one line in each `package.json`. Subpath imports alone need edits at
  57 to 223 import sites per guest and do not help while protocol modules
  import each other. The flag does the same work without the edits.
- Gain: write guest 492 to 340 ms, 154 to 104.5 MB.
- Risk: a module that registers something at load would be dropped. Protocol
  has none. For other packages, check each before setting the flag.

### b. Lazy schema construction

- Getters (`getX()`) change every caller (`x.parse` to `getX().parse`) and
  every `z.infer<typeof x>`, which needs `ReturnType`. 1,614 declarations,
  and the server, web and agents packages import them.
- `z.lazy(() => …)` keeps the call sites, but the result is a `ZodLazy`: no
  `.shape`, `.extend`, `.pick` or `.omit` on it, which the derived schemas use.
  The compiled-check generator supports `lazy` but walks through it.
- The pure marks give most of the same gain without a change to callers.
  They come from an esbuild `onLoad` plugin over `packages/protocol/dist`, or
  from a build step that writes them into `dist`. 1,137 marks in 168 files.
- Verdict: not worth it. The schemas that stay are the ones the code uses.

### c. No Zod schema in the guests

- Write guest: the save and the load need none. The only run-time Zod use is
  the spike's own alternative A (`service.mjs:28,108`) and the `zod` bench step
  (`service.mjs:272-285`). Removing the import is the largest single gain:
  start 340 to 210 ms, heap 98 to 69 MB.
- Code that still needs Zod at run time in the guests: Zod schemas that are not
  in `COMPILED_SCHEMAS` (for example `runTraceParentSchema` in
  `models/dist/run-trace.js`), tool input schemas the agent loop converts to
  JSON Schema (`toolSchemas`, `timeline-tool-params`), and `.extend` or
  `.parse` calls in `models`, `timeline` and `game-runtime`. Each such name
  keeps its module and every schema that module declares, unless option 3 is
  also applied.

### d. Dynamic `import()`

`gr::Guest` loads one module from bytecode
(`native/graph-runner/src/kernel/guest.cpp:352-391`) and sets no module loader.
`JS_SetModuleLoaderFunc` is set only for the JavaScript sandbox session
(`src/host/sandbox_session.cpp:1647`), and that loader refuses dynamic
`import()` once locked (line 1435). Chunks would need a loader in `gr::Guest`,
a bytecode file per chunk and a change to the contract check. It moves the
cost to the first call, which is the save. Not recommended.

## Not measured

- The graph runner and provider guests with the flag. Only their metafiles were
  read.
- The remaining 66 MB above the env floor in the lean write guest, split over
  `models`, `drizzle-orm`, `game-runtime` and protocol. A bisect of those is
  the next step.
- Behavior of the other `LEAN` packages under the flag beyond the save and
  load plan above.
