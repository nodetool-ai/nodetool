#pragma once
// Audio tap rings, analysis processor (level RMS/peak, FFT spectrum, spectral-flux
// onset), and dedicated AnalysisThread (realtime design 3.3 F20, 5.4, 7, 8 D7h, 10.4).
#include "plan.h"
#include "signal_history.h"
#include <array>
#include <atomic>
#ifndef __EMSCRIPTEN__
#include <chrono>
#endif
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

namespace nt::realtime {

// One audio quantum carried from the audio render thread to the analysis thread.
struct TapQuantum {
    static constexpr std::uint32_t kMaxFrames = 128;
    static constexpr std::uint32_t kMaxChannels = 2;

    std::uint64_t streamFrame = 0; // first stream frame of this quantum
    std::uint32_t frames = kMaxFrames;
    std::uint32_t channels = kMaxChannels;
    // Planar float32 PCM: channel c occupies [c * frames, (c + 1) * frames).
    std::array<float, static_cast<std::size_t>(kMaxFrames) * kMaxChannels> pcm{};
};

// Lock-free single-producer, single-consumer ring buffer for one audio tap sink
// (design 10.4, F13, F36).
//
// Thread affinity:
// - Constructed on the prepare/host thread.
// - Producer (tryPush): audio render thread only. Zero allocations, zero locks.
//   When full, drops the quantum and increments droppedQuanta().
// - Consumer (tryPop): analysis thread only. Zero allocations, zero locks.
// - Counters: thread-safe (atomic).
class TapRing {
public:
    static constexpr std::size_t kDefaultCapacity = 64; // 64 quanta (~185 ms at 44.1 kHz)

    explicit TapRing(std::size_t capacity = kDefaultCapacity);
    ~TapRing() = default;
    TapRing(const TapRing&) = delete;
    TapRing& operator=(const TapRing&) = delete;

    // Audio render thread only. Zero alloc, zero lock.
    bool tryPush(std::uint64_t streamFrame,
                 std::span<const float> planarPcm,
                 std::uint32_t frames,
                 std::uint32_t channels) noexcept;

    // Analysis thread only. Zero alloc, zero lock.
    bool tryPop(TapQuantum& out) noexcept;

    std::size_t capacity() const noexcept { return m_capacity; }
    std::uint64_t pushedQuanta() const noexcept { return m_pushed.load(std::memory_order_relaxed); }
    std::uint64_t droppedQuanta() const noexcept { return m_dropped.load(std::memory_order_relaxed); }
    std::uint64_t poppedQuanta() const noexcept { return m_popped.load(std::memory_order_relaxed); }

private:
    std::size_t m_capacity;
    std::size_t m_mask;
    std::vector<TapQuantum> m_slots;
    alignas(64) std::atomic<std::uint64_t> m_head{0};
    alignas(64) std::atomic<std::uint64_t> m_tail{0};
    std::atomic<std::uint64_t> m_pushed{0};
    std::atomic<std::uint64_t> m_dropped{0};
    std::atomic<std::uint64_t> m_popped{0};
};

enum class AnalysisKind { Level, Spectrum, Onset };
enum class LevelMode { Rms, Peak };

struct AnalysisSpec {
    std::uint32_t id = 0;
    std::string node;
    std::uint32_t tapSinkIndex = 0; // index into plan["audio"]["sinks"]
    AnalysisKind kind = AnalysisKind::Level;
    std::uint32_t windowSize = 128; // power of 2 in [128, 4096]
    std::uint32_t hopSize = 128;    // multiple of 128, <= windowSize
    LevelMode mode = LevelMode::Rms;
    double bandLowHz = 0.0;
    double bandHighHz = 24000.0;
    double threshold = 0.15;
    double smoothing = 0.0;
};

// Pure-C++ deterministic analysis engine shared by AnalysisThread (live) and
// runOffline (offline) so live and offline compute identical values (G6, D11, N2).
//
// Thread affinity:
// - Prepared on the prepare/host thread.
// - Mutated exclusively by one thread (analysis thread in live mode, host thread
//   in offline mode). Zero allocations in processQuantum().
class AnalysisProcessor {
    struct Channel;

public:
    struct Prepared {
        std::unique_ptr<AnalysisProcessor> processor;
        std::shared_ptr<SignalHistoryBank> signals;
        std::vector<std::uint32_t> tapSinkIndices; // unique sorted tap sink indices
        std::optional<Diagnostic> error;
    };

