#include <nodetool/rows/local.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::rows::local {

namespace {

using Clock = std::chrono::steady_clock;

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

std::string quote(std::string_view text) {
    std::string out = "\"";
    for (const char c : text) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += c;
        } else if (static_cast<unsigned char>(c) < 0x20U) {
            static constexpr char kHex[] = "0123456789abcdef";
            const unsigned int byte = static_cast<unsigned char>(c);
            out += "\\u00";
            out += kHex[(byte >> 4U) & 0xfU];
            out += kHex[byte & 0xfU];
        } else {
            out += c;
        }
    }
    return out + "\"";
}

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

template<class T> Op<T> notGranted(std::string_view grant) {
    return failed<T>(Error{Errc::NotGranted, "the Rows grants do not allow this read", std::string(grant)});
}

template<class K> bool granted(const std::vector<K>& kinds, K kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

std::optional<Kind> rowKindFromChangeKind(std::string_view kind) noexcept {
    if (kind == "asset" || kind == "assets") return Kind::Asset;
    if (kind == "workflow" || kind == "workflows") return Kind::Workflow;
    if (kind == "job" || kind == "jobs") return Kind::Job;
    if (kind == "thread" || kind == "threads") return Kind::Thread;
    if (kind == "message" || kind == "messages") return Kind::Message;
    if (kind == "script" || kind == "scripts") return Kind::Script;
    if (kind == "storyboard" || kind == "storyboards") return Kind::Storyboard;
    if (kind == "sketch" || kind == "image_document" || kind == "imageDocument" || kind == "imageDocuments") {
        return Kind::ImageDocument;
    }
    if (kind == "timeline" || kind == "timelines") return Kind::Timeline;
    if (kind == "entity" || kind == "entities") return Kind::Entity;
    if (kind == "project" || kind == "projects") return Kind::Project;
    if (kind == "setting" || kind == "settings") return Kind::Setting;
    return std::nullopt;
}

std::optional<ChangeEvent> changeEventFromString(std::string_view change) noexcept {
    if (change == "created") return ChangeEvent::Created;
    if (change == "updated") return ChangeEvent::Updated;
    if (change == "deleted") return ChangeEvent::Deleted;
    if (change == "resync") return ChangeEvent::Resync;
    return std::nullopt;
}

// Thread-safe stop callback functor that cancels an inner operation without
// touching its own storage after inner.lock() unwinds.
struct CancelInnerOp {
    std::weak_ptr<nodetool::detail::TaskState> inner;
    void operator()() const {
        if (auto state = inner.lock()) state->cancel(false);
    }
};

// Delivers `op` to `out`, mapped by `map` on the completing thread. A stop of `out` cancels `op`.
template<class A, class B, class F> void linkOp(Op<A> op, Completion<B> out, F map) {
    using Callback = std::stop_callback<CancelInnerOp>;
    // Shared between the calling frame and the forward lambda so the callback lives
    // until both finish without concurrent reads/writes of the optional.
    auto stopGuard = std::make_shared<std::optional<Callback>>();
    auto inner = std::move(op).forward([out, stopGuard, map = std::move(map)](Result<A> value) mutable {
        map(std::move(value), out);
    });
    stopGuard->emplace(out.stopToken(), CancelInnerOp{std::move(inner)});
}

} // namespace

// Thread-safe state shared between LocalRows and in-flight op guards.
// Watch callbacks capture only std::weak_ptr<Shared> so an undropped Subscription
// never keeps Datastore or writer.lock alive.
struct LocalRows::Shared {
    Shared(std::shared_ptr<datastore::Datastore> datastorePtr, bool ownsStoreFlag, RowGrants initialGrants)
        : store(std::move(datastorePtr)), ownsStore(ownsStoreFlag), grants(std::move(initialGrants)) {}

    // Shared with the app (when borrowed) and with in-flight op guards.
    const std::shared_ptr<datastore::Datastore> store;
    const bool ownsStore = false;

    mutable std::mutex mutex;
    std::condition_variable opsDone;
    RowGrants grants;           // guarded by mutex
    bool shuttingDown = false;  // guarded by mutex
    std::size_t activeOps = 0;  // guarded by mutex
    std::stop_source stop;      // thread-safe: silences watch delivery on shutdown
    std::stop_source opsStop;   // thread-safe: cancels this facade's in-flight ops on shutdown
};

