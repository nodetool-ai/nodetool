#include <nodetool/media/remote.h>
#include <nodetool/net/client.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <limits>
#include <mutex>
#include <optional>
#include <stop_token>
#include <thread>
#include <utility>
#include <vector>

namespace nodetool::media::remote {
namespace {

using Clock = std::chrono::steady_clock;

constexpr std::uint64_t kMaxMetadataBytes = std::uint64_t{8} * 1024U * 1024U;

bool equalsIgnoreCaseAscii(std::string_view a, std::string_view b) noexcept {
    if (a.size() != b.size()) return false;
    for (std::size_t i = 0; i < a.size(); ++i) {
        if (std::tolower(static_cast<unsigned char>(a[i])) !=
            std::tolower(static_cast<unsigned char>(b[i]))) {
            return false;
        }
    }
    return true;
}

Bytes copyBytes(std::span<const std::byte> data) {
    std::vector<std::byte> out(data.size());
    if (!data.empty()) std::memcpy(out.data(), data.data(), data.size());
    return Bytes(std::move(out));
}

Bytes copyStringBytes(std::string_view text) {
    return copyBytes(std::as_bytes(std::span(text.data(), text.size())));
}

// Thread-safe. Links two external stop tokens into one stop_source.
// source is declared before callbacks so callbacks deregister before source is destroyed.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b)
        : first(std::move(a), [this] { source.request_stop(); }),
          second(std::move(b), [this] { source.request_stop(); }) {}
    StopLink(const StopLink&) = delete;
    StopLink& operator=(const StopLink&) = delete;

    std::stop_source source;
    std::stop_callback<std::function<void()>> first;
    std::stop_callback<std::function<void()>> second;
};

class StreamBridge;

// Thread-safe shared session, shutdown, and watchdog state for NetTransport.
// mutex guards stopping, revoked, watcher lifecycle, signedOut, expired, and activeStreams.
struct TransportState {
    explicit TransportState(std::chrono::milliseconds timeout) : inactivityTimeout(timeout) {}

    const std::chrono::milliseconds inactivityTimeout;
    mutable std::mutex mutex;
    std::condition_variable cv;
    std::stop_source sessionStop;
    bool stopping = false;                                 // guarded by mutex
    bool revoked = false;                                  // guarded by mutex
    bool watcherRunning = false;                           // guarded by mutex
    std::thread::id watcherThreadId;                       // guarded by mutex
    std::function<bool()> signedOut;                       // guarded by mutex
    std::function<void()> expired;                         // guarded by mutex
    std::thread sessionWatcher;                            // guarded by mutex
    std::vector<std::weak_ptr<StreamBridge>> activeStreams; // guarded by mutex
    std::thread watchdog;                                  // guarded by mutex

    bool isStopping() const noexcept {
        std::lock_guard lock(mutex);
        return stopping;
    }

    bool isRevoked() const noexcept {
        std::lock_guard lock(mutex);
        return revoked;
    }

    // Marks the session revoked, cancels all active transfers, and invokes expired outside mutex.
    void triggerRevoked() {
        std::function<void()> onExpired;
        {
            std::lock_guard lock(mutex);
            if (revoked) return;
            revoked = true;
            signedOut = {};
            onExpired = std::exchange(expired, {});
        }
        sessionStop.request_stop();
        if (onExpired) onExpired();
    }
};

// Thread-safe bridge coordinating push-based nodetool::net::Client::stream callbacks
// (running on Client's worker thread) with asynchronous remote::Sink acknowledgements
// (running on remote_store's Work lane or inline on the Client worker thread).
// mutex guards all mutable transfer fields; user callbacks never run while holding mutex.
class StreamBridge final : public std::enable_shared_from_this<StreamBridge> {
public:
    StreamBridge(Sink sink,
                 std::function<bool(int, const std::map<std::string, std::string>&)> accept,
                 Reply reply,
                 std::shared_ptr<TransportState> state,
                 std::shared_ptr<StopLink> stopLink)
        : m_sink(std::move(sink)),
          m_accept(std::move(accept)),
          m_reply(std::move(reply)),
          m_state(std::move(state)),
          m_stopLink(std::move(stopLink)),
          m_lastActivity(Clock::time_point::min()) {}

