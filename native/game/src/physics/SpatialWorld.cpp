#include "SpatialWorld.h"
#include "World.h"
#include "World2D.h"
#include "core/Error.h"
namespace nodetool::game {
void SpatialWorld::applyTorqueTyped(const std::string &, const Vec3 &) {
  throw Error("command_error", "Torque is only supported in 3D physics worlds");
}

void SpatialWorld::setAngularVelocityTyped(const std::string &, const Vec3 &) {
  throw Error("command_error", "Angular velocity is only supported in 3D physics worlds");
}

std::optional<Vec3> SpatialWorld::angularVelocityTyped(const std::string &) const {
  return std::nullopt;
}

void SpatialWorld::setJointsTyped(std::span<const schema::NativeGameJoint3D>) {
  throw Error("command_error", "3D joints are only supported in 3D physics worlds");
}

std::unique_ptr<SpatialWorld> makeSpatialWorldTyped(
    std::span<const RuntimeEntity> entities,
    bool is2D,
    schema::NativeGame2dVector gravity,
    double tickRate,
    Vec3 gravity3d,
    std::span<const schema::NativeGamePhysicsMaterial> materials,
    std::span<const schema::NativeGameJoint3D> joints) {
  if (!is2D) {
    std::vector<RuntimeEntity3D> typed3d;
    typed3d.reserve(entities.size());
    for (const auto &e : entities) {
      const auto *e3d = std::get_if<RuntimeEntity3D>(&e);
      if (!e3d) {
        throw Error("validation_error", "3D spatial world requires 3D entities");
      }
      typed3d.push_back(*e3d);
    }
    return std::make_unique<PhysicsWorld>(
        std::span<const RuntimeEntity3D>(typed3d), gravity3d, materials, joints);
  }
  std::vector<RuntimeEntity2D> typed2d;
  typed2d.reserve(entities.size());
  for (const auto &e : entities) {
    const auto *e2d = std::get_if<RuntimeEntity2D>(&e);
    if (!e2d) {
      throw Error("validation_error", "2D spatial world requires 2D entities");
    }
    typed2d.push_back(*e2d);
  }
  return std::make_unique<World2D>(std::span<const RuntimeEntity2D>(typed2d), gravity, tickRate);
}
} // namespace nodetool::game
