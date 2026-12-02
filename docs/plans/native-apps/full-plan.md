# Native QML apps: full plan

The whole plan for agent-generated native apps on NodeTool. Only Phase 0 is
approved work, and the [MVP plan](mvp.md) is its authority. Every later phase
starts after its gate and its own decision. The [vision](vision.md) says why.

This page keeps the scope of the original specification and corrects it
against the repository. [Section 17](#17-corrections-to-the-original-specification)
lists what changed and why.

## 1. Core rule

**Prove that an agent can generate, run, visually test and repair a useful QML
app before investing in a workflow bridge, state, packaging, launchers or a
large component catalog.**

Phase 0 tests that loop with a host started from the command line and scripted
fixtures. Each later phase adds one capability and has its own gate.

## 2. Product concept

A user describes a tool to an agent. The agent generates a QML app backed by
NodeTool workflows, operations and native editors, and keeps adapting it on
request. The apps are personal or team-internal. They are not products for a
store.

- **One person.** A music sketchpad wired to stem separation and synthesis
  workflows. A family game workshop.
- **A small team.** An agency's campaign studio with brand presets, storyboard
  review and timeline export. A photography team's product-shot desk. A film
  crew's dailies and rough-cut station.

Each app has:

- Its own identity, interface, shortcuts, workflows and persistent state.
- Native styling and interaction behavior shared with the other NodeTool
  native apps.
- Source files that work in Git, for personal iteration and sharing inside a
  trusted team.
- A standalone launch from the operating system, without opening NodeTool
  Studio (Phase 5).

## 3. Principles

1. **Infrastructure once, apps on demand.** NodeTool provides the runtime, the
   models, the design system and the editors. Apps are small, disposable and
   changed without touching NodeTool itself.
2. **One runtime, no second implementation.** Workflows run on the existing
   NodeTool runtime: in process by default, on a server when one is configured.
   App QML never knows which. Scheduling, parameter validation, operation
   invocation and asset resolution are not written again for apps.
3. **No required server.** An app starts and runs without a separate backend
   process. A server is a setting for what the in-process runtime cannot do.
4. **QML only.** Qt Quick is the only presentation layer for native generated
   apps. No WebView host and no UI abstraction across frameworks.
5. **One design system.** Apps use `NodeTool.UiPrimitives`. The app kit adds
   app-level components and interaction patterns, and no tokens of its own.
6. **No per-app compilation.** Installing, editing or sharing an app never
   needs a C++ toolchain.
7. **Guardrails are not a sandbox.** QML in the host process is executable
   code. Real limits sit at the capability grants of the runtime, at the
   server when one is used, and in versioned rollback of code and state.

## 4. Architecture

| Layer | Responsibility | Implementation |
|---|---|---|
| Runtime | Workflow execution, node code, assets, files, local database, media | Existing [`native/graph-runner`](../../../native/graph-runner/README.md) linked into the host. An optional NodeTool server for the rest |
| Provider bridge | Authenticated calls to model vendors from inside the host | New. See [section 6](#6-provider-bridge) |
| App client module `NodeTool.App` | Reactive QML types over the runtime: `QObject`, `Q_PROPERTY`, signals, item models | New C++ QML module in `native/app-host/`. It holds no execution logic |
| Design system | Tokens, typography, icons, controls | Existing [`NodeTool.UiPrimitives`](../../../native/ui_primitives/README.md) |
| Shared panels | Asset grid and gallery, media player, chat, model picker | Existing `NodeTool.Media`, `NodeTool.MediaPlayer`, `NodeTool.Chat`, `NodeTool.ModelPicker` |
| App kit | App-level components and the standard interaction patterns | New QML files in `NodeTool.App`, built on the two rows above |
| Native editors | Timeline with storyboard, script and music panels, node editor, game | Existing apps, opened as separate processes |
| App host | Manifest loading, QML engine lifecycle, state, hot reload, recovery, headless checks. Later the standalone launcher | New `nodetool-app-host` executable |

### Relation to mini apps and `@nodetool-ai/app-runtime`

A mini app is an `ApplicationDocument`: a UI tree plus operations, variables
and resources, shipped with its workflows as an `ApplicationBundle`. Web,
mobile, the build harness and the standalone JavaScript export read it.
[`@nodetool-ai/app-runtime`](../../../packages/app-runtime/README.md) is the
TypeScript library that owns those semantics. It is not a wire protocol, so a
C++ client cannot map onto it directly.

A native app is a free-standing folder first. It carries its workflows and
runs them locally. It does not need an application record on a server.

The two meet in two places, both after Phase 0:

- **Shared semantics.** Where an app needs the run-message fold or binding
  logic that `app-runtime` owns, the host runs that package's JavaScript. It
  is never ported to C++.
- **Sharing through a server.** Registering a native app as an application on
  a server gives it versions, releases and scoped session access, using the
  existing bundle import. This is how a team shares an app, not a requirement
  to run one.

## 5. Where workflows run

An app runs its workflows inside its own process by default, on the graph
runner. The runner is a static C++ library whose scheduler is C++ and whose
node bodies are the real TypeScript node classes in an embedded QuickJS
engine. It emits the same message stream as the TypeScript runner.

What the runner supports today, read from its README and parity baseline:

| Area | State |
|---|---|
| Scheduling | Buffered and streaming nodes, control edges, loops, bypass, subgraphs, workflow inputs, validation, cancellation, live property changes |
| Node coverage | The base node library is compared against the TypeScript runner in `native/graph-runner/parity/baseline.json`. `guest/local-nodes.mjs` admits the node types at parity. Image and audio are strong. Video is partial |
| Files and assets | A workspace folder, read-only roots, an asset folder for `asset://` refs, packaged sample media |
| Database | SQLite and sqlite-vec compiled in. The NodeTool models and vector store packages run unchanged |
| Media | Native decode, frame readers, H.264 and AAC encode, audio filters, muxing |
| GPU and drawing | WebGPU image nodes, a headless Canvas 2D, OCR with supplied language data |
| Code node | An isolated QuickJS sandbox with its own limits |
| Secrets | Passed in by the host. The process environment is never read |

Every capability is off until the host grants it, so the app host decides what
an app can touch.

What does not run in process:

- A model call, until the host supplies the provider side
  ([section 6](#6-provider-bridge)).
- Python nodes and local model runners such as ComfyUI.
- Nodes that start a host program, such as Blender or a command-line agent.
- More than one job at a time on one runner instance.

The rules that follow:

1. The `Workflow` type has one interface. App QML never knows which engine ran
   a job.
2. Phase 1 builds the in-process backend: the host embeds the runner as the
   node editor does, with a workspace folder, an asset folder and the runner's
   SQLite.
3. A graph the runner does not admit fails validation with the node and the
   reason named. The agent sees that in the app check and can choose another
   node. An app never silently needs a server.
4. A server is a setting: for Python nodes, for a shared team workspace, and
   for anything the runner does not admit. Remote and local servers use the
   same setting.

The interface node code and app QML use to reach files, the network, NodeTool
objects and stored bytes is proposed in the [host interface](host-interface.md).

## 6. Provider bridge

The runner has the interfaces for model calls and tests them with fakes. It
loads no provider code. The embedder supplies each operation, and the two
embedders in the repository, the command-line tool and the node editor, supply
none. The app host is the first embedder that needs real calls.

| What an app needs | Runner interface | What the host supplies |
|---|---|---|
| Image, video and audio generation through the vendor node packs | Provider endpoint jobs: `callEndpoint`, `uploadMedia`, `downloadMedia` | One worker that makes the authenticated HTTP call. Every vendor pack uses these three calls |
| Generation through the generic nodes | `prediction:<id>:<capability>` | A callback per provider and capability |
| LLM text and chat | `provider:<id>:generateMessage`, or a streaming cursor | See below |
| Agent tools | Tool definitions with callbacks, and a permission gate | Each tool as a callback |

### Streaming LLM calls

Do not write a native client per vendor. Add one streaming HTTP transport to
the host and run the existing TypeScript provider classes in the runner.

| Option | What gets built | Covers | Cost and risk |
|---|---|---|---|
| O1. Streaming transport, real provider code in the guest | One host job type that streams an HTTPS response in parts, a guest `fetch` with a readable body on top of it, and the provider classes with their vendor libraries added to the bundle | Every vendor the TypeScript runtime supports, with the same behavior | The guest needs web streams, `Headers`, `Request`, `Response` and abort support that the vendor libraries expect. Bundle size and load time grow |
| O2. One native OpenAI-compatible client | A small C++ client for chat completions over server-sent events, behind the existing `provider:<id>:open`, `next`, `close` cursor | OpenAI, most hosted vendors, and local servers such as Ollama | Vendor features outside that API are lost. A second implementation that can drift |
| O3. Local model in process | llama.cpp linked into the host behind the same cursor | Offline text models | Model files, memory and GPU on the machine. No hosted models |

O1 is the choice, for three reasons:

- It is the runner's own approach: real TypeScript in the guest and a narrow
  capability from the host. The Gemini endpoint grants already work this way
  for non-streaming calls.
- The delivery mechanism exists. Provider endpoint jobs already move a long
  call's result to the guest in parts through an asynchronous `next`.
- The providers already end at `fetch`. Most chat providers go through the
  `openai` library or extend the OpenAI-compatible provider, Anthropic uses
  its own library on `fetch`, and the rest call `fetch` directly. The main
  provider classes accept an injected `fetchFn`.

O2 is the fallback for text if the vendor libraries prove too heavy for the
guest. O3 can be added later for offline use.

Other dependencies of the provider classes that the guest must satisfy:
`crypto` for ids and request signing, `Buffer`, tracing through the base
provider, compression for two transports, and an image library on some image
paths. The runner covers most of these today.

### Keys

API keys come from the operating system keychain. The host adds the auth
header for each allowed origin, so keys never enter app QML or node
JavaScript.

## 7. App kit and interaction patterns

Agents have less Qt 6 QML training data than React. Without a constrained kit
they write Qt 5 syntax, mix anchors into layouts and produce apps that behave
differently from each other. The kit fixes the look and the behavior.

### Tokens

Apps use the existing singletons: `Ui.Theme` for color roles, `Ui.Metrics` for
spacing, sizes and motion, `Ui.Typography` for type roles and `Ui.Icons` for
icons. The [native design](../../../native/ui_primitives/DESIGN.md) is the
specification.

The original specification asked for these roles. Each maps onto an existing
token or is added through the design system's own process, never inside the
app kit:

- Surface hierarchy (canvas, panel, elevated, input), borders (subtle, focus),
  text (primary, secondary, muted) and semantic accents (accent, hover,
  success, warning, danger).
- Fixed type roles and a 4 px spacing scale with consistent radii.
- Bundled vector icons by name, so an agent never invents a path or uses an
  emoji.
- An optional accent override per app in the manifest, checked for readable
  contrast.

### Components

| Area | Phase 0 | Phases 1 to 3 | Later |
|---|---|---|---|
| Shell and layout | Plain `Window` with layouts and the existing `Ui.InspectorCard`, `Ui.PanelHeader`, `Ui.EmptyState` | `AppWindow`, `StudioSplitView`, `InspectorPanel`, `SectionCard` | `SidebarNav`, `Toolbar`, `TabbedWorkspace` |
| Inputs | `PromptComposer`, existing `Ui.Select`, `Ui.Slider`, `Ui.Toggle`, `Ui.TextField` | `ParameterSelect`, `ParameterSlider`, `ParameterToggle` bound to workflow inputs | `ParameterRow`, `TagInput`, `DropZone`, `ColorTokenPicker` |
| Runs and agent | `RunBar`, existing `Ui.Banner` for errors | `StatusToast` | `AgentChatPanel` on `NodeTool.Chat`, `JobQueueDrawer`, `WorkflowStatusBadge` |
| Media and assets | `MediaStage` | `AssetPickerGrid` on `NodeTool.Media` | `BeforeAfterViewer`, `AudioPlayerBar`, `FilmstripScrubber` |
| Editors | none | `EditorHandoffBar` | In-window panels for editors that are QML modules |

The kit grows from failure classes recorded in an experiment, not from this
table. A component is added when agents needed it and failed without it.

### Standard interaction patterns

These behaviors live in the components, so every app gets them without app
code.

1. **Long-running jobs** (`RunBar` and `MediaStage`).
   - A run starts with Cmd+Enter or the primary button and enters a
     non-blocking queued or running state at once, with progress and a visible
     Cancel on Esc.
   - Retry reuses the exact previous inputs and does not clear the composer.
   - A failure shows in a non-modal banner with structured detail and a retry.
     The previous good output stays visible until replaced.
2. **Asset selection** (`AssetPickerGrid` and `MediaStage`).
   - One single and multiple selection model, keyboard navigation, drag in and
     drop, and the same metadata everywhere: dimensions, duration and the
     workflow that produced the asset.
3. **Undo and redo** (`UndoController`).
   - One Cmd+Z and Cmd+Shift+Z stack for parameter and state changes. It
     yields while focus is in a text field or a native editor.
   - Its scope must be defined before it is built: what undo means after a run
     replaced an output.
4. **Native editor handoff** (`EditorHandoffBar`).
   - One "Open in Timeline", "Open in Node Editor" or similar control that
     shows the link state, opens the document in the native editor, and
     reflects saved edits back in the app.
5. **QML conventions for agents.**
   - Qt 6 imports without versions: `import QtQuick`,
     `import QtQuick.Layouts`, `import NodeTool.UiPrimitives as Ui`,
     `import NodeTool.App`.
   - Layouts for structure. No `anchors` on items inside a layout.
   - Tokens for every size, color, duration and font.
   - Typed properties, so qmllint catches mismatches.
   - An `objectName` on every interactive item, for tests.

## 8. `NodeTool.App` client types

| Type | Responsibility | Phase |
|---|---|---|
| `Workflow` | `inputs`, `status`, `progress`, `outputs`, `error`, `run()`, `cancel()`, `retry()`. Fixture backend first, then the in-process runner, then an optional server | 0, then 1 |
| `Runtime` | Which engine is active, readiness of the runner bundle, the signed-in user and server when one is set, model availability | 1 |
| `Assets` | An item model over the app's assets and uploads, wrapping the existing `NodeTool.Media` asset browser | 1 |
| `Operation` | Run a script operation the app ships | 2 |
| `AppState` | Persistent app state with a schema version and transactions ([section 9](#9-app-state)) | 4 |
| `Editors` | Start a native editor on a document | 3 |
| `Agent` | Streamed agent runs and tool-call status, by embedding `NodeTool.Chat` | after the streaming bridge |

All C++ follows [`native/AGENTS.md`](../../../native/AGENTS.md): one owner per
object, declared thread affinity, no raw `this` in deferred lambdas, and clean
ASan, UBSan and TSan runs.

## 9. App state

Snapshots of QML source protect only code. An agent can corrupt an app's data
as easily by renaming a key, changing a field type or dropping a setting.
`AppState` must keep user data intact across agent edits.

- **Schema version.** Every app declares `stateSchemaVersion` in its manifest
  and a JSON Schema of its persisted state, with types and defaults.
- **Atomic writes.** State is written to a temporary file, synced and renamed,
  so a crash never leaves truncated JSON.
- **Snapshot before migration.** Before the host activates an app revision
  with a higher `stateSchemaVersion`, it snapshots the current state file as
  `state.v{N}.{rev}.bak.json`, linked to the previous code revision.
- **Additive changes need no migration.** A new field takes its declared
  default.
- **Breaking changes need an explicit step.** A declarative field map or a
  JavaScript migration, validated against a copy of the existing state before
  it is committed.
- **Unknown keys are kept.** Keys from a newer or older version go into a
  passthrough bag. They are dropped only by a verified migration.
- **Paired rollback.** Rolling back to an earlier code revision restores the
  compatible state snapshot. Data created since then is preserved or the user
  is asked, so a failed agent edit never deletes work.

Where state lives: a local file in the app's data folder when the app runs in
process. When a server is configured and the app is registered there, the same
state is an app instance on the server, as for mini apps. The schema and the
migration rules are the same in both cases.

## 10. App folder

Each app is a plain directory that works in Git.

```text
product-shot-studio/
  manifest.json        # Identity, entry point, kit version, stateSchemaVersion, accent, capabilities
  state.schema.json    # State fields, types and defaults
  migrations/          # Optional state migrations (v1_to_v2.js)
  icon.png
  Main.qml             # Entry point
  components/          # App-specific QML
  workflows/           # NodeTool workflow definitions the app runs
  operations/          # Optional script operations
  assets/              # Brand presets, LUTs, static files
  fixtures/            # Scripted workflow results for checks
  tests/               # Smoke and interaction tests
```

Phase 0 uses only `Main.qml`, `components/` and `fixtures/`. The manifest and
the rest arrive in Phase 2.

`capabilities` in the manifest lists what the app may use: its workflows, its
operations, the provider origins it calls, and the folders it reads and
writes. The host turns that list into runner grants.

### Where logic goes

- **QML.** Presentation, layout, bindings and app kit composition.
- **QML JavaScript.** Small event handlers and view-state transforms.
- **C++** (`NodeTool.App` and the native editors). Media playback, operating
  system integration, the reactive client types, real-time editing.
- **Workflows and operations.** Everything that computes: inference, media
  pipelines, file and network work. They run in the runner or on a server.

No second scripting runtime is created inside QML.

## 11. Native editors

| Editor | Where | Stack | How an app opens it |
|---|---|---|---|
| Timeline, with storyboard, script, entities and mixer panels | main | Qt Quick | Start `nodetool-timeline` on a timeline file or a server timeline |
| Timeline music, MIDI and instruments | PR #7481 | Qt Quick | Same process as the timeline |
| Node editor | main | Widgets window with Quick panels | Start `nodetool-node-editor` on a workflow |
| Game runtime and editor | PR #7041 | Qt Quick | To be read from the PR when it merges |

- **Baseline (Phase 3).** `Editors.openTimeline(documentId)` and its
  equivalents start the editor in its own window on the same document. This
  works for every stack and needs no change inside the editors.
- **Reflecting edits.** Showing a saved edit back in the app needs a change
  signal: a file watch for local documents, a server event for server
  documents. This is a design item in Phase 3, not an assumption.
- **In-window embedding (later, conditional).** Embed an editor in a QML layout
  only when it is already a QML module, such as `NodeTool.Storyboard`, and
  accepts an explicit focus scope, its own undo stack and a scoped playback
  handle. Never embed a Widgets window inside a Quick window on macOS.

## 12. Safety

QML in the host process is executable code. It shares a process with Qt, the
host and the user's privileges. The plan states this plainly, because
agent-generated code can have bugs, effects of prompt injection, or network
and file behavior nobody intended.

### In-process guardrails

These prevent accidents and keep generated code clean. They are not a
security boundary and must not be described as one.

- QML import paths limited to Qt Quick, the NodeTool modules and the app
  folder.
- A URL interceptor and a network access manager factory that block reads
  outside the app folder and log unexpected outbound URLs.
- The lifetime rules of `native/AGENTS.md` on every async callback, so a
  reload during a run never touches a destroyed object.

### Real boundaries

- **Runner grants.** Node code reaches files, network, secrets and providers
  only through capabilities the host grants from the manifest. Everything
  defaults to off.
- **Keys stay in the host.** Provider keys are read from the keychain and
  attached by the host per origin. App QML never holds them.
- **Server scope.** When a server is used, the app gets an app session token
  scoped to its own workflows, operations and assets, extending the existing
  `mintAppSessionToken`. Sign-in uses the shared
  [`native/account`](../../../native/account/README.md) session. The server
  enforces the scope whatever QML sends.
- **Review.** Apps are plain text in Git. A diff and the manifest's
  capability list show what an app may touch.
- **Recovery.** Revision snapshots or Git commits, atomic state snapshots and
  a compiled-in recovery view mean broken QML or a bad migration cannot stop
  the host from starting or corrupt user data.
- **Untrusted apps are out of scope.** Supporting them would need process
  isolation by the operating system, not stricter QML filtering.

## 13. Server lifecycle

This section applies only when a server is used. An app that runs in process
needs no backend, which removes the discovery problem for the common case.

Today each native app has its own bundled-server logic. It uses
`NODETOOL_SERVER_URL` when set. Otherwise it starts the backend shipped in its
bundle on a free loopback port and keeps it alive while child windows hold
lock-file leases.

- **Phases 1 to 4.** The app host takes `--server` or `NODETOOL_SERVER_URL`,
  like the other native apps. No new discovery.
- **Phase 5, if needed.** Several apps sharing one local backend need one
  discovery record with an operating system file lock, so concurrent launches
  start exactly one backend, and a lease per connected app, so quitting the
  app that started the backend does not stop it for the others. That scheme
  must be shared by the app host, the timeline, the node editor and the
  Electron app, or several backends open the same database.
- **Remote team server.** A setting on the host. App QML does not change.

## 14. Agent development loop

The platform's main test is whether an agent can generate, run, inspect and
fix an app without help.

| Tool | What it does | Phase |
|---|---|---|
| Catalog | One Markdown reference of types, properties, tokens, patterns and two or three example apps | 0 |
| `check-app` | qmllint on every QML file, an offscreen load, engine warnings, JavaScript exceptions and binding loops as JSON with `file`, `line`, `column` and `message`, and a screenshot | 0 |
| Fixtures | Scripted workflow results and injected state, so a check needs no model call | 0 |
| Manifest validation | Checks `manifest.json` and `state.schema.json`, and that declared workflows and operations exist and are admitted by the runner | 2 |
| Interaction tests | Deterministic actions against `objectName` targets (`setText`, `click`, `select`, `waitForWorkflow`), written as QuickTest files in `tests/` | 1 |
| Hot reload | Watch the app folder, destroy and rebuild the QML engine on save, reattach to a running job | 1 |
| Recovery view | A compiled-in screen that shows the error, keeps the host alive and offers a rollback | 1, rollback in 4 |

The scripts become CLI commands when their shape has settled. `nodetool app`
and `nodetool apps` already belong to the mini app harness, so the QML
commands need a name that does not collide.

## 15. Phases and gates

| Phase | Builds | Gate to pass before the next phase |
|---|---|---|
| 0. MVP | Host, fixture `Workflow`, three components, `check-app`, catalog and example. See the [MVP plan](mvp.md) | 7 of 9 generation runs clean, 7 of 9 repairs, 2 of 3 app types the product owner would use |
| 1. Real runs in process | Provider endpoint spike, then the runner backend for `Workflow`, `Runtime`, the asset picker, interaction tests, hot reload, the recovery view | A reference app runs a real generation workflow end to end with no backend process. A QML edit during a run causes no crash or leak under ASan and TSan, and the app reattaches to the job |
| 1b. Streaming bridge | The streaming transport and one LLM vendor running in the guest | A text node streams output into an app with no backend process |
| 2. App folder | `manifest.json`, capabilities to grants, bundled workflows and operations, `Operation`, manifest validation | A second machine runs the reference app from the folder alone |
| 3. Editor handoff | `Editors.open*`, `EditorHandoffBar`, the change signal | The app opens a real timeline document, and a saved edit shows in the app |
| 4. State | Transactional `AppState`, migrations, snapshots, paired rollback | Raising `stateSchemaVersion` snapshots the prior state and migrates without data loss. Rolling back the app revision restores readable state |
| 5. Launch and sharing | Standalone launcher, install, sharing by Git or bundle file, optional server registration | The app starts from the Dock with its own identity and no other NodeTool app running. A teammate installs it from a folder or a bundle file |

The Phase 1 spike comes first because it holds the one unknown: bundle one
vendor node pack, grant provider endpoint jobs from the host with a key from
the keychain, and run one text-to-image node with no backend process. If it
fails, generation runs fall back to a bundled local backend, and the plan says
so before anything else in Phase 1 is built.

After Phase 1, the Phase 0 experiment is repeated with real workflows, and
again after each phase that grows the kit or the client types. If the pass
rate drops, that is fixed first.

### Phase 5 launcher on macOS

- A precompiled host framework and a small precompiled launcher stub.
- An install step copies the stub into `~/Applications/<App>.app`, generates
  `Info.plist` and the icon set, and signs it ad hoc on the user's machine.
- Mutable app files and state stay outside the bundle, under
  `~/Library/Application Support/NodeTool/Apps/<appId>/`, or in a Git working
  tree in development.
- The stub loads the framework, which gives the app its own Dock identity,
  menu bar name and Spotlight entry with no compilation.
- Sharing is a Git folder or a zip bundle that is unpacked and given a local
  stub on the teammate's machine, which avoids notarization across machines.

Launchers for Windows and Linux follow the timeline's existing packaging and
are decided then.

### Measurements

Record in every phase: cold start time, idle and active memory, reload
latency, the share of defects qmllint catches, and agent check calls to a
clean build.

## 16. Non-goals

- An app store, marketplace, billing or licensing.
- Notarized redistribution of standalone apps across machines.
- Puck, React, Electron, Tauri or WebView inside the native host.
- A UI schema that spans web and QML.
- Treating QML restrictions as a sandbox.
- A second workflow engine, state model or design system.
- A required server.
- Packaging or a large component catalog before the Phase 0 gate passes.

## 17. Corrections to the original specification

| # | Original | Corrected | Reason |
|---|---|---|---|
| C1 | `@nodetool-ai/app-runtime` is a contract a thin C++ client maps onto | It is a TypeScript library for mini app documents. The host runs its JavaScript where needed | Read from the package |
| C2 | A new `NodeTool.UI 1.0` design system with its own `Theme` and icon provider | An app kit on the existing `NodeTool.UiPrimitives` | The design system, its specification and its checks exist |
| C3 | Existing timeline, storyboard, node, audio and game editors | Timeline and node editor on main. Music in PR #7481 and game in PR #7041. Storyboard is a panel of the timeline | Read from `native/` and the two branches |
| C4 | A shared backend that every app discovers through `~/.nodetool/runtime.json` | In-process runs by default, a server as a setting, discovery only if several apps must share a local backend | A required server is an unwanted dependency, and the runner already executes workflows in process |
| C5 | Canonical execution stays server-side | Execution stays on the existing runtime, in process or on a server | Same |
| C6 | Model calls are assumed available | A provider bridge is new work in the host | No embedder supplies providers to the runner today |
| C7 | `nodetool app validate` and `nodetool app screenshot` | Scripts first, then a CLI name that does not collide | `nodetool app` belongs to the mini app harness |
| C8 | Phase 1 contains the host, SDK, kit, state, backend lifecycle and editor handoff, with the agent experiment last | The agent experiment is Phase 0 on fixtures. Each later capability is its own phase with a gate | The gate must come before the cost |
| C9 | The go or no-go experiment has no numbers | A pass line with counts and a judgment by the product owner | A gate needs a way to fail |

## 18. Open decisions

| # | Decision | Needed before |
|---|---|---|
| Q1 | The model for the experiment, and three prompts for tools the product owner wants | Phase 0 experiment |
| Q2 | Where Phase 0 builds and runs: a developer machine with Qt 6.12, or CI with the Qt fetch script | Phase 0 |
| Q3 | Whether the vendor node packs can be added to the runner bundle and admitted | Phase 1 spike |
| Q4 | Platforms for the host in Phases 1 to 4: macOS only, or all three as the timeline does | Phase 1 |
| Q5 | Whether several apps must share one local backend, which decides the discovery work in Phase 5 | Phase 5 |
| Q6 | The scope of undo after a run replaced an output | Building `UndoController` |

## 19. Instructions for the implementation agent

Treat this page as a plan subject to verification against the repository.

1. Build only Phase 0, as the [MVP plan](mvp.md) specifies.
2. Run the Phase 0 experiment and report failure modes and measurements.
3. Recommend go or no-go for Phase 1, with the smallest next step.
4. Do not start a later phase without a decision from the product owner.
