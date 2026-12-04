#include <nodetool/session/session.h>

#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace nodetool::session {
namespace {

using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

std::string hostOfOrigin(std::string_view origin) {
    const auto sep = origin.find("://");
    if (sep == std::string_view::npos) return {};
    std::string_view authority = origin.substr(sep + 3);
    if (!authority.empty() && authority.front() == '[') {
        const auto close = authority.find(']');
        if (close != std::string_view::npos) {
            return std::string(authority.substr(1, close - 1));
        }
    }
    if (const auto colon = authority.rfind(':'); colon != std::string_view::npos) {
        return std::string(authority.substr(0, colon));
    }
    return std::string(authority);
}

std::string jsonString(const Json& obj, std::string_view key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_string()) return {};
    return it->get<std::string>();
}

int jsonInt(const Json& obj, std::string_view key, int fallback = 0) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number()) return fallback;
    return it->get<int>();
}

Error mapTrpcError(const Json& error, int status) {
    const Json emptyObj = Json::object();
    const Json& data =
        (error.is_object() && error.contains("data") && error["data"].is_object()) ? error["data"] : emptyObj;
    const std::string code = jsonString(data, "code");
    const std::string apiCode = jsonString(data, "apiCode");
    const int http = jsonInt(data, "httpStatus", status);
    std::string message = jsonString(error, "message");
    if (code == "CONFLICT" || apiCode == "ALREADY_EXISTS") {
        return {Errc::Conflict, std::move(message), jsonString(data, "currentUpdatedAt")};
    }
    if (code == "NOT_FOUND") return {Errc::NotFound, std::move(message), {}};
    if (apiCode == "UNKNOWN_FIELDS") {
        std::string joined;
        std::vector<std::string> fields;
        if (const auto it = data.find("unknownFields"); it != data.end() && it->is_array()) {
            for (const auto& entry : *it) {
                std::string path = entry.is_string() ? entry.get<std::string>() : std::string{};
                if (!joined.empty() || !fields.empty()) joined.push_back(',');
                joined += path;
                fields.push_back(std::move(path));
            }
        }
        return {Errc::Invalid, std::move(message), std::move(joined), false, std::move(fields)};
    }
    if (code == "BAD_REQUEST") return {Errc::Invalid, std::move(message), {}};
    if (code == "UNAUTHORIZED") return {Errc::Unauthorized, std::move(message), {}};
    if (code == "FORBIDDEN") return {Errc::NotGranted, std::move(message), {}};
    if (code == "WRONG_SERVER") return {Errc::WrongServer, std::move(message), {}};
    if (http == 0) return {Errc::Offline, std::move(message), {}, true};
    if (http == 408 || http == 429 || http >= 500) {
        return {Errc::Internal, std::move(message), code, true};
    }
    return {Errc::Invalid, std::move(message), code};
}

net::ClientOptions makeSessionClientOptions(unsigned connections) {
    net::ClientOptions opts;
    opts.maxConcurrent = std::max(1U, connections);
    opts.maxQueued = 1024;
    opts.maxBackgroundQueued = 256;
    opts.defaultConnectTimeout = std::chrono::milliseconds(15000);
    opts.defaultTimeout = std::chrono::milliseconds(0);
    opts.useSystemProxy = true; // Loopback is always direct in nodetool_net.
    return opts;
}

// Copyable stop-callback functor (no raw pointers).
struct ForwardStop {
    mutable std::stop_source target;
    void operator()() const noexcept { target.request_stop(); }
};

// Thread-safe. Links up to four external stop tokens into one stop_source.
// source is declared before stop_callbacks so callbacks deregister before source is destroyed.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b, std::stop_token c = {}, std::stop_token d = {})
        : cbA(std::move(a), ForwardStop{source}),
          cbB(std::move(b), ForwardStop{source}),
          cbC(std::move(c), ForwardStop{source}),
          cbD(std::move(d), ForwardStop{source}) {}
    ~StopLink() = default;
    StopLink(const StopLink&) = delete;
    StopLink& operator=(const StopLink&) = delete;

    std::stop_source source;
    std::stop_callback<ForwardStop> cbA;
    std::stop_callback<ForwardStop> cbB;
    std::stop_callback<ForwardStop> cbC;
    std::stop_callback<ForwardStop> cbD;
};

