#include "scene/SceneRegistry.h"
#include "core/Error.h"
#include "scene/ComponentRegistry.h"
#include <algorithm>
#include <unordered_set>
#include <utility>

namespace nodetool::game {

SceneRegistry::SceneRegistry(SceneDimension dimension) : dimension_(dimension) {
  ComponentRegistry::initializePools(registry_, dimension_);
}

SceneDimension SceneRegistry::dimension() const noexcept { return dimension_; }

entt::registry &SceneRegistry::raw() noexcept { return registry_; }

const entt::registry &SceneRegistry::raw() const noexcept { return registry_; }

entt::entity SceneRegistry::createEntity(std::string id, std::string name) {
  if (id.empty()) {
    throw Error("command_error", "Entity id must not be empty");
  }
  if (idIndex_.contains(id)) {
    throw Error("command_error", "Duplicate live entity id: " + id);
  }
  const entt::entity entity = registry_.create();
  registry_.emplace<IdentityComponent>(entity, IdentityComponent{id, std::move(name)});
  registry_.emplace<HierarchyComponent>(entity);
  idIndex_.emplace(std::move(id), entity);
  poolsDirty_ = true;
  return entity;
}

entt::entity SceneRegistry::findById(std::string_view id) const noexcept {
  const auto it = idIndex_.find(id);
  if (it == idIndex_.end()) {
    return entt::null;
  }
  return registry_.valid(it->second) ? it->second : entt::null;
}

std::string_view SceneRegistry::idOf(entt::entity entity) const noexcept {
  if (!registry_.valid(entity)) {
    return {};
  }
  const auto *identity = registry_.try_get<IdentityComponent>(entity);
  return identity ? std::string_view{identity->id} : std::string_view{};
}

bool SceneRegistry::isAlive(entt::entity entity) const noexcept {
  return entity != entt::null && registry_.valid(entity);
}

bool SceneRegistry::isValid(entt::entity entity) const noexcept {
  return isAlive(entity) && !registry_.all_of<PendingDestroyTag>(entity);
}

std::size_t SceneRegistry::liveCount() const noexcept {
  return idIndex_.size();
}

void SceneRegistry::setParent(entt::entity child, entt::entity parent) {
  if (!isAlive(child)) {
    throw Error("command_error", "Cannot set parent on invalid child entity");
  }
  if (parent == entt::null) {
    detachParent(child);
    return;
  }
  if (!isAlive(parent)) {
    throw Error("command_error", "Cannot attach to invalid parent entity");
  }
  if (child == parent) {
    throw Error("validation_error", "Entity cannot be its own parent");
  }

  // Iterative ancestor walk to reject cycles without recursion.
  entt::entity cursor = parent;
  while (cursor != entt::null) {
    if (cursor == child) {
      throw Error("validation_error", "Cyclic entity hierarchy");
    }
    const auto *h = registry_.try_get<HierarchyComponent>(cursor);
    cursor = h ? h->parent : entt::null;
  }

  auto &childH = registry_.get<HierarchyComponent>(child);
  if (childH.parent == parent) {
    return;
  }
  if (childH.parent != entt::null && isAlive(childH.parent)) {
    auto &oldParentH = registry_.get<HierarchyComponent>(childH.parent);
    std::erase(oldParentH.children, child);
  }

  childH.parent = parent;
  auto &newParentH = registry_.get<HierarchyComponent>(parent);
  newParentH.children.push_back(child);
  childH.depth = newParentH.depth + 1;

  recomputeSubtreeDepths(child);
}

void SceneRegistry::detachParent(entt::entity child) {
  if (!isAlive(child)) {
    return;
  }
  auto *childH = registry_.try_get<HierarchyComponent>(child);
  if (!childH || childH->parent == entt::null) {
    return;
  }
  if (isAlive(childH->parent)) {
    if (auto *parentH = registry_.try_get<HierarchyComponent>(childH->parent)) {
      std::erase(parentH->children, child);
    }
  }
  childH->parent = entt::null;
  childH->depth = 0;
  recomputeSubtreeDepths(child);
}

entt::entity SceneRegistry::parentOf(entt::entity entity) const noexcept {
  if (!isAlive(entity)) {
    return entt::null;
  }
  const auto *h = registry_.try_get<HierarchyComponent>(entity);
  return h ? h->parent : entt::null;
}

std::span<const entt::entity>
SceneRegistry::childrenOf(entt::entity entity) const noexcept {
  if (!isAlive(entity)) {
    return {};
  }
  const auto *h = registry_.try_get<HierarchyComponent>(entity);
  return h ? std::span<const entt::entity>{h->children}
           : std::span<const entt::entity>{};
}

std::uint32_t SceneRegistry::depthOf(entt::entity entity) const noexcept {
  if (!isAlive(entity)) {
    return 0;
  }
  const auto *h = registry_.try_get<HierarchyComponent>(entity);
  return h ? h->depth : 0;
}

void SceneRegistry::recomputeSubtreeDepths(entt::entity root) {
  // Iterative depth propagation (safe for 1,000+ deep hierarchies).
  std::vector<entt::entity> stack;
  stack.push_back(root);
  while (!stack.empty()) {
    const entt::entity current = stack.back();
    stack.pop_back();
    const auto *curH = registry_.try_get<HierarchyComponent>(current);
    if (!curH) {
      continue;
    }
    const std::uint32_t childDepth = curH->depth + 1;
    for (const entt::entity child : curH->children) {
      if (!isAlive(child)) {
        continue;
      }
      if (auto *cH = registry_.try_get<HierarchyComponent>(child)) {
        cH->depth = childDepth;
        stack.push_back(child);
      }
    }
  }
}

void SceneRegistry::markPendingDestroy(entt::entity root) {
  if (!isAlive(root)) {
    return;
  }
  // Iterative traversal over HierarchyComponent::children (no recursion).
  std::vector<entt::entity> stack;
  stack.push_back(root);
  while (!stack.empty()) {
    const entt::entity current = stack.back();
    stack.pop_back();
    if (!isAlive(current)) {
      continue;
    }
    if (!registry_.all_of<PendingDestroyTag>(current)) {
      registry_.emplace<PendingDestroyTag>(current);
    }
    if (const auto *h = registry_.try_get<HierarchyComponent>(current)) {
      for (const entt::entity child : h->children) {
        if (isAlive(child) && !registry_.all_of<PendingDestroyTag>(child)) {
          stack.push_back(child);
        }
      }
    }
  }
}

bool SceneRegistry::hasPendingDestroys() const noexcept {
  const auto *pool = registry_.storage<PendingDestroyTag>();
  return pool != nullptr && !pool->empty();
}

std::vector<entt::entity> SceneRegistry::collectCascadeDestroyOrder() const {
  std::vector<entt::entity> ordered;
  const auto *pending = registry_.storage<PendingDestroyTag>();
  if (!pending || pending->empty()) {
    return ordered;
  }
  ordered.reserve(pending->size());
  for (const entt::entity entity : *pending) {
    if (registry_.valid(entity)) {
      ordered.push_back(entity);
    }
  }
  // Child-before-parent order: descending depth, tie-break reverse id.
  std::sort(ordered.begin(), ordered.end(),
            [this](entt::entity lhs, entt::entity rhs) {
              const std::uint32_t lhsDepth = depthOf(lhs);
              const std::uint32_t rhsDepth = depthOf(rhs);
              if (lhsDepth != rhsDepth) {
                return lhsDepth > rhsDepth;
              }
              return idOf(lhs) > idOf(rhs);
            });
  return ordered;
}

std::vector<entt::entity> SceneRegistry::collectSubtreeDestroyOrder(
    std::span<const entt::entity> roots) const {
  if (roots.empty()) {
    return {};
  }
  std::unordered_set<entt::entity> visited;
  std::vector<entt::entity> ordered;
  std::vector<entt::entity> stack;
  stack.reserve(roots.size());
  for (const entt::entity root : roots) {
    if (isAlive(root) && visited.insert(root).second) {
      stack.push_back(root);
    }
  }
  while (!stack.empty()) {
    const entt::entity current = stack.back();
    stack.pop_back();
    ordered.push_back(current);
    if (const auto *h = registry_.try_get<HierarchyComponent>(current)) {
      for (const entt::entity child : h->children) {
        if (isAlive(child) && visited.insert(child).second) {
          stack.push_back(child);
        }
      }
    }
  }
  std::sort(ordered.begin(), ordered.end(),
            [this](entt::entity lhs, entt::entity rhs) {
              const std::uint32_t lhsDepth = depthOf(lhs);
              const std::uint32_t rhsDepth = depthOf(rhs);
              if (lhsDepth != rhsDepth) {
                return lhsDepth > rhsDepth;
              }
              return idOf(lhs) > idOf(rhs);
            });
  return ordered;
}

void SceneRegistry::flushDestroyedPhase2(
    std::span<const entt::entity> ordered) {
  bool destroyedAny = false;
  for (const entt::entity entity : ordered) {
    if (!isAlive(entity)) {
      continue;
    }
    if (auto *h = registry_.try_get<HierarchyComponent>(entity)) {
      if (h->parent != entt::null && isAlive(h->parent)) {
        if (auto *parentH = registry_.try_get<HierarchyComponent>(h->parent)) {
          std::erase(parentH->children, entity);
        }
      }
      // Defensively detach any surviving children if a caller passed a partial list.
      for (const entt::entity child : h->children) {
        if (isAlive(child)) {
          if (auto *childH = registry_.try_get<HierarchyComponent>(child)) {
            childH->parent = entt::null;
            childH->depth = 0;
            recomputeSubtreeDepths(child);
          }
        }
      }
      h->parent = entt::null;
      h->children.clear();
    }
    if (const auto *identity = registry_.try_get<IdentityComponent>(entity)) {
      idIndex_.erase(identity->id);
    }
    registry_.destroy(entity);
    destroyedAny = true;
  }
  if (destroyedAny) {
    poolsDirty_ = true;
  }
}

std::size_t SceneRegistry::flushPendingDestroys(
    const std::function<void(std::span<const entt::entity>)>
        &onPhase1Destroy) {
  std::unordered_set<entt::entity> destroyedThisTick;
  std::size_t rounds = 0;
  while (hasPendingDestroys()) {
    if (rounds >= kMaxDestroyFlushRounds) {
      throw Error("resource_limit",
                  "Cascade destruction exceeded 16 rounds per tick");
    }
    ++rounds;
    const auto ordered = collectCascadeDestroyOrder();
    if (onPhase1Destroy) {
      std::vector<entt::entity> phase1Batch;
      phase1Batch.reserve(ordered.size());
      for (const entt::entity entity : ordered) {
        if (destroyedThisTick.insert(entity).second) {
          phase1Batch.push_back(entity);
        }
      }
      if (!phase1Batch.empty()) {
        onPhase1Destroy(phase1Batch);
      }
    }
    flushDestroyedPhase2(ordered);
  }
  return rounds;
}

void SceneRegistry::markPoolsDirty() noexcept { poolsDirty_ = true; }

bool SceneRegistry::poolsDirty() const noexcept { return poolsDirty_; }

void SceneRegistry::syncPoolOrder() {
  registry_.sort<IdentityComponent>(
      [](const IdentityComponent &lhs, const IdentityComponent &rhs) {
        return lhs.id < rhs.id;
      });
  ComponentRegistry::alignPoolsToIdentity(registry_, dimension_);
  poolsDirty_ = false;
}

SceneRegistry SceneRegistry::cloneMutable() const {
  SceneRegistry dst(dimension_);

  // Copy EnTT entity storage INCLUDING exact packed layout, versions, and free list
  // so subsequent createEntity() calls produce identical handles in both registries.
  const auto *srcEntities = registry_.storage<entt::entity>();
  if (srcEntities != nullptr && !srcEntities->empty()) {
    auto &dstEntities = dst.registry_.storage<entt::entity>();
    dstEntities.reserve(srcEntities->size());
    dstEntities.push(srcEntities->data(),
                     srcEntities->data() + srcEntities->size());
    dstEntities.free_list(srcEntities->free_list());
  }

  // Clone component pools in forward packed order (preserves sorted alignment
  // and shares ImmutableAuthoredRef pointers in O(1)).
  ComponentRegistry::clonePools(registry_, dst.registry_, dimension_);

  dst.idIndex_.reserve(idIndex_.size());
  dst.idIndex_ = idIndex_;
  dst.poolsDirty_ = poolsDirty_;
  return dst;
}

} // namespace nodetool::game
