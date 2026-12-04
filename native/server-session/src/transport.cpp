#include <nodetool/session/transport.h>

#include "egress_util.h"

#include <nodetool/core/detail/thread_role.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <limits>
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

constexpr std::uint64_t kMaxBufferedBytes = std::uint64_t{64} << 20U;
constexpr std::chrono::milliseconds kRequestTimeout{30000};
constexpr std::chrono::milliseconds kSessionPollInterval{5};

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

// Copyable stop-callback functor (no raw pointers).
struct ForwardStop {
    std::stop_source target;
    void operator()() const noexcept {
        auto keepAlive = target;
        keepAlive.request_stop();
    }
};

// Thread-safe. Links two external stop tokens into one stop_source.
// source is declared before callbacks so callbacks deregister before source is destroyed.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b)
        : first(std::move(a), ForwardStop{source}), second(std::move(b), ForwardStop{source}) {}
    ~StopLink() = default;
    StopLink(const StopLink&) = delete;
    StopLink& operator=(const StopLink&) = delete;

    std::stop_source source;
    std::stop_callback<ForwardStop> first;
    std::stop_callback<ForwardStop> second;
};

class StreamBridge;

// Thread-safe shared session, shutdown, active-transfer, and watchdog state for NetTransport.
// mutex guards stopping, watcher/watchdog lifecycle, signedOut, expired, activeStreams,
// activeTransfers, activeTransferStops, and activeCallbackThreads.
// revoked is atomic for lock-free read on transfer completion.
struct TransportState {
    explicit TransportState(std::chrono::milliseconds timeout) : inactivityTimeout(timeout) {}

    const std::chrono::milliseconds inactivityTimeout;
    std::stop_source sessionStop;
    std::atomic<bool> revoked{false};

    mutable std::mutex mutex;
    std::condition_variable cv;
    bool stopping = false;                                    // guarded by mutex
    bool watcherRunning = false;                              // guarded by mutex
    std::thread::id watcherThreadId;                          // guarded by mutex
    std::thread::id watchdogThreadId;                         // guarded by mutex
    std::vector<std::thread::id> activeCallbackThreads;       // guarded by mutex
    std::size_t activeTransfers = 0;                          // guarded by mutex
    std::vector<std::weak_ptr<StopLink>> activeTransferStops; // guarded by mutex
    std::function<bool()> signedOut;                          // guarded by mutex
    std::function<void()> expired;                            // guarded by mutex
    std::thread sessionWatcher;                               // guarded by mutex
    std::vector<std::weak_ptr<StreamBridge>> activeStreams;   // guarded by mutex
    std::thread watchdog;                                     // guarded by mutex

    bool isStopping() const noexcept {
        std::lock_guard lock(mutex);
        return stopping;
    }

    bool isRevoked() const noexcept { return revoked.load(std::memory_order_acquire); }

    bool isOwnedThread(std::thread::id id) const noexcept {
        std::lock_guard lock(mutex);
        if (watcherThreadId == id || watchdogThreadId == id) return true;
        if (sessionWatcher.joinable() && sessionWatcher.get_id() == id) return true;
        if (watchdog.joinable() && watchdog.get_id() == id) return true;
        return std::ranges::find(activeCallbackThreads, id) != activeCallbackThreads.end();
    }

    void pushCallbackThread(std::thread::id id) {
        std::lock_guard lock(mutex);
        activeCallbackThreads.push_back(id);
    }

    void popCallbackThread(std::thread::id id) {
        std::lock_guard lock(mutex);
        const auto it = std::ranges::find(activeCallbackThreads, id);
        if (it != activeCallbackThreads.end()) {
            activeCallbackThreads.erase(it);
        }
    }

    // Signals stopping and cancels all active transfer stop links without joining threads.
    void signalStop() {
        std::function<bool()> droppedSignedOut;
        std::function<void()> droppedExpired;
        std::vector<std::shared_ptr<StopLink>> stopsToCancel;
        {
            std::lock_guard lock(mutex);
            stopping = true;
            droppedSignedOut = std::exchange(signedOut, {});
            droppedExpired = std::exchange(expired, {});
            activeStreams.clear();
            stopsToCancel.reserve(activeTransferStops.size());
            for (const auto& weak : activeTransferStops) {
                if (auto live = weak.lock()) {
                    stopsToCancel.push_back(std::move(live));
                }
            }
            activeTransferStops.clear();
        }
        droppedSignedOut = {};
        droppedExpired = {};
        sessionStop.request_stop();
        for (const auto& link : stopsToCancel) {
            link->source.request_stop();
        }
        cv.notify_all();
    }