    static Prepared prepare(const Plan& plan);
    static Prepared prepare(std::uint32_t sampleRate,
                            std::uint32_t channels,
                            std::span<const AnalysisSpec> specs);

    AnalysisProcessor(std::vector<Channel> channelsState,
                      std::shared_ptr<SignalHistoryBank> signals);
    ~AnalysisProcessor();
    AnalysisProcessor(const AnalysisProcessor&) = delete;
    AnalysisProcessor& operator=(const AnalysisProcessor&) = delete;

    // Processes one audio quantum belonging to `tapSinkIndex`. Writes any
    // completed window entries into the SignalHistoryBank with timestamp equal
    // to streamFrame + frames (last frame of window, D7h). Zero allocations.
    // Returns number of SignalHistory entries written.
    std::uint64_t processQuantum(std::uint32_t tapSinkIndex,
                                 std::uint64_t streamFrame,
                                 std::span<const float> planarPcm,
                                 std::uint32_t frames,
                                 std::uint32_t channels) noexcept;

    // Resets internal ring/FFT/onset history (while stopped).
    void reset() noexcept;

    const std::shared_ptr<SignalHistoryBank>& signals() const noexcept { return m_signals; }
    std::size_t channelCount() const noexcept;
    // Latest computed normalized FFT magnitude spectrum (bins 0..windowSize/2)
    // for channel `index` (empty for Level channels). Owner thread only.
    std::span<const float> latestSpectrum(std::size_t index) const noexcept;

private:
    std::vector<Channel> m_analysis;
    std::shared_ptr<SignalHistoryBank> m_signals;
};

#ifndef __EMSCRIPTEN__
struct AnalysisThreadStats {
    std::uint64_t quantaProcessed = 0;
    std::uint64_t entriesWritten = 0;
    std::uint64_t planSwaps = 0;
};

// Immutable wiring handed from the prepare thread to AnalysisThread on plan swap.
struct AnalysisBundle {
    struct TapBinding {
        std::uint32_t sinkIndex = 0;
        std::shared_ptr<TapRing> ring;
    };
    std::unique_ptr<AnalysisProcessor> processor;
    std::shared_ptr<SignalHistoryBank> signals;
    std::vector<TapBinding> taps;
};

// Dedicated analysis worker thread (design section 7, 10.4).
// Reads TapRings, runs AnalysisProcessor, and writes (streamFrame, value)
// entries into SignalHistoryBank. Never runs on the audio callback.
//
// Thread affinity:
// - Host/prepare thread: constructor, setPlan(), clearPlan(), destructor.
// - Any thread: stats(), activeSignals().
// - Analysis worker thread (internal): drains TapRings and runs AnalysisProcessor.
class AnalysisThread {
    struct Impl;

public:
    explicit AnalysisThread(std::chrono::microseconds idleSleep = std::chrono::microseconds(500));
    ~AnalysisThread();
    AnalysisThread(const AnalysisThread&) = delete;
    AnalysisThread& operator=(const AnalysisThread&) = delete;

    // Prepare/host thread: replaces the active analysis bundle. The previous
    // bundle is destroyed off the audio thread once the worker releases it.
    void setBundle(std::unique_ptr<AnalysisBundle> bundle);
    void clearBundle();

    // Thread-safe: returns the currently installed SignalHistoryBank (may be null).
    std::shared_ptr<const SignalHistoryBank> activeSignals() const;
    AnalysisThreadStats stats() const noexcept;

private:
    // Shared with the worker thread via weak_ptr (native rule 12).
    // Destructor joins the worker thread before releasing Impl.
    std::shared_ptr<Impl> m_impl;
};
#endif // !__EMSCRIPTEN__

} // namespace nt::realtime
