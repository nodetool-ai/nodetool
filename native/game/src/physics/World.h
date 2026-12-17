#pragma once
#include "physics/SpatialWorld.h"
#include <memory>
#include <span>
namespace nodetool::game {
// Thread affinity: single simulation thread only.
class PhysicsWorld final : public SpatialWorld {
public:
  explicit PhysicsWorld(
      std::span<const RuntimeEntity3D> entities,
      Vec3 gravity = {0.0, -9.81, 0.0},
      std::span<const schema::NativeGamePhysicsMaterial> materials = {},
      std::span<const schema::NativeGameJoint3D> joints = {});
  ~PhysicsWorld() override;
  PhysicsWorld(PhysicsWorld &&) noexcept;
  PhysicsWorld &operator=(PhysicsWorld &&) noexcept;

  // Typed SpatialWorld interface (Jolt simulation without JSON on the hot path).
  void stepTyped(const std::map<std::string, MovementIntent> &intents) override;
  void commandTyped(const PhysicsCommand &command) override;
  void reconcileTyped(std::span<const RuntimeEntity> entities) override;
  std::vector<SpatialEntityState> entitiesTyped() const override;
  std::vector<ContactEvent> contactsTyped() const override;
  SpatialQueryResult queryTyped(const SpatialQuery &query) const override;
  PhysicsSnapshot snapshotTyped() const override;
  void restoreTyped(const PhysicsSnapshot &saved) override;

  void applyTorqueTyped(const std::string &entityId, const Vec3 &torque) override;
  void setAngularVelocityTyped(const std::string &entityId, const Vec3 &omega) override;
  std::optional<Vec3> angularVelocityTyped(const std::string &entityId) const override;
  void setJointsTyped(std::span<const schema::NativeGameJoint3D> joints) override;

private:
  struct Impl;
  struct ImplDeleter { void operator()(Impl *impl) const noexcept; };
  std::unique_ptr<Impl, ImplDeleter> impl_;
};
} // namespace nodetool::game
