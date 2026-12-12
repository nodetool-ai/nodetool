#pragma once

#include <nodetool/core/deadline_mutex.h>
#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/session/change_feed.h>
#include <nodetool/session/identity.h>
#include <nodetool/session/transport.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <utility>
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
    // Headers added to each Transport request for the base origin that does not set the same
    // name, such as x-user-id. Names are matched without case. Requests through client() and the
    // /ws feed get none. create() refuses a name that is not an RFC 7230 token, Authorization,
    // Proxy-Authorization, Host, Content-Length, Transfer-Encoding, Connection, Cookie and
    // x-nodetool-*, and a value with CR, LF or NUL.
    std::vector<std::pair<std::string, std::string>> extraHeaders;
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

class ServerSession;
namespace detail {
// Test-only factory injecting a pre-built net::Client (e.g. with CURLOPT_RESOLVE hooks) while
// preserving all ServerSession::create() origin, credential, and loopback-egress checks.
Result<std::shared_ptr<ServerSession>> createSessionWithClientForTest(
    SessionOptions options,
    std::shared_ptr<nodetool::net::Client> client);
} // namespace detail

// Thread-safe shared session owning one nodetool::net::Client, one Transport, one single-flight
// authorization & revocation coordinator, and one lazy ResourceChangeFeed. Shared across
// ServerDocuments, ServerRows, and Settings via shared_ptr so multiple domains multiplex HTTP
// connections, share authorization refreshes and revocation state, and share one WS change feed.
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

    // Shared revocation state and single-flight authorization coordinator.
    bool isRevoked() const noexcept;
    std::shared_ptr<std::atomic<bool>> revokedFlag() const noexcept;
    std::stop_token revocationStopToken() const noexcept;
    void markRevoked() noexcept;
    // Evaluates cached signedOut() safely (fail-closed on throw) and marks revoked if signed out.
    bool checkSignedOut();
    // Serializes authorizer() refreshes on the session-owned Work queue; concurrent callers share
    // the single in-flight refresh result. Never throws.
    void authorize(std::function<void(Result<Authorization>)> done, std::stop_token stop = {});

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

    // Signals stop across all subsystems without joining threads. Safe to call from any thread.
    void requestStop();

    // Returns true if `id` is a session-owned thread (feed, auth, transport, work lane, or callback).
    bool isOwnedThread(std::thread::id id) const noexcept;

    // Shuts down the change feed, transport, auth lane, work lane, and shared net::Client within deadline.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline =
                                std::chrono::steady_clock::time_point::max());

    // Optional egress policy enforced on every session request (non-null for plaintext http:// with credentials).
    std::shared_ptr<const nodetool::net::EgressPolicy> egressPolicy() const noexcept { return m_egressPolicy; }

private:
    struct PrivateTag {};
    struct AuthCoordinator;
    struct ActiveThreadRegistry;
    struct LocalThreadGuard;
    struct ActiveThreadGuard;

    static Result<std::shared_ptr<ServerSession>> createImpl(
        SessionOptions options,
        std::shared_ptr<nodetool::net::Client> injectedClient);
    std::optional<Completion<std::string>> claimPendingTrpc(std::uint64_t id);
    void requestStopInternal(std::shared_ptr<ServerSession> self);
    ShutdownStatus shutdownInternal(std::shared_ptr<ServerSession> self,
                                    std::chrono::steady_clock::time_point deadline);

    friend Result<std::shared_ptr<ServerSession>> detail::createSessionWithClientForTest(
        SessionOptions options,
        std::shared_ptr<nodetool::net::Client> client);

public:
    ServerSession(PrivateTag,
                  SessionOptions options,
                  std::string baseOrigin,
                  std::shared_ptr<const nodetool::net::EgressPolicy> egressPolicy,
                  std::shared_ptr<nodetool::net::Client> client,
                  std::shared_ptr<Transport> transport,
                  std::shared_ptr<AuthCoordinator> auth);

private:
    const std::string m_baseUrl;
    const std::string m_baseOrigin;
    const Authorizer m_authorizer;
    const std::string m_token;
    const std::string m_accountKey;
    const std::string m_expectedInstance;
    // Shared with net::Client, Transport, and ResourceChangeFeed for plaintext loopback enforcement.
    std::shared_ptr<const nodetool::net::EgressPolicy> m_egressPolicy;
    // Shared with ActiveThreadGuard so worker/callback thread IDs stay registered until after ~ServerSession().
    std::shared_ptr<ActiveThreadRegistry> m_activeThreads;
    // Shared with Transport and ResourceChangeFeed so HTTP, pinned exchanges, and WS reuse one client.
    std::shared_ptr<nodetool::net::Client> m_client;
    // Shared weakly with AuthCoordinator for watchSession registration without raw pointers.
    std::shared_ptr<Transport> m_transport;
    // Shared with ResourceChangeFeed and in-flight requests for single-flight auth and revocation.
    std::shared_ptr<AuthCoordinator> m_auth;
    ResourceChangeFeed m_changeFeed;
    // Lazy worker lane used when callTrpc() executes.
    mutable std::mutex m_mutex;
    std::condition_variable m_cancelCv;
    bool m_stopping = false;                                                  // guarded by m_mutex
    std::size_t m_activeCancelDispatches = 0;                                 // guarded by m_mutex
    std::shared_ptr<Lane> m_work;                                             // guarded by m_mutex
    std::uint64_t m_nextTrpcId = 1;                                           // guarded by m_mutex
    std::unordered_map<std::uint64_t, Completion<std::string>> m_pendingTrpc; // guarded by m_mutex
    std::atomic<bool> m_stopRequested{false};
    std::stop_source m_stop;
    DeadlineMutex m_shutdownMutex;
};

} // namespace nodetool::session
