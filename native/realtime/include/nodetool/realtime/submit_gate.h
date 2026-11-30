#pragma once
// The submit gate of realtime design 9.2, rules 1 and 2 (F44). During a live
// session every queue write and command buffer submission on the shared GPU
// device goes through it. The render thread submits its frame first. After
// the present, the gate submits at most one batch unit, and the next unit
// waits until the device reports the one before as done. At most one batch
// submission is therefore ahead of a frame.
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <mutex>
#include <vector>

namespace nt::realtime {

// Thread-safe. `submitFrame` and `afterFrame` run on the render thread.
// `submitBatch` and `trySubmitBatch` run on batch threads (the runner's GPU
// host). `batchDone` runs where the device's submitted-work-done callback
// runs, which section 9.2 rule 5 puts on the prepare thread, and which
// wgpu-native may also run on the render thread inside a submit.
//
// `m_mutex` guards the queue, the in-flight unit, the spent units and the
// counters. A batch unit is a callable that performs the unit's queue writes
// and its submit. A batch thread constructs it, so its allocation happens
// there. The render thread moves it out of a preallocated ring, runs it, and
// keeps it as the in-flight unit. A finished unit moves to a preallocated
// spent ring, and `collectSpent` destroys it: every batch thread call and the
// owner's poll thread run it. The render thread neither allocates nor frees
// for a batch unit, whichever thread reports it done. When the spent ring is
// full, `afterFrame` starts no unit until a collect makes room.
class SubmitGate {
public:
    using Unit = std::function<void()>;

    struct Stats {
        std::uint64_t frames = 0;
        std::uint64_t batches = 0;
        std::uint64_t completed = 0;
        std::uint64_t queued = 0;
        std::uint64_t refused = 0;  // trySubmitBatch on a full queue
        std::uint64_t maxBatchesAheadOfFrame = 0; // batch submissions between two frames
    };

    explicit SubmitGate(std::size_t capacity);
    ~SubmitGate() = default;
    SubmitGate(const SubmitGate&) = delete;
    SubmitGate& operator=(const SubmitGate&) = delete;
    SubmitGate(SubmitGate&&) = delete;
    SubmitGate& operator=(SubmitGate&&) = delete;

    // Render thread: runs the frame's uniform write and submit under the
    // gate, before any batch unit queued since the last frame. Runs `submit()`
    // outside `m_mutex` because only the render thread runs frames and units,
    // and wgpu-native's `wgpuQueueSubmit` can synchronously fire a completed
    // work-done callback (`batchDone()`) on the calling thread.
    template <typename Submit>
    void submitFrame(Submit&& submit) {
        submit();
        const std::lock_guard lock(m_mutex);
        ++m_stats.frames;
        m_batchesSinceFrame = 0;
    }
    // Render thread, after the present or after an idle wait: submits the
    // oldest queued unit when no unit is in flight. Returns true when it
    // submitted one.
    bool afterFrame();

    // Batch threads. Queues a unit and waits while the queue is full. False
    // after close().
    bool submitBatch(Unit unit);
    // Batch threads. False when the queue is full or closed. The unit is left
    // unchanged then.
    bool trySubmitBatch(Unit& unit);

    // The device reported the in-flight unit as done. Moves it to the spent
    // ring without destroying it.
    void batchDone();
    // Any thread but the render thread: destroys the spent units outside
    // `m_mutex`. Returns the count destroyed.
    std::size_t collectSpent();
    // Wakes waiting batch threads and refuses new units.
    void close();
    // Any thread but the render thread, after close() and after the render
    // thread ran its last frame: destroys the units that were queued and
    // never ran, and the spent units. A unit's destructor tells its submitter
    // that it will not run.
    std::size_t discardQueued();

    Stats stats() const;
    bool batchInFlight() const;
    std::size_t spentUnits() const;

private:
    // Under m_mutex. Room was checked before the unit started.
    void pushSpent(Unit unit) noexcept;

    mutable std::mutex m_mutex;
    std::condition_variable m_space; // batch threads wait for room
    std::vector<Unit> m_ring;
    std::uint64_t m_read = 0;
    std::uint64_t m_write = 0;
    Unit m_inFlight;
    // Finished units that wait for collectSpent. Preallocated.
    std::vector<Unit> m_spent;
    std::uint64_t m_spentRead = 0;
    std::uint64_t m_spentWrite = 0;
    bool m_hasInFlight = false;
    bool m_closed = false;
    std::uint64_t m_batchesSinceFrame = 0;
    Stats m_stats;
};

} // namespace nt::realtime
