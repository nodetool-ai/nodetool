#include "nodetool/daemon/client.h"

#include "discovery.h"
#include "nodetool/daemon/generic_ops.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/frame.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <exception>
#include <fstream>
#include <map>
#include <mutex>
#include <optional>
#include <sstream>
#include <thread>
#include <utility>

namespace nodetool::daemon {
namespace {

using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;
using FilterKey = std::pair<std::string, std::string>;  // (kind, id)

constexpr std::size_t kRememberedCursors = 256;
constexpr auto kBackoffMin = std::chrono::milliseconds(50);
constexpr auto kBackoffMax = std::chrono::milliseconds(2000);

// How the client treats an in-flight request when the connection is lost (4.10).
enum class Repeat : std::uint8_t { Read, Save, Import, Write, Internal };

// Only the named reads and idempotent writes are sent again. `rows.write` with
// a non-empty `mutationId` is safe to repeat; `rows.write` without one,
// `sql.exec`, `sql.batch`, `sql.tx.*`, `sql.query` with a `txId`, `rows.put`,
// `rows.patch`, `rows.batch`, and any method this list does not name complete
// with `outcome_unknown`.
bool hasNonEmptyStringField(const Json& obj, std::string_view key) {
    if (!obj.is_object()) return false;
    const auto it = obj.find(key);
    return it != obj.end() && it->is_string() && !it->get_ref<const std::string&>().empty();
}

struct RowsWriteClassification {
    std::optional<Error> error;
    bool hasMutationId = false;
};

// Matches daemon.cpp::acceptRowsWrite body precedence: a non-empty payload is
// the entire write body; only an empty payload falls back to request.params.
// Rejects inconsistent header vs payload mutationId locally.
RowsWriteClassification classifyRowsWrite(const Json& params, const Bytes& payload) {
    const auto view = payload.view();
    const bool headerHasKey = params.is_object() && params.contains("mutationId");
    const Json headerVal = headerHasKey ? params.at("mutationId") : Json(nullptr);

    if (view.empty()) {
        return {std::nullopt, hasNonEmptyStringField(params, "mutationId")};
    }

    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    const Json body = Json::parse(std::string_view(reinterpret_cast<const char*>(view.data()), view.size()), nullptr, false);
    if (!body.is_object()) {
        if (headerHasKey && !headerVal.is_null()) {
            return {Error{Errc::Invalid, "rows.write header mutationId does not match non-object payload", "mutationId"}, false};
        }
        return {std::nullopt, false};
    }

    const bool bodyHasKey = body.contains("mutationId");
    const Json bodyVal = bodyHasKey ? body.at("mutationId") : Json(nullptr);
    if (headerHasKey) {
        if (headerVal.is_null()) {
            if (bodyHasKey && !bodyVal.is_null()) {
                return {Error{Errc::Invalid, "rows.write header mutationId is null while payload sets mutationId", "mutationId"}, false};
            }
        } else if (!bodyHasKey || bodyVal != headerVal) {
            return {Error{Errc::Invalid, "rows.write header mutationId does not match payload mutationId", "mutationId"}, false};
        }
    }
    return {std::nullopt, hasNonEmptyStringField(body, "mutationId")};
}

Repeat repeatOf(std::string_view method, const Json& params) {
    if (method == "assets.import") return Repeat::Import;
    if (method == "sql.query") return hasNonEmptyStringField(params, "txId") ? Repeat::Write : Repeat::Read;
    if (method == "documents.load" || method == "daemon.status" || method == "secrets.list" ||
        method == "secrets.get" || method == "assets.localPath" || method == "projects.documentByFile" ||
        method == "workspaces.folders" || method == "rows.get" || method == "rows.getMany" ||
        method == "rows.list" || method == "rows.loadDocument" || method == "triggers.listByWorkflow" ||
        method == "triggers.running" || method == "jobs.triggersRunning") {
        return Repeat::Read;
    }
    return Repeat::Write;
}

template<class T> Op<T> failedOp(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

Error connectionChanged() {
    return Error{Errc::Offline, "the pinned daemon connection is no longer active", "connection_changed", false};
}

bool sameCursor(const std::optional<wire::Cursor>& a, const std::optional<wire::Cursor>& b) {
    if (!a || !b) return !a && !b;
    return a->epoch == b->epoch && a->seq == b->seq;
}

wire::ChangeEvent resyncEvent(const std::string& kind) {
    wire::ChangeEvent event;
    event.kind = kind;
    event.change = wire::Change::Resync;
    return event;
}

} // namespace

// Thread-safe: `mutex` guards every field below it. The fields above it are
// immutable after connect, or atomic. The IO thread alone owns the socket and
// the frame decoder, as locals of run().
struct Client::State : std::enable_shared_from_this<Client::State> {
    using EventFn = std::shared_ptr<const std::function<void(const wire::ChangeEvent&)>>;

    struct Pending {
        std::uint64_t localId = 0;
        std::string method;
        Json params;
        Bytes payload;
        Priority priority = Priority::Default;
        Repeat repeat = Repeat::Write;
        std::vector<std::string> requireCapabilities;
        std::optional<std::uint64_t> connectionGeneration;
        Clock::time_point deadline;
        Completion<Reply> done;
        // Internal requests (subscribe, unsubscribe): runs on the IO thread, outside the mutex.
        std::function<void(State&, Result<Reply>)> internal;
        std::uint64_t wireId = 0;  // 0: waiting for credit or for a connection
        bool everSent = false;     // true once transmitted on any connection
        bool finished = false;     // the Op has its result. The id still holds credit.
        bool resent = false;       // an assets.import that was sent a second time (4.10)
        // The stop registration of the caller's Op. It dies outside the mutex:
        // its destructor waits for a callback that takes the mutex.
        std::shared_ptr<void> cancelHook;
    };

    struct Watcher {
        std::uint64_t id = 0;
        std::weak_ptr<Receiver> on;
        EventFn fn;
        std::weak_ptr<void> life;
        // The cursor this watcher remembered when it joined a subscribe that had no answer yet.
        std::optional<wire::Cursor> joined;
        bool joinedPending = false;
    };

    struct Filter {
        std::vector<Watcher> watchers;
        std::uint64_t wireSub = 0;  // 0: no daemon subscription yet
        bool requested = false;     // a subscribe request is in flight
        bool firstAnswer = true;    // the first subscribe of this filter has no answer yet
        std::optional<wire::Cursor> applied;
        std::optional<wire::Cursor> sentSince;
    };

    // One event for one watcher, posted after the mutex is released.
    struct Delivery {
        std::weak_ptr<Receiver> on;
        EventFn fn;
        std::weak_ptr<void> life;
        wire::ChangeEvent event;
    };

    ConnectOptions options;
    transport::Endpoint endpoint;
    wire::Hello hello;
    transport::WakePipe wakePipe;
    std::atomic<bool> stop{false};
    // Thread-safe: mutex guards active, pumping, and queue.
    // Shared ownership: release callbacks may run after Client::State begins tearing down.
    struct MessageCreateGate : std::enable_shared_from_this<MessageCreateGate> {
        std::mutex mutex;
        bool active = false;
        bool pumping = false;
        std::deque<std::function<void(std::function<void()>)>> queue;
        std::string lastCreatedAt;

