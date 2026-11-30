# Native Game Engine Architecture

This document defines the target architecture, module boundaries, execution
pipeline, entity lifecycle, threading model, and scripting contract for the
native C++ game engine under `native/game/`.

Related design specs:

- [Rendering and Animation Design](RENDERING_DESIGN.md)
- [Quality, Testing, and Verification](QUALITY_AND_TESTING.md)
- [Native Game Contributor Rules](../AGENTS.md)
- [Native C++ and Qt Memory/Thread Rules](../../AGENTS.md)
- [Original C++ Port Plan](../../../docs/plans/native-game-cpp-port.md)

## 1. Guiding Principles

1. **Headless-first determinism.** Simulation, document transactions, physics,
   scripting, and audio mixing compile and run with no Qt or GPU dependency
   (`-DGAME_BUILD_PLAYER=OFF -DGAME_BUILD_EDITOR=OFF`). The same engine compiles
   for desktop native players, the headless `game-worker`, and Emscripten WASM.
2. **Single schema source of truth.** Authored document, transaction, command,
   save, and frame contracts live in TypeScript Zod v4 schemas under
   [packages/protocol/src/native-game.ts](../../../packages/protocol/src/native-game.ts).
   C++ types (`NativeGameTypes.h`), reflection metadata
   (`NativeGameReflection.h`), and JSON codecs (`NativeGameJsonCodec.h`) are
   generated directly from those schemas.
3. **Boundary-only JSON.** Internal engine modules exchange typed C++20 structs
   from `NativeGameTypes.h` and `src/core/RuntimeTypes.h`. JSON exists only at
   external I/O edges: disk files, JSON-Schema ingress, MsgPack/JSON wire RPC,
   browser WASM bridge, QuickJS guest FFI, authenticated snapshot envelopes, and
   opt-in raw-JSON editor/CLI surfaces. Enforced by
   `node native/game/scripts/check-no-internal-json.mjs`.
4. **Unidirectional module layers.** Lower layers never include headers from or
   link against higher layers. Every new dependency must follow the layer DAG
   below.
5. **Explicit ownership and thread affinity.** Every heap allocation uses RAII
   (`std::unique_ptr` by default; `std::shared_ptr` only with documented shared
   ownership). Every class declares its owning thread. Cross-thread state moves
   only through explicit immutable handoffs or lock-free/mutex-guarded queues.
6. **Atomic tick transactions and explicit failure.** A failed script, invalid
   command, budget overrun, or cancellation rolls back the tick to its exact
   pre-tick state and returns a structured `Error` (`code`, `message`, `path`,
   `details`). Silent failure and unguarded partial commits are disallowed.

## 2. Module Layer Topology

Dependencies flow strictly downward. Parallel modules on the same tier do not
depend on each other.

```mermaid
flowchart TB
    Hosts["Hosts: game-player, game-editor, game-worker, game-bench, browser WASM"]
    Render["Render (QRhi, Qt Quick): Scene3D, Scene2D, Sky3D, PostFX3D, Effects3D, Decals3D, Hud3D, GameViewport"]
    Service["Boundary & Service: Dispatcher, Bridge, Model, RuntimeJsonCodec, NativeGameJsonCodec"]
    Runtime["Runtime: Session (tick loop, rollback, snapshots, hierarchy teardown)"]
    Scripting["Scripting: ScriptHost (QuickJS sandbox, watchdog, direct JSValue bridge)"]
    Physics["Physics: SpatialWorld, PhysicsWorld (Jolt 3D), World2D"]
    Audio["Audio: AudioMixer, AudioDevice (miniaudio), PlayerAudio"]
    Animation["Animation & Presentation: AnimationSystem (target), Particles3D, VisualHierarchy3D"]
    DocAssets["Document & Assets: Document, Schema (ingress), PreparedAssets (glTF/PNG/WAV/fonts)"]
    Core["Core & Types: Error, RuntimeTypes, NativeGameTypes, NativeGameReflection, WorkerPool (target)"]

    Hosts --> Render & Service
    Render --> Animation & DocAssets & Core
    Service --> Runtime & DocAssets & Core
    Runtime --> Scripting & Physics & Audio & Animation & DocAssets & Core
    Scripting --> Core
    Physics --> Core
    Audio --> Core
    Animation --> DocAssets & Core
    DocAssets --> Core
```

### Target CMake Library Separation

