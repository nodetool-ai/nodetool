#pragma once
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <atomic>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <vector>

namespace nodetool::game::player {
struct InputState {
  std::mutex mutex;
  std::map<std::string, bool> actions;
  std::set<std::string> heldActions;
  std::set<std::string> pendingPhysicalPresses;
  std::vector<TickInput> recordedTyped;
  std::vector<Json> recorded;
  bool recording = false;
  bool lookEnabled = false;
  double lookX = 0, lookY = 0;
  std::atomic<bool> paused = false;
};
inline TickInput consumeInputTyped(InputState &state) {
  std::scoped_lock lock(state.mutex);
  TickInput result;
  result.actions = state.actions;
  // A physical tap can finish between ticks without changing current held state.
  for (const auto &action : state.pendingPhysicalPresses) {
    result.actions[action] = true;
  }
  if (state.lookEnabled) {
    result.look =
        schema::NativeGame2dVector{.x = state.lookX, .y = state.lookY};
    state.lookX = 0;
    state.lookY = 0;
  }
  if (state.recording) {
    if (state.recordedTyped.size() >= 1'000'000) {
      throw Error("resource_limit", "Input recording exceeds frame budget");
    }
    state.recordedTyped.push_back(result);
  }
  state.pendingPhysicalPresses.clear();
  for (auto &[key, value] : state.actions) {
    if (key != "left" && key != "right" && key != "forward" &&
        key != "backward" && !state.heldActions.contains(key)) {
      value = false;
    }
  }
  return result;
}
inline void setPhysicalActions(InputState &state,
                               const std::vector<std::string> &actions,
                               bool pressed) {
  std::scoped_lock lock(state.mutex);
  for (const auto &action : actions) {
    state.actions[action] = pressed;
    if (pressed) {
      const bool newlyHeld = state.heldActions.insert(action).second;
      if (newlyHeld && !state.paused.load()) {
        state.pendingPhysicalPresses.insert(action);
      }
    } else {
      state.heldActions.erase(action);
    }
  }
}
inline void togglePause(InputState &state) {
  std::scoped_lock lock(state.mutex);
  state.paused = !state.paused.load();
  if (state.paused.load()) {
    state.pendingPhysicalPresses.clear();
  }
}
inline void addLookTyped(InputState &state, double x, double y) {
  if (!state.paused.load()) {
    std::scoped_lock lock(state.mutex);
    state.lookX += x;
    state.lookY += y;
  }
}
inline void setActionValuesTyped(InputState &state,
                                 const std::map<std::string, bool> &actions) {
  std::scoped_lock lock(state.mutex);
  for (const auto &[key, value] : actions) {
    state.actions[key] = value;
  }
}

// --- Legacy JSON boundary wrappers (retained for PlayerInputTest) ---

inline Json consumeInput(InputState &state) {
  std::scoped_lock lock(state.mutex);
  Json actions = Json::object();
  for (const auto &[key, value] : state.actions) {
    actions[key] = value;
  }
  // A physical tap can finish between ticks without changing current held state.
  for (const auto &action : state.pendingPhysicalPresses) {
    actions[action] = true;
  }
  Json result = {{"actions", std::move(actions)}};
  if (state.lookEnabled) {
    result["look"] = {{"x", state.lookX}, {"y", state.lookY}};
    state.lookX = 0;
    state.lookY = 0;
  }
  if (state.recording) {
    if (state.recorded.size() >= 1'000'000) {
      throw Error("resource_limit", "Input recording exceeds frame budget");
    }
    state.recorded.push_back(result);
  }
  state.pendingPhysicalPresses.clear();
  for (auto &[key, value] : state.actions) {
    if (key != "left" && key != "right" && key != "forward" &&
        key != "backward" && !state.heldActions.contains(key)) {
      value = false;
    }
  }
  return result;
}
inline void addLook(InputState &state, const Json &look) {
  addLookTyped(state, look.at("x").get<double>(), look.at("y").get<double>());
}
inline void setActionValues(InputState &state, const Json &actions) {
  std::map<std::string, bool> typed;
  for (const auto &[key, value] : actions.items()) {
    if (value.is_boolean()) {
      typed[key] = value.get<bool>();
    }
  }
  setActionValuesTyped(state, typed);
}
} // namespace nodetool::game::player
