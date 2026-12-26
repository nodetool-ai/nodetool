#pragma once

#include <cstdint>
#include <string>
#include <string_view>

// Unicode Normalization Form C (UAX #15, Unicode 17.0.0) and ECMAScript-compatible
// Unicode whitespace / lowercase helpers over UTF-8 strings, without external
// dependencies (no ICU).
// Free functions with no mutable state: thread-safe.
namespace nodetool::daemon::server::unicode {

std::string normalizeNfc(std::string_view utf8);
bool isUnicodeWhitespace(std::uint32_t cp) noexcept;
std::string trimUnicode(std::string_view utf8);
std::string replaceUnicodeWhitespaceWithDash(std::string_view utf8);
std::string toLowerUnicode(std::string_view utf8);

} // namespace nodetool::daemon::server::unicode
