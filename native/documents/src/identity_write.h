#pragma once

#include <nodetool/documents/server.h>

#include <stop_token>
#include <string>
#include <string_view>

namespace nodetool::documents::server::internal {

// Computes lowercase hex HMAC-SHA256(key, message) per RFC 2104 / FIPS 180-4.
// Pure and thread-safe.
std::string hmacSha256Hex(std::string_view key, std::string_view message);

// Proves the server's expectedInstance HMAC-SHA256 secret on /ready, then sends
// the JSON POST on the same keep-alive HTTP/1.1 connection via nodetool_net.
// Runs synchronously on the calling Work thread; stop cancels the wait promptly.
Result<Response> identityWrite(const Request& request, const std::string& expectedInstance,
                               int timeoutMs, std::stop_token stop);

} // namespace nodetool::documents::server::internal
