#include <nodetool/session/session.h>

#include "egress_util.h"

#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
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

net::ClientOptions makeSessionClientOptions(unsigned connections,
                                            std::shared_ptr<const net::EgressPolicy> egress) {
    net::ClientOptions opts;
    opts.maxConcurrent = std::max(1U, connections);
    opts.maxQueued = 1024;
    opts.maxBackgroundQueued = 256;
    opts.defaultConnectTimeout = std::chrono::milliseconds(15000);
    opts.defaultTimeout = std::chrono::milliseconds(0);
    opts.useSystemProxy = true; // Loopback is always direct in nodetool_net.
    opts.egress = std::move(egress);
    return opts;
}

// Copyable stop-callback functor (no raw pointers).
// Copies stop_source onto the stack before request_stop() so synchronous destruction of the
// owning StopLink inside a downstream stop_callback never causes a use-after-free.
struct ForwardStop {
    std::stop_source target;
    void operator()() const noexcept {
        auto keepAlive = target;
        keepAlive.request_stop();
    }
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

// Safe no-throw wrapper for authorize() waiter callbacks (A4R2-8).
void invokeNoThrow(const std::function<void(Result<Authorization>)>& done,
                   Result<Authorization> result) noexcept {
    if (!done) return;
    try {
        done(std::move(result));
    } catch (const std::exception& error) {
        std::fprintf(stderr, "nodetool::session: authorize callback threw: %s\n", error.what());
    } catch (...) {
        std::fprintf(stderr, "nodetool::session: authorize callback threw an unknown exception\n");
    }
}

void completeTrpcNoThrow(const Completion<std::string>& comp, Result<std::string> res) noexcept {
    try {
        comp.complete(std::move(res));
    } catch (const std::exception& error) {
        std::fprintf(stderr, "nodetool::session: tRPC completion callback threw: %s\n", error.what());
    } catch (...) {
        std::fprintf(stderr, "nodetool::session: tRPC completion callback threw an unknown exception\n");
    }
}

// Reaps a Lane on a short-lived detached thread only when the last owner is destroyed on
// one of that lane's own worker threads, preventing ~Lane() self-wait/leak.
void reapLaneAsync(std::shared_ptr<Lane> lane) noexcept {
    if (!lane) return;
    lane->stop();
    try {
        std::thread([l = std::move(lane)]() mutable {
            (void)l->shutdown(Clock::time_point::max());
        }).detach();
    } catch (...) {
        std::fprintf(stderr, "nodetool::session: reapLaneAsync failed to spawn reaper thread\n");
    }
}

bool equalsIgnoreCaseAscii(std::string_view a, std::string_view b) noexcept {
    return a.size() == b.size() && std::equal(a.begin(), a.end(), b.begin(), [](char x, char y) {
        return std::tolower(static_cast<unsigned char>(x)) == std::tolower(static_cast<unsigned char>(y));
    });
}

// Adds the session's extra headers to each request for the session's own origin,
// then forwards to `inner`. A request to any other origin gets none.
class HeaderTransport final : public Transport {
public:
    HeaderTransport(std::shared_ptr<Transport> inner, std::string baseOrigin,
                    std::vector<std::pair<std::string, std::string>> headers)
        : m_inner(std::move(inner)), m_baseOrigin(std::move(baseOrigin)), m_headers(std::move(headers)) {}
    void send(Request request, Sink sink, Reply reply, std::stop_token stop) override {
        if (nodetool::net::originOf(request.url) == m_baseOrigin) {
            for (const auto& [name, value] : m_headers) {
                const bool present = std::any_of(request.headers.begin(), request.headers.end(), [&](const auto& entry) {
                    return equalsIgnoreCaseAscii(entry.first, name);
                });
                if (!present) request.headers.emplace(name, value);
            }
        }
        m_inner->send(std::move(request), std::move(sink), std::move(reply), std::move(stop));
    }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        return m_inner->shutdown(deadline);
    }
    void watchSession(std::function<bool()> signedOut, std::function<void()> expired) override {
        m_inner->watchSession(std::move(signedOut), std::move(expired));
    }
    void requestStop() override { m_inner->requestStop(); }
    bool isOwnedThread(std::thread::id id) const noexcept override { return m_inner->isOwnedThread(id); }

private:
    const std::shared_ptr<Transport> m_inner;
    const std::string m_baseOrigin;
    const std::vector<std::pair<std::string, std::string>> m_headers;
};

// RFC 7230 tchar.
bool isTokenChar(char c) noexcept {
    const auto u = static_cast<unsigned char>(c);
    if (std::isalnum(u)) return true;
    return std::string_view("!#$%&'*+-.^_`|~").find(c) != std::string_view::npos;
}

bool validExtraHeader(const std::pair<std::string, std::string>& header) {
    const auto& [name, value] = header;
    if (name.empty() || !std::all_of(name.begin(), name.end(), isTokenChar)) return false;
    if (value.find_first_of(std::string_view("\r\n\0", 3)) != std::string::npos) return false;
    for (const std::string_view reserved : {"authorization", "proxy-authorization", "host", "content-length",
                                            "transfer-encoding", "connection", "cookie"}) {
        if (equalsIgnoreCaseAscii(name, reserved)) return false;
    }
    constexpr std::string_view prefix = "x-nodetool-";
    return !(name.size() >= prefix.size() && equalsIgnoreCaseAscii(std::string_view(name).substr(0, prefix.size()), prefix));
}

} // namespace

// Thread-safe registry of active worker/callback thread IDs.
// Shared independently from ServerSession / AuthCoordinator so thread IDs remain registered
// until AFTER the owning shared_ptr (and its destructor) completes.
struct ServerSession::ActiveThreadRegistry {
    mutable std::mutex mutex;
    std::vector<std::thread::id> threads; // guarded by mutex

    bool contains(std::thread::id id) const noexcept {
        std::lock_guard lock(mutex);
        return std::ranges::find(threads, id) != threads.end();
    }

    void push(std::thread::id id) {
        std::lock_guard lock(mutex);
        threads.push_back(id);
    }

