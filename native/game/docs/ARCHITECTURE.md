# Native Game Engine Architecture

This document defines the target architecture, module boundaries, execution
pipeline, entity lifecycle, threading model, and scripting contract for the
native C++ game engine under `native/game/`.

Related design specs:

- [Component System Specification](COMPONENT_SYSTEM.md)
- [Rendering and Animation Design](RENDERING_DESIGN.md)
- [Cross-Platform Multiplayer Design](MULTIPLAYER.md)
- [Binary Match Protocol (NGMP v1)](PROTOCOL.md)
- [Multiplayer Release Qualification](MULTIPLAYER_QUALIFICATION.md)
- [Quality, Testing, and Verification](QUALITY_AND_TESTING.md)
- [Native Game Contributor Rules](../AGENTS.md)
- [Native C++ and Qt Memory/Thread Rules](../../AGENTS.md)
- [Original C++ Port Plan](../../../docs/plans/native-game-cpp-port.md)

## 1. Guiding Principles

1. **Headless-first determinism.** Simulation, document transactions, physics,
   scripting, networking, replication, and audio mixing compile and run with no
   Qt or GPU dependency (`-DGAME_BUILD_PLAYER=OFF -DGAME_BUILD_EDITOR=OFF`).
   The same portable engine compiles for desktop native players, the headless
   `game-worker`, the dedicated `game-server`, native iOS/Android hosts, and
   Emscripten WASM.
2. **Single schema source of truth.** Authored document, transaction, command,
   save, and frame contracts live in TypeScript Zod v4 schemas under
   [packages/protocol/src/native-game.ts](../../../packages/protocol/src/native-game.ts).
   C++ types (`NativeGameTypes.h`), reflection metadata
   (`NativeGameReflection.h`), authored component descriptors
   (`NativeGameComponents.h`), and JSON codecs (`NativeGameJsonCodec.h`) are
   generated directly from those schemas.
3. **Boundary-only JSON.** Internal engine modules exchange typed C++20 structs
   from `NativeGameTypes.h` and `src/core/RuntimeTypes.h`, copy-on-write
   `ScriptValue` trees (`native/game/src/core/ScriptValue.h`) for Luau hot-path
   state, props, events, and checkpoints, binary NGMP v1 packets (`game_network`
   and `game_replication`), and versioned `BinaryFrame` (`NGBF` v1 / `NGBI` v1)
   buffers for browser frame transfer. JSON exists only at external I/O edges:
   disk files, JSON-Schema ingress, MsgPack/JSON wire RPC, browser admission
   and diagnostic calls, authenticated snapshot envelopes, and opt-in raw-JSON
   editor/CLI surfaces. `game_scripts` (`ScriptHost.cpp`, `LuauBackend.cpp`),
   `game_network`, `game_replication`, `game_multiplayer_client`, and
   `BinaryFrame.{h,cpp}` are JSON-free. Enforced by
   `node native/game/scripts/check-no-internal-json.mjs` (see remaining open
   allowlist debt below).
4. **Unidirectional module layers.** Lower layers never include headers from or
   link against higher layers. Every new dependency must follow the layer DAG
   below.
5. **Explicit ownership and thread affinity.** Every heap allocation uses RAII
   (`std::unique_ptr` by default, `std::shared_ptr` only with documented shared
   ownership). Every class declares its owning thread. Cross-thread state moves
   only through explicit immutable handoffs or lock-free/mutex-guarded queues.
6. **Atomic tick transactions and explicit failure.** A failed script, invalid
   command, deterministic budget overrun, or cancellation rolls back the tick to
   its exact pre-tick state and returns a structured `Error` (`code`, `message`,
   `path`, `details`). Silent failure and unguarded partial commits are
   disallowed.

## 2. Module Layer Topology

Dependencies flow strictly downward. Parallel modules on the same tier do not
depend on each other.

