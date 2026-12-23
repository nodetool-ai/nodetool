# Editor Packages and Host Injection

Status: proposal. This plan moves the web editors out of `web/src` into
workspace packages that take every environment dependency from their host.
The same editor then runs in the web app, in Electron, in a marketing embed, in
a test or harness, and as a standalone editor app.

## Problem

Each editor's document model already lives in a headless package:
[`timeline`](../packages/timeline/), [`storyboard`](../packages/storyboard/),
[`image-editor`](../packages/image-editor/), [`model3d`](../packages/model3d/)
and [`app-runtime`](../packages/app-runtime/). The editor UI does not. It lives
in `web/src/components/<editor>`, `web/src/stores/<editor>` and
`web/src/hooks/<editor>`, and it reaches into the app directly:

- App-wide Zustand singletons: `NotificationStore`, `AssetStore`,
  `SettingsStore`, `WorkspaceTabsStore`, `PanelStore`, `KeyPressedStore`,
  `lastModelStore`, `MediaGenerationStore`, `dock/DockLayoutStore`.
- Server calls from inside editor hooks: `trpc/client`, `lib/rest-fetch`,
  `lib/websocket/GlobalWebSocketManager`, `serverState/*` query hooks.
- Panels owned by other features: `components/chat`, `components/costs`,
  `components/properties` model selects, and other editors' stores (the
  timeline imports `stores/storyboard` and `stores/script`).
- App shell context: the router, `TRPCProvider`, `TranslationProvider` and the
  theme are assumed to be mounted above the editor.

The timeline embed shows the cost. [`timelineEmbedEntry.tsx`](../web/src/demo/timeline/embed/timelineEmbedEntry.tsx)
mounts the real `PreviewArea` and `TracksRegion` with no backend, but it still
mounts `TRPCProvider`, `TranslationProvider` and a `MemoryRouter`. Its
[build config](../web/vite.timeline-embed.config.ts) needs a chunk-pruning
plugin because the timeline modules statically reach most of the app.

