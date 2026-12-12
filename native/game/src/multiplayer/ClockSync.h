#pragma once
// Thread affinity: single client loop thread only.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include <cstddef>
#include <cstdint>
#include <deque>

namespace nodetool::game::multiplayer {

// Estimates authoritative server clock offset, RTT, and jitter from Ping/Pong exchanges
// using a bounded median filter + EWMA smoothing.
// Thread affinity: single client loop thread only.
class ClockSync {
public:
  static constexpr std::size_t kMaxSamples = 16;

  void reset() noexcept;

  // Initializes an approximate offset from JoinAccept or initial Snapshot before first Pong.
  void bootstrapFromServerTime(std::uint64_t serverTimeMs, std::uint64_t clientNowMs) noexcept;

  // Incorporates a Ping/Pong round-trip sample. Rejects invalid inverted timestamps.
  void recordPong(std::uint64_t clientSendMs, std::uint64_t serverTimeMs,
                  std::uint64_t clientRecvMs) noexcept;

  bool hasSync() const noexcept { return hasSync_; }
  std::size_t sampleCount() const noexcept { return pongCount_; }
  double rttMs() const noexcept { return rttMs_; }
  double jitterMs() const noexcept { return jitterMs_; }
  double serverOffsetMs() const noexcept { return offsetMs_; }

  // Returns estimated current authoritative server time in milliseconds for a given local clock.
  double estimatedServerTimeMs(std::uint64_t clientNowMs) const noexcept;

private:
  struct Sample {
    double rttMs = 0.0;
    double offsetMs = 0.0;
  };

  bool hasSync_ = false;
  std::size_t pongCount_ = 0;
  double rttMs_ = 0.0;
  double jitterMs_ = 0.0;
  double offsetMs_ = 0.0;
  std::deque<Sample> samples_;
};

} // namespace nodetool::game::multiplayer
