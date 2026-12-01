#pragma once
// Thread affinity: single simulation thread only (never accessed from Qt GUI or render threads).

#include "scene/RuntimeComponents.h"
#include <cstddef>
#include <cstdint>
#include <entt/entt.hpp>
#include <functional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace nodetool::game {

// Thread affinity: single simulation thread only (never accessed from Qt GUI or render threads).
class SceneRegistry {
public:
  static constexpr std::size_t kMaxDestroyFlushRounds = 16;

  explicit SceneRegistry(SceneDimension dimension);
  ~SceneRegistry() = default;

  SceneRegistry(const SceneRegistry &) = delete;
  SceneRegistry &operator=(const SceneRegistry &) = delete;
  SceneRegistry(SceneRegistry &&) noexcept = default;
  SceneRegistry &operator=(SceneRegistry &&) noexcept = default;

  SceneDimension dimension() const noexcept;
  entt::registry &raw() noexcept;
  const entt::registry &raw() const noexcept;

  entt::entity createEntity(std::string id, std::string name = "Entity");
  entt::entity findById(std::string_view id) const noexcept;
  std::string_view idOf(entt::entity entity) const noexcept;
  bool isAlive(entt::entity entity) const noexcept;
  bool isValid(entt::entity entity) const noexcept; // alive && !PendingDestroyTag
  std::size_t liveCount() const noexcept;

  void setParent(entt::entity child, entt::entity parent);
  void detachParent(entt::entity child);
  entt::entity parentOf(entt::entity entity) const noexcept;
  std::span<const entt::entity> childrenOf(entt::entity entity) const noexcept;
  std::uint32_t depthOf(entt::entity entity) const noexcept;

  // Two-phase 16-round cascade destruction (iterative, no recursion).
  void markPendingDestroy(entt::entity root);
  bool hasPendingDestroys() const noexcept;
  std::vector<entt::entity> collectCascadeDestroyOrder() const;
  std::vector<entt::entity>
  collectSubtreeDestroyOrder(std::span<const entt::entity> roots) const;
  void flushDestroyedPhase2(std::span<const entt::entity> ordered);

  // Drives up to kMaxDestroyFlushRounds of Phase 1 -> Phase 2 destruction.
  // Throws Error("resource_limit", ...) if pending destroys remain after 16 rounds.
  // Returns the number of rounds executed.
  std::size_t flushPendingDestroys(
      const std::function<void(std::span<const entt::entity>)>
          &onPhase1Destroy = {});

  void markPoolsDirty() noexcept;
  bool poolsDirty() const noexcept;
  void syncPoolOrder();

  SceneRegistry cloneMutable() const;

private:
  struct TransparentStringHash {
    using is_transparent = void;
    std::size_t operator()(std::string_view sv) const noexcept {
      return std::hash<std::string_view>{}(sv);
    }
    std::size_t operator()(const std::string &s) const noexcept {
      return std::hash<std::string_view>{}(s);
    }
  };

  void recomputeSubtreeDepths(entt::entity root);

  SceneDimension dimension_;
  entt::registry registry_;
  std::unordered_map<std::string, entt::entity, TransparentStringHash,
                     std::equal_to<>>
      idIndex_;
  bool poolsDirty_ = false;
};

} // namespace nodetool::game
