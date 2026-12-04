#include <nodetool/session/change_feed.h>

#include <nodetool/core/detail/thread_role.h>
#include <nodetool/net/egress.h>
#include <nodetool/net/websocket.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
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

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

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

bool isLoopbackOriginLocal(std::string_view origin) {
    const std::string host = hostOfOrigin(origin);
    return !host.empty() && nodetool::net::isLoopbackIpLiteral(host);
}

struct WsEndpoint {
    std::string wsUrl;
    std::string wsOrigin;
    bool allowAuth = false;
};

std::optional<WsEndpoint> buildWsEndpoint(std::string_view baseUrl) {
    const std::string origin = nodetool::net::originOf(baseUrl);
    bool isHttps = false;
    std::string_view rest;
    if (origin.starts_with("https://")) {
        isHttps = true;
        rest = std::string_view(origin).substr(8);
    } else if (origin.starts_with("http://")) {
        isHttps = false;
        rest = std::string_view(origin).substr(7);
    } else {
        return std::nullopt;
    }
    if (rest.empty()) return std::nullopt;

    const std::string wsOrigin = (isHttps ? std::string("wss://") : std::string("ws://")) + std::string(rest);
    const std::string wsUrl = wsOrigin + "/ws";
    if (nodetool::net::originOf(wsUrl) != wsOrigin) {
        return std::nullopt;
    }
    // Never attach bearer auth over plaintext ws:// to non-loopback hosts.
    const bool allowAuth = isHttps || isLoopbackOriginLocal(origin);
    return WsEndpoint{wsUrl, wsOrigin, allowAuth};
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
    if (it == obj.end() || !it->is_number_integer()) return fallback;
    return it->get<int>();
}

Bytes copyJsonBytes(const Json& value) {
    auto encoded = std::make_shared<const std::string>(value.dump());
    const auto view = std::as_bytes(std::span(encoded->data(), encoded->size()));
    return Bytes::adopt(std::move(encoded), view);
}

std::optional<Json> decodeWsFrame(const net::WsMessage& msg) {
    const auto view = msg.payload.view();
    if (view.empty()) return std::nullopt;
    if (msg.kind == net::WsFrameKind::Text) {
        const auto text = std::string_view(reinterpret_cast<const char*>(view.data()), view.size());
        Json parsed = Json::parse(text, nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
        return parsed;
    }
    const auto* bytes = reinterpret_cast<const std::uint8_t*>(view.data());
    Json parsed = Json::from_msgpack(bytes, bytes + view.size(), true, false);
    if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
    return parsed;
}

std::optional<EventKind> parseEventKind(std::string_view raw) noexcept {
    if (raw == "created") return EventKind::Created;
    if (raw == "updated") return EventKind::Updated;
    if (raw == "deleted") return EventKind::Deleted;
    return std::nullopt;
}

// Thread-safe holder coordinating the WebSocket handle between the supervisor thread and WS callbacks.
struct WsSlot {
    std::mutex mutex;
    std::condition_variable cv;
    net::WebSocket ws;  // guarded by mutex
    bool ready = false; // guarded by mutex
    bool closed = false; // guarded by mutex

    void sendTextWhenReady(std::string_view text) {
        std::unique_lock lock(mutex);
        cv.wait(lock, [&] { return ready || closed; });
        if (!closed && ws) {
            (void)ws.sendText(text);
        }
    }
};

struct SubscriberRecord {
    std::uint64_t id = 0;
    std::vector<std::string> resourceTypes; // lowercased; empty = match all
    std::weak_ptr<Receiver> receiver;
    std::function<void(const ResourceChangeEvent&)> callback;
    std::weak_ptr<void> lifetime;

    bool matches(const ResourceChangeEvent& ev) const noexcept {
        if (ev.event == EventKind::Resync || resourceTypes.empty()) return true;
        return std::ranges::find(resourceTypes, ev.resourceType) != resourceTypes.end();
    }
};

} // namespace

// Thread-safe shared state backing ResourceChangeFeed, its lazy supervisor thread, and Subscriptions.
// mutex guards stopping, revoked, pendingResync, subscribers, supervisor lifecycle, and active attempt flags.
struct ResourceChangeFeed::State : std::enable_shared_from_this<State> {
    explicit State(ChangeFeedOptions opts)
        : options(std::move(opts)), endpoint(buildWsEndpoint(options.baseUrl)) {}

    const ChangeFeedOptions options;
    const std::optional<WsEndpoint> endpoint;

    std::stop_source stopSource;