    void pop(std::thread::id id) noexcept {
        std::lock_guard lock(mutex);
        const auto it = std::ranges::find(threads, id);
        if (it != threads.end()) {
            threads.erase(it);
        }
    }
};

// Lightweight RAII scope guard pushing/popping the current thread ID in an ActiveThreadRegistry.
struct ServerSession::LocalThreadGuard {
    std::shared_ptr<ServerSession::ActiveThreadRegistry> registry;
    std::thread::id id;
    explicit LocalThreadGuard(std::shared_ptr<ServerSession::ActiveThreadRegistry> reg)
        : registry(std::move(reg)), id(std::this_thread::get_id()) {
        if (registry) registry->push(id);
    }
    ~LocalThreadGuard() {
        if (registry) registry->pop(id);
    }
    LocalThreadGuard(const LocalThreadGuard&) = delete;
    LocalThreadGuard& operator=(const LocalThreadGuard&) = delete;
    LocalThreadGuard(LocalThreadGuard&&) = delete;
    LocalThreadGuard& operator=(LocalThreadGuard&&) = delete;
};

// RAII scope guard holding both ActiveThreadRegistry popper and ServerSession keep-alive.
// Member destruction runs in reverse order: `session` (and ~ServerSession if last ref)
// finishes BEFORE `popper` removes this thread's ID from `m_activeThreads` (A4R2-3, A4R2-11).
struct ServerSession::ActiveThreadGuard {
    LocalThreadGuard popper;
    std::shared_ptr<ServerSession> session;

    explicit ActiveThreadGuard(std::shared_ptr<ServerSession> s)
        : popper(s ? s->m_activeThreads : nullptr), session(std::move(s)) {}
    ~ActiveThreadGuard() = default;
    ActiveThreadGuard(const ActiveThreadGuard&) = delete;
    ActiveThreadGuard& operator=(const ActiveThreadGuard&) = delete;
    ActiveThreadGuard(ActiveThreadGuard&&) = delete;
    ActiveThreadGuard& operator=(ActiveThreadGuard&&) = delete;
};

// Thread-safe single-flight authorization coordinator and shared revocation state.
// mutex guards stopping, authLane, authInFlight, activeGeneration, activeRefreshStop,
// nextWaiterId, signedOut, and waiters. revoked is atomic for lock-free reads on delivery threads.
struct ServerSession::AuthCoordinator : std::enable_shared_from_this<AuthCoordinator> {
    AuthCoordinator(Authorizer authFn, std::string token, std::weak_ptr<Transport> transportRef)
        : authorizer(std::move(authFn)),
          staticToken(std::move(token)),
          transport(std::move(transportRef)),
          revoked(std::make_shared<std::atomic<bool>>(false)),
          authThreads(std::make_shared<ActiveThreadRegistry>()) {}
    AuthCoordinator(const AuthCoordinator&) = delete;
    AuthCoordinator& operator=(const AuthCoordinator&) = delete;
    AuthCoordinator(AuthCoordinator&&) = delete;
    AuthCoordinator& operator=(AuthCoordinator&&) = delete;

    ~AuthCoordinator() {
        std::shared_ptr<Lane> lane;
        {
            std::lock_guard lock(mutex);
            lane = std::move(authLane);
        }
        if (lane && authThreads->contains(std::this_thread::get_id())) {
            reapLaneAsync(std::move(lane));
        }
    }

    const Authorizer authorizer;
    const std::string staticToken;
    std::weak_ptr<Transport> transport;
    // Shared with ResourceChangeFeed and SubscriberRecords for post-sign-out/shutdown non-delivery.
    std::shared_ptr<std::atomic<bool>> revoked;
    // Shared with auth worker guards so thread ID stays registered until after ~AuthCoordinator().
    std::shared_ptr<ActiveThreadRegistry> authThreads;
    std::stop_source revocationStop;

    struct Waiter {
        struct CancelForwarder {
            std::weak_ptr<AuthCoordinator> coord;
            std::uint64_t waiterId = 0;
            void operator()() const noexcept {
                const auto weak = coord;
                const auto id = waiterId;
                try {
                    if (auto live = weak.lock()) {
                        live->cancelWaiter(id);
                    }
                } catch (...) {
                    std::fprintf(stderr, "nodetool::session: cancelWaiter threw unexpectedly\n");
                }
            }
        };

        std::uint64_t id = 0;
        std::uint64_t generation = 0;
        std::function<void(Result<Authorization>)> done; // guarded by AuthCoordinator::mutex
        std::stop_token stop;
        std::atomic<bool> cancelled{false};
        // Constructed and destroyed strictly OUTSIDE AuthCoordinator::mutex to avoid stop_callback deadlock.
        std::optional<std::stop_callback<CancelForwarder>> cancelCb;
    };

    mutable std::mutex mutex;
    bool stopping = false;                                    // guarded by mutex
    bool authInFlight = false;                                // guarded by mutex
    std::uint64_t activeGeneration = 0;                       // guarded by mutex
    std::shared_ptr<std::stop_source> activeRefreshStop;      // guarded by mutex
    std::uint64_t nextWaiterId = 1;                           // guarded by mutex
    std::shared_ptr<Lane> authLane;                           // guarded by mutex (1-thread lane serializing authorizer)
    std::function<bool()> signedOut;                          // guarded by mutex
    std::vector<std::shared_ptr<Waiter>> waiters;             // guarded by mutex

    bool isRevoked() const noexcept { return revoked->load(std::memory_order_acquire); }

    bool isStopping() const noexcept {
        std::lock_guard lock(mutex);
        return stopping;
    }

    bool isOwnedThread(std::thread::id id) const noexcept { return authThreads->contains(id); }

    std::shared_ptr<Lane> takeLane() {
        std::lock_guard lock(mutex);
        return std::move(authLane);
    }

    void markRevoked() noexcept {
        revoked->store(true, std::memory_order_release);
        revocationStop.request_stop();
    }

