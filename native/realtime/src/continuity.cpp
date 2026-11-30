#include "nodetool/realtime/continuity.h"

#include <algorithm>

namespace nt::realtime {

std::uint64_t continuityHash(std::string_view text) noexcept {
    std::uint64_t hash = 14695981039346656037ull;
    for (const unsigned char byte : text) { hash = (hash ^ byte) * 1099511628211ull; }
    return hash;
}

void SinkContinuity::beginPlan() noexcept {
    m_swapped = true;
    for (std::size_t i = 0; i < m_count; ++i) { m_sinks[i].seen = false; }
}

bool SinkContinuity::apply(std::uint64_t node, std::uint64_t subgraph, std::span<const std::span<float>> channels) noexcept {
    const auto end = m_sinks.begin() + static_cast<std::ptrdiff_t>(m_count);
    auto sink = std::find_if(m_sinks.begin(), end, [node](const Sink& entry) { return entry.node == node; });
    if (sink == end) {
        if (m_count == kCapacity) { return false; }
        *sink = Sink{node, subgraph};
        ++m_count;
    }
    sink->seen = true;
    const auto count = std::min(channels.size(), kChannels);
    if (m_swapped && sink->history && sink->subgraph != subgraph && !channels.empty() && !channels[0].empty()) {
        for (std::size_t c = 0; c < count; ++c) {
            sink->offset[c] = 2.0f * sink->last[c] - sink->beforeLast[c] - channels[c][0];
        }
        sink->remaining = kRampFrames;
        ++m_ramps;
    }
    sink->subgraph = subgraph;
    const auto frames = channels.empty() ? std::size_t{0} : channels[0].size();
    if (sink->remaining > 0) {
        const auto ramped = std::min<std::size_t>(frames, sink->remaining);
        for (std::size_t c = 0; c < count; ++c) {
            for (std::size_t frame = 0; frame < ramped; ++frame) {
                const auto weight = static_cast<float>(sink->remaining - frame - 1) / static_cast<float>(kRampFrames - 1);
                channels[c][frame] += sink->offset[c] * weight;
            }
        }
        sink->remaining -= static_cast<unsigned>(ramped);
    }
    if (frames >= 2) {
        for (std::size_t c = 0; c < count; ++c) {
            sink->beforeLast[c] = channels[c][frames - 2];
            sink->last[c] = channels[c][frames - 1];
        }
        sink->history = true;
    }
    return true;
}

void SinkContinuity::endQuantum() noexcept {
    if (!m_swapped) { return; }
    m_swapped = false;
    // In place and in order. std::stable_partition takes a heap buffer when
    // an entry fails the predicate, and this runs on the audio render thread.
    std::size_t kept = 0;
    for (std::size_t i = 0; i < m_count; ++i) {
        if (!m_sinks[i].seen) { continue; }
        if (kept != i) { m_sinks[kept] = m_sinks[i]; }
        ++kept;
    }
    m_count = kept;
}

} // namespace nt::realtime
