#include "nodetool/realtime/submit_gate.h"

#include <algorithm>
#include <utility>

namespace nt::realtime {

// The spent ring holds every unit that can finish between two collects: the
// in-flight unit and the units a full queue can still hand out.
SubmitGate::SubmitGate(std::size_t capacity)
    : m_ring(std::max<std::size_t>(capacity, 1)), m_spent(std::max<std::size_t>(capacity, 1) + 2) {}

void SubmitGate::pushSpent(Unit unit) noexcept {
    m_spent[m_spentWrite % m_spent.size()] = std::move(unit);
    ++m_spentWrite;
}

bool SubmitGate::afterFrame() {
    Unit unit;
    {
        const std::lock_guard lock(m_mutex);
        if (m_hasInFlight || m_read == m_write || m_spentWrite - m_spentRead == m_spent.size()) { return false; }
        unit = std::move(m_ring[m_read % m_ring.size()]);
        m_ring[m_read % m_ring.size()] = nullptr;
        ++m_read;
        m_hasInFlight = true;
        ++m_batchesSinceFrame;
        ++m_stats.batches;
        m_stats.maxBatchesAheadOfFrame = std::max(m_stats.maxBatchesAheadOfFrame, m_batchesSinceFrame);
    }
    m_space.notify_one();
    // Only the render thread runs frames and units, so the unit runs outside
    // the lock and may queue another unit.
    unit();
    const std::lock_guard lock(m_mutex);
    if (m_hasInFlight) {
        m_inFlight = std::move(unit);
    } else {
        // The device finished the unit before it was stored.
        pushSpent(std::move(unit));
    }
    return true;
}

bool SubmitGate::submitBatch(Unit unit) {
    collectSpent();
    std::unique_lock lock(m_mutex);
    m_space.wait(lock, [this] { return m_closed || m_write - m_read < m_ring.size(); });
    if (m_closed) { return false; }
    m_ring[m_write % m_ring.size()] = std::move(unit);
    ++m_write;
    ++m_stats.queued;
    return true;
}

bool SubmitGate::trySubmitBatch(Unit& unit) {
    collectSpent();
    const std::lock_guard lock(m_mutex);
    if (m_closed || m_write - m_read == m_ring.size()) {
        ++m_stats.refused;
        return false;
    }
    m_ring[m_write % m_ring.size()] = std::move(unit);
    ++m_write;
    ++m_stats.queued;
    return true;
}

void SubmitGate::batchDone() {
    const std::lock_guard lock(m_mutex);
    if (!m_hasInFlight) { return; }
    // An empty m_inFlight means the unit still runs on the render thread,
    // which moves it to the spent ring itself.
    if (m_inFlight) { pushSpent(std::move(m_inFlight)); }
    m_inFlight = nullptr;
    m_hasInFlight = false;
    ++m_stats.completed;
}

std::size_t SubmitGate::collectSpent() {
    std::size_t count = 0;
    for (;;) {
        Unit spent; // destroyed after the lock is released
        {
            const std::lock_guard lock(m_mutex);
            if (m_spentRead == m_spentWrite) { return count; }
            spent = std::move(m_spent[m_spentRead % m_spent.size()]);
            m_spent[m_spentRead % m_spent.size()] = nullptr;
            ++m_spentRead;
        }
        ++count;
    }
}

std::size_t SubmitGate::discardQueued() {
    std::size_t count = collectSpent();
    for (;;) {
        Unit queued; // destroyed after the lock is released
        {
            const std::lock_guard lock(m_mutex);
            if (m_read == m_write) { break; }
            queued = std::move(m_ring[m_read % m_ring.size()]);
            m_ring[m_read % m_ring.size()] = nullptr;
            ++m_read;
        }
        ++count;
    }
    m_space.notify_all();
    return count;
}

void SubmitGate::close() {
    {
        const std::lock_guard lock(m_mutex);
        m_closed = true;
    }
    m_space.notify_all();
}

SubmitGate::Stats SubmitGate::stats() const {
    const std::lock_guard lock(m_mutex);
    return m_stats;
}

bool SubmitGate::batchInFlight() const {
    const std::lock_guard lock(m_mutex);
    return m_hasInFlight;
}

std::size_t SubmitGate::spentUnits() const {
    const std::lock_guard lock(m_mutex);
    return static_cast<std::size_t>(m_spentWrite - m_spentRead);
}

} // namespace nt::realtime
