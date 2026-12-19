#pragma once
#include "dsp.h"
#include "plan.h"
#include <atomic>
#include <cstddef>
#include <memory>
#include <span>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace nt::realtime {
// Prepare-thread value. Owns immutable, planar PCM already at session rate.
struct AudioBufferSlot {
    std::string id;
    unsigned sampleRate = 0;
    unsigned channels = 0;
    std::vector<float> samples;
};
// Single-producer, single-consumer lock-free ring of planar float32 PCM frames
// for stream slots (design section 10.4). Producer (batch/prepare thread) pushes
// chunks; consumer (audio render thread) pops one quantum per tick, filling
// silence and counting underruns when empty. Storage is fixed at construction.
class AudioStreamRing {
public:
    AudioStreamRing(unsigned channels, std::size_t capacityFrames);
    ~AudioStreamRing() = default;
    AudioStreamRing(const AudioStreamRing&) = delete;
    AudioStreamRing& operator=(const AudioStreamRing&) = delete;

    unsigned channels() const noexcept { return m_channels; }
    std::size_t capacityFrames() const noexcept { return m_capacity; }
    // Producer thread: writes up to `frames` planar frames (`planar.size() == channels * frames`).
    // Returns frames written (may be less if the ring is full).
    std::size_t pushPlanar(std::span<const float> planar, std::size_t frames) noexcept;
    // Consumer (audio render) thread: reads up to `frames` planar frames into
    // `outPlanar` (`outPlanar.size() == channels * frames`). Pads missing frames
    // with 0.0f. Returns frames actually read from the ring.
    std::size_t popPlanar(std::span<float> outPlanar, std::size_t frames) noexcept;
    // Producer thread: marks end-of-stream (optional diagnostic flag).
    void markEos() noexcept { m_eos.store(true, std::memory_order_release); }
    bool eos() const noexcept { return m_eos.load(std::memory_order_acquire); }
    // Producer thread: records frames dropped due to overflow/cancellation discontinuity (A12/S19).
    void recordDropped(std::size_t frames) noexcept {
        m_droppedFrames.fetch_add(static_cast<std::uint64_t>(frames), std::memory_order_relaxed);
    }
    std::uint64_t droppedFrames() const noexcept { return m_droppedFrames.load(std::memory_order_relaxed); }
    // Consumer thread: number of quanta that observed fewer frames than requested.
    std::uint64_t underruns() const noexcept { return m_underruns.load(std::memory_order_relaxed); }
    // Any thread: frames currently readable.
    std::size_t availableFrames() const noexcept;

private:
    unsigned m_channels = 2;
    std::size_t m_capacity = 0;
    std::vector<float> m_storage; // [channel * m_capacity + pos]
    std::atomic<std::uint64_t> m_write{0};
    std::atomic<std::uint64_t> m_read{0};
    std::atomic<std::uint64_t> m_underruns{0};
    std::atomic<std::uint64_t> m_droppedFrames{0};
    std::atomic<bool> m_eos{false};
};
// Caller supplies a stable, bounded snapshot. A failed read uses valid=false.
// Values follow parameterSlots(), not the potentially sparse IR slot numbers.
struct AudioParamSnapshot { std::span<const float> values; bool valid = false; };
struct AudioEvent { std::uint64_t streamFrame; unsigned node; unsigned type; double value = 0; };
struct AudioQuantumResult {
    bool accepted = false;
    std::uint64_t streamFrame = 0;
    std::size_t consumedEvents = 0;
    std::size_t lateEvents = 0;
    std::size_t nonFiniteSamples = 0;
    std::size_t streamSlotUnderruns = 0;
};
// The DSP state of one audio node (section 11.3). A state store owns it and
// each plan that links it shares it, because consecutive plans of a domain
// name the same block while the old one waits for retirement. Only the
// domain's realtime thread reads or writes the cells, and only through the
// plan it runs. Destroyed on the prepare thread with the last plan or the
// store that names it.
class AudioStateBlock {
public:
    explicit AudioStateBlock(std::size_t bytes);
    void* data() noexcept { return m_cells.data(); }
    std::size_t bytes() const noexcept { return m_cells.size() * sizeof(Cell); }

private:
    struct alignas(NT_DSP_STATE_ALIGNMENT) Cell { std::byte bytes[NT_DSP_STATE_ALIGNMENT]; };
    std::vector<Cell> m_cells;
};

// The session's state store (section 11.3). Prepare thread only. A node links
// its existing block when its state key is equal: graph node, kernel id,
// state version, structural params (delayFrames, bufferSlot), sample rate,
// quantum and channel layout. Each other node gets a new block, initialized by
// its kernel. A new block is staged until the caller accepts the plan with
// `commit`, so a rejected plan cannot replace the block a running plan uses.
// `collect` drops staged blocks and removes the entries no plan names, after
// the prepare thread destroyed the last such plan.
//
// The smoothing memory of an audio param (the last value its ramp or one-pole
// filter rendered) follows the param in the same way, keyed by graph node and
// field. Without it a new plan would start the ramp at the plan's value and
// step away from a value the host wrote.
class AudioStateStore {
public:
    // One param's smoothing memory. The store owns it and each plan that
    // reads the param shares it, for the reason AudioStateBlock is shared.
    // Only the audio render thread reads or writes the value, through the
    // plan it runs.
    using ParamMemory = std::shared_ptr<float>;

