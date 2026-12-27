#include <nodetool/session/change_feed.h>

#include "egress_util.h"

#include <nodetool/core/detail/thread_role.h>
#include <nodetool/net/egress.h>
#include <nodetool/net/websocket.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

namespace nodetool::session {
namespace {

using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

constexpr std::size_t kMaxFrameNestingDepth = 32U;
constexpr std::size_t kMaxFrameItems = 100000U;
constexpr std::size_t kMaxCoalescedKeys = 256U;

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

// A4R2-17: Lightweight SAX observer enforcing JSON nesting depth <= maxDepth and
// item budget <= maxItems BEFORE constructing a nlohmann::json DOM. Counts each object
// key, container start (object/array), and scalar value identically to validateMsgPackLimits.
struct JsonLimitSax final : nlohmann::json_sax<Json> {
    std::size_t maxDepth;
    std::size_t maxItems;
    std::size_t depth = 0;
    std::size_t items = 0;

    JsonLimitSax(std::size_t maxD, std::size_t maxI) noexcept : maxDepth(maxD), maxItems(maxI) {}

    bool countItem() noexcept { return ++items <= maxItems; }
    bool enterContainer() noexcept {
        if (++depth > maxDepth) return false;
        return countItem();
    }
    bool exitContainer() noexcept {
        if (depth == 0) return false;
        --depth;
        return true;
    }