namespace {

// Thread-safe RAII token tracking one in-flight operation on a LocalRows facade.
// Constructed while holding shared->mutex after incrementing activeOps; destruction
// decrements activeOps under shared->mutex and notifies opsDone when zero.
class ActiveOpGuard {
public:
    explicit ActiveOpGuard(std::shared_ptr<LocalRows::Shared> shared) : m_shared(std::move(shared)) {}
    ~ActiveOpGuard() {
        if (!m_shared) return;
        bool notify = false;
        {
            std::lock_guard lock(m_shared->mutex);
            if (m_shared->activeOps > 0) {
                --m_shared->activeOps;
            }
            notify = (m_shared->activeOps == 0);
        }
        if (notify) m_shared->opsDone.notify_all();
    }
    ActiveOpGuard(const ActiveOpGuard&) = delete;
    ActiveOpGuard& operator=(const ActiveOpGuard&) = delete;

private:
    // Keeps Shared alive until the operation's forward callback finishes tearing down.
    std::shared_ptr<LocalRows::Shared> m_shared;
};

std::shared_ptr<ActiveOpGuard> beginActiveOpLocked(const std::shared_ptr<LocalRows::Shared>& shared) {
    ++shared->activeOps;
    // Shared only with std::function forward lambdas (which require copyability).
    return std::make_shared<ActiveOpGuard>(shared);
}

Op<Bytes> trackBytesOp(Op<Bytes> callOp, std::shared_ptr<ActiveOpGuard> guard) {
    Completion<Bytes> out;
    auto op = out.operation();
    linkOp(std::move(callOp), std::move(out),
           [guard = std::move(guard)](Result<Bytes> reply, Completion<Bytes> done) mutable {
               done.complete(std::move(reply));
           });
    return op;
}

} // namespace

Result<std::unique_ptr<LocalRows>> LocalRows::open(std::shared_ptr<datastore::Datastore> store, RowGrants grants) {
    if (!store) {
        return Error{Errc::Invalid, "local Rows needs a non-null Datastore", "datastore"};
    }
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Rows needs RowGrants::ownerId", "ownerId"};
    }
    auto shared = std::make_shared<Shared>(std::move(store), false, std::move(grants));
    return std::make_unique<LocalRows>(std::move(shared));
}

Result<std::unique_ptr<LocalRows>> LocalRows::open(LocalOptions options, RowGrants grants) {
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Rows needs RowGrants::ownerId", "ownerId"};
    }

    datastore::DatastoreOptions dsOpts;
    dsOpts.database = std::move(options.database);
    dsOpts.readBytecode = std::move(options.readBytecode);
    dsOpts.readManifest = std::move(options.readManifest);
    dsOpts.readHeapBytes = options.readHeapBytes;
    dsOpts.userId = grants.ownerId;

    auto opened = datastore::Datastore::open(std::move(dsOpts));
    if (!opened) return opened.error();

    auto shared = std::make_shared<Shared>(std::move(opened).value(), true, std::move(grants));
    return std::make_unique<LocalRows>(std::move(shared));
}

LocalRows::LocalRows(std::shared_ptr<Shared> shared) : m_shared(std::move(shared)) {}

LocalRows::~LocalRows() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

const std::shared_ptr<datastore::Datastore>& LocalRows::datastore() const noexcept { return m_shared->store; }

Op<ReadStats> LocalRows::started() { return m_shared->store->readStarted(); }

Op<Bytes> LocalRows::get(Kind kind, std::string_view id, Priority priority) {
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<Bytes>("readRows");
        ownerId = m_shared->grants.ownerId;
        guard = beginActiveOpLocked(m_shared);
    }
    return trackBytesOp(m_shared->store->callReadAs(std::move(ownerId), std::string(kindProcedurePrefix(kind)) + ".get",
                                                    "{\"id\":" + quote(id) + "}", priority,
                                                    m_shared->opsStop.get_token()),
                        std::move(guard));
}

Op<Bytes> LocalRows::getMany(Kind kind, std::span<const std::string> ids, Priority priority) {
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<Bytes>("readRows");
        ownerId = m_shared->grants.ownerId;
        guard = beginActiveOpLocked(m_shared);
    }
    std::string input = "{\"ids\":[";
    for (std::size_t i = 0; i < ids.size(); ++i) input += (i ? "," : "") + quote(ids[i]);
    return trackBytesOp(m_shared->store->callReadAs(std::move(ownerId),
                                                    std::string(kindProcedurePrefix(kind)) + ".getMany", input + "]}",
                                                    priority, m_shared->opsStop.get_token()),
                        std::move(guard));
}

Op<Bytes> LocalRows::list(Kind kind, std::string query, Priority priority) {
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<Bytes>("readRows");
        ownerId = m_shared->grants.ownerId;
        guard = beginActiveOpLocked(m_shared);
    }
    return trackBytesOp(m_shared->store->callReadAs(std::move(ownerId),
                                                    std::string(kindProcedurePrefix(kind)) + ".list",
                                                    "{\"query\":" + (query.empty() ? "{}" : query) + "}", priority,
                                                    m_shared->opsStop.get_token()),
                        std::move(guard));
}

