#pragma once

#include <nodetool/media/cache.h>
#include <nodetool/session/transport.h>

#include <chrono>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
#include <string>
#include <vector>

namespace nodetool::media::remote {

using Authorization = nodetool::session::Authorization;
using Authorizer = nodetool::session::Authorizer;
using Request = nodetool::session::Request;
using Response = nodetool::session::Response;
using Sink = nodetool::session::Sink;
using Reply = nodetool::session::Reply;
using Send = nodetool::session::Send;
using Transport = nodetool::session::Transport;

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

// Forwards to nodetool::session::makeTransport.
std::unique_ptr<Transport> makeNetTransport(unsigned connections = 6,
    std::chrono::milliseconds streamInactivityTimeout = std::chrono::seconds(30));
Result<std::unique_ptr<MediaStore>> open(Options options, MediaGrants grants);

} // namespace nodetool::media::remote
