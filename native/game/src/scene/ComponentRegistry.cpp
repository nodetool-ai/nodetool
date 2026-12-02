#include "scene/ComponentRegistry.h"
#include <type_traits>

namespace nodetool::game {
namespace {

template <typename... Ts>
void initializePoolList(entt::registry &registry,
                        schema::components::TypeList<Ts...>) {
  (static_cast<void>(registry.storage<Ts>()), ...);
}

template <typename T>
void alignSinglePool(entt::registry &registry) {
  if constexpr (!std::is_same_v<T, IdentityComponent>) {
    if (!registry.storage<T>().empty()) {
      registry.sort<T, IdentityComponent>();
    }
  }
}

template <typename... Ts>
void alignPoolList(entt::registry &registry,
                   schema::components::TypeList<Ts...>) {
  (alignSinglePool<Ts>(registry), ...);
}

template <typename T>
void cloneSinglePool(const entt::registry &src, entt::registry &dst) {
  const auto *srcPool = src.storage<T>();
  if (!srcPool || srcPool->empty()) {
    return;
  }
  auto &dstPool = dst.storage<T>();
  const std::size_t count = srcPool->size();
  dstPool.reserve(count);
  const auto *entities = srcPool->data();
  if constexpr (std::is_empty_v<T>) {
    dstPool.insert(entities, entities + count);
  } else {
    for (std::size_t i = 0; i < count; ++i) {
      const entt::entity entity = entities[i];
      dstPool.emplace(entity, srcPool->get(entity));
    }
  }
}

template <typename... Ts>
void clonePoolList(const entt::registry &src, entt::registry &dst,
                   schema::components::TypeList<Ts...>) {
  (cloneSinglePool<Ts>(src, dst), ...);
}

template <typename... Ts>
bool hasAuthoredInList(const entt::registry &registry, entt::entity entity,
                       schema::components::AuthoredComponentId id,
                       schema::components::TypeList<Ts...>) noexcept {
  bool result = false;
  (([&] {
     if constexpr (ComponentTraits<Ts>::kIsAuthored) {
       if (ComponentTraits<Ts>::kAuthoredId == id) {
         result = registry.all_of<Ts>(entity);
       }
     }
   }()),
   ...);
  return result;
}

template <typename... Ts>
bool removeAuthoredInList(entt::registry &registry, entt::entity entity,
                          schema::components::AuthoredComponentId id,
                          schema::components::TypeList<Ts...>) {
  bool removed = false;
  (([&] {
     if constexpr (ComponentTraits<Ts>::kIsAuthored) {
       if (ComponentTraits<Ts>::kAuthoredId == id) {
         removed = registry.remove<Ts>(entity) > 0;
       }
     }
   }()),
   ...);
  return removed;
}

template <typename... Ts>
constexpr std::size_t typeListSize(schema::components::TypeList<Ts...>) noexcept {
  return sizeof...(Ts);
}

} // namespace

void ComponentRegistry::initializePools(entt::registry &registry,
                                        SceneDimension dimension) {
  if (dimension == SceneDimension::Dim3D) {
    initializePoolList(registry, OrderedScene3DPoolTypes{});
  } else {
    initializePoolList(registry, OrderedScene2DPoolTypes{});
  }
}

void ComponentRegistry::alignPoolsToIdentity(entt::registry &registry,
                                             SceneDimension dimension) {
  if (dimension == SceneDimension::Dim3D) {
    alignPoolList(registry, OrderedScene3DPoolTypes{});
  } else {
    alignPoolList(registry, OrderedScene2DPoolTypes{});
  }
}

void ComponentRegistry::clonePools(const entt::registry &src,
                                   entt::registry &dst,
                                   SceneDimension dimension) {
  if (dimension == SceneDimension::Dim3D) {
    clonePoolList(src, dst, OrderedScene3DPoolTypes{});
  } else {
    clonePoolList(src, dst, OrderedScene2DPoolTypes{});
  }
}

bool ComponentRegistry::hasAuthoredComponent(
    const entt::registry &registry, entt::entity entity,
    schema::components::AuthoredComponentId id,
    SceneDimension dimension) noexcept {
  if (!registry.valid(entity)) {
    return false;
  }
  if (dimension == SceneDimension::Dim3D) {
    return hasAuthoredInList(registry, entity, id,
                             schema::components::AuthoredComponent3DTypes{});
  }
  return hasAuthoredInList(registry, entity, id,
                           schema::components::AuthoredComponent2DTypes{});
}

bool ComponentRegistry::removeAuthoredComponent(
    entt::registry &registry, entt::entity entity,
    schema::components::AuthoredComponentId id, SceneDimension dimension) {
  if (!registry.valid(entity)) {
    return false;
  }
  if (dimension == SceneDimension::Dim3D) {
    return removeAuthoredInList(registry, entity, id,
                                schema::components::AuthoredComponent3DTypes{});
  }
  return removeAuthoredInList(registry, entity, id,
                              schema::components::AuthoredComponent2DTypes{});
}

std::span<const schema::components::ComponentDescriptor>
ComponentRegistry::allAuthoredDescriptors() noexcept {
  return schema::components::allAuthoredComponents();
}

const schema::components::ComponentDescriptor *
ComponentRegistry::findAuthoredDescriptor(std::string_view key,
                                          SceneDimension dimension) noexcept {
  const auto dimFlag = dimension == SceneDimension::Dim3D
                           ? schema::components::ComponentFlags::Dim3D
                           : schema::components::ComponentFlags::Dim2D;
  return schema::components::findAuthoredComponentByKey(key, dimFlag);
}

std::size_t ComponentRegistry::registeredPoolCount(
    SceneDimension dimension) noexcept {
  if (dimension == SceneDimension::Dim3D) {
    return typeListSize(OrderedScene3DPoolTypes{});
  }
  return typeListSize(OrderedScene2DPoolTypes{});
}

} // namespace nodetool::game
