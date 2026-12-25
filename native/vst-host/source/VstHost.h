#pragma once
// Hosts third-party VST3/AU instruments and audio effects for another application
// (NodeTool's timeline). The host renders note events or processes stereo audio
// offline into PCM and opens a plug-in's own editor window, so the caller never
// loads native plug-in code into its own process: a crashing plug-in takes down
// only this helper.
#include <juce_audio_processors/juce_audio_processors.h>
#include <array>
#include <atomic>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>
#include "VstShmProtocol.h"

namespace vsthost {

inline constexpr double kMinOfflineSampleRate = 8000.0;
inline constexpr double kMaxOfflineSampleRate = 384000.0;
inline constexpr juce::int64 kMaxOfflineDurationSeconds = juce::int64{60} * juce::int64{30};  // 30 minutes
inline constexpr juce::int64 kMaxOfflineFramesUpperBound =
    static_cast<juce::int64>(kMaxOfflineSampleRate) * kMaxOfflineDurationSeconds;

// Validates sampleRate, frame count, 30-minute duration ceiling, and required stereo float32
// byte count without overflow. Shared between RPC entry points, readPlanarF32, render, and process.
bool validateOfflineAudioParams(double sampleRate, juce::int64 frames, const char* kindLabel,
                                juce::int64& expectedStereoBytesOut, juce::String& error);

// Cooperative cancellation token with optional JUCE MessageManager::Lock abort hooks so
// background render/process workers blocked waiting for the message thread wake immediately
// during Host::shutdown() without deadlocking.
// Thread affinity: thread-safe; `cancelled_` is atomic and `waitersMutex_` guards `mmLockWaiters_`.
class CancellationContext {
public:
    CancellationContext() = default;
    ~CancellationContext() = default;
    CancellationContext(const CancellationContext&) = delete;
    CancellationContext& operator=(const CancellationContext&) = delete;

    void cancel() noexcept {
        std::vector<std::weak_ptr<juce::MessageManager::Lock>> toAbort;
        {
            std::lock_guard<std::mutex> lock(waitersMutex_);
            cancelled_.store(true, std::memory_order_release);
            toAbort.swap(mmLockWaiters_);
        }
        for (const auto& weakLock : toAbort) {
            if (auto lk = weakLock.lock()) {
                lk->abort();
            }
        }
    }

    [[nodiscard]] bool isCancelled() const noexcept {
        return cancelled_.load(std::memory_order_acquire);
    }

    [[nodiscard]] const std::atomic<bool>& flag() const noexcept { return cancelled_; }

    bool registerMessageLockWaiter(const std::shared_ptr<juce::MessageManager::Lock>& waiter) {
        std::lock_guard<std::mutex> lock(waitersMutex_);
        if (cancelled_.load(std::memory_order_acquire)) {
            return false;
        }
        mmLockWaiters_.push_back(waiter);
        return true;
    }

