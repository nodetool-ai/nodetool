#pragma once

#include <nodetool/rows/rows.h>

#include <chrono>
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
#include <string>

namespace nodetool::rows::server {

// Immutable after handoff. signedOut must be nonblocking and thread-safe.
struct Authorization {
    std::string token;
    std::function<bool()> signedOut;
};

using Authorizer = std::function<Result<Authorization>(std::stop_token)>;

// Immutable wire values.
struct Request {
    std::string url;
    std::map<std::string, std::string> headers;
    Priority priority = Priority::Default;
    bool head = false;
    bool post = false;
    std::string body;
};

// Immutable wire response, handed from Net to Work.
struct Response {
    int status = 0;
    std::map<std::string, std::string> headers;
    std::string body;
    bool framed = true;
};

using Reply = std::function<void(Result<Response>)>;

// Thread-safe admission. Implementations never invoke reply while holding a mutex.
// shutdown stops every accepted request and returns within deadline.
class Transport {
public:
    virtual ~Transport() = default;
    virtual void send(Request request, Reply reply, std::stop_token stop) = 0;
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
    virtual void watchSession(std::function<bool()> signedOut, std::function<void()> expired) = 0;
};

// Immutable options. Authorizer runs only on Work. accountKey is the stable account ID.
struct ServerOptions {
    std::string baseUrl;
    Authorizer authorizer;
    std::string token;
    std::string accountKey;
    unsigned connections = 6;
    // 0 uses Lane::workThreads().
    unsigned workThreads = 0;
    // Injection permits socket-free protocol tests. Rows owns the supplied transport.
    std::unique_ptr<Transport> transport;
};

Result<std::unique_ptr<Rows>> open(ServerOptions options, RowGrants grants);

// Stops admission and wakes pending operations without joining lane threads.
void requestStop(Rows& rows);

std::unique_ptr<Transport> makeTransport(unsigned connections = 6);

} // namespace nodetool::rows::server
