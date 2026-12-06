#pragma once

#include <array>
#include <cstdint>
#include <string_view>

namespace nodetool::daemon::wire::detail {

// FIPS 180-4 SHA-256 of a byte string. Pure function, thread-safe.
std::array<std::uint8_t, 32> sha256(std::string_view data) noexcept;

} // namespace nodetool::daemon::wire::detail
