#pragma once

#include <nodetool/net/client.h>
#include <nodetool/session/transport.h>

#include <stop_token>
#include <string>
#include <string_view>

namespace nodetool::session {

// Computes lowercase hex HMAC-SHA256(key, message) per RFC 2104 / FIPS 180-4.
// Pure and thread-safe.
std::string hmacSha256Hex(std::string_view key, std::string_view message);

// Proves expectedInstance via HMAC-SHA256 on GET /ready (never sending auth credentials on
// Step 1), then executes `request` strictly over the exact same pinned HTTP/1.1 connection
// via nodetool::net::Client::pinnedExchange.
// Async entry point returning Op<Response>.
Op<Response> pinnedIdentityExchange(nodetool::net::Client& client,
                                    Request request,
                                    std::string expectedInstance,
                                    int timeoutMs = 30000,
                                    std::stop_token stop = {});

// Synchronous worker-thread wrapper around pinnedIdentityExchange.
Result<Response> pinnedIdentityRequest(nodetool::net::Client& client,
                                       const Request& request,
                                       std::string_view expectedInstance,
                                       int timeoutMs = 30000,
                                       std::stop_token stop = {});

} // namespace nodetool::session