    void handleStart() {
        std::lock_guard lock(m_mutex);
        m_activeStarted = true;
        m_lastActivity = Clock::now();
    }

    bool handleHeaders(const net::ResponseHead& head) {
        {
            std::lock_guard lock(m_mutex);
            m_activeStarted = true;
            m_lastActivity = Clock::now();
        }
        const bool okStatus = head.status >= 200 && head.status < 300;
        if (okStatus && m_accept) {
            if (!m_accept(head.status, head.lowerHeaders())) {
                return false;
            }
        }
        std::lock_guard lock(m_mutex);
        m_activeStarted = true;
        m_lastActivity = Clock::now();
        m_passToSink = okStatus && static_cast<bool>(m_sink);
        m_bufferBody = okStatus && !m_sink;
        return true;
    }

    net::SinkAction handleData(std::span<const std::byte> chunk, net::StreamControl control) {
        Bytes payload;
        {
            std::lock_guard lock(m_mutex);
            m_activeStarted = true;
            m_lastActivity = Clock::now();
            if (m_sinkError.has_value() || m_delivered) return net::SinkAction::Abort;
            if (!m_passToSink) {
                if (m_bufferBody) {
                    if (m_bufferedBody.size() + chunk.size() > kMaxMetadataBytes) {
                        m_sinkError = Error{Errc::Corrupt, "metadata response exceeds limit", {}};
                        return net::SinkAction::Abort;
                    }
                    m_bufferedBody.append(reinterpret_cast<const char*>(chunk.data()), chunk.size());
                }
                return net::SinkAction::Continue;
            }
            if (m_inFlight) {
                m_paused = true;
                m_control = control;
                return net::SinkAction::Pause;
            }
            m_inFlight = true;
            m_inOnData = true;
            m_control = control;
            payload = copyBytes(chunk);
        }

        // Invoke sink outside m_mutex. A synchronous ack re-enters handleAck cleanly.
        m_sink(std::move(payload), [self = shared_from_this()](Result<void> written) {
            self->handleAck(std::move(written));
        });

        std::lock_guard lock(m_mutex);
        m_inOnData = false;
        if (m_sinkError.has_value()) return net::SinkAction::Abort;
        return net::SinkAction::Continue;
    }

    void handleAck(Result<void> written) {
        net::StreamControl control;
        bool doResume = false;
        bool doAbort = false;
        Error abortError;
        std::optional<Delivery> delivery;
        {
            std::lock_guard lock(m_mutex);
            m_inFlight = false;
            m_lastActivity = Clock::now();
            if (!written) {
                if (!m_sinkError) m_sinkError = written.error();
                if (!m_inOnData && !m_finished) {
                    doAbort = true;
                    abortError = *m_sinkError;
                    control = m_control;
                }
            } else if (m_paused && !m_inOnData && !m_finished) {
                m_paused = false;
                doResume = true;
                control = m_control;
            }
            delivery = takeDeliveryLocked();
        }
        if (doAbort && control) {
            control.abort(std::move(abortError));
        } else if (doResume && control) {
            control.resume();
        }
        if (delivery) finishDelivery(std::move(*delivery));
    }

    void handleComplete(Result<net::ResponseHead> result) {
        std::optional<Delivery> delivery;
        std::shared_ptr<StopLink> droppedStop;
        {
            std::lock_guard lock(m_mutex);
            m_finished = true;
            droppedStop = std::move(m_stopLink);
            m_headResult.emplace(std::move(result));
            delivery = takeDeliveryLocked();
        }
        if (delivery) finishDelivery(std::move(*delivery));
    }

