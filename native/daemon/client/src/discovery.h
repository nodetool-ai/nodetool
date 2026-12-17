#pragma once

#include "nodetool/daemon/client.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/frame.h"

#include <atomic>
#include <cstdint>

// Discovery and on-demand start of daemon.md 6.2. Blocking, worker threads
// and the client's IO thread only.
namespace nodetool::daemon::detail {

// One established session. `decoder` holds the bytes read after the welcome.
struct Connected {
    transport::Fd fd;
    wire::Welcome welcome;
    wire::FrameDecoder decoder;
};

// Immutable inputs of one discovery run.
struct DiscoveryInput {
    const ConnectOptions& options;
    const transport::Endpoint& endpoint;
    const wire::Hello& hello;
    // Set by shutdown: the run ends with Cancelled at its next step.
    const std::atomic<bool>& stop;
    // Counts the daemon processes this run started.
    std::atomic<std::uint64_t>& launches;
    // When true, do not spawn a daemon or send retire frames (used during the
    // 5 s post-upgrade-goodbye grace window of daemon.md 6.5).
    bool connectOnly = false;
};

// Step 2 alone: connect, send hello, read welcome. NotFound: nothing listens.
Result<Connected> handshake(const DiscoveryInput& input);
// Steps 1 to 5.
Result<Connected> discover(const DiscoveryInput& input);

} // namespace nodetool::daemon::detail