    bool null() override { return countItem(); }
    bool boolean(bool) override { return countItem(); }
    bool number_integer(number_integer_t) override { return countItem(); }
    bool number_unsigned(number_unsigned_t) override { return countItem(); }
    bool number_float(number_float_t, const string_t&) override { return countItem(); }
    bool string(string_t&) override { return countItem(); }
    bool binary(binary_t&) override { return countItem(); }
    bool start_object(std::size_t) override { return enterContainer(); }
    bool key(string_t&) override { return countItem(); }
    bool end_object() override { return exitContainer(); }
    bool start_array(std::size_t) override { return enterContainer(); }
    bool end_array() override { return exitContainer(); }
    bool parse_error(std::size_t, const std::string&, const nlohmann::detail::exception&) override {
        return false;
    }
};

bool validateJsonLimits(std::string_view text,
                        std::size_t maxDepth = kMaxFrameNestingDepth,
                        std::size_t maxItems = kMaxFrameItems) {
    JsonLimitSax sax(maxDepth, maxItems);
    return Json::sax_parse(text.begin(), text.end(), &sax, Json::input_format_t::json, true);
}

bool readBigEndian16(std::span<const std::uint8_t> data, std::size_t& pos, std::uint16_t& out) noexcept {
    if (data.size() - pos < 2U) return false;
    out = static_cast<std::uint16_t>((static_cast<unsigned int>(data[pos]) << 8U) |
                                     static_cast<unsigned int>(data[pos + 1U]));
    pos += 2U;
    return true;
}

bool readBigEndian32(std::span<const std::uint8_t> data, std::size_t& pos, std::uint32_t& out) noexcept {
    if (data.size() - pos < 4U) return false;
    out = (static_cast<std::uint32_t>(data[pos]) << 24U) |
          (static_cast<std::uint32_t>(data[pos + 1U]) << 16U) |
          (static_cast<std::uint32_t>(data[pos + 2U]) << 8U) |
          static_cast<std::uint32_t>(data[pos + 3U]);
    pos += 4U;
    return true;
}

bool skipBytes(std::span<const std::uint8_t> data, std::size_t& pos, std::uint64_t count) noexcept {
    if (count > static_cast<std::uint64_t>(data.size() - pos)) return false;
    pos += static_cast<std::size_t>(count);
    return true;
}

// Iterative MsgPack nesting depth and item budget pre-pass.
// Runs without recursion so deeply nested MsgPack payloads cannot overflow the stack.
bool validateMsgPackLimits(std::span<const std::uint8_t> data,
                           std::size_t maxDepth = kMaxFrameNestingDepth,
                           std::size_t maxItems = kMaxFrameItems) {
    if (data.empty()) return false;
    std::vector<std::uint64_t> remaining;
    remaining.reserve(maxDepth + 1U);
    remaining.push_back(1U);

    std::size_t pos = 0;
    std::size_t items = 0;

    auto pushContainer = [&](std::uint64_t childCount) -> bool {
        const std::size_t containerDepth = remaining.size();
        if (containerDepth > maxDepth) return false;
        if (childCount > maxItems - items) return false;
        if (childCount > 0U) {
            remaining.push_back(childCount);
        }
        return true;
    };

    while (!remaining.empty()) {
        if (remaining.back() == 0U) {
            remaining.pop_back();
            continue;
        }
        --remaining.back();
        if (++items > maxItems) return false;
        if (pos >= data.size()) return false;

        const std::uint8_t b = data[pos++];
        if (b <= 0x7fU || b >= 0xe0U || b == 0xc0U || b == 0xc2U || b == 0xc3U) {
            continue;
        }
        if (b == 0xc1U) {
            return false;
        }
        if (b >= 0xa0U && b <= 0xbfU) {
            if (!skipBytes(data, pos, b & 0x1fU)) return false;
            continue;
        }
        if (b >= 0x90U && b <= 0x9fU) {
            if (!pushContainer(b & 0x0fU)) return false;
            continue;
        }
        if (b >= 0x80U && b <= 0x8fU) {
            if (!pushContainer(static_cast<std::uint64_t>(b & 0x0fU) * 2U)) return false;
            continue;
        }

        switch (b) {
        case 0xccU: // uint8
        case 0xd0U: // int8
            if (!skipBytes(data, pos, 1U)) return false;
            break;
        case 0xcdU: // uint16
        case 0xd1U: // int16
        case 0xd4U: // fixext 1 (1 type + 1 data)
            if (!skipBytes(data, pos, 2U)) return false;
            break;
        case 0xd5U: // fixext 2 (1 type + 2 data)
            if (!skipBytes(data, pos, 3U)) return false;
            break;
        case 0xceU: // uint32
        case 0xd2U: // int32
        case 0xcaU: // float32
            if (!skipBytes(data, pos, 4U)) return false;
            break;
        case 0xd6U: // fixext 4 (1 type + 4 data)
            if (!skipBytes(data, pos, 5U)) return false;
            break;
        case 0xcfU: // uint64
        case 0xd3U: // int64
        case 0xcbU: // float64
            if (!skipBytes(data, pos, 8U)) return false;
            break;
        case 0xd7U: // fixext 8 (1 type + 8 data)
            if (!skipBytes(data, pos, 9U)) return false;
            break;
        case 0xd8U: // fixext 16 (1 type + 16 data)
            if (!skipBytes(data, pos, 17U)) return false;
            break;
        case 0xd9U: // str 8
        case 0xc4U: // bin 8
        {
            if (pos >= data.size()) return false;
            const std::uint8_t len = data[pos++];
            if (!skipBytes(data, pos, len)) return false;
            break;
        }
        case 0xdaU: // str 16
        case 0xc5U: // bin 16
        {
            std::uint16_t len = 0;
            if (!readBigEndian16(data, pos, len) || !skipBytes(data, pos, len)) return false;
            break;
        }
        case 0xdbU: // str 32
        case 0xc6U: // bin 32
        {
            std::uint32_t len = 0;
            if (!readBigEndian32(data, pos, len) || !skipBytes(data, pos, len)) return false;
            break;
        }
        case 0xc7U: // ext 8
        {
            if (pos >= data.size()) return false;
            const std::uint64_t len = static_cast<std::uint64_t>(data[pos++]) + 1U;
            if (!skipBytes(data, pos, len)) return false;
            break;
        }
        case 0xc8U: // ext 16
        {
            std::uint16_t len = 0;
            if (!readBigEndian16(data, pos, len) || !skipBytes(data, pos, static_cast<std::uint64_t>(len) + 1U)) {
                return false;
            }
            break;
        }
        case 0xc9U: // ext 32
        {
            std::uint32_t len = 0;
            if (!readBigEndian32(data, pos, len) || !skipBytes(data, pos, static_cast<std::uint64_t>(len) + 1U)) {
                return false;
            }
            break;
        }
        case 0xdcU: // array 16
        {
            std::uint16_t count = 0;
            if (!readBigEndian16(data, pos, count) || !pushContainer(count)) return false;
            break;
        }
        case 0xddU: // array 32
        {
            std::uint32_t count = 0;
            if (!readBigEndian32(data, pos, count) || !pushContainer(count)) return false;
            break;
        }
        case 0xdeU: // map 16
        {
            std::uint16_t pairs = 0;
            if (!readBigEndian16(data, pos, pairs) || !pushContainer(static_cast<std::uint64_t>(pairs) * 2U)) {
                return false;
            }
            break;
        }
        case 0xdfU: // map 32
        {
            std::uint32_t pairs = 0;
            if (!readBigEndian32(data, pos, pairs) || !pushContainer(static_cast<std::uint64_t>(pairs) * 2U)) {
                return false;
            }
            break;
        }
        default:
            return false;
        }
    }

    return pos == data.size();
}

std::optional<Json> decodeWsFrame(const net::WsMessage& msg) {
    const auto view = msg.payload.view();
    if (view.empty()) return std::nullopt;
    if (msg.kind == net::WsFrameKind::Text) {
        const auto text = std::string_view(reinterpret_cast<const char*>(view.data()), view.size());
        if (!validateJsonLimits(text)) return std::nullopt;
        Json parsed = Json::parse(text, nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
        return parsed;
    }
    const auto* bytes = reinterpret_cast<const std::uint8_t*>(view.data());
    if (!validateMsgPackLimits(std::span<const std::uint8_t>(bytes, view.size()))) return std::nullopt;
    Json parsed = Json::from_msgpack(bytes, bytes + view.size(), true, false);
    if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
    return parsed;
}

// A4R2-14 & A4R3-15: Restrict mode-field acknowledgement strictly to recognized mode-ack
// envelopes (preserving the explicit server {"message":"Mode set to text"} ack format),
// reject contradictory non-text or non-string mode fields, and NEVER swallow resource_change
// or other unrelated frames that happen to carry a mode field.
bool isSetModeTextAck(const Json& obj) {
    if (!obj.is_object()) return false;

    std::string type;
    if (const auto typeIt = obj.find("type"); typeIt != obj.end()) {
        if (!typeIt->is_string()) return false;
        type = toLowerAscii(typeIt->get<std::string>());
        if (type != "mode" && type != "mode_set" && type != "set_mode") {
            return false;
        }
    }

    std::string topMode;
    if (const auto modeIt = obj.find("mode"); modeIt != obj.end()) {
        if (!modeIt->is_string()) return false;
        topMode = toLowerAscii(modeIt->get<std::string>());
        if (topMode != "text") return false;
    }

    std::string dataMode;
    if (const auto dataIt = obj.find("data"); dataIt != obj.end() && dataIt->is_object()) {
        if (const auto dmIt = dataIt->find("mode"); dmIt != dataIt->end()) {
            if (!dmIt->is_string()) return false;
            dataMode = toLowerAscii(dmIt->get<std::string>());
            if (dataMode != "text") return false;
        }
    }

    if (toLowerAscii(jsonString(obj, "message")) == "mode set to text") {
        return true;
    }
    return !type.empty() && (topMode == "text" || dataMode == "text");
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
    // Shared only during clean handoff to a detached reaper when shutdown(deadline) times out.
    std::shared_ptr<net::WebSocket> ws; // guarded by mutex
    bool ready = false;                 // guarded by mutex
    bool closed = false;                // guarded by mutex
    std::uint64_t sentProjectGen = 0;   // guarded by mutex; highest openProjectGen applied on this socket

    void sendTextWhenReady(std::string_view text) {
        std::unique_lock lock(mutex);
        cv.wait(lock, [&] { return ready || closed; });
        if (!closed && ws && *ws) {
            (void)ws->sendText(text);
        }
    }

    // NET-6: Enqueues a set_open_project frame only if no newer generation was already applied.
    void sendOpenProjectWhenReady(std::uint64_t gen, std::string_view text) {
        std::unique_lock lock(mutex);
        cv.wait(lock, [&] { return ready || closed; });
        if (closed || !ws || !*ws || gen <= sentProjectGen) return;
        sentProjectGen = gen;
        (void)ws->sendText(text);
    }

    // Sends only when the socket is already open and no newer generation was already applied; never waits.
    void sendOpenProjectIfReady(std::uint64_t gen, std::string_view text) {
        std::lock_guard lock(mutex);
        if (!ready || closed || !ws || !*ws || gen <= sentProjectGen) return;
        sentProjectGen = gen;
        (void)ws->sendText(text);
    }

    // Records a newer empty-project generation so an older in-flight open-project snapshot is dropped.
    void advanceProjectGen(std::uint64_t gen) {
        std::lock_guard lock(mutex);
        if (gen > sentProjectGen) sentProjectGen = gen;
    }
};

std::string openProjectFrame(const std::string& projectId) {
    return nlohmann::json{{"command", "set_open_project"}, {"data", {{"project_id", projectId}}}}.dump();
}

// Thread-safe per-subscriber coalescing delivery queue.
// queueMutex guards drainScheduled, pendingResync, order, and pendingByKey.
// Never invokes Receiver::post or user callbacks while holding queueMutex.
struct SubscriberRecord : std::enable_shared_from_this<SubscriberRecord> {
    // A4R2-15: Include projectId in coalescing key so cross-project events for the same ID
    // never overwrite or suppress an in-project change.
    struct Key {
        std::string resourceType;
        std::string id;
        std::string projectId;
        bool operator==(const Key&) const = default;
    };
    struct KeyHash {
        std::size_t operator()(const Key& k) const noexcept {
            std::size_t h = std::hash<std::string>{}(k.resourceType);
            auto combine = [&](std::size_t v) noexcept {
                h ^= v + 0x9e3779b97f4a7c15ULL + (h << 6U) + (h >> 2U);
            };
            combine(std::hash<std::string>{}(k.id));
            combine(std::hash<std::string>{}(k.projectId));
            return h;
        }
    };

    std::uint64_t id = 0;
    std::vector<std::string> resourceTypes; // lowercased; empty = match all
    std::weak_ptr<Receiver> receiver;
    std::function<void(const ResourceChangeEvent&)> callback;
    std::weak_ptr<void> lifetime;
    // Shared with ResourceChangeFeed::State and ServerSession for revocation non-delivery checks.
    std::shared_ptr<std::atomic<bool>> revoked;
    // A4R2-12: Linked stop tokens so standalone ResourceChangeFeed::shutdown() and revocation
    // both suppress queued callbacks on the receiver thread.
    std::stop_token feedStop;
    std::stop_token revocationStop;
    bool initialResyncSent = false; // guarded by State::mutex

    std::mutex queueMutex;
    bool drainScheduled = false; // guarded by queueMutex
    bool pendingResync = false;  // guarded by queueMutex
    std::deque<Key> order;       // guarded by queueMutex
    std::unordered_map<Key, ResourceChangeEvent, KeyHash> pendingByKey; // guarded by queueMutex

    bool matches(const ResourceChangeEvent& ev) const noexcept {
        if (ev.event == EventKind::Resync || resourceTypes.empty()) return true;
        return std::ranges::find(resourceTypes, ev.resourceType) != resourceTypes.end();
    }

    bool isInactive() const noexcept {
        return lifetime.expired() ||
               (revoked && revoked->load(std::memory_order_acquire)) ||
               feedStop.stop_requested() ||
               revocationStop.stop_requested();
    }

    void postDrain() {
        auto rx = receiver.lock();
        if (!rx || isInactive()) {
            std::lock_guard lock(queueMutex);
            order.clear();
            pendingByKey.clear();
            pendingResync = false;
            drainScheduled = false;
            return;
        }
        // A4R2-16: Guard Receiver::post per subscriber so a throw never skips remaining
        // subscribers or leaves drainScheduled stuck true.
        try {
            rx->post([self = shared_from_this()] { self->drain(); });
        } catch (const std::exception& error) {
            std::fprintf(stderr, "nodetool::session: receiver->post threw: %s\n", error.what());
            std::lock_guard lock(queueMutex);
            order.clear();
            pendingByKey.clear();
            pendingResync = true;
            drainScheduled = false;
        } catch (...) {
            std::fprintf(stderr, "nodetool::session: receiver->post threw an unknown exception\n");
            std::lock_guard lock(queueMutex);
            order.clear();
            pendingByKey.clear();
            pendingResync = true;
            drainScheduled = false;
        }
    }

    // Schedules a drain for already-primed state (e.g. A4R2-13 initial Resync primed under mutex).
    void scheduleDrain() {
        if (isInactive()) {
            std::lock_guard lock(queueMutex);
            order.clear();
            pendingByKey.clear();
            pendingResync = false;
            drainScheduled = false;
            return;
        }
        bool shouldPost = false;
        {
            std::lock_guard lock(queueMutex);
            if (!isInactive() && !drainScheduled && (pendingResync || !order.empty())) {
                drainScheduled = true;
                shouldPost = true;
            }
        }
        if (shouldPost) {
            postDrain();
        }
    }

    void enqueueAndSchedule(ResourceChangeEvent event) {
        if (isInactive()) return;
        bool shouldPost = false;
        {
            std::lock_guard lock(queueMutex);
            if (isInactive()) return;
            if (event.event == EventKind::Resync) {
                order.clear();
                pendingByKey.clear();
                pendingResync = true;
            } else {
                Key key{event.resourceType, event.id, event.projectId};
                const auto it = pendingByKey.find(key);
                if (it != pendingByKey.end()) {
                    const bool droppedOps = !it->second.ops.empty() || !event.ops.empty();
                    const bool droppedDelta = it->second.deltaJson.has_value() || event.deltaJson.has_value() ||
                                              it->second.deltaOmitted || event.deltaOmitted;
                    event.ops = {};
                    if (droppedDelta) {
                        event.deltaJson.reset();
                        event.deltaOmitted = true;
                    }
                    it->second = std::move(event);
                    if (droppedOps || droppedDelta) {
                        pendingResync = true;
                    }
                } else if (pendingByKey.size() >= kMaxCoalescedKeys) {
                    order.clear();
                    pendingByKey.clear();
                    pendingResync = true;
                } else {
                    order.push_back(key);
                    pendingByKey.emplace(std::move(key), std::move(event));
                }
            }
            if (!drainScheduled) {
                drainScheduled = true;
                shouldPost = true;
            }
        }
        if (!shouldPost) return;
        postDrain();
    }

    void drain() {
        for (;;) {
            if (isInactive()) {
                std::lock_guard lock(queueMutex);
                order.clear();
                pendingByKey.clear();
                pendingResync = false;
                drainScheduled = false;
                return;
            }
            ResourceChangeEvent next;
            {
                std::lock_guard lock(queueMutex);
                if (pendingResync) {
                    pendingResync = false;
                    next = ResourceChangeEvent{};
                    next.event = EventKind::Resync;
                } else if (!order.empty()) {
                    Key key = std::move(order.front());
                    order.pop_front();
                    const auto it = pendingByKey.find(key);
                    if (it == pendingByKey.end()) continue;
                    next = std::move(it->second);
                    pendingByKey.erase(it);
                } else {
                    drainScheduled = false;
                    return;
                }
            }
            if (isInactive()) {
                std::lock_guard lock(queueMutex);
                order.clear();
                pendingByKey.clear();
                pendingResync = false;
                drainScheduled = false;
                return;
            }
            try {
                callback(next);
            } catch (const std::exception& error) {
                std::fprintf(stderr, "nodetool::session: change_feed callback threw: %s\n", error.what());
            } catch (...) {
                std::fprintf(stderr, "nodetool::session: change_feed callback threw an unknown exception\n");
            }
        }
    }
};

} // namespace

// Thread-safe shared state backing ResourceChangeFeed, its lazy supervisor thread, and Subscriptions.
// mutex guards stopping, subscribers, supervisor lifecycle, activeCallbackThreads, modeReady,
// reconnectResyncPending, and active attempt flags.
struct ResourceChangeFeed::State : std::enable_shared_from_this<State> {
    explicit State(ChangeFeedOptions opts, detail::ChangeFeedTestHooks hooks = {})
        : options(std::move(opts)),
          testHooks(std::move(hooks)),
          endpoint(buildWsEndpoint(options.baseUrl)),
          revoked(options.revoked ? options.revoked : std::make_shared<std::atomic<bool>>(false)) {}