    // Called from the inactivity watchdog thread; never invokes user callbacks under mutex.
    // Returns true if the stream is still active and should remain tracked.
    bool checkTimeout(Clock::time_point now, std::chrono::milliseconds timeout) {
        net::StreamControl control;
        std::shared_ptr<StopLink> stopLink;
        Error timeoutError;
        bool doAbort = false;
        {
            std::lock_guard lock(m_mutex);
            if (m_finished || m_delivered || m_sinkError.has_value()) return false;
            if (!m_activeStarted || m_paused) return true;
            if (now - m_lastActivity < timeout) return true;
            timeoutError = Error{Errc::Timeout, "media stream timed out due to inactivity", {}, true};
            m_sinkError = timeoutError;
            control = m_control;
            stopLink = m_stopLink;
            doAbort = true;
        }
        if (doAbort) {
            if (control) control.abort(std::move(timeoutError));
            if (stopLink) stopLink->source.request_stop();
        }
        return false;
    }

private:
    struct Delivery {
        Reply reply;
        std::optional<Error> sinkError;
        std::optional<Result<net::ResponseHead>> headResult;
        std::string bufferedBody;
        bool revoked = false;
    };

    // Caller must hold m_mutex.
    std::optional<Delivery> takeDeliveryLocked() {
        if (m_delivered || !m_finished) return std::nullopt;
        if (m_inFlight && !m_state->isStopping()) return std::nullopt;
        m_delivered = true;
        Delivery out;
        out.reply = std::exchange(m_reply, {});
        out.sinkError = m_sinkError;
        out.headResult = std::move(m_headResult);
        out.bufferedBody = std::move(m_bufferedBody);
        out.revoked = m_state->isRevoked();
        return out;
    }

    static void finishDelivery(Delivery delivery) {
        if (!delivery.reply) return;
        if (delivery.sinkError) {
            delivery.reply(*delivery.sinkError);
            return;
        }
        if (!delivery.headResult || !*delivery.headResult) {
            Error err = delivery.headResult ? delivery.headResult->error() : detail::cancelled();
            if (err.code == Errc::Cancelled && delivery.revoked) {
                delivery.reply(Error{Errc::SignedOut, "account signed out", {}});
            } else {
                delivery.reply(std::move(err));
            }
            return;
        }
        const auto& head = delivery.headResult->value();
        Response response;
        response.status = head.status;
        response.headers = head.lowerHeaders();
        response.body = std::move(delivery.bufferedBody);
        response.framed = head.framed;
        delivery.reply(std::move(response));
    }

    Sink m_sink;
    std::function<bool(int, const std::map<std::string, std::string>&)> m_accept;
    Reply m_reply;
    // Shared with NetTransport so shutdown and revocation are visible across transfer lifetime.
    std::shared_ptr<TransportState> m_state;

