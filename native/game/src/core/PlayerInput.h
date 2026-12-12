#pragma once
#include "core/RuntimeTypes.h"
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

/** Build a sequenced per-player input frame from action booleans and an optional look impulse. */
inline PlayerInputFrame playerInputFrameTyped(
    PlayerId playerId, std::uint32_t sequence, const std::map<std::string, bool> &actions,
    bool is2D, std::optional<schema::NativeGame2dVector> look = std::nullopt) {
  PlayerInputFrame frame;
  frame.playerId = playerId;
  frame.sequence = sequence;
  frame.input = movementInputTyped(actions, is2D);
  frame.input.look = look;
  return frame;
}
} // namespace nodetool::game
