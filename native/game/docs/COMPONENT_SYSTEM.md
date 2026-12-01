# Native Game Component System Specification

This specification defines the target component metadata model, typed document
migration, and play-mode Entity Component System (ECS) for the native C++ game
engine under `native/game/`.

Related specifications:

- [Architecture Specification](ARCHITECTURE.md)
- [Rendering and Animation Design](RENDERING_DESIGN.md)
- [Quality, Testing, and Verification](QUALITY_AND_TESTING.md)
- [Native Game Contributor Rules](../AGENTS.md)

## 1. Motivation, Authority Split, and Sequencing

Today the engine stores runtime entities as monolithic optional-field structs
inside `std::vector<RuntimeEntity>` (`native/game/src/core/Session.h`), while
`Document` (`native/game/src/document/Document.cpp`) remains JSON-authoritative
and re-serializes all saved undo states on every commit:

- `schema::NativeGameEntity` (`native/game/generated/NativeGameTypes.h`) holds
  all authored identity, hierarchy, prefab, transform, physics, gameplay, and
  presentation fields inline (`body`, `collider`, `character`, `gameplay`,
  `visual`, `camera3d`, `animator3d`, `light3d`, `decal3d`, `particles`).
- `schema::NativeGame2dEntity` duplicates identity, hierarchy, prefab,
  gameplay, props, asset references, and behaviors alongside 2D-only slots
  (`body2d`, `collider2d`, `sprite`, `animator`, `tilemap`, `camera2d`,
  `light2d`).
- `RuntimeEntity3D` and `RuntimeEntity2D` (`native/game/src/core/RuntimeTypes.h`)
  wrap the authored struct with runtime fields (`spawnTick`, `runtimeAge`,
  `velocity`, `grounded`, `touching`, `visualOverride`, `animation`), while
  script state, timers, and start flags live in separate
  `std::map<std::string, ...>` tables on `Session`.
- Adding a component requires manual edits across `Document.cpp`,
  `Session.cpp`, `EditorController.cpp`, `Scene3D.cpp` or `Scene2D.cpp`, and
  codecs, while `EditorController::selectedFields()` skips variants, arrays,
  and maps.

### Single Source of Truth by Mode

To avoid duplicating authoring state or validation logic:

1. **Edit mode (`Document` is the sole authority):** There is **no** edit-mode
   `SceneRegistry`. `Document` migrates to a typed `schema::NativeGameDocument`
   store with one typed validator shared by ingress admission, runtime spawn,
   and editor attachment checks (always validating the expanded scene so prefab
   descendants cannot violate ancestor rules). `EditorController` inspects and
   edits typed `NativeGameEntity` / `NativeGame2dEntity` structs (including
   prefab templates in `doc.prefabs`) through the generated component
   descriptor table.
2. **Play mode (`SceneRegistry` is simulation-only):** `SceneRegistry` (EnTT)
   exists only inside `Session` on the simulation thread. The Qt GUI thread
   never touches `SceneRegistry`. Paused editor inspection reads the latest
   immutable `schema::NativeFrame` published through `FrameMailbox`.

### Execution Priority (Measured Bottleneck First)

Per benchmark data, the per-call JSON script bridge (~250 µs/script) dominates
current frame time. Implementation proceeds in value-first order:

1. **Luau (`0.748`) backend, copy-on-write `ScriptValue` state, and deterministic
   script budgets (Implemented):** `ScriptHost` dispatches `language: "luau"` to
   `LuauBackend` (with allowlisted desktop `Luau.CodeGen`, zero hot-path JSON
   parsing via `ScriptValue`, and `lua_callbacks->interrupt` fuel) while keeping
   `QuickJsBackend`'s direct `JSValue` bridge (`#8092`) for legacy v4/v5 `"js"`
   documents until M6 retirement.
2. **Typed `Document` and unified validator:** Replace JSON-authoritative
   `Document` internals, cache undo entry byte sizes (moving to operation-level
   inverses), and unify `validateDocument` / `validateSpawnEntity` / editor
   `canAttach` into one typed validator.
3. **Generated component descriptors, `VariantMeta`, and named `omittedFields_`
   bits:** Emit `NativeGameComponents.h` and `VariantMeta` over the existing
   typed entity structs so the Qt Editor gains Add/Remove/Inspect component
   cards and compile-time typelist completeness immediately.
4. **Fast lookup and Play-Mode EnTT `SceneRegistry`:** Add an `id -> index`
   lookup map first, then adopt play-mode EnTT `SceneRegistry` once benchmarks
   confirm entity-scan overhead dominates at scale.

