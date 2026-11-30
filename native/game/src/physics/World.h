#pragma once
#include "physics/SpatialWorld.h"
#include <memory>
#include <span>
namespace nodetool::game {
class PhysicsWorld final : public SpatialWorld {
public:
  explicit PhysicsWorld(const Json &entities);
  explicit PhysicsWorld(std::span<const RuntimeEntity3D> entities);
  ~PhysicsWorld() override;
  PhysicsWorld(PhysicsWorld &&) noexcept;
  PhysicsWorld &operator=(PhysicsWorld &&) noexcept;

  // Legacy JSON boundary wrappers delegating to the typed interface.
  void step(const Json &intents) override;
  void command(const Json &command) override;
  void reconcile(const Json &entities) override;
  Json entities() const override;
  Json contacts() const override;
  Json query(const Json &command) const override;
  Json snapshot() const override;
  void restore(const Json &saved) override;

  // Typed SpatialWorld interface (Jolt simulation without JSON on the hot path).
  void stepTyped(const std::map<std::string, MovementIntent> &intents) override;
  void commandTyped(const PhysicsCommand &command) override;
  void reconcileTyped(std::span<const RuntimeEntity> entities) override;
  std::vector<SpatialEntityState> entitiesTyped() const override;
  std::vector<ContactEvent> contactsTyped() const override;
  SpatialQueryResult queryTyped(const SpatialQuery &query) const override;
  PhysicsSnapshot snapshotTyped() const override;
  void restoreTyped(const PhysicsSnapshot &saved) override;

private:
  struct Impl;
  struct ImplDeleter { void operator()(Impl *impl) const noexcept; };
  std::unique_ptr<Impl, ImplDeleter> impl_;
};
} // namespace nodetool::game