| Layer | CMake Target | Allowed Dependencies | Must Not Depend On |
|---|---|---|---|
| Core & generated POD types | `game_types` (target split from `game_document`) | STL only | `nlohmann_json`, Qt, Jolt, QuickJS |
| Boundary JSON codecs & schema ingress | `game_boundary_json` (target split) | `game_types`, `nlohmann_json` (`PRIVATE`) | Qt, Jolt, QuickJS, `game_core` |
| Document & prefabs | `game_document` | `game_types`, `game_boundary_json` (ingress only) | Qt, Jolt, QuickJS, physics, render |
| Assets | `game_assets` | `game_types`, `nlohmann_json` (`PRIVATE` for glTF) | Qt, Jolt, QuickJS, `game_core` |
| Audio | `game_audio`, `game_player_audio` | `game_types`, `game_assets`, miniaudio | `nlohmann_json`, Qt, Jolt, QuickJS |
| Physics & hierarchy | `game_physics` (target split from `game_document`/`game_core`) | `game_types`, Jolt | Qt, QuickJS, `game_render` |
| Animation & presentation | `game_presentation` (target split) | `game_types`, `game_assets` | Qt, Jolt, QuickJS |
| Scripting | `game_scripts` | `game_types`, QuickJS, `game_boundary_json` (`PRIVATE`) | Qt, Jolt, `game_core` |
| Simulation runtime | `game_core` | `game_document`, `game_physics`, `game_presentation`, `game_scripts`, `game_assets` | Qt, `game_render` |
| Service & browser bridge | `game_service`, `game_browser_bridge` | `game_core`, `game_boundary_json` | Qt, `game_render` |
| Desktop render & editor | `game_render`, `game_editor_model` | `game_types`, `game_assets`, Qt6 (`Core`/`Gui`/`Quick`/`Qml`), `game_core` (editor only) | `nlohmann_json` in `game_render` |

### Known Layer Cleanups Still Open

- `VisualHierarchy3D.cpp` and `World2D.cpp` currently live in `game_document`
  (`native/game/cmake/Portable.cmake`) because document admission validates 3D
  visual hierarchies and 2D physics layouts. Target state: move both into
  `game_physics` / `game_presentation` and inject admission validators or link
  them cleanly above `game_types` (tracked in GitHub issue `#8078`).
- `game_document` currently links `nlohmann_json::nlohmann_json` `PUBLIC`.
  Target state: split `game_types` (zero JSON) from `game_boundary_json`
  (`PRIVATE` JSON) so internal targets fail to compile if they include JSON
  headers.

## 3. Schema, Codegen, and Boundary-Only JSON

1. **Authored contracts:** Every schema change starts in
   `packages/protocol/src/native-game*.ts`. Never hand-edit files under
   `native/game/generated/`.
2. **Generated artifacts:**
   - `npm --workspace @nodetool-ai/protocol run generate:native-game-schema`
     updates embedded JSON schemas (`document.schema.json`,
     `commands*.schema.json`, `transaction*.schema.json`, `frame.schema.json`)
     and TypeScript script declarations (`script-contract*.d.ts`).
   - `npm --workspace @nodetool-ai/protocol run generate:native-game-cpp`
     runs `packages/protocol/scripts/generate-native-game-cpp.ts` via the shared
     Zod v4 IR (`zod-cpp-ir.ts`) and portable emitter
     (`zod-cpp-portable-emitter.ts`) to emit:
     - `native/game/generated/NativeGameTypes.h` — pure C++20 POD structs,
       enums, and variants with `operator==` and zero `<nlohmann/json.hpp>`.
     - `native/game/generated/NativeGameReflection.h` — header-only `constexpr`
       struct/field/enum descriptors with numeric/length/pattern constraints.
     - `native/game/generated/NativeGameJsonCodec.h` and `NativeGameTypes.cpp`
       — boundary-only `fromJson_*` / `toJson` implementations.
     - `native/game/generated/skipped-refinements.json` — explicit audit trail
       of Zod `.refine()`/`.superRefine()` rules enforced by `Schema.cpp` at
       ingress.
3. **Opaque guest payloads:** Open script-authored values (`behavior.props`,
   `behavior.state`, `save.data`, `emit.payload`, snapshot opaque blobs) use
   `schema::OpaqueJson { std::string raw; }` in C++ headers. Internal systems
   treat `OpaqueJson` as immutable canonical text and never parse it.