        std::string floor(std::string_view candidate) {
            std::lock_guard lock(mutex);
            if (!candidate.empty() && candidate > lastCreatedAt) {
                lastCreatedAt.assign(candidate);
            }
            return lastCreatedAt;
        }

        void enqueue(std::function<void(std::function<void()>)> task) {
            std::unique_lock lock(mutex);
            queue.push_back(std::move(task));
            pumpLocked(lock);
        }

        void onDone() {
            std::unique_lock lock(mutex);
            active = false;
            pumpLocked(lock);
        }

        void pumpLocked(std::unique_lock<std::mutex>& lock) {
            if (pumping) return;
            pumping = true;
            auto keepAlive = shared_from_this();
            while (!active && !queue.empty()) {
                auto task = std::move(queue.front());
                queue.pop_front();
                if (!task) continue;
                active = true;
                lock.unlock();
                std::shared_ptr<std::atomic<bool>> released;
                try {
                    // Shared ownership: both the release callback and catch path guard one-shot release.
                    released = std::make_shared<std::atomic<bool>>(false);
                    auto release = [weak = weak_from_this(), released]() {
                        if (released->exchange(true, std::memory_order_acq_rel)) return;
                        if (auto self = weak.lock()) self->onDone();
                    };
                    task(std::move(release));
                } catch (const std::exception& error) {
                    std::fprintf(stderr, "nodetool::daemon: MessageCreateGate task threw: %s\n", error.what());
                    const bool claimed = !released || !released->exchange(true, std::memory_order_acq_rel);
                    lock.lock();
                    if (claimed) active = false;
                    continue;
                } catch (...) {
                    std::fprintf(stderr, "nodetool::daemon: MessageCreateGate task threw an unknown exception\n");
                    const bool claimed = !released || !released->exchange(true, std::memory_order_acq_rel);
                    lock.lock();
                    if (claimed) active = false;
                    continue;
                }
                lock.lock();
            }
            pumping = false;
        }
    };

    std::atomic<std::uint64_t> launches{0};
    std::shared_ptr<MessageCreateGate> messageCreateGate = std::make_shared<MessageCreateGate>();
    std::atomic<std::thread::id> ioThreadId{};

    mutable std::mutex mutex;
    std::condition_variable ioEnded;
    bool ioDone = false;
    bool shutdownCalled = false;
    std::thread io;
    wire::Welcome welcome;
    bool connected = false;
    std::uint64_t nextLocalId = 1;
    std::uint64_t nextWireId = 1;
    std::map<std::uint64_t, Pending> pending;          // by localId
    std::map<std::uint64_t, std::uint64_t> open;       // wireId -> localId, ids that hold credit
    std::uint64_t openBytes = 0;
    std::deque<std::vector<std::byte>> outbound;       // encoded frames, written by the IO thread
    std::size_t outboundOffset = 0;
    std::map<FilterKey, Filter> filters;
    std::map<std::uint64_t, FilterKey> subs;           // daemon subscription id -> filter
    std::uint64_t nextWatcherId = 1;
    std::map<FilterKey, wire::Cursor> cursors;         // remembered read cursors (4.6)
    std::deque<FilterKey> cursorOrder;
    std::uint64_t connects = 0;
    std::uint64_t resubscribes = 0;
    std::shared_ptr<Lane> workLane;  // lazily created for off-IO-thread file I/O; guarded by mutex

    std::shared_ptr<Lane> ensureWorkLane() {
        std::lock_guard lock(mutex);
        if (shutdownCalled || stop.load()) return nullptr;
        if (!workLane) workLane = std::make_shared<Lane>(1);
        return workLane;
    }

    bool onIoThread() const noexcept { return ioThreadId.load() == std::this_thread::get_id(); }
    void wakeIo() const noexcept { transport::wake(wakePipe.write.get()); }

    // ---- requests -------------------------------------------------------

    Op<Reply> call(std::string method, Json params, Bytes payload, CallOptions callOptions) {
        Completion<Reply> done;
        auto op = done.operation();
        std::optional<Error> validationError;
        Repeat repeat = Repeat::Write;
        if (method == "rows.write") {
            auto classified = classifyRowsWrite(params, payload);
            if (classified.error) validationError = std::move(*classified.error);
            else repeat = classified.hasMutationId ? Repeat::Save : Repeat::Write;
        } else {
            repeat = repeatOf(method, params);
        }
        std::uint64_t localId = 0;
        {
            std::lock_guard lock(mutex);
            if (shutdownCalled || stop.load()) {
                done.complete(Error{Errc::Cancelled, "the daemon client is shut down", {}});
                return op;
            }
            if (validationError) {
                done.complete(std::move(*validationError));
                return op;
            }
            if (callOptions.connectionGeneration && (!connected || *callOptions.connectionGeneration != connects)) {
                done.complete(connectionChanged());
                return op;
            }
            if (connected) {
                if (const auto missing = missingCapabilityLocked(callOptions.requireCapabilities)) {
                    done.complete(Error{Errc::Unsupported,
                                        "the daemon does not advertise required capability " + *missing, *missing, false});
                    return op;
                }
            }
            if (payload.size() > welcome.limits.maxPayloadBytes) {
                done.complete(Error{Errc::Invalid, "the payload is above the daemon's limit of " +
                                                       std::to_string(welcome.limits.maxPayloadBytes) + " bytes",
                                    "too_large"});
                return op;
            }
            Pending entry;
            entry.localId = localId = nextLocalId++;
            entry.repeat = callOptions.connectionGeneration ? Repeat::Write : repeat;
            entry.connectionGeneration = callOptions.connectionGeneration;
            entry.requireCapabilities = std::move(callOptions.requireCapabilities);
            auto timeout = callOptions.timeout;
            if (timeout.count() <= 0) {
                timeout = (method == "assets.import" || method == "assets.replaceBytes" || method == "rows.write" ||
                           method == "assets.copyToProject" || method == "assets.moveToProject" ||
                           method == "assets.collectLinked" || method == "assets.rescan")
                              ? options.saveTimeout
                              : options.requestTimeout;
            }
            entry.deadline = Clock::now() + timeout;
            entry.method = std::move(method);
            entry.params = std::move(params);
            entry.payload = std::move(payload);
            entry.priority = callOptions.priority;
            entry.done = done;
            pending.emplace(localId, std::move(entry));
        }
        // Registered outside the mutex: a token that is already stopped runs the callback here.
        using Hook = std::stop_callback<std::function<void()>>;
        auto hook = std::make_shared<Hook>(done.stopToken(), std::function<void()>([weak = weak_from_this(), localId] {
            if (auto self = weak.lock()) self->abandon(localId);
        }));
        {
            std::lock_guard lock(mutex);
            if (auto it = pending.find(localId); it != pending.end()) it->second.cancelHook = std::move(hook);
        }
        wakeIo();
        return op;
    }

