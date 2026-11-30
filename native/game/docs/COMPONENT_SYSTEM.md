# Native Game Component System Specification

This specification defines the target Entity Component System (ECS) and
code-generated `ComponentRegistry` for the native C++ game engine under
`native/game/`.

Related specifications:

- [Architecture Specification](ARCHITECTURE.md)
- [Rendering and Animation Design](RENDERING_DESIGN.md)
- [Quality, Testing, and Verification](QUALITY_AND_TESTING.md)
- [Native Game Contributor Rules](../AGENTS.md)

## 1. Motivation and Current Limits

Today the engine stores entities as monolithic optional-field structs inside a
`std::vector<RuntimeEntity>` (`native/game/src/core/Session.h`):

- `schema::NativeGameEntity` (`native/game/generated/NativeGameTypes.h`) holds
  all authored identity, hierarchy, prefab, transform, physics, gameplay, and
  presentation fields inline, including `std::optional` slots for `body`,
  `collider`, `character`, `gameplay`, `visual`, `camera3d`, `animator3d`,
  `light3d`, `decal3d`, and `particles`.
- `schema::NativeGame2dEntity` duplicates identity, hierarchy, prefab,
  gameplay, props, asset references, and behaviors alongside 2D-only slots
  (`body2d`, `collider2d`, `sprite`, `animator`, `tilemap`, `camera2d`,
  `light2d`).
- `RuntimeEntity3D` and `RuntimeEntity2D` (`native/game/src/core/RuntimeTypes.h`)
  wrap the authored struct with runtime fields (`spawnTick`, `runtimeAge`,
  `velocity`, `grounded`, `touching`, `visualOverride`, `animation`), while
  script state, timers, and start flags live in three separate
  `std::map<std::string, ...>` tables on `Session`.

This layout creates five recurring problems:

1. **Linear full-entity scans:** Physics sync, render extraction, particle
   updates, and light culling iterate every entity and check `.has_value()` on
   cold optional fields instead of iterating dense arrays of active components.
2. **2D and 3D plumbing duplication:** Hierarchy traversal, prefab expansion,
   lifecycle hooks, timers, cascade destruction, and editor selection branch on
   `std::variant<RuntimeEntity3D, RuntimeEntity2D>` across multiple subsystems.
3. **Manual wiring for new components:** Adding a component requires hand-edits
   in `Document.cpp`, `Session.cpp`, `EditorController.cpp`, `Scene3D.cpp` or
   `Scene2D.cpp`, and boundary codecs. Missing one site compiles silently.
4. **No structural teardown order:** Erasing a `RuntimeEntity` destroys all
   inline fields together instead of detaching dependent subsystems in a
   guaranteed reverse dependency order.
5. **String-keyed runtime lookups:** Behavior state, timers, and parent lookups
   perform repeated `std::string` map searches per tick instead of dense handle
   lookups.

The target architecture replaces fat entity structs at runtime with a
header-only **EnTT** sparse-set registry (`entt::registry`) paired with a
**Zod-generated `ComponentRegistry`**. Authored JSON schemas remain the single
source of truth, while runtime simulation, play-mode cloning, teardown, and the
Qt editor operate uniformly on registered component pools.

## 2. Storage Layer: EnTT and `SceneRegistry`

### Third-Party Dependency

- **Library:** Header-only [EnTT](https://github.com/skypjack/entt) (MIT
  license, C++20 compatible).
- **Pinning:** Pinned by release tag and SHA-256 hash in
  [dependencies.json](../dependencies.json) with its MIT notice verified by
  CTest `native-game-dependency-notices`.
- **Jolt `-fno-rtti` isolation:** `src/physics/World.cpp` compiles with
  `-fno-rtti` (`/GR-` on MSVC) to match Jolt, and `src/physics/WorldRtti.cpp`
  isolates RTTI-bearing destructors and adapters. Because EnTT sparse-set
  storages (`entt::basic_storage<T>`) have virtual methods, `entt::registry`
  and `SceneRegistry.h` must **never** be included inside `-fno-rtti`
  translation units (doing so emits COMDAT vtables with null `typeinfo`
  pointers and triggers UBSan `vptr` failures under `GAME_SANITIZERS=ON`).
  Keep all `SceneRegistry` access in RTTI translation units and pass flat,
  non-virtual POD/span DTOs into `World.cpp` through an RTTI adapter (matching
  the existing `WorldRtti.cpp` pattern).
- **No Qt or JSON dependency:** `SceneRegistry` lives in `game_scene` and
  depends only on C++20 STL, `game_types`, and EnTT.

### `SceneRegistry` Contract

`SceneRegistry` (`native/game/src/scene/SceneRegistry.{h,cpp}`) owns the live
ECS world for a single active scene. Raw `entt::registry` mutation is confined
behind `SceneRegistry` methods so ID invariants, hierarchy links, dirty-pool
tracking, and deferred destruction stay consistent.