    mutable std::mutex mutex;
    std::condition_variable cv;
    std::condition_variable supervisorDoneCv;

    bool stopping = false;                                    // guarded by mutex
    bool revoked = false;                                     // guarded by mutex
    bool supervisorRunning = false;                           // guarded by mutex
    std::thread::id supervisorThreadId;                       // guarded by mutex
    std::thread supervisor;                                   // guarded by mutex
    std::uint64_t nextSubscriberId = 1;                       // guarded by mutex
    std::vector<std::shared_ptr<SubscriberRecord>> subscribers; // guarded by mutex

    // Active WebSocket attempt coordination.
    std::uint64_t currentAttemptId = 0;                       // guarded by mutex
    bool attemptOpened = false;                               // guarded by mutex
    bool attemptClosed = false;                               // guarded by mutex
    bool pendingResync = false;                               // guarded by mutex

    bool hasLiveSubscribersLocked() const noexcept {
        return std::ranges::any_of(subscribers, [](const auto& rec) {
            return !rec->lifetime.expired() && !rec->receiver.expired();
        });
    }

    void unsubscribe(std::uint64_t id) {
        std::shared_ptr<SubscriberRecord> removed;
        bool nowEmpty = false;
        {
            std::lock_guard lock(mutex);
            const auto it = std::ranges::find_if(subscribers, [id](const auto& rec) { return rec->id == id; });
            if (it != subscribers.end()) {
                removed = std::move(*it);
                subscribers.erase(it);
            }
            nowEmpty = !hasLiveSubscribersLocked();
        }
        // Destroy callback captures outside mutex.
        removed.reset();
        if (nowEmpty) {
            cv.notify_all();
        }
    }

    void deliver(ResourceChangeEvent event) {
        struct DeliveryItem {
            std::shared_ptr<Receiver> receiver;
            std::shared_ptr<SubscriberRecord> record;
        };
        std::vector<DeliveryItem> targets;
        std::vector<std::shared_ptr<SubscriberRecord>> expired;
        {
            std::lock_guard lock(mutex);
            if (stopping) return;
            for (auto it = subscribers.begin(); it != subscribers.end();) {
                auto& rec = *it;
                auto rx = rec->receiver.lock();
                if (!rx || rec->lifetime.expired()) {
                    expired.push_back(std::move(rec));
                    it = subscribers.erase(it);
                    continue;
                }
                if (rec->matches(event)) {
                    targets.push_back({std::move(rx), rec});
                }
                ++it;
            }
        }
        expired.clear();
        for (auto& target : targets) {
            auto record = std::move(target.record);
            auto lifetime = record->lifetime;
            target.receiver->post([record = std::move(record), lifetime = std::move(lifetime), event] {
                if (lifetime.expired()) return;
                record->callback(event);
            });
        }
    }

    void onAttemptOpen(std::uint64_t attemptId, const std::shared_ptr<WsSlot>& slot) {
        // Switch NodeTool server WebSocket session to JSON text mode.
        slot->sendTextWhenReady(R"({"command":"set_mode","data":{"mode":"text"}})");

        bool emitResync = false;
        {
            std::lock_guard lock(mutex);
            if (stopping || attemptId != currentAttemptId) return;
            attemptOpened = true;
            if (pendingResync) {
                pendingResync = false;
                emitResync = true;
            }
        }
        if (emitResync) {
            ResourceChangeEvent resync;
            resync.event = EventKind::Resync;
            deliver(std::move(resync));
        }
    }