## 2. Generated Component Metadata and Reflection

Rather than hand-writing C++ `.field(...)` registration macros, the existing
Zod v4 generator (`packages/protocol/scripts/zod-cpp-portable-emitter.ts` and
`packages/protocol/scripts/generate-native-game-cpp.ts`) emits component,
variant, and bit-index metadata from `packages/protocol/src/native-game*.ts`
combined with a small C++ runtime-component manifest (since runtime-only
components have no Zod schema).

```mermaid
flowchart LR
    Zod["packages/protocol/src/native-game*.ts (Zod v4)"] --> IR["zod-cpp-ir.ts"]
    IR --> Types["NativeGameTypes.h (PODs, named omitted-bit constants)"]
    IR --> Reflect["NativeGameReflection.h (StructMeta, VariantMeta, FieldMeta)"]
    IR --> Comp["NativeGameComponents.h (Authored ComponentDescriptor + typelist)"]
    IR --> Codec["NativeGameJsonCodec.h + NativeGameTypes.cpp (Boundary JSON)"]
    Comp --> Editor["EditorController & QML Inspector (typed Document)"]
    Comp --> Reg["Play-Mode SceneRegistry & ComponentRegistry (game_scene)"]
    Reflect --> Editor
    Comp --> Guard["Compile-time typelist + CTest feature guard (#8082 / #8095)"]
```

### Reflection Extensions

1. **`VariantMeta` (multi-value discriminators and `OpaqueJson` policy):**
   Today `NativeGameReflection.h` emits `StructMeta` and `EnumMeta` only, so
   `findStructMeta()` returns `std::nullopt` for variant components
   (`NativeGameCollider`, `NativeGameVisual`, `NativeGameLight3D`). Real
   variants are not all 1-to-1 discriminated unions: `NativeGameColliderOption0`
   uses an enum `shape` covering three values (`"box"`, `"sphere"`,
   `"capsule"`), while `NativeGameColliderOption1` matches literal `"mesh"`.
   Every generated variant also includes an `OpaqueJson` fallback alternative
   used only by permissive decoding.

   ```cpp
   struct VariantOptionMeta {
     std::string_view structName;                          // Concrete StructMeta key
     std::span<const std::string_view> discriminatorValues; // e.g. {"box","sphere","capsule"}
   };

   struct VariantMeta {
     std::string_view name;               // e.g. "NativeGameCollider"
     std::string_view discriminatorField; // e.g. "shape" or "kind"
     std::span<const VariantOptionMeta> options;
   };

   inline constexpr std::optional<VariantMeta> findVariantMeta(std::string_view name);
   ```

   Strict admission validation rejects any `OpaqueJson` variant fallback at
   ingress so no live `Document` or `SceneRegistry` entity ever holds an
   `OpaqueJson` variant alternative. `emplaceDefault` writes the literal
   discriminator field (`kind` or `shape`) explicitly.
2. **Named `omittedFields_` bit constants:**
   Every generated struct tracks omitted non-optional fields via its own
   `omittedFields_` bitset, and existing code indexes it with fragile integer
   literals (`test(13)`, `reset(3)`). Codegen emits named `constexpr` bit
   constants per struct (for example, `NativeGameEntity::kOmitted_transform`)
   and adds `std::int16_t omittedBitIndex` to `FieldMeta` (`-1` when not
   tracked). Authored structs in `Document` retain their per-struct bitsets,
   while the play-mode `SceneRegistry` drops omission tracking and defines
   `world.get` and `NativeFrame` output fields explicitly.

### Generated `NativeGameComponents.h`

Authored component descriptors are generated directly from `nativeGameEntity`
and `nativeGame2dEntity` in Zod. Runtime-only play-mode components are declared
in C++ (`src/scene/RuntimeComponents.h`) and combined into a compile-time
typelist so missing a handler fails compilation rather than waiting for a test
run.

