#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/net/websocket.h>
#include <nodetool/session/transport.h>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <thread>
#include <vector>

namespace nodetool::session {

// Immutable event kind delivered by ResourceChangeFeed.
enum class EventKind : std::uint8_t { Created, Updated, Deleted, Resync };

// Immutable server resource_change / resource_resync notification.
struct ResourceChangeEvent {
    std::string resourceType;    // lowercased model class name, e.g. "timelinesequence"
    std::string id;              // empty for Resync
    EventKind event = EventKind::Updated;
    std::string updatedAt;
    int schemaVersion = 0;
    std::string writerInstance;
    Bytes ops;                   // JSON bytes of ops array when present
    std::string projectId;       // empty when absent or for Resync
    // Live document transition metadata (documents.live.v1, D2 §5).
    std::optional<std::int64_t> revision;
    std::optional<std::int64_t> baseRevision;
    std::string mutationId;
    std::optional<std::string> deltaJson;
    std::string historyJson;
    bool deltaOmitted = false;
    std::string uiHintJson;
};

// Immutable configuration for ResourceChangeFeed.
struct ChangeFeedOptions {
    std::string baseUrl;
    Authorizer authorizer;
    std::string token;
    // Optional shared net::Client for inheriting defaults; when null, WebSocket::connect is used directly.
    std::shared_ptr<nodetool::net::Client> client;
    std::chrono::milliseconds initialBackoff{100};
    std::chrono::milliseconds maxBackoff{30000};
    std::chrono::milliseconds connectTimeout{15000};
    std::chrono::milliseconds pingInterval{30000};
    // When non-empty, /ws cannot prove instance identity on upgrade without exposing bearer tokens,
    // so ResourceChangeFeed::subscribe refuses to connect and returns an inert Subscription.
    std::string expectedInstance;
    // Optional shared revocation state with ServerSession.
    std::shared_ptr<std::atomic<bool>> revoked;
    std::stop_token revocationStop;
    std::function<void()> onRevoked;
    // Optional egress policy override (e.g. loopback-only for plaintext ws:// with credentials).
    std::shared_ptr<const nodetool::net::EgressPolicy> egress;
};

class ResourceChangeFeed;

namespace detail {
// Test-only per-instance hooks for deterministic fault injection (no global mutable state).
struct ChangeFeedTestHooks {
    // Optional override for WebSocket connection creation.
    std::function<nodetool::net::WebSocket(nodetool::net::WsRequest, nodetool::net::WsHandlers, std::stop_token)>
        connectWebSocket;
    // Optional callback invoked inside onAttemptOpen right before enqueueing the initial open-project frame.
    std::function<void()> onBeforeSendOpenProject;
};

std::unique_ptr<ResourceChangeFeed> createChangeFeedWithTestHooksForTest(
    ChangeFeedOptions options,
    ChangeFeedTestHooks hooks);
} // namespace detail

// Thread-safe lazy WebSocket client for NodeTool's /ws resource_change feed.
// Connects lazily on the first subscribe() call; never opens a socket when unused or pinned.
// Callbacks are always delivered via each subscriber's Receiver::post() through a bounded
// coalescing queue without holding any internal mutex. Dropping the returned Subscription
// unsubscribes immediately.
class ResourceChangeFeed {
public:
    explicit ResourceChangeFeed(ChangeFeedOptions options);
    // Passkey for test-hook construction via std::make_unique.
    struct TestHookKey {
    private:
        friend class ResourceChangeFeed;
        friend std::unique_ptr<ResourceChangeFeed> detail::createChangeFeedWithTestHooksForTest(
            ChangeFeedOptions options,
            detail::ChangeFeedTestHooks hooks);
        TestHookKey() = default;
    };
    ResourceChangeFeed(TestHookKey, ChangeFeedOptions options, detail::ChangeFeedTestHooks hooks);
    ResourceChangeFeed(const ResourceChangeFeed&) = delete;
    ResourceChangeFeed& operator=(const ResourceChangeFeed&) = delete;
    ~ResourceChangeFeed();

    // Subscribes to all resource_change and resource_resync events.
    Subscription subscribe(std::shared_ptr<Receiver> on,
                           std::function<void(const ResourceChangeEvent&)> fn);

    // Subscribes to resource_change events whose lowercased resourceType matches an entry in
    // `resourceTypes` (empty matches all). Resync events are always delivered to every active subscriber.
    Subscription subscribe(std::vector<std::string> resourceTypes,
                           std::shared_ptr<Receiver> on,
                           std::function<void(const ResourceChangeEvent&)> fn);

    // Switches the feed to an external source: subscribe() never opens a socket, and the owner of
    // another /ws connection feeds events through deliver() and deliverResync(). Call it before
    // the first subscribe(). Returns false, and changes nothing, when the feed already started its
    // own socket or the session is pinned (expectedInstance set). Idempotent. Safe to call from any thread.
    bool useExternalSource();

    // External source only: delivers one resource_change through the same filtered, coalescing
    // subscriber queues. A Resync event acts as deliverResync(). Ignored without an external
    // source or after stop. Never blocks on a subscriber. Safe to call from any thread.
    void deliver(ResourceChangeEvent event);

    // External source only: call on each (re)open of the owner's socket. Marks the source ready, so
    // later subscribers get an initial Resync, and queues a Resync for every active subscriber.
    void deliverResync();

    // Sets the project whose folder the server watches for this connection. Sends
    // {"command":"set_open_project","data":{"project_id":id}} now when connected, and again after
    // every (re)connect once set_mode is sent. Empty stops sending; the server keeps its last scope
    // until the next connection. With an external source it only records the id: the socket owner
    // sends set_open_project itself. Never blocks on the socket. Safe to call from any thread.
    void setOpenProject(std::string projectId);

    // Signals stop and clears subscribers without joining threads. Safe to call from any thread.
    void requestStop();

    // Returns true if `id` is a feed-owned thread (supervisor or active WS callback thread).
    bool isOwnedThread(std::thread::id id) const noexcept;

    // Stops reconnects, closes any open WebSocket, and joins the supervisor thread within deadline.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline =
                                std::chrono::steady_clock::time_point::max());

private:
    struct State;
    // Shared with the lazy supervisor thread and Subscription guards so drop/shutdown unwind cleanly.
    std::shared_ptr<State> m_state;
    std::timed_mutex m_shutdownMutex;
};

} // namespace nodetool::session