```mermaid
flowchart TB
    Hosts["Hosts: game-player, game-editor, game-worker, game-server, game-bench, browser WASM, iOS, Android"]
    Render["Render (QRhi, Qt Quick): Scene3D, Scene2D, Sky3D, PostFX3D, Effects3D, Decals3D, Hud3D, RenderProfile, GameViewport"]
    ServerHost["Server & Editor Host: game_server_lib (MatchServer), EditorMultiplayerHost, Platform Adapters (iOS/Android)"]
    Service["Boundary & Browser Bridge: Dispatcher, Bridge, BinaryFrame (NGBF/NGBI v1), Model, RuntimeJsonCodec, NativeGameJsonCodec"]
    Multiplayer["Network & Replication: game_network (NGMP v1, WebSocket/InMemory), game_replication, game_multiplayer_client"]
    Runtime["Runtime: Session (tick loop, multiplayer roster, rollback, snapshots, hierarchy teardown)"]
    Scripting["Scripting: ScriptHost (Luau 0.748 VM + CodeGen, ScriptValue bridge)"]
    Physics["Physics: SpatialWorld, PhysicsWorld (Jolt 3D, CharacterMotor, Hinges), World2D"]
    Audio["Audio: AudioMixer, AudioDevice (miniaudio), PlayerAudio"]
    Animation["Animation & Presentation: AnimationSystem (WorkerPool), Particles3D, VisualHierarchy3D"]
    DocAssets["Document & Assets: Typed Document, Schema (ingress), PreparedAssets (glTF/PNG/WAV/fonts)"]
    Scene["Scene (Play-Mode EnTT): SceneRegistry, ComponentRegistry"]
    Core["Core & Types: Error, RuntimeTypes, NativeGameTypes, NativeGameReflection, NativeGameComponents, WorkerPool"]

    Hosts --> Render & ServerHost & Service & Multiplayer
    Render --> Animation & DocAssets & Core
    ServerHost --> Runtime & Multiplayer & Core
    Service --> Runtime & Multiplayer & DocAssets & Core
    Multiplayer --> Physics & Core
    Runtime --> Scripting & Physics & Audio & Animation & DocAssets & Scene & Core
    Scripting --> Core
    Physics --> Scene & Core
    Audio --> DocAssets & Core
    Animation --> DocAssets & Scene & Core
    DocAssets --> Core
    Scene --> Core
```

### Target CMake Library Separation

This table is the single canonical CMake target contract for `native/game/`.

