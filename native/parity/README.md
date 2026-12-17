# Native parity harness

Compares the native Qt node editor ([`native/node-editor`](../node-editor/README.md)) with the web node editor so an agent can decide what to port or fix next. It has two parts:

1. The **census** ([`census.mjs`](census.mjs)) lists what the web editor offers and whether the native editor has it. It reads both source trees and needs no build.
2. The **runner** ([`run.mjs`](run.mjs)) mounts one component at a time on both sides with the same fixture, plays a scenario, and compares what each side reports. It needs the Qt parity host and the web dev server.

Neither part runs in CI. `npm run test:affected` runs the census check and the unit tests in [`tests/`](tests/census.test.mjs) when a file under `native/parity/` changes.

## Targets & Dependencies

[`host/CMakeLists.txt`](host/CMakeLists.txt) is added from [`native/node-editor/CMakeLists.txt`](../node-editor/CMakeLists.txt) when `NODETOOL_PARITY_HOST=ON` (the default).

| Target / Entrypoint | Kind | Dependencies | Purpose |
|---|---|---|---|
| `nodetool-parity-host` | Qt executable ([`host/CMakeLists.txt`](host/CMakeLists.txt)) | `node_editor_interfaces`, `node_editor_qml` ([`native/node-editor`](../node-editor/README.md)), `nodetool_chat` ([`native/chat`](../chat/README.md)), `nodetool_model_pickerplugin` ([`native/model-picker`](../model-picker/README.md)), `nodetool_ui_primitives` ([`native/ui_primitives`](../ui_primitives/README.md)), `Qt6::Quick`, `Qt6::Test` | Mounts single QML components (`NodeMenu`, `ChatComposer`) offscreen and answers newline-delimited JSON commands on stdio |
| [`census.mjs`](census.mjs) | Node script (`npm run parity:census`) | `esbuild` (workspace `node_modules`) | Audits web vs. native shortcuts, property types, and components against [`registry.json`](registry.json) |
| [`run.mjs`](run.mjs) | Node script (`npm run parity`) | `vite`, `playwright`, `sharp`, `nodetool-parity-host` | Executes scenarios in `scenarios/` against the Qt host and `web/parity.html`, writing reports and screenshots |
| [`tests/census.test.mjs`](tests/census.test.mjs), [`tests/run.test.mjs`](tests/run.test.mjs) | Node unit tests (`node --test`) | `census.mjs`, `run.mjs`, `sharp` | Verifies census parsers, registry integrity, intent mapping, pixel diffing, and failure ranking |

## Census

```bash
npm run parity:census                 # summary and the open items
npm run parity:census -- --limit 50   # open items shown per inventory (default 15)
npm run parity:census -- --json out.json
npm run parity:census -- --check      # fail on stale registry entries
npm run parity:census -- --suggest    # registry entries for unreviewed shortcuts
```

Three inventories are counted: keyboard shortcuts, property editor types and
web components. Each item is `match`, `partial`, `differs`, `missing`,
`accepted` (a deliberate difference), `outOfScope` or `unreviewed`. The census prints two
numbers per inventory:

- **parity**: credit over the reviewed items (match 1, partial and differs
  0.5, missing 0).
- **coverage**: the share of items someone has reviewed.

Accepted and out-of-scope items count in neither number. A low coverage means
the parity number says little. Review items into
[`registry.json`](registry.json):

| Inventory | Key | Entry |
|---|---|---|
| `shortcuts` | the web shortcut slug in [`web/src/config/shortcuts.ts`](../../web/src/config/shortcuts.ts) | `{"native": "<command name>"}`, `{"missing": "<why>"}`, `{"accepted": "<why>"}` or `{"outOfScope": "<feature>"}` |
| `propertyTypes` | the type in [`PropertyInput.resolver.tsx`](../../web/src/components/node/PropertyInput.resolver.tsx) | `{"native": "<the path that handles it>"}`, `{"partial": "<what differs>"}`, `{"accepted": "<why>"}` or `{"outOfScope": "<feature>"}` |
| `components` | the web file path | `{"native": ["<qml or cpp path>"], "status": "partial", "note": "..."}`, `{"missing": "<why>"}`, `{"accepted": "<why>"}` or `{"outOfScope": "<feature>"}` |

### Out of scope

The native app has two editors: the node editor and the compositor. The
registry's `outOfScope` map lists the features the native app will not get,
such as the chain view, the 3D, game, sketch and timeline editors, and public
web share pages. Each entry has a `reason` and the `web` paths of the feature,
which `--check` requires to exist. A component under one of those paths is out
of scope without its own entry. An entry in any inventory can also name a
feature with `{"outOfScope": "<feature>"}`, for a file that lives outside the
feature's directory, such as a sketch body on a node card. Do not port these
items, and add a feature here only when the product owner decides it.

Shortcuts and property types are classified from the sources first. A
registry entry for them records what a scan cannot see. `--suggest` matches
shortcuts by key combination only, so check each suggestion before you add
it: an asset viewer's Left arrow is not the canvas's Move left.

Native shortcuts come from the [`EditorMenus.cpp`](../node-editor/src/ui/EditorMenus.cpp) command table, the
application menu ([`EditorAppMenu.cpp`](../node-editor/src/ui/EditorAppMenu.cpp)), the tab shortcuts ([`EditorTabs.cpp`](../node-editor/src/ui/EditorTabs.cpp)), [`PropertyField.qml`](../node-editor/qml/PropertyField.qml) gestures and the key
handlers of [`chat/qml/ChatComposer.qml`](../chat/qml/ChatComposer.qml). A key handler counts when one
`event.key` test leads to one `root.session` call, which names the command,
such as `session.stop()` for Escape. Native property types are scanned from
[`PropertyFields.h`](../node-editor/src/properties/PropertyFields.h). The components inventory scans the 12 web
editor directories in `WEB_COMPONENT_DIRS` inside [`census.mjs`](census.mjs) (including `chat`,
`examples`, `workflows` and `workspaces`).