    // The caller dropped or stopped the Op (4.7, "Abandoned Op").
    void abandon(std::uint64_t localId) {
        std::optional<Pending> dead;
        {
            std::lock_guard lock(mutex);
            auto it = pending.find(localId);
            if (it == pending.end() || it->second.finished) return;
            if (it->second.wireId == 0) {
                dead = std::move(it->second);
                pending.erase(it);
            } else {
                it->second.finished = true;
                (void)enqueueLocked(wire::FrameType::Cancel, wire::toJson(wire::Cancel{it->second.wireId}));
            }
        }
        if (dead) dead->done.complete(Error{Errc::Cancelled, "operation cancelled", {}});
        wakeIo();
    }

    Result<void> enqueueLocked(wire::FrameType type, Json header, std::span<const std::byte> payload = {}) {
        if (!connected) return Error{Errc::Offline, "the daemon client is not connected", {}, true};
        wire::Frame frame{type, std::move(header), std::vector<std::byte>(payload.begin(), payload.end())};
        auto encoded = wire::encodeFrame(frame, wire::FrameBounds::afterWelcome(welcome.limits.maxPayloadBytes));
        if (!encoded) {
            const std::string subject =
                (encoded.error().code == wire::FrameErrc::FrameTooLong || encoded.error().code == wire::FrameErrc::HeaderTooLong)
                    ? "too_large"
                    : "protocol";
            return Error{Errc::Invalid, encoded.error().message, subject, false};
        }
        outbound.push_back(std::move(encoded).value());
        return {};
    }

    std::optional<std::string> missingCapabilityLocked(const std::vector<std::string>& required) const {
        for (const auto& cap : required) {
            if (std::find(welcome.capabilities.begin(), welcome.capabilities.end(), cap) == welcome.capabilities.end()) {
                return cap;
            }
        }
        return std::nullopt;
    }

    static void completeRejected(std::vector<std::pair<Pending, Error>> rejected) {
        for (auto& [entry, err] : rejected) {
            if (!entry.finished && entry.repeat != Repeat::Internal) entry.done.complete(std::move(err));
        }
    }

    // Sends waiting requests while the credits of 4.7 allow it. IO thread, under the mutex.
    // Returns any requests rejected for expiration, missing required capabilities, or frame
    // encoding failures so the caller completes them after releasing the mutex.
    std::vector<std::pair<Pending, Error>> pumpLocked() {
        std::vector<std::pair<Pending, Error>> rejected;
        const auto now = Clock::now();
        // FS-18: expire overdue unsent requests before assigning wireId or dispatching
        // them (for example after a blocking discover/reconnect).
        for (auto it = pending.begin(); it != pending.end();) {
            Pending& entry = it->second;
            if (entry.wireId == 0 && !entry.finished && entry.repeat != Repeat::Internal && now >= entry.deadline) {
                rejected.emplace_back(std::move(entry), Error{Errc::Timeout, "the daemon did not answer in time", {}});
                it = pending.erase(it);
            } else {
                ++it;
            }
        }
        while (connected) {
            Pending* best = nullptr;
            std::uint64_t bestId = 0;
            for (auto& [id, entry] : pending) {
                if (entry.wireId != 0 || entry.finished) continue;
                if (best == nullptr || entry.priority < best->priority) {
                    best = &entry;
                    bestId = id;
                }
            }
            if (best == nullptr) break;
            if (best->connectionGeneration && *best->connectionGeneration != connects) {
                rejected.emplace_back(std::move(*best), connectionChanged());
                pending.erase(bestId);
                continue;
            }
            if (!best->requireCapabilities.empty()) {
                if (const auto missing = missingCapabilityLocked(best->requireCapabilities)) {
                    Error err = (best->everSent && best->repeat != Repeat::Read)
                                    ? Error{Errc::Offline,
                                            "the connection was lost and the reconnected daemon does not advertise "
                                            "required capability " +
                                                *missing,
                                            "outcome_unknown", false}
                                    : Error{Errc::Unsupported,
                                            "the daemon does not advertise required capability " + *missing, *missing,
                                            false};
                    auto it = pending.find(bestId);
                    if (it != pending.end()) {
                        rejected.emplace_back(std::move(it->second), std::move(err));
                        pending.erase(it);
                    }
                    continue;
                }
            }
            if (open.size() >= welcome.limits.maxRequests) break;
            // The last credit is kept for an Interactive request. A request can
            // wait in the daemon without limit, such as a secrets.get while the
            // master key waits for a keychain prompt, and an Interactive call
            // must still go out. `best` has the most urgent priority that waits.
            if (best->priority != Priority::Interactive && welcome.limits.maxRequests > 1 &&
                open.size() + 1 == welcome.limits.maxRequests) {
                break;
            }
            if (!open.empty() && openBytes + best->payload.size() > welcome.limits.maxInboundBytes) break;
            // FS-19: encode BEFORE reserving wireId/open/openBytes so frame encoding errors
            // fail the Pending entry immediately without permanently leaking request credits.
            const std::uint64_t candidateWireId = nextWireId;
            wire::Request request{candidateWireId, best->method, best->priority, best->params};
            auto enqueued = enqueueLocked(wire::FrameType::Request, wire::toJson(request), best->payload.view());
            if (!enqueued) {
                Error err = (best->everSent && best->repeat != Repeat::Read)
                                ? Error{Errc::Offline,
                                        "the connection was lost and the request cannot be encoded for the reconnected daemon: " +
                                            enqueued.error().message,
                                        "outcome_unknown", false}
                                : enqueued.error();
                auto it = pending.find(bestId);
                if (it != pending.end()) {
                    rejected.emplace_back(std::move(it->second), std::move(err));
                    pending.erase(it);
                }
                continue;
            }
            nextWireId = candidateWireId + 1;
            best->wireId = candidateWireId;
            best->everSent = true;
            open.emplace(best->wireId, best->localId);
            openBytes += best->payload.size();
        }
        return rejected;
    }

    // ---- cursors and the feed (4.6) --------------------------------------

    void rememberLocked(const FilterKey& key, wire::Cursor cursor) {
        auto it = cursors.find(key);
        if (it != cursors.end()) {
            // A second load keeps the smaller seq. A new epoch replaces the entry.
            if (it->second.epoch != cursor.epoch || cursor.seq < it->second.seq) it->second = std::move(cursor);
            return;
        }
        cursors.emplace(key, std::move(cursor));
        cursorOrder.push_back(key);
        while (cursorOrder.size() > kRememberedCursors) {
            cursors.erase(cursorOrder.front());
            cursorOrder.pop_front();
        }
    }

    std::optional<wire::Cursor> takeCursorLocked(const FilterKey& key) {
        auto it = cursors.find(key);
        if (it == cursors.end()) return std::nullopt;
        wire::Cursor cursor = std::move(it->second);
        cursors.erase(it);
        cursorOrder.erase(std::remove(cursorOrder.begin(), cursorOrder.end(), key), cursorOrder.end());
        return cursor;
    }

