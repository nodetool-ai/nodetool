#pragma once
#include "assets/PreparedAssets.h"
#include "audio/Audio.h"
#include "core/RuntimeTypes.h"
#include <map>
#include <vector>
namespace nodetool::game {
// Owned by the player simulation host thread. Device callback only reads PCM.
class PlayerAudio {
public:
  PlayerAudio(PreparedAssets &assets, const schema::NativeGameDocument &document,
              bool nullDevice);
  void consumeFrameTyped(const schema::NativeFrame &frame);
  // Client ticks continue between authoritative snapshots. Local simulation
  // ticks advance only after a new committed frame.
  enum class Clock { Simulation, Client };
  std::vector<float> mixTick(Clock clock = Clock::Simulation);
  PlayerAudioReport reportTyped() const;

private:
  std::map<std::string, std::uint32_t> sampleRates_;
  AudioMixer mixer_;
  AudioDevice device_;
  std::uint64_t generation_ = 0, tick_ = 0;
  bool initialized_ = false, pending_ = false;
  bool is2D_ = false;
  std::vector<PlayerAudioDiagnostic> diagnostics_;
  void loadAudioAsset(PreparedAssets &assets, const std::string &id);
  void diagnostic(const std::string &message);
};
} // namespace nodetool::game
