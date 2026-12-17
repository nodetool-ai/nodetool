#pragma once

#include <algorithm>
#include <cmath>
#include <functional>

namespace nodetool::runs {

// Immutable value. The reconnect schedule of the web socket manager; the defaults
// are the web values. Source: web/src/lib/websocket/WebSocketManager.ts
// (getReconnectDelay, shouldReconnect) and RECONNECT_INTERVAL_MS in
// GlobalWebSocketManager.ts. A Qt-free copy of node-editor's ReconnectPolicy.
struct ReconnectPolicy {
    int intervalMs = 1000;
    double decay = 1.5;
    int maxIntervalMs = 30000;
    // Consecutive attempts before giving up. The web default is unlimited, written here as 0.
    int maxAttempts = 0;
    // Returns a value in [0, 1). Null uses the backend's own generator. Called on
    // the backend's socket thread.
    std::function<double()> jitter;

    // The wait before the attempt that follows `failures` earlier attempts. The
    // delay scales by 0.5 plus half of `random`, so clients that dropped together
    // do not return in lockstep.
    int delayMs(int failures, double random) const {
        const double raw = std::min(intervalMs * std::pow(decay, failures), static_cast<double>(maxIntervalMs));
        return static_cast<int>(std::lround(raw * (0.5 + random * 0.5)));
    }
    bool allows(int failures) const { return maxAttempts <= 0 || failures < maxAttempts; }
    // Close codes that retrying cannot fix. The web keeps 1001 and 1011 retryable.
    static bool terminalCloseCode(int code) {
        return code == 1008 || code == 1009 || code == 1010 || code == 4000 || code == 4001 || code == 4003;
    }
};

} // namespace nodetool::runs
