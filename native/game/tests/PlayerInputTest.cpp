#include "player/PlayerInput.h"
#include "core/PlayerInput.h"
#include <array>
#include <iostream>
#include <thread>
using namespace nodetool::game;
using namespace nodetool::game::player;
namespace {
void require(bool value, const char *message) {
  if (!value) { throw std::runtime_error(message); }
}
bool action(const TickInput &packet, const char *name) {
  const auto it = packet.actions.find(name);
  return it != packet.actions.end() && it->second;
}
void quickTap(const std::vector<std::string> &aliases) {
  InputState state;
  state.recording = true;
  setPhysicalActions(state, aliases, true);
  setPhysicalActions(state, aliases, false);
  const auto first = consumeInputTyped(state), second = consumeInputTyped(state);
  for (const auto &name : aliases) {
    require(first.actions.at(name) == true, "Physical tap disappeared before consumption");
    require(second.actions.at(name) == false, "Physical tap repeated after consumption");
    require(state.actions.at(name) == false && !state.heldActions.contains(name), "Pulse changed physical held state");
  }
  require(state.recordedTyped == std::vector<TickInput>{first, second}, "Recording differs from consumed packets");
  require(!first.look.has_value() && !first.move.has_value() && first.extras.empty(), "Action packet shape changed");
}
void quickStart() { quickTap({"start"}); }
void quickJump() { quickTap({"jump"}); }
void quickMovementAliases() { quickTap({"forward", "accelerate"}); }
void heldAndReleased() {
  InputState state;
  setPhysicalActions(state, {"jump"}, true);
  require(action(consumeInputTyped(state), "jump"), "Initial physical press missing");
  require(action(consumeInputTyped(state), "jump"), "Held action was not retained");
  setPhysicalActions(state, {"jump"}, true);
  setPhysicalActions(state, {"jump"}, false);
  require(!action(consumeInputTyped(state), "jump"), "Repeated press while held created a new release pulse");
  require(!action(consumeInputTyped(state), "jump"), "Physical release was not retained");
}
void straddledTapAndMovement() {
  InputState state;
  setPhysicalActions(state, {"forward", "accelerate"}, true);
  const auto pressed = consumeInputTyped(state);
  require(action(pressed, "forward") && action(pressed, "accelerate"), "Aliases were not pressed together");
  setPhysicalActions(state, {"forward", "accelerate"}, false);
  const auto released = consumeInputTyped(state);
  require(!action(released, "forward") && !action(released, "accelerate"), "Movement aliases did not release together");
  const auto move2d = movementInputTyped(released.actions, true);
  const auto *vec2d = move2d.move ? std::get_if<schema::NativeGame2dVector>(&*move2d.move) : nullptr;
  require(vec2d != nullptr && vec2d->y == 0.0, "2D movement remained held");
  const auto move3d = movementInputTyped(released.actions, false);
  const auto *vec3d = move3d.move ? std::get_if<Vec3>(&*move3d.move) : nullptr;
  require(vec3d != nullptr && (*vec3d)[2] == 0.0, "3D movement remained held");
}
void hudLookAndRecording() {
  InputState state;
  state.recording = true; state.lookEnabled = true;
  setActionValuesTyped(state, {{"start", true}});
  addLookTyped(state, 2.0, -3.0);
  addLookTyped(state, 5.0, 1.0);
  const auto first = consumeInputTyped(state), second = consumeInputTyped(state);
  require(action(first, "start") && !action(second, "start"), "HUD pulse changed");
  require(first.look.has_value() && first.look->x == 7.0 && first.look->y == -2.0, "Look deltas did not accumulate");
  require(second.look.has_value() && second.look->x == 0.0 && second.look->y == 0.0, "Look deltas repeated");
  require(state.recordedTyped == std::vector<TickInput>{first, second}, "Look/recording packet changed");
}
void pausedTapsAreNotQueued() {
  InputState state;
  togglePause(state);
  require(state.paused.load() && state.actions.empty(), "Host pause became a gameplay action");
  setPhysicalActions(state, {"start"}, true);
  setPhysicalActions(state, {"start"}, false);
  togglePause(state);
  require(!state.paused.load() && !action(consumeInputTyped(state), "start"), "Paused tap was queued across resume");
  setPhysicalActions(state, {"start"}, true);
  togglePause(state);
  setPhysicalActions(state, {"start"}, false);
  togglePause(state);
  require(!action(consumeInputTyped(state), "start"), "Pause did not cancel an unstaged press");
}
void hostPausePreservesHeldAndLookState() {
  InputState state;
  state.lookEnabled = true;
  setPhysicalActions(state, {"forward"}, true);
  addLookTyped(state, 3.0, 4.0);
  togglePause(state);
  addLookTyped(state, 90.0, 80.0);
  require(state.actions.at("forward") == true && state.heldActions.contains("forward"), "Host pause changed current held state");
  togglePause(state);
  const auto resumed = consumeInputTyped(state);
  require(action(resumed, "forward") && resumed.look.has_value() && resumed.look->x == 3.0 && resumed.look->y == 4.0, "Host pause changed held/look behavior");
  setPhysicalActions(state, {"forward"}, false);
  require(!action(consumeInputTyped(state), "forward"), "Movement did not release after host resume");
}
void recordingBudgetRetained() {
  InputState state;
  state.recording = true;
  state.recordedTyped.resize(1'000'000);
  bool rejected = false;
  try { consumeInputTyped(state); } catch (const Error &error) { rejected = error.code == "resource_limit"; }
  require(rejected && state.recordedTyped.size() == 1'000'000, "Recording frame cap changed");
}
void aliasBatchIsAtomic() {
  InputState state;
  setPhysicalActions(state, {"forward", "accelerate"}, false);
  std::atomic<bool> finished = false;
  std::jthread producer([&] {
    for (int i = 0; i < 1000; ++i) {
      setPhysicalActions(state, {"forward", "accelerate"}, true);
      setPhysicalActions(state, {"forward", "accelerate"}, false);
    }
    finished = true;
  });
  bool consistent = true;
  do {
    const auto packet = consumeInputTyped(state);
    consistent = consistent && action(packet, "forward") == action(packet, "accelerate");
  } while (!finished.load());
  producer.join();
  require(consistent, "Consumer observed a partial alias update");
}
void movementInputTypedMatchesContract() {
  const std::map<std::string, bool> actions3d{{"right", true}, {"forward", true}, {"jump", true}};
  const TickInput tick3d = movementInputTyped(actions3d, false);
  require(tick3d.jump && tick3d.actions == actions3d && tick3d.move.has_value(),
          "Typed 3D movement input dropped actions or jump");
  const auto *move3d = std::get_if<Vec3>(&*tick3d.move);
  require(move3d != nullptr && *move3d == Vec3{1.0, 0.0, -1.0},
          "Typed 3D movement vector mismatch");

  const std::map<std::string, bool> actions2d{{"left", true}, {"backward", true}, {"jump", false}};
  const TickInput tick2d = movementInputTyped(actions2d, true);
  require(!tick2d.jump && tick2d.actions == actions2d && tick2d.move.has_value(),
          "Typed 2D movement input dropped actions or jump");
  const auto *move2d = std::get_if<schema::NativeGame2dVector>(&*tick2d.move);
  require(move2d != nullptr && move2d->x == -1.0 && move2d->y == -1.0,
          "Typed 2D movement vector mismatch");

  const std::map<std::string, bool> released{{"forward", false}, {"backward", false}, {"left", false}, {"right", false}};
  const TickInput zero2d = movementInputTyped(released, true);
  const auto *zeroMove2d = std::get_if<schema::NativeGame2dVector>(&*zero2d.move);
  require(zeroMove2d != nullptr && zeroMove2d->x == 0.0 && zeroMove2d->y == 0.0,
          "Typed 2D movement remained held");
  const TickInput zero3d = movementInputTyped(released, false);
  const auto *zeroMove3d = std::get_if<Vec3>(&*zero3d.move);
  require(zeroMove3d != nullptr && *zeroMove3d == Vec3{0.0, 0.0, 0.0},
          "Typed 3D movement remained held");
}
}
int main() {
  const std::array cases{
      std::pair{"quick-start", &quickStart}, std::pair{"quick-jump", &quickJump},
      std::pair{"quick-movement-aliases", &quickMovementAliases},
      std::pair{"held-release-no-extra-edge", &heldAndReleased},
      std::pair{"straddled-movement-release", &straddledTapAndMovement},
      std::pair{"hud-look-recording", &hudLookAndRecording},
      std::pair{"paused-taps", &pausedTapsAreNotQueued},
      std::pair{"host-pause-held-look", &hostPausePreservesHeldAndLookState},
      std::pair{"recording-cap", &recordingBudgetRetained},
      std::pair{"atomic-alias-batch", &aliasBatchIsAtomic},
      std::pair{"movement-input-typed", &movementInputTypedMatchesContract}};
  int failed = 0;
  for (const auto &[name, test] : cases) {
    try { test(); std::cout << "PASS " << name << '\n'; }
    catch (const std::exception &error) { ++failed; std::cerr << "FAIL " << name << ": " << error.what() << '\n'; }
  }
  std::cout << cases.size() - failed << " passed, " << failed << " failed\n";
  return failed ? 1 : 0;
}