    const ChangeFeedOptions options;
    const detail::ChangeFeedTestHooks testHooks;
    const std::optional<WsEndpoint> endpoint;
    // Shared with ServerSession (when provided) and every SubscriberRecord.
    std::shared_ptr<std::atomic<bool>> revoked;

    std::stop_source stopSource;

    struct RevocationWake {
        std::weak_ptr<State> state;
        void operator()() const noexcept {
            const auto weak = state;
            if (auto live = weak.lock()) {
                // A4R3-14: Set terminal revoked + stopping state under mutex before notifying so
                // standalone feeds with only revocationStop exit immediately instead of reconnecting.
                live->revoked->store(true, std::memory_order_release);
                try {
                    {
                        std::lock_guard lock(live->mutex);
                        live->stopping = true;
                    }
                    const CallbackThreadGuard cbGuard(live);
                    live->stopSource.request_stop();
                    live->cv.notify_all();
                } catch (...) {
                    live->stopSource.request_stop();
                    live->cv.notify_all();
                    std::fprintf(stderr, "nodetool::session: RevocationWake threw unexpectedly\n");
                }
            }
        }
    };
    std::optional<std::stop_callback<RevocationWake>> revocationCallback;

    mutable std::mutex mutex;
    std::condition_variable cv;
    std::condition_variable supervisorDoneCv;

