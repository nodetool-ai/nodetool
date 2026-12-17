#pragma once
#include "core/RuntimeTypes.h"
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>
namespace nodetool::game {
// Thread affinity: single simulation thread only.
class SpatialWorld {
public:
  virtual ~SpatialWorld() = default;
  virtual bool is2D() const noexcept { return false; }
  virtual void stepTyped(const std::map<std::string, MovementIntent> &intents) = 0;
  virtual void commandTyped(const PhysicsCommand &command) = 0;
  virtual void reconcileTyped(std::span<const RuntimeEntity> entities) = 0;
  virtual std::vector<SpatialEntityState> entitiesTyped() const = 0;
  virtual std::vector<ContactEvent> contactsTyped() const = 0;
  virtual SpatialQueryResult queryTyped(const SpatialQuery &query) const = 0;
  virtual PhysicsSnapshot snapshotTyped() const = 0;
  virtual void restoreTyped(const PhysicsSnapshot &saved) = 0;

  virtual void applyTorqueTyped(const std::string &entityId, const Vec3 &torque);
  virtual void setAngularVelocityTyped(const std::string &entityId, const Vec3 &omega);
  virtual std::optional<Vec3> angularVelocityTyped(const std::string &entityId) const;
  virtual void setJointsTyped(std::span<const schema::NativeGameJoint3D> joints);
};
std::unique_ptr<SpatialWorld> makeSpatialWorldTyped(
    std::span<const RuntimeEntity> entities,
    bool is2D,
    schema::NativeGame2dVector gravity = {0.0, -9.81},
    double tickRate = 60.0,
    Vec3 gravity3d = {0.0, -9.81, 0.0},
    std::span<const schema::NativeGamePhysicsMaterial> materials = {},
    std::span<const schema::NativeGameJoint3D> joints = {});
} // namespace nodetool::game
