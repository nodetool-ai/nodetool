#pragma once

#include <nodetool/media/cache.h>

#include <chrono>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
#include <string>
#include <vector>

namespace nodetool::media::remote {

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
using Send = std::function<void(Request, Sink, Reply, std::stop_token)>;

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
struct Options {
    std::string baseUrl;
    Authorizer authorizer;
    std::string token;
    std::string accountKey;
    std::filesystem::path cacheRoot;
    std::vector<std::filesystem::path> sharedFolders;
    std::uint64_t cacheBudget = 20ULL * 1024 * 1024 * 1024;
    unsigned connections = 6;
    // 0 uses Lane::workThreads().
    unsigned workThreads = 0;
    // Optional external work lane; when null, created from workThreads.
    std::shared_ptr<Lane> work;
    // Post-connect inactivity timeout for streamed transfers (0 disables).
    std::chrono::milliseconds streamInactivityTimeout = std::chrono::seconds(30);
    // Injection permits socket-free protocol tests or custom transports (e.g. nodetool_net).
    std::unique_ptr<Transport> transport;
};

using AsyncRefresh = std::function<void(std::stop_token, std::function<void(Result<std::string>)>)>;

// Qt-free range fetcher adapter over Transport or Send. Lives in nodetool_media_store.
// Handlers run on the transport's Net thread; transport must outlive the fetcher.
std::shared_ptr<cache::RangeFetcher> makeRangeFetcher(Transport& transport, std::string url,
    std::map<std::string, std::string> headers = {},
    std::function<Result<std::string>(std::stop_token)> refresh = {});
std::shared_ptr<cache::RangeFetcher> makeRangeFetcher(Send send, std::string url,
    std::map<std::string, std::string> headers = {},
    std::function<Result<std::string>(std::stop_token)> refresh = {});
std::shared_ptr<cache::RangeFetcher> makeRangeFetcherAsync(Send send, std::string url,
    std::map<std::string, std::string> headers, AsyncRefresh refreshAsync);

// Implemented in nodetool_media_store on top of nodetool_net (libcurl).
std::unique_ptr<Transport> makeNetTransport(unsigned connections = 6,
    std::chrono::milliseconds streamInactivityTimeout = std::chrono::seconds(30));
Result<std::unique_ptr<MediaStore>> open(Options options, MediaGrants grants);

} // namespace nodetool::media::remote