4. **Runtime-only types:** Non-authored simulation and presentation types
   (`TickInput`, `MovementIntent`, `RuntimeEntity3D`, `RuntimeEntity2D`,
   `SpatialEntityState`, `ContactEvent`, `SpatialQuery`, `SpatialQueryResult`,
   `PhysicsCommand`, `AudioEvent`, `MusicVoiceState`, `RenderReport`,
   `SessionSnapshot`) live in `native/game/src/core/RuntimeTypes.h`. Their
   boundary JSON codecs live in `native/game/src/boundary/RuntimeJsonCodec.{h,cpp}`.
5. **Ingress validation:** External JSON documents pass `Schema.cpp` admission
   validation once at the boundary (`validateDocumentTyped`), then decode into
   `schema::NativeGameDocument` for all downstream work.

## 4. Per-Frame Execution Pipeline

Each fixed simulation tick (`1 / tickRate` seconds, default 60 Hz) executes in a
deterministic order inside `Session::stepTyped(const TickInput&)`.

```mermaid
flowchart LR
    P1["1. Input & Save Validation"] --> P2["2. Camera Aim & Script Update"]
    P2 --> P3["3. Command Validation & Staging"]
    P3 --> P4["4. Fixed Physics Step & Contacts"]
    P4 --> P5["5. Animation & Pose Eval (Target)"]
    P5 --> P6["6. onLateUpdate (Target)"]
    P6 --> P7["7. Two-Phase Flush (<=16 rounds)"]
    P7 --> P8["8. Particles & Audio Mix"]
    P8 --> P9["9. FrameMailbox & Scene Switch"]
```

### Phase Contract

| Phase | Current Status | Contract |
|---|---|---|
| 1. Input & Save Validation | Implemented | Validate `TickInput` (`move`, `jump`, `look`, `actions`, `loaded` saves) before mutating any state. Input validation failures throw `validation_error` with exact `path` and do not fault the session. |
| 2. Camera Aim & Script Update | Implemented | Update first-person yaw/pitch from `input.look`, resolve script camera aim, then invoke each entity's behaviors in deterministic `(entityId, behaviorId)` order: `onStart`, `onSceneEnter`, `onTriggerEnter`/`onTriggerExit`/`onContact`, `onEvent`, due timers, `onFixedUpdate`/`onUpdate`. |
| 3. Command Validation & Staging | Implemented | Validate all emitted commands (UI targets, visual constraints, transition targets, spawn IDs/prefabs/parents) before mutating physics or entities. Capture a lazy rollback checkpoint only when post-validation mutations can still throw (`transition`, imperative physics commands, or flush `onDestroy`). |
| 4. Fixed Physics Step & Contacts | Implemented | Commit staged non-physics edits and imperative physics commands, run `SpatialWorld::stepTyped(intents)` (Jolt 3D or `World2D`), sync `transform`/`velocity`/`grounded`/`touching` back into `RuntimeEntity`, classify `enter`/`stay`/`exit` contacts, execute spatial queries, and evaluate `lifetimeTicks` and `collectible` triggers. |
| 5. Animation & Pose Evaluation | Target (`#8077` / GPU skinning) | Advance 3D skeletal clip time and cross-fades on `WorkerPool` (with offscreen culling) so post-physics, post-animation joint poses exist before late scripts run. |
| 6. `onLateUpdate` | Target (`#8077`) | Run `onLateUpdate` hooks after physics and animation so cameras, weapon rigs, and attachments read final frame transforms and joint sockets without 1-frame lag. |
| 7. Bounded Two-Phase Flush | Implemented (`#8076`) | Resolve all `despawn` roots (explicit, `lifetimeTicks`, `collectible`) across up to 16 rounds per tick. See Entity Lifecycle Rules below. Insert validated `spawn` entities, sort by `id`, and call `SpatialWorld::reconcileTyped`. |
| 8. Particles & Audio | Implemented | Step `ParticlePresentation3D::stepTyped` with the committed `NativeFrame3D` and emitted presentation events. Audio host consumes committed frame events and mixes exact fixed-step samples (`dt × sampleRate`, e.g. 800 frames at 48 kHz / 60 Hz) offline or to the lock-free ring buffer. |
| 9. Frame Output & Deferred Scene Control | Implemented | Build immutable `schema::NativeFrame`, publish to `FrameMailbox::publishTyped` (single-slot atomic swap, never blocking simulation). Execute deferred `transition` (`openScene`), `reload`, or `quit` after the tick commits, never re-entrantly inside a script call. |