    void pruneMessageLockWaiters() {
        std::lock_guard<std::mutex> lock(waitersMutex_);
        mmLockWaiters_.erase(
            std::remove_if(mmLockWaiters_.begin(), mmLockWaiters_.end(),
                           [](const std::weak_ptr<juce::MessageManager::Lock>& w) { return w.expired(); }),
            mmLockWaiters_.end());
    }

private:
    std::atomic<bool> cancelled_{false};
    std::mutex waitersMutex_;
    std::vector<std::weak_ptr<juce::MessageManager::Lock>> mmLockWaiters_;
};

// Value type describing a discovered plug-in; produced on a scanner thread and immutable after return.
struct PluginInfo {
    juce::String uid;       // PluginDescription::createIdentifierString()
    juce::String name, vendor, version, path;
    bool isInstrument = false;
    juce::String format = "vst3";
};

// Value type describing one MIDI note event; copied into render and recording tasks.
struct NoteEvent {
    int pitch = 60;
    int velocity = 100;      // 1..127
    juce::int64 startFrame = 0;
    juce::int64 gateOffFrame = 1;
};

// One VST3 note expression value, decoded from a kShmStatusNoteExpression event.
// Thread affinity: stack-local value type on the live audio thread.
// `typeId` is the Steinberg::Vst::NoteExpressionTypeIDs value (volume 0, pan 1,
// tuning 2, brightness 5) and `value` the normalized 0..1 plain value.
struct NoteExpressionValue {
    int sampleOffset = 0;
    std::int32_t noteId = kShmNoNoteId;
    std::uint32_t typeId = 0;
    float value = 0.0f;
};

// Decodes one note expression event. False when `event` is another kind or its
// expression type is unknown.
bool decodeNoteExpression(const ShmMidiEvent& event, NoteExpressionValue& out);

// VST3 bundles in standard folders plus `extraDirs`, and registered AudioUnits on Apple.
// `instrumentsOnly` drops effects. Each bundle is scanned in this process.
std::vector<PluginInfo> scan(const juce::StringArray& extraDirs, bool instrumentsOnly);

// The standard VST3 folders of this platform.
juce::FileSearchPath defaultSearchPath();

// Per-session live render fade and lock-contention MIDI/reset queue state.
// Thread affinity: owned and touched solely by the single live audio render thread
// (LiveSession::run() or a single test thread). Never accessed from the message thread.
struct LiveRenderState {
    static constexpr int kFadeFrames = 64;
    static constexpr std::size_t kMaxPendingMidi = 1024;
    // Worst-case JUCE MidiBuffer bytes needed on resume without reallocating (C4):
    // - Normal path: (kMaxPendingMidi + kShmMaxMidiEvents) * 9 = 11,520 bytes
    // - Overflow reconciliation path (reset + held-note/controller re-chase):
    //   16*3 reset events (CC64=0, CC123=0, optional CC121=0) + <=16*128 note offs/ons + 16*120 CCs
    //   + 16 pitch bends + 16 channel pressures + 16*128 poly pressures + 256 current
    //   = 6,320 events * 9 bytes = 56,880 bytes.
    // Reserve 65,536 bytes once before the live worker starts so replay never allocates.
    static constexpr std::size_t kWorstCaseReplayMidiBytes = 65536;

    float lastOutL = 0.0f;
    float lastOutR = 0.0f;
    float fadeOutStartL = 0.0f;
    float fadeOutStartR = 0.0f;
    int fadeOutPos = 0;
    bool paused = false;
    float fadeInFromL = 0.0f;
    float fadeInFromR = 0.0f;
    int fadeInPos = 0;
    bool fadingIn = false;

    bool pendingReset = false;
    std::array<ShmMidiEvent, kMaxPendingMidi> pendingMidi{};
    std::size_t pendingMidiCount = 0;

    // C5 / E1: Bounded held-note and controller state (zero heap allocations).
    // Tracked across all live blocks so on capture overflow (>kMaxPendingMidi) the host can
    // replay an all-notes-off + sustain-off reset and re-chase currently held notes and latest
    // controllers without losing sustain-pedal release transitions.
    bool pendingOverflow = false;
    std::array<std::array<std::uint8_t, 128>, 16> heldNoteVel{};     // 0=not held, 1..127=velocity
    std::array<std::array<std::int8_t, 128>, 16> curCc{};            // -1=unset, 0..127=value (CC 0..119)
    std::array<std::array<std::int8_t, 128>, 16> curPolyPressure{};  // -1=unset, 0..127=value
    std::array<std::int16_t, 16> curPitchBend{};                     // -1=unset, 0..16383=value
    std::array<std::int8_t, 16> curChanPressure{};                   // -1=unset, 0..127=value
    // Notes explicitly released during the current contention window (also emitted as explicit
    // Note-Offs alongside CC123 All Notes Off so instruments that ignore CC123 release cleanly).
    std::array<std::array<std::uint8_t, 128>, 16> ovReleased{};      // 0=no, 1=released during contention
    std::array<std::array<std::uint8_t, 128>, 16> ovReleaseVel{};
    // Channels that received CC 121 (Reset All Controllers) during the current contention window
    // so overflow reconciliation emits CC121 before chasing subsequent controller values (G2).
    std::array<std::uint8_t, 16> ovResetAllControllers{};            // 0=no, 1=emit CC121=0 before chasing CCs

    LiveRenderState() noexcept {
        clearTrackedMidiState();
        clearOverflowReleased();
    }

