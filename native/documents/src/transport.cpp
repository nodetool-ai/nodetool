#include <nodetool/documents/server.h>

#include <nodetool/net/client.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <memory>
#include <mutex>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace nodetool::documents::server {
namespace {

constexpr std::uint64_t kMaxResponseBytes = std::uint64_t{64} << 20U;
constexpr std::chrono::milliseconds kRequestTimeout{30000};
constexpr std::chrono::milliseconds kSessionPollInterval{5};

bool equalsIgnoreCaseAscii(std::string_view a, std::string_view b) noexcept {
    if (a.size() != b.size()) return false;
    for (std::size_t i = 0; i < a.size(); ++i) {
        if (std::tolower(static_cast<unsigned char>(a[i])) != std::tolower(static_cast<unsigned char>(b[i]))) {
            return false;
        }
    }
    return true;
}

Bytes bytesFromString(std::string_view text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) {
        std::memcpy(out.data(), text.data(), text.size());
    }
    return Bytes(std::move(out));
}

// Copyable stop-callback functor (no raw pointers).
struct ForwardStop {
    mutable std::stop_source target;
    void operator()() const noexcept { target.request_stop(); }
};

// Thread-safe. One stop of either source stops the combined token.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b)
        : first(std::move(a), ForwardStop{source}), second(std::move(b), ForwardStop{source}) {}
    std::stop_source source;
    std::stop_callback<ForwardStop> first;
    std::stop_callback<ForwardStop> second;
};

// Thread-safe shared state backing Network.
// - mutex guards stopping, signedOut, expired, and watcher lifecycle flags.
// - shutdownMutex serializes shutdown().
// - revoked is atomic for lock-free read on reply completion.
// - client is thread-safe (nodetool::net::Client).
struct TransportState {
    explicit TransportState(unsigned connections) : client(makeOptions(connections)) {}

    static nodetool::net::ClientOptions makeOptions(unsigned connections) {
        nodetool::net::ClientOptions opts;
        opts.maxConcurrent = std::max(1U, connections);
        opts.maxQueued = 1024;
        opts.maxBackgroundQueued = 256;
        opts.defaultTimeout = kRequestTimeout;
        opts.useSystemProxy = true;
        return opts;
    }

    nodetool::net::Client client;
    std::stop_source sessionStop;
    std::atomic<bool> revoked{false};

    std::mutex mutex;
    std::condition_variable watchCv;
    std::timed_mutex shutdownMutex;
    bool stopping = false;           // guarded by mutex
    std::function<bool()> signedOut; // guarded by mutex
    std::function<void()> expired;   // guarded by mutex
    std::jthread watcher;            // guarded by mutex / joined under shutdownMutex

    void triggerRevoked() {
        std::function<void()> expiredCb;
        {
            std::lock_guard lock(mutex);
            if (!revoked.exchange(true, std::memory_order_acq_rel)) {
                expiredCb = std::exchange(expired, {});
                signedOut = {};
            }
        }
        sessionStop.request_stop();
        if (expiredCb) expiredCb();
    }

    bool checkRevoked() {
        if (revoked.load(std::memory_order_acquire)) return true;
        std::function<bool()> check;
        {
            std::lock_guard lock(mutex);
            check = signedOut;
        }
        if (check && check()) {
            triggerRevoked();
            return true;
        }
        return false;
    }
};

void watchSessionLoop(const std::shared_ptr<TransportState>& state) {
    setThreadRole(ThreadRole::HostLane);
    for (;;) {
        std::function<bool()> check;
        {
            std::unique_lock lock(state->mutex);
            state->watchCv.wait_for(lock, kSessionPollInterval, [&] {
                return state->stopping || state->revoked.load(std::memory_order_acquire);
            });
            if (state->stopping || state->revoked.load(std::memory_order_acquire)) return;
            check = state->signedOut;
        }
        if (check && check()) {
            state->triggerRevoked();
            return;
        }
    }
}