## Runner

### Build the Qt host

The host links `node_editor_interfaces` and the `NodeTool.NodeEditor`,
`NodeTool.Chat`, `NodeTool.ModelPicker` and `NodeTool.UiPrimitives` QML
modules, and nothing of the editor window, `node_editor_core` or the graph
runner. The components-only configuration builds just that:

```bash
cmake -S native/node-editor -B native/node-editor/build-parity -G Ninja \
  -DNODETOOL_NODE_EDITOR_COMPONENTS_ONLY=ON -DBUILD_TESTING=OFF
cmake --build native/node-editor/build-parity --target nodetool-parity-host
```

A full editor build also builds the host. Pass `-DNODETOOL_PARITY_HOST=OFF`
to leave it out.

### Run

```bash
npm run build:packages     # the web page imports built workspace packages
npm run parity             # every scenario in scenarios/
npm run parity -- --scenario node-menu.search-add
npm run parity -- --host <path to nodetool-parity-host> --out <dir> --json
```

Environment variables:

- `NODETOOL_PARITY_HOST`: path to `nodetool-parity-host` (default `native/node-editor/build-parity/parity-host/nodetool-parity-host`).
- `NODETOOL_PARITY_CHROMIUM`: Chromium binary when the installed Playwright browsers do not match.
- `QT_QPA_PLATFORM`: defaults to `offscreen` in [`run.mjs`](run.mjs).
- `QT_QUICK_BACKEND`: defaults to `software` in `host/main.cpp`.

The runner writes `report.json` and the screenshots to `--out` (default
`native/parity/out/`, ignored by git). `report.next` lists the failed checks
in the order to work on them: wrong intents, then wrong state, then pixel
differences.

### What a scenario compares

```json
{
  "id": "node-menu.search-add",
  "component": "NodeMenu",
  "fixture": "node-catalog",
  "steps": [
    { "act": { "type": "type", "text": "resize" } },
    { "observe": { "name": "searched", "compare": ["results", "highlighted"], "screenshot": true } },
    { "act": { "type": "key", "key": "Enter" } },
    { "observe": { "name": "added", "intents": true } }
  ]
}
```

- `act` sends the same input to both sides: `key` (web `KeyboardEvent.key`
  names, with `modifiers`), `type`, `click` or `hover`. A click target is a
  QML `objectName` on Qt and `[data-parity="<name>"]` on the web, or the
  selector in `webTarget`.
- `observe` reads each side's **probe**, a small JSON object that the mount
  of that component defines, and compares the fields in `compare`.
- `intents: true` compares what the component asked its host to do since the
  last observation. On Qt that is every `*Requested` signal of the mounted
  interfaces. On the web it is what the mount records, such as `addNode`
  from the node store. [`intents.json`](intents.json) maps Qt signal names to web names.
- `screenshot: true` captures both components and counts the share of 10 by
  10 pixel tiles whose mean grey level differs by more than 16 (of 255).
  Above `pixelThreshold` (default 0.05) the check fails. Use it to find layout
  and styling gaps, not to require identical pixels.

Fixtures live in `fixtures/`. A scenario without `fixture` mounts with an
empty one. [`node-catalog.json`](fixtures/node-catalog.json) is node metadata from the
generated node catalog; rebuild it with `node native/parity/fixtures/build.mjs` ([`fixtures/build.mjs`](fixtures/build.mjs)).

### Protocol of the Qt host

`nodetool-parity-host` reads one JSON command per line on stdin and writes one
reply per line on stdout. Every reply has `ok` (and `error` on failure) plus
the command's `id`; commands handled by [`ParityHost.cpp`](host/ParityHost.cpp) (all except `quit`)
also include `ms`.

| Command | Fields | Reply |
|---|---|---|
| `hello` | | `surface` (`"qt"`), `components`, `qt` |
| `mount` | `component`, `fixture`, `theme` (`dark` or `light`) | `width`, `height` |
| `act` | `action` as in a scenario | |
| `observe` | `screenshot` (optional path) | `state`, `intents`, `screenshot` (when captured) |
| `unmount` | | |
| `quit` | | |

### Add a component

1. Qt: add a `Mount` in [`host/Mounts.cpp`](host/Mounts.cpp). It owns the fixture interfaces,
   fills them through the production mapping code (for example
   `NodeCatalog::entriesFromMetadata`), sets the required properties and
   implements `probe`. A component that needs `EditorWindow` cannot be mounted
   until it takes narrow interfaces instead. A component whose session talks
   to a server takes a host object in its place: [`host/ComposerSession`](host/ComposerSession.h) gives
   [`ChatComposer.qml`](../chat/qml/ChatComposer.qml) the mode, reasoning and permission tables of the chat
   module's `ComposerRules` and reports send and stop as intents.
2. Web: add the same name to `MOUNTS` in [`web/src/parity/mounts.tsx`](../../web/src/parity/mounts.tsx). Seed the
   stores the component reads, record intents, and return a probe with the
   same field names.
3. Map new intents in [`intents.json`](intents.json) and add a scenario in `scenarios/` (for example [`node-menu.search-add.json`](scenarios/node-menu.search-add.json) or [`chat-composer.keys.json`](scenarios/chat-composer.keys.json)).
4. Record the result in [`registry.json`](registry.json) under `components`.