    // Marks the session revoked, cancels all active transfers, and invokes expired outside mutex.
    void triggerRevoked() {
        std::function<void()> onExpired;
        std::function<bool()> droppedSignedOut;
        std::vector<std::shared_ptr<StopLink>> stopsToCancel;
        {
            std::lock_guard lock(mutex);
            if (!revoked.exchange(true, std::memory_order_acq_rel)) {
                droppedSignedOut = std::exchange(signedOut, {});
                onExpired = std::exchange(expired, {});
                stopsToCancel.reserve(activeTransferStops.size());
                for (const auto& weak : activeTransferStops) {
                    if (auto live = weak.lock()) {
                        stopsToCancel.push_back(std::move(live));
                    }
                }
            }
        }
        droppedSignedOut = {};
        sessionStop.request_stop();
        for (const auto& link : stopsToCancel) {
            link->source.request_stop();
        }
        cv.notify_all();
        if (onExpired) {
            const auto selfId = std::this_thread::get_id();
            pushCallbackThread(selfId);
            try {
                onExpired();
            } catch (const std::exception& error) {
                std::fprintf(stderr, "nodetool::session: expired callback threw: %s\n", error.what());
            } catch (...) {
                std::fprintf(stderr, "nodetool::session: expired callback threw an unknown exception\n");
            }
            popCallbackThread(selfId);
        }
    }

    // Fail-closed: if signedOut throws, treat as signed out and trigger revocation.
    bool checkRevoked() {
        if (isRevoked()) return true;
        std::function<bool()> check;
        {
            std::lock_guard lock(mutex);
            check = signedOut;
        }
        bool isSignedOut = false;
        if (check) {
            const auto selfId = std::this_thread::get_id();
            pushCallbackThread(selfId);
            try {
                isSignedOut = check();
            } catch (...) {
                isSignedOut = true;
            }
            popCallbackThread(selfId);
        }
        if (isSignedOut) {
            triggerRevoked();
            return true;
        }
        return false;
    }
};

// RAII scope guard registering the current thread as an active transport callback thread.
struct CallbackThreadGuard {
    std::shared_ptr<TransportState> state;
    std::thread::id id;
    explicit CallbackThreadGuard(std::shared_ptr<TransportState> s)
        : state(std::move(s)), id(std::this_thread::get_id()) {
        if (state) state->pushCallbackThread(id);
    }
    ~CallbackThreadGuard() {
        if (state) state->popCallbackThread(id);
    }
    CallbackThreadGuard(const CallbackThreadGuard&) = delete;
    CallbackThreadGuard& operator=(const CallbackThreadGuard&) = delete;
};

// RAII active-transfer counter guard; ensures activeTransfers decrements on every terminal path.
struct TransferGuard {
    std::shared_ptr<TransportState> state;
    explicit TransferGuard(std::shared_ptr<TransportState> s) noexcept : state(std::move(s)) {}
    ~TransferGuard() {
        if (!state) return;
        bool notify = false;
        {
            std::lock_guard lock(state->mutex);
            if (state->activeTransfers > 0) {
                --state->activeTransfers;
                notify = (state->activeTransfers == 0);
            }
        }
        if (notify) {
            state->cv.notify_all();
        }
    }
    TransferGuard(const TransferGuard&) = delete;
    TransferGuard& operator=(const TransferGuard&) = delete;
};