    void rememberReplyLocked(const Pending& entry, const Json& result) {
        if (!result.is_object() || !entry.params.is_object()) return;
        const auto cursorIt = result.find("cursor");
        if (cursorIt == result.end()) return;
        auto cursor = wire::parseCursor(*cursorIt);
        if (!cursor) return;
        const auto kind = entry.params.find("kind");
        if (kind == entry.params.end() || !kind->is_string()) return;
        std::string id;
        if (entry.method != "rows.list") {
            const auto idIt = entry.params.find("id");
            if (idIt == entry.params.end() || !idIt->is_string()) return;
            id = idIt->get<std::string>();
        }
        rememberLocked({kind->get<std::string>(), std::move(id)}, std::move(cursor).value());
    }

    void subscribeLocked(const FilterKey& key, Filter& filter, std::optional<wire::Cursor> since) {
        filter.requested = true;
        filter.sentSince = since;
        wire::SubscribeParams params;
        params.kinds = {key.first};
        if (!key.second.empty()) params.id = key.second;
        params.since = std::move(since);
        Pending entry;
        entry.localId = nextLocalId++;
        entry.method = "changes.subscribe";
        entry.params = wire::toJson(params);
        entry.priority = Priority::Interactive;
        entry.repeat = Repeat::Internal;
        entry.deadline = Clock::now() + options.requestTimeout;
        // An init capture is not const, so the closure moves without a copy that can throw.
        entry.internal = [key = FilterKey(key)](State& self, Result<Reply> reply) { self.subscribed(key, std::move(reply)); };
        pending.emplace(entry.localId, std::move(entry));
    }

    void unsubscribeLocked(std::uint64_t sub) {
        Pending entry;
        entry.localId = nextLocalId++;
        entry.method = "changes.unsubscribe";
        entry.params = wire::toJson(wire::UnsubscribeParams{sub});
        entry.repeat = Repeat::Internal;
        entry.deadline = Clock::now() + options.requestTimeout;
        entry.internal = [](State&, const Result<Reply>&) {};
        pending.emplace(entry.localId, std::move(entry));
    }

    static void deliver(std::vector<Delivery> deliveries) {
        for (auto& delivery : deliveries) {
            auto on = delivery.on.lock();
            if (!on) continue;
            on->post([life = std::move(delivery.life), fn = std::move(delivery.fn), event = std::move(delivery.event)] {
                if (auto alive = life.lock()) (*fn)(event);
            });
        }
    }

    // The answer to a subscribe request. IO thread, outside the mutex.
    void subscribed(const FilterKey& key, Result<Reply> reply) {
        std::vector<Delivery> deliveries;
        {
            std::lock_guard lock(mutex);
            auto it = filters.find(key);
            auto result = reply ? wire::parseSubscribeResult(reply.value().result)
                                : Result<wire::SubscribeResult>(reply.error());
            if (it == filters.end()) {
                // The last watcher left while the request ran.
                if (result) unsubscribeLocked(result.value().sub);
                return;
            }
            Filter& filter = it->second;
            filter.requested = false;
            if (!result) return;  // The next reconnect subscribes again.
            const wire::SubscribeResult& answer = result.value();
            filter.wireSub = answer.sub;
            subs[answer.sub] = key;
            const bool replay = !answer.resync && filter.sentSince.has_value();
            filter.applied = wire::Cursor{answer.epoch, replay ? filter.sentSince->seq : answer.head};
            for (auto& watcher : filter.watchers) {
                bool resync = answer.resync;
                if (watcher.joinedPending) {
                    // A later watcher of a filter that had no answer yet.
                    resync = resync || !sameCursor(watcher.joined, filter.sentSince) || !filter.sentSince;
                    watcher.joinedPending = false;
                    watcher.joined.reset();
                } else if (filter.firstAnswer && !filter.sentSince) {
                    // No remembered cursor: the new watcher reloads.
                    resync = true;
                }
                if (resync) deliveries.push_back({watcher.on, watcher.fn, watcher.life, resyncEvent(key.first)});
            }
            filter.firstAnswer = false;
        }
        deliver(std::move(deliveries));
    }

    // One `event` frame. IO thread, outside the mutex.
    void onEvent(const wire::EventFrame& frame) {
        std::vector<Delivery> deliveries;
        std::vector<std::pair<Pending, Error>> rejected;
        {
            std::lock_guard lock(mutex);
            const auto subIt = subs.find(frame.sub);
            if (subIt == subs.end()) return;  // An old subscription id: dropped.
            const FilterKey key = subIt->second;
            Filter& filter = filters[key];
            const bool baseline = frame.event && frame.event->change == wire::Change::Resync && frame.event->id.empty();
            if (!baseline && (!filter.applied || frame.prev != filter.applied->seq)) {
                // The chain broke: replace the subscription with the applied cursor.
                subs.erase(subIt);
                unsubscribeLocked(frame.sub);
                filter.wireSub = 0;
                ++resubscribes;
                subscribeLocked(key, filter, filter.applied);
                rejected = pumpLocked();
            } else {
                if (filter.applied) filter.applied->seq = frame.seq;
                if (frame.event) {
                    for (const auto& watcher : filter.watchers) {
                        deliveries.push_back({watcher.on, watcher.fn, watcher.life, *frame.event});
                    }
                }
            }
        }
        completeRejected(std::move(rejected));
        deliver(std::move(deliveries));
    }

    Subscription watch(std::string kind, std::string id, std::shared_ptr<Receiver> on,
                       std::function<void(const wire::ChangeEvent&)> fn);
    void unwatch(const FilterKey& key, std::uint64_t watcherId);

    // ---- IO thread --------------------------------------------------------

