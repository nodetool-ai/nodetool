#pragma once
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <map>
#include <memory>
#include <span>
#include <string>
#include <vector>
namespace nodetool::game {
class SpatialWorld {
public:
  virtual ~SpatialWorld() = default;
  // Legacy JSON boundary interface (removed in Wave 4 once Session switches to typed methods).
  virtual void step(const Json &intents) = 0;
  virtual void command(const Json &command) = 0;
  virtual void reconcile(const Json &entities) = 0;
  virtual Json entities() const = 0;
  virtual Json contacts() const = 0;
  virtual Json query(const Json &command) const = 0;
  virtual Json snapshot() const = 0;
  virtual void restore(const Json &saved) = 0;

  // Frozen Wave 0 typed interface implemented by Wave 1D (Physics3D) and Wave 1E (Physics2D).
  virtual bool is2D() const noexcept { return false; }
  virtual void stepTyped(const std::map<std::string, MovementIntent> &intents);
  virtual void commandTyped(const PhysicsCommand &command);
  virtual void reconcileTyped(std::span<const RuntimeEntity> entities);
  virtual std::vector<SpatialEntityState> entitiesTyped() const;
  virtual std::vector<ContactEvent> contactsTyped() const;
  virtual SpatialQueryResult queryTyped(const SpatialQuery &query) const;
  virtual PhysicsSnapshot snapshotTyped() const;
  virtual void restoreTyped(const PhysicsSnapshot &saved);
};
std::unique_ptr<SpatialWorld> makeSpatialWorld(const Json &entities,
    const std::string &dimension, const Json &gravity = Json{{"x", 0}, {"y", 0}},
    double tickRate = 60);
std::unique_ptr<SpatialWorld> makeSpatialWorldTyped(
    std::span<const RuntimeEntity> entities,
    bool is2D,
    schema::NativeGame2dVector gravity = {0.0, -9.81},
    double tickRate = 60.0);
}
