#pragma once

#include <string>
#include <string_view>

// Unicode Normalization Form C (UAX #15, Unicode 17.0.0) over UTF-8 strings.
// Matches JavaScript `String.prototype.normalize("NFC")` across macOS, Linux,
// and Windows without external dependencies (no ICU).
// Free function with no mutable state: thread-safe.
namespace nodetool::daemon::server::unicode {

std::string normalizeNfc(std::string_view utf8);

} // namespace nodetool::daemon::server::unicode