// Thread-safe bridge coordinating push-based nodetool::net::Client::stream callbacks
// (running on Client's worker thread) with asynchronous Sink acknowledgements.
// m_mutex guards all mutable transfer fields; user callbacks never run while holding m_mutex.
class StreamBridge final : public std::enable_shared_from_this<StreamBridge> {
public:
    StreamBridge(Sink sink,
                 std::function<bool(int, const std::map<std::string, std::string>&)> accept,
                 Reply reply,
                 std::shared_ptr<TransportState> state,
                 std::shared_ptr<StopLink> stopLink,
                 std::shared_ptr<TransferGuard> transferGuard,
                 std::uint64_t maxBufferedBytes)
        : m_sink(std::move(sink)),
          m_accept(std::move(accept)),
          m_reply(std::move(reply)),
          m_state(std::move(state)),
          m_maxBufferedBytes(maxBufferedBytes),
          m_stopLink(std::move(stopLink)),
          m_transferGuard(std::move(transferGuard)),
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
            const CallbackThreadGuard cbGuard(m_state);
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
                    if (chunk.size() > m_maxBufferedBytes ||
                        m_bufferedBody.size() > m_maxBufferedBytes - chunk.size()) {
                        m_sinkError = Error{Errc::Corrupt, "response exceeds size limit", {}};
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

        // A4R3-9: Shared RAII ack state settles m_inFlight exactly once on ack invocation,
        // sink exception, OR closure destruction/abandonment so terminal delivery and
        // TransferGuard release can never be permanently wedged.
        struct ChunkAckState {
            std::shared_ptr<StreamBridge> bridge;
            std::atomic<bool> settled{false};

            explicit ChunkAckState(std::shared_ptr<StreamBridge> b) noexcept : bridge(std::move(b)) {}
            ~ChunkAckState() {
                if (settled.load(std::memory_order_acquire)) return;
                try {
                    settle(Error{Errc::Internal, "stream sink abandoned chunk acknowledgement", {}});
                } catch (...) {
                    std::fprintf(stderr, "nodetool::session: failed to construct abandoned ack error\n");
                }
            }
            ChunkAckState(const ChunkAckState&) = delete;
            ChunkAckState& operator=(const ChunkAckState&) = delete;
            ChunkAckState(ChunkAckState&&) = delete;
            ChunkAckState& operator=(ChunkAckState&&) = delete;

            void settle(Result<void> written) noexcept {
                if (settled.exchange(true, std::memory_order_acq_rel)) return;
                if (!bridge) return;
                try {
                    bridge->handleAck(std::move(written));
                } catch (const std::exception& error) {
                    std::fprintf(stderr, "nodetool::session: stream ack handler threw: %s\n", error.what());
                } catch (...) {
                    std::fprintf(stderr, "nodetool::session: stream ack handler threw an unknown exception\n");
                }
            }
        };

        // Invoke sink outside m_mutex. A synchronous ack re-enters handleAck cleanly.
        auto ackState = std::make_shared<ChunkAckState>(shared_from_this());
        {
            const CallbackThreadGuard cbGuard(m_state);
            try {
                m_sink(std::move(payload), [ack = ackState](Result<void> written) {
                    ack->settle(std::move(written));
                });
            } catch (const std::exception& ex) {
                Error err{Errc::Internal, std::string("stream sink threw: ") + ex.what(), {}};
                {
                    std::lock_guard lock(m_mutex);
                    if (!m_sinkError) m_sinkError = err;
                }
                ackState->settle(std::move(err));
            } catch (...) {
                Error err{Errc::Internal, "stream sink threw an unknown exception", {}};
                {
                    std::lock_guard lock(m_mutex);
                    if (!m_sinkError) m_sinkError = err;
                }
                ackState->settle(std::move(err));
            }
        }
        // Release local reference while m_inOnData == true so synchronous abandonment settles immediately.
        ackState.reset();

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
        if (delivery) finishDelivery(m_state, std::move(*delivery));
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
        droppedStop.reset();
        if (delivery) finishDelivery(m_state, std::move(*delivery));
    }