    void clearTrackedMidiState() noexcept;
    void clearOverflowReleased() noexcept;
    void trackMidiEvent(const ShmMidiEvent& ev, bool inContention) noexcept;

    // Captures `reset` and incoming MIDI events without allocating, and writes a smooth
    // fade-out from the last emitted sample to silence.
    void writeContendedBlock(int numFrames, bool reset,
                             const ShmMidiEvent* midiEvents, int numMidiEvents,
                             float* outL, float* outR) noexcept;

    // Crossfades smoothly from the actual last emitted sample into newly rendered output
    // when resuming after contention, and records the final emitted sample.
    void finishRenderedBlock(int numFrames, float* outL, float* outR) noexcept;
};

// One loaded plug-in instance, keyed by the caller (one per timeline track).
// Thread affinity:
// - render(), process(), renderWithState(), processWithState(), processLiveBlock(): worker / real-time
//   live audio threads (and message thread in tests). processLiveBlock() uses try_to_lock on `lock` so
//   state save/load never stalls live audio; when contended it smoothly fades out/in instead of blocking.
// - load() and ~Instance(): JUCE message thread only.
// - getState(), tryGetState(), setState(), prepareOffline(), prepareLive(), probeLiveLatency(),
//   acquireLiveLease(), acquireRecordingLease(), processRecordingBlock(), preset/parameter/editor calls:
//   primarily JUCE message/control thread; every public setup/state/prepare entry point enforces the
//   strict global lock order `MessageManager::Lock -> Instance::lock -> stateMutex_` whenever called
//   off the message thread on an external VST3/AU plug-in (ASTRA-R4-OTH-18).
// - `lock` guards exclusive plug-in access, `mode_`, and `paramIndex_`; `stateMutex_` guards base64
//   state strings outside `lock`.
class Instance {
public:
    enum class OperatingMode : std::uint8_t {
        Idle = 0,
        LiveReserved = 1,
        RecordingActive = 2,
    };

    // Move-only RAII reservation of OperatingMode::LiveReserved across openLive setup
    // (prepareLive -> MappedShm -> socket connect -> LiveSession lifetime).
    // Thread affinity: created, moved, and released on the JUCE message thread.
    class LiveModeLease {
    public:
        LiveModeLease() = default;
        ~LiveModeLease() { release(); }
        LiveModeLease(const LiveModeLease&) = delete;
        LiveModeLease& operator=(const LiveModeLease&) = delete;
        LiveModeLease(LiveModeLease&& other) noexcept : inst_(std::move(other.inst_)) {}
        LiveModeLease& operator=(LiveModeLease&& other) noexcept {
            if (this != &other) {
                release();
                inst_ = std::move(other.inst_);
            }
            return *this;
        }
        [[nodiscard]] bool active() const noexcept { return static_cast<bool>(inst_); }
        void release() noexcept;

    private:
        friend class Instance;
        explicit LiveModeLease(std::shared_ptr<Instance> inst) noexcept : inst_(std::move(inst)) {}
        // Shared with Host::instances_ and LiveSession so lease release cannot dangle if
        // the instance is disposed or unwound before the lease is destroyed (Rule 1).
        std::shared_ptr<Instance> inst_;
    };

    // Move-only RAII reservation of OperatingMode::RecordingActive across multi-tick editor recordings.
    // Thread affinity: created, moved, and released on the JUCE message thread.
    class RecordingModeLease {
    public:
        RecordingModeLease() = default;
        ~RecordingModeLease() { release(); }
        RecordingModeLease(const RecordingModeLease&) = delete;
        RecordingModeLease& operator=(const RecordingModeLease&) = delete;
        RecordingModeLease(RecordingModeLease&& other) noexcept : inst_(std::move(other.inst_)) {}
        RecordingModeLease& operator=(RecordingModeLease&& other) noexcept {
            if (this != &other) {
                release();
                inst_ = std::move(other.inst_);
            }
            return *this;
        }
        [[nodiscard]] bool active() const noexcept { return static_cast<bool>(inst_); }
        void release() noexcept;

    private:
        friend class Instance;
        explicit RecordingModeLease(std::shared_ptr<Instance> inst) noexcept : inst_(std::move(inst)) {}
        // Shared with Host::instances_ and Host::Recording so lease release cannot dangle
        // across disposal or cancellation (Rule 1).
        std::shared_ptr<Instance> inst_;
    };