    std::mutex m_mutex;
    std::shared_ptr<StopLink> m_stopLink;             // guarded by m_mutex
    Clock::time_point m_lastActivity;                 // guarded by m_mutex
    bool m_activeStarted = false;                     // guarded by m_mutex
    bool m_passToSink = false;                        // guarded by m_mutex
    bool m_bufferBody = false;                        // guarded by m_mutex
    bool m_inFlight = false;                          // guarded by m_mutex
    bool m_inOnData = false;                          // guarded by m_mutex
    bool m_paused = false;                            // guarded by m_mutex
    bool m_finished = false;                          // guarded by m_mutex
    bool m_delivered = false;                         // guarded by m_mutex
    net::StreamControl m_control;                     // guarded by m_mutex
    std::optional<Error> m_sinkError;                 // guarded by m_mutex
    std::optional<Result<net::ResponseHead>> m_headResult; // guarded by m_mutex
    std::string m_bufferedBody;                       // guarded by m_mutex
};

void watchdogLoop(const std::shared_ptr<TransportState>& state) {
    const auto interval = std::clamp(state->inactivityTimeout / 4,
                                     std::chrono::milliseconds(10),
                                     std::chrono::milliseconds(500));
    for (;;) {
        std::vector<std::shared_ptr<StreamBridge>> snapshot;
        {
            std::unique_lock lock(state->mutex);
            state->cv.wait_for(lock, interval, [&] { return state->stopping; });
            if (state->stopping) return;
            std::erase_if(state->activeStreams, [](const auto& weak) { return weak.expired(); });
            snapshot.reserve(state->activeStreams.size());
            for (const auto& weak : state->activeStreams) {
                if (auto live = weak.lock()) snapshot.push_back(std::move(live));
            }
        }
        const auto now = Clock::now();
        for (const auto& bridge : snapshot) {
            (void)bridge->checkTimeout(now, state->inactivityTimeout);
        }
    }
}

void watchSessionLoop(const std::shared_ptr<TransportState>& state) {
    {
        std::lock_guard lock(state->mutex);
        state->watcherThreadId = std::this_thread::get_id();
    }
    struct WatcherExit {
        explicit WatcherExit(std::shared_ptr<TransportState> s) : owner(std::move(s)) {}
        std::shared_ptr<TransportState> owner;
        WatcherExit(const WatcherExit&) = delete;
        WatcherExit& operator=(const WatcherExit&) = delete;
        WatcherExit(WatcherExit&&) = delete;
        WatcherExit& operator=(WatcherExit&&) = delete;
        ~WatcherExit() {
            {
                std::lock_guard lock(owner->mutex);
                owner->watcherRunning = false;
                owner->watcherThreadId = {};
            }
            owner->cv.notify_all();
        }
    } onExit{state};
    for (;;) {
        std::function<bool()> check;
        {
            std::unique_lock lock(state->mutex);
            if (state->stopping || state->revoked) return;
            check = state->signedOut;
        }
        if (check && check()) {
            state->triggerRevoked();
            return;
        }
        std::unique_lock lock(state->mutex);
        if (state->cv.wait_for(lock, std::chrono::milliseconds(5), [&] {
                return state->stopping || state->revoked;
            })) {
            return;
        }
    }
}

// Thread-safe Transport backed by nodetool::net::Client (libcurl curl_multi).
// Owns its Client, optional session watcher, and optional inactivity watchdog;
// shutdownMutex serializes shutdown.
class NetTransport final : public Transport {
public:
    NetTransport(unsigned connections, std::chrono::milliseconds inactivityTimeout)
        : m_state(std::make_shared<TransportState>(inactivityTimeout)),
          m_client(makeClientOptions(connections)) {}

    NetTransport(const NetTransport&) = delete;
    NetTransport& operator=(const NetTransport&) = delete;

    ~NetTransport() override {
        (void)shutdown(Clock::now() + std::chrono::seconds(2));
        // If destruction runs on the watcher thread itself, no external owner remains to join it.
        std::lock_guard lock(m_state->mutex);
        if (m_state->sessionWatcher.joinable() && m_state->sessionWatcher.get_id() == std::this_thread::get_id()) {
            m_state->sessionWatcher.detach();
        }
    }