```cpp
namespace nodetool::game::schema::components {

enum class AuthoredComponentId : std::uint16_t {
  Transform3D = 0,
  Body3D,
  Collider3D,
  Character3D,
  Visual3D,
  Camera3D,
  Animator3D,
  Light3D,
  Decal3D,
  Particles3D,
  Transform2D,
  Body2D,
  Collider2D,
  Sprite2D,
  Animator2D,
  Tilemap2D,
  Camera2D,
  Light2D,
  Gameplay,
  Props,
  AssetRefs,
  Behaviors,
  PrefabInstance,
  Count
};

enum class ComponentFlags : std::uint32_t {
  None                = 0,
  Serialized          = 1u << 0,
  Inspectable         = 1u << 1, // Generic reflected StructMeta or VariantMeta form
  CustomWidget        = 1u << 2, // Array/map/nested-collection editor widget
  Removable           = 1u << 3,
  Required            = 1u << 4,
  ScriptReadable      = 1u << 5, // For future granular world.getComponent()
  ScriptWritable      = 1u << 6, // For future typed setComponent commands
  Dim3D               = 1u << 7,
  Dim2D               = 1u << 8,
  PhysicsOwned        = 1u << 9,
  RequiresEnvironment = 1u << 10, // Valid only when scene.environment is present
  RequiresEditorInput = 1u << 11, // Needs asset/entity picker input before commit
};

enum class ReflectionTarget : std::uint8_t { None, Struct, Variant };

struct ComponentDescriptor {
  AuthoredComponentId id;
  std::string_view key;             // JSON key on entity, e.g. "body", "light3d"
  std::string_view displayName;     // Editor label, e.g. "Light 3D"
  ReflectionTarget reflectionKind;  // Struct -> findStructMeta, Variant -> findVariantMeta
  std::string_view reflectionName;  // Lookup key in NativeGameReflection.h
  std::string_view defaultVariant;  // Non-empty for Variant components, e.g. "primitive"
  std::uint32_t flags;
};

inline constexpr std::span<const ComponentDescriptor> allAuthoredComponents();
inline constexpr const ComponentDescriptor *findAuthoredComponentByKey(std::string_view key);

} // namespace nodetool::game::schema::components
```

### Explicit Component Creation Defaults

Raw C++ struct defaults do not produce valid instances for every component.
Each addable component defines a validated factory in the component manifest:

- **`Collider3D` (`box` default):** `NativeGameColliderOption0` with
  `shape = box`, `halfExtents = {0.5, 0.5, 0.5}`.
- **`Visual3D` (`primitive` default):** `NativeGameVisualPrimitive` with
  `kind = "primitive"`, `shape = box` (no asset required).
- **`Light3D` (`point` default):** `NativeGameLight3DPoint` with explicit
  manifest defaults (`kind = "point"`, `color = "#ffffff"`, `intensity = 1.0`,
  `range = 10.0`).
- **Components carrying `RequiresEditorInput`:**
  - `Visual3D` (`model` option): requires a valid `model` asset ID.
  - `Decal3D`: requires a valid `image` asset ID, a `receiverId` referencing an
    entity with a `model` visual, and explicit `size`.
  - `Animator3D`: requires a `model` `Visual3D` on the same entity and a valid
    `initialClip` from that model.
  - `Sprite2D` and `Tilemap2D`: require a valid `image` asset ID.

## 3. Component Taxonomy and Validation Rules

### Shared Authored Components (2D and 3D)

| Component | Authored Field | Backing Schema Type | Flags |
|---|---|---|---|
| `Gameplay` | `gameplay` | `schema::NativeGameGameplay` (`health`, `scoreValue`, `collectible`, `lifetimeTicks`) | `Serialized \| Inspectable \| Removable \| ScriptReadable \| ScriptWritable` |
| `Props` | `props` | `std::map<std::string, schema::OpaqueJson>` | `Serialized \| CustomWidget \| ScriptReadable` |
| `AssetRefs` | `assetIds` | `std::vector<std::string>` | `Serialized \| CustomWidget` |
| `Behaviors` | `behaviors` | `std::vector<schema::NativeGameBehavior>` | `Serialized \| CustomWidget` |
| `PrefabInstance` | `prefabId`, `prefabOverrides` | `std::string` + `std::vector<NativeGamePrefabOverride>` / `2d` | `Serialized \| CustomWidget` (edit mode only) |

### 3D Authored Components

