#pragma once

#include <nodetool/runs/reconnect_policy.h>
#include <nodetool/runs/runs.h>
#include <nodetool/session/session.h>

#include <memory>
#include <string>

namespace nodetool::runs::server {

// Value options. The backend opens the run socket (<baseUrl>/ws) at once and
// reconnects by `policy` until shutdown.
struct ServerOptions {
    // Shared with the embedder's other domains: the run socket feeds the
    // session's change feed as its external source, and the session's net::Client
    // supplies egress defaults. The caller owns session->shutdown().
    std::shared_ptr<nodetool::session::ServerSession> session;
    // Used without a session.
    std::string baseUrl;
    std::string token;
    // run_job_request user_id. The editor's default is "1".
    std::string userId = "1";
    ReconnectPolicy policy;
    std::shared_ptr<Lane> work;
};

Result<std::unique_ptr<Runs>> open(ServerOptions options);

// The tab's project: empty for Personal. Every socket open sends it as
// set_open_project, and a change sends it again while the socket is open.
// Ignored for a Runs that is not a server backend. Thread-safe.
void setOpenProject(Runs& runs, std::string projectId);

// Retries the socket now, like the web's retryNow: a pending wait is cancelled, the
// attempt count restarts and a backend that gave up tries again. Does nothing
// while a socket is open or opening. Thread-safe.
void reconnectNow(Runs& runs);
// Sends reconnect_job with last_seq for every run still in flight while the
// socket is open, as every socket open does. It runs on the backend's lane, so
// it follows commands sent before it. Unsupported for a Runs that is not a
// server backend. Thread-safe.
Op<void> resumeRuns(Runs& runs);

} // namespace nodetool::runs::server
