#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

namespace nt::realtime {

// 64-bit FNV-1a of a sink's node id or subgraphHash. Prepare thread. Two
// distinct strings with one hash make the sink skip one ramp, which leaves
// the step an edit without the ramp would have.
std::uint64_t continuityHash(std::string_view text) noexcept;

// Continuity at the audio sinks across plan swaps (section 11.3, F48). Owned
// by the live session and touched only by the audio render thread: it outlives
// the plans because the old plan is retired before the new plan's first
// quantum runs and cannot be read then. Fixed capacity, no allocation.
//
// Each sink remembers its last two output samples per channel. In the first
// quantum after a swap, a sink whose subgraphHash changed predicts its first
// sample from the prior slope (2 * old[N-1] - old[N-2]) and adds the
// difference to the new output with a linear decay to zero over kRampFrames.
// A sink whose subgraphHash is unchanged passes its samples through, so the
// output bytes equal a run without the swap.
class SinkContinuity {
public:
    static constexpr unsigned kRampFrames = 256;
    static constexpr std::size_t kCapacity = 16;
    static constexpr std::size_t kChannels = 2;

    // After a swap, before the new plan's first quantum.
    void beginPlan() noexcept;
    // One sink of the current quantum, in place. `channels` holds one span
    // per output channel, each of the quantum's length. Returns false when
    // the table is full and the sink runs without continuity.
    bool apply(std::uint64_t node, std::uint64_t subgraph, std::span<const std::span<float>> channels) noexcept;
    // After every sink of the quantum. In the first quantum of a plan, it
    // drops the sinks the plan no longer has.
    void endQuantum() noexcept;

    std::size_t size() const noexcept { return m_count; }
    std::uint64_t ramps() const noexcept { return m_ramps; }

private:
    struct Sink {
        std::uint64_t node = 0;
        std::uint64_t subgraph = 0;
        std::array<float, kChannels> last{};
        std::array<float, kChannels> beforeLast{};
        std::array<float, kChannels> offset{};
        unsigned remaining = 0;
        bool history = false;
        bool seen = false;
    };
    std::array<Sink, kCapacity> m_sinks{};
    std::size_t m_count = 0;
    std::uint64_t m_ramps = 0;
    bool m_swapped = false;
};

} // namespace nt::realtime