    bool checkSignedOut() {
        auto self = weak_from_this().lock();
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

    // Completes a single cancelled waiter promptly without waiting for a slow refresh,
    // and cancels the in-flight authorizer stop_source when the last active waiter cancels (A4R2-7).
    void cancelWaiter(std::uint64_t waiterId) {
        auto self = weak_from_this().lock();
        std::shared_ptr<Waiter> removed;
        std::function<void(Result<Authorization>)> cb;
        std::shared_ptr<std::stop_source> cancelRefresh;
        {
            std::lock_guard lock(mutex);
            const auto it =
                std::ranges::find_if(waiters, [waiterId](const auto& w) { return w->id == waiterId; });
            if (it == waiters.end()) return;
            removed = std::move(*it);
            waiters.erase(it);
            removed->cancelled.store(true, std::memory_order_release);
            cb = std::exchange(removed->done, {});

            if (authInFlight && removed->generation == activeGeneration) {
                const bool anyLeft = std::ranges::any_of(
                    waiters, [gen = activeGeneration](const auto& w) { return w->generation == gen; });
                if (!anyLeft) {
                    cancelRefresh = std::move(activeRefreshStop);
                    authInFlight = false;
                }
            }
        }
        if (cancelRefresh) {
            cancelRefresh->request_stop();
        }
        if (cb) {
            const LocalThreadGuard cbGuard(authThreads);
            invokeNoThrow(cb, nodetool::detail::cancelled());
        }
        // Destroy `removed` (and its stop_callback) strictly outside mutex.
        removed.reset();
    }

    void authorize(std::function<void(Result<Authorization>)> done, std::stop_token stop) {
        // A4R3-4: Retain AuthCoordinator strongly through waiter registration and synchronous callbacks.
        auto self = shared_from_this();
        if (!done) return;
        if (isStopping()) {
            invokeNoThrow(done, nodetool::detail::cancelled());
            return;
        }
        if (checkSignedOut()) {
            invokeNoThrow(done, Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (stop.stop_requested()) {
            invokeNoThrow(done, nodetool::detail::cancelled());
            return;
        }
        if (!authorizer) {
            if (isStopping()) {
                invokeNoThrow(done, nodetool::detail::cancelled());
            } else {
                invokeNoThrow(done, Authorization{staticToken, {}});
            }
            return;
        }

        auto waiter = std::make_shared<Waiter>();
        waiter->done = std::move(done);
        waiter->stop = stop;

        std::shared_ptr<Lane> lane;
        bool start = false;
        std::uint64_t startGen = 0;
        std::shared_ptr<std::stop_source> startRefreshStop;
        std::optional<Error> immediateError;
        std::function<void(Result<Authorization>)> immediateDone;
        {
            std::lock_guard lock(mutex);
            if (stopping) {
                immediateError = nodetool::detail::cancelled();
                immediateDone = std::exchange(waiter->done, {});
            } else if (isRevoked()) {
                immediateError = Error{Errc::SignedOut, "account signed out", {}};
                immediateDone = std::exchange(waiter->done, {});
            } else {
                waiter->id = nextWaiterId++;
                if (!authInFlight) {
                    authInFlight = true;
                    ++activeGeneration;
                    activeRefreshStop = std::make_shared<std::stop_source>();
                    start = true;
                    startGen = activeGeneration;
                    startRefreshStop = activeRefreshStop;
                    if (!authLane) {
                        authLane = std::make_shared<Lane>(1);
                    }
                    lane = authLane;
                }
                waiter->generation = activeGeneration;
                waiters.push_back(waiter);
            }
        }
        if (immediateError && immediateDone) {
            invokeNoThrow(immediateDone, std::move(*immediateError));
            return;
        }

        if (start) {
            auto queued = lane->post(
                Priority::Interactive,
                [self, myGen = startGen,
                 myRefreshStop = std::move(startRefreshStop)](std::stop_token laneStop) mutable {
                    // Keep authThreads ID registered until AFTER `owner` (and any captures) are destroyed.
                    struct AuthThreadGuard {
                        LocalThreadGuard popper;
                        std::shared_ptr<AuthCoordinator> owner;
                        explicit AuthThreadGuard(std::shared_ptr<AuthCoordinator> o)
                            : popper(o ? o->authThreads : nullptr), owner(std::move(o)) {}
                        ~AuthThreadGuard() = default;
                        AuthThreadGuard(const AuthThreadGuard&) = delete;
                        AuthThreadGuard& operator=(const AuthThreadGuard&) = delete;
                        AuthThreadGuard(AuthThreadGuard&&) = delete;
                        AuthThreadGuard& operator=(AuthThreadGuard&&) = delete;
                    };
                    const AuthThreadGuard threadGuard(std::move(self));
                    const auto& coord = threadGuard.owner;
                    auto refreshStop = std::move(myRefreshStop);

                    auto isRefreshActiveLocked = [&]() noexcept -> bool {
                        return !coord->stopping && !coord->isRevoked() && coord->authInFlight &&
                               coord->activeGeneration == myGen && coord->activeRefreshStop == refreshStop &&
                               !refreshStop->stop_requested();
                    };

                    Result<Authorization> authResult = Error{Errc::Unauthorized, "authorization failed", {}};
                    if (coord->isRevoked()) {
                        authResult = Error{Errc::SignedOut, "account signed out", {}};
                    } else if (laneStop.stop_requested() || coord->revocationStop.stop_requested() ||
                               refreshStop->stop_requested()) {
                        authResult = nodetool::detail::cancelled();
                    } else {
                        StopLink authStopLink(coord->revocationStop.get_token(), laneStop,
                                              refreshStop->get_token());
                        try {
                            authResult = coord->authorizer(authStopLink.source.get_token());
                        } catch (const std::exception& ex) {
                            authResult = Error{Errc::Unauthorized, ex.what(), {}};
                        } catch (...) {
                            authResult = Error{Errc::Unauthorized, "authorizer threw", {}};
                        }
                    }

                    // A4R3-13: Verify under mutex that both refresh generation AND activeRefreshStop
                    // still match before evaluating signedOut, installing signedOut, marking revoked,
                    // or clearing authInFlight. Discard abandoned refresh results completely.
                    bool refreshStillActive = false;
                    {
                        std::lock_guard lock(coord->mutex);
                        refreshStillActive = isRefreshActiveLocked();
                    }

                    bool publish = false;
                    bool shouldMarkRevoked = false;
                    std::function<bool()> installedSignedOut;
                    if (refreshStillActive) {
                        bool authSignedOutNow = false;
                        if (authResult && authResult.value().signedOut) {
                            authSignedOutNow = safeCallSignedOut(authResult.value().signedOut);
                        }
                        {
                            std::lock_guard lock(coord->mutex);
                            if (isRefreshActiveLocked()) {
                                publish = true;
                                coord->authInFlight = false;
                                coord->activeRefreshStop.reset();
                                if (authResult) {
                                    if (authSignedOutNow) {
                                        shouldMarkRevoked = true;
                                        authResult = Error{Errc::SignedOut, "account signed out", {}};
                                    } else if (authResult.value().signedOut) {
                                        coord->signedOut = authResult.value().signedOut;
                                        installedSignedOut = authResult.value().signedOut;
                                    }
                                } else if (authResult.error().code == Errc::SignedOut) {
                                    shouldMarkRevoked = true;
                                }
                            }
                        }
                    }

                    if (!publish) {
                        // Abandoned or stopped refresh: drain any stray myGen waiters without
                        // touching revocation state or newer generations.
                        for (;;) {
                            std::shared_ptr<Waiter> w;
                            std::function<void(Result<Authorization>)> cb;
                            {
                                std::lock_guard lock(coord->mutex);
                                const auto it = std::ranges::find_if(
                                    coord->waiters,
                                    [myGen](const auto& cand) { return cand->generation == myGen; });
                                if (it == coord->waiters.end()) break;
                                w = std::move(*it);
                                coord->waiters.erase(it);
                                cb = std::exchange(w->done, {});
                            }
                            if (cb) {
                                if (coord->isRevoked()) {
                                    invokeNoThrow(cb, Error{Errc::SignedOut, "account signed out", {}});
                                } else {
                                    invokeNoThrow(cb, nodetool::detail::cancelled());
                                }
                            }
                            w.reset();
                        }
                        return;
                    }

                    if (shouldMarkRevoked) {
                        coord->markRevoked();
                    } else if (installedSignedOut) {
                        coord->installWatchSession(installedSignedOut);
                    }

                    // A4R3-10: Keep undelivered waiters registered in coord->waiters and atomically
                    // pop & claim each waiter immediately before invoking its callback so concurrent
                    // cancelWaiter() or shutdown() during fan-out can still claim remaining waiters.
                    for (;;) {
                        std::shared_ptr<Waiter> w;
                        std::function<void(Result<Authorization>)> cb;
                        {
                            std::lock_guard lock(coord->mutex);
                            const auto it = std::ranges::find_if(
                                coord->waiters,
                                [myGen](const auto& cand) { return cand->generation == myGen; });
                            if (it == coord->waiters.end()) break;
                            w = std::move(*it);
                            coord->waiters.erase(it);
                            cb = std::exchange(w->done, {});
                        }
                        if (cb) {
                            // Recheck revocation, signedOut(), stopping, and waiter cancellation
                            // immediately before invoking EACH waiter's callback (A4R2-10).
                            if (coord->isRevoked() || coord->checkSignedOut()) {
                                invokeNoThrow(cb, Error{Errc::SignedOut, "account signed out", {}});
                            } else if (coord->isStopping() || w->cancelled.load(std::memory_order_acquire) ||
                                       w->stop.stop_requested()) {
                                invokeNoThrow(cb, nodetool::detail::cancelled());
                            } else {
                                invokeNoThrow(cb, authResult);
                            }
                        }
                        // Destroy Waiter (and its stop_callback) outside mutex while threadGuard is active.
                        w.reset();
                    }
                });

            if (!queued) {
                std::vector<std::shared_ptr<Waiter>> failedWaiters;
                std::vector<std::function<void(Result<Authorization>)>> callbacks;
                {
                    std::lock_guard lock(mutex);
                    for (auto it = waiters.begin(); it != waiters.end();) {
                        if ((*it)->generation == startGen) {
                            if (auto cb = std::exchange((*it)->done, {})) {
                                callbacks.push_back(std::move(cb));
                            }
                            failedWaiters.push_back(std::move(*it));
                            it = waiters.erase(it);
                        } else {
                            ++it;
                        }
                    }
                    if (activeGeneration == startGen) {
                        authInFlight = false;
                        activeRefreshStop.reset();
                    }
                }
                for (auto& cb : callbacks) {
                    invokeNoThrow(cb, queued.error());
                }
                failedWaiters.clear();
                return;
            }
        }

        // Register per-waiter stop_callback strictly OUTSIDE mutex (A4R2-7).
        // `self` and `waiter` are held strongly on this stack frame so neither ~AuthCoordinator()
        // nor ~Waiter() can race with emplace().
        if (stop.stop_possible()) {
            waiter->cancelCb.emplace(std::move(stop), Waiter::CancelForwarder{self, waiter->id});
        }
    }

    // Synchronous bridge used by ResourceChangeFeed's supervisor thread so WS auth joins
    // the exact same single-flight authorizer queue.
    Result<Authorization> authorizeSync(std::stop_token stop) {
        auto self = shared_from_this();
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

    struct StopBatch {
        std::vector<std::shared_ptr<Waiter>> waiting;
        std::vector<std::function<void(Result<Authorization>)>> callbacks;
    };

    // Signals stop, cancels in-flight refresh, stops authLane, and extracts pending waiter
    // callbacks WITHOUT invoking them inline so ServerSession can dispatch them asynchronously
    // under deadline-aware shutdown tracking (A4R3-7).
    StopBatch beginStop() {
        auto self = weak_from_this().lock();
        StopBatch batch;
        std::function<bool()> droppedSignedOut;
        std::shared_ptr<std::stop_source> cancelRefresh;
        std::shared_ptr<Lane> lane;
        {
            std::lock_guard lock(mutex);
            stopping = true;
            batch.waiting.swap(waiters);
            batch.callbacks.reserve(batch.waiting.size());
            for (auto& w : batch.waiting) {
                w->cancelled.store(true, std::memory_order_release);
                if (auto cb = std::exchange(w->done, {})) {
                    batch.callbacks.push_back(std::move(cb));
                }
            }
            cancelRefresh = std::move(activeRefreshStop);
            authInFlight = false;
            droppedSignedOut = std::exchange(signedOut, {});
            lane = authLane;
        }
        droppedSignedOut = {};
        if (cancelRefresh) {
            cancelRefresh->request_stop();
        }
        markRevoked();
        if (lane) {
            lane->stop();
        }
        return batch;
    }

    void requestStop() {
        auto self = weak_from_this().lock();
        auto batch = beginStop();
        if (!batch.callbacks.empty() || !batch.waiting.empty()) {
            const LocalThreadGuard cbGuard(authThreads);
            for (auto& cb : batch.callbacks) {
                invokeNoThrow(cb, nodetool::detail::cancelled());
            }
            batch.waiting.clear();
        }
    }

    ShutdownStatus shutdown(Clock::time_point deadline) {
        auto self = weak_from_this().lock();
        requestStop();
        std::shared_ptr<Lane> lane;
        {
            std::lock_guard lock(mutex);
            lane = authLane;
        }
        return lane ? lane->shutdown(deadline) : ShutdownStatus::Complete;
    }

    static ChangeFeedOptions makeChangeFeedOptions(const SessionOptions& options,
                                                   const std::shared_ptr<const net::EgressPolicy>& egress,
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
        feedOpts.egress = egress;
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

Result<std::shared_ptr<ServerSession>> ServerSession::createImpl(
    SessionOptions options,
    std::shared_ptr<net::Client> injectedClient) {
    const std::string origin = nodetool::net::originOf(options.baseUrl);
    if (!isHttpOrigin(origin)) {
        return Error{Errc::Invalid, "ServerSession needs a valid http:// or https:// base URL", {}};
    }
    if (options.authorizer && options.accountKey.empty()) {
        return Error{Errc::Invalid, "ServerSession with an authorizer requires accountKey", {}};
    }
    for (const auto& header : options.extraHeaders) {
        if (!validExtraHeader(header)) {
            return Error{Errc::Invalid, "ServerSession extra header is not allowed", header.first};
        }
    }
    const bool loopback = isLoopbackOrigin(origin);
    // The account key names a cache scope, not a secret, so it alone is no credential.
    const bool hasCredentials = !options.token.empty() || static_cast<bool>(options.authorizer);
    // Open policy: https:// opens with or without credentials, loopback http:// opens with or
    // without credentials, and non-loopback http:// opens only without credentials.
    if (!loopback && hasCredentials && !origin.starts_with("https://")) {
        return Error{Errc::Invalid, "remote ServerSession with credentials requires https://", {}};
    }
    // A4R2-1: Plaintext http:// with credentials MUST enforce resolved loopback socket addresses
    // on every HTTP, pinned-identity, and WebSocket request so /etc/hosts or resolver aliases
    // (e.g. ip6-localhost) resolving to a non-loopback IP are blocked at socket creation.
    std::shared_ptr<const net::EgressPolicy> sessionEgress;
    if (origin.starts_with("http://") && hasCredentials) {
        sessionEgress = net::EgressPolicy::loopbackOnly();
    }
    try {
        auto client = injectedClient
                          ? std::move(injectedClient)
                          : std::make_shared<net::Client>(
                                makeSessionClientOptions(options.connections, sessionEgress));
        std::shared_ptr<Transport> transport =
            options.transport
                ? std::shared_ptr<Transport>(std::move(options.transport))
                : std::shared_ptr<Transport>(
                      makeTransport(client, /*ownsClientShutdown=*/false, options.streamInactivityTimeout,
                                    sessionEgress));
        if (!options.extraHeaders.empty()) {
            transport = std::make_shared<HeaderTransport>(std::move(transport), origin, options.extraHeaders);
        }
        auto auth = std::make_shared<AuthCoordinator>(options.authorizer, options.token, transport);
        return std::make_shared<ServerSession>(
            PrivateTag{}, std::move(options), origin, std::move(sessionEgress),
            std::move(client), std::move(transport), std::move(auth));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

ServerSession::ServerSession(PrivateTag,
                             SessionOptions options,
                             std::string baseOrigin,
                             std::shared_ptr<const nodetool::net::EgressPolicy> egressPolicy,
                             std::shared_ptr<nodetool::net::Client> client,
                             std::shared_ptr<Transport> transport,
                             std::shared_ptr<AuthCoordinator> auth)
    : m_baseUrl(options.baseUrl),
      m_baseOrigin(std::move(baseOrigin)),
      m_authorizer(options.authorizer),
      m_token(options.token),
      m_accountKey(options.accountKey),
      m_expectedInstance(options.expectedInstance),
      m_egressPolicy(std::move(egressPolicy)),
      m_activeThreads(std::make_shared<ActiveThreadRegistry>()),
      m_client(std::move(client)),
      m_transport(std::move(transport)),
      m_auth(std::move(auth)),
      m_changeFeed(AuthCoordinator::makeChangeFeedOptions(options, m_egressPolicy, m_client, m_auth)) {}

ServerSession::~ServerSession() {
    try {
        if (isOwnedThread(std::this_thread::get_id())) {
            // Destruction ran on a session-owned worker/callback thread (A4R2-11):
            // signal stop without self-joining, and hand off owned lanes/transport/client
            // to a short-lived non-worker reaper thread so Lane::shutdown never runs on
            // its own worker thread.
            requestStopInternal(nullptr);
            std::shared_ptr<Lane> workLane;
            {
                std::lock_guard lock(m_mutex);
                workLane = std::move(m_work);
            }
            auto authLane = m_auth ? m_auth->takeLane() : nullptr;
            auto transport = std::move(m_transport);
            auto client = std::move(m_client);
            if (workLane || authLane || transport || client) {
                try {
                    std::thread([t = std::move(transport), a = std::move(authLane),
                                 w = std::move(workLane), c = std::move(client)]() mutable {
                        if (t) (void)t->shutdown(Clock::time_point::max());
                        if (a) (void)a->shutdown(Clock::time_point::max());
                        if (w) (void)w->shutdown(Clock::time_point::max());
                        if (c) (void)c->shutdown(Clock::time_point::max());
                    }).detach();
                } catch (...) {
                    std::fprintf(stderr, "nodetool::session: ~ServerSession failed to spawn reaper thread\n");
                }
            }
            return;
        }
        (void)shutdownInternal(nullptr, Clock::now() + std::chrono::seconds(2));
    } catch (const std::exception& error) {
        std::fprintf(stderr, "nodetool::session: ~ServerSession shutdown threw: %s\n", error.what());
    } catch (...) {
        std::fprintf(stderr, "nodetool::session: ~ServerSession shutdown threw an unknown exception\n");
    }
}

Result<std::shared_ptr<ServerSession>> ServerSession::create(SessionOptions options) {
    return createImpl(std::move(options), nullptr);
}

namespace detail {
Result<std::shared_ptr<ServerSession>> createSessionWithClientForTest(
    SessionOptions options,
    std::shared_ptr<nodetool::net::Client> client) {
    return ServerSession::createImpl(std::move(options), std::move(client));
}
} // namespace detail

bool ServerSession::isRevoked() const noexcept { return m_auth->isRevoked(); }

std::shared_ptr<std::atomic<bool>> ServerSession::revokedFlag() const noexcept { return m_auth->revoked; }

std::stop_token ServerSession::revocationStopToken() const noexcept {
    return m_auth->revocationStop.get_token();
}

void ServerSession::markRevoked() noexcept { m_auth->markRevoked(); }

bool ServerSession::checkSignedOut() {
    auto self = weak_from_this().lock();
    auto auth = m_auth;
    return auth->checkSignedOut();
}

void ServerSession::authorize(std::function<void(Result<Authorization>)> done, std::stop_token stop) {
    auto self = weak_from_this().lock();
    auto auth = m_auth;
    auth->authorize(std::move(done), std::move(stop));
}

Result<Response> ServerSession::pinnedRequest(const Request& request, int timeoutMs, std::stop_token stop) {
    // A4R3-4: Retain strong self through all member accesses and inline signedOut() calls.
    auto self = weak_from_this().lock();
    if (m_expectedInstance.empty()) {
        return Error{Errc::Invalid, "expectedInstance must not be empty", {}};
    }
    if (m_auth->checkSignedOut()) {
        return Error{Errc::SignedOut, "account signed out", {}};
    }
    StopLink link(m_stop.get_token(), m_auth->revocationStop.get_token(), std::move(stop));
    // A4R3-1: Force mandatory loopback intersection whenever this session enforces loopback egress,
    // without allowing a caller-supplied request.egress to weaken loopback URL or peer checks.
    auto res = detail::pinnedIdentityRequestImpl(*m_client, request, m_expectedInstance, timeoutMs,
                                                 link.source.get_token(),
                                                 /*forceLoopback=*/(m_egressPolicy != nullptr));
    if (m_auth->isRevoked() || m_auth->checkSignedOut()) {
        return Error{Errc::SignedOut, "account signed out", {}};
    }
    return res;
}

Subscription ServerSession::watch(std::shared_ptr<Receiver> on,
                                  std::function<void(const ResourceChangeEvent&)> fn) {
    auto self = weak_from_this().lock();
    return m_changeFeed.subscribe(std::move(on), std::move(fn));
}

Subscription ServerSession::watch(std::vector<std::string> resourceTypes,
                                  std::shared_ptr<Receiver> on,
                                  std::function<void(const ResourceChangeEvent&)> fn) {
    auto self = weak_from_this().lock();
    return m_changeFeed.subscribe(std::move(resourceTypes), std::move(on), std::move(fn));
}

std::optional<Completion<std::string>> ServerSession::claimPendingTrpc(std::uint64_t id) {
    std::lock_guard lock(m_mutex);
    const auto it = m_pendingTrpc.find(id);
    if (it == m_pendingTrpc.end()) return std::nullopt;
    Completion<std::string> comp = std::move(it->second);
    m_pendingTrpc.erase(it);
    return comp;
}

Op<std::string> ServerSession::callTrpc(std::string procedure,
                                        std::string inputJson,
                                        bool mutation,
                                        Priority priority,
                                        std::stop_token stop) {
    // A4R3-4: Retain strong self from entry through last member access (including checkSignedOut
    // and claimPendingTrpc on post failure).
    auto self = shared_from_this();
    Completion<std::string> completion;
    auto op = completion.operation();

    if (m_stop.stop_requested() || m_stopRequested.load(std::memory_order_acquire)) {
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
    req.egress = m_egressPolicy;

    auto opStop = completion.stopToken();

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

    // Single StopLink retained through terminal completion combining session stop, revocation stop,
    // op cancellation, and optional caller stop token.
    auto link = std::make_shared<StopLink>(
        m_stop.get_token(), m_auth->revocationStop.get_token(), std::move(opStop), std::move(stop));
    auto combinedStop = link->source.get_token();

    // A4R2-9: Every terminal path atomically claims pendingId from m_pendingTrpc under m_mutex;
    // ONLY the caller that claimed the entry completes it.
    auto finishTrpc = [](const std::shared_ptr<ServerSession>& session,
                         std::uint64_t id,
                         Result<std::string> res) {
        auto claimed = session->claimPendingTrpc(id);
        if (!claimed) return;
        const LocalThreadGuard cbGuard(session->m_activeThreads);
        if (session->m_auth->isRevoked() || session->m_auth->checkSignedOut()) {
            completeTrpcNoThrow(*claimed, Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        completeTrpcNoThrow(*claimed, std::move(res));
    };

    auto queued = lane->post(
        priority,
        [self, pendingId, priority, req = std::move(req), link = std::move(link), combinedStop,
         finishTrpc](std::stop_token laneStop) mutable {
            // A4R2-11: Move `self` into ActiveThreadGuard so thread ID remains registered until
            // AFTER `session` and all job captures are destroyed.
            const ActiveThreadGuard workGuard(std::move(self));
            const auto& session = workGuard.session;
            auto localReq = std::move(req);
            auto localLink = std::move(link);

            if (session->m_auth->isRevoked() || session->m_auth->checkSignedOut()) {
                localLink.reset();
                finishTrpc(session, pendingId, Error{Errc::SignedOut, "account signed out", {}});
                return;
            }
            if (laneStop.stop_requested() || combinedStop.stop_requested()) {
                localLink.reset();
                finishTrpc(session, pendingId, nodetool::detail::cancelled());
                return;
            }

            session->m_auth->authorize(
                [self = session, pendingId, priority, req = std::move(localReq), link = std::move(localLink),
                 combinedStop, finishTrpc](Result<Authorization> authRes) mutable {
                    const ActiveThreadGuard authCbGuard(std::move(self));
                    const auto& s = authCbGuard.session;
                    auto authReq = std::move(req);
                    auto authLink = std::move(link);

                    if (!authRes) {
                        authLink.reset();
                        finishTrpc(s, pendingId, authRes.error());
                        return;
                    }
                    if (s->m_auth->isRevoked() || s->m_auth->checkSignedOut()) {
                        authLink.reset();
                        finishTrpc(s, pendingId, Error{Errc::SignedOut, "account signed out", {}});
                        return;
                    }
                    if (combinedStop.stop_requested()) {
                        authLink.reset();
                        finishTrpc(s, pendingId, nodetool::detail::cancelled());
                        return;
                    }
                    auto auth = std::move(authRes).value();
                    if (!auth.token.empty()) {
                        authReq.headers["authorization"] = "Bearer " + auth.token;
                    }

                    // A4R3-11: Catch synchronous request-start exceptions (e.g. throwing Transport::send)
                    // and route through finishTrpc with Errc::Internal so pendingId never leaks.
                    try {
                        if (!s->m_expectedInstance.empty()) {
                            auto pinnedOp = detail::pinnedIdentityExchangeImpl(
                                *s->m_client, std::move(authReq), s->m_expectedInstance, 30000, combinedStop,
                                /*forceLoopback=*/(s->m_egressPolicy != nullptr));
                            // A4R3-3: Offload pinned tRPC JSON parsing and completion onto m_work at
                            // request priority so the net::Client worker thread is never stalled.
                            (void)std::move(pinnedOp).forward(
                                [self = s, pendingId, priority, link = std::move(authLink), finishTrpc](
                                    Result<Response> response) mutable {
                                    const ActiveThreadGuard netCbGuard(std::move(self));
                                    const auto& sessionRef = netCbGuard.session;
                                    auto doneLink = std::move(link);
                                    doneLink.reset();

                                    std::shared_ptr<Lane> workLane;
                                    {
                                        std::lock_guard lock(sessionRef->m_mutex);
                                        if (!sessionRef->m_stopping) {
                                            workLane = sessionRef->m_work;
                                        }
                                    }
                                    if (!workLane) {
                                        finishTrpc(sessionRef, pendingId, nodetool::detail::cancelled());
                                        return;
                                    }
                                    auto responseBox = std::make_shared<Result<Response>>(std::move(response));
                                    auto posted = workLane->post(
                                        priority,
                                        [self = sessionRef, pendingId, responseBox = std::move(responseBox),
                                         finishTrpc](std::stop_token postStop) mutable {
                                            const ActiveThreadGuard workGuardInner(std::move(self));
                                            auto box = std::move(responseBox);
                                            if (postStop.stop_requested()) {
                                                finishTrpc(workGuardInner.session, pendingId,
                                                           nodetool::detail::cancelled());
                                                return;
                                            }
                                            finishTrpc(workGuardInner.session, pendingId,
                                                       parseTrpcDataJson(std::move(*box)));
                                        });
                                    if (!posted) {
                                        finishTrpc(sessionRef, pendingId, posted.error());
                                    }
                                });
                            return;
                        }

                        s->m_transport->send(
                            std::move(authReq),
                            [self = s, pendingId, link = std::move(authLink), finishTrpc](
                                Result<Response> response) mutable {
                                const ActiveThreadGuard netCbGuard(std::move(self));
                                auto doneLink = std::move(link);
                                doneLink.reset();
                                finishTrpc(netCbGuard.session, pendingId, parseTrpcDataJson(std::move(response)));
                            },
                            combinedStop);
                    } catch (const std::exception& ex) {
                        authLink.reset();
                        finishTrpc(s, pendingId, Error{Errc::Internal, ex.what(), {}});
                    } catch (...) {
                        authLink.reset();
                        finishTrpc(s, pendingId, Error{Errc::Internal, "transport send threw", {}});
                    }
                },
                combinedStop);
        });
    if (!queued) {
        if (auto claimed = claimPendingTrpc(pendingId)) {
            completeTrpcNoThrow(*claimed, queued.error());
        }
    }
    return op;
}

void ServerSession::requestStop() {
    auto self = weak_from_this().lock();
    requestStopInternal(std::move(self));
}

void ServerSession::requestStopInternal(std::shared_ptr<ServerSession> self) {
    std::unordered_map<std::uint64_t, Completion<std::string>> pending;
    std::shared_ptr<Lane> lane;
    {
        std::lock_guard lock(m_mutex);
        m_stopping = true;
        pending.swap(m_pendingTrpc);
        lane = m_work;
    }
    const bool first = !m_stopRequested.exchange(true, std::memory_order_acq_rel);
    if (first) {
        m_stop.request_stop();
    }
    if (lane) {
        lane->stop();
    }
    auto authBatch = m_auth ? m_auth->beginStop() : AuthCoordinator::StopBatch{};
    if (first) {
        m_changeFeed.requestStop();
        if (m_transport) {
            m_transport->requestStop();
        }
    }

    if (pending.empty() && authBatch.callbacks.empty() && authBatch.waiting.empty()) {
        return;
    }

    // A4R3-7: Track cancellation callback delivery as outstanding shutdown work and execute it
    // independently of the waiting caller when `self` is live, so shutdown(deadline) strictly
    // honors deadline while NEVER returning Complete until all cancellation callbacks finish.
    auto dispatchBody = [pending = std::move(pending), authBatch = std::move(authBatch),
                         auth = m_auth, activeThreads = m_activeThreads]() mutable {
        const LocalThreadGuard sessionCbGuard(activeThreads);
        const LocalThreadGuard authCbGuard(auth ? auth->authThreads : nullptr);
        for (auto& [id, comp] : pending) {
            (void)id;
            completeTrpcNoThrow(comp, nodetool::detail::cancelled());
        }
        for (auto& cb : authBatch.callbacks) {
            invokeNoThrow(cb, nodetool::detail::cancelled());
        }
        // Destroy Waiters (and their stop_callbacks) outside mutex while thread guards are active.
        authBatch.waiting.clear();
    };

    {
        std::lock_guard lock(m_mutex);
        ++m_activeCancelDispatches;
    }

    auto decrementDispatches = [this]() noexcept {
        {
            std::lock_guard lock(m_mutex);
            if (m_activeCancelDispatches > 0) --m_activeCancelDispatches;
        }
        m_cancelCv.notify_all();
    };

    if (self) {
        auto bodyBox = std::make_shared<decltype(dispatchBody)>(std::move(dispatchBody));
        bool spawned = false;
        try {
            std::thread([owner = self, body = bodyBox]() mutable {
                // Reverse member destruction order guarantees:
                // 1) body finishes and drops user captures before counter decrements
                // 2) counter decrements m_activeCancelDispatches and notifies m_cancelCv while owner is alive
                // 3) owner is released while sessionGuard & authGuard are still registered
                // 4) thread guards pop last
                struct DispatchScope {
                    LocalThreadGuard sessionGuard;
                    LocalThreadGuard authGuard;
                    std::shared_ptr<ServerSession> owner;
                    struct CounterDec {
                        ServerSession* target = nullptr; // Non-owning; outlived by preceding `owner` member.
                        explicit CounterDec(ServerSession* t) noexcept : target(t) {}
                        ~CounterDec() {
                            if (!target) return;
                            {
                                std::lock_guard lock(target->m_mutex);
                                if (target->m_activeCancelDispatches > 0) --target->m_activeCancelDispatches;
                            }
                            target->m_cancelCv.notify_all();
                        }
                        CounterDec(const CounterDec&) = delete;
                        CounterDec& operator=(const CounterDec&) = delete;
                        CounterDec(CounterDec&&) = delete;
                        CounterDec& operator=(CounterDec&&) = delete;
                    } counter;

                    explicit DispatchScope(std::shared_ptr<ServerSession> s)
                        : sessionGuard(s ? s->m_activeThreads : nullptr),
                          authGuard((s && s->m_auth) ? s->m_auth->authThreads : nullptr),
                          owner(std::move(s)),
                          counter{owner.get()} {}
                    ~DispatchScope() = default;
                    DispatchScope(const DispatchScope&) = delete;
                    DispatchScope& operator=(const DispatchScope&) = delete;
                    DispatchScope(DispatchScope&&) = delete;
                    DispatchScope& operator=(DispatchScope&&) = delete;
                };
                const DispatchScope scope(std::move(owner));
                (*body)();
                body.reset();
            }).detach();
            spawned = true;
        } catch (...) {
            spawned = false;
        }
        if (spawned) return;
        (*bodyBox)();
        bodyBox.reset();
        decrementDispatches();
        return;
    }

    // Running from ~ServerSession() (refcount is already 0): execute synchronously without spawning.
    dispatchBody();
    decrementDispatches();
}

bool ServerSession::isOwnedThread(std::thread::id id) const noexcept {
    if (m_activeThreads && m_activeThreads->contains(id)) return true;
    if (m_changeFeed.isOwnedThread(id)) return true;
    if (m_auth && m_auth->isOwnedThread(id)) return true;
    if (m_transport && m_transport->isOwnedThread(id)) return true;
    return false;
}

ShutdownStatus ServerSession::shutdown(Clock::time_point deadline) {
    // A4R3-4: Hold strong self across the entire shutdown sequence including m_shutdownMutex.
    auto self = weak_from_this().lock();
    return shutdownInternal(std::move(self), deadline);
}

ShutdownStatus ServerSession::shutdownInternal(std::shared_ptr<ServerSession> self, Clock::time_point deadline) {
    const auto selfId = std::this_thread::get_id();
    if (isOwnedThread(selfId)) {
        requestStopInternal(self);
        return ShutdownStatus::Complete;
    }

    // Signal stop and launch asynchronous cancellation dispatch OUTSIDE m_shutdownMutex.
    requestStopInternal(self);

    std::unique_lock shutdownLock(m_shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    // Idempotent second call ensures any concurrent admission raced before m_stopping is also cancelled.
    requestStopInternal(self);

    const auto feedStatus = m_changeFeed.shutdown(deadline);
    const auto transportStatus = m_transport ? m_transport->shutdown(deadline) : ShutdownStatus::Complete;
    const auto authStatus = m_auth ? m_auth->shutdown(deadline) : ShutdownStatus::Complete;
    std::shared_ptr<Lane> lane;
    {
        std::lock_guard lock(m_mutex);
        lane = m_work;
    }
    const auto workStatus = lane ? lane->shutdown(deadline) : ShutdownStatus::Complete;
    const auto clientStatus = m_client ? m_client->shutdown(deadline) : ShutdownStatus::Complete;

    // A4R3-7: Wait for all active cancellation callback dispatches to finish within deadline.
    bool cancelsDrained = false;
    {
        std::unique_lock lock(m_mutex);
        if (deadline == Clock::time_point::max()) {
            m_cancelCv.wait(lock, [&] { return m_activeCancelDispatches == 0; });
            cancelsDrained = true;
        } else {
            cancelsDrained = m_cancelCv.wait_until(lock, deadline, [&] { return m_activeCancelDispatches == 0; });
        }
    }

    return (feedStatus == ShutdownStatus::Complete && transportStatus == ShutdownStatus::Complete &&
            authStatus == ShutdownStatus::Complete && workStatus == ShutdownStatus::Complete &&
            clientStatus == ShutdownStatus::Complete && cancelsDrained)
               ? ShutdownStatus::Complete
               : ShutdownStatus::TimedOut;
}

} // namespace nodetool::session