    static void run(std::shared_ptr<State> self, detail::Connected first);
    void adopt(const detail::Connected& session);
    // `violation`: the daemon broke the framing or sent a header that does not parse (4.2).
    void dropConnection(const Error& reason, bool violation);
    void expire();
    void failAll(const Error& error);
    bool wantsConnection();
};

namespace {

// The lifetime of one watcher. Its end removes the watcher and, with the last
// one of a filter, the daemon subscription. Any thread.
struct WatchLife {
    std::weak_ptr<Client::State> state;
    FilterKey key;
    std::uint64_t watcherId = 0;
    WatchLife(std::weak_ptr<Client::State> s, FilterKey k, std::uint64_t id)
        : state(std::move(s)), key(std::move(k)), watcherId(id) {}
    WatchLife(const WatchLife&) = delete;
    WatchLife& operator=(const WatchLife&) = delete;
    ~WatchLife() {
        try {
            if (auto self = state.lock()) self->unwatch(key, watcherId);
        } catch (...) {
            // A destructor must not throw. The watcher stays until the connection ends.
            watcherId = 0;
        }
    }
};

} // namespace

Subscription Client::State::watch(std::string kind, std::string id, std::shared_ptr<Receiver> on,
                                  std::function<void(const wire::ChangeEvent&)> fn) {
    if (!on || !fn) return {};
    FilterKey key{std::move(kind), std::move(id)};
    std::vector<Delivery> deliveries;
    std::shared_ptr<WatchLife> life;
    {
        std::lock_guard lock(mutex);
        if (shutdownCalled) return {};
        Watcher watcher;
        watcher.id = nextWatcherId++;
        watcher.on = on;
        watcher.fn = std::make_shared<const std::function<void(const wire::ChangeEvent&)>>(std::move(fn));
        life = std::make_shared<WatchLife>(weak_from_this(), key, watcher.id);
        watcher.life = life;
        auto remembered = takeCursorLocked(key);
        const bool isNew = !filters.contains(key);
        Filter& filter = filters[key];
        if (isNew) {
            // First watcher of the filter: the remembered cursor is `since`.
            subscribeLocked(key, filter, std::move(remembered));
        } else if (filter.wireSub != 0 && !filter.requested) {
            // Later watcher: silent when its cursor is the applied one, else one Resync for it alone.
            if (!remembered || !sameCursor(remembered, filter.applied)) {
                deliveries.push_back({watcher.on, watcher.fn, watcher.life, resyncEvent(key.first)});
            }
        } else {
            watcher.joinedPending = true;
            watcher.joined = std::move(remembered);
        }
        filter.watchers.push_back(std::move(watcher));
    }
    deliver(std::move(deliveries));
    wakeIo();
    return Subscription(std::move(life));
}

void Client::State::unwatch(const FilterKey& key, std::uint64_t watcherId) {
    // FS-17: destroy removed Watcher callbacks outside `mutex` so a callback owning
    // another Subscription on this Client cannot re-enter unwatch() and self-deadlock.
    std::vector<Watcher> removed;
    bool shouldWake = false;
    {
        std::lock_guard lock(mutex);
        auto it = filters.find(key);
        if (it == filters.end()) return;
        auto& watchers = it->second.watchers;
        auto write = watchers.begin();
        for (auto read = watchers.begin(); read != watchers.end(); ++read) {
            if (read->id == watcherId) {
                removed.push_back(std::move(*read));
            } else {
                if (write != read) *write = std::move(*read);
                ++write;
            }
        }
        watchers.erase(write, watchers.end());
        if (watchers.empty()) {
            if (it->second.wireSub != 0) {
                subs.erase(it->second.wireSub);
                unsubscribeLocked(it->second.wireSub);
            }
            filters.erase(it);
            shouldWake = true;
        }
    }
    removed.clear();
    if (shouldWake) wakeIo();
}

void Client::State::adopt(const detail::Connected& session) {
    std::vector<std::pair<Pending, Error>> rejected;
    {
        std::lock_guard lock(mutex);
        welcome = session.welcome;
        connected = true;
        ++connects;
        nextWireId = 1;
        outbound.clear();
        outboundOffset = 0;
        // Subscribe again with the applied cursor. A new epoch answers resync (4.10).
        for (auto& [key, filter] : filters) {
            if (filter.wireSub == 0 && !filter.requested) subscribeLocked(key, filter, filter.applied ? filter.applied : filter.sentSince);
        }
        rejected = pumpLocked();
    }
    completeRejected(std::move(rejected));
}

// The connection is gone: sort the in-flight requests by the classes of 4.10.
// After a violation of the daemon (4.2) no sent request goes out again: the
// client cannot tell which one the bad frame answered, and a repeat could meet
// the same fault until its deadline. Each fails with Internal and the subject
// "protocol". A request that was not sent yet goes out on the next connection.
void Client::State::dropConnection(const Error& reason, bool violation) {
    std::vector<Pending> ended;
    {
        std::lock_guard lock(mutex);
        connected = false;
        outbound.clear();
        outboundOffset = 0;
        for (const auto& [wireId, localId] : open) {
            auto it = pending.find(localId);
            if (it == pending.end()) continue;
            Pending& entry = it->second;
            if (!violation && !entry.finished && (entry.repeat == Repeat::Read || entry.repeat == Repeat::Save)) {
                entry.wireId = 0;  // Sent again on the next connection.
                continue;
            }
            // An import is sent again once, with the same handle: the daemon tells a repeat by the staged asset id.
            if (!violation && !entry.finished && entry.repeat == Repeat::Import && !entry.resent) {
                entry.resent = true;
                entry.wireId = 0;
                continue;
            }
            ended.push_back(std::move(entry));
            pending.erase(it);
        }
        open.clear();
        openBytes = 0;
        // Unsent subscriptions and connection-pinned requests belong to the old connection too.
        for (auto it = pending.begin(); it != pending.end();) {
            if (it->second.repeat == Repeat::Internal || it->second.connectionGeneration) {
                ended.push_back(std::move(it->second));
                it = pending.erase(it);
            } else {
                ++it;
            }
        }
        subs.clear();
        for (auto& [key, filter] : filters) {
            filter.wireSub = 0;
            filter.requested = false;
        }
    }
    const Error outcome = violation
        ? Error{Errc::Internal, "the NodeTool daemon broke the wire protocol: " + reason.message, "protocol", false}
        : Error{Errc::Offline, "the connection to the NodeTool daemon was lost: " + reason.message, "outcome_unknown", false};
    for (auto& entry : ended) {
        if (entry.finished || entry.repeat == Repeat::Internal) continue;
        entry.done.complete(entry.connectionGeneration && !entry.everSent ? connectionChanged() : outcome);
    }
}

// Completes every request whose deadline passed with Timeout (4.7).
void Client::State::expire() {
    std::vector<Pending> ended;
    const auto now = Clock::now();
    {
        std::lock_guard lock(mutex);
        for (auto it = pending.begin(); it != pending.end();) {
            Pending& entry = it->second;
            if (entry.finished || entry.repeat == Repeat::Internal || now < entry.deadline) {
                ++it;
                continue;
            }
            if (entry.wireId == 0) {
                ended.push_back(std::move(entry));
                it = pending.erase(it);
                continue;
            }
            // The id stays open, and counted, until its response arrives.
            entry.finished = true;
            (void)enqueueLocked(wire::FrameType::Cancel, wire::toJson(wire::Cancel{entry.wireId}));
            Pending copy;
            copy.done = entry.done;
            ended.push_back(std::move(copy));
            ++it;
        }
    }
    for (auto& entry : ended) entry.done.complete(Error{Errc::Timeout, "the daemon did not answer in time", {}});
}

void Client::State::failAll(const Error& error) {
    std::vector<Pending> ended;
    {
        std::lock_guard lock(mutex);
        for (auto& [id, entry] : pending) ended.push_back(std::move(entry));
        pending.clear();
        open.clear();
        openBytes = 0;
    }
    for (auto& entry : ended) {
        if (!entry.finished && entry.repeat != Repeat::Internal) entry.done.complete(error);
    }
}

bool Client::State::wantsConnection() {
    std::lock_guard lock(mutex);
    return !pending.empty() || !filters.empty();
}

void Client::State::run(std::shared_ptr<State> self, detail::Connected first) {
    self->ioThreadId.store(std::this_thread::get_id());
    transport::Fd fd = std::move(first.fd);
    wire::FrameDecoder decoder = std::move(first.decoder);
    bool haveSocket = true;
    auto backoff = kBackoffMin;
    Clock::time_point upgradeConnectOnlyUntil{};
    std::array<std::byte, 65536> buffer{};

    const auto disconnect = [&](const Error& reason, bool violation) {
        fd.reset();
        haveSocket = false;
        self->dropConnection(reason, violation);
    };

    while (!self->stop.load()) {
        self->expire();
        if (!haveSocket) {
            if (!self->wantsConnection()) {
                // Nothing to send and nothing to watch: wait for the next call.
                transport::PollItem idle{self->wakePipe.read.get(), transport::kPollIn, 0};
                (void)transport::pollStreams(std::span(&idle, 1), 1000);
                transport::drainWake(self->wakePipe.read.get());
                continue;
            }
            const bool connectOnly = upgradeConnectOnlyUntil != Clock::time_point{} && Clock::now() < upgradeConnectOnlyUntil;
            detail::DiscoveryInput input{self->options, self->endpoint, self->hello, self->stop, self->launches, connectOnly};
            auto session = detail::discover(input);
            if (self->stop.load()) break;
            if (!session) {
                // D2 and section 8 name another owner or a schema this app cannot
                // use: every waiting request gets that answer. With no daemon
                // yet, the requests keep their deadlines and the client tries
                // again with a growing wait.
                if (!(session.error().code == Errc::Offline && session.error().retryable)) self->failAll(session.error());
                transport::PollItem wait{self->wakePipe.read.get(), transport::kPollIn, 0};
                (void)transport::pollStreams(std::span(&wait, 1), static_cast<int>(backoff.count()));
                transport::drainWake(self->wakePipe.read.get());
                backoff = std::min(backoff * 2, kBackoffMax);
                continue;
            }
            backoff = kBackoffMin;
            upgradeConnectOnlyUntil = {};
            fd = std::move(session.value().fd);
            decoder = std::move(session.value().decoder);
            haveSocket = true;
            self->adopt(session.value());
        }

        bool wantWrite = false;
        int waitMs = 1000;
        std::vector<std::pair<Pending, Error>> rejected;
        {
            std::lock_guard lock(self->mutex);
            rejected = self->pumpLocked();
            wantWrite = !self->outbound.empty();
            const auto now = Clock::now();
            for (const auto& [id, entry] : self->pending) {
                if (entry.finished || entry.repeat == Repeat::Internal) continue;
                const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(entry.deadline - now).count();
                waitMs = static_cast<int>(std::clamp<long long>(left, 0, waitMs));
            }
        }
        completeRejected(std::move(rejected));
        std::array<transport::PollItem, 2> fds{
            {{fd.get(), wantWrite ? transport::pollWith(transport::kPollIn, transport::kPollOut) : transport::kPollIn, 0},
             {self->wakePipe.read.get(), transport::kPollIn, 0}}};
        const int ready = transport::pollStreams(fds, waitMs);
        if (ready < 0) {
            disconnect(Error{Errc::Internal, "poll failed", {}}, false);
            continue;
        }
        if (ready <= 0) continue;
        if (transport::pollHas(fds[1].revents, transport::kPollIn)) transport::drainWake(self->wakePipe.read.get());

        if (transport::pollHas(fds[0].revents, transport::kPollOut)) {
            bool broken = false;
            std::lock_guard lock(self->mutex);
            while (!self->outbound.empty()) {
                const auto& front = self->outbound.front();
                const std::ptrdiff_t n = transport::sendSome(fd.get(), std::span(front).subspan(self->outboundOffset));
                if (n < 0) {
                    broken = n == transport::kIoBroken;
                    break;
                }
                self->outboundOffset += static_cast<std::size_t>(n);
                if (self->outboundOffset == front.size()) {
                    self->outbound.pop_front();
                    self->outboundOffset = 0;
                }
            }
            if (broken) fds[0].revents = transport::pollWith(fds[0].revents, transport::kPollHup);
        }

        if (!transport::pollHas(fds[0].revents, transport::kPollIn) && !transport::pollHas(fds[0].revents, transport::kPollHup) &&
            !transport::pollHas(fds[0].revents, transport::kPollErr)) {
            continue;
        }
        const std::ptrdiff_t n = transport::recvSome(fd.get(), buffer);
        if (n == transport::kIoWouldBlock) continue;
        if (n <= 0) {
            // EOF inside a frame is a transport violation (4.2), not a loss.
            if (const auto finished = decoder.finish(); n == 0 && !finished) {
                disconnect(Error{Errc::Internal, "the daemon ended the stream inside a frame: " + finished.error().message, {}}, true);
            } else {
                disconnect(Error{Errc::Offline, "end of stream", {}}, false);
            }
            continue;
        }
        auto frames = decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
        if (!frames) {
            disconnect(Error{Errc::Internal, "bad frame from the daemon: " + frames.error().message, {}}, true);
            continue;
        }
        for (auto& frame : frames.value()) {
            if (frame.type == wire::FrameType::Response) {
                auto response = wire::parseResponse(frame.header);
                if (!response) {
                    // The id of a bad response cannot be trusted, and it would hold its credit for ever.
                    disconnect(Error{Errc::Internal, "bad response from the daemon: " + response.error().message, {}}, true);
                    break;
                }
                std::optional<Pending> entry;
                std::vector<std::pair<Pending, Error>> rejected;
                {
                    std::lock_guard lock(self->mutex);
                    const auto openIt = self->open.find(response.value().id);
                    if (openIt == self->open.end()) continue;
                    auto it = self->pending.find(openIt->second);
                    self->open.erase(openIt);
                    if (it == self->pending.end()) continue;
                    self->openBytes -= std::min<std::uint64_t>(self->openBytes, it->second.payload.size());
                    entry = std::move(it->second);
                    self->pending.erase(it);
                    if (response.value().ok()) self->rememberReplyLocked(*entry, response.value().result);
                    rejected = self->pumpLocked();
                }
                completeRejected(std::move(rejected));
                if (entry->finished) continue;
                auto& parsed = response.value();
                Result<Reply> result = parsed.error.has_value()
                    ? Result<Reply>(wire::toCoreError(*parsed.error))
                    : Result<Reply>(Reply{std::move(parsed.result), Bytes(std::move(frame.payload))});
                // `not_found` for the handle of a repeated import: the first delivery did not publish (4.8, 4.10).
                if (entry->resent && !result && result.error().code == Errc::NotFound) {
                    result = Error{Errc::Offline, "the connection to the NodeTool daemon was lost before the import was applied",
                                   "not_applied", false};
                }
                if (entry->internal) entry->internal(*self, std::move(result));
                else entry->done.complete(std::move(result));
            } else if (frame.type == wire::FrameType::Event) {
                if (auto event = wire::parseEventFrame(frame.header)) self->onEvent(event.value());
            } else if (frame.type == wire::FrameType::Goodbye) {
                auto goodbye = wire::parseGoodbye(frame.header);
                std::string why = "goodbye";
                if (goodbye) {
                    const wire::Goodbye& bye = goodbye.value();
                    if (bye.error.has_value()) why = bye.error->message;
                    else if (bye.reason.has_value()) {
                        why = *bye.reason;
                        if (*bye.reason == "upgrade") {
                            // Section 6.5: wait 5 s with connect-only retries so the newer app takes the lock first.
                            upgradeConnectOnlyUntil = Clock::now() + std::chrono::seconds(5);
                        }
                    }
                }
                disconnect(Error{Errc::Offline, why, {}}, false);
                break;
            }
        }
    }

    if (haveSocket) {
        // A clean close: the daemon releases the lease at once (4.11).
        auto bye = wire::encodeFrame({wire::FrameType::Goodbye, wire::toJson(wire::Goodbye{std::string("client_exit"), {}}), {}},
                                     wire::FrameBounds::afterWelcome());
        if (bye) (void)transport::sendSome(fd.get(), bye.value());
        fd.reset();
    }
    self->failAll(Error{Errc::Cancelled, "the daemon client is shut down", {}});
    std::shared_ptr<Lane> detachedWork;
    {
        std::lock_guard lock(self->mutex);
        self->connected = false;
        self->ioDone = true;
        // If shutdown() ran from the IO thread (detaching `io`), retire workLane here once IO stops.
        if (!self->io.joinable()) detachedWork = std::move(self->workLane);
    }
    self->ioEnded.notify_all();
    if (detachedWork) (void)detachedWork->shutdown(Clock::now() + std::chrono::seconds(2));
}

// ---- Client ---------------------------------------------------------------

Result<std::shared_ptr<Client>> Client::connect(ConnectOptions options) {
    auto endpoint = transport::endpointFor(options.database);
    if (!endpoint) return endpoint.error();
    auto pipe = transport::makeWakePipe();
    if (!pipe) return pipe.error();
    // Shared with the IO thread and with closures that outlive the Client.
    auto state = std::make_shared<State>();
    if (options.instanceId.empty()) options.instanceId = transport::randomHex32();
    state->endpoint = std::move(endpoint).value();
    state->wakePipe = std::move(pipe).value();
    const std::string daemonVersion = !options.daemonVersion.empty() ? options.daemonVersion : std::string("0.2.2");
    state->hello.client = {options.appName, options.appVersion, transport::selfPid(), daemonVersion};
    state->hello.database = wire::pathUtf8(state->endpoint.database);
    state->hello.instance = options.instanceId;
    state->hello.userId = options.userId;
    state->hello.app.kind = wire::AppIdentity::Kind::Trusted;
    state->hello.app.name = options.appName;
    if (!options.appManifest.empty()) {
        std::ifstream manifest(options.appManifest, std::ios::binary);
        if (!manifest) return Error{Errc::NotFound, "cannot read the app manifest " + wire::pathUtf8(options.appManifest), "appManifest"};
        std::stringstream text;
        text << manifest.rdbuf();
        state->hello.app.kind = wire::AppIdentity::Kind::Mini;
        state->hello.app.id = options.appId;
        state->hello.app.manifestPath = wire::pathUtf8(options.appManifest);
        state->hello.app.manifestHash = wire::sha256Hex(text.str());
    }
    if (!options.projectId.empty()) state->hello.projectId = options.projectId;
    state->hello.want = options.want;
    state->options = std::move(options);

    detail::DiscoveryInput input{state->options, state->endpoint, state->hello, state->stop, state->launches};
    auto session = detail::discover(input);
    if (!session) return session.error();
    state->adopt(session.value());
    {
        std::lock_guard lock(state->mutex);
        state->io = std::thread(&State::run, state, std::move(session).value());
    }
    return std::make_shared<Client>(std::move(state));
}

Client::Client(std::shared_ptr<State> state) : m_state(std::move(state)) {}

Client::~Client() {
    try {
        (void)shutdown(Clock::now() + std::chrono::seconds(2));
    } catch (...) {
        // A destructor must not throw. The IO thread ends when it sees the stop flag.
        m_state->stop.store(true);
    }
}

Op<Reply> Client::call(std::string method, Json params, Bytes payload, CallOptions options) {
    return m_state->call(std::move(method), std::move(params), std::move(payload), options);
}

std::uint64_t Client::connectionGeneration() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->connected ? m_state->connects : 0;
}

Op<Reply> Client::registerDraftAssets(std::uint64_t generation, std::string draftId, std::string kind, Bytes document) {
    CallOptions options;
    options.requireCapabilities.emplace_back(wire::capability::kDraftAssetReferences);
    options.connectionGeneration = generation;
    return call("documents.draft.register", {{"draftId", std::move(draftId)}, {"kind", std::move(kind)}},
                std::move(document), std::move(options));
}

Op<Reply> Client::releaseDraftAssets(std::uint64_t generation, std::string draftId) {
    CallOptions options;
    options.requireCapabilities.emplace_back(wire::capability::kDraftAssetReferences);
    options.connectionGeneration = generation;
    return call("documents.draft.release", {{"draftId", std::move(draftId)}}, {}, std::move(options));
}

Op<SqlQueryResult> Client::sqlQuery(SqlQueryRequest request, CallOptions options) {
    return nodetool::daemon::sqlQuery(*this, std::move(request), options);
}

RawClientAdapter makeRawAdapter(const Client& client) {
    auto weak = std::weak_ptr<Client::State>(client.m_state);
    RawClientAdapter adapter;
    adapter.call = [weak](std::string method, Json params, Bytes payload, CallOptions options) {
        auto state = weak.lock();
        if (!state) return failedOp<Reply>(Error{Errc::Cancelled, "the daemon client is gone", {}});
        return state->call(std::move(method), std::move(params), std::move(payload), std::move(options));
    };
    adapter.supports = [weak](std::string_view capability) {
        auto state = weak.lock();
        if (!state) return false;
        std::lock_guard lock(state->mutex);
        const auto& list = state->welcome.capabilities;
        return std::find(list.begin(), list.end(), capability) != list.end();
    };
    adapter.workLane = [weak]() -> std::shared_ptr<Lane> {
        auto state = weak.lock();
        return state ? state->ensureWorkLane() : nullptr;
    };
    adapter.enqueueMessageCreate = [weak](std::function<void(std::function<void()>)> task) {
        auto state = weak.lock();
        if (!state || !state->messageCreateGate) {
            task([] {});
            return;
        }
        state->messageCreateGate->enqueue(std::move(task));
    };
    adapter.messageCreatedAtFloor = [weak](std::string_view candidate) -> std::string {
        auto state = weak.lock();
        if (!state || !state->messageCreateGate) return {};
        return state->messageCreateGate->floor(candidate);
    };
    adapter.userId = client.m_state->hello.userId;
    adapter.instanceId = client.m_state->hello.instance;
    return adapter;
}

Subscription Client::watch(std::string kind, std::string id, std::shared_ptr<Receiver> on,
                           std::function<void(const wire::ChangeEvent&)> fn) {
    return m_state->watch(std::move(kind), std::move(id), std::move(on), std::move(fn));
}

wire::Welcome Client::welcome() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->welcome;
}

