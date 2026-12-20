#pragma once
// Audio tap rings, analysis processor (level RMS/peak, FFT spectrum, spectral-flux
// onset, shared audio-to-render controls), state preservation store, and dedicated
// AnalysisThread (realtime design 3.3 F20, 5.4, 7, 8 D7h, 10.4, 11.3).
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
#include <unordered_map>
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
    TapRing(TapRing&&) = delete;
    TapRing& operator=(TapRing&&) = delete;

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

enum class AnalysisKind : std::uint8_t { Level, Spectrum, Onset, Control };
enum class LevelMode : std::uint8_t { Rms, Peak };

struct AnalysisSpec {
    std::uint32_t id = 0;
    std::string node;
    std::uint32_t tapSinkIndex = 0;    // index into plan["audio"]["sinks"] (tap kinds)
    AnalysisKind kind = AnalysisKind::Level;
    std::uint32_t windowSize = 128;    // power of 2 in [128, 4096] (tap kinds)
    std::uint32_t hopSize = 128;       // multiple of 128, <= windowSize (tap kinds)
    LevelMode mode = LevelMode::Rms;
    double bandLowHz = 0.0;
    double bandHighHz = 24000.0;
    double threshold = 0.15;
    double smoothing = 0.0;
    std::uint32_t controlRegister = 0; // audio-domain control register (AnalysisKind::Control)
    std::uint32_t width = 1;           // 1 for tap kinds; 1..4 for Control
    std::string controlOp;             // producer control op name (AnalysisKind::Control state key)
    std::uint32_t controlStateVersion = 0;
};

// Binding for one audio-domain stateful control register published directly to
// SignalHistory on each audio quantum (design 5.4, zero alloc, zero lock).
struct ControlSignalBinding {
    std::uint32_t signalId = 0;
    std::uint32_t controlRegister = 0;
    std::uint32_t width = 1;
    std::shared_ptr<SignalHistory> history; // single writer: audio render (or offline host) thread
};

// Persistent per-channel analysis state preserved across coordinated plan swaps
// (design 11.3). Owned by AnalysisStateStore and shared with consecutive
// AnalysisProcessor revisions. Immutable config + SignalHistory pointer are set
// at construction; runtime buffers are mutated exclusively by the single analysis
// thread (or offline host thread) after activation.
struct AnalysisChannelBlock;

// Prepare-thread-only store linking unchanged analysis channels across swaps so
// unrelated edits (e.g. shader uniforms) never reset 4096-sample FFT windows,
// smoothing, or SignalHistory entries. Mirrors AudioStateStore commit/discard/collect.
class AnalysisStateStore {
public:
    AnalysisStateStore() = default;
    ~AnalysisStateStore() = default;
    AnalysisStateStore(const AnalysisStateStore&) = delete;
    AnalysisStateStore& operator=(const AnalysisStateStore&) = delete;

    // Prepare thread only. Looks up an existing committed block by canonical key
    // or stages a newly constructed block via `factory`.
    std::shared_ptr<AnalysisChannelBlock> acquire(
        const std::string& key,
        bool& created,
        std::shared_ptr<AnalysisChannelBlock> (*factory)(const AnalysisSpec&, std::uint32_t, std::uint32_t, bool),
        const AnalysisSpec& spec,
        std::uint32_t sampleRate,
        std::uint32_t channels,
        bool initiallyArmed);

    // Prepare thread only. Looks up or stages a SignalHistory for a shared control signal.
    std::shared_ptr<SignalHistory> acquireControl(const std::string& key,
                                                  std::uint32_t width,
                                                  bool initiallyArmed,
                                                  bool& created);

    void commit();
    void discard();
    std::size_t collect();
    std::size_t size() const noexcept { return m_committed.size() + m_committedControls.size(); }

private:
    std::unordered_map<std::string, std::shared_ptr<AnalysisChannelBlock>> m_committed;
    std::unordered_map<std::string, std::shared_ptr<AnalysisChannelBlock>> m_staged;
    std::unordered_map<std::string, std::shared_ptr<SignalHistory>> m_committedControls;
    std::unordered_map<std::string, std::shared_ptr<SignalHistory>> m_stagedControls;
};

struct AnalysisPrepareOptions {
    // Borrowed for the prepare() call. When set, compatible analysis channels
    // link existing state blocks across swaps (design 11.3).
    AnalysisStateStore* states = nullptr;
    // Live sessions defer arming newly created channels until the audio thread
    // activates the plan at a quantum boundary (AC10/SC7).
    bool deferArmUntilActivation = false;
};

// Pure-C++ deterministic analysis engine shared by AnalysisThread (live) and
// runOffline (offline) so live and offline compute identical values (G6, D11, N2).
//
// Thread affinity:
// - Prepared on the prepare/host thread.
// - Mutated exclusively by one thread (analysis thread in live mode, host thread
//   in offline mode). Zero allocations in processQuantum().
class AnalysisProcessor {
    struct ChannelBinding;

public:
    struct Prepared {
        std::unique_ptr<AnalysisProcessor> processor;
        std::shared_ptr<SignalHistoryBank> signals;
        std::vector<std::uint32_t> tapSinkIndices; // unique sorted tap sink indices
        std::vector<ControlSignalBinding> controlSignals;
        std::size_t linkedChannels = 0;
        std::optional<Diagnostic> error;
    };