Op<RowPage> LocalRows::listPage(Kind kind, ListOptions options, Priority priority) {
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<RowPage>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<RowPage>("readRows");
        guard = beginActiveOpLocked(m_shared);
    }
    Completion<RowPage> out;
    auto op = out.operation();
    const auto cursorKey = listNextCursorKey(kind);
    linkOp(list(kind, serializeListOptions(kind, options), priority), out,
           [guard = std::move(guard), cursorKey](Result<Bytes> reply, Completion<RowPage> done) mutable {
               if (!reply) {
                   done.complete(reply.error());
                   return;
               }
               std::string nextCursor;
               const auto parsed = nlohmann::json::parse(textOf(reply.value()), nullptr, false);
               if (parsed.is_object()) {
                   if (!cursorKey.empty()) {
                       const auto it = parsed.find(cursorKey);
                       if (it != parsed.end() && it->is_string()) {
                           nextCursor = it->get<std::string>();
                       }
                   }
                   if (nextCursor.empty() && parsed.contains("next_cursor") && parsed["next_cursor"].is_string()) {
                       nextCursor = parsed["next_cursor"].get<std::string>();
                   } else if (nextCursor.empty() && parsed.contains("nextCursor") && parsed["nextCursor"].is_string()) {
                       nextCursor = parsed["nextCursor"].get<std::string>();
                   }
               }
               const bool hasMore = !nextCursor.empty();
               done.complete(RowPage{std::move(reply).value(), std::move(nextCursor), hasMore});
           });
    return op;
}

Op<Bytes> LocalRows::loadDocument(DocumentKind kind, std::string_view id, Priority priority) {
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readDocuments, kind)) return notGranted<Bytes>("readDocuments");
        ownerId = m_shared->grants.ownerId;
        guard = beginActiveOpLocked(m_shared);
    }
    return trackBytesOp(m_shared->store->callReadAs(std::move(ownerId), "documents.load",
                                                    "{\"kind\":" + quote(documentKindName(kind)) +
                                                        ",\"id\":" + quote(id) + "}",
                                                    priority, m_shared->opsStop.get_token()),
                        std::move(guard));
}

Subscription LocalRows::watch(Kind kind, std::shared_ptr<Receiver> on, WatchCallback fn) {
    if (!on || !fn) return {};
    std::weak_ptr<Shared> weakShared = m_shared;
    return m_shared->store->changes().subscribe(
        std::move(on), [weakShared = std::move(weakShared), kind, fn = std::move(fn)](datastore::ChangeEvent ev) {
            auto shared = weakShared.lock();
            if (!shared || shared->stop.stop_requested()) return;
            const auto mappedKind = rowKindFromChangeKind(ev.kind);
            if (!mappedKind.has_value() || *mappedKind != kind) return;
            const auto mappedChange = changeEventFromString(ev.change);
            if (!mappedChange.has_value()) return;
            const bool isIdFreeResync = (*mappedChange == ChangeEvent::Resync && ev.id.empty());

            {
                std::lock_guard lock(shared->mutex);
                if (shared->shuttingDown) return;
                // Owner isolation: never deliver another owner's metadata or unlabeled ID-bearing events.
                if (!(isIdFreeResync && ev.ownerId.empty())) {
                    if (ev.ownerId.empty() || ev.ownerId != shared->grants.ownerId) return;
                }
                if (!granted(shared->grants.readRows, kind)) return;
                if (kind != Kind::Setting && !shared->grants.projectId.empty()) {
                    if (isIdFreeResync) {
                        if (!ev.projectId.empty() && shared->grants.projectId != ev.projectId) return;
                    } else {
                        if (shared->grants.projectId != ev.projectId) return;
                    }
                }
            }

            RowEvent rowEvent;
            rowEvent.kind = kind;
            rowEvent.id = std::move(ev.id);
            rowEvent.event = *mappedChange;
            if (*mappedChange != ChangeEvent::Deleted && ev.revision.has_value()) {
                rowEvent.revision.updatedAt = std::move(*ev.revision);
                rowEvent.revision.schemaVersion = ev.schemaVersion;
            }
            rowEvent.writerInstance = std::move(ev.writerInstanceId);
            fn(rowEvent);
        });
}

std::string_view LocalRows::instanceId() const noexcept { return m_shared->store->instanceId(); }

RowGrants LocalRows::grants() const {
    std::lock_guard lock(m_shared->mutex);
    return m_shared->grants;
}

void LocalRows::setProject(std::string projectId) {
    std::lock_guard lock(m_shared->mutex);
    m_shared->grants.projectId = std::move(projectId);
}

ShutdownStatus LocalRows::shutdown(Clock::time_point deadline) {
    {
        std::lock_guard lock(m_shared->mutex);
        m_shared->shuttingDown = true;
    }
    m_shared->stop.request_stop();
    m_shared->opsStop.request_stop();
    bool opsFinished = false;
    {
        std::unique_lock lock(m_shared->mutex);
        opsFinished = m_shared->opsDone.wait_until(lock, deadline, [this] { return m_shared->activeOps == 0; });
    }
    const auto storeStatus =
        m_shared->ownsStore && m_shared->store ? m_shared->store->shutdown(deadline) : ShutdownStatus::Complete;
    if (!opsFinished || storeStatus != ShutdownStatus::Complete) {
        return ShutdownStatus::TimedOut;
    }
    return ShutdownStatus::Complete;
}

} // namespace nodetool::rows::local
