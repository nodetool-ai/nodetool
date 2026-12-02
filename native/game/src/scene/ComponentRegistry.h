#pragma once
// Thread affinity: single simulation thread only (never accessed from Qt GUI or render threads).

#include "NativeGameComponents.h"
#include "scene/RuntimeComponents.h"
#include <cstddef>
#include <cstdint>
#include <entt/entt.hpp>
#include <optional>
#include <span>
#include <string_view>
#include <type_traits>

namespace nodetool::game {

enum class PoolCategory : std::uint8_t {
  Identity = 0,
  Hierarchy,
  Transform,
  Physics,
  GameplayScript,
  Presentation,
};

template <typename T>
struct ComponentTraits {
  static constexpr bool kRegistered = false;
};

#define NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(Type, Category)               \
  template <>                                                                  \
  struct ComponentTraits<Type> {                                               \
    static constexpr bool kRegistered = true;                                  \
    static constexpr bool kIsAuthored = false;                                 \
    static constexpr PoolCategory kCategory = PoolCategory::Category;          \
    static constexpr std::optional<schema::components::AuthoredComponentId>    \
        kAuthoredId = std::nullopt;                                            \
  }

#define NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(Type, AuthoredId, Category)  \
  template <>                                                                  \
  struct ComponentTraits<Type> {                                               \
    static constexpr bool kRegistered = true;                                  \
    static constexpr bool kIsAuthored = true;                                  \
    static constexpr PoolCategory kCategory = PoolCategory::Category;          \
    static constexpr std::optional<schema::components::AuthoredComponentId>    \
        kAuthoredId = schema::components::AuthoredComponentId::AuthoredId;     \
  }

// Runtime-only components
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(IdentityComponent, Identity);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(AuthoredOrderComponent, Identity);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(ImmutableAuthoredRef, Identity);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(HierarchyComponent, Hierarchy);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(LifecycleMetaComponent, Hierarchy);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(PendingDestroyTag, Hierarchy);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(WorldTransform3D, Transform);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(WorldTransform2D, Transform);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(PhysicsState3D, Physics);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(PhysicsState2D, Physics);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(BehaviorRuntimeComponent,
                                         GameplayScript);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(VisualOverride3D, Presentation);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(VisualOverride2D, Presentation);
NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS(ActiveClip2D, Presentation);

// 3D authored components
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameTransform,
                                          Transform3D, Transform);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameBody, Body3D,
                                          Physics);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameCollider,
                                          Collider3D, Physics);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameCharacter,
                                          Character3D, Physics);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameVisual, Visual3D,
                                          Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameCamera3D, Camera3D,
                                          Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameAnimator3D,
                                          Animator3D, Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameLight3D, Light3D,
                                          Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameDecal3D, Decal3D,
                                          Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameParticles,
                                          Particles3D, Presentation);

// 2D authored components
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dTransform,
                                          Transform2D, Transform);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dEntityBody2d,
                                          Body2D, Physics);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dEntityCollider2d,
                                          Collider2D, Physics);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dEntitySprite,
                                          Sprite2D, Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dEntityAnimator,
                                          Animator2D, Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dEntityTilemap,
                                          Tilemap2D, Physics);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dEntityCamera2d,
                                          Camera2D, Presentation);
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGame2dEntityLight2d,
                                          Light2D, Presentation);

// Shared authored components
NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS(schema::NativeGameGameplay, Gameplay,
                                          GameplayScript);

#undef NODETOOL_DEFINE_RUNTIME_COMPONENT_TRAITS
#undef NODETOOL_DEFINE_AUTHORED_COMPONENT_TRAITS