// Thread-safe Transport backed by nodetool::net::Client.
class Network final : public Transport {
public:
    explicit Network(unsigned connections) : m_state(std::make_shared<TransportState>(connections)) {}
    Network(const Network&) = delete;
    Network& operator=(const Network&) = delete;
    ~Network() override { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(500)); }

    void send(Request request, Reply reply, std::stop_token stop) override {
        {
            std::lock_guard lock(m_state->mutex);
            if (m_state->stopping) {
                reply(nodetool::detail::cancelled());
                return;
            }
        }
        if (m_state->checkRevoked()) {
            reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (stop.stop_requested()) {
            reply(nodetool::detail::cancelled());
            return;
        }

        nodetool::net::Request netReq;
        netReq.method = request.post ? "POST" : (request.head ? "HEAD" : "GET");
        netReq.url = std::move(request.url);
        netReq.priority = request.priority;
        netReq.maxRedirects = 0;
        netReq.timeout = kRequestTimeout;
        netReq.maxResponseBytes = kMaxResponseBytes;

        bool hasContentType = false;
        netReq.headers.reserve(request.headers.size() + 1);
        for (const auto& [name, value] : request.headers) {
            if (equalsIgnoreCaseAscii(name, "content-type")) hasContentType = true;
            netReq.headers.push_back({name, value});
        }
        if (request.post) {
            if (!hasContentType) {
                netReq.headers.push_back({"Content-Type", "application/json"});
            }
            if (!request.body.empty()) {
                netReq.body = bytesFromString(request.body);
            }
        }

        auto link = std::make_shared<StopLink>(std::move(stop), m_state->sessionStop.get_token());
        auto combinedStop = link->source.get_token();
        auto state = m_state;
        (void)state->client.send(std::move(netReq), std::move(combinedStop))
            .forward([state, reply = std::move(reply), link = std::move(link)](
                         Result<nodetool::net::Response> result) mutable {
                link.reset();
                if (state->revoked.load(std::memory_order_acquire)) {
                    reply(Error{Errc::SignedOut, "account signed out", {}});
                    return;
                }
                if (!result) {
                    reply(result.error());
                    return;
                }
                Response out;
                out.status = result.value().head.status;
                out.headers = result.value().head.lowerHeaders();
                const auto view = result.value().body.view();
                out.body.assign(reinterpret_cast<const char*>(view.data()), view.size());
                out.framed = result.value().head.framed;
                reply(std::move(out));
            });
    }

    void watchSession(std::function<bool()> signedOut, std::function<void()> expired) override {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping || m_state->revoked.load(std::memory_order_acquire)) return;
        m_state->signedOut = std::move(signedOut);
        m_state->expired = std::move(expired);
        if (m_state->signedOut && !m_state->watcher.joinable()) {
            auto state = m_state;
            m_state->watcher = std::jthread([state](std::stop_token) { watchSessionLoop(state); });
        }
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        std::unique_lock shutdownLock(m_state->shutdownMutex, std::defer_lock);
        if (deadline == std::chrono::steady_clock::time_point::max()) {
            shutdownLock.lock();
        } else if (!shutdownLock.try_lock_until(deadline)) {
            return ShutdownStatus::TimedOut;
        }
        std::jthread watcher;
        {
            std::lock_guard lock(m_state->mutex);
            m_state->stopping = true;
            m_state->signedOut = {};
            m_state->expired = {};
            watcher = std::move(m_state->watcher);
        }
        m_state->watchCv.notify_all();
        if (watcher.joinable()) {
            watcher.join();
        }
        return m_state->client.shutdown(deadline);
    }

private:
    // Shared with in-flight forward callbacks and optional session watcher thread.
    std::shared_ptr<TransportState> m_state;
};

} // namespace

std::unique_ptr<Transport> makeTransport(unsigned connections) { return std::make_unique<Network>(connections); }

} // namespace nodetool::documents::server