| Component | Authored Field | Backing Schema Type | Reflection Kind | Flags |
|---|---|---|---|---|
| `Transform3D` | `transform` | `schema::NativeGameTransform` | Struct | `Serialized \| Inspectable \| Required \| ScriptReadable \| ScriptWritable \| Dim3D` |
| `Body3D` | `body` | `schema::NativeGameBody` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| ScriptWritable \| Dim3D` |
| `Collider3D` | `collider` | `schema::NativeGameCollider` | Variant (`box`/`sphere`/`capsule`, `mesh`) | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| Dim3D` |
| `Character3D` | `character` | `schema::NativeGameCharacter` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| ScriptWritable \| Dim3D` |
| `Visual3D` | `visual` | `schema::NativeGameVisual` | Variant (`primitive`, `model`) | `Serialized \| Inspectable \| Removable \| ScriptReadable \| Dim3D` |
| `Camera3D` | `camera3d` | `schema::NativeGameCamera3D` | Struct | `Serialized \| Inspectable \| Removable \| ScriptReadable \| Dim3D` |
| `Animator3D` | `animator3d` | `schema::NativeGameAnimator3D` | Struct | `Serialized \| Inspectable \| Removable \| RequiresEnvironment \| RequiresEditorInput \| ScriptReadable \| Dim3D` |
| `Light3D` | `light3d` | `schema::NativeGameLight3D` | Variant (`directional`, `point`) | `Serialized \| Inspectable \| Removable \| RequiresEnvironment \| Dim3D` |
| `Decal3D` | `decal3d` | `schema::NativeGameDecal3D` | Struct | `Serialized \| Inspectable \| Removable \| RequiresEnvironment \| RequiresEditorInput \| Dim3D` |
| `Particles3D` | `particles` | `schema::NativeGameParticles` | Struct (`emitters`: `CustomWidget`) | `Serialized \| CustomWidget \| Removable \| RequiresEnvironment \| Dim3D` |

### 2D Authored Components

| Component | Authored Field | Backing Schema Type | Reflection Kind | Flags |
|---|---|---|---|---|
| `Transform2D` | `transform` | `schema::NativeGame2dTransform` | Struct | `Serialized \| Inspectable \| Required \| ScriptReadable \| ScriptWritable \| Dim2D` |
| `Body2D` | `body2d` | `schema::NativeGame2dEntityBody2d` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| ScriptWritable \| Dim2D` |
| `Collider2D` | `collider2d` | `schema::NativeGame2dEntityCollider2d` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| Dim2D` |
| `Sprite2D` | `sprite` | `schema::NativeGame2dEntitySprite` | Struct | `Serialized \| Inspectable \| Removable \| RequiresEditorInput \| ScriptReadable \| Dim2D` |
| `Animator2D` | `animator` | `schema::NativeGame2dEntityAnimator` | Struct (`clips`: `CustomWidget`) | `Serialized \| CustomWidget \| Removable \| ScriptReadable \| Dim2D` |
| `Tilemap2D` | `tilemap` | `schema::NativeGame2dEntityTilemap` | Struct (`tiles`: `CustomWidget`) | `Serialized \| CustomWidget \| Removable \| PhysicsOwned \| RequiresEditorInput \| Dim2D` |
| `Camera2D` | `camera2d` | `schema::NativeGame2dEntityCamera2d` | Struct | `Serialized \| Inspectable \| Removable \| ScriptReadable \| Dim2D` |
| `Light2D` | `light2d` | `schema::NativeGame2dEntityLight2d` | Struct | `Serialized \| Inspectable \| Removable \| Dim2D` |

### Runtime-Only Play-Mode Components (C++-Defined)

These components exist only inside play-mode `SceneRegistry` (not generated
from Zod). Only mutable runtime state participates in rollback checkpoints and
`SessionSnapshot`. Immutable authored data (`Behaviors`, `Props`, `AssetRefs`,
mesh vertices, particle emitters) stays shared via an immutable pointer or
document index rather than being deep-copied per checkpoint.

| Component Type | Scope | Mutated By | Contents |
|---|---|---|---|
| `IdentityComponent` | 2D / 3D | Spawn only | `std::string id`, `std::string name` |
| `HierarchyComponent` | 2D / 3D | Spawn / Flush | `entt::entity parent`, `std::vector<entt::entity> children`, `std::uint32_t depth` |
| `AuthoredOrderComponent` | 2D / 3D | Scene open | `std::size_t order` (DFS tie-break) |
| `BehaviorRuntimeComponent` | 2D / 3D | Tick scripts | Per-entity copy-on-write `ScriptValue` (`ScriptValuePtr`) state, `timers`, and `started` flags keyed by `behaviorId` (O(1) checkpoint sharing, zero hot-path JSON) |
| `LifecycleMetaComponent` | 2D / 3D | Tick step | `std::uint64_t spawnTick`, `std::uint64_t runtimeAge` |
| `PendingDestroyTag` | 2D / 3D | `despawn` | Empty tag excluding doomed entities from physics, contacts, queries, and frames |
| `WorldTransform3D` / `2D` | 3D / 2D | Hierarchy pass | Resolved world-space transform |
| `PhysicsState3D` | 3D | Physics step | `std::optional<Vec3> velocity`, `std::optional<bool> grounded` (`PhysicsWorld` remains the single owner of Jolt `BodyID`s) |
| `VisualOverride3D` | 3D | `setVisual` | `schema::NativeGame3dVisualOverride` (`rotation` override only) |
| `PhysicsState2D` | 2D | Physics step | `std::optional<NativeGame2dVector> velocity`, `std::optional<NativeFrameEntity2DTouching> touching` |
| `VisualOverride2D` | 2D | `setVisual` | `schema::NativeGame2dVisualOverride` |
| `ActiveClip2D` | 2D | `playAnimation` | `std::string clip`, `std::uint64_t animationTick` |

Note on 3D skeletal animation: skeletal poses are a pure function of
`(asset, clip, time)`. See [Rendering and Animation Design §3](RENDERING_DESIGN.md#3-skeletal-animation-architecture-active-8093)
for why poses evaluate on the render thread for GPU skinning and lazily on the
simulation thread only when a script queries a joint (no `ActivePose3D` stored
in `SceneRegistry` snapshots or clones).

### Unified Attachment and Document Validation Rules

One typed validator inside `game_document` validates document admission,
runtime spawn, and editor `canAttach(doc, sceneId, entityId, componentId)` on
the **expanded** scene, enforcing every rule in `Document.cpp`:

1. **Dimension match:** `Dim3D` components reject 2D documents and `Dim2D`
   components reject 3D documents.
2. **Environment gates (`RequiresEnvironment`):** `light3d`, `particles`,
   `decal3d`, `animator3d`, and environment-only material or shadow fields are
   rejected unless `scene.environment` is present.
3. **Asset and target references:** `model` visuals require a `model` asset,
   `sprite` / `tilemap` / `decal3d` require an `image` asset, `decal3d`
   requires a `receiverId` targeting a `model` visual, and `animator3d`
   requires a `model` visual on the same entity with a valid `initialClip`.
4. **Mutual exclusion and required components:** `Body3D` and `Character3D`
   cannot coexist on the same entity. `Required` components (`Transform3D` /
   `Transform2D`) cannot be removed.
5. **Bidirectional hierarchy and physics bounds:**
   - **3D:** Rejects `PhysicsOwned` components when any ancestor has a
     non-identity transform, a `PhysicsOwned` component, or a `Visual3D` with
     `cameraRelative == true`. Also rejects non-identity `Transform3D::scale`,
     physics coordinates exceeding `1e6`, `mesh` colliders on `Character3D` or
     non-static `Body3D`, and ancestor edits that break those invariants for
     `PhysicsOwned` descendants.
   - **2D:** Rejects `Body2D`, `Collider2D`, `Tilemap2D`, and `Camera2D` when
     any ancestor (or the entity itself) is rotated or scaled. Also rejects 2D
     physics components under moving (`kinematic` or non-zero velocity)
     ancestors, and rejects ancestor edits that violate those rules for
     existing descendants.

## 4. Play-Mode Storage: EnTT and `SceneRegistry`

### Third-Party Dependency and `-fno-rtti` Isolation

- **Library:** Header-only [EnTT](https://github.com/skypjack/entt) (MIT
  license, C++20 compatible), pinned with an exact release tag and SHA-256 hash
  in [dependencies.json](../dependencies.json) and verified by CTest
  `native-game-dependency-notices`. Verify exact EnTT storage-clone and
  pool-alignment method signatures against the pinned release before Wave 0.
- **Jolt `-fno-rtti` isolation:** `src/physics/World.cpp` compiles with
  `-fno-rtti` (`/GR-` on MSVC) to match Jolt, while `src/physics/WorldRtti.cpp`
  holds RTTI-bearing destructors and adapters. Because EnTT sparse-set storages
  (`entt::basic_storage<T>`) declare virtual methods, `entt::registry` and
  `SceneRegistry.h` must **never** be included inside `-fno-rtti` translation
  units (doing so emits COMDAT vtables with null `typeinfo` pointers and
  triggers UBSan `vptr` failures under `GAME_SANITIZERS=ON`). Extract flat,
  non-virtual POD/span DTOs from `SceneRegistry` in an RTTI adapter and pass
  those spans into `World.cpp`.
- **No Qt or JSON dependency:** `SceneRegistry` lives in `game_scene` (see
  canonical CMake target table in
  [Architecture Specification §2](ARCHITECTURE.md#target-cmake-library-separation))
  and depends only on C++20 STL, `game_types`, and EnTT.

### `SceneRegistry` Contract and Ownership

`SceneRegistry` (`native/game/src/scene/SceneRegistry.{h,cpp}`) owns the live
play-mode entities for the active scene inside `Session`:

```cpp
namespace nodetool::game {

enum class SceneDimension : std::uint8_t { Dim3D, Dim2D };

class SceneRegistry {
public:
  explicit SceneRegistry(SceneDimension dimension);

