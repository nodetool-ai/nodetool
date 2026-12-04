#pragma once

#include <nodetool/documents/documents.h>

#include <chrono>
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
#include <string>

namespace nodetool::documents::server {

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
    // A POST with this JSON body when post is set.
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
    // When set, document writes go only to the server that proves this instance
    // secret on the same connection.
    std::string expectedInstance;
    // 0 uses Lane::workThreads().
    unsigned workThreads = 0;
    // Injection permits socket-free protocol tests. Documents owns the supplied transport.
    std::unique_ptr<Transport> transport;
};

Result<std::unique_ptr<Documents>> open(ServerOptions options, DocumentGrants grants);

// Stops admission and wakes pending operations without joining lane threads.
void requestStop(Documents& documents);

// Executes a tRPC query (`mutation == false`) or mutation (`mutation == true`) on a
// ServerDocuments backend and returns the JSON-serialized `result.data` payload.
Op<std::string> callTrpc(Documents& documents, std::string procedure, std::string inputJson, bool mutation);

std::unique_ptr<Transport> makeTransport(unsigned connections = 6);

} // namespace nodetool::documents::server