```cpp
namespace nodetool::game {

enum class SceneDimension : std::uint8_t { Dim3D, Dim2D };

struct EntityHandle {
  entt::entity entity = entt::null;
  std::uint64_t creationOrder = 0;

  explicit operator bool() const noexcept { return entity != entt::null; }
  bool operator==(const EntityHandle &) const = default;
};

class SceneRegistry {
public:
  explicit SceneRegistry(SceneDimension dimension);

  SceneDimension dimension() const noexcept;
  entt::registry &raw() noexcept;
  const entt::registry &raw() const noexcept;

  // Creation and lookup
  EntityHandle createEntity(std::string id, std::string name = "Entity");
  EntityHandle findById(std::string_view id) const noexcept;
  std::string_view idOf(entt::entity entity) const noexcept;
  bool isAlive(entt::entity entity) const noexcept;
  bool isValid(entt::entity entity) const noexcept; // alive && !PendingDestroyTag

  // Hierarchy
  void setParent(entt::entity child, entt::entity parent);
  void detachParent(entt::entity child);
  entt::entity parentOf(entt::entity entity) const noexcept;
  std::span<const entt::entity> childrenOf(entt::entity entity) const noexcept;

  // Deferred destruction
  void markPendingDestroy(entt::entity root);
  bool hasPendingDestroys() const noexcept;

  // Deterministic ordering & cloning
  void markPoolDirty(ComponentId id) noexcept;
  void sortDirtyPools();
  SceneRegistry clone() const;
};

} // namespace nodetool::game
```

### Core Storage Invariants

1. **Bidirectional identity index:** `SceneRegistry` maintains
   `std::unordered_map<std::string, entt::entity>` (with transparent
   `std::string_view` lookup) alongside `IdentityComponent` on every live
   entity. Creating an entity with an ID present in `usedIds_` throws
   `Error("validation_error", ...)` before modifying the registry.
2. **Monotonic `usedIds_`:** Erasing an entity removes its entry from the live
   ID lookup map but keeps its string ID in `usedIds_` for the lifetime of the
   scene, matching the existing spawn-uniqueness contract.
3. **Dense pool views:** Hot systems query `registry.view<const Transform3D,
   const Body3D>(entt::exclude<PendingDestroyTag>)` instead of scanning all
   entities.
4. **Explicit thread affinity:** `SceneRegistry` is owned exclusively by the
   simulation thread during playback (or the Qt GUI thread while paused in the
   editor). Cross-thread rendering reads immutable `schema::NativeFrame`
   snapshots published through `FrameMailbox`, never a live `SceneRegistry`.

## 3. Component Taxonomy

Components are divided into four groups: core shared components (present in
both 2D and 3D scenes), 3D components, 2D components, and runtime-only
transient components.

### Core Shared Components

| Component Type | Authored Source Field | Registration Order | Notes |
|---|---|---|---|
| `IdentityComponent` | `id`, `name` | 0 (base) | Required, non-removable, `ScriptReadable`. Holds `std::string id`, `std::string name`, `std::uint64_t creationOrder`. |
| `HierarchyComponent` | `parentId` | 1 | `ScriptReadable`. Holds `entt::entity parent` (`entt::null` for roots), `std::vector<entt::entity> children` (sorted deterministically by `id`), and cached `std::uint32_t depth`. |
| `AuthoredOrderComponent` | Scene DFS expansion index | 2 | `std::size_t order`. Preserves deterministic draw and camera tie-break order across runtime sorting. |
| `OmittedFieldsComponent` | `omittedFields_` bitset | 3 | Preserves which optional-with-default entity keys were omitted in the authored JSON for lossless edit-mode serialization. |
| `PrefabInstanceComponent` | `prefabId`, `prefabOverrides` | 4 | Present only on unexpanded edit-mode prefab anchors (`CustomWidget`). Cleared when expanding a scene for runtime simulation. |
| `PropsComponent` | `props` | 5 | `std::map<std::string, schema::OpaqueJson>`, `ScriptReadable`, `CustomWidget`. Immutable canonical text inside internal systems. |
| `AssetRefsComponent` | `assetIds` | 6 | `std::vector<std::string>` explicit asset dependencies (`CustomWidget`). |
| `GameplayComponent` | `gameplay` | 7 | Direct alias to `schema::NativeGameGameplay` (`role`, `collectible`, `scoreValue`, `damage`, `health`, `lifetimeTicks`). `Serialized \| Inspectable \| Removable \| ScriptReadable \| ScriptWritable`. |
| `BehaviorsComponent` | `behaviors` | 8 | `std::vector<schema::NativeGameBehavior>` authored behavior bindings (`CustomWidget`). |
| `BehaviorRuntimeComponent` | Runtime-only | 9 | Per-entity behavior state, timers, and `started` flags keyed by `behaviorId`. Replaces `Session::states_`, `Session::timers_`, and `Session::started_`. |
| `LifecycleMetaComponent` | Runtime-only | 10 | `std::uint64_t spawnTick`, `std::uint64_t runtimeAge`. |
| `PendingDestroyTag` | Runtime-only (empty tag) | 11 | Marks entities queued for deferred teardown. Excluded from physics, contacts, queries, and render views. |

### 3D Spatial and Presentation Components