  SceneDimension dimension() const noexcept;
  entt::registry &raw() noexcept;
  const entt::registry &raw() const noexcept;

  entt::entity createEntity(std::string id, std::string name = "Entity");
  entt::entity findById(std::string_view id) const noexcept;
  std::string_view idOf(entt::entity entity) const noexcept;
  bool isAlive(entt::entity entity) const noexcept;
  bool isValid(entt::entity entity) const noexcept; // alive && !PendingDestroyTag

  void setParent(entt::entity child, entt::entity parent);
  void detachParent(entt::entity child);
  entt::entity parentOf(entt::entity entity) const noexcept;
  std::span<const entt::entity> childrenOf(entt::entity entity) const noexcept;

  void markPendingDestroy(entt::entity root);
  bool hasPendingDestroys() const noexcept;

  void syncPoolOrder();
  SceneRegistry cloneMutable() const;
};

} // namespace nodetool::game
```

Key ownership invariants:

1. **Session-scoped `usedIds_` stays on `Session`:** `openScene` never clears
   `usedIds_` across scene transitions (`A -> B -> A`), and runtime spawn
   collisions throw `Error("command_error", ...)` before inserting into
   `SceneRegistry`. `SceneRegistry` enforces only live within-scene ID
   uniqueness in its `id -> entt::entity` index. Long-running sessions will
   adopt a bounded or generation-scoped spawn-ID policy tracked alongside
   `Session`.
2. **Thread affinity:** Owned exclusively by the simulation thread inside
   `Session`. Never shared with the Qt GUI thread or render thread.
3. **Deterministic pool construction order:** At `SceneRegistry` construction,
   initialize component storages in a fixed order (identity, hierarchy,
   transforms, physics, scripts, presentation) so `registry.destroy(entity)`
   detaches components in deterministic reverse order without extra
   `teardownOrder` machinery.

## 5. Entity Lifecycle and C++ Safety Rules

`SceneRegistry` implements the lifecycle contract in
[Architecture Specification §5](ARCHITECTURE.md#5-entity-lifecycle-rules):

1. **Scene open and runtime spawn:** `resolvePrefabsToRegistry(document,
   sceneId)` expands scene entities and prefab templates into a fresh
   `SceneRegistry` (clearing `prefabId`/`prefabOverrides` and namespacing child
   IDs identically to `resolvePrefabsTyped`) and records DFS order in
   `AuthoredOrderComponent`. Runtime `spawn` validates through the unified
   typed validator, checks `Session::usedIds_` (throwing `command_error` on
   reuse), inserts at the end of Phase 7, reconciles physics, and runs
   `onStart`/`onUpdate` on the next tick.
2. **Two-phase 16-round cascade destruction:**
   - `markPendingDestroy(root)` walks `HierarchyComponent` iteratively, tags
     the subtree with `PendingDestroyTag`, deactivates physics broadphase
     proxies, and stops entity-bound voices. `isValid(entity)` immediately
     returns `false` while components stay readable.
   - **Phase 1 (`onDestroy` with intact hierarchy):** Run `onDestroy` hooks in
     child-before-parent order (descending `depth`, reverse `id` tie-break),
     tracking `destroyedThisTick` to prevent duplicate `onDestroy` calls.
   - **Phase 2 (children before parents):** Unlink parent/child links, remove
     live ID index entries (leaving `Session::usedIds_` intact), and call
     `registry.destroy(entity)`.
   - Repeat up to **16 rounds per tick**. Exceeding 16 rounds throws
     `resource_limit` and rolls back the tick atomically.
3. **Non-negotiable C++ rules across script calls (Luau and legacy QuickJS):**
   - Never invoke `ScriptHost::invokeTyped` while iterating a raw `entt::view`.
     Materialize a `std::vector<entt::entity>` snapshot first.
   - Never hold component pointers or references across `ScriptHost::invokeTyped`
     or structural edits (EnTT swap-and-pop removal and pool sorting invalidate
     references). Re-fetch via `registry.try_get<T>(entity)`.
   - Never allow a Lua `longjmp` across live C++ RAII frames
     (`LUA_USE_LONGJMP=0` is enforced on `Luau.VM`).
   - Exclude `PendingDestroyTag` in all physics, contact, spatial query, and
     frame-extraction views.
   - Never order or hash simulation results by raw `entt::entity` handle value.

## 6. Determinism, Rollback, and Wire Compatibility

### Deterministic Iteration Order

EnTT uses swap-and-pop on removal, which permutes dense storage order. To keep
iteration deterministic without sorting every pool by string comparison on
every churn tick:

1. When any entity spawns or is destroyed in Phase 7, sort **only** the
   `IdentityComponent` pool by `id` (or maintain one `id`-sorted
   `std::vector<entt::entity>`).
2. Align any dirty component pools to the `IdentityComponent` storage order
   (`registry.sort<Pool, IdentityComponent>()` or `sort_as`, verified against
   the pinned EnTT release), which runs in linear/near-linear index order
   without repeated string comparisons.

### Rollback Checkpoints and Play-Mode Cloning

- **Cheap rollback:** Full checkpoints currently trigger on any tick whose
  despawn cascade includes a behavior, a parented spawn, or the active camera.
  Cloning all authored data (`props` maps, `behaviors` vectors, mesh vertices)
  on those ticks would consume a large fraction of a 16.67 ms 60 Hz budget.
  Instead:
  - Keep immutable authored blobs out of mutable ECS pools (store a shared
    `const` reference or document entity index) so `cloneMutable()` copies only
    small mutable runtime pools (transforms, gameplay, behavior runtime state,
    overrides, hierarchy).
  - Copy EnTT entity storage including its free list (using the pinned EnTT
    release's entity-storage copy API rather than `create(hint)` loops) so
    subsequent entity allocations match exactly after restore.
  - Pair with typed binary `PhysicsSnapshot` (Jolt `StateRecorder` bytes plus a
    typed ID map) and typed `ParticleSnapshot3D` rather than JSON text
    round-trips (`#8075` follow-up).
  - Evaluate a structural-edit journal for tick rollback if mutable-pool clones
    still exceed 1 ms on 10,000-entity churn benchmarks.