    static Prepared prepare(const Plan& plan, AnalysisPrepareOptions options = {});
    static Prepared prepare(std::uint32_t sampleRate,
                            std::uint32_t channels,
                            std::span<const AnalysisSpec> specs,
                            AnalysisPrepareOptions options = {});

    AnalysisProcessor(std::vector<ChannelBinding> channelsState,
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
    // for channel `index` (empty for Level/Control channels). Owner thread only.
    std::span<const float> latestSpectrum(std::size_t index) const noexcept;

private:
    std::vector<ChannelBinding> m_analysis;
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
    std::uint64_t publicationToken = 0;
    std::uint64_t revision = 0;
    std::unique_ptr<AnalysisProcessor> processor;
    std::shared_ptr<SignalHistoryBank> signals;
    std::vector<TapBinding> taps;
};

// Dedicated analysis worker thread (design section 7, 10.4).
// Reads TapRings, runs AnalysisProcessor, and writes (streamFrame, value)
// entries into SignalHistoryBank. Never runs on the audio callback.
//
// Thread affinity:
// - Host/prepare thread: constructor, setBundle(), stageBundle(), clearBundle(), destructor.
// - Audio render thread: activateToken() / activateRevision() (lock-free SPSC push, zero alloc).
// - Any thread: stats(), activeSignals(), activeRevision(), activeToken(),
//   signalHistoryForRevision(), signalHistoryForToken().
// - Analysis worker thread (internal): drains TapRings fairly and activates staged bundles
//   strictly in audio activation order.
class AnalysisThread {
    struct Impl;

public:
    static constexpr std::size_t kDefaultActivationQueueCapacity = 1024;

    explicit AnalysisThread(std::chrono::microseconds idleSleep = std::chrono::microseconds(500),
                            std::size_t activationCapacity = kDefaultActivationQueueCapacity,
                            bool startWorker = true);
    ~AnalysisThread();
    AnalysisThread(const AnalysisThread&) = delete;
    AnalysisThread& operator=(const AnalysisThread&) = delete;

    // Host/prepare thread: starts the worker if constructed with startWorker=false
    // (deterministic saturation testing, SC3_1). No-op if already running.
    void start();

    // Prepare/host thread: immediate activation (standalone usage & tests).
    // Retired bundles are always destroyed outside the lock.
    void setBundle(std::unique_ptr<AnalysisBundle> bundle);
    void clearBundle();

    // Prepare/host thread: stages a revision bundle without replacing the active
    // bundle or visible SignalHistoryBank until the audio thread applies the
    // returned unique monotonic publication token (>= 1) at a quantum boundary.
    std::uint64_t stageBundle(std::uint64_t revision, std::unique_ptr<AnalysisBundle> bundle);
    // Prepare/host thread: cancels a displaced untaken staged bundle immediately
    // and destroys it outside queueMutex (AC2_2/SC2_2).
    bool cancelStagedToken(std::uint64_t token);
    std::size_t stagedCount() const;

    // Audio render thread (lock-free, zero alloc): true when the activation
    // queue has room for one more plan swap (checked before taking pending plan,
    // AC2_1/SC2_1).
    bool canActivate() const noexcept;
    // Audio render thread (lock-free SPSC queue push, zero alloc): signals that
    // the audio thread switched to `token` at a quantum boundary. Intermediate
    // taken tokens are queued in order so prior rings drain before switching.
    // Returns false if the activation queue is full.
    bool activateToken(std::uint64_t token) noexcept;
    // Convenience overload for tests using distinct revision numbers.
    bool activateRevision(std::uint64_t revision) noexcept;

    // Thread-safe: returns the SignalHistoryBank of the activated bundle (may be null).
    // Never contends with bundle destruction.
    std::shared_ptr<const SignalHistoryBank> activeSignals() const;
    // Thread-safe: returns the live SignalHistoryBank for `revision` or `token`
    // while held by audio, analysis, or render (never evicted by fixed count).
    std::shared_ptr<const SignalHistoryBank> signalHistoryForRevision(std::uint64_t revision) const;
    std::shared_ptr<const SignalHistoryBank> signalHistoryForToken(std::uint64_t token) const;
    std::uint64_t activeRevision() const noexcept;
    std::uint64_t activeToken() const noexcept;
    AnalysisThreadStats stats() const noexcept;

private:
    // Shared with the worker thread via weak_ptr (native rule 12).
    // Destructor joins the worker thread before releasing Impl.
    std::shared_ptr<Impl> m_impl;
};
#endif // !__EMSCRIPTEN__

} // namespace nt::realtime
