#pragma once
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <map>
#include <string>
namespace nodetool::game {
/** Player and editor keyboard actions use the same dimensional movement contract. */
inline TickInput movementInputTyped(const std::map<std::string, bool> &actions, bool is2D) {
  const auto pressed = [&](const char *key) {
    const auto it = actions.find(key);
    return it != actions.end() && it->second;
  };
  TickInput result;
  result.actions = actions;
  result.jump = pressed("jump");
  const double horizontal = static_cast<double>(int(pressed("right")) - int(pressed("left")));
  if (is2D) {
    schema::NativeGame2dVector move;
    move.x = horizontal;
    move.y = static_cast<double>(int(pressed("forward")) - int(pressed("backward")));
    result.move = move;
  } else {
    const double depth = static_cast<double>(int(pressed("backward")) - int(pressed("forward")));
    result.move = Vec3{horizontal, 0.0, depth};
  }
  return result;
}
inline Json movementInput(const Json &actions, const std::string &dimension) {
  const auto pressed = [&](const char *key) { return actions.value(key, false); };
  Json result = {{"actions", actions}, {"jump", pressed("jump")}};
  const auto horizontal = int(pressed("right")) - int(pressed("left"));
  if (dimension == "2d") {
    result["move"] = {{"x", horizontal}, {"y", int(pressed("forward")) - int(pressed("backward"))}};
  } else {
    result["move"] = {horizontal, 0, int(pressed("backward")) - int(pressed("forward"))};
  }
  return result;
}
} // namespace nodetool::game