    Instance() = default;
    ~Instance();
    Instance(const Instance&) = delete;
    Instance& operator=(const Instance&) = delete;

    // Loads `path` (and the type `uid` names inside it, or the first instrument/plug-in).
    bool load(const juce::String& path, const juce::String& uid, juce::String& error);
    // Test seam: takes ownership of an in-process AudioPluginInstance (e.g., >=32-channel
    // zero-allocation fixture or barrier-controlled state race fixture).
    bool loadPluginForTest(std::unique_ptr<juce::AudioPluginInstance> plugin, bool isInstrument);
    // Test seam: optional deterministic checkpoint invoked in getState()/tryGetState()
    // after snapshot unlock (`lock` released) and before publishing `appliedState_`.
    void setGetStatePublishHookForTest(std::function<void()> hook);
    // Test seam: optional deterministic checkpoint invoked in renderWithState()/processWithState()
    // after decodeStateForApply() finishes and before acquiring `lock`.
    void setPreApplyLockHookForTest(std::function<void()> hook);
    const juce::String& path() const { return path_; }
    const juce::String& uid() const { return uid_; }
    bool isInstrument() const { return isInstrument_; }
    juce::String pluginName() const;

    // Base64 of getStateInformation(); empty when the plug-in reports none.
    // Base64 encoding happens outside `lock` so live audio is not blocked during serialization.
    // Enforces global lock order `MessageManager::Lock -> Instance::lock` when called off the message thread.
    juce::String getState(CancellationContext* cancelCtx = nullptr);
    // Non-blocking try-lock state capture for periodic editor polling; returns nullopt if busy.
    std::optional<juce::String> tryGetState();
    juce::var listPresets();
    bool selectPreset(const juce::var& index, const juce::String& name, juce::String& error);
    // Enumerates plug-in parameters. Excludes JUCE's synthetic `MIDI CC <ch>|<cc>` parameters
    // by default (`includeMidiCc == false`) while preserving each parameter's real host index.
    juce::var getParameters(bool includeMidiCc = false);
    bool setParameters(const juce::var& changes, juce::String& error);

    // Compound snapshot operations: optional initial state restoration, mutation, parameter/preset
    // enumeration, and raw state capture execute under one `lock` acquisition so concurrent workers
    // cannot tear values against serialized state (ASTRA-R3-OTH-23). Base64 and JSON build run off-lock.
    bool listPresetsWithState(bool applyState, const juce::String& state,
                              juce::var& outBody, juce::String& error);
    bool selectPresetAndCapture(bool applyState, const juce::String& state,
                                const juce::var& index, const juce::String& name,
                                juce::var& outBody, juce::String& error);
    bool getParametersWithState(bool applyState, const juce::String& state, bool includeMidiCc,
                                juce::var& outBody, juce::String& error);
    bool setParametersAndCapture(bool applyState, const juce::String& state,
                                 const juce::var& changes, bool includeParameters, bool includeMidiCc,
                                 juce::var& outBody, juce::String& error);

    // Applies base64 state unless it is what the instance already holds. Empty
    // state restores the sound the plug-in loaded with, so one instance can
    // render a track with saved state and then a track without.
    // Enforces global lock order `MessageManager::Lock -> Instance::lock` when called off the message thread.
    bool setState(const juce::String& base64, juce::String& error,
                  CancellationContext* cancelCtx = nullptr);

    // Prepares the plug-in for offline (non-realtime) rendering or editor recording
    // through Instance::prepare(), keeping cached preparation state in sync.
    bool prepareOffline(double sampleRate, int blockSize, juce::String& error);

    // Atomically checks OperatingMode::Idle, prepares live processing, and reserves LiveReserved
    // under `lock` until `outLease` is released or destroyed (ASTRA-R3-OTH-24 / OTH-25).
    static bool acquireLiveLease(std::shared_ptr<Instance> inst, double sampleRate, int maxBlockFrames,
                                 LiveModeLease& outLease, juce::String& error);

    // Atomically checks OperatingMode::Idle, prepares offline processing, and reserves RecordingActive
    // under `lock` until `outLease` is released or destroyed (ASTRA-R3-OTH-25).
    static bool acquireRecordingLease(std::shared_ptr<Instance> inst, double sampleRate, int blockSize,
                                      RecordingModeLease& outLease, juce::String& error);