| Layer | CMake Target | Allowed Dependencies | Must Not Depend On |
|---|---|---|---|
| Core & generated POD types | `game_types` | STL only | `nlohmann_json`, Qt, Jolt, Luau, QuickJS |
| Play-mode ECS & component registry | `game_scene` ([COMPONENT_SYSTEM.md](COMPONENT_SYSTEM.md)) | `game_types`, `EnTT::EnTT` | `nlohmann_json`, Qt, Jolt, Luau, QuickJS |
| Boundary JSON codecs & schema ingress | `game_boundary_json` | `game_types`, `nlohmann_json` (`PRIVATE` target) | Qt, Jolt, Luau, QuickJS, `game_core` |
| Document, prefabs, & unified validator | `game_document` | `game_types`, `game_boundary_json` (ingress/export only) | Qt, Jolt, Luau, QuickJS, render, `game_scene` |
| Assets | `game_assets` | `game_types`, `nlohmann_json` (`PRIVATE` target for glTF) | Qt, Jolt, Luau, QuickJS, `game_core` |
| Headless audio mixer | `game_audio` | `game_types`, miniaudio | `nlohmann_json`, `game_assets`, Qt, Jolt, Luau, QuickJS |
| Player audio host | `game_player_audio` | `game_audio`, `game_assets` | `nlohmann_json`, Qt, Jolt, Luau, QuickJS |
| Animation & parallel skinning | `game_animation` (`cmake/Animation.cmake`) | `game_types`, `game_assets`, `Threads::Threads` | `nlohmann_json`, Qt, Jolt, Luau, QuickJS |
| Physics & character motor | `game_physics` (`CharacterMotor.cpp`, `World.cpp`, `WorldRtti.cpp`, `SpatialWorld.cpp`, `World2D.cpp`) | `game_types`, Jolt (`-fno-rtti` `World.cpp`) | `nlohmann_json`, Qt, Luau, QuickJS, `game_scene`, `game_render` |
| Presentation | `game_presentation` (`VisualHierarchy3D.cpp`, `Particles3D.cpp`) | `game_types` | `nlohmann_json`, Qt, Jolt, Luau, QuickJS |
| Scripting | `game_scripts` | `game_document`, `game_luau` (`Luau.Common`/`Ast`/`Bytecode`/`Compiler`/`VM` + allowlisted desktop `Luau.CodeGen`) | Qt, Jolt, `game_core`, `game_scene` |
| Simulation runtime | `game_core` | `game_scene`, `game_document`, `game_physics`, `game_presentation`, `game_scripts`, `game_assets` | Qt, `game_render` |
| Binary match protocol & transports | `game_network` (`cmake/Multiplayer.cmake`: `Protocol`, `InMemoryTransport`, `WebSocketTransport`) | `game_types`, `Threads::Threads` (`ws2_32` on Windows) | `nlohmann_json`, Qt, Jolt, Luau, `game_core`, `game_render` |
| Portable multiplayer client (WASM & mobile) | `game_multiplayer_client` (`cmake/Portable.cmake`: `Protocol`, `ReplicationCodec`, `ClockSync`, `ClientPredictor`, `RemoteInterpolator`, `MultiplayerClient`) | `game_types`, `game_physics` | `nlohmann_json`, Qt, Luau, `game_core`, `game_render`, POSIX sockets, native threads |
| Replication & client prediction | `game_replication` (`cmake/Multiplayer.cmake`: `ReplicationCodec`, `ServerReplicator`, `ClockSync`, `ClientPredictor`, `RemoteInterpolator`, `MultiplayerClient`) | `game_network`, `game_physics` | `nlohmann_json`, Qt, Luau, `game_core`, `game_render` |
| Authoritative dedicated server | `game_server_lib` (`MatchServer`), `game-server` (`src/server/main.cpp`) | `game_replication`, `game_network`, `game_core`, `Threads::Threads` | Qt, `game_render` |
| Service & browser bridge | `game_service`, `game_browser_bridge` (`Dispatcher`, `BinaryFrame`, `Bridge`, `Model`) | `game_core`, `game_multiplayer_client`, `game_boundary_json` | Qt, `game_render` |
| Native mobile host adapters | `nodetool_game_ios_runtime` / `NodeToolGameIOS` (`ios/CMakeLists.txt`), `game_platform_android` (`src/platform/android/CMakeLists.txt`) | `game_core`, native platform frameworks (Metal/UIKit/AVFoundation/GameController on iOS; NDK/JNI on Android) | Qt desktop widgets, `game_editor_*`, `Luau.CodeGen` on iOS |
| Editor host seam | `game_editor_host` (`src/editor/host`: `GameStore`, `GameAssetStage`, `GameHost`, `EditorMultiplayerHost`, mode selection, file helpers) | `game_core`, `game_replication`, `nodetool_core`, `nodetool_net`, `nodetool_server_session`, `nodetool_documents`, `nodetool_media_store`, `nodetool_app_host`, Qt6 `Core`/`Gui`/`Network`, SQLite | Qt Quick, QML, `game_render` |
| Desktop render & editor | `game_render` (`RenderProfile`, `GameViewport`, `Scene3D`, `Scene2D`, `Sky3D`, `PostFX3D`, `Effects3D`, `Decals3D`, `Hud3D`), `game_editor_model` | `game_types`, `game_document`, `game_assets`, `game_animation`, Qt6 (`Core`/`Gui`/`Quick`/`Qml`), plus `game_core`/`game_editor_host`/`game_render` in `game_editor_model`; `game-player` also links `game_replication` | `nlohmann_json` in `game_render`, `game_scene` in `game_editor_model` |

### Known Layer and JSON Cleanups Still Open

- **Transitive `PUBLIC` JSON linkage:** `game_boundary_json`, `game_document`,
  and `game_assets` (`Assets.cmake`) still link `nlohmann_json::nlohmann_json`
  `PUBLIC`, `game_scripts` (`Scripts.cmake`) links `PUBLIC game_document`, and
  `game_render` (`Player.cmake`) links `PUBLIC game_document` and `game_assets`.
  Lower layers (`game_types`, `game_scene`, `game_audio`, `game_physics`,
  `game_presentation`) are already JSON/Qt/Luau/QuickJS-free and enforced by
  `native-game-layer-boundaries` (`#8078`). `game_scripts` direct dependencies
  are allowlisted to `game_document` and `game_luau`. Target state: make
  `game_assets` and `game_boundary_json` JSON linkage `PRIVATE`.
- **Internal JSON allowlist debt:** `World.cpp`, `World2D.cpp`,
  `Particles3D.cpp`, `ScriptHost.cpp`, and `LuauBackend.cpp` are JSON-free. Only
  `Session.{h,cpp}`'s authenticated JSON snapshot envelope wrappers remain on
  the internal allowlist.