    // Called from the inactivity watchdog thread; never invokes user callbacks under mutex.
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
        std::shared_ptr<TransferGuard> transferGuard;
    };

    // Caller must hold m_mutex.
    // A4R2-6: Hold TransferGuard and delay terminal delivery until any in-flight Sink
    // acknowledgement completes (or the ack callback is destroyed), even while stopping.
    std::optional<Delivery> takeDeliveryLocked() {
        if (m_delivered || !m_finished || m_inFlight) return std::nullopt;
        m_delivered = true;
        Delivery out;
        out.reply = std::exchange(m_reply, {});
        out.sinkError = m_sinkError;
        out.headResult = std::move(m_headResult);
        out.bufferedBody = std::move(m_bufferedBody);
        out.revoked = m_state->isRevoked();
        out.transferGuard = std::move(m_transferGuard);
        return out;
    }

    static void finishDelivery(const std::shared_ptr<TransportState>& state, Delivery delivery) {
        if (!delivery.reply) return;
        const CallbackThreadGuard cbGuard(state);
        auto invokeReply = [&](Result<Response> res) noexcept {
            try {
                delivery.reply(std::move(res));
            } catch (const std::exception& error) {
                std::fprintf(stderr, "nodetool::session: transport reply callback threw: %s\n", error.what());
            } catch (...) {
                std::fprintf(stderr, "nodetool::session: transport reply callback threw an unknown exception\n");
            }
        };
        const bool isRevoked = delivery.revoked || state->checkRevoked();
        if (isRevoked) {
            invokeReply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (delivery.sinkError) {
            invokeReply(*delivery.sinkError);
            return;
        }
        if (!delivery.headResult || !*delivery.headResult) {
            Error err = delivery.headResult ? delivery.headResult->error() : nodetool::detail::cancelled();
            invokeReply(std::move(err));
            return;
        }
        const auto& head = delivery.headResult->value();
        Response response;
        response.status = head.status;
        response.headers = head.lowerHeaders();
        response.body = std::move(delivery.bufferedBody);
        response.framed = head.framed;
        invokeReply(std::move(response));
    }

    Sink m_sink;
    std::function<bool(int, const std::map<std::string, std::string>&)> m_accept;
    Reply m_reply;
    // Shared with NetTransport so shutdown and revocation are visible across transfer lifetime.
    std::shared_ptr<TransportState> m_state;
    const std::uint64_t m_maxBufferedBytes;

    std::mutex m_mutex;
    std::shared_ptr<StopLink> m_stopLink;                  // guarded by m_mutex
    std::shared_ptr<TransferGuard> m_transferGuard;        // guarded by m_mutex
    Clock::time_point m_lastActivity;                      // guarded by m_mutex
    bool m_activeStarted = false;                          // guarded by m_mutex
    bool m_passToSink = false;                             // guarded by m_mutex
    bool m_bufferBody = false;                             // guarded by m_mutex
    bool m_inFlight = false;                               // guarded by m_mutex
    bool m_inOnData = false;                               // guarded by m_mutex
    bool m_paused = false;                                 // guarded by m_mutex
    bool m_finished = false;                               // guarded by m_mutex
    bool m_delivered = false;                              // guarded by m_mutex
    net::StreamControl m_control;                          // guarded by m_mutex
    std::optional<Error> m_sinkError;                      // guarded by m_mutex
    std::optional<Result<net::ResponseHead>> m_headResult; // guarded by m_mutex
    std::string m_bufferedBody;                            // guarded by m_mutex
};

void watchdogLoop(const std::shared_ptr<TransportState>& state) {
    setThreadRole(ThreadRole::HostLane);
    {
        std::lock_guard lock(state->mutex);
        state->watchdogThreadId = std::this_thread::get_id();
    }
    struct WatchdogExit {
        explicit WatchdogExit(std::shared_ptr<TransportState> s) : owner(std::move(s)) {}
        std::shared_ptr<TransportState> owner;
        WatchdogExit(const WatchdogExit&) = delete;
        WatchdogExit& operator=(const WatchdogExit&) = delete;
        ~WatchdogExit() {
            std::lock_guard lock(owner->mutex);
            owner->watchdogThreadId = {};
        }
    };
    const WatchdogExit onExit{state};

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
    setThreadRole(ThreadRole::HostLane);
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
    };
    const WatcherExit onExit{state};

    for (;;) {
        std::function<bool()> check;
        {
            std::unique_lock lock(state->mutex);
            if (state->stopping || state->isRevoked()) return;
            check = state->signedOut;
        }
        bool isSignedOut = false;
        if (check) {
            try {
                isSignedOut = check();
            } catch (...) {
                // Fail closed: exception in signedOut() revokes the session immediately.
                isSignedOut = true;
            }
        }
        if (isSignedOut) {
            state->triggerRevoked();
            return;
        }
        std::unique_lock lock(state->mutex);
        if (state->cv.wait_for(lock, kSessionPollInterval, [&] {
                return state->stopping || state->isRevoked();
            })) {
            return;
        }
    }
}

