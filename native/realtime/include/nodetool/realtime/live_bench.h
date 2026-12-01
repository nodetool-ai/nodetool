#pragma once

#include <span>
#include <string>

namespace nt::realtime {

// `<runner> live bench plan.json --profile NAME --seconds S [--null-audio]
// [--budget FILE] [--json FILE]`: runs a live session under one load profile
// of design section 13 and reports its worst values. With --budget it exits 1
// when a value misses the budget. Host thread only.
int liveBenchMain(std::span<const std::string> arguments);

} // namespace nt::realtime