// Safe wrapper for signedOut(): catches all exceptions and fails closed (returns true).
bool safeCallSignedOut(const std::function<bool()>& fn) noexcept {
    if (!fn) return false;
    try {
        return fn();
    } catch (...) {
        return true;
    }
}

} // namespace

// Thread-safe single-flight authorization coordinator and shared revocation state.
// mutex guards stopping, authLane, authInFlight, authThreadId, signedOut, and waiters.
// revoked is atomic for lock-free reads on delivery threads.
struct ServerSession::AuthCoordinator : std::enable_shared_from_this<AuthCoordinator> {
    AuthCoordinator(Authorizer authFn, std::string token, std::weak_ptr<Transport> transportRef)
        : authorizer(std::move(authFn)),
          staticToken(std::move(token)),
          transport(std::move(transportRef)),
          revoked(std::make_shared<std::atomic<bool>>(false)) {}

    const Authorizer authorizer;
    const std::string staticToken;
    std::weak_ptr<Transport> transport;
    // Shared with ResourceChangeFeed and SubscriberRecords for post-sign-out/shutdown non-delivery.
    std::shared_ptr<std::atomic<bool>> revoked;
    std::stop_source revocationStop;

    mutable std::mutex mutex;
    bool stopping = false;               // guarded by mutex
    bool authInFlight = false;           // guarded by mutex
    std::thread::id authThreadId;        // guarded by mutex
    std::shared_ptr<Lane> authLane;      // guarded by mutex (1-thread lane serializing authorizer)
    std::function<bool()> signedOut;     // guarded by mutex

    struct Waiter {
        std::function<void(Result<Authorization>)> done;
        std::stop_token stop;
    };
    std::vector<Waiter> waiters;         // guarded by mutex

    bool isRevoked() const noexcept { return revoked->load(std::memory_order_acquire); }

    bool isOwnedThread(std::thread::id id) const noexcept {
        std::lock_guard lock(mutex);
        return authThreadId == id;
    }

    void markRevoked() noexcept {
        revoked->store(true, std::memory_order_release);
        revocationStop.request_stop();
    }

    bool checkSignedOut() {
        if (isRevoked()) return true;
        std::function<bool()> check;
        {
            std::lock_guard lock(mutex);
            check = signedOut;
        }
        if (safeCallSignedOut(check)) {
            markRevoked();
            return true;
        }
        return false;
    }

    void installWatchSession(const std::function<bool()>& check) {
        if (!check) return;
        auto tr = transport.lock();
        if (!tr) return;
        std::weak_ptr<AuthCoordinator> weakSelf = weak_from_this();
        tr->watchSession(
            [weakSelf, check]() -> bool {
                if (auto live = weakSelf.lock()) {
                    if (live->isRevoked()) return true;
                    if (safeCallSignedOut(check)) {
                        live->markRevoked();
                        return true;
                    }
                    return false;
                }
                return true;
            },
            [weakSelf]() {
                if (auto live = weakSelf.lock()) {
                    live->markRevoked();
                }
            });
    }