    // Runs one offline editor-recording audio block under `lock`, verifying RecordingActive mode
    // and prepared non-realtime block/channel bounds before invoking the plug-in.
    bool processRecordingBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi, juce::String& error);

    // Test/legacy convenience toggling OperatingMode between LiveReserved and Idle under `lock`.
    void setLiveSessionActive(bool active) noexcept;
    [[nodiscard]] OperatingMode operatingMode() const noexcept {
        return modeAtomic_.load(std::memory_order_acquire);
    }
    [[nodiscard]] bool isLiveSessionActive() const noexcept {
        return operatingMode() == OperatingMode::LiveReserved;
    }
    [[nodiscard]] bool isRecordingActive() const noexcept {
        return operatingMode() == OperatingMode::RecordingActive;
    }

    // Renders `frames` frames of stereo at `sampleRate`. Routes through renderWithState()
    // so setup always obeys `MessageManager::Lock -> Instance::lock` before offline processing.
    // When `cancel` or `cancelCtx` becomes cancelled, aborts cleanly between 512-sample blocks.
    bool render(double sampleRate, juce::int64 frames, const std::vector<NoteEvent>& events,
                juce::AudioBuffer<float>& out, juce::String& error,
                const std::atomic<bool>* cancel = nullptr,
                CancellationContext* cancelCtx = nullptr);

    // Processes stereo `input` through an audio effect plug-in at `sampleRate`. Routes through
    // processWithState() so setup always obeys `MessageManager::Lock -> Instance::lock` before
    // offline processing. Latency is compensated to match `input`'s length.
    bool process(double sampleRate, const juce::AudioBuffer<float>& input,
                 juce::AudioBuffer<float>& out, juce::String& error,
                 const std::atomic<bool>* cancel = nullptr,
                 CancellationContext* cancelCtx = nullptr);

    // Prepares the plug-in for real-time shared-memory streaming at `sampleRate`.
    bool prepareLive(double sampleRate, int maxBlockFrames, juce::String& error);
    // Total scratch channels required for live processing at the last prepared bus layout (>= 2).
    int preparedChannels() const noexcept { return preparedChannels_.load(std::memory_order_acquire); }

    // Ensures live preparation at `sampleRate` when Idle (without resetting if already prepared
    // at that rate) and re-probes the plug-in's current effective latency (0 when bypassed).
    // While LiveReserved, answers compatible probes from the current configuration without calling
    // prepare() and rejects incompatible sampleRate or maxBlockFrames probes (ASTRA-R4-OTH-19).
    bool probeLiveLatency(double sampleRate, int maxBlockFrames, int& latencyOut, juce::String& error,
                          std::uint64_t* latencyGenerationOut = nullptr);

    // Processes one real-time block using caller-owned pre-allocated scratch buffers.
    // `liveState` (optional) is owned solely by the live render thread (defaults to an
    // internal live-thread-only state when null).
    bool processLiveBlock(double sampleRate, int numFrames, bool reset,
                          const float* inL, const float* inR,
                          float* outL, float* outR,
                          const ShmMidiEvent* midiEvents, int numMidiEvents,
                          juce::AudioBuffer<float>& scratchBlock, juce::MidiBuffer& scratchMidi,
                          int* latencySamples = nullptr,
                          std::uint64_t* latencyGeneration = nullptr,
                          LiveRenderState* liveState = nullptr);

    // Current effective latency in samples (0 when bypassed) and its monotonic generation,
    // kept synced via AudioProcessorListener (restartComponent kLatencyChanged), prepare, state loads, and processLiveBlock.
    int latencySamples() const noexcept {
        return unpackLatency(packedLatency_.load(std::memory_order_acquire));
    }
    std::uint64_t latencyGeneration() const noexcept {
        return unpackGeneration(packedLatency_.load(std::memory_order_acquire));
    }
    int refreshLatency(std::uint64_t* latencyGenerationOut = nullptr);
    std::uint64_t latencyChangeCount() const noexcept { return latencyGeneration(); }
    // Callback is always invoked on the JUCE message thread (polled by a message-thread timer).
    void setLatencyChangedCallback(std::function<void(int, std::uint64_t)> callback);