| Component Type | Authored Field (`NativeGameEntity`) | Backing Schema Type | Reflection Kind | Flags |
|---|---|---|---|---|
| `Transform3D` | `transform` | `schema::NativeGameTransform` | Struct | `Serialized \| Inspectable \| Required \| ScriptReadable \| ScriptWritable \| Dim3D` |
| `Body3D` | `body` | `schema::NativeGameBody` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| ScriptWritable \| Dim3D` |
| `Collider3D` | `collider` | `schema::NativeGameCollider` | Variant (`box`/`sphere`/`capsule` or `mesh`) | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| Dim3D` |
| `Character3D` | `character` | `schema::NativeGameCharacter` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| ScriptWritable \| Dim3D` |
| `Visual3D` | `visual` | `schema::NativeGameVisual` | Variant (`primitive` or `model`) | `Serialized \| Inspectable \| Removable \| ScriptReadable \| Dim3D` |
| `Camera3D` | `camera3d` | `schema::NativeGameCamera3D` | Struct | `Serialized \| Inspectable \| Removable \| ScriptReadable \| Dim3D` |
| `Animator3D` | `animator3d` | `schema::NativeGameAnimator3D` | Struct | `Serialized \| Inspectable \| Removable \| ScriptReadable \| ScriptWritable \| Dim3D` |
| `Light3D` | `light3d` | `schema::NativeGameLight3D` | Variant (`directional` or `point`) | `Serialized \| Inspectable \| Removable \| Dim3D` |
| `Decal3D` | `decal3d` | `schema::NativeGameDecal3D` | Struct | `Serialized \| Inspectable \| Removable \| Dim3D` |
| `Particles3D` | `particles` | `schema::NativeGameParticles` | Struct (`emitters` uses `CustomWidget`) | `Serialized \| CustomWidget \| Removable \| ScriptWritable \| Dim3D` |

### 2D Spatial and Presentation Components

| Component Type | Authored Field (`NativeGame2dEntity`) | Backing Schema Type | Reflection Kind | Flags |
|---|---|---|---|---|
| `Transform2D` | `transform` | `schema::NativeGame2dTransform` | Struct | `Serialized \| Inspectable \| Required \| ScriptReadable \| ScriptWritable \| Dim2D` |
| `Body2D` | `body2d` | `schema::NativeGame2dEntityBody2d` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| ScriptWritable \| Dim2D` |
| `Collider2D` | `collider2d` | `schema::NativeGame2dEntityCollider2d` | Struct | `Serialized \| Inspectable \| Removable \| PhysicsOwned \| ScriptReadable \| Dim2D` |
| `Sprite2D` | `sprite` | `schema::NativeGame2dEntitySprite` | Struct | `Serialized \| Inspectable \| Removable \| ScriptReadable \| Dim2D` |
| `Animator2D` | `animator` | `schema::NativeGame2dEntityAnimator` | Struct (`clips` uses `CustomWidget`) | `Serialized \| CustomWidget \| Removable \| ScriptReadable \| Dim2D` |
| `Tilemap2D` | `tilemap` | `schema::NativeGame2dEntityTilemap` | Struct (`tiles` uses `CustomWidget`) | `Serialized \| CustomWidget \| Removable \| PhysicsOwned \| Dim2D` |
| `Camera2D` | `camera2d` | `schema::NativeGame2dEntityCamera2d` | Struct | `Serialized \| Inspectable \| Removable \| ScriptReadable \| Dim2D` |
| `Light2D` | `light2d` | `schema::NativeGame2dEntityLight2d` | Struct | `Serialized \| Inspectable \| Removable \| Dim2D` |

### Runtime-Only Simulation and Presentation Components

These components carry `ComponentFlags::RuntimeOnly` and are never emitted into
authored documents. Serialized live-session state (velocity, grounded,
touching, visual overrides, active 2D animation) participates in
`SessionSnapshot` and rollback cloning.

| Component Type | Dimension | Script Flags | Contents |
|---|---|---|---|
| `WorldTransform3D` | 3D | `ScriptReadable` | Resolved world-space TRS/matrix from `VisualHierarchy3D` for rendering, attachments, and `onLateUpdate`. |
| `PhysicsState3D` | 3D | `ScriptReadable \| ScriptWritable` | `std::optional<Vec3> velocity`, `std::optional<bool> grounded`, opaque physics handle (`std::uint32_t bodyHandle`, `0xffffffff` when unbound). |
| `VisualOverride3D` | 3D | `ScriptReadable \| ScriptWritable` | `schema::NativeGame3dVisualOverride` (`visible`, `material` overrides written by `setVisual`). |
| `ActivePose3D` | 3D | `ScriptReadable` | Target (`#8093`): clip clock, blend weight, and evaluated joint matrices from headless `AnimationSystem`. |
| `WorldTransform2D` | 2D | `ScriptReadable` | Resolved world-space 2D position, rotation, and scale. |
| `PhysicsState2D` | 2D | `ScriptReadable \| ScriptWritable` | `std::optional<schema::NativeGame2dVector> velocity`, `std::optional<schema::NativeFrameEntity2DTouching> touching`. |
| `VisualOverride2D` | 2D | `ScriptReadable \| ScriptWritable` | `schema::NativeGame2dVisualOverride` (written by `setVisual`). |
| `ActiveClip2D` | 2D | `ScriptReadable \| ScriptWritable` | `std::string clip`, `std::uint64_t animationTick` (written by `playAnimation`). |

### Attachment Constraints

