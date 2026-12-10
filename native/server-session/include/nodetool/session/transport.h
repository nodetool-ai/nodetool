#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/net/client.h>

#include <chrono>
#include <cstddef>
#include <functional>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <stop_token>
#include <string>
#include <thread>

namespace nodetool::session {

// Immutable after handoff. signedOut must be nonblocking and thread-safe.
struct Authorization {
    std::string token;
    std::function<bool()> signedOut;
};

using Authorizer = std::function<Result<Authorization>(std::stop_token)>;

// Immutable wire request supporting buffered GET/HEAD/POST and streaming via accept/sink.
struct Request {
    std::string url;
    std::map<std::string, std::string> headers;
    Priority priority = Priority::Default;
    bool head = false;
    bool post = false;
    std::string body;
    // A POST body read in pieces on Net, so a large file is never held in
    // memory. It replaces `body`, and the request then has no total timeout.
    nodetool::net::BodyReader bodyReader;
    std::optional<std::uint64_t> contentLength;
    // Runs once on Net with the status and lower-case headers before the first sink call.
    // False ends the transfer before any body byte reaches the sink.
    std::function<bool(int, const std::map<std::string, std::string>&)> accept;
    // Maximum buffered response bytes when no Sink is provided (0 = default 64 MiB).
    std::size_t maxResponseBytes = 0;
    // Optional egress policy override (e.g. loopback-only for plaintext http:// sessions with credentials).
    std::shared_ptr<const nodetool::net::EgressPolicy> egress = {};
};

// Immutable wire response, handed from Net to Work.
struct Response {
    int status = 0;
    std::map<std::string, std::string> headers;
    std::string body;
    // False for a body that ends only at connection close: a cut connection looks the same.
    bool framed = true;
};

// Transport invokes sink with bounded buffers. It resumes only after acknowledgement.
using Sink = std::function<void(Bytes, std::function<void(Result<void>)>)>;
using Reply = std::function<void(Result<Response>)>;
using Send = std::function<void(Request, Sink, Reply, std::stop_token)>;

// Thread-safe admission. Implementations never invoke sink or reply while holding a mutex.
// shutdown stops every accepted request and returns within deadline.
class Transport {
public:
    virtual ~Transport() = default;
    virtual void send(Request request, Sink sink, Reply reply, std::stop_token stop) = 0;

    // Convenience buffered overload delegating with an empty Sink.
    void send(Request request, Reply reply, std::stop_token stop) {
        send(std::move(request), Sink{}, std::move(reply), std::move(stop));
    }

    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
    virtual void watchSession(std::function<bool()> signedOut, std::function<void()> expired) = 0;
    // Signals shutdown/stop without joining threads. Safe to call from any thread.
    virtual void requestStop() {}
    // Returns true if `id` is a transport-owned thread (watcher, watchdog, or active callback).
    virtual bool isOwnedThread(std::thread::id) const noexcept { return false; }
};

// Creates a Transport backed by its own nodetool::net::Client.
std::unique_ptr<Transport> makeTransport(
    unsigned connections = 6,
    std::chrono::milliseconds streamInactivityTimeout = std::chrono::seconds(30));

// Creates a Transport backed by a shared nodetool::net::Client. When ownsClientShutdown is
// false, shutdown() stops watchers and streams without shutting down the shared Client.
std::unique_ptr<Transport> makeTransport(
    std::shared_ptr<nodetool::net::Client> client,
    bool ownsClientShutdown = false,
    std::chrono::milliseconds streamInactivityTimeout = std::chrono::seconds(30),
    std::shared_ptr<const nodetool::net::EgressPolicy> defaultEgress = {});

} // namespace nodetool::session