net::ClientOptions makeClientOptions(unsigned connections) {
    net::ClientOptions opts;
    opts.maxConcurrent = std::max(1U, connections);
    opts.maxQueued = 1024;
    opts.maxBackgroundQueued = 256;
    opts.defaultConnectTimeout = std::chrono::milliseconds(15000);
    opts.defaultTimeout = std::chrono::milliseconds(0);
    opts.useSystemProxy = true; // Loopback is always direct in nodetool_net.
    return opts;
}

// Thread-safe Transport backed by nodetool::net::Client (libcurl curl_multi).
// Owns or shares its Client, optional session watcher, and optional inactivity watchdog;
// m_shutdownMutex serializes shutdown().
class NetTransport final : public Transport {
public:
    using Transport::send;

    NetTransport(std::shared_ptr<net::Client> client,
                 bool ownsClientShutdown,
                 std::chrono::milliseconds inactivityTimeout,
                 std::shared_ptr<const net::EgressPolicy> defaultEgress = {})
        : m_state(std::make_shared<TransportState>(inactivityTimeout)),
          m_client(std::move(client)),
          m_defaultEgress(std::move(defaultEgress)),
          m_ownsClientShutdown(ownsClientShutdown) {}

    NetTransport(const NetTransport&) = delete;
    NetTransport& operator=(const NetTransport&) = delete;

    ~NetTransport() override {
        try {
            (void)shutdown(Clock::now() + std::chrono::seconds(2));
            // A4R3-12: Directly detach any remaining joinable background threads on owned-thread
            // teardown. Both watchSessionLoop and watchdogLoop retain shared_ptr<TransportState>
            // by value, so detach() cannot throw, never leaks/UAFs, and never risks std::terminate.
            std::lock_guard lock(m_state->mutex);
            if (m_state->sessionWatcher.joinable()) {
                m_state->sessionWatcher.detach();
            }
            if (m_state->watchdog.joinable()) {
                m_state->watchdog.detach();
            }
        } catch (const std::exception& error) {
            std::fprintf(stderr, "nodetool::session: ~NetTransport shutdown threw: %s\n", error.what());
        } catch (...) {
            std::fprintf(stderr, "nodetool::session: ~NetTransport shutdown threw an unknown exception\n");
        }
    }

    void requestStop() override { m_state->signalStop(); }

    bool isOwnedThread(std::thread::id id) const noexcept override { return m_state->isOwnedThread(id); }