    void onAttemptMessage(std::uint64_t attemptId,
                          const std::shared_ptr<WsSlot>& slot,
                          const net::WsMessage& msg) {
        {
            std::lock_guard lock(mutex);
            if (stopping || attemptId != currentAttemptId) return;
        }
        const auto parsed = decodeWsFrame(msg);
        if (!parsed) return;

        const std::string type = jsonString(*parsed, "type");
        if (type == "ping") {
            slot->sendTextWhenReady(R"({"type":"pong"})");
            return;
        }
        if (type == "resource_resync") {
            ResourceChangeEvent resync;
            resync.event = EventKind::Resync;
            deliver(std::move(resync));
            return;
        }
        if (type != "resource_change") {
            return;
        }

        const auto evKind = parseEventKind(jsonString(*parsed, "event"));
        if (!evKind) return;

        const std::string rawType = jsonString(*parsed, "resource_type");
        if (rawType.empty()) return;

        ResourceChangeEvent ev;
        ev.resourceType = toLowerAscii(rawType);
        ev.event = *evKind;

        if (const auto resIt = parsed->find("resource"); resIt != parsed->end() && resIt->is_object()) {
            ev.id = jsonString(*resIt, "id");
            ev.updatedAt = jsonString(*resIt, "updated_at");
            if (ev.updatedAt.empty()) {
                ev.updatedAt = jsonString(*resIt, "updatedAt");
            }
            if (resIt->contains("schema_version")) {
                ev.schemaVersion = jsonInt(*resIt, "schema_version", 0);
            } else if (resIt->contains("schemaVersion")) {
                ev.schemaVersion = jsonInt(*resIt, "schemaVersion", 0);
            }
        }
        if (parsed->contains("schema_version")) {
            ev.schemaVersion = jsonInt(*parsed, "schema_version", ev.schemaVersion);
        } else if (parsed->contains("schemaVersion")) {
            ev.schemaVersion = jsonInt(*parsed, "schemaVersion", ev.schemaVersion);
        }
        ev.writerInstance = jsonString(*parsed, "writer_instance");
        if (ev.writerInstance.empty()) {
            ev.writerInstance = jsonString(*parsed, "writerInstance");
        }
        if (const auto opsIt = parsed->find("ops");
            opsIt != parsed->end() && opsIt->is_array() && !opsIt->empty()) {
            ev.ops = copyJsonBytes(*opsIt);
        }

        deliver(std::move(ev));
    }

    void onAttemptClosed(std::uint64_t attemptId) {
        {
            std::lock_guard lock(mutex);
            if (attemptId != currentAttemptId) return;
            attemptClosed = true;
        }
        cv.notify_all();
    }