    // Returns the committed block for `key`, or a new uninitialized block of
    // `bytes` with `created` set. A committed block of another size is kept
    // until commit replaces it.
    std::shared_ptr<AudioStateBlock> acquire(const std::string& key, std::size_t bytes, bool& created);
    // Returns the committed smoothing memory for `key`, or new memory that
    // holds `initial` with `created` set. Staged like a new block.
    ParamMemory acquireParam(const std::string& key, float initial, bool& created);
    // The plan that acquired the staged blocks was accepted: they become the
    // blocks later plans link.
    void commit();
    // The plan was rejected: forgets the staged blocks.
    void discard() noexcept { m_staged.clear(); m_stagedParams.clear(); }
    // Discards staged blocks and removes the entries that only the store
    // references. Returns the count of state blocks removed.
    std::size_t collect();
    // The committed state blocks. Smoothing memory is not counted.
    std::size_t size() const noexcept { return m_blocks.size(); }

private:
    std::unordered_map<std::string, std::shared_ptr<AudioStateBlock>> m_blocks;
    std::vector<std::pair<std::string, std::shared_ptr<AudioStateBlock>>> m_staged;
    std::unordered_map<std::string, ParamMemory> m_params;
    std::vector<std::pair<std::string, ParamMemory>> m_stagedParams;
};

struct AudioPrepareOptions {
    std::size_t maxBytes = std::size_t{256} * 1024 * 1024;
    unsigned maxEvents = 4096;
    // Borrowed for the call. When set, nodes and smoothed params link state
    // by key instead of owning fresh state.
    AudioStateStore* states = nullptr;
    // Live sessions allow sample-player buffer slots that have not been
    // populated by a batch run yet (they render silence until bound).
    bool allowPendingSlots = false;
};

// Prepared by the host, then exclusively owned by one audio-render thread.
// Owns all state, planar PCM, slot data, snapshots and event scratch storage.
// No workers or callbacks. Destroy only after the owner thread stops using it.
class AudioExecutor {
    struct Storage;
public:
    explicit AudioExecutor(std::unique_ptr<Storage> storage);
    ~AudioExecutor();
    AudioExecutor(const AudioExecutor&) = delete;
    AudioExecutor& operator=(const AudioExecutor&) = delete;
    struct Prepared;
    static Prepared prepare(const Plan& plan, std::vector<AudioBufferSlot> slots = {}, AudioPrepareOptions options = {});
    AudioQuantumResult process(AudioParamSnapshot snapshot = {}, std::span<const AudioEvent> events = {}) noexcept;
    // Borrowed until the next process/reset or destruction. One planar output
    // per declared sink, detached from compiler-reused working buffers.
    std::span<const float> sink(unsigned index) const noexcept;
    std::span<const unsigned> parameterSlots() const noexcept;
    // Ordered buffer slot IDs referenced by sample-player nodes in this plan.
    std::span<const std::string> bufferSlots() const noexcept;
    // Owner (audio render) thread, realtime-safe, zero allocations: binds an
    // immutable planar buffer slot value (or empty silence when frames == 0)
    // to every sample-player node referencing `slotIndex`. Caller keeps the
    // backing storage alive until the slot is replaced or the plan retires.
    void bindBufferSlot(std::size_t slotIndex, std::span<const float* const> planarChannels,
                        std::uint64_t frames, bool resetCursor = false) noexcept;
    // Owner (audio render) thread, realtime-safe, zero allocations: binds a
    // stream slot ring (design 10.4) to every sample-player node referencing
    // `slotIndex`. Pass nullptr to unbind.
    void bindStreamSlot(std::size_t slotIndex, AudioStreamRing* stream) noexcept;
    // Owner thread, before the first process of a plan that takes over a
    // running stream: the next quantum starts at `streamFrame`.
    void continueAt(std::uint64_t streamFrame) noexcept;
    // Nodes whose state came from an earlier plan.
    std::size_t linkedStates() const noexcept;
    nt_dsp_meter meter(unsigned node) const noexcept;
    // Owner (audio render) thread, zero alloc: latest per-node output peak & RMS.
    std::size_t nodeCount() const noexcept;
    std::pair<float, float> nodeOutputLevel(std::size_t node) const noexcept;
    // Owner thread, while stopped. Clears delay memory, so not a quantum call.
    void reset() noexcept;
private:
    std::unique_ptr<Storage> storage_;
};
struct AudioExecutor::Prepared {
    std::unique_ptr<AudioExecutor> executor;
    std::optional<Diagnostic> error;
};
void registerAudioKernels(Registry& registry);
}