- **`Scene2D -> Document` coupling:** `Scene2D.cpp` still includes
  `document/Document.h` (`resolvePrefabsTyped`) for edit-mode previews. Target
  state: resolve entities upstream in the host/editor before passing typed
  `NativeFrame2D` data to `Scene2D`.

## 3. Schema, Codegen, and Boundary-Only JSON

1. **Authored contracts:** Every schema change starts in
   `packages/protocol/src/native-game*.ts`. Never hand-edit files under
   `native/game/generated/`.
2. **Generated artifacts:**
   - `npm --workspace @nodetool-ai/protocol run generate:native-game-schema`
     updates embedded JSON schemas (`document.schema.json`,
     `commands.schema.json`, `commands2d.schema.json`,
     `transaction.schema.json`, `transaction2d.schema.json`,
     `frame.schema.json`, `runtimeRequest.schema.json`,
     `runtimeResponse.schema.json`, `saveRequest.schema.json`) and TypeScript
     script declarations (`script-contract*.d.ts`).
   - `npm --workspace @nodetool-ai/protocol run generate:native-game-cpp`
     runs `packages/protocol/scripts/generate-native-game-cpp.ts` via the shared
     Zod v4 IR (`zod-cpp-ir.ts`) and portable emitter
     (`zod-cpp-portable-emitter.ts`) to emit:
     - `native/game/generated/NativeGameTypes.h`: pure C++20 POD structs,
       enums, variants, and (target) named `omittedFields_` bit constants with
       `operator==` and zero `<nlohmann/json.hpp>`.
     - `native/game/generated/NativeGameReflection.h`: header-only `constexpr`
       struct, field, enum, and (target) multi-value variant descriptors with
       numeric/length/pattern constraints.
     - `native/game/generated/NativeGameComponents.h` (target,
       [COMPONENT_SYSTEM.md](COMPONENT_SYSTEM.md)): generated authored
       `ComponentDescriptor` table and compile-time typelist.
     - `native/game/generated/NativeGameJsonCodec.h` and `NativeGameTypes.cpp`:
       boundary-only `fromJson_*` / `toJson` implementations.
     - `native/game/generated/skipped-refinements.json`: explicit audit trail
       of Zod `.refine()`/`.superRefine()` rules enforced by `Schema.cpp` at
       ingress.
3. **Opaque guest payloads and copy-on-write `ScriptValue`:** Open
   script-authored values at document and wire boundaries (`behavior.props`,
   `save.data`, `emit.payload`, snapshot envelopes) use
   `schema::OpaqueJson { std::string raw; }` in generated C++ headers. Play-mode
   behavior state, props, events, and checkpoints convert once at admission into
   copy-on-write `ScriptValue` trees (`ScriptValuePtr = std::shared_ptr<const
   ScriptValue>` in `native/game/src/core/ScriptValue.h`) so `LuauBackend` runs
   with zero hot-path JSON parses or stringifies and O(1) checkpoint sharing.
4. **Runtime-only types:** Non-authored simulation and presentation types
   (`TickInput`, `MovementIntent`, `RuntimeEntity3D`, `RuntimeEntity2D`,
   `SpatialEntityState`, `ContactEvent`, `SpatialQuery`, `SpatialQueryResult`,
   `PhysicsCommand`, `AudioEvent`, `MusicVoiceState`, `RenderReport`,
   `SessionSnapshot`) live in `native/game/src/core/RuntimeTypes.h`. Their
   boundary JSON codecs live in `native/game/src/boundary/RuntimeJsonCodec.{h,cpp}`.
5. **Ingress validation:** External JSON documents pass `Schema.cpp` admission
   validation once at the boundary (`validateDocumentTyped`), then decode into
   `schema::NativeGameDocument` for all downstream work. Strict admission
   rejects `OpaqueJson` fallback alternatives on component variants.

## 4. Per-Frame Execution Pipeline

Each fixed simulation tick runs at **60 Hz** (`dt = 1 / 60` s, fixed across
physics, animation time, and audio mixing) inside
`Session::stepTyped(const TickInput&)`.