### Rollback and Snapshot Rules

- **Lazy rollback:** Normal ticks without transitions, imperative physics
  commands, or scripted despawns avoid `JPH::PhysicsSystem::SaveState()` and
  restore only lightweight in-memory fields (`rng`, `cameraYawPitch`, script
  maps) on failure.
- **Authenticated snapshot envelope:** `Session::snapshot()` / `restore()`
  produce and verify a same-session HMAC-authenticated JSON envelope containing
  `build`, `documentDigest`, `assetManifestDigest`, and complete typed runtime
  state. Restoring a tampered, mismatched, or foreign-session snapshot throws
  `snapshot_error` without mutating the active session.

## 5. Entity Lifecycle Rules

### Creation and Spawning

- Authored scene entities and prefab subtrees expand deterministically via
  `resolvePrefabsTyped` on scene open, preserving authored DFS order in
  `authoredOrderSeed_` for stable rendering tie-breaks while sorting simulation
  storage by `id`.
- Runtime `spawn` commands validate schema, asset references, parent existence,
  and prefab cycles via `validateAndExpandSpawnEntityTyped`, reject reuse of any
  ID in `usedIds_`, insert at the end of Phase 7, reconcile into physics, and
  run their first `onStart`/`onUpdate` on the next tick.

### Deferred Two-Phase Cascade Destruction

1. **Subtree collection:** `collectCascadeDestroyOrder` gathers every transitive
   `parentId` descendant of each despawn root and orders them strictly
   children-before-parents (descending hierarchy depth, reverse `id` tie-break).
2. **Phase 1 (`onDestroy` with intact hierarchy):** `ScriptWorld` exposes the
   complete entity list before any removal. Every behavior on every doomed
   entity (not already destroyed by an outgoing scene transition) runs
   `onDestroy` in child-before-parent order. Nested `despawn` commands emitted
   inside `onDestroy` enqueue into the next flush round.
3. **Phase 2 (Reverse teardown):** Entities are erased from `entities_` children
   before parents, their `states_`, `timers_`, and `started_` entries are
   removed, and their IDs remain permanently in `usedIds_`.
4. **Round cap:** The flush loop repeats while Phase 1 emits new despawns, up to
   **16 rounds per tick**. Exceeding 16 rounds throws `resource_limit` and rolls
   back the entire tick atomically.

### Rules for C++ Systems Across Script Calls

1. Never mutate `entities_` (push, erase, sort) while a `ScriptWorld` view or
   iterator over `entities_` is live. Collect emitted commands first, then apply
   structural edits after the script loop finishes.
2. Never hold raw pointers or references to entities or components across a
   `ScriptHost::invokeTyped` call.
3. Never fire `onDestroy` twice on the same entity in one tick (track
   `destroyedThisTick` across outgoing scene transitions and structural flush).
4. Drop collision/trigger events referencing entities pending destruction when
   feeding hooks.

## 6. Threading, Memory, and Portability Contracts

This module inherits all memory, RAII, and thread rules from
[native/AGENTS.md](../../AGENTS.md).

### Thread Affinity Map

| Thread | Exclusive Owners | Cross-Thread Handoff |
|---|---|---|
| **Simulation thread** (`game-player`, `EditorController` playback) | `Session`, `SpatialWorld`, `ScriptHost`, `ParticlePresentation3D`, `PlayerAudio` (`AudioMixer`) | Reads `InputState` under mutex; publishes immutable `std::shared_ptr<const schema::NativeFrame>` to `FrameMailbox`; submits `NativeSaveRequest` to `JsonSaveWorker`; submits mixed PCM to `AudioDevice` ring buffer. |
| **Qt GUI thread** | `GameViewport` (`QQuickRhiItem`), `EditorController` (`QObject`), `Document`, `QLocalServer`, `RenderFonts` preparation | Receives keyboard/pointer input; drives `Document` transactions; calls `GameViewport::setDocumentTyped`; signals QML via Qt signals. |
| **Qt RHI Render thread** | `GameViewportRenderer`, `Scene3D`, `Scene2D`, `Sky3D`, `PostFX3D`, `Effects3D`, `Decals3D`, all `QRhi*` GPU resources | Reads `FrameMailbox::latestTyped()` in `synchronize()`; updates typed `RenderReport`; owns and destroys all GPU buffers/textures/pipelines exclusively on the render thread. |
| **Audio Device callback thread** (OS realtime thread) | `AudioDevice` miniaudio callback | Lock-free SPSC ring buffer read only. Zero heap allocations, zero locks, zero file/JSON I/O. |
| **Save Worker thread** | `JsonSaveWorker` (`JsonSaveHost.h`) | Mutex + condition variable queue for bounded save/load file I/O (`progress` / `settings` scopes, <= 16 KiB per slot). |
| **WorkerPool** (target) | Stateless parallel jobs (skeletal pose evaluation chunks, offline baking) | Fork-join per phase; jobs read immutable inputs and write disjoint output slices; never call into Qt or QuickJS. |
| **Worker RPC threads** (`game-worker`) | Main thread owns stdin MsgPack framing; processor thread exclusively owns `Dispatcher` | Mutex-guarded request queue + `std::shared_ptr<std::atomic_bool>` per-request cancellation flags. |