bool Client::supports(std::string_view capability) const {
    std::lock_guard lock(m_state->mutex);
    const auto& list = m_state->welcome.capabilities;
    return std::find(list.begin(), list.end(), capability) != list.end();
}

std::string_view Client::instanceId() const noexcept { return m_state->hello.instance; }
std::string_view Client::userId() const noexcept { return m_state->hello.userId; }
const std::filesystem::path& Client::database() const noexcept { return m_state->endpoint.database; }
bool Client::onIoThread() const noexcept { return m_state->onIoThread(); }
std::shared_ptr<Lane> Client::workLane() const { return m_state->ensureWorkLane(); }

ClientStats Client::stats() const {
    std::lock_guard lock(m_state->mutex);
    ClientStats out;
    out.connects = m_state->connects;
    out.launches = m_state->launches.load();
    out.resubscribes = m_state->resubscribes;
    out.openIds = m_state->open.size();
    for (const auto& [id, entry] : m_state->pending) {
        if (entry.wireId == 0 && entry.repeat != Repeat::Internal) ++out.waiting;
    }
    out.subscriptions = m_state->subs.size();
    return out;
}

ShutdownStatus Client::shutdown(std::chrono::steady_clock::time_point deadline) {
    State& state = *m_state;
    if (state.onIoThread()) {
        // Called from a completion: request the stop and return. The loop
        // ends after the callback, and holds the state itself (11.2).
        std::lock_guard lock(state.mutex);
        state.shutdownCalled = true;
        state.stop.store(true);
        if (state.io.joinable()) state.io.detach();
        return ShutdownStatus::Complete;
    }
    std::vector<State::Pending> ended;
    std::thread io;
    {
        std::lock_guard lock(state.mutex);
        state.shutdownCalled = true;
        for (auto& [id, entry] : state.pending) ended.push_back(std::move(entry));
        state.pending.clear();
        state.open.clear();
        state.openBytes = 0;
        io = std::move(state.io);
    }
    // No completion under the mutex.
    for (auto& entry : ended) {
        if (!entry.finished && entry.repeat != Repeat::Internal) {
            entry.done.complete(Error{Errc::Cancelled, "the daemon client is shut down", {}});
        }
    }
    ended.clear();
    state.stop.store(true);
    state.wakeIo();
    ShutdownStatus status = ShutdownStatus::Complete;
    if (io.joinable()) {
        {
            std::unique_lock lock(state.mutex);
            if (!state.ioEnded.wait_until(lock, deadline, [&state] { return state.ioDone; })) {
                lock.unlock();
                io.detach();
                status = ShutdownStatus::TimedOut;
            }
        }
        if (io.joinable()) io.join();
    }
    std::shared_ptr<Lane> work;
    {
        std::lock_guard lock(state.mutex);
        work = std::move(state.workLane);
    }
    if (work) {
        if (work->shutdown(deadline) == ShutdownStatus::TimedOut) status = ShutdownStatus::TimedOut;
    }
    return status;
}