    bool stopping = false;                                      // guarded by mutex
    bool supervisorRunning = false;                             // guarded by mutex
    std::size_t activeWsJoins = 0;                              // guarded by mutex (A4R2-5)
    std::thread::id supervisorThreadId;                         // guarded by mutex
    std::vector<std::thread::id> activeCallbackThreads;         // guarded by mutex
    std::thread supervisor;                                     // guarded by mutex
    std::uint64_t nextSubscriberId = 1;                         // guarded by mutex
    std::vector<std::shared_ptr<SubscriberRecord>> subscribers; // guarded by mutex

    // Active WebSocket attempt coordination.
    std::uint64_t currentAttemptId = 0;                         // guarded by mutex
    bool attemptOpened = false;                                 // guarded by mutex
    bool attemptClosed = false;                                 // guarded by mutex
    bool modeReady = false;                                     // guarded by mutex
    bool reconnectResyncPending = false;                        // guarded by mutex
    std::string openProject;                                    // guarded by mutex
    std::uint64_t openProjectGen = 0;                           // guarded by mutex; bumped on every openProject change
    std::shared_ptr<WsSlot> openSlot;                           // guarded by mutex; slot of the opened attempt
    bool externalSource = false;                                // guarded by mutex; set once by useExternalSource

    void attachRevocationStop() {
        if (options.revocationStop.stop_possible()) {
            revocationCallback.emplace(options.revocationStop, RevocationWake{weak_from_this()});
        }
    }

    bool isRevoked() const noexcept { return revoked->load(std::memory_order_acquire); }

    // Caller must hold mutex. Includes stopSource and revocationStop so standalone revocation
    // can never leave supervisor reconnect loops running (A4R3-14).
    bool isTerminatedLocked() const noexcept {
        return stopping || isRevoked() || stopSource.stop_requested() ||
               options.revocationStop.stop_requested();
    }

