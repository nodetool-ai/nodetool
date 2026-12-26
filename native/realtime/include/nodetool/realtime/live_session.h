#pragma once
// The live session core (realtime design 7, 10.2, 11.2, 11.4 and 17): a
// prepare thread, an audio render thread with the buffered driver, and the
// playback device. The render thread and its surface are WP14. The param
// table is WP13, and state follow on swap is WP18.
#include "control.h"
#include "params.h"
#include "plan.h"
#include "signal_history.h"
#include "wire_telemetry.h"
#include "audio/PlaybackDevice.h"
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nt::realtime {

struct LiveConfig {
    audio::PlaybackDevice::Backend backend = audio::PlaybackDevice::Backend::Null;
    // Optional substring match for a specific system audio output device
    // (for example, a silent loopback device). When non-empty on System
    // backend, open() fails rather than falling back to the default speakers.
    std::string deviceName;
    unsigned sampleRate = 44100; // 44100 or 48000. Every plan must match.
    unsigned periodFrames = 256;
    unsigned minLeadQuanta = 8;  // The ring lead is two device periods and at least this.
    unsigned maxLeadQuanta = 32; // Underruns raise the lead by one quantum up to this.
    unsigned maxSlots = 8;
    unsigned maxParams = 1024;    // Size of the param table. Every plan slot must be below it.
    unsigned eventCapacity = 256; // Events queued for the audio render thread.
    bool requestRealtimeClass = true;
    bool startPlaying = true;
    // Optional pre-populated registry (e.g. with GPU shader modules for mixed plans).
    // Control ops and audio kernels are always registered automatically.
    std::optional<Registry> registry;
};

// A snapshot of the session counters. The audio render thread and the device
// callback each publish their part through a seqlock.
struct LiveStats {
    // Audio render thread.
    std::uint64_t quanta = 0;
    std::uint64_t streamFrame = 0;
    std::uint64_t planRevision = 0;
    std::uint64_t planSwaps = 0;
    std::uint64_t nonFiniteSamples = 0;
    std::uint64_t controlRejections = 0;
    std::uint64_t deferredTakes = 0;
    std::uint64_t paramReadFailures = 0;
    std::uint64_t syncedParamsApplied = 0;
    std::uint64_t lateEvents = 0;
    std::uint64_t rejectedEvents = 0;
    std::uint64_t droppedEvents = 0;
    // Swaps where a device sink's subgraphHash changed and its offset ramp ran.
    std::uint64_t sinkRamps = 0;
    // Section 13, worst values (F41): the time the audio render thread spent
    // on each rendered quantum, the quanta that took longer than one quantum
    // of audio, and the longest run of such quanta.
    std::uint64_t renderedQuanta = 0;
    std::uint64_t renderMeanNs = 0;
    std::uint64_t renderMaxNs = 0;
    std::uint64_t renderP999Ns = 0; // upper edge of its 10 µs histogram bin
    std::uint64_t quantaOverBudget = 0;
    std::uint64_t longestOverBudgetRun = 0;
    bool realtimeRequested = false;
    bool realtimeGranted = false;
    bool playing = true;
    float lastAudioPeak = 0.0f;
    float lastAudioRms = 0.0f;
    std::uint64_t streamSlotUnderruns = 0;
    // Device callback.
    std::uint64_t callbackFrames = 0;
    std::uint64_t underruns = 0;
    std::uint64_t missingFrames = 0;
    std::uint64_t flushedFrames = 0;
    std::uint64_t clockGeneration = 0;
    std::int64_t leadFrames = 0;
    // The smallest ring fill a callback found once the ring first held a full
    // period, or -1 before that, and the frames of the last callback.
    std::int64_t minRingFillFrames = -1;
    std::uint64_t devicePeriodFrames = 0;
    // Prepare thread.
    std::uint64_t publishedPlans = 0;
    std::uint64_t rejectedPlans = 0;
    std::uint64_t unconsumedPlans = 0;
    std::uint64_t coalescedPlans = 0;
    std::uint64_t retiredObjects = 0;
    std::uint64_t deviceChanges = 0;
    // DSP state blocks in the session's state store, and the nodes of the
    // last published plan that linked a block of an earlier plan.
    std::uint64_t stateBlocks = 0;
    std::uint64_t linkedStates = 0;
    // Stateful control blocks in the session's control state store, and the
    // ops of the last published audio plan that linked an earlier block.
    std::uint64_t controlStateBlocks = 0;
    std::uint64_t linkedControlStates = 0;
    // Audio tap rings and analysis thread (WP22, design 10.4, D7h).
    std::uint64_t tapQuantaWritten = 0;
    std::uint64_t tapQuantaDropped = 0;
    std::uint64_t analysisEntriesWritten = 0;
    std::uint64_t analysisLateReads = 0;
    std::uint64_t analysisStaleReads = 0;
    std::uint64_t analysisStateBlocks = 0;
    std::uint64_t linkedAnalysisStates = 0;
};

// Test-only observation of the audio render thread. Every function runs on
// that thread: `loopEnter` and `loopExit` around its steady-state loop, and
// `quantumStart` before each quantum it renders, with the quantum's stream
// frame.
struct LiveAudioThreadHooks {
    void (*loopEnter)(void* user) = nullptr;
    void (*loopExit)(void* user) = nullptr;
    void (*quantumStart)(void* user, std::uint64_t streamFrame) = nullptr;
    void (*deviceCallbackSamples)(void* user, const float* interleaved, std::uint32_t frames) = nullptr;
    void* user = nullptr;
};

// Thread affinity: `open`, `update` and the destructor run on the host GUI
// thread. `stats`, `lastRejection` and `waitForRevision` are thread-safe
// (seqlocks, a mutex for the diagnostic). `setParam` and `sendEvent` are
// thread-safe for the host and the runner worker (a writer mutex that no
// realtime thread takes). The session owns its threads, the
// device and every plan. The destructor stops the device, then joins the
// audio render thread and the prepare thread in that order, and the prepare
// thread destroys every plan before it exits.
class LiveSession {
    struct Impl;
    struct Key { explicit Key() = default; };

public:
    static std::unique_ptr<LiveSession> open(const LiveConfig& config, std::string* error,
                                             LiveAudioThreadHooks hooks = {});
    LiveSession(Key, std::shared_ptr<Impl> impl);
    ~LiveSession();
    LiveSession(const LiveSession&) = delete;
    LiveSession& operator=(const LiveSession&) = delete;

    // Thread-safe: predicts the audible audio stream position (seconds) at a
    // steady_clock monotonic presentation time (seconds) (design D7b, D7c,
    // F12). The anchor is the stream frame the last device callback started
    // with, heard one output latency after that callback, so silence written
    // for an underrun and frames dropped by a flush do not move the clock.
    // While the device is stopped the position holds at the rendered frames.
    double predictAudioSeconds(double presentationSeconds) const;
    // Queues a plan for the prepare thread, which loads, validates and
    // publishes it. A rejected plan leaves the active plan running.
    void update(std::string planJson);
    // Transport controls (host GUI thread).
    void play();
    void pause();
    void reset();
    bool playing() const noexcept;
    // Publishes an immutable planar float32 PCM buffer slot at session rate/layout
    // (design 10.4). Queued to the prepare thread; swapped on the audio render
    // thread at the next quantum boundary; old buffer retired to prepare thread.
    void publishBufferSlot(std::string slotId, unsigned channels, std::vector<float> planarSamples);
    // Publishes a stream slot ring (design 10.4). Queued to the prepare thread;
    // swapped on the audio render thread at the next quantum boundary.
    void publishStreamSlot(std::string slotId, std::shared_ptr<AudioStreamRing> stream);
    // Runs `task` on this session's prepare thread (design section 7: one prepare
    // thread per session). Thread-safe.
    void postPrepareWork(std::function<void()> task);
    // Prepare-thread only (A8/S6 cross-domain atomic commit): stages an audio
    // plan without mutating ParamTable or publishing, then commits or discards
    // atomically alongside the render domain. Optional `beforePublish` runs on
    // the prepare thread AFTER plan defaults enter ParamTable and BEFORE
    // publishing the plan to the audio thread (SC12).
    bool preparePlanOnPrepareThread(const std::string& planJson, Diagnostic* error = nullptr);
    std::shared_ptr<SignalHistoryBank> stagedSignalsOnPrepareThread() const noexcept;
    void commitPreparedPlanOnPrepareThread(std::function<void()> beforePublish = {});
    void discardPreparedPlanOnPrepareThread(std::optional<Diagnostic> rejectionError = std::nullopt);
    // Prepare-thread only: publishes a stream ring immediately without re-queueing (SC11).
    void publishStreamSlotOnPrepareThread(const std::string& slotId, std::shared_ptr<AudioStreamRing> stream);
    // Registers a prepare-thread hook called on each prepare cycle (for draining
    // render retire queues) and a shutdown hook called after audio+render threads
    // stop, right before the prepare thread exits.
    void setPrepareHooks(std::function<void()> onCycle, std::function<void()> onShutdown);
    // Stops the audio device and joins the audio render thread early (idempotent).
    // Allows a host session (WP19) to enforce section 7 teardown order:
    // stop audio -> join audio thread -> join render thread -> join prepare thread.
    void stopAudio();
    // Prepare thread only: shared ControlStateStore for cross-domain handover (11.3).
    ControlStateStore& controlStateStore();
    // Thread-safe: clock view for RenderParamApplier and staged render plan swaps.
    RenderClockView renderClockView(double presentationSeconds) const;
    LiveStats stats() const;
    // Thread-safe snapshot of latest audio-domain control & audio node wire values
    // plus active analysis signal values (never locks or allocates on realtime threads).
    std::vector<WireTelemetrySample> wireValues() const;
    std::optional<Diagnostic> lastRejection() const;
    // True once the audio render thread runs a plan with this revision. While
    // the device is stopped, once it took the plan.
    bool waitForRevision(std::uint64_t revision, std::chrono::milliseconds timeout) const;
    // Writes a param (section 11.1). False when the slot is outside the table,
    // the value has 0 or more than 4 lanes, or a lane is not finite. The
    // latest value wins. An audio param outside the float range keeps its
    // last value and counts in `nonFiniteSamples`.
    bool setParam(std::uint32_t slot, std::span<const double> lanes);
    // Queues an event for the audio render thread (section 10.3). False when
    // the queue is full and the event was dropped.
    bool sendEvent(const AudioEvent& event);
    // The tables a render thread reads (WP14, WP22). Valid while the session lives.
    const ParamTable& params() const;
    const AudioAppliedTable& audioApplied() const;
    // Thread-safe lock-free clock generation counter incremented on audio ring flush.
    std::uint64_t clockGeneration() const noexcept;
    std::shared_ptr<const SignalHistoryBank> signalHistory() const;
    // Thread-safe: returns the SignalHistoryBank staged/active for a specific
    // plan revision or publication token so the render loop can borrow and retain
    // its revision's bank until render retires that revision (design 11.2, 11.4).
    std::shared_ptr<const SignalHistoryBank> signalHistoryForRevision(std::uint64_t revision) const;
    std::shared_ptr<const SignalHistoryBank> signalHistoryForToken(std::uint64_t token) const;
    std::uint64_t activeAnalysisRevision() const noexcept;
    std::uint64_t activeAnalysisToken() const noexcept;
    // Tests only: what the device reports on a reroute, with the output
    // latency of the device it rerouted to when one is given.
    void simulateDeviceChangeForTest(std::optional<double> outputLatencySeconds = std::nullopt);
    // Tests only: stops and restarts the device's callbacks. The backend
    // reports each as it reports a device that stops on its own and resumes.
    bool stopDeviceForTest();
    bool startDeviceForTest();

private:
    // Shared with the session's two threads, which hold a weak_ptr and lock
    // it for their whole run (native rule 12). The destructor joins both
    // threads first, so this pointer releases the last reference.
    std::shared_ptr<Impl> m_impl;
};

} // namespace nt::realtime
