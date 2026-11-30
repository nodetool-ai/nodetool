#pragma once
#include "physics/SpatialWorld.h"
#include <map>
#include <memory>
#include <span>
#include <string>
#include <vector>
namespace nodetool::game {
// Thread affinity: single simulation thread only (not thread-safe).
class World2D final : public SpatialWorld {
public:
  explicit World2D(std::span<const RuntimeEntity2D> entities,
                   schema::NativeGame2dVector gravity = {0.0, 0.0},
                   double tickRate = 60.0);
  explicit World2D(const Json &entities, Json gravity = {{"x", 0}, {"y", 0}},
                   double tickRate = 60);
  ~World2D() override;
  bool is2D() const noexcept override { return true; }

  void stepTyped(const std::map<std::string, MovementIntent> &intents) override;
  void commandTyped(const PhysicsCommand &command) override;
  void reconcileTyped(std::span<const RuntimeEntity> entities) override;
  std::vector<SpatialEntityState> entitiesTyped() const override;
  std::vector<ContactEvent> contactsTyped() const override;
  SpatialQueryResult queryTyped(const SpatialQuery &query) const override;
  PhysicsSnapshot snapshotTyped() const override;
  void restoreTyped(const PhysicsSnapshot &saved) override;

  void step(const Json &intents) override;
  void command(const Json &command) override;
  void reconcile(const Json &entities) override;
  Json entities() const override;
  Json contacts() const override;
  Json query(const Json &command) const override;
  Json snapshot() const override;
  void restore(const Json &saved) override;

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};
} // namespace nodetool::game