```mermaid
flowchart LR
    P1["1. Input & Save Validation"] --> P2["2. Camera Aim & Script Update"]
    P2 --> P3["3. Command Validation & Staging"]
    P3 --> P4["4. Fixed Physics Step & Contacts"]
    P4 --> P5["5. Lazy Sim Animation Eval (Target)"]
    P5 --> P6["6. onLateUpdate (Target)"]
    P6 --> P7["7. Two-Phase Flush (<=16 rounds)"]
    P7 --> P8["8. Particles & Audio Mix"]
    P8 --> P9["9. Frame Output & Scene Control"]
```

### Phase Contract

| Phase | Current Status | Contract |
|---|---|---|
| 1. Input & Save Validation | Implemented | Validate `TickInput` (`move`, `jump`, `look`, `actions`, `loaded` saves) before mutating any state. Input validation failures throw `validation_error` with exact `path` and do not fault the session. |
| 2. Camera Aim & Script Update | Implemented (behavior sort: Target) | Update first-person yaw/pitch from `input.look`, resolve script camera aim, then invoke each entity's behaviors (currently in `(entityId, authored behavior order)`, with deterministic `behaviorId` sort as target): `onStart`, `onSceneEnter`, `onTriggerEnter`/`onTriggerExit`/`onContact`, `onEvent`, due timers, `onFixedUpdate`/`onUpdate`. Outgoing-scene `onDestroy` hooks also run before scene transition teardown. |
| 3. Command Validation & Staging | Implemented (pre-commit physics check: Target) | Validate UI targets, visual constraints, transition targets, and spawn IDs/prefabs/parents before committing non-physics edits. Imperative physics commands (`setPosition`, `setVelocity`, `applyImpulse`) currently stage here and validate inside `SpatialWorld::commandTyped` under lazy rollback (target: validate targets before any tick mutation). Capture a lazy rollback checkpoint only when post-validation mutations can still throw (`transition`, imperative physics commands, or flush `onDestroy`). |
| 4. Fixed Physics Step & Contacts | Implemented | Commit staged non-physics edits and imperative physics commands, run `SpatialWorld::stepTyped(intents)` (Jolt 3D or `World2D`), sync `transform`/`velocity`/`grounded`/`touching` back into entities, classify `enter`/`stay`/`exit` contacts, execute spatial queries, and evaluate `lifetimeTicks` and `collectible` triggers. |
| 5. Animation & Lazy Sim Pose Eval | Implemented (`#8093`, script joint query API: Target) | Render-thread `AnimationSystem::evaluateBatch()` on `WorkerPool` evaluates `3x4` affine joint palettes for GPU skinning (`VSMainSkinned`), and `AnimationSystem::evaluateJointWorld()` supports lazy single-joint evaluation. |
| 6. `onLateUpdate` | Implemented (`#8077`) | Runs `onLateUpdate` hooks after Phase 4 physics and spatial sync so cameras, weapon rigs, and attachments read final frame transforms without 1-frame lag (zero-overhead fast path when unused). |
| 7. Bounded Two-Phase Flush | Implemented (`#8076`) | Resolve all `despawn` roots (explicit, `lifetimeTicks`, `collectible`) across up to 16 rounds per tick. See Entity Lifecycle Rules below. Insert validated `spawn` entities, sort by `id` (target: `SceneRegistry::syncPoolOrder`), and call `SpatialWorld::reconcileTyped`. |
| 8. Particles & Audio | Implemented | Step `ParticlePresentation3D::stepTyped` with the committed `NativeFrame3D` and emitted presentation events. Audio host consumes committed frame events and mixes exact fixed-step samples (800 frames at 48 kHz / 60 Hz) offline or to the lock-free ring buffer. |
| 9. Frame Output & Scene Control | Implemented (post-commit `transition` + `reload`/`quit` + render-only frame: Target) | `Session::stepTyped` currently executes a requested `transition` (`openScene`) before advancing `tick_`, building `schema::NativeFrame` (currently copying full authored entity structs, with a render-only frame shape as a future protocol upgrade), and stepping particles. Hosts (`game-player`, `EditorController`) publish the returned frame via `FrameMailbox::publishTyped` (single-slot atomic swap, never blocking simulation). Target: defer `transition`, `reload`, and `quit` requests until after the tick commits, never re-entrantly inside a script call. |

### Rollback and Snapshot Rules

- **Lazy rollback:** Normal ticks without transitions, imperative physics
  commands, or scripted despawns avoid `JPH::PhysicsSystem::SaveState()` and
  restore only lightweight in-memory fields (`rng`, `cameraYawPitch`, script
  maps) on failure.