    void send(Request request, Sink sink, Reply reply, std::stop_token stop) override {
        bool isStopping = false;
        bool isRevoked = false;
        std::function<bool()> signedOutCheck;
        {
            std::lock_guard lock(m_state->mutex);
            isStopping = m_state->stopping;
            isRevoked = m_state->revoked;
            signedOutCheck = m_state->signedOut;
        }
        if (isStopping) {
            reply(detail::cancelled());
            return;
        }
        if (isRevoked) {
            reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (signedOutCheck && signedOutCheck()) {
            m_state->triggerRevoked();
            reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }

        const bool useStream = static_cast<bool>(sink) || static_cast<bool>(request.accept);
        net::Request netReq;
        netReq.method = request.post ? "POST" : (request.head ? "HEAD" : "GET");
        netReq.url = std::move(request.url);
        netReq.priority = request.priority;
        netReq.maxRedirects = 0;  // remote_store handles redirects to re-check origin auth.
        netReq.connectTimeout = std::chrono::milliseconds(15000);
        netReq.timeout = useStream ? std::chrono::milliseconds(0) : std::chrono::milliseconds(30000);
        netReq.maxResponseBytes = sink ? std::numeric_limits<std::uint64_t>::max() : kMaxMetadataBytes;

        bool hasContentType = false;
        netReq.headers.reserve(request.headers.size() + 1);
        for (auto& [key, value] : request.headers) {
            if (equalsIgnoreCaseAscii(key, "content-type")) hasContentType = true;
            netReq.headers.push_back({key, std::move(value)});
        }
        if (request.post) {
            if (!hasContentType) netReq.headers.push_back({"Content-Type", "application/json"});
            netReq.body = copyStringBytes(request.body);
        }

        // Combined stop token links caller cancellation and session revocation.
        auto link = std::make_shared<StopLink>(std::move(stop), m_state->sessionStop.get_token());
        auto transferStop = link->source.get_token();

        if (!useStream) {
            auto op = m_client.send(std::move(netReq), transferStop);
            (void)std::move(op).forward(
                [reply = std::move(reply), state = m_state, link](Result<net::Response> result) mutable {
                    link.reset();
                    if (!result) {
                        if (result.error().code == Errc::Cancelled && state->isRevoked()) {
                            reply(Error{Errc::SignedOut, "account signed out", {}});
                        } else {
                            reply(result.error());
                        }
                        return;
                    }
                    const auto& src = result.value();
                    Response out;
                    out.status = src.head.status;
                    out.headers = src.head.lowerHeaders();
                    out.framed = src.head.framed;
                    const auto view = src.body.view();
                    if (!view.empty()) {
                        out.body.assign(reinterpret_cast<const char*>(view.data()), view.size());
                    }
                    reply(std::move(out));
                });
            return;
        }

        auto bridge = std::make_shared<StreamBridge>(
            std::move(sink), std::move(request.accept), std::move(reply), m_state, link);
        if (m_state->inactivityTimeout.count() > 0) {
            std::lock_guard lock(m_state->mutex);
            if (!m_state->stopping) {
                m_state->activeStreams.push_back(bridge);
                if (!m_state->watchdog.joinable()) {
                    m_state->watchdog = std::thread([state = m_state] { watchdogLoop(state); });
                }
            }
        }
        net::StreamHandlers handlers;
        handlers.onStart = [bridge] {
            bridge->handleStart();
        };
        handlers.onHeaders = [bridge](const net::ResponseHead& head) {
            return bridge->handleHeaders(head);
        };
        handlers.onData = [bridge](std::span<const std::byte> chunk, net::StreamControl control) {
            return bridge->handleData(chunk, control);
        };
        auto op = m_client.stream(std::move(netReq), std::move(handlers), transferStop);
        (void)std::move(op).forward([bridge, link](Result<net::ResponseHead> result) mutable {
            link.reset();
            bridge->handleComplete(std::move(result));
        });
    }

    void watchSession(std::function<bool()> signedOut, std::function<void()> expired) override {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping || m_state->revoked) return;
        m_state->signedOut = std::move(signedOut);
        m_state->expired = std::move(expired);
        if (m_state->signedOut && !m_state->watcherRunning && !m_state->sessionWatcher.joinable()) {
            m_state->watcherRunning = true;
            m_state->sessionWatcher = std::thread([state = m_state] { watchSessionLoop(state); });
        }
    }