    void supervisorLoop() {
        setThreadRole(ThreadRole::HostLane);
        {
            std::lock_guard lock(mutex);
            supervisorThreadId = std::this_thread::get_id();
        }
        struct ExitGuard {
            explicit ExitGuard(std::shared_ptr<State> s) : owner(std::move(s)) {}
            std::shared_ptr<State> owner;
            ExitGuard(const ExitGuard&) = delete;
            ExitGuard& operator=(const ExitGuard&) = delete;
            ~ExitGuard() {
                {
                    std::lock_guard lock(owner->mutex);
                    owner->supervisorRunning = false;
                    owner->supervisorThreadId = {};
                }
                owner->supervisorDoneCv.notify_all();
            }
        };
        const ExitGuard exitGuard{shared_from_this()};

        if (!endpoint.has_value()) {
            return;
        }

        const auto initialBackoff = std::max(std::chrono::milliseconds(10), options.initialBackoff);
        const auto maxBackoff = std::max(initialBackoff, options.maxBackoff);
        auto currentBackoff = initialBackoff;

        for (;;) {
            {
                std::unique_lock lock(mutex);
                cv.wait(lock, [&] { return stopping || revoked || hasLiveSubscribersLocked(); });
                if (stopping || revoked) return;
            }

            // Resolve authorization outside mutex.
            std::string bearerToken;
            std::function<bool()> signedOutCheck;
            if (options.authorizer) {
                auto authResult = options.authorizer(stopSource.get_token());
                if (stopSource.stop_requested()) return;
                if (!authResult) {
                    if (authResult.error().code == Errc::SignedOut) {
                        std::lock_guard lock(mutex);
                        revoked = true;
                        return;
                    }
                    std::unique_lock lock(mutex);
                    if (cv.wait_for(lock, currentBackoff, [&] {
                            return stopping || revoked || !hasLiveSubscribersLocked();
                        })) {
                        if (stopping || revoked) return;
                        currentBackoff = initialBackoff;
                        continue;
                    }
                    currentBackoff = std::min(currentBackoff * 2, maxBackoff);
                    continue;
                }
                bearerToken = std::move(authResult.value().token);
                signedOutCheck = std::move(authResult.value().signedOut);
            } else {
                bearerToken = options.token;
            }

            if (signedOutCheck) {
                bool isOut = false;
                try {
                    isOut = signedOutCheck();
                } catch (...) {
                    isOut = false;
                }
                if (isOut) {
                    std::lock_guard lock(mutex);
                    revoked = true;
                    return;
                }
            }

            // Enforce HTTP-only-for-loopback when a bearer token is present.
            if (!bearerToken.empty() && !endpoint->allowAuth) {
                return;
            }

            std::uint64_t attemptId = 0;
            {
                std::lock_guard lock(mutex);
                if (stopping || revoked || !hasLiveSubscribersLocked()) {
                    if (stopping || revoked) return;
                    continue;
                }
                attemptId = ++currentAttemptId;
                attemptOpened = false;
                attemptClosed = false;
            }

            net::WsRequest req;
            req.url = endpoint->wsUrl;
            req.connectTimeout = options.connectTimeout;
            if (options.pingInterval.count() > 0) {
                req.pingInterval = options.pingInterval;
            }
            req.headers.push_back({"x-nodetool-client", "native-session/0.1.0"});
            if (!bearerToken.empty() && endpoint->allowAuth &&
                nodetool::net::originOf(req.url) == endpoint->wsOrigin) {
                req.headers.push_back({"Authorization", "Bearer " + bearerToken});
            }

            auto slot = std::make_shared<WsSlot>();
            std::weak_ptr<State> weakSelf = shared_from_this();

            net::WsHandlers handlers;
            handlers.onOpen = [weakSelf, attemptId, slot](const net::ResponseHead&) {
                if (auto live = weakSelf.lock()) {
                    live->onAttemptOpen(attemptId, slot);
                }
            };
            handlers.onMessage = [weakSelf, attemptId, slot](net::WsMessage msg) {
                if (auto live = weakSelf.lock()) {
                    live->onAttemptMessage(attemptId, slot, msg);
                }
            };
            handlers.onClose = [weakSelf, attemptId](std::uint16_t, std::string) {
                if (auto live = weakSelf.lock()) {
                    live->onAttemptClosed(attemptId);
                }
            };
            handlers.onError = [weakSelf, attemptId](Error) {
                if (auto live = weakSelf.lock()) {
                    live->onAttemptClosed(attemptId);
                }
            };

            net::WebSocket ws =
                options.client
                    ? options.client->connectWebSocket(std::move(req), std::move(handlers), stopSource.get_token())
                    : net::WebSocket::connect(std::move(req), std::move(handlers), stopSource.get_token());
            {
                std::lock_guard lock(slot->mutex);
                slot->ws = std::move(ws);
                slot->ready = true;
            }
            slot->cv.notify_all();

            // Wait until shutdown, disconnect/error, sign-out, or all subscribers drop.
            for (;;) {
                if (signedOutCheck) {
                    bool isOut = false;
                    try {
                        isOut = signedOutCheck();
                    } catch (...) {
                        isOut = false;
                    }
                    if (isOut) {
                        std::lock_guard lock(mutex);
                        revoked = true;
                        break;
                    }
                }
                std::unique_lock lock(mutex);
                auto donePred = [&] {
                    return stopping || revoked || attemptClosed || !hasLiveSubscribersLocked();
                };
                if (signedOutCheck) {
                    if (cv.wait_for(lock, std::chrono::milliseconds(50), donePred)) break;
                } else {
                    cv.wait(lock, donePred);
                    break;
                }
            }

            // Shut down the WebSocket outside all locks so any in-flight handler unwinds cleanly.
            net::WebSocket toClose;
            {
                std::lock_guard lock(slot->mutex);
                slot->closed = true;
                toClose = std::move(slot->ws);
            }
            slot->cv.notify_all();
            if (toClose) {
                (void)toClose.shutdown(Clock::now() + std::chrono::seconds(2));
            }

            bool shouldReconnect = false;
            bool openedThisAttempt = false;
            {
                std::lock_guard lock(mutex);
                if (stopping || revoked) return;
                openedThisAttempt = attemptOpened;
                if (hasLiveSubscribersLocked()) {
                    pendingResync = true;
                    shouldReconnect = true;
                } else {
                    // Clean idle close when all subscribers unsubscribed.
                    pendingResync = false;
                    currentBackoff = initialBackoff;
                }
            }

            if (!shouldReconnect) {
                continue;
            }
            if (openedThisAttempt) {
                currentBackoff = initialBackoff;
            }
            {
                std::unique_lock lock(mutex);
                if (cv.wait_for(lock, currentBackoff, [&] {
                        return stopping || revoked || !hasLiveSubscribersLocked();
                    })) {
                    if (stopping || revoked) return;
                    if (!hasLiveSubscribersLocked()) {
                        pendingResync = false;
                        currentBackoff = initialBackoff;
                    }
                    continue;
                }
            }
            currentBackoff = std::min(currentBackoff * 2, maxBackoff);
        }
    }
};

ResourceChangeFeed::ResourceChangeFeed(ChangeFeedOptions options)
    : m_state(std::make_shared<State>(std::move(options))) {}