- **Authenticated snapshot envelope:** `Session::snapshot()` / `restore()`
  produce and verify a same-session HMAC-authenticated JSON envelope containing
  `build`, `documentDigest`, `assetManifestDigest`, and complete runtime state.
  Restoring a tampered, mismatched, or foreign-session snapshot throws
  `snapshot_error` without mutating the active session.

## 5. Entity Lifecycle Rules

### Creation and Spawning

- Authored scene entities and prefab subtrees expand deterministically via
  `resolvePrefabsTyped` on scene open, preserving authored DFS order in
  `authoredOrderSeed_` for stable rendering tie-breaks while sorting simulation
  storage by `id`.
- Runtime `spawn` commands validate schema, asset references, parent existence,
  and prefab cycles via `validateAndExpandSpawnEntityTyped`, reject reuse of any
  ID in session-scoped `Session::usedIds_` (throwing `command_error`), insert
  at the end of Phase 7, reconcile into physics, and run their first
  `onStart`/`onUpdate` on the next tick.

### Deferred Two-Phase Cascade Destruction

1. **Subtree collection:** `collectCascadeDestroyOrder` gathers every transitive
   `parentId` descendant of each despawn root and orders them strictly
   children-before-parents (descending hierarchy depth, reverse `id` tie-break).
2. **Phase 1 (`onDestroy` with intact hierarchy):** `ScriptWorld` exposes the
   complete entity list before any removal. Every behavior on every doomed
   entity (not already destroyed by an outgoing scene transition) runs
   `onDestroy` in child-before-parent order. Nested `despawn` commands emitted
   inside `onDestroy` enqueue into the next flush round.
3. **Phase 2 (Children before parents):** Entities are erased children before
   parents, their `states_`, `timers_`, and `started_` entries are removed, and
   their IDs remain in session-scoped `Session::usedIds_`.
4. **Round cap:** The flush loop repeats while Phase 1 emits new despawns, up to
   **16 rounds per tick**. Exceeding 16 rounds throws `resource_limit` and rolls
   back the entire tick atomically.

### Rules for C++ Systems Across Script Calls

