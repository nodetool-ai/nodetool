#include "multiplayer/RemoteInterpolator.h"
#include "multiplayer/ClientPredictor.h"
#include <algorithm>
#include <cmath>

namespace nodetool::game::multiplayer {
namespace {

std::array<float, 3> lerpVec3(const std::array<float, 3> &a, const std::array<float, 3> &b,
                              float t) noexcept {
  return {a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t};
}

std::array<float, 4> integrateAngularVelocity(const std::array<float, 4> &q,
                                              const std::array<float, 3> &omega,
                                              float dt) noexcept {
  const float speed = std::sqrt(omega[0] * omega[0] + omega[1] * omega[1] + omega[2] * omega[2]);
  if (speed <= 1e-5f || dt <= 0.0f) {
    return ClientPredictor::normalizeQuat(q);
  }
  const float halfAngle = 0.5f * speed * dt;
  const float s = std::sin(halfAngle) / speed;
  const std::array<float, 4> dq{omega[0] * s, omega[1] * s, omega[2] * s, std::cos(halfAngle)};
  // dq * q
  const std::array<float, 4> res{
      dq[3] * q[0] + dq[0] * q[3] + dq[1] * q[2] - dq[2] * q[1],
      dq[3] * q[1] - dq[0] * q[2] + dq[1] * q[3] + dq[2] * q[0],
      dq[3] * q[2] + dq[0] * q[1] - dq[1] * q[0] + dq[2] * q[3],
      dq[3] * q[3] - dq[0] * q[0] - dq[1] * q[1] - dq[2] * q[2],
  };
  return ClientPredictor::normalizeQuat(res);
}

} // namespace

RemoteInterpolator::RemoteInterpolator(RemoteInterpolatorConfig config) : config_(config) {
  if (config_.snapshotRateHz == 0) {
    config_.snapshotRateHz = 20;
  }
  if (config_.maxSamplesPerEntity < 2) {
    config_.maxSamplesPerEntity = 32;
  }
}

void RemoteInterpolator::setSnapshotRate(std::uint16_t snapshotRateHz) noexcept {
  config_.snapshotRateHz = (snapshotRateHz == 0) ? 20u : snapshotRateHz;
}

double RemoteInterpolator::interpolationDelayMs() const noexcept {
  const double intervalMs = 1000.0 / static_cast<double>(config_.snapshotRateHz);
  return 2.0 * intervalMs;
}

double RemoteInterpolator::maxExtrapolationMs() const noexcept {
  return 1000.0 / static_cast<double>(config_.snapshotRateHz);
}

void RemoteInterpolator::setEpoch(std::uint32_t newEpoch) {
  if (newEpoch == epoch_) {
    return;
  }
  epoch_ = newEpoch;
  entities_.clear();
  needsBaselineRequest_ = false;
}

void RemoteInterpolator::clear() {
  entities_.clear();
  needsBaselineRequest_ = false;
}

bool RemoteInterpolator::pushSample(std::uint32_t epoch, std::uint64_t serverTimeMs,
                                    const net::ReplicatedEntity &entity) {
  if (epoch == 0 || (epoch_ != 0 && epoch < epoch_)) {
    return false;
  }
  if (epoch != epoch_) {
    setEpoch(epoch);
  }

  auto &track = entities_[entity.handle];
  if (track.handle == 0) {
    track.handle = entity.handle;
    track.generation = entity.generation;
    track.entityId = entity.entityId;
  } else if (entity.generation < track.generation) {
    staleGenerationsIgnored_ += 1;
    return false;
  } else if (entity.generation > track.generation) {
    // Handle reused with newer generation: discard stale history cleanly.
    track.generation = entity.generation;
    track.entityId = entity.entityId;
    track.inUnderrun = false;
    track.samples.clear();
  } else if (!entity.entityId.empty()) {
    track.entityId = entity.entityId;
  }

  // Reject out-of-order older timestamps.
  if (!track.samples.empty() && serverTimeMs < track.samples.back().serverTimeMs) {
    return false;
  }

  SamplePoint pt;
  pt.serverTimeMs = serverTimeMs;
  pt.position = entity.position;
  pt.rotation = ClientPredictor::normalizeQuat(entity.rotation);
  pt.scale = entity.scale;
  pt.linearVelocity = entity.linearVelocity;
  pt.angularVelocity = entity.angularVelocity;

  if (!track.samples.empty() && track.samples.back().serverTimeMs == serverTimeMs) {
    track.samples.back() = pt;
  } else {
    if (track.samples.size() >= config_.maxSamplesPerEntity) {
      track.samples.pop_front();
    }
    track.samples.push_back(pt);
  }
  track.inUnderrun = false;
  return true;
}

bool RemoteInterpolator::removeEntity(std::uint32_t handle, std::uint32_t generation) {
  const auto it = entities_.find(handle);
  if (it == entities_.end()) {
    return false;
  }
  if (it->second.generation != generation) {
    staleGenerationsIgnored_ += 1;
    return false;
  }
  entities_.erase(it);
  return true;
}

std::optional<InterpolatedPose> RemoteInterpolator::sample(std::uint32_t handle,
                                                           double estimatedServerTimeMs) {
  const auto it = entities_.find(handle);
  if (it == entities_.end() || it->second.samples.empty()) {
    return std::nullopt;
  }
  auto &track = it->second;
  const double renderTimeMs = estimatedServerTimeMs - interpolationDelayMs();

  InterpolatedPose pose;
  pose.handle = track.handle;
  pose.generation = track.generation;
  pose.entityId = track.entityId;

  // Before earliest sample: hold earliest sample.
  if (renderTimeMs <= static_cast<double>(track.samples.front().serverTimeMs)) {
    const auto &first = track.samples.front();
    pose.position = first.position;
    pose.rotation = first.rotation;
    pose.scale = first.scale;
    pose.linearVelocity = first.linearVelocity;
    pose.angularVelocity = first.angularVelocity;
    track.inUnderrun = false;
    return pose;
  }

  // Between two samples: linear interpolation for vectors + slerp for rotation.
  if (renderTimeMs <= static_cast<double>(track.samples.back().serverTimeMs)) {
    track.inUnderrun = false;
    for (std::size_t i = 0; i + 1 < track.samples.size(); ++i) {
      const auto &a = track.samples[i];
      const auto &b = track.samples[i + 1];
      const double ta = static_cast<double>(a.serverTimeMs);
      const double tb = static_cast<double>(b.serverTimeMs);
      if (renderTimeMs >= ta && renderTimeMs <= tb) {
        const double span = tb - ta;
        const float alpha = (span > 1e-6) ? static_cast<float>((renderTimeMs - ta) / span) : 1.0f;
        pose.position = lerpVec3(a.position, b.position, alpha);
        pose.rotation = ClientPredictor::slerpQuat(a.rotation, b.rotation, alpha);
        pose.scale = lerpVec3(a.scale, b.scale, alpha);
        pose.linearVelocity = lerpVec3(a.linearVelocity, b.linearVelocity, alpha);
        pose.angularVelocity = lerpVec3(a.angularVelocity, b.angularVelocity, alpha);
        return pose;
      }
    }
  }

  // Past newest sample: extrapolate up to maxExtrapolationMs (1 snapshot interval), then freeze.
  const auto &last = track.samples.back();
  const double overshootMs = renderTimeMs - static_cast<double>(last.serverTimeMs);
  if (!track.inUnderrun) {
    track.inUnderrun = true;
    underrunCount_ += 1;
  }

  const double maxExtrap = maxExtrapolationMs();
  const double clampedMs = std::min(overshootMs, maxExtrap);
  const float extrapDt = static_cast<float>(std::max(0.0, clampedMs) * 0.001);

  pose.position = {
      last.position[0] + last.linearVelocity[0] * extrapDt,
      last.position[1] + last.linearVelocity[1] * extrapDt,
      last.position[2] + last.linearVelocity[2] * extrapDt,
  };
  pose.rotation = integrateAngularVelocity(last.rotation, last.angularVelocity, extrapDt);
  pose.scale = last.scale;
  pose.linearVelocity = last.linearVelocity;
  pose.angularVelocity = last.angularVelocity;
  pose.extrapolated = true;

  if (overshootMs > config_.staleFreezeMs) {
    pose.frozenStale = true;
    needsBaselineRequest_ = true;
  }

  return pose;
}

} // namespace nodetool::game::multiplayer