    void authorize(std::function<void(Result<Authorization>)> done, std::stop_token stop) {
        if (!done) return;
        {
            bool isStopping = false;
            {
                std::lock_guard lock(mutex);
                isStopping = stopping;
            }
            if (isStopping) {
                done(nodetool::detail::cancelled());
                return;
            }
        }
        if (checkSignedOut()) {
            done(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (stop.stop_requested()) {
            done(nodetool::detail::cancelled());
            return;
        }
        if (!authorizer) {
            bool isStopping = false;
            {
                std::lock_guard lock(mutex);
                isStopping = stopping;
            }
            if (isStopping) {
                done(nodetool::detail::cancelled());
            } else {
                done(Authorization{staticToken, {}});
            }
            return;
        }

        std::shared_ptr<Lane> lane;
        bool start = false;
        std::optional<Error> immediateError;
        std::function<void(Result<Authorization>)> immediateDone;
        {
            std::lock_guard lock(mutex);
            if (stopping) {
                immediateError = nodetool::detail::cancelled();
                immediateDone = std::move(done);
            } else if (isRevoked()) {
                immediateError = Error{Errc::SignedOut, "account signed out", {}};
                immediateDone = std::move(done);
            } else {
                waiters.push_back({std::move(done), std::move(stop)});
                if (!authInFlight) {
                    authInFlight = true;
                    start = true;
                    if (!authLane) {
                        authLane = std::make_shared<Lane>(1);
                    }
                    lane = authLane;
                }
            }
        }
        if (immediateError && immediateDone) {
            immediateDone(std::move(*immediateError));
            return;
        }
        if (!start) return;

        auto self = shared_from_this();
        auto queued = lane->post(Priority::Interactive, [self](std::stop_token laneStop) {
            struct ThreadGuard {
                std::shared_ptr<AuthCoordinator> owner;
                explicit ThreadGuard(std::shared_ptr<AuthCoordinator> o) : owner(std::move(o)) {
                    std::lock_guard lock(owner->mutex);
                    owner->authThreadId = std::this_thread::get_id();
                }
                ~ThreadGuard() {
                    std::lock_guard lock(owner->mutex);
                    owner->authThreadId = {};
                }
                ThreadGuard(const ThreadGuard&) = delete;
                ThreadGuard& operator=(const ThreadGuard&) = delete;
            };
            const ThreadGuard threadGuard(self);

            Result<Authorization> authResult = Error{Errc::Unauthorized, "authorization failed", {}};
            if (self->isRevoked()) {
                authResult = Error{Errc::SignedOut, "account signed out", {}};
            } else if (laneStop.stop_requested() || self->revocationStop.stop_requested()) {
                authResult = nodetool::detail::cancelled();
            } else {
                try {
                    authResult = self->authorizer(self->revocationStop.get_token());
                } catch (const std::exception& ex) {
                    authResult = Error{Errc::Unauthorized, ex.what(), {}};
                } catch (...) {
                    authResult = Error{Errc::Unauthorized, "authorizer threw", {}};
                }
            }

            if (authResult) {
                if (safeCallSignedOut(authResult.value().signedOut)) {
                    self->markRevoked();
                    authResult = Error{Errc::SignedOut, "account signed out", {}};
                } else if (authResult.value().signedOut) {
                    {
                        std::lock_guard lock(self->mutex);
                        self->signedOut = authResult.value().signedOut;
                    }
                    self->installWatchSession(authResult.value().signedOut);
                }
            } else if (authResult.error().code == Errc::SignedOut) {
                self->markRevoked();
            }

            std::vector<Waiter> waiting;
            bool isStopping = false;
            {
                std::lock_guard lock(self->mutex);
                waiting.swap(self->waiters);
                self->authInFlight = false;
                isStopping = self->stopping;
            }
            const bool isOut = self->isRevoked();
            for (auto& waiter : waiting) {
                if (!waiter.done) continue;
                if (isOut) {
                    waiter.done(Error{Errc::SignedOut, "account signed out", {}});
                } else if (isStopping || waiter.stop.stop_requested()) {
                    waiter.done(nodetool::detail::cancelled());
                } else {
                    waiter.done(authResult);
                }
            }
        });

        if (!queued) {
            std::vector<Waiter> waiting;
            {
                std::lock_guard lock(mutex);
                waiting.swap(waiters);
                authInFlight = false;
            }
            for (auto& waiter : waiting) {
                if (waiter.done) waiter.done(queued.error());
            }
        }
    }

    // Synchronous bridge used by ResourceChangeFeed's supervisor thread so WS auth joins
    // the exact same single-flight authorizer queue.
    Result<Authorization> authorizeSync(std::stop_token stop) {
        struct SyncWait {
            std::mutex mutex;
            std::condition_variable_any cv;
            std::optional<Result<Authorization>> result;
        };
        auto waitState = std::make_shared<SyncWait>();
        auto link = std::make_shared<StopLink>(std::move(stop), revocationStop.get_token());
        auto combined = link->source.get_token();
        authorize(
            [waitState](Result<Authorization> res) {
                {
                    std::lock_guard lock(waitState->mutex);
                    waitState->result.emplace(std::move(res));
                }
                waitState->cv.notify_all();
            },
            combined);
        std::unique_lock lock(waitState->mutex);
        (void)waitState->cv.wait(lock, combined, [&] { return waitState->result.has_value(); });
        if (waitState->result.has_value()) {
            return std::move(*waitState->result);
        }
        if (isRevoked()) {
            return Error{Errc::SignedOut, "account signed out", {}};
        }
        return nodetool::detail::cancelled();
    }

    void requestStop() {
        std::vector<Waiter> waiting;
        std::function<bool()> droppedSignedOut;
        {
            std::lock_guard lock(mutex);
            stopping = true;
            waiting.swap(waiters);
            droppedSignedOut = std::exchange(signedOut, {});
        }
        droppedSignedOut = {};
        markRevoked();
        for (auto& waiter : waiting) {
            if (waiter.done) waiter.done(nodetool::detail::cancelled());
        }
    }

    ShutdownStatus shutdown(Clock::time_point deadline) {
        requestStop();
        std::shared_ptr<Lane> lane;
        {
            std::lock_guard lock(mutex);
            lane = authLane;
        }
        return lane ? lane->shutdown(deadline) : ShutdownStatus::Complete;
    }

    static ChangeFeedOptions makeChangeFeedOptions(const SessionOptions& options,
                                                   const std::shared_ptr<net::Client>& client,
                                                   const std::shared_ptr<AuthCoordinator>& auth) {
        ChangeFeedOptions feedOpts;
        feedOpts.baseUrl = options.baseUrl;
        if (options.authorizer) {
            feedOpts.authorizer = [auth](std::stop_token stop) { return auth->authorizeSync(std::move(stop)); };
        }
        feedOpts.token = options.token;
        feedOpts.client = client;
        feedOpts.initialBackoff = options.feedInitialBackoff;
        feedOpts.maxBackoff = options.feedMaxBackoff;
        feedOpts.connectTimeout = options.feedConnectTimeout;
        feedOpts.pingInterval = options.feedPingInterval;
        feedOpts.expectedInstance = options.expectedInstance;
        feedOpts.revoked = auth->revoked;
        feedOpts.revocationStop = auth->revocationStop.get_token();
        feedOpts.onRevoked = [auth] { auth->markRevoked(); };
        return feedOpts;
    }
};

std::string percentEncode(std::string_view raw) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(raw.size());
    for (unsigned char c : raw) {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
            c == '-' || c == '_' || c == '.' || c == '~') {
            out.push_back(static_cast<char>(c));
        } else {
            const unsigned v = c;
            out.push_back('%');
            out.push_back(kHex[(v >> 4U) & 0xfU]);
            out.push_back(kHex[v & 0xfU]);
        }
    }
    return out;
}

