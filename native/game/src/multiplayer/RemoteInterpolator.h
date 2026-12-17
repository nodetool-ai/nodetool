#pragma once
// Thread affinity: single client loop thread only.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "network/Protocol.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <optional>
#include <string>

namespace nodetool::game::multiplayer {

struct RemoteInterpolatorConfig {
  std::uint16_t snapshotRateHz = 20;
  std::size_t maxSamplesPerEntity = 32;
  double staleFreezeMs = 500.0; // Freeze and flag baseline request when history exceeds this age
};

struct InterpolatedPose {
  std::uint32_t handle = 0;
  std::uint32_t generation = 0;
  std::string entityId;
  std::array<float, 3> position{0.0f, 0.0f, 0.0f};
  std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> scale{1.0f, 1.0f, 1.0f};
  std::array<float, 3> linearVelocity{0.0f, 0.0f, 0.0f};
  std::array<float, 3> angularVelocity{0.0f, 0.0f, 0.0f};
  bool extrapolated = false;
  bool frozenStale = false;
};

// Buffers bounded authoritative snapshot history per remote entity (epoch, handle, generation),
// renders 2 snapshot intervals behind estimated server time (100 ms at 20 Hz), caps extrapolation
// at 1 interval (50 ms), and flags baseline recovery if history becomes stale/unusable.
// Thread affinity: single client loop thread only.
class RemoteInterpolator {
public:
  explicit RemoteInterpolator(RemoteInterpolatorConfig config = {});

  void setSnapshotRate(std::uint16_t snapshotRateHz) noexcept;
  void setEpoch(std::uint32_t newEpoch);
  void clear();

  // Pushes an authoritative entity sample for (epoch, handle, generation).
  // Ignores stale epochs and stale generations; resets history when a handle's generation bumps.
  bool pushSample(std::uint32_t epoch, std::uint64_t serverTimeMs,
                  const net::ReplicatedEntity &entity);

  // Removes an entity only if generation matches (ignores stale despawns).
  bool removeEntity(std::uint32_t handle, std::uint32_t generation);

  // Evaluates interpolated (or capped-extrapolated) pose at (estimatedServerTimeMs - delayMs).
  std::optional<InterpolatedPose> sample(std::uint32_t handle, double estimatedServerTimeMs);

  double interpolationDelayMs() const noexcept;
  double maxExtrapolationMs() const noexcept;
  std::uint32_t epoch() const noexcept { return epoch_; }
  std::size_t trackedEntityCount() const noexcept { return entities_.size(); }
  std::uint64_t underrunCount() const noexcept { return underrunCount_; }
  std::uint64_t staleGenerationsIgnored() const noexcept { return staleGenerationsIgnored_; }
  bool needsBaselineRequest() const noexcept { return needsBaselineRequest_; }
  void clearBaselineRequestFlag() noexcept { needsBaselineRequest_ = false; }

private:
  struct SamplePoint {
    std::uint64_t serverTimeMs = 0;
    std::array<float, 3> position{0.0f, 0.0f, 0.0f};
    std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
    std::array<float, 3> scale{1.0f, 1.0f, 1.0f};
    std::array<float, 3> linearVelocity{0.0f, 0.0f, 0.0f};
    std::array<float, 3> angularVelocity{0.0f, 0.0f, 0.0f};
  };

  struct EntityTrack {
    std::uint32_t handle = 0;
    std::uint32_t generation = 0;
    std::string entityId;
    bool inUnderrun = false;
    std::deque<SamplePoint> samples;
  };

  RemoteInterpolatorConfig config_;
  std::uint32_t epoch_ = 0;
  std::map<std::uint32_t, EntityTrack> entities_;
  std::uint64_t underrunCount_ = 0;
  std::uint64_t staleGenerationsIgnored_ = 0;
  bool needsBaselineRequest_ = false;
};

} // namespace nodetool::game::multiplayer
