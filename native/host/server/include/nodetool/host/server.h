#pragma once
#include <nodetool/host/cache.h>
#include <nodetool/host/partial.h>
#include <nodetool/host/host.h>
#include <map>

namespace nodetool::host::server {
// Immutable after handoff. signedOut must be nonblocking and thread-safe.
struct Authorization {
    std::string token;
    std::function<bool()> signedOut;
};
using Authorizer = std::function<Result<Authorization>(std::stop_token)>;
// Immutable wire values. Only the server target parses the metadata body.
struct Request {
    std::string url;
    std::map<std::string, std::string> headers;
    Priority priority = Priority::Default;
    bool head = false;
    // A POST with this JSON body when post is set.
    bool post = false;
    std::string body;
    // Runs once on Net with the status and lower-case headers before the first sink call.
    // False ends the transfer before any body byte reaches the sink.
    std::function<bool(int, const std::map<std::string, std::string>&)> accept;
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
// Thread-safe admission. Implementations never invoke sink or reply while holding a mutex.
// shutdown stops every accepted request and returns within deadline.
class Transport {
public:
    virtual ~Transport() = default;
    virtual void send(Request request, Sink sink, Reply reply, std::stop_token stop) = 0;
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
    virtual void watchSession(std::function<bool()> signedOut, std::function<void()> expired) = 0;
};
// Immutable options. Authorizer runs only on Work. accountKey is the stable account ID.
struct ServerOptions {
    std::string baseUrl;
    Authorizer authorizer;
    std::string token;
    std::string accountKey;
    std::filesystem::path cacheRoot;
    std::vector<std::filesystem::path> sharedFolders;
    std::uint64_t cacheBudget = 20ULL * 1024 * 1024 * 1024;
    unsigned connections = 6;
    // When set, document writes go only to the server that proves this instance
    // secret on the same connection (compat ServerClient::setExpectedInstance).
    std::string expectedInstance;
    // 0 uses Lane::workThreads().
    unsigned workThreads = 0;
    // Injection permits socket-free protocol tests. Host owns the supplied transport.
    std::unique_ptr<Transport> transport;
};
Result<std::unique_ptr<Host>> open(ServerOptions options, Grants grants);
// Stops admission and wakes pending media without joining lane threads.
void requestStop(Host& host);
// Tells a server Host that its account signed out. Its cache closes and its files
// go, on Work. Any thread. Other Hosts do nothing.
void signOut(Host& host);
// Compatibility for path readers until M7. New decoders use the lease itself.
std::filesystem::path compatibilityPath(Host& host, const MediaLease& lease);
std::unique_ptr<Transport> makeTransport(unsigned connections = 6);
// Ranged media reads over transport, which must outlive the fetcher. Handlers run on Net.
// refresh returns a fresh signed URL after a 401 or 403. Without it the entry fails Unauthorized.
std::shared_ptr<cache::RangeFetcher> makeRangeFetcher(Transport& transport, std::string url,
    std::map<std::string, std::string> headers = {},
    std::function<Result<std::string>(std::stop_token)> refresh = {});
// The same over any send function with the semantics of Transport::send.
using Send = std::function<void(Request, Sink, Reply, std::stop_token)>;
std::shared_ptr<cache::RangeFetcher> makeRangeFetcher(Send send, std::string url,
    std::map<std::string, std::string> headers = {},
    std::function<Result<std::string>(std::stop_token)> refresh = {});
} // namespace nodetool::host::server