- **Compatibility contracts:**
  - Disk documents stay `engine: "native-cpp-1"` (`schemaVersion: 4` for 3D,
    `schemaVersion: 5` for 2D).
  - `ctx.world.get(id)` (and legacy JS `input.world.get(id)`) continues
    returning the full deeply frozen entity view (including non-`ScriptReadable`
    fields like `light3d`).
  - `NativeFrame` remains compatible with existing `Scene3D`, `Scene2D`,
    browser WASM, and `game-worker` clients. Future protocol work will add a
    render-only frame entity shape so ticks stop copying behaviors, props,
    prefab overrides, mesh-collider vertices, and particle emitters into every
    frame.
  - `Session::snapshot()` / `restore()` remain same-session HMAC-authenticated
    (bound to build and session identity, not a cross-version wire format).

## 7. Editor, Scripting, and Coverage Integration

### Qt Editor (`EditorController` and `Editor.qml`)

Because `Document` stays the single edit-mode authority, `EditorController`
operates directly on typed `schema::NativeGameEntity` / `NativeGame2dEntity`
(for both scene entities and prefab templates) using `NativeGameComponents.h`
and `NativeGameReflection.h`:

1. **`selectedComponents()`:** Returns attached `Inspectable` and
   `CustomWidget` components grouped by `ComponentDescriptor` (`key`,
   `displayName`, `removable`, active variant discriminator when
   `reflectionKind == Variant`, and typed fields from `StructMeta` /
   `VariantMeta`).
