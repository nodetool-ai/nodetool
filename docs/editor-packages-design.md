# Editor packages and host injection

Use a React editor in a web page by mounting its package with a host and a
document or asset ID. The [JS Script example](../examples/jsscript-editor/README.md)
uses an in-memory host. The [web app](../web/src/editor_host/webEditorHost.ts)
uses a server host. The [native Pi Roam editors](#native-pi-roam-editors)
share editing algorithms with the web app and use Pi's own controls,
permissions and storage.

The [implementation plan](plans/editor-packages-implementation.md) gives
the dependencies, migration order and acceptance tests. See also
[unified document state](plans/unified-headless-document-state.md) and
[document synchronization](document-sync.md).

## Problem

The web editors used to reach directly into app stores, tRPC, the router,
a shared change dispatcher and other editors. The old timeline embed needed
app providers and a build step that discarded unrelated chunks. A second
view of the same document could replace the first view's subscription.

The package boundary separates the state of a view from the state of its
document. Each mounted view owns its selection, tools, pending edits and
subscriptions. The backend owns confirmed revisions and document history.
The host owns the signed-in user, assets, navigation and connections. Two
views can share a host and a document ID without sharing selection.

## Prior art in this repository

- [NodeTool.Files](../native/files/README.md) accepts a backend and a preview
  delegate. [Native import checks](../native/ui_primitives/tools/check_dependencies.py)
  keep host code out of shared modules.
- [Presets](../packages/presets/README.md) accepts a catalogue loader.
- The [document cores](../packages/document-cores-wasm/README.md) provide
  the same operations in the daemon, server and browser. The
  [document client](../packages/document-client/README.md) manages optimistic
  updates, rebasing and conflicts.
- The [packed-consumer check](../scripts/minimal-packed-consumer.mjs)
  installs local tarballs outside workspace resolution.

## Target layers

Use declared package imports. Host adapters and editors meet through
interfaces. A host does not need to import the editor to implement them.

Declare the layer in `package.json`, for example `"nodetool": { "layer": "F3" }`.
The [node pack loader](../packages/node-sdk/src/pack-loader.ts) ignores a layer
tag on its own. A package that also registers nodes can declare `register`
alongside `layer`.

| Layer | Responsibility | Permitted NodeTool imports |
| --- | --- | --- |
| F0 | Protocol, document client, WASM and domain libraries such as `timeline-core`, `canvas-core`, `timeline`, `storyboard`, `image-editor` and `model3d` | Other browser-safe F0 packages |
| FS | Headless React stage packages such as `canvas-stage` (React-only peer, no UI kit or network calls) | Browser-safe F0 packages |
| F1 | [UI primitives, theme and tokens](../packages/ui/README.md) | Protocol |
| F2 | [Editor kit](../packages/editor-kit/README.md) | F0 and F1 |
| F3 | [Editor packages](#f3-editors) | F0, F1, F2 and FS |
| F4 | [Memory](../packages/editor-host-memory/README.md) and [server](../packages/editor-host-server/README.md) hosts | Shared lower layers, with runtime dependencies limited to F0 |
| F5 | Web, Electron, standalone pages and marketing embeds | Public entry points in the layers above |

### F0 Document client

[`DocumentBackend`](../packages/document-client/src/backend.ts) describes
live reads, edits and history. [`OptimisticDocumentSession`](../packages/document-client/src/session.ts)
runs the queue. The [host interfaces](../packages/document-client/src/ports.ts)
and change feed live beside them so host adapters can run without React.
The [server extension](../packages/document-services/src/backend/types.ts)
retains legacy saves and persistence types. Existing server imports use the
same error constructors.

Use the [WASM package](../packages/document-cores-wasm/package.json) entry
for the document kind. A kind-specific import keeps unrelated binary URLs
out of the production build. The general memory host supports multiple
kinds and loads each binary on demand.

### F1 UI kit

Import controls from `@nodetool-ai/ui`. Use `@nodetool-ai/ui/editor` for
editor controls. Load `@nodetool-ai/ui/fonts` explicitly when the host
wants the bundled typefaces. A media control accepts a `ResolvedMediaUrl`.
Resolve locators through the host before rendering. The [web adapters](../web/src/components/ui_primitives/STRATEGY.md)
keep the locator API for application callers.

### F2 Editor kit

The kit re-exports the host interfaces and provides React context, the
[shared live session](../packages/editor-kit/src/liveSession.ts), the
[extras adapter](../packages/editor-kit/src/extras.ts) and the
[detached draft controller](../packages/editor-kit/src/documentSync.ts).
It also provides per-instance store hooks, document controls, dock layout,
keyboard handling, locale loading and media URL cleanup.

### F3 Editors

| Package | Owns | The host supplies |
| --- | --- | --- |
| [JS Script](../packages/jsscript-editor/README.md) | Monaco, ports, tests and live sync | Run, test and assistant surfaces |
| [Script](../packages/script-editor/README.md) | Script editing and document history | Linked documents and app actions |
| [Storyboard](../packages/storyboard-editor/README.md) | Boards, shots and preview planning | Generation jobs, linked scripts and timeline actions |
| [Document](../packages/document-editor/README.md) | Markdown, rich text and synchronization | App-specific embeds and snapshots |
| [3D Model](../packages/model3d-editor/README.md) | Scene editing and rendering | App render jobs, tools and asset access |
| [Audio](../packages/audio-editor/README.md) | Sample editing, effects and WAV output | Asset replacement or clip creation |
| [Sketch](../packages/sketch-editor/README.md) | Layers, painting, transforms and rendering | Persistence, media and app panels |
| [Timeline](../packages/timeline-editor/README.md) | Tracks, playback, preview, export and live sync | Project services, jobs, linked documents and optional device support |

No F3 package imports another editor. Script and Storyboard use
[`timeline-core`](../packages/timeline-core/README.md) for shared records
and computations. Only the full timeline needs its renderer and codecs.

### F4 Host adapters

- [The server host](../packages/editor-host-server/README.md) accepts a
  typed live client or constructs a narrow tRPC transport. Its public types
  do not reference the server router. The web adapter supplies its existing
  change feed. A standalone host can inject a subscription or use polling
  for persisted changes.
- [The memory host](../packages/editor-host-memory/README.md) keeps seeded
  documents and media for one host lifetime. It runs the document cores
  locally and provides revisions, undo and redo. Closing the host releases
  its records, subscriptions and object URLs. Reloading a page starts fresh.
  The [read-only entry](../packages/editor-host-memory/src/readOnly.ts)
  accepts the same seeds and omits the mutation engines and their binaries.

### F5 Apps

The [web adapter](../web/src/editor_host/webEditorHost.ts) connects the
workspace's project, queries, notification store and media to a host. The
[change feed](../web/src/editor_host/documentFeed.ts) routes remote events
to every subscriber for the same kind and ID. A reconnect requests catch-up.
The [timeline viewer](../web/src/demo/timeline/embed/timelineEmbedEntry.tsx)
uses a read-only memory host and the [snapshot viewer](../packages/timeline-editor/src/TimelineViewer.tsx).
Its [standalone build](../web/vite.timeline-embed.config.ts) loads English
labels and fixture media without the editing engine.

### Native Pi Roam editors

Install each editor independently. Pi supplies React, Elanor controls and
the workspace. The plugins work without a running NodeTool server.

| Plugin | Shared code | What leaves the workspace |
| --- | --- | --- |
| [Timeline](../plugins/pi-roam-timeline/README.md) | [Timeline defaults and subtitles](../packages/timeline-core/src/) | Sequence JSON or subtitles. Relink Pi media when moving a sequence to NodeTool. |
| [Sketch](../plugins/pi-roam-sketch/README.md) | [Painting tools](../packages/image-editor/src/painting/) | A PNG of the visible layers. |
| [Creative Canvas](../plugins/pi-roam-canvas/README.md) | [Canvas geometry](../packages/canvas-core/README.md) and [stage](../packages/canvas-stage/README.md) | The board and its images stay in Pi. |

Keep the web, server and worker entry points independently loadable.
Share the typed contract between them. The page maps live rows and grants
to the view. The worker uses the same edit methods as the page. The server
checks each edit and writes history in the same transaction. Timeline
[checks the latest writer and revision](../plugins/pi-roam-shared/history.ts)
before replacing a document. Sketch keeps [per-author stroke history](../plugins/pi-roam-sketch/server/history.ts).

Run `npm run build:packages` with the repository's Node version. The
[setup script](../scripts/setup-pi-roam.mjs) stages local packages offline
in a new directory. For example, from the repository root, run
`npm --prefix plugins/pi-roam-sketch run setup -- --stage "$HOME/nodetool-sketch"`.
Use the plugin's Node version for Pi and the development SDK. Each plugin
guide above covers installation and browser tests.

### Native Pi Roam Canvas

[Creative Canvas](../plugins/pi-roam-canvas/README.md) is the first Pi
integration. It uses [`canvas-core`](../packages/canvas-core/README.md)
for geometry, placement, gestures and edits. The plugin has no dependency
on the React editor kit, the NodeTool app, an iframe or the NodeTool backend.

The [page adapter](../plugins/pi-roam-canvas/view/BoardPage.tsx) maps Pi
grants and live rows onto the [view interface](../plugins/pi-roam-canvas/board/ports.ts).
The [server](../plugins/pi-roam-canvas/server.ts) owns versions, transactions,
images and per-author history. The [worker](../plugins/pi-roam-canvas/worker.ts)
uses that same contract. Pi's board model has its own IDs, image storage
and undo semantics. Sharing geometry does not provide a lossless conversion
of existing NodeTool canvas files.

## Host contract

Pass a stable host to each editor root. If the caller provides an instance,
keep it with the view that created it. [`EditorHostProvider`](../packages/editor-kit/src/host.ts)
makes the host available to children. See the [complete TypeScript contract](../packages/document-client/src/ports.ts).

### Ports

| Port | Required | Responsibility |
| --- | --- | --- |
| `documents` | Yes | Live backend and a per-kind, per-ID subscription. A null event requests catch-up. |
| `media` | Yes | Resolve and release URLs, read bytes, get, search, upload and replace assets. |
| `notify` | Yes | Notifications and contextual error reporting. |
| `navigation` | No | Open documents, assets and settings. |
| `generation` | No | Estimate costs, submit jobs, observe progress and cancel jobs. |
| `models` | No | List models, read defaults and remember choices. |
| `preferences` | No | Read the editor settings subset and subscribe to changes. |
| `jsScripts`, `scripts`, `storyboards` | For detached drafts of that kind | Fetch, create and update records with revision checks. |

Use `usePort("generation")` or the corresponding typed port for optional
features. Hide controls whose capability is absent. A host can also supply
editor-specific services through the editor's typed props.

### Slots

The app passes a component or render function for a feature it owns.
Examples include a chat panel, a linked storyboard, run controls and a
custom workspace layout. Omitted slots leave the package's default layout
or hide the corresponding feature. Slot props identify the active view.

### Decisions

- **D1. Pass a host prop and expose it through React context.** The mount
  site chooses the host. A missing required provider fails at the call site.
- **D2. Keep ports small.** Add a method for an editor operation only when
  a consumer needs it. Keep router types in the adapter.
- **D3. Scope mutable state to a view.** Give each view its own editing
  instance, stores, pending queue and cleanup. Deliver remote deltas with
  `documents.subscribe`. Shared services belong to the host.
- **D4. Use ports for server access.** F3 code calls host methods. Cache
  keys must distinguish the document and its owning host.
- **D5. Keep editors independent.** Move reusable domain code into F0.
  Compose interactions through slots and navigation.
- **D6. Share framework runtimes as peers.** React, MUI, Emotion, Zustand,
  i18next and TanStack Query are peers where used. Optional peers must be
  absent from imports in code paths that work without them.
- **D7. Resolve source in development and ESM and declarations when packed.**
  `nodetool-dev` exposes source to workspace builds. A source-only alias
  supports web migration. External callers use explicit package exports.
- **D8. Isolate locale resources.** [The locale provider](../packages/editor-kit/src/locale.tsx)
  follows the host language or an explicit override and loads resources
  into a private i18next instance. English is available synchronously.
- **D9. Extend the live backend contract with subscriptions.** Browser
  and server adapters run [the same conformance cases](../packages/document-client/src/testing.ts).
  A protocol change updates one shared contract.

## Enforcement

| Check | What it verifies |
| --- | --- |
| `npm run check:editor-boundaries -- --report` | Declared layers, source imports, public exports, peers and remaining compatibility paths. Lint runs the check without a report. |
| `npm run lint:editor-architecture` | Monotonic ratchet (`scripts/editor-architecture-baseline.json`) for MUI/Emotion/`sx`/wildcard/cross-host coupling across `F2`, `F3` and `web/src/editor_host/`, plus package CSS lint (`scripts/package-css-baseline.json`). Measure live totals with `npm run audit:editor-decoupling` and see the [headless UI architecture](plans/headless-ui-architecture.md). |
| [Editor ESLint config](../eslint.design.editors.config.mjs) | Dynamically discovers `F2`/`F3` packages from `nodetool.layer`, bans `@base-ui/*`/`lucide-react`/`@radix-ui/*`/`@floating-ui/*` outside `F1`, and blocks `@mui/*`/`@emotion/*` in unbaselined `F2`/`F3` files. |
| [Web restrictions](../web/editor-boundaries.eslint.mjs) and [baseline](../web/editor-boundary-baseline.json) | Existing app dependencies may shrink. A new violation fails the check. |
| [Port tests](../packages/editor-kit/src/testing.ts) and [transport tests](../packages/websocket/tests/document-backend-conformance.test.ts) | Host isolation, cleanup and equivalent edits, conflicts and history. |
| `npm run test:editor:packed` | Clean installs, emitted declarations, Vite builds and offline Chromium interactions. Pass an editor package name to check one consumer. |
| [Pi editor builds](../scripts/__tests__/pi-roam-editors.test.mjs), [Canvas audit](../scripts/__tests__/pi-roam-canvas.test.mjs) and [setup tests](../scripts/__tests__/setup-pi-roam-canvas.test.mjs) | Facet imports, dependency isolation and offline staging. The [browser checks](../.github/workflows/editor-packed.yml) also install the archives in a disposable Pi. |
| `npm run build:packages` | Dependency order and workspace cycles. |

### Rules that prevent package sprawl

- Create packages at ownership boundaries. Split out a library when a
  second consumer needs only that part.
- Use the repository's workspace versions and its public package exports.
  Keep private modules behind the package boundary.
- Keep host-specific behavior in adapters. Each Pi plugin has its own
  SDK installation and ships the local packages it needs.

## Migration

The [dependency plan](plans/editor-packages-implementation.md#delivery-order)
starts with the document client, import checks and sessions. JS Script
exercises the first standalone and server-backed paths. The other editors
follow after their app services and panels have owners. Timeline replaces
embed pruning with a read-only host. The workflow decision is recorded
[below](#standalone-and-release-decisions).

Keep compatibility re-exports for one release. Web code, tests, stories
and mocks must import the owning package or app adapter directly. The
boundary check rejects references to the old modules. Before removing a
path, check the import report and any external consumers.

## Risks

- **R1. Duplicate runtime libraries** break hooks or theme identity. The
  packed checks inspect the installed tree and browser modules.
- **R2. Host methods can expose server details.** Keep request shapes in
  the adapter and verify behavior with the contract suite.
- **R3. Old paths can hide new app dependencies.** Keep forwarding files
  declarative and enforce the import baseline.
- **R4. Development and production resolution differ.** Test both source
  and tarball imports. Rebuild WASM after a native core change.
- **R5. Switching writers can lose pending edits.** Flush or retain a
  detached draft before handing it to a live session. Never attach both
  writers to the same view at once.

## Standalone and release decisions

- **Q1. Which host comes first?** JS Script is the standalone package
  example. Creative Canvas is the first native Pi Roam plugin. Pi persists
  its boards. The in-memory example resets on reload.
- **Q2. Which packages ship?** Keep UI, editor kit, F3, F4 and the Pi
  integration private. The public document services and timeline packages
  need `document-client` and `timeline-core` in their release closure.
  Local packing verifies installability without publishing.
- **Q3. Should Workflow move?** Keep the [node editor](../web/src/components/node_editor/NodeEditor.tsx)
  in web. The [headless editor test](../packages/workflow-runner/tests/workflow-editor.test.ts)
  exercises graph changes, port validation, history and execution.
  A standalone UI also needs a metadata catalogue and pack availability,
  run controls and reconnection, streaming properties and inputs, historical
  results and tab-scoped tool dispatch. Those dependencies span
  [metadata](../web/src/stores/MetadataStore.ts),
  [execution](../web/src/stores/WorkflowRunner.ts),
  [tabs](../web/src/stores/WorkflowManagerStore.ts) and
  [property editors](../web/src/components/node/PropertyInput.resolver.tsx).
  Pi Roam does not ship a separate node graph editor. Saved NodeTool
  workflows run on the NodeTool backend and place outputs into Pi surfaces.