    void triggerRevoked() {
        const bool newlyRevoked = !revoked->exchange(true, std::memory_order_acq_rel);
        {
            std::lock_guard lock(mutex);
            stopping = true;
        }
        const CallbackThreadGuard cbGuard(shared_from_this());
        stopSource.request_stop();
        cv.notify_all();
        if (newlyRevoked && options.onRevoked) {
            try {
                options.onRevoked();
            } catch (const std::exception& error) {
                std::fprintf(stderr, "nodetool::session: onRevoked callback threw: %s\n", error.what());
            } catch (...) {
                std::fprintf(stderr, "nodetool::session: onRevoked callback threw an unknown exception\n");
            }
        }
    }

    bool isOwnedThread(std::thread::id id) const noexcept {
        std::lock_guard lock(mutex);
        if (supervisorThreadId == id) return true;
        if (supervisor.joinable() && supervisor.get_id() == id) return true;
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

    struct CallbackThreadGuard {
        std::shared_ptr<State> state;
        std::thread::id id;
        explicit CallbackThreadGuard(std::shared_ptr<State> s)
            : state(std::move(s)), id(std::this_thread::get_id()) {
            state->pushCallbackThread(id);
        }
        ~CallbackThreadGuard() { state->popCallbackThread(id); }
        CallbackThreadGuard(const CallbackThreadGuard&) = delete;
        CallbackThreadGuard& operator=(const CallbackThreadGuard&) = delete;
    };

    void signalStop() {
        // A4R3-8: Register the stop-dispatch thread as an owned thread for the duration of
        // signalStop() so an authorizer stop_callback re-entering feed.shutdown() takes the
        // stop-only path instead of deadlocking waiting for the supervisor thread.
        const CallbackThreadGuard cbGuard(shared_from_this());
        std::vector<std::shared_ptr<SubscriberRecord>> dropped;
        {
            std::lock_guard lock(mutex);
            stopping = true;
            modeReady = false;
            reconnectResyncPending = false;
            dropped.swap(subscribers);
        }
        stopSource.request_stop();
        dropped.clear();
        cv.notify_all();
    }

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
        std::vector<std::shared_ptr<SubscriberRecord>> targets;
        std::vector<std::shared_ptr<SubscriberRecord>> expired;
        {
            std::lock_guard lock(mutex);
            if (isTerminatedLocked()) return;
            for (auto it = subscribers.begin(); it != subscribers.end();) {
                auto& rec = *it;
                // Never call rec->receiver.lock() while holding mutex (avoids re-entrant ~Receiver deadlock).
                if (rec->lifetime.expired() || rec->receiver.expired()) {
                    expired.push_back(std::move(rec));
                    it = subscribers.erase(it);
                    continue;
                }
                if (rec->matches(event)) {
                    targets.push_back(rec);
                }
                ++it;
            }
        }
        expired.clear();
        for (auto& record : targets) {
            record->enqueueAndSchedule(event);
        }
    }

    // External source: marks the source ready and queues a Resync for every live subscriber.
    void deliverExternalResync() {
        std::vector<std::shared_ptr<SubscriberRecord>> targets;
        std::vector<std::shared_ptr<SubscriberRecord>> expired;
        {
            std::lock_guard lock(mutex);
            if (!externalSource || isTerminatedLocked()) return;
            modeReady = true;
            for (auto it = subscribers.begin(); it != subscribers.end();) {
                auto& rec = *it;
                if (rec->lifetime.expired() || rec->receiver.expired()) {
                    expired.push_back(std::move(rec));
                    it = subscribers.erase(it);
                    continue;
                }
                rec->initialResyncSent = true;
                targets.push_back(rec);
                ++it;
            }
        }
        expired.clear();
        ResourceChangeEvent resync;
        resync.event = EventKind::Resync;
        for (auto& rec : targets) {
            rec->enqueueAndSchedule(resync);
        }
    }

    void onAttemptOpen(std::uint64_t attemptId, const std::shared_ptr<WsSlot>& slot) {
        const CallbackThreadGuard cbGuard(shared_from_this());
        {
            std::lock_guard lock(mutex);
            if (isTerminatedLocked() || attemptId != currentAttemptId) return;
        }
        // Switch NodeTool server WebSocket session to JSON text mode first so set_open_project
        // can never precede set_mode on the wire.
        // Initial / reconnect Resync is emitted only once the server acknowledges set_mode.
        slot->sendTextWhenReady(R"({"command":"set_mode","data":{"mode":"text"}})");
        // Publish openSlot and snapshot (openProject, openProjectGen) atomically so any concurrent
        // setOpenProject() carries a strictly higher generation and supersedes this snapshot (NET-6).
        std::string project;
        std::uint64_t gen = 0;
        {
            std::lock_guard lock(mutex);
            if (isTerminatedLocked() || attemptId != currentAttemptId) return;
            attemptOpened = true;
            openSlot = slot;
            project = openProject;
            gen = openProjectGen;
        }
        if (testHooks.onBeforeSendOpenProject) {
            testHooks.onBeforeSendOpenProject();
        }
        if (!project.empty()) {
            slot->sendOpenProjectWhenReady(gen, openProjectFrame(project));
        }
    }

