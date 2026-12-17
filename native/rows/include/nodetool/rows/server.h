#pragma once

#include <nodetool/rows/rows.h>
#include <nodetool/session/session.h>
#include <nodetool/session/transport.h>

#include <chrono>
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
#include <string>

namespace nodetool::rows::server {

using Authorization = nodetool::session::Authorization;
using Authorizer = nodetool::session::Authorizer;
using Request = nodetool::session::Request;
using Response = nodetool::session::Response;
using Sink = nodetool::session::Sink;
using Reply = nodetool::session::Reply;
using Transport = nodetool::session::Transport;

// Immutable options. Authorizer runs only on Work. accountKey is the stable account ID.
struct ServerOptions {
    std::string baseUrl;
    Authorizer authorizer;
    std::string token;
    std::string accountKey;
    unsigned connections = 6;
    // When set, row requests go only to the server that proves this instance
    // secret on the same connection.
    std::string expectedInstance;
    // 0 uses Lane::workThreads().
    unsigned workThreads = 0;
    // Injection permits socket-free protocol tests. Rows owns the supplied transport.
    std::unique_ptr<Transport> transport;
    // Optional shared ServerSession for sharing HTTP connections and one WebSocket change feed
    // across domains. When provided, caller retains ownership of session->shutdown().
    std::shared_ptr<nodetool::session::ServerSession> session;
};

Result<std::unique_ptr<Rows>> open(ServerOptions options, RowGrants grants);

// Stops admission and wakes pending operations without joining lane threads.
void requestStop(Rows& rows);

std::unique_ptr<Transport> makeTransport(unsigned connections = 6);

} // namespace nodetool::rows::server