1. Never mutate `entities_` (or a `SceneRegistry` pool) while a `ScriptWorld`
   view or EnTT iterator is live. Collect emitted commands first, then apply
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
| **Simulation thread** (`game-player` offline or `--server`, `EditorController` playback) | Offline: `Session`, `SceneRegistry` (play mode only), `SpatialWorld`, `ScriptHost`, `ParticlePresentation3D`, `PlayerAudio` (`AudioMixer`). Online (`game-player --server`): `WebSocketClientTransport` and `MultiplayerClient` (`ClientPredictor`, `RemoteInterpolator`, `ClockSync`) declared in reverse destruction order on the simulation `std::jthread`. | Reads `InputState` under mutex, publishes immutable `std::shared_ptr<const schema::NativeFrame>` to `FrameMailbox`, submits `NativeSaveRequest` to `JsonSaveWorker`, and submits mixed PCM to the `AudioDevice` ring buffer. |
| **Dedicated server match thread** (`game-server` / `MatchServer`) | `SessionMatchSimulation` (`Session`, Jolt world, Luau VM, RNG), `ServerReplicator`, `WebSocketServerTransport` poll loop | Drains bounded per-peer NGMP v1 input queues at 60 Hz tick boundaries, emits `SnapshotBaseline` and `SnapshotDelta` packets at 20 Hz with pre-send replaceable coalescing, and disconnects stalled peers without delaying the match loop. |
| **Qt GUI thread** | `GameViewport` (`QQuickRhiItem`), `EditorController` (`QObject`), `EditorMultiplayerHost` (`src/editor/host/`), `Document`, `QLocalServer`, `RenderFonts` preparation | Receives keyboard/pointer input, drives typed `Document` transactions, manages local 2-player/4-player `game-server` and `MultiplayerClient` sessions in `EditorMultiplayerHost` (`QTimer` + `QProcess`), calls `GameViewport::setDocumentTyped`, `setRenderProfile`, and `suspendGraphics`/`resumeGraphics`, and signals QML via Qt signals. Never touches play-mode `SceneRegistry`. |
| **Qt RHI Render thread** | `GameViewportRenderer`, `Scene3D`, `Scene2D`, `Sky3D`, `PostFX3D`, `Effects3D`, `Decals3D`, `RenderProfile`, `DynamicResolutionController`, all `QRhi*` GPU resources | Unconditionally refreshes `framePtr_` from `FrameMailbox::latestTyped()` in `synchronize()` (clearing stale frames on mailbox disconnect, empty replacement, or epoch/scene change), submits transactional `QRhiResourceUpdateBatch` uploads via `ResourceUpdateBatchGuard`, tears down GPU state cleanly in `Scene3D::suspendGpuResources()`, and updates typed `RenderReport`. |
| **Browser WASM worker thread** (`native-game`) | `Bridge` `Context`, `BinaryFrame` (`NGBF`/`NGBI` v1) scratch buffers, `MultiplayerClient`, JS `BinaryFrameBufferPool` | Single-threaded module worker (`__EMSCRIPTEN_PTHREADS__` disallowed). Copies encoded frames into pooled transferable `ArrayBuffer`s (`postMessage(..., [buf])`) returned by the main thread after rendering; drops visual frames when the pool is empty without stalling simulation or side effects. |
| **Mobile host adapters** (`IosPlatformAdapter`, `AndroidPlatformAdapter`) | Fixed 60 Hz step accumulator, touch/gamepad input adapters (`IosInputAdapter`, `AndroidInputAdapter`), single-stream audio interruption state machines (`IosAudioSession`, `AndroidAudioAdapter`), GPU surface hosts (`IosMetalHost`, `AndroidGraphicsHost`) | Clamps frame delta on resume (zero suspended catch-up ticks), cancels active touches/inputs on suspend, invokes multiplayer transport callbacks outside adapter state locks, and rebuilds GPU surfaces explicitly on foreground return. |
| **Audio Device callback thread** (OS realtime thread) | `AudioDevice` miniaudio callback | Lock-free SPSC ring buffer read only. Zero heap allocations, zero locks, zero file or JSON I/O. |
| **Save Worker thread** | `JsonSaveWorker` (`JsonSaveHost.h`) | Mutex + condition variable queue for bounded save/load file I/O (`progress` / `settings` scopes, <= 16 KiB per slot). |
| **WorkerPool** | Stateless parallel jobs (skeletal pose evaluation chunks, offline baking) | Serializes external dispatches (inline and parallel) under `callMutex_`, preserves re-entrant worker indices without deadlock, cleans up partial worker construction cleanly, and never calls into Qt or Luau. |
| **Worker RPC threads** (`game-worker`) | Main thread owns stdin MsgPack framing, processor thread exclusively owns `Dispatcher` | Mutex-guarded request queue plus `std::shared_ptr<std::atomic_bool>` per-request cancellation flags. |

### Portability and Error Discipline

- **Function-local `thread_local` only:** Never declare namespace-scope
  `thread_local` variables (MSVC constructs them on every thread including GPU
  driver threads, causing Windows Debug leak-check failures). Wrap thread-local
  state inside function-local `static thread_local` accessors.
- **No silent failure:** Every error path either returns an explicit status or
  throws structured `Error(code, message, path)` at bounded C++ boundaries.
  Assertions are reserved for programmer invariants, never user documents,
  assets, or script input.
- **Pinned dependencies:** Third-party C/C++ archives (`luau` `0.748`, `jolt`,
  `entt`, and `nlohmann-json`) are pinned with SHA-256 hashes in
  [dependencies.json](../dependencies.json) and verified by
  `native-game-dependency-notices`.

## 7. Scripting and Determinism Contract

### Luau (`0.748`) Backend (`LuauBackend`)

`ScriptHost` (`native/game/src/scripts/ScriptHost.{h,cpp}`) dispatches
`language: "luau"` scripts to `LuauBackend` (`native/game/src/scripts/LuauBackend.{h,cpp}`):

- **VM and desktop CodeGen:** Every platform (desktop, iOS, Emscripten/WASM)
  links upstream `Luau.Common`, `Luau.Ast`, `Luau.Bytecode`, `Luau.Compiler`,
  and `Luau.VM` via `game_luau`. `Luau.CodeGen` is allowlisted strictly to
  desktop `macOS`, `Linux`, and `Windows` on `x86_64` and `ARM64`, controlled by
  `GAME_LUAU_CODEGEN` and runtime `Luau::CodeGen::isSupported()` (capped at
  16 MiB executable memory in 1 MiB blocks).
