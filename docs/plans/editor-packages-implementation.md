# Editor packages implementation plan

The first milestone is to edit, undo and reopen a JS script in both the
workspace and a standalone browser page. The workspace uses the server.
The standalone test installs local tarballs and runs the WASM core in memory
with the API offline. Both use the same editor root.

The [design](../editor-packages-design.md) defines the [layers](../editor-packages-design.md#target-layers),
[ports](../editor-packages-design.md#ports) and [decisions D1–D9](../editor-packages-design.md#decisions).
Keep the wire protocol, persisted formats and shared undo semantics intact.
This plan covers the React editors. Application and Game keep their existing
hosts while the shared session code moves.

## Delivery order

Each row lists **direct prerequisites** for merging the change. A dash means
work can start immediately. Rows with the same prerequisites can proceed in
parallel. Split large moves by adapter or consumer, keeping the previous web
entry point working until its replacement passes the same tests.

| Action | Phase | Deliverable | Requires |
|---|---|---|---|
| A1 | 0 | [Import inventory and regression baseline](#a1-inventory-coupling-in-both-directions) | — |
| A2 | 0 | [Browser document client and compatible server exports](#a2-split-the-client-without-importing-database-models) | — |
| A3 | 0 | [Portable backend conformance tests](#a3-make-the-backend-contract-runnable-in-a-browser) | A2 |
| A4 | 1 | [Enforced package and web import rules](#a4-enforce-the-import-graph) | A1, A2 |
| A5 | 1 | [Browser transport for the server host](#a5-resolve-the-sdk-dependency-before-packaging-the-server-host) | — |
| A6 | 1 | [Typed host and port tests in web](#a6-define-the-host-a-mounted-editor-receives) | A1, A2 |
| A7 | 1 | [Web host and resource subscriptions](#a7-route-server-changes-to-subscribers) | A6 |
| A8 | 1 | [Detached draft lifecycle and host-owned flush](#a8-separate-detached-drafts-from-app-registries) | A7 |
| A9 | 2 | [Shared live session lifecycle](#a9-implement-the-session-base-in-the-editor-kit) | A7 |
| A10 | 2 | [Extras adapter and JS Script session](#a10-migrate-extras-through-js-script) | A8, A9 |
| A11 | 2 | [Other live adapters and removal of registry dispatch](#a11-convert-the-remaining-session-modules-one-kind-at-a-time) | A10 |
| A12 | 3 | [Independent JS Script root inside web](#a12-reach-zero-js-script-violations) | A4, A10 |
| A13 | 4 | [UI kit and resolved media](#a13-move-ui-primitives-and-media-rendering) | A4, A6 |
| A14 | 4 | [Editor kit and compatibility exports](#a14-move-the-editor-kit) | A11, A12, A13 |
| A15 | 5 | [Isolated browser install check](#a15-build-a-browser-consumer-outside-the-workspace) | A13 |
| A16 | 5 | [Memory host with workflow and JS Script fixtures](#a16-implement-the-memory-host) | A3, A14 |
| A17 | 5 | [Server host used by web and Electron](#a17-package-the-server-host) | A3, A5, A14 |
| A18 | 5 | [JS Script package and standalone page](#a18-pack-js-script-and-run-it-standalone) | A15, A16 |
| A19 | 5 | [Pilot acceptance across hosts](#a19-decide-whether-to-proceed-beyond-the-pilot) | A17, A18 |
| A20 | 6 | [Shared records and host composition for linked editors](#a20-break-the-links-between-script-storyboard-and-timeline) | A19 |
| A21 | 6 | [Script package](#a21-extract-script-editor) | A20 |
| A22 | 6 | [Storyboard package](#a22-extract-storyboard-editor) | A20 |
| A23 | 6 | [Markdown document package](#a23-extract-document-editor) | A21, A22 |
| A24 | 6 | [3D model package](#a24-extract-model3d-editor) | A21, A22 |
| A25 | 6 | [Audio package and clip save integration](#a25-extract-audio-editor) | A21, A22 |
| A26 | 6 | [Sketch package](#a26-extract-sketch-editor) | A21, A22 |
| A27 | 7 | [Timeline package and linked editing](#a27-extract-timeline-editor) | A23, A24, A25, A26 |
| A28 | 7 | [Read-only marketing embed](#a28-replace-timeline-embed-pruning) | A27 |
| A29 | 8 | [Workflow extraction decision](#a29-decide-the-scope-of-workflow) | A28 |
| A30 | 8 | [Retire compatibility paths](#a30-remove-compatibility-exports-after-one-release) | A29 |

**Start with A1, A2 and A5.** After A7, develop detached saves and live
sessions in parallel. They meet at A10. Begin porting the other kinds in
A11 once A9 lands, then remove the last dispatcher after A10. A14 brings
together the session adapters, JS Script root and UI kit. A19 requires both
the server integration and the standalone page to pass.

The prerequisites before A23–A26 and A27 reflect the
[rollout order](../editor-packages-design.md#migration).
They add no editor-to-editor package dependencies.

### Decisions before release

The [standalone and release decisions](../editor-packages-design.md#standalone-and-release-decisions)
resolve Q1–Q3. Q4 distinguishes asset editing from live document editing.

| Question | Decision | Effect on delivery |
|---|---|---|
| Q1 | Use the [local example](../../examples/jsscript-editor/README.md) for A18. Build [Creative Canvas](../../plugins/pi-roam-canvas/README.md) first for Pi Roam. | Reload resets the example. The native plugin persists boards in Pi and shares editing geometry through the dependency-free canvas core. |
| Q2 | Keep UI, editor and host workspaces private. | Pack them locally. Include `document-client` and `timeline-core` in the release closure of their public dependants. Before any public editor release, verify that its entire required workspace dependency tree ships together. |
| Q3 | Keep Workflow in web after A29. | Share its session infrastructure in A11. Metadata, run state and node UI stay in web. |
| Q4 | Treat Audio as an asset editor in A25. | [LiveDocumentKind](../../packages/protocol/src/document-ops/kinds.ts) has no audio kind. If shared live PCM editing is required, gate A25 on a separate protocol, core, history and storage design. |

## Phase 0. Establish the baseline and client

### A1. Inventory coupling in both directions

Create `scripts/check-editor-boundaries.mjs` and expose its inventory with
`npm run check:editor-boundaries -- --report`. Walk the TypeScript
import graph from editor components, hooks, stores and workspace surfaces.
Record imports into the editor too, including demo entries, agent bridges and
other editors. Distinguish the F5 wrapper from the files that must move.
Report the importer, resolved target, rule, owner and inspected file total.

Store existing web violations by file, rule and target in
`web/editor-boundary-baseline.json`. Count repeated edges. Compare against
the merge base so a new edge cannot replace an old one or pass by editing the
baseline. Verify an intentionally forbidden import fails, a removal passes,
and an empty scan fails. Capture the existing JS Script journeys and timeline
embed build outputs for later comparison.

### A2. Split the client without importing database models

Move the live methods of [DocumentBackend](../../packages/document-services/src/backend/types.ts),
their protocol types, the plain `ProjectScope` shape, backend errors and
[OptimisticDocumentSession](../../packages/document-client/src/session.ts)
to `packages/document-client`. Keep scope validation, access checks, evaluators,
reducers, persistence and backend selection in `document-services`.

Resolve the legacy save signature before moving declarations.
`saveLegacy` accepts [server hooks](../../packages/document-services/src/document-kinds.ts)
and returns model rows through [SaveDocumentResult](../../packages/document-services/src/save.ts).
Give the client the live interface. Extend it in the server's existing
`/backend` export with the unchanged generic `saveLegacy` method. Keep the
old `/optimistic` and error exports pointing at the same implementations.
The [Workflow adapter](../../web/src/stores/workflowLiveSession.ts) consumes
the live interface. Detached saves use A8.

Run the optimistic session and backend tests through the old imports and the
new client. Assert error identity across imports, deterministic rebase,
bounded queues and replay. Typecheck a packed client consumer without
`models`, `runtime`, Node types or a DOM at module load. Check emitted
declarations as well as JavaScript. Rebuild the lean server consumer.

### A3. Make the backend contract runnable in a browser

Move the [shared cases](../../packages/document-client/src/testing.ts)
to a test-only `document-client/testing` export. Inject timing, assertions
or the test runner, seeding and teardown. Remove the Node timer import and
keep Vitest out of the production entry. Use the existing
`saveWorkflowLegacy` fixture hook for the legacy revision step. Keep database
inspection and collaborator-specific assertions on supporting fixtures.

Update the [workspace](../../packages/websocket/tests/document-backend-conformance.test.ts)
and [daemon](../../packages/websocket/tests/document-backend-loopback.test.ts)
runners to import the export. Preserve native, WASM and database coverage.
Require both browser hosts to exercise the common workflow cases, including
node contracts, deterministic IDs, atomic rejection with `failedIndex`,
mutation replay, stale revisions, grouped undo, guarded redo and UI hints.
Add JS Script cases for code edits, port ordering, checkpoint and reopen.
Prove a backend that accepts a stale revision fails the suite.

## Phase 1. Introduce the host in web

### A4. Enforce the import graph

Set `nodetool.layer` on each frontend package and read its manifest and
public export map. Resolve aliases, relative paths across packages,
type imports, re-exports and lazy
imports. Enforce the design's layer matrix, including the F3 sibling ban,
F1–F3 peers, and forbidden server dependencies through transitive imports.
Reject undeclared dependencies and private subpaths.

Check the browser entries of mixed packages explicitly. For example,
[`timeline`](../../packages/timeline/package.json) has optional server peers and
Node-specific exports. Keep those out of browser entry graphs and actual
browser installs. Fail if a browser entry reaches one. Verify that WASM
loading still works in Node and in a browser. Test both a permitted import
and a failing indirect import for each restriction.

Wire `check:editor-boundaries` into root lint. Apply web
`no-restricted-imports` through the ESLint config that
[`lint:design`](../../web/package.json) actually runs. Generate restrictions for
clean files from the same rules. Use the per-edge baseline for those still
migrating. Run the report in CI and reject new violations in either group.

### A5. Resolve the SDK dependency before packaging the server host

[`sdk/package.json`](../../packages/sdk/package.json) lists `websocket` and
`runtime-core` as dependencies. [The client](../../packages/sdk/src/client.ts)
exposes the server's `AppRouter` in its types. A browser subpath alone would
still install the server. First demonstrate this with an isolated install.

Keep the full SDK client in the app composition layer initially. Let the F4
adapter take the typed subset of procedures, authenticated fetch and change
feed it uses. Have web bind its existing client and verify the SDK client
satisfies the same shape. For a self-contained `createServerHost({ baseUrl,
getToken })`, isolate the SDK's browser transport and declarations from the
server dependency tree before making it a direct F4 dependency. Preserve the
existing SDK host export and test existing full SDK consumers.

Pass when an isolated transport fixture typechecks and bundles without the
server, native clients or web aliases, and a real client can load a snapshot
and observe another writer's change. Test token refresh and disconnect recovery.
Repeat the install against the finished package in A17.

### A6. Define the host a mounted editor receives

Define [`CoreHost`](../../packages/document-client/src/ports.ts) in F0.
Expose [`EditorHostProvider`](../../packages/editor-kit/src/host.ts),
`useHost()` and `usePort(name)`. The root takes `host`, `documentId` and typed
optional slots. Use protocol values and small capability interfaces. Add
methods only as callers migrate. Run these contract cases against the web
adapter first and reuse them in A16 and A17.

| Capability | Contract and observable result |
|---|---|
| Required `documents` | Reuse A2 and add `subscribe(kind, id, onChange)`. Unsubscribe removes only that listener. A3 checks mutations and history. |
| Required `media` | Resolve and release URLs, read bytes, get, search, upload and replace using host storage. A failed lookup returns a usable error. An asset locator never enters an HTML media attribute. |
| Required `notify` | Deliver severity, message and optional action to the right host. Report a failed operation once with its context. |
| Optional `navigation` | Route document, asset and settings requests to the host. Preserve resource identity and project scope. |
| Optional `generation` and `models` | Verify estimate, start, progress, cancellation, model listing, defaults and remembered choices. Stop callbacks on disposal. |
| Optional `preferences` | Read a typed subset and release subscriptions on unmount. |

An absent capability hides dependent controls and shortcuts. An absent slot
leaves no empty dock. Test two providers side by side. If an editor caches
results, use the host's QueryClient, editor-prefixed keys and separate cache
scope for each host and project.

### A7. Route server changes to subscribers

Extract `createTrpcDocumentBackend` and `mapTrpcLiveError` from Workflow.
Inject the live client. Preserve server-derived identity, project scope,
conflict details and retryable errors. Compose this with asset, notification
and navigation adapters in web. Supply it to [WorkspaceShell](../../web/src/components/workspace/WorkspaceShell.tsx)
and standalone routes. Inject the same host when creating non-React stores.

Feed subscriptions from [resourceChangeHandler](../../web/src/stores/resourceChangeHandler.ts)
through the existing `GlobalWebSocketManager`. Normalize resource aliases,
including `timelinesequence` and `imagedocument`. Route asset updates to the
appropriate text or model subscriptions. Keep query invalidation in web.
Handle UI hints separately and signal catch-up on reconnect or missing deltas.
Route each migrated kind once, keeping the old dispatch only for unmigrated kinds.

Extend `resourceChangeHandler.test.ts` with two listeners on the same ID,
unrelated kinds and hosts, one unsubscribe, an early self-echo, a missed
revision and a reconnect. Assert one delivery per listener and no extra socket.

### A8. Separate detached drafts from app registries

Keep [the sync controller](../../web/src/stores/documentSync.ts), merge,
history and temporal logic reusable. Leave socket startup, tab-close checks,
cloud window drafts, agent flush lookup and notification presentation with
the host. Inject per-instance load, create, compare-and-swap save and flush
callbacks for drafts that need them. Implement the same callbacks over
seeded documents in A16.

Follow [document synchronization](../document-sync.md) for debounce, merge,
retry IDs and revision adoption. Each editor instance must use only one save
path at a time. Drain pending saves before attaching a live session. Recover
buffered local edits if initialization fails. A live conflict must never
trigger a blind whole-file
save. Test dirty close, save during typing, replay after a lost reply,
concurrent writes and failed attachment. Update [the sync audit](../../scripts/check-document-sync-boundary.mjs)
and its inventory as entry points move.

## Phase 2. Share the live session lifecycle

### A9. Implement the session base in the editor kit

Build a generic session around `OptimisticDocumentSession`. The kind adapter
supplies the WASM loader, store-to-document conversion, operations, delta
patching and conflict presentation data. The base owns attachment, initial
buffering, subscriptions, flush, checkpoint and disposal. Leave queueing,
rebase, mutation IDs and history reconciliation in the existing client.

Subscribe before requesting the snapshot, buffer changes during load and
replay only revisions newer than the snapshot. On a gap, request deltas from
the last confirmed revision and honor snapshot fallback. On close or ID
change, release the subscription and WASM handle and ignore late completions.
Test a delayed load, an edit during load, out-of-order acknowledgements,
duplicate feed events, queue limits, undo with pending edits and remounts.

### A10. Migrate Extras through JS Script

Separate the shared extras handle and document-specific transforms in
[`extraDocumentLiveSession.ts`](../../web/src/stores/extraDocumentLiveSession.ts).
Give JS Script its own adapter. Keep the reusable extras infrastructure
available to the other kinds without importing the JS Script editor.
Let [each instance](../../packages/jsscript-editor/src/sync.ts) own its session and flush callback. When the initial load returns `NOT_FOUND`, create
the script with its local content and project. Preserve one writer identity
across save paths for the same editing session.

Run `extraDocumentLiveSession.test.ts` and both JS Script sync suites. Cover
sequential range patches, disjoint edits, local recovery on overlap, ordered
ports, explicit save and a failed initial load. Editing one document in two
views must leave both subscribed when focus changes.

### A11. Convert the remaining session modules one kind at a time

| Adapter and caller | Behavior to preserve in its existing live-session tests |
|---|---|
| `workflowLiveSession.ts` and `WorkflowManagerStore.ts` | Keep node contracts, deterministic IDs, React Flow patches, selection and scratch workflows in web. |
| `script/scriptLiveSession.ts` and `useScriptServerSync.ts` | Preserve lines, takes, typing groups and draft flush on close. Remove retained-session and flush maps from reusable code. |
| `storyboard/storyboardLiveSession.ts` and `useStoryboardServerSync.ts` | Preserve shot ordering, take updates, conflict handling and agent flush. |
| `timeline/timelineLiveSession.ts` and `useLoadTimelineIntoStore.ts` | Preserve disjoint marker and clip rebase, playback and selection during remote edits. Replace router-derived `WireSequence` with a portable type. |

After the last switch, remove `register*LiveSession`, `get*LiveSession` and
the corresponding dispatch and reconcile calls. Test reconnect across
different kinds, background tabs and multiple views of one ID. Verify a
remote operation changes the document once and undo reaches shared history.
Leave detached-only editors on A8 until their adapters pass.

## Phase 3. Prove the pilot inside web

### A12. Reach zero JS Script violations

Create `createJsScriptInstance()` and a root using only the host, document ID
and slots. Move the reusable code in `components/jsScript`, `stores/jsScript`
and `hooks/jsScript` behind that root. Keep tab titles, cloud window support,
list queries, command registration and the agent bridge in
[`JsScriptSurface`](../../web/src/components/workspace/JsScriptSurface.tsx)
or its host. Bind rename, demo replay and agent actions to the intended
instance. Remove imperative access to the old singleton.

The [run dialog](../../web/src/editor_host/jsScript/JsScriptRunDialog.tsx)
uses workflow widgets and `NodeStore`. The [console](../../web/src/editor_host/jsScript/JsScriptRunConsole.tsx)
imports `node-sdk/code-body`, whose package depends on the server runtime.
Supply run inputs and execution through a typed host slot with access to
the instance's flush operation. Keep REST execution, assistant chat and
app-specific controls outside the editor. Lazy-load Monaco and its workers.

Prove the app can create, edit, rename, undo, redo, save, reopen, run and
test. Verify the agent and UI both wait for a successful flush and decline
execution on failure. Mount two instances without the app router or tRPC
provider. Omit the slots and verify code, ports and settings still work.
Require an empty pilot baseline, including imports through local helpers.

## Phase 4. Extract shared packages

Apply the [workspace rules](../../packages/AGENTS.md#adding-a-new-package)
to each new package, starting with A2. Register it in the root workspaces
and [build references](../../tsconfig.build.json), update dependent manifests
and the lockfile, and check placement with `npm explain` and
`npm run fix:lockfile-libc`. Use the shared workspace version and build script.
Expose `nodetool-dev` source and packed ESM and declarations. Include JSX
configuration, CSS, fonts, locales and workers where needed. Check Vite,
TypeScript and Jest resolution separately.

Use the shared runtime ranges in [web's manifest](../../web/package.json)
for the D6 `peerDependencies` of F1–F3. Keep React context providers,
including react-i18next, on the host's runtime. Exercise development with
no prebuilt editor output.
Rebuild WASM only when core sources change. Check package builds for cycles.

### A13. Move UI primitives and media rendering

Move the portable parts of `components/ui_primitives`, `components/editor_ui`,
`components/themes` and the tokens they consume to `packages/ui`. Keep
`AppThemeRoot` and its settings and translation wiring in web. Replace
`ConfirmDialog` notifications and `SearchInput` settings with inputs.
Remove the timeline hook from `BatchedColorInput`. Pass presentation data
to preset controls so F1 never depends on the preset loader.

Define one `ResolvedMediaUrl` type. Give the F1 image, video and audio
primitives resolved URLs. Put locator resolution in the host, with F2
wrappers for editors and compatible web wrappers for current callers.
Test stale async results, missing assets and object URL cleanup. Extend
[the media audit](../../web/src/__tests__/mediaResolutionBoundary.test.ts),
design-token lint and primitive tests to the new paths. Prove an unresolved
locator is rejected, and check keyboard behavior, light and dark themes.

### A14. Move the editor kit

Move `web/src/editor_kit`, the shared session base, A8's portable controller,
`documentMerge`, `documentHistory`, `temporal` and
[`createInstanceHook`](../../web/src/stores/instanceStoreHook.ts) into
`packages/editor-kit`. Export port tests separately. Extract the reusable
document bar, keyboard scope and per-instance dock state. Keep tab types,
global commands and storage policy in web. Bind imperative callbacks to the
owning instance even after focus moves.

Re-export the kits from the old web paths for one release. Keep a single
context and store implementation. Verify a mixed old/new import tree,
two independent docks, shortcut focus, cleanup and draft recovery. Expand
the sync audit to follow package exports. Move test ownership with the code.

## Phase 5. Ship the pilot

### A15. Build a browser consumer outside the workspace

Extend [the packed-consumer script](../../scripts/minimal-packed-consumer.mjs)
with a browser profile. Retain the lean CLI and server checks unchanged.
First exercise UI alone. Pack the selected workspace dependencies locally,
install into an empty temporary project with declared peers, typecheck,
build and open it in Playwright. Exclude source aliases, workspace links
and app-specific Vite plugins. Avoid installing optional server peers
just because the monorepo contains them.

Inspect the installed tree and emitted chunks. Fail on duplicate shared
runtimes, server modules, missing declarations or private imports. Request
assets under a non-root base URL. Prove failure by omitting a required
asset and by injecting a forbidden dependency. Add a proposed
`npm run test:editor:packed -- <editor-package>` entry and wire it to CI for
affected editors, including changes to shared dependencies.

### A16. Implement the memory host

Build `packages/editor-host-memory` around host-owned documents keyed by
kind and full ID. Seed workflow and JS Script fixtures. Lazy-load the
[workflow and extras cores](../../packages/document-cores-wasm/src/index.ts).
Use separate authoritative and optimistic handles so a local edit cannot
confirm itself twice. Serialize writes per document. Validate expected
revisions, replay mutation IDs and publish changes only after atomic commit.

Implement deltas and snapshot fallback, operation batches, patches, grouped
undo and redo, checkpoints and UI hints. Keep shared history in the host,
view state in each editor. Provide seeded media, upload, notification capture
and A8 draft persistence. Omit unsupported optional capabilities. Use neither
`WorkspaceDocumentBackend` nor its persistence adapter in the browser.

Run A3 and A6 against real WASM. Two roots on one host must converge and
undo each other's confirmed edits. Two hosts seeded with the same ID must
stay independent. Verify reopen during the host lifetime and release
subscriptions, media URLs and handles on disposal.

### A17. Package the server host

Move the portable parts of A7 into `packages/editor-host-server` using A5.
Implement the document feed, asset REST operations, generation progress and
the optional capabilities used by web. Inject app navigation, preferences,
notifications and panel slots at F5. Reuse the web connection manager and
auth lifecycle in the Electron renderer. Leave daemon selection on the server.

Run A3 and A6 through the actual transport and repeat A5's consumer check.
Test authorization errors, retries, cancellation and reconnection while
another client edits. Verify web and Electron still load a saved script,
receive changes and flush before closing. Retire the old transport after A19.

### A18. Pack JS Script and run it standalone

Move A12 into `packages/jsscript-editor`. Export the root and host and slot
types. Use the [isolated locale provider](../../packages/editor-kit/src/locale.tsx)
with English available immediately and other languages loaded on demand. Switch the workspace and
[`JsScriptEditorSurface`](../../web/src/demo/doc/JsScriptEditorSurface.tsx)
to public imports. Use the same entry in the standalone page with A16,
theme and i18n. Load Monaco, workers and `extras.wasm` from packaged assets.

Run A15 with only the editor, memory host, required kits and peers. Block API
and socket access. Edit code and a port, perform undo and redo, checkpoint,
unmount and reopen against the same host. Verify English-only loading and
a second locale, with no global translator or app providers.

### A19. Decide whether to proceed beyond the pilot

Run the same edit, remote change, conflict, undo and reopen journey through
both hosts. Compare confirmed document content, revision transitions and
history, allowing for generated IDs. Exercise the JS Script UI tools in web
and the packaged page in CI. Update [the harness registry](../../packages/cli-harness/src/harness/registry.ts)
and verify affected-test selection reaches both adapters after a contract
change. Retain the build manifest, dependency tree and test results with
the change. Start A20 only when both paths pass without editor exceptions.

## Phase 6. Move the other editors

For A21–A27, first migrate the root inside web. Run the same fixture on the
memory and server hosts. For live kinds, prove load, edit, remote change,
undo and checkpoint before switching the writer. Keep the A8 path for
detached drafts. Audio uses the asset save tests in A25.

Only move a root with zero baseline entries. Move its store factories, hooks,
adapter, tests, locale namespace and lazy assets with it. Replace incoming
imports in web, demos and tools with the public root, host callbacks or slots.
Run A15 for that editor alone. Confirm it works without optional ports or
slots and retains the full workspace behavior when they are present.

### A20. Break the links between Script, Storyboard and Timeline

Resolve both directions before moving either editor. Reuse F0 records from
`protocol`, `storyboard` and `timeline`. Keep dependency order acyclic.
The storyboard core already depends on the timeline core.

| Existing dependency | Replacement and proof |
|---|---|
| Script's `useDeriveStoryboard` and `useScriptShotLinks` read the storyboard store. Storyboard's `ShotScriptPanel` reads Script. | Supply linked records through the host and render linked panels in slots. Derive a board, open the linked line and observe a subsequent edit without mounting a second editor. |
| `ScriptTakeWaveform` and `exportScriptAudio` import timeline playback and rendering. | Share pure sample and transcript transforms in F0. Inject media access and host rendering. Verify take selection, waveform range and exported duration. |
| `StoryboardPreview` renders `TimelineRenderer`. `ShotDesignFrame` constructs a timeline instance. | Give the host a preview slot with a typed scene input. Compare frame, timing and selection with the existing preview. |
| Script and Storyboard each have `timelineSync.ts`. Timeline reads their stores to show linked clips. | Put cross-document writes and invalidation in the host. Preserve document and shot IDs. Test an open and a closed timeline, undo and an update echo without a write loop. |

### A21. Extract `script-editor`

Convert `ScriptStore` and the script sync hook to instance ownership. Use
`script.wasm` for live edits. Route voice generation, model choice, playback
and timeline assembly through the capabilities established in A20. Preserve
the agent flush path. Test simultaneous scripts, a remote line edit while
typing, recording a new take, undo and reopening a detached draft.

### A22. Extract `storyboard-editor`

Scope board, shot selection, render preferences and preview state to the
instance. Keep long-lived generation jobs in the host, keyed by document
and shot. Use `storyboard.wasm`, A20's linked views and host media for
references. Test reorder during an active render, cancel, late completion
after a tab switch, a remote take edit and agent save before assembly.

### A23. Extract `document-editor`

Start at [TextSurface](../../web/src/components/workspace/TextSurface.tsx),
which mounts the formatted Markdown editor. Keep spreadsheet and PDF routing
in web. Adapt [Markdown synchronization](../../packages/document-editor/src/useMarkdownDocumentSync.ts)
to `text-document` through Extras. Preserve asset identity, block metadata,
embeds, cursor and source/visual mode conversion. Avoid applying both
Lexical and shared undo to one edit. Round-trip a document with embedded
media through a remote change, conflict recovery and reopen.

### A24. Extract `model3d-editor`

Separate [Model3DSurface](../../web/src/components/workspace/Model3DSurface.tsx)
from `components/model_editor`. Attach `model3d` through Extras and verify
conversion between the editable model envelope and GLB bytes. Keep viewing
unsupported assets in the host. Load Three.js on demand and move agent,
generation and external render actions behind host controls. Test a clean
reload, a competing save against a dirty model, transform undo, reopen and
disposal of GPU resources. Block the move if an edit loses binary data.

### A25. Extract `audio-editor`

Under Q4, keep sample history, effects, waveform and transport local to
`AudioSampleEditor`. Add a typed media operation for replacing an asset's
bytes. Supply agent and workflow actions from the host. The
[workspace save](../../packages/audio-editor/src/save.ts) replaces
the asset with WAV data. [Clip editing](../../web/src/editor_host/ClipAudioEditorDialog.tsx)
creates a new asset and repoints a single clip in one undo step. Compose
that dialog in an F5 slot. Test both outcomes, failed-save retry, original audio preservation
for other clips, and playback cleanup on unmount.

### A26. Extract `sketch-editor`

Build on `SketchInstance` and [SketchSessionStore](../../web/src/editor_host/sketch/stores/SketchSessionStore.ts).
Attach canonical `image_document` through Extras. Keep the `sketch` alias
at the adapter. Route layer blobs, generated bindings and thumbnail writes
through host media. Keep local history for detached work. Verify raster and
layer metadata, large edits, remote changes, undo, checkpoint and reopen
with real layer data. Switch focus during an upload and check both canvases.

## Phase 7. Move Timeline and replace the embed

### A27. Extract `timeline-editor`

Keep the stores in [TimelineInstance](../../packages/timeline-editor/src/stores/TimelineInstance.tsx)
per root. Replace the active-instance fallback for asynchronous work and
move generation jobs to the host. Use A11's session for saved sequences.
Preserve detached temporal undo, autosave and external merge. Resolve
`useLinkedScript`, `useLinkedShotTakes`, `TimelineScriptPanel` and
`TimelineShotPanel` through A20's host data and slots. Compose audio and
other editor dialogs in the app.

Switch workspace and standalone routes to the root. Keep the compositor,
codecs and optional renderers lazy. Exercise playback during another
writer's edit, linked take replacement, clip trim, keyframes, transcript,
undo and export. Verify two timelines with different selections and
playheads, including a job finishing in a background tab.

### A28. Replace timeline embed pruning

Mount the packaged editor with a read-only memory host in
[timelineEmbedEntry](../../web/src/demo/timeline/embed/timelineEmbedEntry.tsx).
Keep the film selector, simple controls and read-only notice. Prevent writes
before they reach history. Remove the router, tRPC and app translation
providers. Load English, fixture media and licensed fonts from the embed
base path. Remove English filtering and chunk pruning from the
[timeline config](../../web/vite.timeline-embed.config.ts) only. The
[node editor embed](../../web/vite.node-editor-embed.config.ts) also uses them.

Run `npm run build:timeline-embed --workspace=web`. Serve the output at
`/embed/timeline/` with the API blocked. Load Kite, Serein, Cadence and an
unknown slug. Play, scrub, zoom, select and attempt an edit. Check that the
document and revision remain unchanged. Compare emitted and loaded chunks
with A1, check font and compositor requests, and reject missing assets or
unrelated app code. Smoke-test the marketing iframe and node editor embed.

## Phase 8. Close the migration

### A29. Decide the scope of Workflow

The [standalone graph test](../../packages/workflow-runner/tests/workflow-editor.test.ts)
loads metadata, validates ports, connects nodes, exercises history and observes
a run without web stores. The [Workflow decision](../editor-packages-design.md#standalone-and-release-decisions)
keeps the node UI in web. Reconsider the package when a second host can
provide the catalogue, runtime, run controls, streaming and tool dispatch.

### A30. Remove compatibility exports after one release

Move callers of each old editor module to the owning package or app adapter.
Run `npm run check:editor-boundaries -- --report` to verify web imports,
including mocks, dynamic imports, tests and stories. Check external consumers
and build aliases before removing a forwarding module after one release.
Drop obsolete baseline entries and fail on regressions.
Retain the draft controller while any detached user remains. Update
[document sync](../document-sync.md), the [UI strategy](../../web/src/components/ui_primitives/STRATEGY.md),
workspace rules and package entry-point docs as their ownership changes.
Verify a clean build, source-based development, web and Electron smoke
tests and every packed editor. Publish only under the Q2 decision.

## Pi Roam delivery

This work can run in parallel with A20–A28. Its only shared implementation
dependency is the [canvas core](../../packages/canvas-core/README.md).

| Action | Requires | Acceptance test |
| --- | --- | --- |
| P1. Extract canvas geometry and commands. | A4 | Run the same movement, frame containment and placement cases in web and the dependency-free core. |
| P2. Define Pi card operations and permissions. | P1 | Read-only users receive no write methods. Reject a stale batch atomically. Preserve an independent undo branch for each author. |
| P3. Bind a native page to the board interface. | P2 | Verify keyboard, mouse, touch, image lifecycle, draft conflicts, permission changes and reopening through Pi's page and browser harnesses. |
| P4. Add agent tools and mentions. | P2 | Read bounded pages, preserve complete IDs and require current versions and grants on writes. |
| P5. Stage a local plugin and verify installation. | P3, P4 | Run board tests with only the shared core installed. Extract the archive, validate the SDK facets, install into a fresh Pi and confirm the board and plugin survive restart. |

When Canvas changes, the [editor workflow](../../.github/workflows/editor-packed.yml)
includes the verified archive in the `canvas` folder of the `editor-reports`
artifact. Follow the [plugin guide](../../plugins/pi-roam-canvas/README.md#install-the-archive)
for installation, local staging and browser commands. Keep Pi-specific data and
permission handling in the plugin. A future Timeline plugin can evaluate
its own renderer and storage requirements separately.

## Verification and rollback

For each implementation change run the [required checks](../../AGENTS.md#mandatory-post-change-verification)
after building packages. Include the relevant contract, sync, browser and
packed checks from the action. Record exit statuses. Confirm the affected
plan selects the moved tests. Update the selection tests when changing
[`buildPlan`](../../scripts/test-affected.mjs).

```sh
npm run build:packages
npm run test:affected
npm run typecheck
npm run lint
npm run dev:nodetool -- harness gate --base origin/main
```

Keep the host switch and the removal of its predecessor in separate changes.
If a client loses edits, duplicates history or misses updates, stop the next
move. Preserve local drafts and unconfirmed edits, disconnect the affected
writer and restore the previous adapter for that kind. Reconcile from the
confirmed revision before resuming writes. Never run both writers to compare
results. If a package or embed fails installation or asset loading, revert
its entry switch and serve the previous build. Add the failing case to the
shared tests before retrying.