Op<RowsWriteReply> rowsWrite(Client& client, RowsWriteRequest request, CallOptions options) {
    Json body = Json::object();
    Json params = Json::object();
    if (!request.mutationId.empty()) {
        body["mutationId"] = request.mutationId;
        params["mutationId"] = request.mutationId;
    }
    if (!request.writerId.empty()) body["writerId"] = std::move(request.writerId);
    if (!request.ops.is_null() && !request.ops.empty()) body["ops"] = std::move(request.ops);
    if (!request.files.is_null() && !request.files.empty()) body["files"] = std::move(request.files);
    if (!request.events.is_null() && !request.events.empty()) body["events"] = std::move(request.events);

    const std::string encoded = body.dump();
    std::vector<std::byte> bytes(encoded.size());
    if (!encoded.empty()) std::memcpy(bytes.data(), encoded.data(), encoded.size());

    Completion<RowsWriteReply> out;
    auto op = out.operation();
    documents::detail::link(client.call("rows.write", std::move(params), Bytes(std::move(bytes)), options), out,
                            [](Result<Reply> reply, const Completion<RowsWriteReply>& done) {
                                if (!reply) {
                                    done.complete(reply.error());
                                    return;
                                }
                                RowsWriteReply parsed;
                                const Reply& value = reply.value();
                                if (value.result.is_object()) parsed.replayed = value.result.value("replayed", false);
                                const auto view = value.payload.view();
                                if (!view.empty()) {
                                    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
                                    const Json json = Json::parse(std::string_view(reinterpret_cast<const char*>(view.data()), view.size()),
                                                                  nullptr, false);
                                    if (json.is_discarded() || !json.is_object()) {
                                        done.complete(Error{Errc::Corrupt, "rows.write payload is not a JSON object", {}});
                                        return;
                                    }
                                    if (const auto it = json.find("results"); it != json.end() && it->is_array()) {
                                        parsed.results = *it;
                                    }
                                }
                                done.complete(std::move(parsed));
                            });
    return op;
}