    // Note expression events decoded from live blocks and not delivered. JUCE
    // 8.0.4 hosts a VST3 through juce::MidiBuffer, which has no note
    // expression message, and it sends every note-on with noteId -1. So no
    // NoteExpressionValueEvent can reach the plug-in without patching JUCE's
    // MidiEventList. The host counts the events it drops, so a test or a log
    // can see them. Delivery belongs in deliverNoteExpression() when JUCE
    // can take it.
    std::uint64_t droppedNoteExpression() const { return droppedNoteExpression_.load(std::memory_order_relaxed); }

    juce::AudioPluginInstance* plugin() { return plugin_.get(); }
    std::recursive_mutex lock;

private:
    friend bool renderWithState(Instance& inst, bool applyState, const juce::String& state,
                                double sampleRate, juce::int64 frames, const std::vector<NoteEvent>& events,
                                juce::AudioBuffer<float>& out, juce::String& error,
                                const std::atomic<bool>* cancel,
                                CancellationContext* cancelCtx);
    friend bool processWithState(Instance& inst, bool applyState, const juce::String& state,
                                 double sampleRate, const juce::AudioBuffer<float>& input,
                                 juce::AudioBuffer<float>& out, juce::String& error,
                                 const std::atomic<bool>* cancel,
                                 CancellationContext* cancelCtx);

    // Prepared base64 state decoded outside `Instance::lock` for serialized apply.
    // Thread affinity: stack-local value type owned by a single caller thread (worker or message thread);
    // never accessed concurrently across threads.
    struct DecodedState {
        juce::String target;
        juce::MemoryBlock bytes;
        bool hasDecodedBytes = false;
        bool isEmptyTarget = false;
    };

    // Stack-only RAII guard ensuring MessageManager::Lock::exit() runs on all exit paths.
    // Thread affinity: caller thread only; lock pointer is shared briefly via std::weak_ptr in
    // CancellationContext so Host::shutdown() can abort pending MessageManager::Lock waits (Rules 1 and 12).
    struct ScopedMmExit {
        std::shared_ptr<juce::MessageManager::Lock> lock;
        CancellationContext* cancelCtx = nullptr;
        bool acquired = false;
        ScopedMmExit() = default;
        ~ScopedMmExit() noexcept { release(); }
        ScopedMmExit(const ScopedMmExit&) = delete;
        ScopedMmExit& operator=(const ScopedMmExit&) = delete;
        void release() noexcept {
            if (acquired && lock) {
                lock->exit();
                acquired = false;
            }
            lock.reset();
            if (cancelCtx) {
                cancelCtx->pruneMessageLockWaiters();
            }
        }
    };

    static constexpr std::uint64_t packLatency(std::uint32_t gen, int latency) noexcept {
        return (static_cast<std::uint64_t>(gen) << 32) |
               static_cast<std::uint32_t>(latency < 0 ? 0 : latency);
    }
    static constexpr std::uint32_t unpackGeneration(std::uint64_t packed) noexcept {
        return static_cast<std::uint32_t>(packed >> 32);
    }
    static constexpr int unpackLatency(std::uint64_t packed) noexcept {
        return static_cast<int>(static_cast<std::uint32_t>(packed & 0xFFFFFFFFu));
    }

    // Owned by Instance; attached to plugin_ in load() and detached before plugin_ destruction.
    // Thread affinity: callbacks may fire from any plug-in audio or message thread; updates
    // only lock-free atomics (packedLatency_, paramIndexDirty_, notification flags).
    struct PluginListener final : juce::AudioProcessorListener {
        explicit PluginListener(Instance& owner) : owner_(owner) {}
        void audioProcessorParameterChanged(juce::AudioProcessor* processor, int parameterIndex, float newValue) override;
        void audioProcessorChanged(juce::AudioProcessor* processor, const ChangeDetails& details) override;
        Instance& owner_;
    };

    // Owned by Instance; polls lock-free atomic latency state on the JUCE message thread
    // so audio and listener threads never post OS messages, allocate, or acquire locks.
    // Thread affinity: JUCE message thread only.
    struct LatencyPoller final : juce::Timer {
        explicit LatencyPoller(Instance& owner) : owner_(owner) {}
        void timerCallback() override;
        Instance& owner_;
    };