std::string trpcQueryUrl(std::string_view baseUrl, std::string_view procedure, std::string_view inputJson) {
    const std::string pathAndQuery = "/trpc/" + std::string(procedure) + "?input=" + percentEncode(inputJson);
    return nodetool::net::resolveRedirectUrl(baseUrl, pathAndQuery);
}

std::string trpcMutationUrl(std::string_view baseUrl, std::string_view procedure) {
    return nodetool::net::resolveRedirectUrl(baseUrl, "/trpc/" + std::string(procedure));
}

bool isHttpOrigin(std::string_view origin) noexcept {
    return origin.starts_with("http://") || origin.starts_with("https://");
}

bool isLoopbackOrigin(std::string_view origin) {
    const std::string host = hostOfOrigin(origin);
    return !host.empty() && nodetool::net::isLoopbackIpLiteral(host);
}

Result<std::string> parseTrpcDataJson(Result<Response> response) {
    if (!response) return response.error();
    const Json parsed = Json::parse(response.value().body, nullptr, false);
    const Json object = (!parsed.is_discarded() && parsed.is_object()) ? parsed : Json::object();
    if (object.contains("error")) {
        const Json errObj = object["error"].is_object() ? object["error"] : Json::object();
        return mapTrpcError(errObj, response.value().status);
    }
    if (response.value().status != 200) {
        return mapTrpcError(Json::object(), response.value().status);
    }
    const auto resIt = object.find("result");
    if (resIt == object.end() || !resIt->is_object() || !resIt->contains("data")) {
        return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    }
    return (*resIt)["data"].dump();
}