Op<SqlQueryResult> sqlQuery(Client& client, SqlQueryRequest request, CallOptions options) {
    Json params = {{"sql", std::move(request.sql)}};
    if (!request.params.is_null() && (!request.params.is_array() || !request.params.empty())) {
        params["params"] = std::move(request.params);
    }
    if (!request.txId.empty()) params["txId"] = std::move(request.txId);
    if (!request.database.empty()) params["database"] = std::move(request.database);

    Completion<SqlQueryResult> out;
    auto op = out.operation();
    documents::detail::link(
        client.call("sql.query", std::move(params), {}, options), out,
        [](Result<Reply> reply, const Completion<SqlQueryResult>& done) {
            if (!reply) {
                done.complete(reply.error());
                return;
            }
            const Reply& value = reply.value();
            if (!value.result.is_object()) {
                done.complete(Error{Errc::Corrupt, "sql.query reply result is not a JSON object", {}});
                return;
            }
            const auto colsIt = value.result.find("columns");
            if (colsIt == value.result.end() || !colsIt->is_array()) {
                done.complete(Error{Errc::Corrupt, "sql.query reply has no columns array", {}});
                return;
            }
            SqlQueryResult parsed;
            parsed.columns.reserve(colsIt->size());
            for (const auto& col : *colsIt) {
                if (!col.is_string()) {
                    done.complete(Error{Errc::Corrupt, "sql.query column name is not a string", {}});
                    return;
                }
                parsed.columns.push_back(col.get<std::string>());
            }
            const auto view = value.payload.view();
            if (!view.empty()) {
                // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
                const Json json = Json::parse(
                    std::string_view(reinterpret_cast<const char*>(view.data()), view.size()), nullptr, false);
                if (json.is_discarded() || !json.is_array()) {
                    done.complete(Error{Errc::Corrupt, "sql.query payload is not a JSON array", {}});
                    return;
                }
                parsed.rows.reserve(json.size());
                for (const auto& row : json) {
                    if (!row.is_array()) {
                        done.complete(Error{Errc::Corrupt, "sql.query row is not a JSON array", {}});
                        return;
                    }
                    std::vector<Json> cells;
                    cells.reserve(row.size());
                    for (const auto& cell : row) cells.push_back(cell);
                    parsed.rows.push_back(std::move(cells));
                }
            }
            done.complete(std::move(parsed));
        });
    return op;
}

} // namespace nodetool::daemon