The proposed `check:editor-boundaries` script (see
[Enforcement](#enforcement)) reports the remaining coupling per editor
directory with `--report`.

## Prior art in this repository

- Native modules already take their server calls from the host.
  [`NodeTool.Files`](../native/files/README.md) has no network client: the
  host passes a `Backend` of functions and a `previewDelegate` component.
  [`check_dependencies.py`](../native/ui_primitives/tools/check_dependencies.py)
  rejects any import of host apps from a shared module.
- [`presets`](../packages/presets/README.md) uses host-injected catalogue
  loading so agents and browser previews share one implementation.
- Timeline and sketch stores are already per editor instance
  (`createTimelineInstance`, `TimelineProvider`,
  [`instanceStoreHook.ts`](../web/src/stores/instanceStoreHook.ts)).
- [`documentSync.ts`](../web/src/stores/documentSync.ts) already separates
  save timing (`DocumentSyncController`) from persistence, which the adapter
  supplies (`DocumentSyncLifecycle.save`).
- `scripts/minimal-dependency-guard.mjs` and
  `scripts/minimal-packed-consumer.mjs` already enforce dependency closures for
  the backend.

This design applies the same pattern to the React editors.

## Target layers

Frontend code sits in six layers. A layer imports only from layers below it.

| Layer | Packages | May import | Must not import |
|---|---|---|---|
| F0 Document cores | `protocol`, `timeline`, `storyboard`, `image-editor`, `model3d`, `app-runtime`, `gpu` | Each other by declared dependency, Zod | React, DOM globals at module load, any F1 to F5 |
| F1 UI kit | `@nodetool-ai/ui` | F0 `protocol`, React, MUI, Emotion (peers) | Zustand app stores, tRPC, router, fetch |
| F2 Editor kit | `@nodetool-ai/editor-kit` | F0, F1 | tRPC, `@nodetool-ai/sdk`, any editor package |
| F3 Editors | `@nodetool-ai/<name>-editor` | Its own F0 core, other F0 cores it renders, F1, F2 | Other F3 editors, F4, F5 |
| F4 Host adapters | `@nodetool-ai/editor-host-server`, `@nodetool-ai/editor-host-memory` | F0, F2, `@nodetool-ai/sdk` | F3 internals, F5 |
| F5 Apps | `web`, `electron`, marketing embeds, standalone editor apps | Everything below | Nothing imports an app |

### F1 UI kit

`@nodetool-ai/ui` holds what `web/src/components/ui_primitives`,
`editor_ui` and `themes` hold today, plus the design tokens from
`web/src/config` that primitives read. It has no knowledge of assets or the
server. `ResponsiveImage`, `VideoPlayer` and `AudioPlayback` take a
`ResolvedMediaUrl`. Resolving a `locator` into that URL moves to the host
(the `media` port in [Ports](#ports)). The media resolution boundary in
[STRATEGY.md](../web/src/components/ui_primitives/STRATEGY.md) stays the same
rule, with the resolver behind a port.

### F2 Editor kit

`@nodetool-ai/editor-kit` holds what every editor shares and no app owns:

- The port interfaces and `EditorHostProvider`, `useHost()` and
  `usePort(name)` (see [Host contract](#host-contract)).
- The document session: `createDocumentSyncController`, `documentMerge`,
  `documentHistory`, `temporal` undo and `createInstanceHook`.
- Editor chrome that is not a primitive: `DocumentBar` parts, dock layout
  state per editor instance, keyboard scope handling.
- A contract test suite for ports (see [Enforcement](#enforcement)).

### F3 Editors

One package per editor, named after the document it edits:
`timeline-editor`, `sketch-editor`, `storyboard-editor`, `model3d-editor`,
`audio-editor`, `document-editor`, `script-editor`. The workflow node editor
comes last and may stay in `web` (see [Q3](#open-questions)).

Each package exports one root component and its host type:

```tsx
export interface Model3dEditorHost extends CoreHost {
  readonly generation?: GenerationPort;
  readonly models?: ModelsPort;
}

export function Model3dEditor(props: {
  readonly host: Model3dEditorHost;
  readonly documentId: string;
  readonly slots?: Model3dEditorSlots;
}): React.JSX.Element;
```

The package owns its stores, hooks, components, locale namespace and lazy
heavy dependencies (Three.js, Monaco, WebGPU compositor). Nothing in it reads
module-level app state.

### F4 Host adapters

- `editor-host-server` implements every port over the typed tRPC client in
  [`@nodetool-ai/sdk`](../packages/sdk/), the chat WebSocket and the asset
  REST routes. The web app and Electron use it.
- `editor-host-memory` implements every port in memory, seeded from files or
  fixtures. Tests, screenshot harnesses, the marketing embeds and offline
  standalone editors use it.

The web app composes the server host with its own extras, such as opening a
workspace tab from `navigation.openDocument`.

### F5 Apps

A standalone editor is a small app:

```tsx
const host = createServerHost({ baseUrl, getToken });
// or: const host = createMemoryHost({ documents: await loadFromDisk() });

root.render(
  <ThemeRoot theme={ThemeNodetool}>
    <I18nextProvider i18n={i18n}>
      <TimelineEditor host={host} documentId={id} />
    </I18nextProvider>
  </ThemeRoot>
);
```

## Host contract

The host is one typed object of ports, passed as a prop to the editor root,
which puts it in React context. Ports are plain TypeScript interfaces in
`editor-kit`. Their arguments and results use `@nodetool-ai/protocol` types,
never tRPC router types.

### Ports

| Port | Required | Methods (sketch) | Replaces |
|---|---|---|---|
| `documents` | Yes | `load(kind, id)`, `save(kind, id, draft, revision)` returning saved or CAS conflict, `subscribe(kind, id, onRemoteChange)` | tRPC calls in `use*Autosave`, `useLoad*IntoStore`, `documentSync` adapters |
| `media` | Yes | `resolve(locator)` to `ResolvedMediaUrl`, `upload(file, meta)`, `get(id)`, `search(query)` | `AssetStore`, `utils/resolveMediaUri`, `serverState/useAssetUpload` |
| `notify` | Yes | `notify({ severity, message, action? })`, `reportError(error, context)` | `NotificationStore`, `useAlertNotifier`, `notifyMutationError` |
| `navigation` | No | `openDocument(ref)`, `openAsset(ref)`, `openSettings(section)` | `WorkspaceTabsStore`, router calls |
| `generation` | No | `estimate(request)`, `start(request)` returning a job handle with progress events, `cancel(jobId)` | `MediaGenerationStore`, generation hooks, `GlobalWebSocketManager` use in editors |
| `models` | No | `list(kind)`, `defaultFor(kind)`, `remember(kind, model)` | `useModelsByProvider`, `lastModelStore` |
| `preferences` | No | `get()` and `subscribe()` for the editor's typed settings subset | `SettingsStore` reads |

A missing optional port hides the features that need it. A memory host with no
`generation` port shows an editor without Generate buttons. Editors check
capability with `usePort("generation")`, which returns `undefined` when the
host has none.

### Slots

Panels that belong to another feature become slots: React components the
host passes in. Examples are the assistant chat dock, the cost line, the
linked-storyboard panel in the timeline and model pickers that need the app's
provider setup. An editor renders nothing where a slot is empty.

### Decisions

- **D1 Context plus root prop, no container.** The host is a prop on the
  editor root and a React context below it. No DI container, decorators,
  global registry or service locator. Context is already how this codebase
  scopes per-instance stores, and it keeps the dependency visible at the call
  site and in the type.
- **D2 Small capability ports.** A port groups methods by capability, not by
  backend route. Add a method only when an editor needs it, and name it after
  the editor's need (`media.resolve`), not the server call
  (`assets.getSignedUrl`).
- **D3 Instance state only.** Editor packages create stores per editor
  instance through `create<Name>Instance()`. Module-level stores are not
  allowed in F2 or F3. State that outlives an editor (open tabs, recent
  models, notifications) belongs to the host and is reached through a port.
- **D4 Server state through ports.** Editors do not call tRPC or `fetch`.
  They may cache port results with TanStack Query through the host's
  `QueryClient`, using query keys that start with the editor's name.
- **D5 Editors never import each other.** A concept two editors share moves
  down into F0, such as a shot record that both the storyboard and the
  timeline read. An interaction between editors
  goes through `navigation` or a slot.
- **D6 Shared runtime libraries are peers.** `react`, `react-dom`,
  `@mui/material`, `@emotion/react`, `@emotion/styled`, `zustand`,
  `@tanstack/react-query` and `i18next` are `peerDependencies` of F1 to F3,
  with the version range the root manifest pins. No F1 to F3 package lists
  them under `dependencies`.
- **D7 Source in development, `dist` when packed.** Packages export their
  `src` under the existing `nodetool-dev` condition, which `web/vite.config.ts`
  and `web/tsconfig.json` already resolve. Development needs no package
  build. Packed consumers get ESM and `.d.ts` from
  `scripts/build-typescript-workspace.mjs`. Fonts and other files ship as
  package files referenced with `new URL(..., import.meta.url)`.
- **D8 Locale namespace per package.** Each editor package ships its own
  locale JSON and registers it as an i18next namespace on the host's i18n
  instance. English ships in the package. Other languages are separate
  exports so an embed can load English only without a build plugin.

## Enforcement

Rules nobody checks erode. Each rule below has one check, and each check runs
inside an existing gate.

| Check | What it rejects | Runs in |
|---|---|---|
| `check:editor-boundaries` | A package whose `nodetool.layer` field allows fewer layers than one of its declared dependencies or source imports. React or MUI under `dependencies` of F1 to F3. Deep imports past a package's `exports` map. | `npm run lint` |
| `web` ESLint `no-restricted-imports` per editor directory | Imports of app-wide stores, `trpc`, `lib/rest-fetch`, `serverState` and other editors from an editor directory that is still inside `web/src` | `npm run lint` |
| Ratchet file `web/editor-boundary-baseline.json` | A new boundary violation. Existing violations are listed per file, and the list may only shrink, as with the anti-slop backlog | `npm run lint` |
| Port contract suite in `editor-kit` | A host adapter that breaks a port's behavior, such as a save that does not report a CAS conflict | `test:affected` for both host packages |
| Packed-consumer check per extracted editor | An editor package that does not install and render outside the monorepo with the memory host | `scripts/minimal-packed-consumer.mjs`, extended for browser packages |
| Workspace cycle check | A dependency cycle between workspaces | `npm run build:packages` (Turbo fails on cycles) |

`check:editor-boundaries` reads a `"nodetool": { "layer": "F3" }` field from
each frontend package manifest and parses source imports with the TypeScript
API, as `minimal-dependency-guard.mjs` does. Before it is enforced, it must
fail on a deliberately invalid import and report how many files it inspected.

### Rules that prevent package sprawl

- Add a package only at a layer boundary. One UI kit, one editor kit, one
  package per editor and two host adapters cover the plan. Do not create a
  package per component.
- Split a package only when a second consumer needs part of it and not the
  rest.
- All frontend packages release in lockstep with the existing workspace
  version. No package pins another workspace package to an older version.
- A package's public API is its `exports` map. Anything not exported is
  private and may change without notice.

## Migration

Each phase ships on its own and leaves `main` working. The first phases change
no package layout.

1. **Ports in place.** Add the port interfaces and `EditorHostProvider` under
   `web/src/editor_kit/`, and a web host that wraps today's stores and tRPC
   calls. Mount it once in the workspace shell. Add the ESLint rule and the
   ratchet baseline.
2. **Pilot in place.** Move the 3D model editor
   (`web/src/components/model_editor`) to zero baseline entries. It has the
   fewest app imports. Replace the chat panel import with a slot and asset
   calls with `media`.
3. **Extract the kits.** Move `ui_primitives`, `editor_ui`, `themes` and the
   tokens into `packages/ui`, and `editor_kit` plus the document session into
   `packages/editor-kit`. `web` re-exports from the old paths for one release
   so imports migrate file by file.
4. **Extract the pilot.** Move the pilot into `packages/model3d-editor`. Add
   `editor-host-memory`, a standalone page built from it and its
   packed-consumer check.
5. **Remaining small and medium editors.** Audio, document, script,
   storyboard and sketch, in that order. Each starts in place at its baseline
   and moves once it reaches zero.
6. **Timeline.** Replace its imports of storyboard and script stores with
   `navigation`, slots and shared F0 types. Replace the embed's prune plugin
   with the memory host.
7. **Workflow node editor.** Decide after phase 6 (see [Q3](#open-questions)).

## Risks

- **R1 Two copies of React or MUI.** A bundled duplicate breaks hooks and the
  theme. D6 and the `check:editor-boundaries` dependency rule prevent it, and
  the packed-consumer check catches it in an install.
- **R2 Ports grow into a second API.** If ports mirror every server route,
  they double the work of each server change. D2 keeps them sized to editor
  needs, and the contract suite makes each method's cost visible.
- **R3 Migration stalls halfway.** The ratchet keeps the count from rising, and
  phases 1 and 2 pay off before any package moves: tests and screenshot
  harnesses can mount an editor with the memory host instead of mocked tRPC.
- **R4 Slower development loop.** D7 keeps development on source files, so a
  package move does not add a build step to `npm run dev`.

## Open questions

- **Q1** Which standalone target comes first: a desktop app, an npm package
  other products embed, or a hosted page? It decides whether
  `editor-host-memory` needs local file persistence in phase 4.
- **Q2** Are editor packages published to npm, or kept `private: true` until
  the host contract settles?
- **Q3** Does the workflow node editor move? It depends on the node metadata
  registry, `NodeStore`, the run state machine and most of the app's stores,
  so it may stay in `web` with only its leaf components extracted.