ServerSession::ServerSession(PrivateTag,
                             SessionOptions options,
                             std::string baseOrigin,
                             std::shared_ptr<nodetool::net::Client> client,
                             std::shared_ptr<Transport> transport,
                             std::shared_ptr<AuthCoordinator> auth)
    : m_baseUrl(options.baseUrl),
      m_baseOrigin(std::move(baseOrigin)),
      m_authorizer(options.authorizer),
      m_token(options.token),
      m_accountKey(options.accountKey),
      m_expectedInstance(options.expectedInstance),
      m_client(std::move(client)),
      m_transport(std::move(transport)),
      m_auth(std::move(auth)),
      m_changeFeed(AuthCoordinator::makeChangeFeedOptions(options, m_client, m_auth)) {}

ServerSession::~ServerSession() {
    try {
        (void)shutdown(Clock::now() + std::chrono::seconds(2));
    } catch (const std::exception& error) {
        std::fprintf(stderr, "nodetool::session: ~ServerSession shutdown threw: %s\n", error.what());
    } catch (...) {
        std::fprintf(stderr, "nodetool::session: ~ServerSession shutdown threw an unknown exception\n");
    }
}

Result<std::shared_ptr<ServerSession>> ServerSession::create(SessionOptions options) {
    const std::string origin = nodetool::net::originOf(options.baseUrl);
    if (!isHttpOrigin(origin)) {
        return Error{Errc::Invalid, "ServerSession needs a valid http:// or https:// base URL", {}};
    }
    if (options.authorizer && options.accountKey.empty()) {
        return Error{Errc::Invalid, "ServerSession with an authorizer requires accountKey", {}};
    }
    const bool loopback = isLoopbackOrigin(origin);
    const bool hasCredentials =
        !options.token.empty() || static_cast<bool>(options.authorizer) || !options.accountKey.empty();
    const bool hasAuthMechanism = !options.token.empty() || static_cast<bool>(options.authorizer);
    if (!loopback) {
        if (!hasAuthMechanism) {
            return Error{Errc::Invalid, "remote ServerSession requires token or authorizer credentials", {}};
        }
        if (hasCredentials && !origin.starts_with("https://")) {
            return Error{Errc::Invalid, "remote ServerSession with credentials requires https://", {}};
        }
    }
    try {
        auto client = std::make_shared<net::Client>(makeSessionClientOptions(options.connections));
        std::shared_ptr<Transport> transport =
            options.transport
                ? std::shared_ptr<Transport>(std::move(options.transport))
                : std::shared_ptr<Transport>(
                      makeTransport(client, /*ownsClientShutdown=*/false, options.streamInactivityTimeout));
        auto auth = std::make_shared<AuthCoordinator>(options.authorizer, options.token, transport);
        return std::make_shared<ServerSession>(
            PrivateTag{}, std::move(options), origin, std::move(client), std::move(transport), std::move(auth));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

bool ServerSession::isRevoked() const noexcept { return m_auth->isRevoked(); }

std::shared_ptr<std::atomic<bool>> ServerSession::revokedFlag() const noexcept { return m_auth->revoked; }

std::stop_token ServerSession::revocationStopToken() const noexcept {
    return m_auth->revocationStop.get_token();
}

void ServerSession::markRevoked() noexcept { m_auth->markRevoked(); }

bool ServerSession::checkSignedOut() { return m_auth->checkSignedOut(); }

void ServerSession::authorize(std::function<void(Result<Authorization>)> done, std::stop_token stop) {
    m_auth->authorize(std::move(done), std::move(stop));
}

Result<Response> ServerSession::pinnedRequest(const Request& request, int timeoutMs, std::stop_token stop) {
    if (m_expectedInstance.empty()) {
        return Error{Errc::Invalid, "expectedInstance must not be empty", {}};
    }
    if (m_auth->checkSignedOut()) {
        return Error{Errc::SignedOut, "account signed out", {}};
    }
    StopLink link(m_stop.get_token(), m_auth->revocationStop.get_token(), std::move(stop));
    auto res = pinnedIdentityRequest(*m_client, request, m_expectedInstance, timeoutMs, link.source.get_token());
    if (m_auth->isRevoked() || m_auth->checkSignedOut()) {
        return Error{Errc::SignedOut, "account signed out", {}};
    }
    return res;
}

Subscription ServerSession::watch(std::shared_ptr<Receiver> on,
                                  std::function<void(const ResourceChangeEvent&)> fn) {
    return m_changeFeed.subscribe(std::move(on), std::move(fn));
}

Subscription ServerSession::watch(std::vector<std::string> resourceTypes,
                                  std::shared_ptr<Receiver> on,
                                  std::function<void(const ResourceChangeEvent&)> fn) {
    return m_changeFeed.subscribe(std::move(resourceTypes), std::move(on), std::move(fn));
}

Op<std::string> ServerSession::callTrpc(std::string procedure,
                                        std::string inputJson,
                                        bool mutation,
                                        Priority priority,
                                        std::stop_token stop) {
    Completion<std::string> completion;
    auto op = completion.operation();

    if (m_stop.stop_requested()) {
        completion.complete(nodetool::detail::cancelled());
        return op;
    }
    if (m_auth->checkSignedOut()) {
        completion.complete(Error{Errc::SignedOut, "account signed out", {}});
        return op;
    }

    const Json parsedInput = Json::parse(inputJson, nullptr, false);
    if (parsedInput.is_discarded() || !parsedInput.is_object()) {
        completion.complete(Error{Errc::Invalid, "tRPC input is not a JSON object", {}});
        return op;
    }

    Request req;
    req.url = mutation ? trpcMutationUrl(m_baseUrl, procedure) : trpcQueryUrl(m_baseUrl, procedure, inputJson);
    req.priority = priority;
    req.post = mutation;
    if (mutation) {
        req.body = std::move(inputJson);
    }
    req.headers["accept-encoding"] = "identity";
    req.headers["x-nodetool-client"] = "native-session/0.1.0";

    std::shared_ptr<Lane> lane;
    std::uint64_t pendingId = 0;
    {
        std::lock_guard lock(m_mutex);
        if (m_stopping) {
            // Unlock before completing.
        } else {
            if (!m_work) {
                m_work = std::make_shared<Lane>(Lane::workThreads());
            }
            lane = m_work;
            pendingId = m_nextTrpcId++;
            m_pendingTrpc.emplace(pendingId, completion);
        }
    }
    if (!lane) {
        completion.complete(nodetool::detail::cancelled());
        return op;
    }

    auto self = shared_from_this();
    // Single StopLink retained through terminal completion combining session stop, revocation stop,
    // op cancellation, and optional caller stop token.
    auto link = std::make_shared<StopLink>(
        m_stop.get_token(), m_auth->revocationStop.get_token(), completion.stopToken(), std::move(stop));
    auto combinedStop = link->source.get_token();

    auto finishTrpc = [](const std::shared_ptr<ServerSession>& session,
                         std::uint64_t id,
                         const Completion<std::string>& comp,
                         Result<std::string> res) {
        {
            std::lock_guard lock(session->m_mutex);
            session->m_pendingTrpc.erase(id);
        }
        if (session->m_auth->isRevoked() || session->m_auth->checkSignedOut()) {
            comp.complete(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        comp.complete(std::move(res));
    };

    auto queued = lane->post(
        priority,
        [self, pendingId, req = std::move(req), completion, link, combinedStop, finishTrpc](
            std::stop_token laneStop) mutable {
            struct WorkThreadGuard {
                std::shared_ptr<ServerSession> owner;
                std::thread::id id;
                explicit WorkThreadGuard(std::shared_ptr<ServerSession> o)
                    : owner(std::move(o)), id(std::this_thread::get_id()) {
                    std::lock_guard lock(owner->m_mutex);
                    owner->m_activeWorkThreads.push_back(id);
                }
                ~WorkThreadGuard() {
                    std::lock_guard lock(owner->m_mutex);
                    const auto it = std::ranges::find(owner->m_activeWorkThreads, id);
                    if (it != owner->m_activeWorkThreads.end()) {
                        owner->m_activeWorkThreads.erase(it);
                    }
                }
                WorkThreadGuard(const WorkThreadGuard&) = delete;
                WorkThreadGuard& operator=(const WorkThreadGuard&) = delete;
            };
            const WorkThreadGuard workGuard(self);

            if (self->m_auth->isRevoked() || self->m_auth->checkSignedOut()) {
                link.reset();
                finishTrpc(self, pendingId, completion, Error{Errc::SignedOut, "account signed out", {}});
                return;
            }
            if (laneStop.stop_requested() || combinedStop.stop_requested()) {
                link.reset();
                finishTrpc(self, pendingId, completion, nodetool::detail::cancelled());
                return;
            }

            self->m_auth->authorize(
                [self, pendingId, req = std::move(req), completion, link = std::move(link), combinedStop,
                 finishTrpc](Result<Authorization> authRes) mutable {
                    if (!authRes) {
                        link.reset();
                        finishTrpc(self, pendingId, completion, authRes.error());
                        return;
                    }
                    if (self->m_auth->isRevoked() || self->m_auth->checkSignedOut()) {
                        link.reset();
                        finishTrpc(self, pendingId, completion, Error{Errc::SignedOut, "account signed out", {}});
                        return;
                    }
                    if (combinedStop.stop_requested()) {
                        link.reset();
                        finishTrpc(self, pendingId, completion, nodetool::detail::cancelled());
                        return;
                    }
                    auto auth = std::move(authRes).value();
                    if (!auth.token.empty()) {
                        req.headers["authorization"] = "Bearer " + auth.token;
                    }

                    if (!self->m_expectedInstance.empty()) {
                        auto pinnedOp = pinnedIdentityExchange(
                            *self->m_client, std::move(req), self->m_expectedInstance, 30000, combinedStop);
                        (void)std::move(pinnedOp).forward(
                            [self, pendingId, completion, link = std::move(link), finishTrpc](
                                Result<Response> response) mutable {
                                link.reset();
                                finishTrpc(self, pendingId, completion, parseTrpcDataJson(std::move(response)));
                            });
                        return;
                    }

                    self->m_transport->send(
                        std::move(req),
                        [self, pendingId, completion, link = std::move(link), finishTrpc](
                            Result<Response> response) mutable {
                            link.reset();
                            finishTrpc(self, pendingId, completion, parseTrpcDataJson(std::move(response)));
                        },
                        combinedStop);
                },
                combinedStop);
        });
    if (!queued) {
        {
            std::lock_guard lock(m_mutex);
            m_pendingTrpc.erase(pendingId);
        }
        completion.complete(queued.error());
    }
    return op;
}

void ServerSession::requestStop() {
    std::unordered_map<std::uint64_t, Completion<std::string>> pending;
    {
        std::lock_guard lock(m_mutex);
        m_stopping = true;
        pending.swap(m_pendingTrpc);
    }
    // Complete all queued/pending tRPC completions with Cancelled outside m_mutex before
    // Lane::shutdown() discards queued jobs.
    for (auto& [id, comp] : pending) {
        (void)id;
        comp.complete(nodetool::detail::cancelled());
    }
    m_stop.request_stop();
    m_auth->requestStop();
    m_changeFeed.requestStop();
    m_transport->requestStop();
}

bool ServerSession::isOwnedThread(std::thread::id id) const noexcept {
    if (m_changeFeed.isOwnedThread(id)) return true;
    if (m_auth->isOwnedThread(id)) return true;
    if (m_transport->isOwnedThread(id)) return true;
    std::lock_guard lock(m_mutex);
    return std::ranges::find(m_activeWorkThreads, id) != m_activeWorkThreads.end();
}

ShutdownStatus ServerSession::shutdown(Clock::time_point deadline) {
    const auto selfId = std::this_thread::get_id();
    if (isOwnedThread(selfId)) {
        requestStop();
        return ShutdownStatus::Complete;
    }

    std::unique_lock shutdownLock(m_shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    requestStop();

    const auto feedStatus = m_changeFeed.shutdown(deadline);
    const auto transportStatus = m_transport->shutdown(deadline);
    const auto authStatus = m_auth->shutdown(deadline);
    std::shared_ptr<Lane> lane;
    {
        std::lock_guard lock(m_mutex);
        lane = m_work;
    }
    const auto workStatus = lane ? lane->shutdown(deadline) : ShutdownStatus::Complete;
    const auto clientStatus = m_client->shutdown(deadline);
    return (feedStatus == ShutdownStatus::Complete && transportStatus == ShutdownStatus::Complete &&
            authStatus == ShutdownStatus::Complete && workStatus == ShutdownStatus::Complete &&
            clientStatus == ShutdownStatus::Complete)
               ? ShutdownStatus::Complete
               : ShutdownStatus::TimedOut;
}

} // namespace nodetool::session
