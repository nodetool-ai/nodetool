#pragma once
// Internal canonical validation for plan["analysis"], signal.read ops, and
// renderConstant collisions shared across plan.cpp, render.cpp, control.cpp,
// and analysis.cpp (WP22, RT-D7h, RT-F20).
#include "nodetool/realtime/plan.h"
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>

namespace nt::realtime::detail {

constexpr std::uint32_t kMaxAnalysisId = 99999;
constexpr std::size_t kMaxAnalysisItems = 10000;

struct ValidatedAnalysisInfo {
    // signalId -> declared output width (1 for level/spectrum/onset, 1..4 for control)
    std::unordered_map<std::uint32_t, std::uint32_t> signalWidths;
    // render register indices written by signal.read ops
    std::unordered_set<std::uint32_t> signalReadRegisters;
};

// Checks that `value` is a finite integral JSON number within [minValue, maxValue]
// before narrowing to uint32_t (avoids float-to-unsigned UB on out-of-range floats).
bool readBoundedUint(const Plan& value,
                     std::uint32_t minValue,
                     std::uint32_t maxValue,
                     std::uint32_t& out);

// Canonical schema + semantic validator for plan["analysis"], signal.read ops,
// and params[].renderConstant collisions. When `audioRegisters` is non-null,
// also verifies that kind=="control" entries reference an audio-domain producer.
std::optional<Diagnostic> validatePlanAnalysis(
    const Plan& plan,
    const std::unordered_map<std::string, std::size_t>* audioRegisters = nullptr,
    ValidatedAnalysisInfo* out = nullptr);

} // namespace nt::realtime::detail
