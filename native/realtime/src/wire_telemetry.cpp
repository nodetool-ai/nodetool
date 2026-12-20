#include "nodetool/realtime/wire_telemetry.h"

#include <cmath>
#include <string_view>
#include <unordered_set>

namespace nt::realtime {
namespace {

int hexDigit(char c) noexcept {
    if (c >= '0' && c <= '9') { return c - '0'; }
    if (c >= 'a' && c <= 'f') { return 10 + (c - 'a'); }
    if (c >= 'A' && c <= 'F') { return 10 + (c - 'A'); }
    return -1;
}

std::string percentDecode(std::string_view input) {
    std::string out;
    out.reserve(input.size());
    for (std::size_t i = 0; i < input.size(); ++i) {
        if (input[i] == '%' && i + 2 < input.size()) {
            const int hi = hexDigit(input[i + 1]);
            const int lo = hexDigit(input[i + 2]);
            if (hi >= 0 && lo >= 0) {
                const auto byte = (static_cast<unsigned>(hi) << 4u) | static_cast<unsigned>(lo);
                out.push_back(static_cast<char>(byte));
                i += 2;
                continue;
            }
        }
        out.push_back(input[i]);
    }
    return out;
}

bool parseOutputSyntheticNode(std::string_view raw, std::string& nodeId, std::string& handle) {
    constexpr std::string_view kPrefix = "@output:";
    if (raw.size() <= kPrefix.size() || raw.substr(0, kPrefix.size()) != kPrefix) { return false; }
    const std::size_t sep = raw.find(':', kPrefix.size());
    if (sep == std::string_view::npos || sep == kPrefix.size() || sep + 1 >= raw.size()) { return false; }
    nodeId = percentDecode(raw.substr(kPrefix.size(), sep - kPrefix.size()));
    handle = percentDecode(raw.substr(sep + 1));
    return !nodeId.empty() && !handle.empty();
}

} // namespace

WireTelemetryTable::WireTelemetryTable(std::vector<ControlChannel> controls, std::vector<AudioChannel> audios)
    : m_controls(std::move(controls)),
      m_controlValues(m_controls.empty() ? nullptr : std::make_unique<std::atomic<float>[]>(m_controls.size())),
      m_audios(std::move(audios)),
      m_audioPeaks(m_audios.empty() ? nullptr : std::make_unique<std::atomic<float>[]>(m_audios.size())),
      m_audioRms(m_audios.empty() ? nullptr : std::make_unique<std::atomic<float>[]>(m_audios.size())) {
    for (std::size_t i = 0; i < m_controls.size(); ++i) {
        m_controlValues[i].store(0.0f, std::memory_order_relaxed);
    }
    for (std::size_t i = 0; i < m_audios.size(); ++i) {
        m_audioPeaks[i].store(0.0f, std::memory_order_relaxed);
        m_audioRms[i].store(0.0f, std::memory_order_relaxed);
    }
}

std::shared_ptr<WireTelemetryTable> WireTelemetryTable::buildFromPlan(const Plan& plan, ControlDomain domain,
                                                                      bool includeAudio) {
    const std::string_view domainName = domain == ControlDomain::audio ? "audio" : "render";
    std::vector<ControlChannel> controls;
    std::unordered_set<std::string> multiOutputNodes;
    std::unordered_set<std::string> seenControlKeys;

    const auto makeKey = [](const std::string& node, const std::string& handle) {
        std::string key;
        key.reserve(node.size() + 1 + handle.size());
        key.append(node);
        key.push_back('\0');
        key.append(handle);
        return key;
    };

    if (plan.is_object() && plan.contains("control") && plan["control"].is_object()) {
        const auto& control = plan["control"];
        // Pass 1: explicit multi-output channels (@output:<encodedNode>:<encodedPort>).
        for (const auto* listName : {"ops", "stateful"}) {
            if (!control.contains(listName) || !control[listName].is_array()) { continue; }
            for (const auto& op : control[listName]) {
                if (!op.is_object() || op.value("domain", std::string()) != domainName) { continue; }
                const std::string rawNode = op.value("node", std::string());
                std::string nodeId;
                std::string handle;
                if (!parseOutputSyntheticNode(rawNode, nodeId, handle)) { continue; }
                const unsigned outReg = op.value("out", 0u);
                const unsigned width = (op.contains("values") && op["values"].is_array() && op.value("op", std::string()) == "constant")
                    ? static_cast<unsigned>(std::max<std::size_t>(1, op["values"].size()))
                    : 1u;
                multiOutputNodes.insert(nodeId);
                if (seenControlKeys.insert(makeKey(nodeId, handle)).second) {
                    controls.push_back({std::move(nodeId), std::move(handle), outReg, width});
                }
            }
        }
        // Pass 2: single-output graph control nodes (skipping synthetic @... ops and
        // multi-output parent ops whose individual ports were captured in pass 1).
        for (const auto* listName : {"ops", "stateful"}) {
            if (!control.contains(listName) || !control[listName].is_array()) { continue; }
            for (const auto& op : control[listName]) {
                if (!op.is_object() || op.value("domain", std::string()) != domainName) { continue; }
                const std::string rawNode = op.value("node", std::string());
                if (rawNode.empty() || rawNode.front() == '@' || multiOutputNodes.contains(rawNode)) { continue; }
                const unsigned outReg = op.value("out", 0u);
                if (seenControlKeys.insert(makeKey(rawNode, {})).second) {
                    controls.push_back({rawNode, {}, outReg, 1u});
                }
            }
        }
    }

    std::vector<AudioChannel> audios;
    if (includeAudio && plan.is_object() && plan.contains("audio") && plan["audio"].is_object() &&
        plan["audio"].contains("nodes") && plan["audio"]["nodes"].is_array()) {
        const auto& nodes = plan["audio"]["nodes"];
        audios.reserve(nodes.size());
        for (std::size_t i = 0; i < nodes.size(); ++i) {
            const std::string nodeId = nodes[i].value("node", std::string());
            if (nodeId.empty()) { continue; }
            audios.push_back({nodeId, {}, i});
        }
    }

    return std::make_shared<WireTelemetryTable>(std::move(controls), std::move(audios));
}

void WireTelemetryTable::publishControls(std::span<const ControlValue> registers) noexcept {
    const std::size_t count = m_controls.size();
    for (std::size_t i = 0; i < count; ++i) {
        const unsigned reg = m_controls[i].regIndex;
        if (reg < registers.size()) {
            const double raw = registers[reg].lanes[0];
            const float val = std::isfinite(raw) ? static_cast<float>(raw) : 0.0f;
            m_controlValues[i].store(val, std::memory_order_relaxed);
        }
    }
    if (count > 0) {
        m_written.store(true, std::memory_order_release);
    }
}

void WireTelemetryTable::publishAudio(std::size_t index, float peak, float rms) noexcept {
    if (index < m_audios.size()) {
        m_audioPeaks[index].store(std::isfinite(peak) ? peak : 0.0f, std::memory_order_relaxed);
        m_audioRms[index].store(std::isfinite(rms) ? rms : 0.0f, std::memory_order_relaxed);
    }
}

void WireTelemetryTable::appendSnapshot(std::vector<WireTelemetrySample>& out) const {
    out.reserve(out.size() + m_controls.size() + m_audios.size());
    for (std::size_t i = 0; i < m_controls.size(); ++i) {
        WireTelemetrySample sample;
        sample.sourceNodeId = m_controls[i].sourceNodeId;
        sample.sourceHandle = m_controls[i].sourceHandle;
        sample.kind = WireValueKind::Control;
        sample.value = m_controlValues[i].load(std::memory_order_relaxed);
        out.push_back(std::move(sample));
    }
    for (std::size_t i = 0; i < m_audios.size(); ++i) {
        WireTelemetrySample sample;
        sample.sourceNodeId = m_audios[i].sourceNodeId;
        sample.sourceHandle = m_audios[i].sourceHandle;
        sample.kind = WireValueKind::Audio;
        sample.peak = m_audioPeaks[i].load(std::memory_order_relaxed);
        sample.rms = m_audioRms[i].load(std::memory_order_relaxed);
        sample.value = sample.rms;
        out.push_back(std::move(sample));
    }
}

} // namespace nt::realtime
