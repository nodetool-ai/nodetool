#pragma once
#include "multiplayer/MultiplayerClient.h"
#include <array>
#include <string>

namespace nodetool::game::player {

// Thread affinity: one desktop client loop. No pose state is sent to the server.
class BlacksiteCup {
public:
  BlacksiteCup(const schema::NativeGame3dDocument &doc, multiplayer::ClientPredictorConfig &config);
  void input(std::array<float, 3> &move, double yaw, bool scores);
  void present(schema::NativeFrame &frame, const multiplayer::PresentationView &view);

private:
  struct Pose {
    std::array<float, 3> previous{};
    float stride = 0;
    float yaw = 0;
    bool initialized = false;
    int shot = 0;
    int health = 0;
    std::int64_t flashTick = -100;
    std::int64_t explosionTick = -100;
    std::array<float, 3> explosionPosition{};
  };
  schema::NativeGameUiFrame hud_;
  std::array<Pose, 6> poses_{};
  std::array<std::string, 6> names_{};
  bool initialized_ = false;
  bool scores_ = false;
  bool canMove_ = false;
  int health_ = 100;
  int reload_ = 0;
  int hit_ = 0;
  int phase_ = 0;
  std::int64_t effectTick_ = 0;
  std::int64_t damageUntil_ = 0;
  std::int64_t confirmUntil_ = 0;
};

} // namespace nodetool::game::player
