#include "multiplayer/ClockSync.h"
#include <algorithm>
#include <cmath>
#include <vector>

namespace nodetool::game::multiplayer {

void ClockSync::reset() noexcept {
  hasSync_ = false;
  pongCount_ = 0;
  rttMs_ = 0.0;
  jitterMs_ = 0.0;
  offsetMs_ = 0.0;
  samples_.clear();
}

void ClockSync::bootstrapFromServerTime(std::uint64_t serverTimeMs,
                                        std::uint64_t clientNowMs) noexcept {
  if (pongCount_ > 0) {
    return;
  }
  offsetMs_ = static_cast<double>(serverTimeMs) - static_cast<double>(clientNowMs);
  hasSync_ = true;
}

void ClockSync::recordPong(std::uint64_t clientSendMs, std::uint64_t serverTimeMs,
                           std::uint64_t clientRecvMs) noexcept {
  if (clientRecvMs < clientSendMs) {
    return;
  }
  const double sampleRtt = static_cast<double>(clientRecvMs - clientSendMs);
  const double midpoint = static_cast<double>(clientSendMs) + sampleRtt * 0.5;
  const double sampleOffset = static_cast<double>(serverTimeMs) - midpoint;

  if (!std::isfinite(sampleRtt) || !std::isfinite(sampleOffset)) {
    return;
  }

  if (samples_.size() >= kMaxSamples) {
    samples_.pop_front();
  }
  samples_.push_back(Sample{sampleRtt, sampleOffset});

  // Compute median offset and median RTT to reject transient network spikes.
  std::vector<double> rtts;
  std::vector<double> offsets;
  rtts.reserve(samples_.size());
  offsets.reserve(samples_.size());
  for (const auto &s : samples_) {
    rtts.push_back(s.rttMs);
    offsets.push_back(s.offsetMs);
  }
  std::sort(rtts.begin(), rtts.end());
  std::sort(offsets.begin(), offsets.end());
  const double medianRtt = rtts[rtts.size() / 2u];
  const double medianOffset = offsets[offsets.size() / 2u];

  if (pongCount_ == 0) {
    rttMs_ = medianRtt;
    offsetMs_ = medianOffset;
    jitterMs_ = 0.0;
  } else {
    const double rttDiff = std::fabs(sampleRtt - rttMs_);
    jitterMs_ = jitterMs_ * 0.8 + rttDiff * 0.2;
    rttMs_ = rttMs_ * 0.75 + medianRtt * 0.25;
    // Smoothly converge offset toward median; snap if drift exceeds 250 ms.
    if (std::fabs(medianOffset - offsetMs_) > 250.0) {
      offsetMs_ = medianOffset;
    } else {
      offsetMs_ = offsetMs_ * 0.75 + medianOffset * 0.25;
    }
  }

  pongCount_ += 1;
  hasSync_ = true;
}

double ClockSync::estimatedServerTimeMs(std::uint64_t clientNowMs) const noexcept {
  if (!hasSync_) {
    return static_cast<double>(clientNowMs);
  }
  return static_cast<double>(clientNowMs) + offsetMs_;
}

} // namespace nodetool::game::multiplayer