`ComponentRegistry::canAttach(registry, entity, componentId)` enforces static
and dynamic rules before any editor action, transaction, or script mutation
commits, matching `native/game/src/document/Document.cpp`:

1. **Dimension match:** `Dim3D` components reject attachment in
   `SceneDimension::Dim2D` and `Dim2D` components reject attachment in
   `SceneDimension::Dim3D`.
2. **Mutual exclusion:** `Body3D` and `Character3D` cannot coexist on the same
   entity (a body and character cannot own the same transform).
3. **Required base components:** `IdentityComponent` and `Transform3D` (or
   `Transform2D`) carry `ComponentFlags::Required` and cannot be removed via
   `removeComponent`.
4. **Bidirectional hierarchy and geometry rules:**
   - **3D physics (`Body3D`, `Collider3D`, `Character3D`):** Rejects attaching
     when any ancestor has a non-identity transform, a `PhysicsOwned`
     component, or a `Visual3D` with `cameraRelative == true`. Also rejects
     when the entity's own `Transform3D::scale` is not `(1, 1, 1)`, when a
     `mesh` `Collider3D` is paired with a `Character3D` or non-static `Body3D`,
     or when attaching a `PhysicsOwned` component, non-identity transform, or
     `cameraRelative` visual to an ancestor that already has `PhysicsOwned`
     descendants.
   - **2D physics and cameras (`Body2D`, `Collider2D`, `Tilemap2D`, `Camera2D`):**
     Rejects attaching when any ancestor (or the entity itself) is rotated or
     scaled (`rotation != 0`, `scaleX != 1`, `scaleY != 1`), when any ancestor
     of a 2D physics entity is moving (`kinematic` or non-zero velocity), or
     when editing an ancestor would break those invariants for existing 2D
     physics or `Camera2D` descendants.

## 4. Zod-Generated `ComponentRegistry` and Reflection

Rather than hand-writing C++ `.field(...)` registration macros, the existing
Zod v4 generator (`packages/protocol/scripts/zod-cpp-portable-emitter.ts` and
`packages/protocol/scripts/generate-native-game-cpp.ts`) emits both component
and variant metadata directly from `packages/protocol/src/native-game*.ts`.

```mermaid
flowchart LR
    Zod["packages/protocol/src/native-game*.ts (Zod v4)"] --> IR["zod-cpp-ir.ts"]
    IR --> Types["NativeGameTypes.h (PODs, zero JSON)"]
    IR --> Reflect["NativeGameReflection.h (StructMeta, VariantMeta, FieldMeta)"]
    IR --> Comp["NativeGameComponents.h (ComponentId, Flags, Descriptor Table)"]
    IR --> Codec["NativeGameJsonCodec.h + NativeGameTypes.cpp (Boundary JSON only)"]
    Comp --> Reg["SceneRegistry & ComponentRegistry (game_scene, zero JSON)"]
    Codec --> RegCodec["ComponentJsonCodec (game_boundary_json)"]
    Reflect --> Editor["EditorController & QML Inspector"]
    Comp --> Guard["CTest Coverage Guard (#8082 / #8095)"]
```

### Reflection Extension: `VariantMeta`

Today `NativeGameReflection.h` emits `StructMeta` and `EnumMeta` only, so
`findStructMeta()` returns `std::nullopt` for variant-backed components
(`NativeGameCollider`, `NativeGameVisual`, `NativeGameLight3D`). Wave 0 extends
`zod-cpp-portable-emitter.ts` to emit `VariantMeta` alongside `StructMeta`:

```cpp
struct VariantOptionMeta {
  std::string_view discriminatorValue; // e.g. "primitive", "model", "point"
  std::string_view structName;         // Concrete StructMeta lookup key
};

struct VariantMeta {
  std::string_view name;               // e.g. "NativeGameVisual"
  std::string_view discriminatorField; // e.g. "kind" or "shape"
  std::span<const VariantOptionMeta> options;
};

inline constexpr std::optional<VariantMeta> findVariantMeta(std::string_view name);
```

This makes every variant component introspectable without manual C++ tables and
lets `EditorController` render branch selectors plus typed branch fields from
the same reflection table.

### Generated `NativeGameComponents.h`

Each component slot on `nativeGameEntity` and `nativeGame2dEntity` is driven
from an explicit Zod component manifest validated by
`generate-native-game-cpp.ts`. The generator emits:

```cpp
namespace nodetool::game::schema::components {

enum class ComponentId : std::uint16_t {
  Identity = 0,
  Hierarchy,
  AuthoredOrder,
  OmittedFields,
  PrefabInstance,
  Props,
  AssetRefs,
  Gameplay,
  Behaviors,
  BehaviorRuntime,
  LifecycleMeta,
  PendingDestroy,
  Transform3D,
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
  WorldTransform3D,
  PhysicsState3D,
  VisualOverride3D,
  ActivePose3D,
  WorldTransform2D,
  PhysicsState2D,
  VisualOverride2D,
  ActiveClip2D,
  Count
};

enum class ComponentFlags : std::uint32_t {
  None           = 0,
  Serialized     = 1u << 0,
  Inspectable    = 1u << 1, // Generic reflected StructMeta or VariantMeta form
  CustomWidget   = 1u << 2, // Array/map/nested-collection editor widget
  Removable      = 1u << 3,
  Required       = 1u << 4,
  ScriptReadable = 1u << 5,
  ScriptWritable = 1u << 6,
  Dim3D          = 1u << 7,
  Dim2D          = 1u << 8,
  RuntimeOnly    = 1u << 9,
  PhysicsOwned   = 1u << 10,
};

enum class ReflectionTarget : std::uint8_t { None, Struct, Variant };

struct ComponentDescriptor {
  ComponentId id;
  std::string_view key;             // JSON field key on entity, e.g. "body", "light3d"
  std::string_view displayName;     // Editor label, e.g. "Light 3D"
  ReflectionTarget reflectionKind;  // Struct -> findStructMeta, Variant -> findVariantMeta
  std::string_view reflectionName;  // Lookup key in NativeGameReflection.h
  std::string_view defaultVariant;  // Non-empty for Variant components, e.g. "primitive"
  std::uint32_t flags;
  std::uint16_t teardownOrder;      // Higher value detaches first during Phase 2
};

inline constexpr std::span<const ComponentDescriptor> allComponentDescriptors();
inline constexpr const ComponentDescriptor *findComponentByKey(std::string_view key);
inline constexpr const ComponentDescriptor *findComponentById(ComponentId id);

} // namespace nodetool::game::schema::components
```

### Runtime `ComponentRegistry` Operations

`ComponentRegistry` (`native/game/src/scene/ComponentRegistry.{h,cpp}`) binds
each `ComponentDescriptor` to type-erased C++ operations over `entt::registry`:

```cpp
struct ComponentOps {
  ComponentId id;
  bool (*has)(const entt::registry &, entt::entity);
  void (*emplaceDefault)(entt::registry &, entt::entity,
                         std::string_view variantOption);
  bool (*remove)(entt::registry &, entt::entity);
  void (*clonePool)(const entt::registry &src, entt::registry &dst);
  void (*sortPool)(entt::registry &reg, const SceneRegistry &scene);
  std::size_t (*poolSize)(const entt::registry &);
};
```

**Default variant initialization:** When `variantOption` is empty,
`emplaceDefault` picks `ComponentDescriptor::defaultVariant`:

- `Collider3D`: `box` (`NativeGameColliderOption0`, `size = {1, 1, 1}`)
- `Visual3D`: `primitive` (`NativeGameVisualPrimitive`, `shape = box`, no
  required asset ID)
- `Light3D`: `point` (`NativeGameLight3DPoint`)
- Options or components that require an asset reference (`model`, `decal3d`,
  `sprite`, `tilemap`) accept an explicit `assetId` parameter from the editor's
  asset picker before committing a transaction, rejecting empty asset IDs with
  `validation_error`.

**Boundary-only JSON separation:** `ComponentOps` contains zero
`nlohmann::json` signatures. Boundary serialization (`decodeComponentJson`,
`encodeComponentJson`) lives in a parallel table inside
`native/game/src/boundary/ComponentJsonCodec.{h,cpp}` under
`game_boundary_json`, reusing `fromJson_*` / `toJson` from
`NativeGameJsonCodec.h`. Internal libraries (`game_scene`, `game_physics`,
`game_core`, `game_render`) never include JSON headers.

### Reverse-Order Teardown Guarantee

`ComponentRegistry::allInTeardownOrder()` returns descriptors sorted by
descending `teardownOrder`:

1. Presentation and transient caches (`ActivePose3D`, `VisualOverride3D`,
   `Particles3D`, `Decal3D`, `Light3D`, `Animator3D`, `Camera3D`, `Visual3D`,
   and 2D equivalents)
2. Physics and simulation bindings (`PhysicsState3D`, `Character3D`, `Body3D`,
   `Collider3D`, `PhysicsState2D`, `Body2D`, `Collider2D`, `Tilemap2D`)
3. Script runtime and behaviors (`BehaviorRuntimeComponent`,
   `BehaviorsComponent`, `GameplayComponent`)
4. Transforms and spatial roots (`WorldTransform3D`, `Transform3D`,
   `WorldTransform2D`, `Transform2D`)
5. Metadata and base identity (`PrefabInstanceComponent`, `PropsComponent`,
   `AssetRefsComponent`, `OmittedFieldsComponent`, `AuthoredOrderComponent`,
   `HierarchyComponent`, `IdentityComponent`)

Because teardown runs strictly from highest `teardownOrder` to lowest, no
component destructor or detach callback ever observes a missing `Transform` or
`Identity` on the same entity.

## 5. Entity Lifecycle and C++ Safety Rules

