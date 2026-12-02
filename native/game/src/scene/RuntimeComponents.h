#pragma once
// Thread affinity: single simulation thread only (never accessed from Qt GUI or render threads).

#include "NativeGameComponents.h"
#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include <cstddef>
#include <cstdint>
#include <entt/entt.hpp>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <variant>
#include <vector>

namespace nodetool::game {

enum class SceneDimension : std::uint8_t { Dim3D, Dim2D };

// --- Identity, Hierarchy, and Authored Ordering ---

struct IdentityComponent {
  std::string id;
  std::string name;
  bool operator==(const IdentityComponent &) const = default;
};

struct HierarchyComponent {
  entt::entity parent = entt::null;
  std::vector<entt::entity> children;
  std::uint32_t depth = 0;
  bool operator==(const HierarchyComponent &) const = default;
};

struct AuthoredOrderComponent {
  std::size_t order = 0;
  bool operator==(const AuthoredOrderComponent &) const = default;
};

// Shared immutable reference to authored entity blobs (props, behaviors,
// assetIds, mesh collider vertices, particle emitters, tilemap definitions).
// Shared ownership is required because rollback checkpoints (`cloneMutable()`)
// must share immutable authored payloads in O(1) without deep-copying them
// across live and checkpoint registries.
struct ImmutableAuthoredRef {
  using Storage = std::variant<std::monostate, std::shared_ptr<const schema::NativeGameEntity>,
                               std::shared_ptr<const schema::NativeGame2dEntity>>;

  Storage entity;
  std::size_t documentIndex = 0;

  const schema::NativeGameEntity *as3D() const noexcept {
    if (const auto *ptr = std::get_if<std::shared_ptr<const schema::NativeGameEntity>>(&entity)) {
      return ptr->get();
    }
    return nullptr;
  }

  const schema::NativeGame2dEntity *as2D() const noexcept {
    if (const auto *ptr = std::get_if<std::shared_ptr<const schema::NativeGame2dEntity>>(&entity)) {
      return ptr->get();
    }
    return nullptr;
  }

  bool operator==(const ImmutableAuthoredRef &) const = default;
};

// --- Lifecycle & Deferred Destruction ---

struct LifecycleMetaComponent {
  std::uint64_t spawnTick = 0;
  std::uint64_t runtimeAge = 0;
  bool transformWritten = false;
  bool operator==(const LifecycleMetaComponent &) const = default;
};

// Empty tag excluding doomed entities from physics, contacts, queries, and frames.
struct PendingDestroyTag {};

// --- Behavior Runtime State ---

struct BehaviorInstanceRuntime {
  schema::OpaqueJson state{"{}"};
  // Copy-on-write typed state (O(1) refcount copy across rollback checkpoints).
  ScriptValuePtr stateValue;
  // True when `state` reflects the latest state; false when `stateValue` is authoritative.
  bool opaqueStateSynced = true;
  std::vector<TimerEntry> timers;
  bool started = false;

  schema::OpaqueJson toOpaqueState() const {
    if (opaqueStateSynced) {
      return state;
    }
    if (stateValue) {
      return schema::OpaqueJson{stateValue->toJsonString()};
    }
    return schema::OpaqueJson{"{}"};
  }