- **C++ exception unwinding:** `Luau.VM` compiles with `LUA_USE_LONGJMP=0`
  (asserted by `static_assert` in `LuauBackend.cpp`, paired with `-fexceptions`
  in Emscripten WASM) so VM errors unwind cleanly via C++ exceptions and never
  `longjmp` across live C++ RAII frames.
- **Sandbox and per-call isolation:** One hardened base `lua_State` strips
  `io`, `os`, `package`, `require`, `dofile`, `loadfile`, `loadstring`, `debug`,
  `collectgarbage`, `gcinfo`, `getfenv`, `setfenv`, `coroutine`, `newproxy`,
  `print`, `_G`, `buffer`, and `math.randomseed`, installs approved host
  bindings, and locks base globals with `luaL_sandbox`. `math.random` and
  `buffer.*` are excluded from compiler fast-call builtins so `math.random()`
  always routes through the session LCG (`rng = (1664525 * rng + 1013904223) % 2^32`).
  Every call runs in a fresh child thread (`lua_newthread` + `luaL_sandboxthread`)
  with a locked `_ENV` metatable whose `__newindex` raises `SCRIPT_ERROR` on
  undeclared global writes. Yielding (`LUA_YIELD`) is rejected as `SCRIPT_ERROR`.
- **Trusted program cache and memory caps:** Custom `lua_Alloc` enforces a
  16 MiB guest heap cap (`kScriptGuestMemoryBytes`) above measured baseline.
  Compiled bytecode lives in a bounded LRU cache (256 entries, 16 MiB total
  bytes) keyed by `ScriptCacheKey(sourceBytes, language, compilerVersion,
  compileOptions, guestAbi)` rather than caller-supplied `sourceDigest`.
- **Deterministic fuel and watchdog:** `lua_callbacks(L)->interrupt` aggregates
  2,048 safepoints into 1 deterministic interrupt unit (`kScriptInterruptsPerMs
  = 20`, `kDefaultTickInterruptBudget = 4,000`) within
  `ScriptHost::TickBudgetScope`. `steady_clock` remains strictly an outer
  5,000 ms fatal watchdog that marks the session irrecoverable without
  introducing pthreads into browser WASM.
- **Zero-JSON hot path and lossless value ABI:** `LuauBackend.cpp` is JSON-free
  and marshals copy-on-write `ScriptValue` trees directly into Luau tables.
  `ctx.null` provides a read-only sentinel for JSON `null`, `ctx.array(t?)` and
  `ctx.object(t?)` tag empty tables via a weak-keyed registry table to preserve
  `[]` vs `{}`, `ctx.sortedKeys(t)` provides deterministic key ordering, and
  `ctx.world.get(id)` returns a deeply frozen table tree (`lua_setreadonly`,
  1 MiB budget, `nil` on miss).
- **3-way exact parity and provenance:** `Session` and `hello` publish Luau
  compiler, guest ABI (`luau-abi-1`), and execution mode (`interp` vs `codegen`)
  provenance. `native/game/tests/luau-wasm-parity.mjs` verifies exact trace
  parity across the native Luau interpreter, desktop `Luau.CodeGen`, and
  shipping Emscripten WASM interpreter.

### Resource Limits and Legacy JavaScript Rejection

`LuauBackend` enforces bounded resource limits (`native/game/src/scripts/ScriptLimits.h`):

- State budget: `maxStateBytes` (default 64 KiB, max 1 MiB)
- Command budget: `maxCommands` per behavior (default 128), 4,096 per tick
- Timer budget: `maxTimers` (default 32 per behavior, schema max 128, ticks in `[1, 1000000]`)
- Log budget: 64 lines per call, 256 lines per tick, 4 KiB per line
- Save payload limits: 16 KiB, 256 keys, depth 16 (`resource_limit` even if caught via `pcall`)

`native-cpp-1` executes Luau `0.748` exclusively. Legacy v4/v5 documents whose
script `language` is omitted or `"js"` still decode cleanly as `"js"` so their
original script source bytes remain intact in `Document`, and `ScriptHost`
rejects admission or execution explicitly with `SCRIPT_ERROR` instructing the
author to migrate the script to Luau and set `language: "luau"`. All native
producers emit explicit `language: "luau"`. Guest exceptions discard only the
failing call thread, while runtime limit, OOM, or cancellation faults reset the
VM backend.