    ShutdownStatus shutdown(Clock::time_point deadline) override {
        const auto selfId = std::this_thread::get_id();
        {
            std::function<bool()> droppedSignedOut;
            std::function<void()> droppedExpired;
            std::thread toJoinWatchdog;
            bool onWatcherThread = false;
            {
                std::lock_guard lock(m_state->mutex);
                onWatcherThread = (m_state->watcherThreadId == selfId) ||
                                  (m_state->sessionWatcher.joinable() && m_state->sessionWatcher.get_id() == selfId);
                if (onWatcherThread) {
                    m_state->stopping = true;
                    droppedSignedOut = std::exchange(m_state->signedOut, {});
                    droppedExpired = std::exchange(m_state->expired, {});
                    m_state->activeStreams.clear();
                    // Leave sessionWatcher joinable so the external owner's shutdown() or ~NetTransport() joins it.
                    toJoinWatchdog = std::move(m_state->watchdog);
                }
            }
            if (onWatcherThread) {
                m_state->cv.notify_all();
                if (toJoinWatchdog.joinable()) toJoinWatchdog.join();
                return m_client.shutdown(deadline);
            }
        }

        std::unique_lock shutdownLock(m_shutdownMutex, std::defer_lock);
        if (deadline == Clock::time_point::max()) {
            shutdownLock.lock();
        } else if (!shutdownLock.try_lock_until(deadline)) {
            return ShutdownStatus::TimedOut;
        }

        std::function<bool()> droppedSignedOut;
        std::function<void()> droppedExpired;
        std::thread toJoinWatcher;
        std::thread toJoinWatchdog;
        bool watcherEnded = true;
        {
            std::unique_lock lock(m_state->mutex);
            m_state->stopping = true;
            droppedSignedOut = std::exchange(m_state->signedOut, {});
            droppedExpired = std::exchange(m_state->expired, {});
            m_state->activeStreams.clear();
            toJoinWatchdog = std::move(m_state->watchdog);
            m_state->cv.notify_all();
            if (deadline == Clock::time_point::max()) {
                m_state->cv.wait(lock, [&] { return !m_state->watcherRunning; });
                watcherEnded = true;
            } else {
                watcherEnded = m_state->cv.wait_until(lock, deadline, [&] { return !m_state->watcherRunning; });
            }
            if (watcherEnded && m_state->sessionWatcher.joinable()) {
                toJoinWatcher = std::move(m_state->sessionWatcher);
            } else if (!watcherEnded && m_state->sessionWatcher.joinable()) {
                // Slow signedOut callback exceeded deadline: detach while watchSessionLoop retains TransportState.
                m_state->sessionWatcher.detach();
            }
        }
        if (toJoinWatchdog.joinable()) toJoinWatchdog.join();
        if (toJoinWatcher.joinable()) toJoinWatcher.join();
        const auto clientStatus = m_client.shutdown(deadline);
        return watcherEnded && clientStatus == ShutdownStatus::Complete ? ShutdownStatus::Complete
                                                                        : ShutdownStatus::TimedOut;
    }

private:
    static net::ClientOptions makeClientOptions(unsigned connections) {
        net::ClientOptions opts;
        opts.maxConcurrent = std::max(1U, connections);
        opts.maxQueued = 1024;
        opts.maxBackgroundQueued = 256;
        opts.defaultConnectTimeout = std::chrono::milliseconds(15000);
        opts.defaultTimeout = std::chrono::milliseconds(0);
        opts.useSystemProxy = true;  // Loopback is always direct in nodetool_net.
        return opts;
    }

    // Shared between facade, active stream bridges, watchdog, and session watcher thread.
    std::shared_ptr<TransportState> m_state;
    net::Client m_client;
    std::timed_mutex m_shutdownMutex;
};

} // namespace

std::unique_ptr<Transport> makeNetTransport(unsigned connections, std::chrono::milliseconds streamInactivityTimeout) {
    return std::make_unique<NetTransport>(connections, streamInactivityTimeout);
}

} // namespace nodetool::media::remote