  bool operator==(const BehaviorInstanceRuntime &other) const {
    if (timers != other.timers || started != other.started) {
      return false;
    }
    if (stateValue && other.stateValue) {
      return stateValue == other.stateValue || *stateValue == *other.stateValue;
    }
    if (!opaqueStateSynced || !other.opaqueStateSynced) {
      return toOpaqueState() == other.toOpaqueState();
    }
    return state == other.state;
  }
};

struct BehaviorRuntimeComponent {
  std::map<std::string, BehaviorInstanceRuntime> behaviors;
  // Admission-time pre-converted behavior props shared O(1) across rollback checkpoints.
  std::shared_ptr<const std::map<std::string, std::map<std::string, ScriptValuePtr>>>
      authoredBehaviorProps;
  bool operator==(const BehaviorRuntimeComponent &other) const {
    return behaviors == other.behaviors;
  }
};

// --- Resolved Transforms ---

struct WorldTransform3D {
  schema::NativeGameTransform transform;
  bool operator==(const WorldTransform3D &) const = default;
};

struct WorldTransform2D {
  schema::NativeGame2dTransform transform;
  bool operator==(const WorldTransform2D &) const = default;
};

// --- Physics Runtime State (PhysicsWorld remains sole owner of Jolt BodyIDs) ---

struct PhysicsState3D {
  std::optional<Vec3> velocity;
  std::optional<bool> grounded;
  bool operator==(const PhysicsState3D &) const = default;
};

struct PhysicsState2D {
  std::optional<schema::NativeGame2dVector> velocity;
  std::optional<schema::NativeFrameEntity2DTouching> touching;
  std::optional<bool> grounded;
  bool operator==(const PhysicsState2D &) const = default;
};

// --- Presentation Overrides & Active Clips ---

// 3D visual override carries rotation override only.
struct VisualOverride3D {
  schema::NativeGame3dVisualOverride value;
  bool operator==(const VisualOverride3D &) const = default;
};

struct VisualOverride2D {
  schema::NativeGame2dVisualOverride value;
  bool operator==(const VisualOverride2D &) const = default;
};

struct ActiveClip2D {
  std::string clip;
  std::uint64_t animationTick = 0;
  bool operator==(const ActiveClip2D &) const = default;
};

// Deterministic pool construction order typelists:
// identity -> hierarchy -> transforms -> physics -> gameplay/scripts -> presentation
// so `registry.destroy(entity)` tears down in deterministic reverse order.

using SharedRuntimeComponentTypes =
    schema::components::TypeList<IdentityComponent, AuthoredOrderComponent, ImmutableAuthoredRef,
                                 HierarchyComponent, LifecycleMetaComponent, PendingDestroyTag,
                                 BehaviorRuntimeComponent>;

using Runtime3DComponentTypes =
    schema::components::TypeList<WorldTransform3D, PhysicsState3D, VisualOverride3D>;

using Runtime2DComponentTypes =
    schema::components::TypeList<WorldTransform2D, PhysicsState2D, VisualOverride2D, ActiveClip2D>;

using OrderedScene3DPoolTypes = schema::components::TypeList<
    // 1. Identity
    IdentityComponent, AuthoredOrderComponent, ImmutableAuthoredRef,
    // 2. Hierarchy & Lifecycle
    HierarchyComponent, LifecycleMetaComponent, PendingDestroyTag,
    // 3. Transforms
    schema::NativeGameTransform, WorldTransform3D,
    // 4. Physics
    schema::NativeGameBody, schema::NativeGameCollider, schema::NativeGameCharacter, PhysicsState3D,
    // 5. Gameplay & Scripts
    schema::NativeGameGameplay, BehaviorRuntimeComponent,
    // 6. Presentation
    schema::NativeGameVisual, schema::NativeGameCamera3D, schema::NativeGameAnimator3D,
    schema::NativeGameLight3D, schema::NativeGameDecal3D, schema::NativeGameParticles,
    VisualOverride3D>;

using OrderedScene2DPoolTypes = schema::components::TypeList<
    // 1. Identity
    IdentityComponent, AuthoredOrderComponent, ImmutableAuthoredRef,
    // 2. Hierarchy & Lifecycle
    HierarchyComponent, LifecycleMetaComponent, PendingDestroyTag,
    // 3. Transforms
    schema::NativeGame2dTransform, WorldTransform2D,
    // 4. Physics
    schema::NativeGame2dEntityBody2d, schema::NativeGame2dEntityCollider2d,
    schema::NativeGame2dEntityTilemap, PhysicsState2D,
    // 5. Gameplay & Scripts
    schema::NativeGameGameplay, BehaviorRuntimeComponent,
    // 6. Presentation
    schema::NativeGame2dEntitySprite, schema::NativeGame2dEntityAnimator,
    schema::NativeGame2dEntityCamera2d, schema::NativeGame2dEntityLight2d, VisualOverride2D,
    ActiveClip2D>;

} // namespace nodetool::game