    // Cached parameter metadata entry borrowing a non-owning pointer from plugin_->getParameters().
    // Thread affinity: guarded exclusively by Instance::lock; cleared before plugin_ reset/replacement
    // and rebuilt whenever paramIndexDirty_ is set or parameter count changes.
    struct IndexedParameter {
        juce::AudioProcessorParameter* param = nullptr;
        int index = 0;
        juce::String id;
        bool syntheticMidiCc = false;
    };

    void releaseLiveReservation() noexcept;
    void releaseRecordingReservation() noexcept;
    bool checkOfflineModeAllowedLocked(const char* opName, juce::String& error) const;
    bool decodeStateForApply(const juce::String& base64, DecodedState& decoded, juce::String& error,
                             bool forceDecode = false) const;
    bool applyDecodedStateLocked(DecodedState& decoded, juce::String& error);
    // Acquires setup/control locks in strict global order: MessageManager::Lock (when off the
    // message thread on an external VST3/AU plug-in) -> Instance::lock.
    bool acquireOrderedLocks(ScopedMmExit& mmExit, std::unique_lock<std::recursive_mutex>& guard,
                             juce::String& error,
                             const std::atomic<bool>* cancel = nullptr,
                             CancellationContext* cancelCtx = nullptr);
    // Revalidates target against `appliedState_` while holding `mmExit` + `guard`; if another request
    // mutated state since off-lock preparation, unlocks both locks to decode off-lock, then re-acquires
    // in strict global order (`MessageManager::Lock -> Instance::lock`) (ASTRA-R3-OTH-22 / ASTRA-R4-OTH-18).
    bool applyStateUnderLockWithRetry(const juce::String& base64, DecodedState& decoded,
                                      ScopedMmExit& mmExit,
                                      std::unique_lock<std::recursive_mutex>& guard,
                                      bool rejectBusyMode, const char* opName,
                                      juce::String& error,
                                      const std::atomic<bool>* cancel = nullptr,
                                      CancellationContext* cancelCtx = nullptr);
    // Acquires setup locks in strict global order, applies optional state, prepares offline
    // processing at `sampleRate`, and releases MessageManager::Lock while keeping `guard` locked.
    bool acquireAndPrepareOfflineLocked(bool applyState, const juce::String& state, DecodedState& decoded,
                                        double sampleRate, const char* opName,
                                        std::unique_lock<std::recursive_mutex>& guard,
                                        juce::String& error,
                                        const std::atomic<bool>* cancel = nullptr,
                                        CancellationContext* cancelCtx = nullptr);
    void invokePreApplyLockHookForTest() const;
    // Already-prepared locked offline implementations; callers MUST hold `lock` after
    // acquireAndPrepareOfflineLocked() (never call prepare() inside these methods).
    bool renderPreparedLocked(double sampleRate, juce::int64 frames, const std::vector<NoteEvent>& events,
                              juce::AudioBuffer<float>& out, juce::String& error,
                              const std::atomic<bool>* cancel);
    bool processPreparedLocked(double sampleRate, const juce::AudioBuffer<float>& input,
                               juce::AudioBuffer<float>& out, juce::String& error,
                               const std::atomic<bool>* cancel);
    std::uint64_t recordLatencyUpdate(int newLatency, bool forceNotify) noexcept;
    void deliverLatencyNotification();
    void prepare(double sampleRate, bool nonRealtime = true, int blockSize = block_);
    void clearParameterIndexLocked() noexcept;
    void ensureParameterIndexLocked();
    void rebuildParameterIndexLocked();
    juce::String encodeAndPublishState(const juce::MemoryBlock& mb, std::uint64_t capturedVersion);

