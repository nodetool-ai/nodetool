#pragma once

#include "common/save_json.h"

// Thin forwarding header keeping nodetool::daemon::server::savejson wired to
// the single shared Qt-free implementation in native/document-cores/common/.
// Free functions with no mutable state: safe on any thread.
namespace nodetool::daemon::server::savejson {

using nodetool::document_cores::savejson::inOrderOf;
using nodetool::document_cores::savejson::isValidUtf8;
using nodetool::document_cores::savejson::jsNumber;
using nodetool::document_cores::savejson::kMaxJsonDepth;
using nodetool::document_cores::savejson::Ordered;
using nodetool::document_cores::savejson::parseStrict;
using nodetool::document_cores::savejson::sanitizeUtf8;
using nodetool::document_cores::savejson::stringify;
using nodetool::document_cores::savejson::stringifyExact;
using nodetool::document_cores::savejson::stringifyJsCompat;

} // namespace nodetool::daemon::server::savejson
