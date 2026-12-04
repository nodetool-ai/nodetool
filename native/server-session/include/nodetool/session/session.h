#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/session/change_feed.h>
#include <nodetool/session/identity.h>
#include <nodetool/session/transport.h>

#include <chrono>
#include <functional>
#include <memory>
#include <mutex>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::session {

// Shared URL, origin, and tRPC wire helpers. Thread-safe and stateless.
std::string percentEncode(std::string_view raw);
std::string trpcQueryUrl(std::string_view baseUrl, std::string_view procedure, std::string_view inputJson);
std::string trpcMutationUrl(std::string_view baseUrl, std::string_view procedure);
bool isHttpOrigin(std::string_view origin) noexcept;
bool isLoopbackOrigin(std::string_view origin);

// Parses a tRPC JSON HTTP response and returns the serialized JSON of `result.data` or a mapped Error.
Result<std::string> parseTrpcDataJson(Result<Response> response);

// Immutable options for ServerSession::create().
struct SessionOptions {
    std::string baseUrl;
    Authorizer authorizer;
    std::string token;
    std::string accountKey;
    std::string expectedInstance;
    unsigned connections = 6;
    std::chrono::milliseconds streamInactivityTimeout = std::chrono::seconds(30);
    // Optional injected transport for socket-free protocol tests.
    std::unique_ptr<Transport> transport;
    // Optional change-feed timing overrides.
    std::chrono::milliseconds feedInitialBackoff{100};
    std::chrono::milliseconds feedMaxBackoff{30000};
    std::chrono::milliseconds feedConnectTimeout{15000};
    std::chrono::milliseconds feedPingInterval{30000};
};

// Thread-safe shared session owning one nodetool::net::Client, one Transport, and one lazy
// ResourceChangeFeed. Shared across ServerDocuments, ServerRows, and Settings via shared_ptr
// so multiple domains multiplex HTTP connections and share one WebSocket change feed.
class ServerSession final : public std::enable_shared_from_this<ServerSession> {
public:
    static Result<std::shared_ptr<ServerSession>> create(SessionOptions options);

    ServerSession(const ServerSession&) = delete;
    ServerSession& operator=(const ServerSession&) = delete;
    ~ServerSession();

    const std::string& baseUrl() const noexcept { return m_baseUrl; }
    const std::string& baseOrigin() const noexcept { return m_baseOrigin; }
    const std::string& accountKey() const noexcept { return m_accountKey; }
    const std::string& expectedInstance() const noexcept { return m_expectedInstance; }
    const Authorizer& authorizer() const noexcept { return m_authorizer; }
    const std::string& token() const noexcept { return m_token; }

    Transport& transport() noexcept { return *m_transport; }
    std::shared_ptr<nodetool::net::Client> client() const noexcept { return m_client; }
    ResourceChangeFeed& changeFeed() noexcept { return m_changeFeed; }

    // Executes a pinned identity request over the shared nodetool::net::Client.
    Result<Response> pinnedRequest(const Request& request,
                                   int timeoutMs = 30000,
                                   std::stop_token stop = {});

    // Subscribes to the shared lazy ResourceChangeFeed.
    Subscription watch(std::shared_ptr<Receiver> on,
                       std::function<void(const ResourceChangeEvent&)> fn);
    Subscription watch(std::vector<std::string> resourceTypes,
                       std::shared_ptr<Receiver> on,
                       std::function<void(const ResourceChangeEvent&)> fn);

    // Executes a tRPC query (`mutation == false`) or mutation (`mutation == true`) using the
    // session's credentials, expectedInstance pinning (if set), and shared Transport.
    // Returns the JSON-serialized `result.data` payload.
    Op<std::string> callTrpc(std::string procedure,
                             std::string inputJson,
                             bool mutation,
                             Priority priority = Priority::Interactive,
                             std::stop_token stop = {});

    // Shuts down the change feed, transport, and shared net::Client within deadline.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline =
                                std::chrono::steady_clock::time_point::max());

private:
    struct PrivateTag {};

public:
    ServerSession(PrivateTag,
                  SessionOptions options,
                  std::string baseOrigin,
                  std::shared_ptr<nodetool::net::Client> client,
                  std::unique_ptr<Transport> transport);

private:
    const std::string m_baseUrl;
    const std::string m_baseOrigin;
    const Authorizer m_authorizer;
    const std::string m_token;
    const std::string m_accountKey;
    const std::string m_expectedInstance;
    // Shared with Transport and ResourceChangeFeed so HTTP, pinned exchanges, and WS reuse one client.
    std::shared_ptr<nodetool::net::Client> m_client;
    std::unique_ptr<Transport> m_transport;
    ResourceChangeFeed m_changeFeed;
    // Lazy worker lane used only when callTrpc() needs authorizer/pinnedRequest execution.
    mutable std::mutex m_mutex;
    std::shared_ptr<Lane> m_work;  // guarded by m_mutex
    std::stop_source m_stop;
    std::function<bool()> m_signedOut;  // guarded by m_mutex
    std::timed_mutex m_shutdownMutex;
};

} // namespace nodetool::session
