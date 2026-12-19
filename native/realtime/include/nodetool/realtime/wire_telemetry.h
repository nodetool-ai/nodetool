#pragma once
// Preallocated lock-free live wire telemetry buffers (zero allocations and zero
// locks on realtime audio and render threads).
//
// Thread affinity:
// - Constructed on the prepare thread once per plan via buildFromPlan().
// - Single writer: audio render thread (audio domain) OR render thread (render
//   domain) calls publishControls() / publishAudio() / markWritten() using
//   relaxed atomics into fixed preallocated arrays.
// - Readers: any non-realtime thread calls hasWritten() / appendSnapshot().
// - Destroyed on the prepare or reader thread when the last shared_ptr drops.
#include "control.h"
#include "plan.h"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <vector>

namespace nt::realtime {

enum class WireValueKind : std::uint8_t {
    Control = 0,
    Audio = 1,
};

struct WireTelemetrySample {
    std::string sourceNodeId;
    // Empty for single-output ops/DSP nodes; host resolves the graph handle.
    std::string sourceHandle;
    WireValueKind kind = WireValueKind::Control;
    float value = 0.0f;
    float peak = 0.0f;
    float rms = 0.0f;
};

class WireTelemetryTable {
public:
    struct ControlChannel {
        std::string sourceNodeId;
        std::string sourceHandle;
        unsigned regIndex = 0;
        unsigned width = 1;
    };

    struct AudioChannel {
        std::string sourceNodeId;
        std::string sourceHandle;
        std::size_t nodeIndex = 0;
    };

    WireTelemetryTable(std::vector<ControlChannel> controls, std::vector<AudioChannel> audios);
    ~WireTelemetryTable() = default;
    WireTelemetryTable(const WireTelemetryTable&) = delete;
    WireTelemetryTable& operator=(const WireTelemetryTable&) = delete;

    // Prepare thread only. Extracts control and (optionally) audio output channels.
    static std::shared_ptr<WireTelemetryTable> buildFromPlan(const Plan& plan, ControlDomain domain,
                                                             bool includeAudio);

    std::size_t controlCount() const noexcept { return m_controls.size(); }
    std::size_t audioCount() const noexcept { return m_audios.size(); }
    std::size_t audioNodeIndex(std::size_t index) const noexcept { return m_audios[index].nodeIndex; }
    bool empty() const noexcept { return m_controls.empty() && m_audios.empty(); }

    // Realtime thread only (zero alloc, zero lock):
    void publishControls(std::span<const ControlValue> registers) noexcept;
    void publishAudio(std::size_t index, float peak, float rms) noexcept;
    void markWritten() noexcept { m_written.store(true, std::memory_order_release); }

    // Any thread (lock-free relaxed atomic reads):
    bool hasWritten() const noexcept { return m_written.load(std::memory_order_acquire); }
    void appendSnapshot(std::vector<WireTelemetrySample>& out) const;

private:
    std::vector<ControlChannel> m_controls;
    std::unique_ptr<std::atomic<float>[]> m_controlValues;
    std::vector<AudioChannel> m_audios;
    std::unique_ptr<std::atomic<float>[]> m_audioPeaks;
    std::unique_ptr<std::atomic<float>[]> m_audioRms;
    std::atomic<bool> m_written{false};
};

} // namespace nt::realtime