    void send(Request request, Sink sink, Reply reply, std::stop_token stop) override {
        // A4R3-5: Snapshot all facade shared pointers into locals BEFORE calling checkRevoked() /
        // signedOut(), because signedOut() may synchronously destroy this NetTransport while
        // returning false. Use ONLY these locals through admission.
        auto state = m_state;
        auto client = m_client;
        auto defaultEgress = m_defaultEgress;

        if (state->isStopping()) {
            reply(nodetool::detail::cancelled());
            return;
        }
        if (state->checkRevoked()) {
            reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (stop.stop_requested()) {
            reply(nodetool::detail::cancelled());
            return;
        }

        const bool useStream = static_cast<bool>(sink) || static_cast<bool>(request.accept);
        const std::uint64_t maxBufferedBytes =
            request.maxResponseBytes > 0 ? static_cast<std::uint64_t>(request.maxResponseBytes) : kMaxBufferedBytes;

        const std::string reqOrigin = net::originOf(request.url);
        const bool plaintextCred =
            reqOrigin.starts_with("http://") &&
            (detail::hasCredentialHeaders(request.headers) || detail::policyHasCredentials(request.egress));

        net::Request netReq;
        netReq.method = request.post ? "POST" : (request.head ? "HEAD" : "GET");
        netReq.url = std::move(request.url);
        netReq.priority = request.priority;
        netReq.maxRedirects = 0; // Callers handle redirects to enforce origin auth policy.
        netReq.connectTimeout = std::chrono::milliseconds(15000);
        netReq.timeout = useStream ? std::chrono::milliseconds(0) : kRequestTimeout;
        netReq.maxResponseBytes = sink ? std::numeric_limits<std::uint64_t>::max() : maxBufferedBytes;

        bool hasContentType = false;
        netReq.headers.reserve(request.headers.size() + 1);
        for (auto& [key, value] : request.headers) {
            if (equalsIgnoreCaseAscii(key, "content-type")) hasContentType = true;
            netReq.headers.push_back({key, std::move(value)});
        }
        if (request.post) {
            if (!hasContentType) netReq.headers.push_back({"Content-Type", "application/json"});
            if (!request.body.empty()) netReq.body = copyStringBytes(request.body);
        }

        // A4R3-1: Intersect mandatory egress (session default / plaintext-credential loopbackOnly)
        // with any caller-supplied EgressPolicy so a caller policy can only further restrict.
        std::shared_ptr<const net::EgressPolicy> mandatory;
        if (defaultEgress && plaintextCred) {
            mandatory = detail::intersectEgress(net::EgressPolicy::loopbackOnly(), defaultEgress, netReq.url);
        } else if (defaultEgress) {
            mandatory = defaultEgress;
        } else if (plaintextCred) {
            mandatory = net::EgressPolicy::loopbackOnly();
        }
        netReq.egress = detail::applyComposedEgress(std::move(mandatory), request.egress, netReq.url,
                                                    netReq.headers, /*applyCallerHeaders=*/true);

        // Combined stop token links caller cancellation and session revocation/shutdown.
        auto link = std::make_shared<StopLink>(std::move(stop), state->sessionStop.get_token());
        auto transferStop = link->source.get_token();

        // Atomically admit transfer and register its StopLink before touching net::Client.
        // Rechecks state->stopping under state->mutex in case signedOut() destroyed NetTransport.
        std::shared_ptr<TransferGuard> transferGuard;
        {
            std::lock_guard lock(state->mutex);
            if (!state->stopping && !state->isRevoked()) {
                ++state->activeTransfers;
                std::erase_if(state->activeTransferStops, [](const auto& w) { return w.expired(); });
                state->activeTransferStops.push_back(link);
                transferGuard = std::make_shared<TransferGuard>(state);
            }
        }
        if (!transferGuard) {
            if (state->isRevoked()) {
                reply(Error{Errc::SignedOut, "account signed out", {}});
            } else {
                reply(nodetool::detail::cancelled());
            }
            return;
        }

        if (!useStream) {
            auto op = client->send(std::move(netReq), std::move(transferStop));
            (void)std::move(op).forward(
                [reply = std::move(reply), state = std::move(state), link = std::move(link),
                 guard = std::move(transferGuard)](Result<net::Response> result) mutable {
                    link.reset();
                    const CallbackThreadGuard cbGuard(state);
                    if (state->isRevoked() || state->checkRevoked()) {
                        reply(Error{Errc::SignedOut, "account signed out", {}});
                        return;
                    }
                    if (!result) {
                        reply(result.error());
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

        auto bridge = std::make_shared<StreamBridge>(std::move(sink), std::move(request.accept), std::move(reply),
                                                     state, link, std::move(transferGuard), maxBufferedBytes);
        if (state->inactivityTimeout.count() > 0) {
            std::lock_guard lock(state->mutex);
            if (!state->stopping) {
                state->activeStreams.push_back(bridge);
                if (!state->watchdog.joinable()) {
                    state->watchdog = std::thread([state] { watchdogLoop(state); });
                }
            }
        }
        net::StreamHandlers handlers;
        handlers.onStart = [bridge] { bridge->handleStart(); };
        handlers.onHeaders = [bridge](const net::ResponseHead& head) { return bridge->handleHeaders(head); };
        handlers.onData = [bridge](std::span<const std::byte> chunk, net::StreamControl control) {
            return bridge->handleData(chunk, control);
        };
        auto op = client->stream(std::move(netReq), std::move(handlers), std::move(transferStop));
        (void)std::move(op).forward([bridge, link = std::move(link)](Result<net::ResponseHead> result) mutable {
            link.reset();
            bridge->handleComplete(std::move(result));
        });
    }

    void watchSession(std::function<bool()> signedOut, std::function<void()> expired) override {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping || m_state->isRevoked()) return;
        m_state->signedOut = std::move(signedOut);
        m_state->expired = std::move(expired);
        if (m_state->signedOut && !m_state->watcherRunning && !m_state->sessionWatcher.joinable()) {
            m_state->watcherRunning = true;
            m_state->sessionWatcher = std::thread([state = m_state] { watchSessionLoop(state); });
        }
    }

    ShutdownStatus shutdown(Clock::time_point deadline) override {
        const auto selfId = std::this_thread::get_id();
        if (m_state->isOwnedThread(selfId)) {
            m_state->signalStop();
            return ShutdownStatus::Complete;
        }

        // Signal stop and cancel transfer stop links outside m_shutdownMutex.
        m_state->signalStop();

        std::unique_lock shutdownLock(m_shutdownMutex, std::defer_lock);
        if (deadline == Clock::time_point::max()) {
            shutdownLock.lock();
        } else if (!shutdownLock.try_lock_until(deadline)) {
            return ShutdownStatus::TimedOut;
        }

        // Ensure any concurrent admission raced before signalStop is also stopped.
        m_state->signalStop();

        std::thread toJoinWatcher;
        std::thread toJoinWatchdog;
        bool watcherEnded = true;
        bool transfersDrained = true;
        {
            std::unique_lock lock(m_state->mutex);
            toJoinWatchdog = std::move(m_state->watchdog);
            auto drainedPred = [&] { return !m_state->watcherRunning && m_state->activeTransfers == 0; };
            if (deadline == Clock::time_point::max()) {
                m_state->cv.wait(lock, drainedPred);
            } else {
                (void)m_state->cv.wait_until(lock, deadline, drainedPred);
            }
            watcherEnded = !m_state->watcherRunning;
            transfersDrained = (m_state->activeTransfers == 0);
            if (watcherEnded && m_state->sessionWatcher.joinable()) {
                toJoinWatcher = std::move(m_state->sessionWatcher);
            } else if (!watcherEnded && m_state->sessionWatcher.joinable()) {
                // Slow signedOut callback exceeded deadline: detach while watchSessionLoop retains TransportState.
                m_state->sessionWatcher.detach();
            }
        }
        if (toJoinWatchdog.joinable()) toJoinWatchdog.join();
        if (toJoinWatcher.joinable()) toJoinWatcher.join();
        const auto clientStatus =
            m_ownsClientShutdown ? m_client->shutdown(deadline) : ShutdownStatus::Complete;
        return (watcherEnded && transfersDrained && clientStatus == ShutdownStatus::Complete)
                   ? ShutdownStatus::Complete
                   : ShutdownStatus::TimedOut;
    }

private:
    // Shared between facade, active stream bridges, transfer guards, watchdog, and session watcher thread.
    std::shared_ptr<TransportState> m_state;
    // Shared with ServerSession when constructed from an external Client; uniquely owned otherwise.
    std::shared_ptr<net::Client> m_client;
    std::shared_ptr<const net::EgressPolicy> m_defaultEgress;
    const bool m_ownsClientShutdown;
    std::timed_mutex m_shutdownMutex;
};

} // namespace

std::unique_ptr<Transport> makeTransport(unsigned connections,
                                         std::chrono::milliseconds streamInactivityTimeout) {
    auto client = std::make_shared<net::Client>(makeClientOptions(connections));
    return std::make_unique<NetTransport>(std::move(client), true, streamInactivityTimeout);
}

std::unique_ptr<Transport> makeTransport(std::shared_ptr<nodetool::net::Client> client,
                                         bool ownsClientShutdown,
                                         std::chrono::milliseconds streamInactivityTimeout,
                                         std::shared_ptr<const nodetool::net::EgressPolicy> defaultEgress) {
    if (!client) {
        auto ownedClient = std::make_shared<net::Client>(makeClientOptions(6));
        return std::make_unique<NetTransport>(std::move(ownedClient), true, streamInactivityTimeout,
                                              std::move(defaultEgress));
    }
    return std::make_unique<NetTransport>(std::move(client), ownsClientShutdown, streamInactivityTimeout,
                                          std::move(defaultEgress));
}

} // namespace nodetool::session
