#include <nodetool/rows/local.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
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

// Thread-safe state shared between LocalRows and watch() callbacks that may outlive the facade.
struct LocalRows::Shared {
    Shared(std::shared_ptr<datastore::Datastore> datastorePtr, bool ownsStoreFlag, RowGrants initialGrants)
        : store(std::move(datastorePtr)), ownsStore(ownsStoreFlag), grants(std::move(initialGrants)) {}

    // Shared with the app (when borrowed) and with watch() closures.
    const std::shared_ptr<datastore::Datastore> store;
    const bool ownsStore = false;

    mutable std::mutex mutex;
    RowGrants grants;           // guarded by mutex
    bool shuttingDown = false;  // guarded by mutex
    std::stop_source stop;      // thread-safe: silences watch delivery on shutdown
};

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
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<Bytes>("readRows");
        ownerId = m_shared->grants.ownerId;
    }
    return m_shared->store->callReadAs(std::move(ownerId), std::string(kindProcedurePrefix(kind)) + ".get",
                                       "{\"id\":" + quote(id) + "}", priority);
}

Op<Bytes> LocalRows::getMany(Kind kind, std::span<const std::string> ids, Priority priority) {
    std::string ownerId;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<Bytes>("readRows");
        ownerId = m_shared->grants.ownerId;
    }
    std::string input = "{\"ids\":[";
    for (std::size_t i = 0; i < ids.size(); ++i) input += (i ? "," : "") + quote(ids[i]);
    return m_shared->store->callReadAs(std::move(ownerId), std::string(kindProcedurePrefix(kind)) + ".getMany",
                                       input + "]}", priority);
}

Op<Bytes> LocalRows::list(Kind kind, std::string query, Priority priority) {
    std::string ownerId;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<Bytes>("readRows");
        ownerId = m_shared->grants.ownerId;
    }
    return m_shared->store->callReadAs(std::move(ownerId), std::string(kindProcedurePrefix(kind)) + ".list",
                                       "{\"query\":" + (query.empty() ? "{}" : query) + "}", priority);
}

Op<RowPage> LocalRows::listPage(Kind kind, ListOptions options, Priority priority) {
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<RowPage>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readRows, kind)) return notGranted<RowPage>("readRows");
    }
    Completion<RowPage> out;
    auto op = out.operation();
    const auto cursorKey = listNextCursorKey(kind);
    linkOp(list(kind, serializeListOptions(kind, options), priority), out,
           [cursorKey](Result<Bytes> reply, Completion<RowPage> done) {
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
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) return failed<Bytes>(Error{Errc::Cancelled, "Rows is shutting down", {}});
        if (!granted(m_shared->grants.readDocuments, kind)) return notGranted<Bytes>("readDocuments");
        ownerId = m_shared->grants.ownerId;
    }
    return m_shared->store->callReadAs(std::move(ownerId), "documents.load",
                                       "{\"kind\":" + quote(documentKindName(kind)) + ",\"id\":" + quote(id) + "}",
                                       priority);
}

Subscription LocalRows::watch(Kind kind, std::shared_ptr<Receiver> on, WatchCallback fn) {
    if (!on || !fn) return {};
    return m_shared->store->changes().subscribe(
        std::move(on), [shared = m_shared, kind, fn = std::move(fn)](datastore::ChangeEvent ev) {
            if (shared->stop.stop_requested()) return;
            const auto mappedKind = rowKindFromChangeKind(ev.kind);
            if (!mappedKind.has_value() || *mappedKind != kind) return;

            {
                std::lock_guard lock(shared->mutex);
                if (shared->shuttingDown) return;
                if (!granted(shared->grants.readRows, kind)) return;
                if (!shared->grants.projectId.empty() && !ev.projectId.empty() &&
                    shared->grants.projectId != ev.projectId) {
                    return;
                }
            }

            const auto mappedChange = changeEventFromString(ev.change);
            if (!mappedChange.has_value()) return;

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
    if (m_shared->ownsStore && m_shared->store) {
        return m_shared->store->shutdown(deadline);
    }
    return ShutdownStatus::Complete;
}

} // namespace nodetool::rows::local
