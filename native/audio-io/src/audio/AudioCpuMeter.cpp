#include "audio/AudioCpuMeter.h"

#include <cmath>

namespace nt::audio {

namespace {
constexpr std::int64_t kDropoutWindowNs =
    static_cast<std::int64_t>(AudioCpuThresholds::kOverloadDropoutWindowMs * 1'000'000.0);
constexpr std::int64_t kSustainedOverloadNs =
    static_cast<std::int64_t>(AudioCpuThresholds::kSustainedOverloadMs * 1'000'000.0);
}  // namespace

void AudioCpuMeter::recordCallback(std::int64_t elapsedNs, std::int64_t deadlineNs) noexcept {
    if (deadlineNs <= 0) {
        return;
    }
    const std::int64_t clampedElapsed = elapsedNs > 0 ? elapsedNs : 0;
    const double load = static_cast<double>(clampedElapsed) / static_cast<double>(deadlineNs);
    const double deadlineMs = static_cast<double>(deadlineNs) * 1.0e-6;
    const double alpha = 1.0 - std::exp(-deadlineMs / AudioCpuThresholds::kSmoothingWindowMs);
    m_callbackSmoothed += alpha * (load - m_callbackSmoothed);
    m_smoothedLoad.store(m_callbackSmoothed, std::memory_order_release);

    double prevPeak = m_peakLoad.load(std::memory_order_relaxed);
    while (load > prevPeak && !m_peakLoad.compare_exchange_weak(
                                  prevPeak, load, std::memory_order_acq_rel, std::memory_order_relaxed)) {
    }

    if (clampedElapsed > deadlineNs) {
        m_xruns.fetch_add(1, std::memory_order_release);
    }
    m_callbacks.fetch_add(1, std::memory_order_release);
}

void AudioCpuMeter::recordDeviceUnderrun() noexcept {
    m_xruns.fetch_add(1, std::memory_order_release);
}

AudioCpuMeter::Snapshot AudioCpuMeter::readAndResetPeak() noexcept {
    Snapshot snap;
    snap.generation = m_generation.load(std::memory_order_acquire);
    snap.callbacks = m_callbacks.load(std::memory_order_acquire);
    snap.smoothedLoad = m_smoothedLoad.load(std::memory_order_acquire);
    snap.peakLoad = m_peakLoad.exchange(0.0, std::memory_order_acq_rel);
    snap.xruns = m_xruns.load(std::memory_order_acquire);
    return snap;
}

void AudioCpuMeter::reset() noexcept {
    m_callbackSmoothed = 0.0;
    m_smoothedLoad.store(0.0, std::memory_order_release);
    m_peakLoad.store(0.0, std::memory_order_release);
    m_xruns.store(0, std::memory_order_release);
    m_callbacks.store(0, std::memory_order_release);
    m_generation.fetch_add(1, std::memory_order_release);
}

void AudioCpuOverloadDetector::beginPlayback(std::uint64_t baselineXruns) noexcept {
    m_lastXruns = baselineXruns;
    clearWindow();
}

void AudioCpuOverloadDetector::endPlayback() noexcept {
    clearWindow();
}

void AudioCpuOverloadDetector::reset() noexcept {
    m_lastXruns = 0;
    clearWindow();
}

void AudioCpuOverloadDetector::clearWindow() noexcept {
    m_head = 0;
    m_size = 0;
    m_windowDropouts = 0;
    m_highLoadStartNs = -1;
}

void AudioCpuOverloadDetector::pushDropouts(std::int64_t nowNs, std::uint64_t count) noexcept {
    if (count == 0) {
        return;
    }
    if (m_size > 0) {
        const std::size_t back = (m_head + m_size - 1) % kCapacity;
        if (m_ring[back].timeNs == nowNs) {
            m_ring[back].count += count;
            m_windowDropouts += count;
            return;
        }
    }
    if (m_size == kCapacity) {
        m_windowDropouts -= m_ring[m_head].count;
        m_head = (m_head + 1) % kCapacity;
        --m_size;
    }
    const std::size_t tail = (m_head + m_size) % kCapacity;
    m_ring[tail] = DropoutEntry{nowNs, count};
    ++m_size;
    m_windowDropouts += count;
}

void AudioCpuOverloadDetector::pruneWindow(std::int64_t nowNs) noexcept {
    while (m_size > 0) {
        const DropoutEntry& front = m_ring[m_head];
        if (nowNs - front.timeNs <= kDropoutWindowNs) {
            break;
        }
        m_windowDropouts -= front.count;
        m_head = (m_head + 1) % kCapacity;
        --m_size;
    }
}

AudioOverloadEvent AudioCpuOverloadDetector::update(const AudioCpuMeter::Snapshot& snapshot, std::int64_t nowNs,
                                                    bool playing) noexcept {
    if (!playing) {
        m_lastXruns = snapshot.xruns;
        clearWindow();
        return AudioOverloadEvent{AudioOverloadReason::None, 0, snapshot.smoothedLoad};
    }

    const std::uint64_t deltaXruns =
        snapshot.xruns >= m_lastXruns ? (snapshot.xruns - m_lastXruns) : snapshot.xruns;
    m_lastXruns = snapshot.xruns;

    pruneWindow(nowNs);
    if (deltaXruns > 0) {
        pushDropouts(nowNs, deltaXruns);
    }

    if (m_windowDropouts >= AudioCpuThresholds::kOverloadDropoutCount) {
        return AudioOverloadEvent{AudioOverloadReason::Dropouts, m_windowDropouts, snapshot.smoothedLoad};
    }

    if (snapshot.smoothedLoad > AudioCpuThresholds::kOverloadLoad) {
        if (m_highLoadStartNs < 0) {
            m_highLoadStartNs = nowNs;
        } else if (nowNs - m_highLoadStartNs >= kSustainedOverloadNs) {
            return AudioOverloadEvent{AudioOverloadReason::SustainedLoad, m_windowDropouts, snapshot.smoothedLoad};
        }
    } else {
        m_highLoadStartNs = -1;
    }

    return AudioOverloadEvent{AudioOverloadReason::None, m_windowDropouts, snapshot.smoothedLoad};
}

}  // namespace nt::audio
