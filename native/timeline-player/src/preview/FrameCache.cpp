#include "preview/FrameCache.h"
#include "preview/FfmpegSource.h"
#include "preview/hw/HwInterop.h"

#include "preview/FrameRing.h"

#include <algorithm>
#include <cmath>

namespace nt {

FrameCache::FrameCache(size_t budgetBytes) : m_budget(budgetBytes) {}

void FrameCache::insert(const std::string& source, double ptsSec, std::shared_ptr<DecodedFrame> frame,
                        size_t bytes, double previousPtsSec, const bool* insertsStopped) {
    // Destroy evicted frames outside the lock so av_frame_free / surface release
    // never blocks the render thread's lookup().
    std::vector<std::shared_ptr<DecodedFrame>> retired;
    {
        std::lock_guard lock(m_mutex);
        if (insertsStopped && *insertsStopped) return;
#if NT_HW_D3D11VA
        // Decoder-bound D3D11 frames retain slots in FFmpeg's fixed surface pool.
        // Admit only independent copies belonging to the current renderer device.
        if (frame->hardware) {
            if (!hw::isCacheFrame(frame->frame)) return;
            auto owner = hw::frameDevice(frame->frame);
            if (!owner || (m_device && m_device != owner)) return;
            if (!m_device) m_device = std::move(owner);
        }
#endif
        auto& bySource = m_index[source];
        double linkedPredecessor = -1.0;
        if (previousPtsSec >= 0.0) {
            const auto prev = bySource.find(previousPtsSec);
            if (prev != bySource.end()) {
                if (prev->second->successorPts >= 0.0 && prev->second->successorPts != ptsSec) {
                    const auto oldNext = bySource.find(prev->second->successorPts);
                    if (oldNext != bySource.end() && oldNext->second->predecessorPts == previousPtsSec) {
                        oldNext->second->predecessorPts = -1.0;
                    }
                }
                prev->second->successorPts = ptsSec;
                linkedPredecessor = previousPtsSec;
            }
        }
        const auto existing = bySource.find(ptsSec);
        if (existing != bySource.end()) {
            if (linkedPredecessor >= 0.0) existing->second->predecessorPts = linkedPredecessor;
            m_lru.splice(m_lru.begin(), m_lru, existing->second);  // already cached: refresh
            return;
        }
        m_lru.push_front(Entry{source, ptsSec, std::move(frame), bytes, linkedPredecessor, -1.0});
        // A frame cached earlier that comes next in time is this frame's successor
        // only when a decode run linked them; a seek may have skipped frames.
        bySource[ptsSec] = m_lru.begin();
        if (m_evicted.size() > 256) {
            std::erase_if(m_evicted, [](const Evicted& e) { return e.frame.expired(); });
        }
        m_bytes += bytes;
        m_peakBeforeEviction = std::max(m_peakBeforeEviction, m_bytes);
        evictLocked(retired);
        m_peak = std::max(m_peak, m_bytes);  // after eviction: what the cache holds
    }
}

void FrameCache::evictLocked(std::vector<std::shared_ptr<DecodedFrame>>& retired) {
    while (m_bytes > m_budget && !m_lru.empty()) {
        Entry& victim = m_lru.back();
        auto& bySource = m_index[victim.source];
        // A frame whose successor link points at the victim loses it.
        if (victim.predecessorPts >= 0.0) {
            const auto prev = bySource.find(victim.predecessorPts);
            if (prev != bySource.end() && prev->second->successorPts == victim.pts) {
                prev->second->successorPts = -1.0;
            }
        }
        if (victim.successorPts >= 0.0) {
            const auto next = bySource.find(victim.successorPts);
            if (next != bySource.end() && next->second->predecessorPts == victim.pts) {
                next->second->predecessorPts = -1.0;
            }
        }
        bySource.erase(victim.pts);
        m_bytes -= victim.bytes;
        if (victim.frame.use_count() > 1) m_evicted.push_back({victim.frame, victim.bytes});
        retired.push_back(std::move(victim.frame));
        m_lru.pop_back();
    }
}

const FrameCache::Entry* FrameCache::findProvenLocked(const std::string& source, double targetSec,
                                                      Lru::iterator* outIt) const {
    const auto bySource = m_index.find(source);
    if (bySource == m_index.end() || bySource->second.empty()) {
        return nullptr;
    }
    // The newest cached frame that starts by the target.
    auto it = bySource->second.upper_bound(targetSec + kTimestampEpsilonSec);
    if (it == bySource->second.begin()) {
        return nullptr;
    }
    --it;
    const Entry& e = *it->second;
    if (e.successorPts < 0.0 || frameStartsBy(e.successorPts, targetSec)) {
        return nullptr;
    }
    if (outIt) *outIt = it->second;
    return &e;
}

std::shared_ptr<DecodedFrame> FrameCache::lookup(const std::string& source, double targetSec) {
    std::lock_guard lock(m_mutex);
    Lru::iterator lruIt;
    const Entry* e = findProvenLocked(source, targetSec, &lruIt);
    if (!e) {
        ++m_misses;
        return nullptr;
    }
    ++m_hits;
    m_lru.splice(m_lru.begin(), m_lru, lruIt);
    return e->frame;
}

bool FrameCache::contains(const std::string& source, double targetSec) const {
    std::lock_guard lock(m_mutex);
    return findProvenLocked(source, targetSec) != nullptr;
}

size_t FrameCache::bytes() const {
    std::lock_guard lock(m_mutex);
    return m_bytes;
}

size_t FrameCache::peakBytes() const {
    std::lock_guard lock(m_mutex);
    return m_peak;
}

size_t FrameCache::peakBeforeEvictionBytes() const {
    std::lock_guard lock(m_mutex);
    return m_peakBeforeEviction;
}

size_t FrameCache::pinnedElsewhereBytes() const {
    std::lock_guard lock(m_mutex);
    size_t pinned = 0;
    std::erase_if(m_evicted, [](const Evicted& e) { return e.frame.expired(); });
    for (const Evicted& e : m_evicted) pinned += e.bytes;
    return pinned;
}

long long FrameCache::hits() const {
    std::lock_guard lock(m_mutex);
    return m_hits;
}

long long FrameCache::misses() const {
    std::lock_guard lock(m_mutex);
    return m_misses;
}

void FrameCache::stopInserts(bool& insertsStopped) {
    std::lock_guard lock(m_mutex);
    insertsStopped = true;
}

void FrameCache::eraseSource(const std::string& source) {
    std::vector<std::shared_ptr<DecodedFrame>> retired;
    {
        std::lock_guard lock(m_mutex);
        const auto bySource = m_index.find(source);
        if (bySource == m_index.end()) return;
        for (auto& [pts, it] : bySource->second) {
            m_bytes -= it->bytes;
            if (it->frame.use_count() > 1) m_evicted.push_back({it->frame, it->bytes});
            retired.push_back(std::move(it->frame));
            m_lru.erase(it);
        }
        m_index.erase(bySource);
    }
}

#if NT_HW_D3D11VA
void FrameCache::setDevice(std::shared_ptr<void> device) {
    Lru retired;
    {
        std::lock_guard lock(m_mutex);
        if (m_device == device) return;
        m_device.swap(device);
        retired.swap(m_lru);
        m_evicted.clear();
        m_index.clear();
        m_bytes = 0;
    }
}

#endif

void FrameCache::clear() {
    std::vector<std::shared_ptr<DecodedFrame>> retired;
    {
        std::lock_guard lock(m_mutex);
        retired.reserve(m_lru.size());
        for (Entry& e : m_lru) retired.push_back(std::move(e.frame));
        m_lru.clear();
        m_index.clear();
        m_bytes = 0;
        m_hits = 0;
        m_misses = 0;
        m_peak = 0;
        m_peakBeforeEviction = 0;
        m_evicted.clear();
    }
}

}  // namespace nt
