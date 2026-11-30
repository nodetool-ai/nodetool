#include "SpatialWorld.h"
#include "World.h"
#include "World2D.h"
namespace nodetool::game {
std::unique_ptr<SpatialWorld> makeSpatialWorld(const Json &entities,
    const std::string &dimension, const Json &gravity, double tickRate) {
  if (dimension == "2d") {
    return std::make_unique<World2D>(entities, gravity, tickRate);
  }
  if (dimension == "3d") {
    return std::make_unique<PhysicsWorld>(entities);
  }
  throw Error("validation_error", "Unsupported spatial dimension");
}

std::unique_ptr<SpatialWorld> makeSpatialWorldTyped(
    std::span<const RuntimeEntity> entities,
    bool is2D,
    schema::NativeGame2dVector gravity,
    double tickRate) {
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
    return std::make_unique<PhysicsWorld>(std::span<const RuntimeEntity3D>(typed3d));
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
}
