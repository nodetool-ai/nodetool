#pragma once

#include <nodetool/documents/server.h>

#include <stop_token>
#include <string>

namespace nodetool::documents::server::internal {

// Proves the server's expectedInstance HMAC-SHA256 secret on /ready, then sends
// the JSON POST on that same HTTP/1.1 connection. Runs synchronously on the
// calling Work thread; stop cancels the wait within a few milliseconds.
Result<Response> identityWrite(const Request& request, const std::string& expectedInstance,
                               int timeoutMs, std::stop_token stop);

} // namespace nodetool::documents::server::internal