`SceneRegistry` implements the exact lifecycle contract specified in
[Architecture Specification §5](ARCHITECTURE.md#5-entity-lifecycle-rules).

### Creation and Prefab Expansion

1. **Edit-mode loading (unexpanded):** `loadAuthoredSceneToRegistry(document,
   sceneId)` populates an edit-mode `SceneRegistry` verbatim, preserving
   `PrefabInstanceComponent` and `OmittedFieldsComponent` so `document ->
   SceneRegistry -> clone -> JSON -> document` round-trips identically.
2. **Runtime scene load (expanded):** `resolvePrefabsToRegistry(document,
   sceneId)` expands scene entities and prefab templates into a fresh runtime
   `SceneRegistry` (clearing `prefabId`/`prefabOverrides` and namespacing child
   IDs identically to `resolvePrefabsTyped`), records DFS order in
   `AuthoredOrderComponent`, and sorts dirty pools by `IdentityComponent::id`.
3. **Runtime `spawn`:** `validateAndExpandSpawnEntityTyped` validates schema,
   asset references, parent existence, and prefab cycles before touching the
   live registry. At the end of Phase 7, validated spawn entities are inserted
   into `SceneRegistry`, reconciled into `SpatialWorld`, and scheduled for their
   first `onStart`/`onUpdate` on the next tick.

### Deferred Two-Phase Cascade Destruction

```mermaid
flowchart TB
    Call["despawn(root) / lifetimeTicks / collectible"] --> Mark["Mark subtree PendingDestroyTag; remove bodies from broadphase; stop sounds; isValid() = false"]
    Mark --> P1["Flush Phase 1 (child-before-parent, intact hierarchy): run deferred component removals and onDestroy hooks"]
    P1 --> P2["Flush Phase 2 (child-before-parent): remove components in reverse teardownOrder, detach parent links, registry.destroy()"]
    P2 --> Loop{"New despawns emitted in Phase 1?"}
    Loop -- "Yes (round < 16)" --> Mark
    Loop -- "Yes (round == 16)" --> Err["Throw resource_limit and roll back tick atomically"]
    Loop -- "No" --> Done["Sort dirty pools and call SpatialWorld::reconcileTyped"]
```

Detailed rules:

1. **Immediate tagging:** `markPendingDestroy(root)` walks `HierarchyComponent`
   iteratively (no recursion, preventing stack overflow on deep hierarchies),
   attaches `PendingDestroyTag` to `root` and every transitive descendant,
   notifies `SpatialWorld` to deactivate their broadphase proxies, and stops
   entity-bound voices. `isValid(entity)` immediately returns `false`, while
   components stay readable until Phase 2.
2. **Phase 1 (`onDestroy` with intact hierarchy):** `collectCascadeDestroyOrder`
   orders all newly pending entities strictly children-before-parents
   (descending `HierarchyComponent::depth`, reverse `id` tie-break). Behavior
   `onDestroy` hooks run in that order while every component and parent/child
   query remains readable. Track `destroyedThisTick` so no entity fires
   `onDestroy` twice when a scene transition and flush overlap.
3. **Phase 2 (reverse-order teardown):** In child-before-parent order, invoke
   `ComponentRegistry::removeAllReverse(registry, entity)`, unlink the entity
   from its parent's `children` vector, remove `id` from the live ID lookup
   table (keeping it in `usedIds_`), and call `registry.destroy(entity)`.
4. **Bounded rounds:** Repeat Phases 1 and 2 while Phase 1 emits new despawns,
   capped at **16 rounds per tick**. Exceeding 16 rounds throws
   `Error("resource_limit", ...)` and triggers atomic tick rollback.

### Non-Negotiable C++ Rules Across QuickJS Calls

1. **Never invoke QuickJS while iterating a raw `entt::view`.** Collect target
   `entt::entity` handles (or `(entity, id)` pairs) into a temporary
   `std::vector` before entering `ScriptHost::invokeTyped`.
2. **Never hold component pointers or references across `ScriptHost::invokeTyped`.**
   Any component addition or removal can reallocate an EnTT sparse-set page.
   Re-fetch via `registry.try_get<T>(entity)` after script execution returns.
3. **Exclude `PendingDestroyTag` on all simulation and render queries.** Every
   physics sync, contact callback, raycast/overlap query, and render extraction
   view must filter out `PendingDestroyTag` (either with
   `entt::exclude<PendingDestroyTag>` or `scene.isValid(e)`).

## 6. Determinism, Cloning, Rollback, and Wire Compatibility

### Deterministic Pool Ordering

EnTT achieves `O(1)` removal by swapping the last dense element into the erased
slot. Without normalization, iteration order after despawns depends on prior
removal history.

To preserve byte-identical replay across platforms and snapshots:

1. Structural mutations (`createEntity`, `emplace`, `remove`, Phase 2 destroy)
   set a bit in `SceneRegistry::dirtyPools_` (a `std::bitset<ComponentCount>`).
2. At the end of Phase 7 (structural flush), `SceneRegistry::sortDirtyPools()`
   sorts each dirty component pool with `registry.sort<T>(compareByEntityId)`
   using the entity's canonical `IdentityComponent::id`.
3. `SpatialWorld`, script iteration, and frame emission iterate sorted pools,
   eliminating ad-hoc `std::sort` passes over monolithic entity vectors on
   steady-state ticks where `dirtyPools_.none()`.

### Play-Mode Cloning and Lazy Rollback

- **Exact handle replay in `SceneRegistry::clone()`:** `clone()` iterates
  `src.raw().storage<entt::entity>()` and creates each live entity in `dst`
  using `dst.raw().create(entity)` (exact `entt::entity` handle and version
  preservation). Because entity handles match verbatim between `src` and `dst`,
  `HierarchyComponent` parent/child handles and the `id -> entity` index copy
  directly without handle remapping. Each `ComponentOps::clonePool(src, dst)`
  copies its dense pool in C++ with zero JSON encoding or schema re-parsing.
  Target budget: **< 10 ms for 10,000 entities**.
- **Lazy tick rollback:** Normal ticks without transitions, imperative physics
  commands, or scripted despawns avoid cloning `SceneRegistry` (matching the
  existing lazy-checkpoint rule in [ARCHITECTURE.md §4](ARCHITECTURE.md#rollback-and-snapshot-rules)).
  When a full checkpoint is needed, `InternalCheckpoint` stores a cloned
  `SceneRegistry` plus `PhysicsSnapshot`, `events`, and `music`.

### Wire and Snapshot Compatibility

Migrating internal storage to EnTT does **not** break external contracts:

- Authored documents keep `engine: "native-cpp-1"`, `schemaVersion: 4` for 3D
  and `schemaVersion: 5` for 2D, with the exact same JSON entity shape (`id`,
  `name`, `parentId`, `transform`, `body`, `visual`, etc.). `ComponentJsonCodec`
  projects between an edit-mode `SceneRegistry` entity (including
  `OmittedFieldsComponent`) and `schema::NativeGameEntity` /
  `schema::NativeGame2dEntity`.
- `NativeFrame` output (`NativeFrame3D` / `NativeFrame2D`) remains unchanged so
  `Scene3D`, `Scene2D`, browser WASM rendering, and `game-worker` clients keep
  working without protocol churn.
- `Session::snapshot()` and `Session::restore()` retain the same
  HMAC-authenticated envelope, digest checks (`build`, `documentDigest`,
  `assetManifestDigest`), and `snapshot_error` guarantees.
- Future additive transaction operations (`setComponent`, `removeComponent`)
  can be introduced alongside existing `updateEntity` transactions without
  breaking older callers.

## 7. Editor, Scripting, and Coverage Guard Integration

### Qt Editor (`EditorController` and `Editor.qml`)

Today `EditorController::selectedFields()` (`native/game/src/editor/EditorController.cpp`)
converts the selected entity to JSON and flattens `NativeGameEntity` fields via
`NativeGameReflection.h`, skipping variants, arrays, and maps. With
`ComponentRegistry` and `VariantMeta`, the inspector upgrades to typed
component cards:

1. **Component list:** `EditorController::selectedComponents()` returns the
   entity's attached `Inspectable` and `CustomWidget` components grouped by
   `ComponentDescriptor` (`id`, `key`, `displayName`, `removable`,
   `activeVariant` when `reflectionKind == Variant`, and typed fields from
   `StructMeta` / `VariantMeta`).
2. **Add Component menu:** `EditorController::addableComponents()` queries
   `ComponentRegistry::canAttach()` for the selected entity, hiding
   incompatible dimensions, mutually exclusive components (`Body3D` when
   `Character3D` is present), and hierarchy-invalid attachments.
3. **Add / Remove / Edit actions:**
   - `Q_INVOKABLE bool addComponent(const QString &componentKey,
     const QString &variantOption = {})` attaches the default-initialized
     component via `ComponentOps::emplaceDefault` (or opens an asset picker for
     asset-backed components) and commits an atomic `Document` transaction.
   - `Q_INVOKABLE bool removeComponent(const QString &componentKey)` rejects
     `Required` components, detaches optional components, and commits an atomic
     `Document` transaction.
   - `Q_INVOKABLE bool editComponentField(const QString &componentKey,
     const QString &fieldPath, const QVariant &value)` validates bounds and
     enums against `StructMeta` / `VariantMeta` before committing.

### Direct QuickJS Bridge (`#8092`)

- **Backward compatibility:** Existing `input.world.get(id)` continues to
  return the immutable entity view (`transform`, `body`, `collider`,
  `character`, `gameplay`, `visual`, `sprite`, `props`, `velocity`, `grounded`,
  `touching`, etc.) so all existing game scripts work unchanged.
- **Granular component access:** When `ScriptHost` migrates to direct `JSValue`
  marshaling (`#8092`), new granular reads (`world.getComponent(id, key)`) and
  typed mutations (`setPosition`, `setVelocity`, `applyImpulse`, `setVisual`,
  `playAnimation`, `health`, future `setComponent`) dispatch through
  `ComponentDescriptor::flags` (`ScriptReadable`, `ScriptWritable`). Visual and
  animation commands continue targeting runtime override components
  (`VisualOverride3D`, `VisualOverride2D`, `ActiveClip2D`) rather than mutating
  authored assets directly.

### 100% Component Coverage Meta-Guard (`#8082` / `#8095`)

The unified `TestProject` harness (`native-game-feature-coverage`, shared with
[Quality, Testing, and Verification §2](QUALITY_AND_TESTING.md#2-coverage-meta-guards-tests-that-keep-tests-complete))
iterates `schema::components::allComponentDescriptors()` and verifies every
`Serialized` component has:

1. A registered `ComponentOps` entry in `ComponentRegistry` and matching codec
   in `ComponentJsonCodec`.
2. A non-empty `StructMeta` or `VariantMeta` entry in `NativeGameReflection.h`
   when `ComponentFlags::Inspectable` is set (covering every option struct of
   variant components).
3. An edit-mode round-trip test case (`document -> loadAuthoredSceneToRegistry
   -> clone -> JSON -> document` equality) plus a runtime expansion and Phase 2
   reverse-order teardown test with zero leaks under ASan/UBSan.

Adding a component to Zod without updating its runtime ops or coverage fixture
fails the build immediately.

## 8. CMake Placement and Parallel-Agent Migration Roadmap

### Target CMake Placement

| Target | New / Updated Sources | Links Against | JSON Allowed? |
|---|---|---|---|
| `game_types` | `generated/NativeGameTypes.h`, `NativeGameReflection.h`, `NativeGameComponents.h`, `src/core/RuntimeTypes.h`, `src/core/Error.h` | STL only | No |
| `game_scene` (new) | `src/scene/SceneRegistry.{h,cpp}`, `src/scene/ComponentRegistry.{h,cpp}` | `game_types`, `EnTT::EnTT` | No |
| `game_boundary_json` | `generated/NativeGameTypes.cpp`, `src/boundary/RuntimeJsonCodec.{h,cpp}`, `src/boundary/ComponentJsonCodec.{h,cpp}`, `src/document/Schema.cpp` | `game_types`, `game_scene`, `nlohmann_json` (`PRIVATE`) | Yes (allowlisted) |
| `game_document` | `src/document/Document.cpp` | `game_types`, `game_scene`, `game_boundary_json` | Ingress/boundary only |
| `game_core` | `src/core/Session.cpp`, `src/physics/*`, `src/presentation/*` | `game_scene`, `game_document`, `game_scripts`, `game_assets`, `Jolt` | No (`World.cpp` keeps `-fno-rtti` and excludes `SceneRegistry.h`) |
| `game_editor_model` | `src/editor/EditorController.cpp` | `game_core`, `game_scene`, `game_render`, `game_boundary_json`, Qt6 | Boundary only |

### Incremental Migration Waves

Each wave leaves the full headless test suite and benchmark replay gate green
and respects the bounded parallel build protocol (`configure-agent-build.sh`,
`build-agent.sh`, at most 3 concurrent build agents on a 12-core host).

| Wave | Scope and File Ownership | Exit Gate |
|---|---|---|
| **Wave 0: Foundation, Target Split, & Codegen** | Pin EnTT in `dependencies.json` + `cmake/Dependencies.cmake` + notice test. Split `game_types` (zero JSON) from `game_boundary_json` (`PRIVATE nlohmann_json`) and add `game_scene`. Extend `zod-cpp-portable-emitter.ts` and `generate-native-game-cpp.ts` to emit `VariantMeta` in `NativeGameReflection.h` and `NativeGameComponents.h`. Implement `SceneRegistry`, `ComponentRegistry`, `ComponentJsonCodec`, and unit tests (`SceneRegistryTest.cpp`). | `check:native-game-cpp`, `check-no-internal-json.mjs`, `native-game-dependency-notices`, and `SceneRegistryTest` green. |
| **Wave 1: Parallel Subsystem Adapters (3 disjoint agents)** | **Agent A (`Document`):** Add `loadAuthoredSceneToRegistry`, `resolvePrefabsToRegistry`, and registry-backed spawn validation alongside existing helpers. **Agent B (`Physics`):** Add RTTI adapter in `WorldRtti.cpp` / `SpatialWorld.cpp` extracting flat DTO spans from `SceneRegistry` for `-fno-rtti` Jolt `World.cpp` and `World2D`. **Agent C (`Presentation`):** Add `VisualHierarchy3D` registry world-transform evaluation and `Particles3D` frame-extraction helpers (keeping `ParticlePresentation3D::stepTyped` consuming committed `NativeFrame3D`). | All 3 subsystem test suites green with zero changes to `Session.cpp` yet. |
| **Wave 2: `Session` Cutover** | Replace `Session::entities_`, `states_`, `timers_`, `started_`, and `removed_` with `SceneRegistry`. Implement two-phase 16-round cascade flush and dirty-pool sorting on EnTT. Implement exact-handle `SceneRegistry::clone()` for lazy checkpoints and `SessionSnapshot` projection. | Full CTest headless suite, `benchmark-suite.mjs --enforce` (`replayVerified: true`), and `SessionCheckpointPerfTest` green. |
| **Wave 3: Editor & Coverage Guard (2 parallel agents)** | **Agent A (`Editor`):** Wire `selectedComponents()`, `addableComponents()`, `addComponent()`, `removeComponent()`, and `editComponentField()` into `EditorController` and `native/game/qml/Editor.qml`. **Agent B (`Coverage`):** Land `native-game-feature-coverage` (`TestProject` 100% component round-trip, `StructMeta`/`VariantMeta` check, ASan/UBSan teardown test) and 10k-entity clone benchmark (`< 10 ms`). | `native-game-editor`, `native-game-editor-gestures`, `native-game-feature-coverage`, and clone benchmark green. |
| **Wave 4: Cleanup & Retirement** | Remove legacy `RuntimeEntity3D` / `RuntimeEntity2D` / `std::vector<RuntimeEntity>` adapters, tighten `game_assets` / `game_scripts` / `game_render` private JSON linkage, and update `check-no-internal-json.mjs` allowlist. | `node scripts/check-native-game.mjs` and `npm run check:agents-docs` green. |
