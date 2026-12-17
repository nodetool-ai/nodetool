#pragma once

#include "nodetool/graph_runner.h"

#include <functional>
#include <stop_token>
#include <string>

namespace gr {

// Loopback HTTP endpoint of a running provider sidecar.
// Never write `token` to logs.
struct SidecarEndpoint {
  std::string baseUrl;
  std::string token;
};

// Resolves a sidecar endpoint on demand (starting the sidecar lazily on the
// first provider call). Invoked on a host I/O lane thread. `done` may be
// called on any thread, once.
using SidecarEndpointResolver = std::function<void(
    std::stop_token stop,
    std::function<void(bool ok, SidecarEndpoint endpoint, std::string error)> done)>;

// Grants `provider:*:open`, `provider:*:next`, `provider:*:close`, and
// `provider:*:call` as binary asynchronous context operations forwarded over
// the sidecar's `/ws` MsgPack WebSocket bridge. Returns false when built
// without curl/WebSocket support.
bool installSidecarProviderBridge(HostOptions& options, SidecarEndpointResolver resolver);

}  // namespace gr