namespace detail {

template <typename Target, typename List>
struct TypeListContains : std::false_type {};

template <typename Target, typename... Ts>
struct TypeListContains<Target, schema::components::TypeList<Ts...>>
    : std::bool_constant<(std::is_same_v<Target, Ts> || ...)> {};

template <typename... Ts>
constexpr bool allRegistered(schema::components::TypeList<Ts...>) noexcept {
  return (ComponentTraits<Ts>::kRegistered && ...);
}

template <typename SubsetList, typename SupersetList>
struct AllTypesIn : std::false_type {};

template <typename... Ts, typename SupersetList>
struct AllTypesIn<schema::components::TypeList<Ts...>, SupersetList>
    : std::bool_constant<(TypeListContains<Ts, SupersetList>::value && ...)> {};

template <typename List>
struct PoolCategoryMonotonic : std::true_type {};

template <typename T>
struct PoolCategoryMonotonic<schema::components::TypeList<T>>
    : std::true_type {};

template <typename First, typename Second, typename... Rest>
struct PoolCategoryMonotonic<
    schema::components::TypeList<First, Second, Rest...>>
    : std::bool_constant<
          (static_cast<std::uint8_t>(ComponentTraits<First>::kCategory) <=
           static_cast<std::uint8_t>(ComponentTraits<Second>::kCategory)) &&
          PoolCategoryMonotonic<
              schema::components::TypeList<Second, Rest...>>::value> {};

} // namespace detail

// Compile-time completeness checks over generated authored component typelists.
static_assert(
    detail::allRegistered(schema::components::AuthoredComponent3DTypes{}),
    "Every 3D authored component type must have a ComponentTraits specialization");
static_assert(
    detail::allRegistered(schema::components::AuthoredComponent2DTypes{}),
    "Every 2D authored component type must have a ComponentTraits specialization");
static_assert(
    detail::allRegistered(schema::components::AuthoredComponentList{}),
    "Every authored component type must have a ComponentTraits specialization");
static_assert(
    detail::allRegistered(SharedRuntimeComponentTypes{}) &&
        detail::allRegistered(Runtime3DComponentTypes{}) &&
        detail::allRegistered(Runtime2DComponentTypes{}),
    "Every runtime component type must have a ComponentTraits specialization");
static_assert(
    detail::AllTypesIn<schema::components::AuthoredComponent3DTypes,
                       OrderedScene3DPoolTypes>::value,
    "OrderedScene3DPoolTypes must cover every type in AuthoredComponent3DTypes");
static_assert(
    detail::AllTypesIn<schema::components::AuthoredComponent2DTypes,
                       OrderedScene2DPoolTypes>::value,
    "OrderedScene2DPoolTypes must cover every type in AuthoredComponent2DTypes");
static_assert(
    detail::PoolCategoryMonotonic<OrderedScene3DPoolTypes>::value,
    "OrderedScene3DPoolTypes must follow deterministic category order");
static_assert(
    detail::PoolCategoryMonotonic<OrderedScene2DPoolTypes>::value,
    "OrderedScene2DPoolTypes must follow deterministic category order");

// Thread affinity: single simulation thread only (never accessed from Qt GUI or render threads).
class ComponentRegistry {
public:
  static void initializePools(entt::registry &registry,
                              SceneDimension dimension);

  static void alignPoolsToIdentity(entt::registry &registry,
                                   SceneDimension dimension);

  static void clonePools(const entt::registry &src, entt::registry &dst,
                         SceneDimension dimension);

  static bool hasAuthoredComponent(
      const entt::registry &registry, entt::entity entity,
      schema::components::AuthoredComponentId id,
      SceneDimension dimension) noexcept;

  static bool removeAuthoredComponent(
      entt::registry &registry, entt::entity entity,
      schema::components::AuthoredComponentId id, SceneDimension dimension);

  static std::span<const schema::components::ComponentDescriptor>
  allAuthoredDescriptors() noexcept;

  static const schema::components::ComponentDescriptor *
  findAuthoredDescriptor(std::string_view key,
                         SceneDimension dimension) noexcept;

  static std::size_t registeredPoolCount(SceneDimension dimension) noexcept;
};

} // namespace nodetool::game