2. **`addableComponents()`:** Queries the unified typed `Document` validator
   on the expanded scene, hiding wrong-dimension components, mutually exclusive
   components, and components forbidden by `scene.environment` or hierarchy
   rules.
3. **Atomic transactions:**
   - `addComponent(componentKey, variantOption = {}, initParams = {})`: builds
     a valid default instance from the manifest factory (or editor picker
     parameters for `RequiresEditorInput` components) and commits a typed
     `Document` transaction.
   - `removeComponent(componentKey)`: rejects `Required` components and commits
     a typed `Document` transaction.
   - `editComponentField(componentKey, fieldPath, value)`: validates against
     `StructMeta` / `VariantMeta` and updates the typed field directly (using
     named `omittedFields_` bit constants rather than positional indices).

### Direct Script Bridge (Luau and Legacy QuickJS)

`Session` supplies a flat read-only `ScriptWorld` view and copy-on-write
`ScriptValue` state/props/events to `ScriptHost` (`LuauBackend` for
`language: "luau"` and legacy `QuickJsBackend` during coexistence) so
`game_scripts` never depends on `game_scene`. `ctx.world.get(id)` returns a
deeply frozen table tree (`lua_setreadonly`) without touching JSON, while future
granular `world.getComponent(id, key)` and typed component write commands check
`ComponentFlags::ScriptReadable` / `ScriptWritable`.