    juce::AudioPluginFormatManager formats_;
    std::unique_ptr<juce::AudioPluginInstance> plugin_;
    std::atomic<bool> pluginLoaded_{false};
    // Authoritative operating mode guarded by `lock`; mirrored in `modeAtomic_` for lock-free reads.
    OperatingMode mode_ = OperatingMode::Idle;
    std::atomic<OperatingMode> modeAtomic_{OperatingMode::Idle};
    // Guarded by `lock`: pre-indexed parameter table and O(1) id lookup rebuilt on load()
    // and whenever PluginListener marks `paramIndexDirty_` (ASTRA-R3-OTH-28).
    std::vector<IndexedParameter> paramIndex_;
    std::unordered_map<std::string, std::size_t> paramById_;
    int paramCountCached_ = 0;
    std::atomic<bool> paramIndexDirty_{false};
    PluginListener listener_{*this};
    LatencyPoller poller_{*this};
    juce::String path_, uid_;
    // Guards appliedState_, defaultState_, stateVersion_, and test hooks so Base64
    // encode/decode never holds `lock`. Lock order when nested: always `lock` then `stateMutex_`.
    mutable std::mutex stateMutex_;
    juce::String appliedState_, defaultState_;
    std::uint64_t stateVersion_ = 0;
    std::atomic<bool> hasGetStatePublishHook_{false};
    std::function<void()> getStatePublishHook_;
    std::atomic<bool> hasPreApplyLockHook_{false};
    std::function<void()> preApplyLockHook_;
    bool isInstrument_ = false;
    // True for real external plug-ins loaded via load() whose JUCE VST3/AU state/prepare calls
    // acquire MessageManagerLock; false for in-process C++ test fixtures in loadPluginForTest().
    bool requiresMessageManagerForSetup_ = false;
    std::atomic<int> preparedChannels_{2};
    // Fallback live render state used only by processLiveBlock() when no external LiveRenderState is passed.
    // Never touched by prepareLive() or the message thread.
    LiveRenderState defaultLiveState_;
    // Packed (generation << 32) | latencySamples. Lock-free across audio, listener, and message threads.
    std::atomic<std::uint64_t> packedLatency_{0};
    std::atomic<bool> forceNotifyPending_{false};
    std::atomic<bool> latencyNotifyPending_{false};
    std::atomic<std::uint64_t> droppedNoteExpression_{0};
    // Message-thread-only tracking of the last delivered latencyChanged callback.
    int lastNotifiedLatency_ = -1;
    // Guards latencyChangedCallback_ on the message thread (never acquired on audio/listener threads).
    std::mutex callbackMutex_;
    std::function<void(int, std::uint64_t)> latencyChangedCallback_;
    bool preparedNonRealtime_ = true;
    int preparedBlockSize_ = 0;
    double preparedRate_ = 0;
    static constexpr int block_ = 512;
    static constexpr int kLatencyPollIntervalMs = 10;
    static_assert(std::atomic<std::uint64_t>::is_always_lock_free,
                  "64-bit packed latency atomic must be lock-free");
    static_assert(std::atomic<bool>::is_always_lock_free,
                  "latency notification pending flag must be lock-free");
    static_assert(std::atomic<OperatingMode>::is_always_lock_free,
                  "operating mode atomic must be lock-free");
};

// Apply the requested state and render as one serialized operation.
// Base64 state decoding occurs before acquiring `inst.lock`.
bool renderWithState(Instance& inst, bool applyState, const juce::String& state,
                     double sampleRate, juce::int64 frames, const std::vector<NoteEvent>& events,
                     juce::AudioBuffer<float>& out, juce::String& error,
                     const std::atomic<bool>* cancel = nullptr,
                     CancellationContext* cancelCtx = nullptr);

// Apply the requested state and process stereo audio as one serialized operation.
// Base64 state decoding occurs before acquiring `inst.lock`.
bool processWithState(Instance& inst, bool applyState, const juce::String& state,
                      double sampleRate, const juce::AudioBuffer<float>& input,
                      juce::AudioBuffer<float>& out, juce::String& error,
                      const std::atomic<bool>* cancel = nullptr,
                      CancellationContext* cancelCtx = nullptr);

// Planar float32 little-endian: every left frame, then every right frame.
bool writePlanarF32(const juce::AudioBuffer<float>& buffer, const juce::File& file);
bool readPlanarF32(const juce::File& file, juce::AudioBuffer<float>& buffer, juce::int64 frames);
bool readPlanarF32Validated(const juce::File& file, juce::AudioBuffer<float>& buffer,
                            double sampleRate, juce::int64 frames, juce::String& error);

} // namespace vsthost
