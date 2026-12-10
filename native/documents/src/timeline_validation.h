#pragma once

#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>

#include <nlohmann/json.hpp>

namespace nodetool::documents::detail {

// Validates a complete timeline save input JSON object (`timelineUpdateInput`,
// including strict `document`) against the generated C++ protocol validator.
// Stateless and thread-safe.
Result<void> validateTimelineUpdateJson(const nlohmann::json& input);

// Validates the complete save input of `kind` (`timelineUpdateInput`,
// `jsScriptUpdateInput`, `applicationUpdateInput`). A kind with no native save
// schema passes. Stateless and thread-safe.
Result<void> validateSaveInputJson(DocumentKind kind, const nlohmann::json& input);

} // namespace nodetool::documents::detail
