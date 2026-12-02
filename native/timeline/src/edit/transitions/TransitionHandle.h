#pragma once
#include "model/generated/TimelineSchema.h"
#include <optional>

namespace nt::edit::transitions {
// End trim for transition growth, including source curves. The shared trim
// still refuses those curves, so this port owns only the outgoing handle.
// Nothing: the clip cannot grow by `missingMs`.
std::optional<nt::schema::TimelineClip> extendHandle(const nt::schema::TimelineClip& clip, double missingMs,
                                                     std::optional<double> sourceCapMs = std::nullopt);
}