### Compile-Time and Runtime Coverage Guards (`#8082` / `#8095`)

1. **Compile-time completeness:** Generated typelists (`AuthoredComponentList`)
   drive `std::tuple` / `static_assert` dispatch tables in `ComponentRegistry`,
   `EditorController`, and `ComponentJsonCodec`, turning any unhandled new
   component into an immediate compiler error.
2. **Runtime `TestProject` guard (`native-game-feature-coverage`):** Iterates
   `allAuthoredComponents()` and verifies every component has a valid
   `StructMeta` or `VariantMeta` (covering every option struct), a manifest
   factory, a `Document` transaction round-trip test, and a runtime cascade
   teardown test under ASan/UBSan.

## 8. Migration Roadmap

All CMake target dependencies follow the single canonical table in
[Architecture Specification §2](ARCHITECTURE.md#target-cmake-library-separation).
Each wave keeps headless CTest and benchmark replay green and follows the
bounded parallel build protocol in
[Quality, Testing, and Verification §4](QUALITY_AND_TESTING.md#4-parallel-agent-build-and-worktree-protocol).

| Wave | Scope and File Ownership | Exit Gate |
|---|---|---|
| **Wave 0: Hot Path & Typed Document** | Land `#8092` (direct `JSValue` bridge + deterministic op-count script budget). Migrate `Document` to typed storage with one unified validator (admission + spawn + `canAttach`), cached undo byte sizes, and operation-level inverses. Split `game_types` (zero JSON) from `game_boundary_json` (`PRIVATE nlohmann_json`). | `queries` benchmark meets target, `check-no-internal-json.mjs`, and full headless CTest green. |
| **Wave 1: Generated Component Metadata & Editor (2 parallel agents)** | **Agent A (Codegen):** Emit `VariantMeta`, named `omittedFields_` bit constants, `FieldMeta::omittedBitIndex`, and `NativeGameComponents.h` (`AuthoredComponentList` typelist) from `zod-cpp-portable-emitter.ts`. **Agent B (Editor + Guard):** Wire `selectedComponents()`, `addableComponents()`, `addComponent()`, `removeComponent()`, and `editComponentField()` into `EditorController` + `Editor.qml` over typed `Document`, plus `native-game-feature-coverage`. | `check:native-game-cpp`, `native-game-editor`, `native-game-editor-gestures`, and `native-game-feature-coverage` green. |
| **Wave 2: Play-Mode EnTT Foundation (gated on benchmarks)** | Pin EnTT in `dependencies.json` + `cmake/Dependencies.cmake` + notice test. Add `game_scene` (`SceneRegistry`, `ComponentRegistry`, RTTI physics DTO adapter in `WorldRtti.cpp`). Replace JSON `PhysicsSnapshot` / `ParticleSnapshot3D` with binary/typed snapshots. | `native-game-dependency-notices`, `SceneRegistryTest`, and ASan/UBSan tests green. |
| **Wave 3: `Session` Play-Mode Cutover** | Switch `Session` runtime storage to `SceneRegistry` (separating immutable authored data from mutable pools, keeping `usedIds_` on `Session`, aligning pools to sorted `IdentityComponent`, exact entity-storage + free-list clone). | Full CTest headless suite, `benchmark-suite.mjs --enforce` (`replayVerified: true`), and `SessionCheckpointPerfTest` green. |
| **Wave 4: Cleanup & Render-Only Frame** | Retire legacy `RuntimeEntity3D` / `RuntimeEntity2D` / `std::vector<RuntimeEntity>` adapters, tighten remaining private JSON linkage (`game_assets`, `game_scripts`, `game_render`), shrink `check-no-internal-json.mjs` allowlist, and evaluate a render-only `NativeFrame` entity projection. | `node scripts/check-native-game.mjs` and `npm run check:agents-docs` green. |