    void onAttemptMessage(std::uint64_t attemptId,
                          const std::shared_ptr<WsSlot>& slot,
                          const net::WsMessage& msg) {
        const CallbackThreadGuard cbGuard(shared_from_this());
        {
            std::lock_guard lock(mutex);
            if (isTerminatedLocked() || attemptId != currentAttemptId) return;
        }
        const auto parsed = decodeWsFrame(msg);
        if (!parsed) return;

        if (isSetModeTextAck(*parsed)) {
            std::vector<std::shared_ptr<SubscriberRecord>> toResync;
            std::vector<std::shared_ptr<SubscriberRecord>> expired;
            {
                std::lock_guard lock(mutex);
                if (isTerminatedLocked() || attemptId != currentAttemptId) return;
                modeReady = true;
                const bool fullReconnect = std::exchange(reconnectResyncPending, false);
                for (auto it = subscribers.begin(); it != subscribers.end();) {
                    auto& rec = *it;
                    if (rec->lifetime.expired() || rec->receiver.expired()) {
                        expired.push_back(std::move(rec));
                        it = subscribers.erase(it);
                        continue;
                    }
                    if (fullReconnect || !rec->initialResyncSent) {
                        rec->initialResyncSent = true;
                        toResync.push_back(rec);
                    }
                    ++it;
                }
            }
            expired.clear();
            ResourceChangeEvent resync;
            resync.event = EventKind::Resync;
            for (auto& rec : toResync) {
                rec->enqueueAndSchedule(resync);
            }
            return;
        }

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
            ev.projectId = jsonString(*resIt, "project_id");
            if (ev.projectId.empty()) {
                ev.projectId = jsonString(*resIt, "projectId");
            }
            if (resIt->contains("schema_version")) {
                ev.schemaVersion = jsonInt(*resIt, "schema_version", 0);
            } else if (resIt->contains("schemaVersion")) {
                ev.schemaVersion = jsonInt(*resIt, "schemaVersion", 0);
            }
        }
        if (ev.projectId.empty()) {
            ev.projectId = jsonString(*parsed, "project_id");
            if (ev.projectId.empty()) {
                ev.projectId = jsonString(*parsed, "projectId");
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
        auto checkedRevision = [](const Json& value, bool& overflowed) -> std::optional<std::int64_t> {
            if (!value.is_number_integer()) return std::nullopt;
            if (value.is_number_unsigned()) {
                const auto u = value.get<std::uint64_t>();
                if (!std::in_range<std::int64_t>(u)) {
                    overflowed = true;
                    return std::nullopt;
                }
                return static_cast<std::int64_t>(u);
            }
            return value.get<std::int64_t>();
        };
        bool revisionOverflow = false;
        if (const auto revIt = parsed->find("revision"); revIt != parsed->end()) {
            ev.revision = checkedRevision(*revIt, revisionOverflow);
        }
        if (const auto baseIt = parsed->find("base_revision"); baseIt != parsed->end()) {
            ev.baseRevision = checkedRevision(*baseIt, revisionOverflow);
        } else if (const auto baseCamel = parsed->find("baseRevision"); baseCamel != parsed->end()) {
            ev.baseRevision = checkedRevision(*baseCamel, revisionOverflow);
        }
        if (revisionOverflow) {
            ResourceChangeEvent resync;
            resync.event = EventKind::Resync;
            deliver(std::move(resync));
            return;
        }
        ev.mutationId = jsonString(*parsed, "mutation_id");
        if (ev.mutationId.empty()) {
            ev.mutationId = jsonString(*parsed, "mutationId");
        }
        if (const auto deltaIt = parsed->find("delta"); deltaIt != parsed->end() && !deltaIt->is_null()) {
            ev.deltaJson = deltaIt->is_string() ? deltaIt->get<std::string>() : deltaIt->dump();
        }
        if (const auto omittedIt = parsed->find("delta_omitted");
            omittedIt != parsed->end() && omittedIt->is_boolean()) {
            ev.deltaOmitted = omittedIt->get<bool>();
        } else if (const auto omittedCamel = parsed->find("deltaOmitted");
                   omittedCamel != parsed->end() && omittedCamel->is_boolean()) {
            ev.deltaOmitted = omittedCamel->get<bool>();
        }
        if (const auto histIt = parsed->find("history"); histIt != parsed->end() && histIt->is_object()) {
            ev.historyJson = histIt->dump();
        }
        if (const auto hintIt = parsed->find("ui_hint"); hintIt != parsed->end() && hintIt->is_object()) {
            ev.uiHintJson = hintIt->dump();
        } else if (const auto hintCamel = parsed->find("uiHint");
                   hintCamel != parsed->end() && hintCamel->is_object()) {
            ev.uiHintJson = hintCamel->dump();
        }

        deliver(std::move(ev));
    }

    void onAttemptClosed(std::uint64_t attemptId) {
        const CallbackThreadGuard cbGuard(shared_from_this());
        {
            std::lock_guard lock(mutex);
            if (attemptId != currentAttemptId) return;
            attemptClosed = true;
            modeReady = false;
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

        if (!endpoint.has_value() || !options.expectedInstance.empty()) {
            return;
        }

        const auto initialBackoff = std::max(std::chrono::milliseconds(10), options.initialBackoff);
        const auto maxBackoff = std::max(initialBackoff, options.maxBackoff);
        auto currentBackoff = initialBackoff;

        for (;;) {
            {
                std::unique_lock lock(mutex);
                cv.wait(lock, [&] { return isTerminatedLocked() || hasLiveSubscribersLocked(); });
                if (isTerminatedLocked()) return;
            }

            // Resolve authorization outside mutex.
            std::string bearerToken;
            std::function<bool()> signedOutCheck;
            if (options.authorizer) {
                Result<Authorization> authResult = Error{Errc::Unauthorized, "authorization failed", {}};
                try {
                    authResult = options.authorizer(stopSource.get_token());
                } catch (const std::exception& ex) {
                    authResult = Error{Errc::Unauthorized, ex.what(), {}};
                } catch (...) {
                    authResult = Error{Errc::Unauthorized, "authorizer threw", {}};
                }
                if (stopSource.stop_requested() || isRevoked() || options.revocationStop.stop_requested()) return;
                if (!authResult) {
                    if (authResult.error().code == Errc::SignedOut) {
                        triggerRevoked();
                        return;
                    }
                    std::unique_lock lock(mutex);
                    if (cv.wait_for(lock, currentBackoff, [&] {
                            return isTerminatedLocked() || !hasLiveSubscribersLocked();
                        })) {
                        if (isTerminatedLocked()) return;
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
                    // Fail closed: exception in signedOut() revokes the session.
                    isOut = true;
                }
                if (isOut) {
                    triggerRevoked();
                    return;
                }
            }

            // Enforce HTTP/WS-only-for-loopback whenever credentials are present (token or egress).
            const bool hasCredentials = !bearerToken.empty() || detail::policyHasCredentials(options.egress);
            if (hasCredentials && !endpoint->allowAuth) {
                return;
            }

            std::uint64_t attemptId = 0;
            {
                std::lock_guard lock(mutex);
                if (isTerminatedLocked() || !hasLiveSubscribersLocked()) {
                    if (isTerminatedLocked()) return;
                    continue;
                }
                attemptId = ++currentAttemptId;
                attemptOpened = false;
                attemptClosed = false;
                openSlot.reset();
                modeReady = false;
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
            // A4R3-1: Mandatory loopback URL + socket peer enforcement on plaintext ws:// with
            // credentials, intersecting any caller EgressPolicy so it can only further restrict.
            if (hasCredentials && endpoint->wsOrigin.starts_with("ws://")) {
                req.egress = detail::applyComposedEgress(net::EgressPolicy::loopbackOnly(), options.egress,
                                                         req.url, req.headers, /*applyCallerHeaders=*/true);
            } else {
                req.egress = options.egress;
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

            std::shared_ptr<net::WebSocket> ws;
            try {
                ws = std::make_shared<net::WebSocket>(
                    testHooks.connectWebSocket
                        ? testHooks.connectWebSocket(std::move(req), std::move(handlers), stopSource.get_token())
                        : (options.client
                               ? options.client->connectWebSocket(std::move(req), std::move(handlers), stopSource.get_token())
                               : net::WebSocket::connect(std::move(req), std::move(handlers), stopSource.get_token())));
            } catch (const std::exception& error) {
                std::fprintf(stderr, "nodetool::session: WebSocket::connect threw: %s\n", error.what());
            } catch (...) {
                std::fprintf(stderr, "nodetool::session: WebSocket::connect threw an unknown exception\n");
            }

            if (!ws || !*ws) {
                {
                    std::lock_guard lock(slot->mutex);
                    slot->closed = true;
                }
                slot->cv.notify_all();
                {
                    std::lock_guard lock(mutex);
                    if (attemptId == currentAttemptId) {
                        attemptClosed = true;
                        openSlot.reset();
                    }
                }
            } else {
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
                            // Fail closed: exception in signedOut() revokes the session.
                            isOut = true;
                        }
                        if (isOut) {
                            triggerRevoked();
                            break;
                        }
                    }
                    std::unique_lock lock(mutex);
                    auto donePred = [&] {
                        return isTerminatedLocked() || attemptClosed || !hasLiveSubscribersLocked();
                    };
                    if (signedOutCheck) {
                        if (cv.wait_for(lock, std::chrono::milliseconds(50), donePred)) break;
                    } else {
                        cv.wait(lock, donePred);
                        break;
                    }
                }
            }

            // Shut down the WebSocket outside all locks so any in-flight handler unwinds cleanly.
            std::shared_ptr<net::WebSocket> toClose;
            {
                std::lock_guard lock(slot->mutex);
                slot->closed = true;
                toClose = std::move(slot->ws);
            }
            slot->cv.notify_all();
            if (toClose && *toClose) {
                const auto wsStatus = toClose->shutdown(Clock::now() + std::chrono::seconds(2));
                if (wsStatus == ShutdownStatus::TimedOut) {
                    // A4R2-5: Track outstanding WS close/join count in State so external shutdown()
                    // never reports Complete while an inline WS callback is still running.
                    {
                        std::lock_guard lock(mutex);
                        ++activeWsJoins;
                    }
                    auto self = shared_from_this();
                    try {
                        std::thread([ws = std::move(toClose), self = std::move(self)]() mutable {
                            struct WsJoinGuard {
                                std::shared_ptr<State> state;
                                explicit WsJoinGuard(std::shared_ptr<State> s) noexcept : state(std::move(s)) {}
                                ~WsJoinGuard() {
                                    {
                                        std::lock_guard lock(state->mutex);
                                        if (state->activeWsJoins > 0) --state->activeWsJoins;
                                    }
                                    state->supervisorDoneCv.notify_all();
                                }
                                WsJoinGuard(const WsJoinGuard&) = delete;
                                WsJoinGuard& operator=(const WsJoinGuard&) = delete;
                                WsJoinGuard(WsJoinGuard&&) = delete;
                                WsJoinGuard& operator=(WsJoinGuard&&) = delete;
                            };
                            const WsJoinGuard joinGuard{std::move(self)};
                            auto localWs = std::move(ws);
                            (void)localWs->shutdown(Clock::time_point::max());
                            localWs.reset();
                        }).detach();
                    } catch (...) {
                        {
                            std::lock_guard lock(mutex);
                            if (activeWsJoins > 0) --activeWsJoins;
                        }
                        supervisorDoneCv.notify_all();
                        if (toClose && *toClose) {
                            (void)toClose->shutdown(Clock::time_point::max());
                        }
                    }
                }
            }

            bool shouldReconnect = false;
            bool openedThisAttempt = false;
            {
                std::lock_guard lock(mutex);
                modeReady = false;
                if (isTerminatedLocked()) return;
                openedThisAttempt = attemptOpened;
                if (hasLiveSubscribersLocked()) {
                    reconnectResyncPending = true;
                    shouldReconnect = true;
                } else {
                    // Clean idle close when all subscribers unsubscribed.
                    reconnectResyncPending = false;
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
                        return isTerminatedLocked() || !hasLiveSubscribersLocked();
                    })) {
                    if (isTerminatedLocked()) return;
                    if (!hasLiveSubscribersLocked()) {
                        reconnectResyncPending = false;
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
    : ResourceChangeFeed(TestHookKey{}, std::move(options), {}) {}

ResourceChangeFeed::ResourceChangeFeed(TestHookKey, ChangeFeedOptions options, detail::ChangeFeedTestHooks hooks)
    : m_state(std::make_shared<State>(std::move(options), std::move(hooks))) {
    m_state->attachRevocationStop();
}

std::unique_ptr<ResourceChangeFeed> detail::createChangeFeedWithTestHooksForTest(
    ChangeFeedOptions options,
    detail::ChangeFeedTestHooks hooks) {
    return std::make_unique<ResourceChangeFeed>(
        ResourceChangeFeed::TestHookKey{}, std::move(options), std::move(hooks));
}

ResourceChangeFeed::~ResourceChangeFeed() {
    try {
        (void)shutdown(Clock::now() + std::chrono::seconds(2));
        // A4R3-12: Directly detach any remaining joinable supervisor thread on owned-thread
        // teardown. supervisorLoop already holds shared_ptr<State> by value, so detach()
        // cannot throw, never leaks/UAFs, and never risks std::terminate.
        std::lock_guard lock(m_state->mutex);
        if (m_state->supervisor.joinable()) {
            m_state->supervisor.detach();
        }
    } catch (const std::exception& error) {
        std::fprintf(stderr, "nodetool::session: ~ResourceChangeFeed shutdown threw: %s\n", error.what());
    } catch (...) {
        std::fprintf(stderr, "nodetool::session: ~ResourceChangeFeed shutdown threw an unknown exception\n");
    }
}

void ResourceChangeFeed::requestStop() { m_state->signalStop(); }

bool ResourceChangeFeed::isOwnedThread(std::thread::id id) const noexcept {
    return m_state->isOwnedThread(id);
}

bool ResourceChangeFeed::useExternalSource() {
    std::lock_guard lock(m_state->mutex);
    if (m_state->externalSource) return true;
    // A pinned session proves the server instance on its own socket. Events fed
    // from another connection would bypass that proof, so a pinned feed refuses.
    if (!m_state->options.expectedInstance.empty()) return false;
    if (m_state->supervisorRunning || m_state->supervisor.joinable()) return false;
    m_state->externalSource = true;
    return true;
}

void ResourceChangeFeed::deliver(ResourceChangeEvent event) {
    {
        std::lock_guard lock(m_state->mutex);
        if (!m_state->externalSource) return;
    }
    if (event.event == EventKind::Resync) {
        m_state->deliverExternalResync();
        return;
    }
    event.resourceType = toLowerAscii(event.resourceType);
    m_state->deliver(std::move(event));
}

void ResourceChangeFeed::deliverResync() { m_state->deliverExternalResync(); }

void ResourceChangeFeed::setOpenProject(std::string projectId) {
    std::shared_ptr<WsSlot> slot;
    std::uint64_t gen = 0;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->openProject == projectId) return;
        m_state->openProject = projectId;
        gen = ++m_state->openProjectGen;
        if (m_state->attemptOpened && !m_state->attemptClosed) slot = m_state->openSlot;
    }
    if (!slot) return;
    if (projectId.empty()) {
        slot->advanceProjectGen(gen);
    } else {
        slot->sendOpenProjectIfReady(gen, openProjectFrame(projectId));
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
    // A4R3-6: Retain State locally BEFORE publishing the subscriber so a WS callback that
    // destroys the last ResourceChangeFeed owner cannot UAF before cv.notify_all() / drain.
    auto state = m_state;

    // Pinned sessions refuse unauthenticated /ws upgrade so bearer tokens are never exposed
    // to an unverified server instance. An external source opens no socket.
    {
        std::lock_guard lock(state->mutex);
        if (!state->externalSource && !state->options.expectedInstance.empty()) {
            return {};
        }
    }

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
            if (auto live = feed.lock()) {
                live->unsubscribe(id);
            }
        }
        std::weak_ptr<State> feed;
        std::uint64_t id = 0;
    };

    std::shared_ptr<void> lifetime;
    std::shared_ptr<SubscriberRecord> immediateResyncRecord;
    {
        std::lock_guard lock(state->mutex);
        if (state->isTerminatedLocked()) {
            return {};
        }
        const std::uint64_t id = state->nextSubscriberId++;
        auto guard = std::make_shared<SubscriptionGuard>(state, id);
        auto record = std::make_shared<SubscriberRecord>();
        record->id = id;
        record->resourceTypes = std::move(resourceTypes);
        record->receiver = std::move(on);
        record->callback = std::move(fn);
        record->lifetime = guard;
        record->revoked = state->revoked;
        record->feedStop = state->stopSource.get_token();
        record->revocationStop = state->options.revocationStop;
        if (state->modeReady) {
            record->initialResyncSent = true;
            // A4R2-13: Prime pendingResync BEFORE publishing into subscribers so an inline
            // receiver always observes Resync before any concurrent incoming resource_change.
            {
                std::lock_guard qLock(record->queueMutex);
                record->pendingResync = true;
            }
            immediateResyncRecord = record;
        }
        state->subscribers.push_back(std::move(record));
        lifetime = std::move(guard);

        // Start the supervisor thread lazily on first subscription. An external source owns the socket.
        if (!state->externalSource && !state->supervisorRunning && !state->supervisor.joinable()) {
            state->supervisorRunning = true;
            state->supervisor = std::thread([state] { state->supervisorLoop(); });
        }
    }
    state->cv.notify_all();
    if (immediateResyncRecord) {
        immediateResyncRecord->scheduleDrain();
    }
    return Subscription(std::move(lifetime));
}

ShutdownStatus ResourceChangeFeed::shutdown(Clock::time_point deadline) {
    auto state = m_state;
    const auto selfId = std::this_thread::get_id();
    if (state->isOwnedThread(selfId)) {
        state->signalStop();
        return ShutdownStatus::Complete;
    }

    // Signal stop outside m_shutdownMutex.
    state->signalStop();

    std::unique_lock shutdownLock(m_shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    state->signalStop();

    std::thread toJoin;
    bool drained = false;
    {
        std::unique_lock lock(state->mutex);
        auto drainedPred = [&] { return !state->supervisorRunning && state->activeWsJoins == 0; };
        if (deadline == Clock::time_point::max()) {
            state->supervisorDoneCv.wait(lock, drainedPred);
            drained = true;
        } else {
            drained = state->supervisorDoneCv.wait_until(lock, deadline, drainedPred);
        }
        if (!state->supervisorRunning && state->supervisor.joinable()) {
            toJoin = std::move(state->supervisor);
        } else if (state->supervisorRunning && state->supervisor.joinable()) {
            // Supervisor exceeded deadline (e.g. blocked authorizer): detach while it retains State.
            state->supervisor.detach();
        }
    }
    if (toJoin.joinable()) {
        toJoin.join();
    }
    return drained ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
}

} // namespace nodetool::session
