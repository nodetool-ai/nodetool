#include "World.h"
#include "boundary/RuntimeJsonCodec.h"
#include <map>
#include <vector>
namespace nodetool::game {
namespace {
std::vector<RuntimeEntity3D> decodeEntities3D(const Json &entities) {
  std::vector<RuntimeEntity3D> out;
  out.reserve(entities.size());
  for (const auto &e : entities) {
    out.push_back(boundary::runtimeEntity3DFromJson(e));
  }
  return out;
}
} // namespace

// Emit the polymorphic spatial boundary with RTTI while Jolt stays RTTI-free.
PhysicsWorld::~PhysicsWorld() = default;

PhysicsWorld::PhysicsWorld(const Json &entities)
    : PhysicsWorld(std::span<const RuntimeEntity3D>(decodeEntities3D(entities))) {}

void PhysicsWorld::step(const Json &intents) {
  std::map<std::string, MovementIntent> typed;
  if (intents.is_object()) {
    for (const auto &[id, value] : intents.items()) {
      typed.emplace(id, boundary::movementIntentFromJson(value, false));
    }
  }
  stepTyped(typed);
}

void PhysicsWorld::command(const Json &command) {
  commandTyped(boundary::physicsCommandFromJson(command, false));
}

void PhysicsWorld::reconcile(const Json &entities) {
  std::vector<RuntimeEntity> typed;
  typed.reserve(entities.size());
  for (const auto &e : entities) {
    typed.emplace_back(boundary::runtimeEntity3DFromJson(e));
  }
  reconcileTyped(typed);
}

Json PhysicsWorld::entities() const {
  const auto states = entitiesTyped();
  Json result = Json::array();
  for (const auto &state : states) {
    result.push_back(boundary::spatialEntityStateToJson(state));
  }
  return result;
}

Json PhysicsWorld::contacts() const {
  const auto list = contactsTyped();
  Json result = Json::array();
  for (const auto &ev : list) {
    result.push_back({{"a", ev.a}, {"b", ev.b}, {"sensor", ev.sensor}});
  }
  return result;
}

Json PhysicsWorld::query(const Json &command) const {
  if (!command.is_object() || !command.contains("queryId") ||
      !command.contains("origin") || !command.at("origin").is_array() ||
      command.at("origin").size() != 3 ||
      !command.contains("direction") || !command.at("direction").is_array() ||
      command.at("direction").size() != 3) {
    throw Error("command_error",
                "Raycast query requires queryId, 3D origin, and 3D direction");
  }
  auto q = boundary::spatialQueryFromJson(command, false);
  q.ownerId.clear();
  return boundary::spatialQueryResultToJson(queryTyped(q));
}
} // namespace nodetool::game