### Portability and Error Discipline

- **Function-local `thread_local` only:** Never declare namespace-scope
  `thread_local` variables (MSVC constructs them on every thread including GPU
  driver threads, causing Windows Debug leak-check failures). Wrap thread-local
  state inside function-local `static thread_local` accessors.
- **No silent failure:** Every error path either returns an explicit status /
  throws structured `Error(code, message, path)` at bounded C++ boundaries, and
  assertions are reserved for programmer invariants — never user documents,
  assets, or script input.
- **Pinned dependencies:** Third-party C/C++ archives (`quickjs`, `jolt`,
  `nlohmann/json`) are pinned with SHA-256 hashes in
  [dependencies.json](../dependencies.json) and verified by license notice tests.

## 7. Scripting and Determinism Contract

### Current Sandbox Invariants (`ScriptHost`)

- One hardened QuickJS realm per unique script source; all reachable globals and
  prototypes are frozen before guest code executes.
- `Date`, `Promise`, `WeakRef`, `FinalizationRegistry`, `eval`, and `Function`
  are removed. `Math.random` binds to the session's deterministic LCG
  (`rng = (imul(1664525, rng) + 1013904223) >>> 0`).
- Resource limits enforced per invocation and per tick:
  - Stack limit: 256 KiB (`JS_SetMaxStackSize`)
  - Guest heap limit: 16 MiB above realm baseline (`JS_SetMemoryLimit`)
  - Per-behavior time limit: `maxTickMs` (default 20 ms, clamped to 100 ms) via
    QuickJS interrupt handler; total tick script budget: 200 ms
  - State budget: `maxStateBytes` (default 64 KiB, max 1 MiB)
  - Command budget: `maxCommands` per behavior (default 128), 4,096 per tick
  - Timer budget: 32 timers per behavior, ticks in `[1, 1000000]`
  - Log budget: 64 lines per call, 256 lines per tick, 4 KiB per line
- Guest exceptions discard only the offending realm; runtime faults (limits,
  cancellation, OOM, queued jobs) destroy and recreate the QuickJS runtime.

### Target Scripting Upgrade (Direct `JSValue` Bridge)

Today `ScriptHost.cpp` serializes `ScriptCall` to a JSON string, parses it in
QuickJS, stringifies the result in QuickJS, parses it back into `nlohmann::json`,
and runs JSON-Schema validation on every entity call (~250 µs/script on the
`queries` benchmark).

Target architecture:

1. **Direct `JSValue` marshaling:** Populate the hook argument (`tick`, `entityId`,
   `camera`, `input`, `events`, `contacts`, `queryResults`) using direct QuickJS
   C API constructors (`JS_NewObject`, `JS_NewFloat64`, `JS_NewAtomString`) and
   decode `state` only when modified.
2. **Direct native command sink:** Replace JS-array command buffering +
   `JSON.stringify` + JSON-Schema validation with a native C function
   `__nativeCommand(kind, payload)` that validates arguments directly into typed
   `schema::NativeGameScriptCommand` / `NativeGame2dScriptCommand` structs.
3. **Precompiled bytecode / cached hook dispatch:** Compile each script source
   once into a frozen behavior factory (preserving zero cross-call closure
   leakage) and dispatch due hooks without re-parsing JSON per call.
4. **Target budget:** 1,000 scripted entities moving per tick in **< 2.0 ms**
   (matching Basalt's 1.75 ms reference).
