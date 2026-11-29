#pragma once

// Audio callback CPU load metering and sustained-overload detection.
// Pure C++20 (no Qt or OS clock calls): deterministic and directly testable.
//
// Two cooperating types:
//   - AudioCpuMeter: lock-free, allocation-free atomic handoff between the
//     realtime audio thread (recordCallback / recordDeviceUnderrun) and the
//     GUI thread (readAndResetPeak).
//   - AudioCpuOverloadDetector: GUI-thread only. Evaluates sustained overload
//     from polled snapshots and explicit timestamps without heap allocation.

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>

namespace nt::audio {

// Single source of truth for audio CPU metering, UI thresholds and overload stop.
struct AudioCpuThresholds {
    static constexpr double kSmoothingWindowMs = 300.0;
    static constexpr double kWarnLoad = 0.70;
    static constexpr double kErrorLoad = 0.90;
    static constexpr double kOverloadLoad = 1.00;
    static constexpr double kSustainedOverloadMs = 500.0;
    static constexpr std::uint64_t kOverloadDropoutCount = 3;
    static constexpr double kOverloadDropoutWindowMs = 2000.0;
    static constexpr int kUiPollIntervalMs = 100;  // ~10 Hz
};

// Thread-safe lock-free handoff:
//   - Audio callback thread: sole writer to m_callbackSmoothed; writes atomics
//     in recordCallback() with no allocation, lock or wait.
//   - CoreAudio IO / device thread: may call recordDeviceUnderrun() atomically.
//   - GUI thread: reads via readAndResetPeak() at ~10 Hz.
//   - Control thread: may call reset() only while the audio device is stopped.
class AudioCpuMeter {
public:
    struct Snapshot {
        double smoothedLoad = 0.0;
        double peakLoad = 0.0;
        std::uint64_t xruns = 0;
        std::uint64_t callbacks = 0;
        std::uint64_t generation = 0;
    };

    static_assert(std::atomic<double>::is_always_lock_free);
    static_assert(std::atomic<std::uint64_t>::is_always_lock_free);

    // Audio thread only. Measures elapsedNs against deadlineNs (frames / rate).
    void recordCallback(std::int64_t elapsedNs, std::int64_t deadlineNs) noexcept;

    // Audio / device thread safe. Records a device-reported underrun/overload.
    void recordDeviceUnderrun() noexcept;

    // GUI thread. Returns smoothed load, peak since the previous call (and
    // resets the peak), total underrun/xrun count and callback count.
    Snapshot readAndResetPeak() noexcept;

    // Lock-free read of the cumulative underrun/xrun count without resetting peak.
    std::uint64_t xruns() const noexcept { return m_xruns.load(std::memory_order_acquire); }

    // Control thread only, while no audio callback runs.
    void reset() noexcept;

private:
    // Callback-thread only (reset only when stopped).
    double m_callbackSmoothed = 0.0;

    std::atomic<double> m_smoothedLoad{0.0};
    std::atomic<double> m_peakLoad{0.0};
    std::atomic<std::uint64_t> m_xruns{0};
    std::atomic<std::uint64_t> m_callbacks{0};
    std::atomic<std::uint64_t> m_generation{0};
};

enum class AudioOverloadReason {
    None,
    Dropouts,
    SustainedLoad,
};

struct AudioOverloadEvent {
    AudioOverloadReason reason = AudioOverloadReason::None;
    std::uint64_t dropoutsInWindow = 0;
    double smoothedLoad = 0.0;

    bool triggered() const noexcept { return reason != AudioOverloadReason::None; }
};

// GUI thread only. Evaluates the sustained-overload stop rules:
//   - at least kOverloadDropoutCount dropouts within kOverloadDropoutWindowMs, or
//   - smoothed load strictly above kOverloadLoad continuously for kSustainedOverloadMs.
// Uses fixed-size storage (no heap allocation).
class AudioCpuOverloadDetector {
public:
    void beginPlayback(std::uint64_t baselineXruns) noexcept;
    void endPlayback() noexcept;
    void reset() noexcept;

    // Advances the detector with a polled snapshot at monotonic time `nowNs`.
    // Never triggers while `playing` is false.
    AudioOverloadEvent update(const AudioCpuMeter::Snapshot& snapshot, std::int64_t nowNs, bool playing) noexcept;

private:
    struct DropoutEntry {
        std::int64_t timeNs = 0;
        std::uint64_t count = 0;
    };

    static constexpr std::size_t kCapacity = 256;

    void clearWindow() noexcept;
    void pushDropouts(std::int64_t nowNs, std::uint64_t count) noexcept;
    void pruneWindow(std::int64_t nowNs) noexcept;

    std::array<DropoutEntry, kCapacity> m_ring{};
    std::size_t m_head = 0;
    std::size_t m_size = 0;
    std::uint64_t m_windowDropouts = 0;
    std::uint64_t m_lastXruns = 0;
    std::int64_t m_highLoadStartNs = -1;
};

}  // namespace nt::audio