ResourceChangeFeed::~ResourceChangeFeed() {
    (void)shutdown(Clock::now() + std::chrono::seconds(2));
    std::lock_guard lock(m_state->mutex);
    if (m_state->supervisor.joinable() &&
        m_state->supervisor.get_id() == std::this_thread::get_id()) {
        m_state->supervisor.detach();
    }
}

Subscription ResourceChangeFeed::subscribe(std::shared_ptr<Receiver> on,
                                           std::function<void(const ResourceChangeEvent&)> fn) {
    return subscribe({}, std::move(on), std::move(fn));
}

Subscription ResourceChangeFeed::subscribe(std::vector<std::string> resourceTypes,
                                           std::shared_ptr<Receiver> on,
                                           std::function<void(const ResourceChangeEvent&)> fn) {
    if (!on || !fn) return {};

    for (auto& type : resourceTypes) {
        type = toLowerAscii(type);
    }

    struct SubscriptionGuard {
        SubscriptionGuard(std::weak_ptr<State> f, std::uint64_t subId) noexcept
            : feed(std::move(f)), id(subId) {}
        SubscriptionGuard(const SubscriptionGuard&) = delete;
        SubscriptionGuard& operator=(const SubscriptionGuard&) = delete;
        SubscriptionGuard(SubscriptionGuard&&) = delete;
        SubscriptionGuard& operator=(SubscriptionGuard&&) = delete;
        ~SubscriptionGuard() {
            if (auto state = feed.lock()) {
                state->unsubscribe(id);
            }
        }
        std::weak_ptr<State> feed;
        std::uint64_t id = 0;
    };

    std::shared_ptr<void> lifetime;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping || m_state->revoked) return {};
        const std::uint64_t id = m_state->nextSubscriberId++;
        auto guard = std::make_shared<SubscriptionGuard>(m_state, id);
        auto record = std::make_shared<SubscriberRecord>();
        record->id = id;
        record->resourceTypes = std::move(resourceTypes);
        record->receiver = std::move(on);
        record->callback = std::move(fn);
        record->lifetime = guard;
        m_state->subscribers.push_back(std::move(record));
        lifetime = std::move(guard);

        // Start the supervisor thread lazily on first subscription.
        if (!m_state->supervisorRunning && !m_state->supervisor.joinable()) {
            m_state->supervisorRunning = true;
            m_state->supervisor = std::thread([state = m_state] { state->supervisorLoop(); });
        }
    }
    m_state->cv.notify_all();
    return Subscription(std::move(lifetime));
}

ShutdownStatus ResourceChangeFeed::shutdown(Clock::time_point deadline) {
    const auto selfId = std::this_thread::get_id();
    {
        std::vector<std::shared_ptr<SubscriberRecord>> dropped;
        bool onSupervisorThread = false;
        {
            std::lock_guard lock(m_state->mutex);
            onSupervisorThread = (m_state->supervisorThreadId == selfId) ||
                                 (m_state->supervisor.joinable() &&
                                  m_state->supervisor.get_id() == selfId);
            if (onSupervisorThread) {
                m_state->stopping = true;
                dropped.swap(m_state->subscribers);
            }
        }
        dropped.clear();
        if (onSupervisorThread) {
            m_state->stopSource.request_stop();
            m_state->cv.notify_all();
            return ShutdownStatus::Complete;
        }
    }

    std::unique_lock shutdownLock(m_shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    std::vector<std::shared_ptr<SubscriberRecord>> dropped;
    {
        std::lock_guard lock(m_state->mutex);
        m_state->stopping = true;
        dropped.swap(m_state->subscribers);
    }
    // Destroy subscriber callbacks outside mutex.
    dropped.clear();

    m_state->stopSource.request_stop();
    m_state->cv.notify_all();

    std::thread toJoin;
    bool supervisorEnded = true;
    {
        std::unique_lock lock(m_state->mutex);
        if (deadline == Clock::time_point::max()) {
            m_state->supervisorDoneCv.wait(lock, [&] { return !m_state->supervisorRunning; });
            supervisorEnded = true;
        } else {
            supervisorEnded =
                m_state->supervisorDoneCv.wait_until(lock, deadline, [&] { return !m_state->supervisorRunning; });
        }
        if (supervisorEnded && m_state->supervisor.joinable()) {
            toJoin = std::move(m_state->supervisor);
        } else if (!supervisorEnded && m_state->supervisor.joinable()) {
            // Supervisor exceeded deadline (e.g. blocked authorizer): detach while it retains State.
            m_state->supervisor.detach();
        }
    }
    if (toJoin.joinable()) {
        toJoin.join();
    }
    return supervisorEnded ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
}

} // namespace nodetool::session
