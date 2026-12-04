#include <nodetool/documents/local.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::documents::local {

namespace {

using Json = nlohmann::json;

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) {
        std::memcpy(out.data(), text.data(), text.size());
    }
    return Bytes(std::move(out));
}

// A row's revision, camelCase or, for a workflow row, snake_case.
Revision revisionOf(const Json& row) {
    Revision revision;
    if (row.contains("updatedAt") && row["updatedAt"].is_string()) revision.updatedAt = row["updatedAt"];
    else if (row.contains("updated_at") && row["updated_at"].is_string()) revision.updatedAt = row["updated_at"];
    const char* versionKey = row.contains("schemaVersion") ? "schemaVersion" : "schema_version";
    if (row.contains(versionKey) && row[versionKey].is_number_integer()) revision.schemaVersion = row[versionKey];
    return revision;
}

std::string projectIdOf(const Json& row) {
    if (row.contains("projectId") && row["projectId"].is_string()) return row["projectId"].get<std::string>();
    if (row.contains("project_id") && row["project_id"].is_string()) return row["project_id"].get<std::string>();
    return {};
}

bool granted(const std::vector<DocumentKind>& kinds, DocumentKind kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

std::optional<DocumentKind> documentKindFromChangeKind(std::string_view kind) noexcept {
    if (kind == "workflow") return DocumentKind::Workflow;
    if (kind == "script") return DocumentKind::Script;
    if (kind == "storyboard") return DocumentKind::Storyboard;
    if (kind == "sketch" || kind == "image_document") return DocumentKind::ImageDocument;
    if (kind == "timeline") return DocumentKind::Timeline;
    return std::nullopt;
}

std::optional<ChangeEvent> changeEventFromString(std::string_view change) noexcept {
    if (change == "created") return ChangeEvent::Created;
    if (change == "updated") return ChangeEvent::Updated;
    if (change == "deleted") return ChangeEvent::Deleted;
    if (change == "resync") return ChangeEvent::Resync;
    return std::nullopt;
}

Result<std::string> buildLocalSaveInput(const SaveRequest& request) {
    const Json body = Json::parse(textOf(request.body), nullptr, false);
    if (body.is_discarded() || !body.is_object()) {
        return Error{Errc::Invalid, "save input is not a JSON object", {}};
    }
    Json input = request.kind == DocumentKind::Workflow ? Json{{"body", body}} : body;
    input["kind"] = saveKindName(request.kind);
    input["id"] = request.id;
    input["baseUpdatedAt"] = request.base.updatedAt;
    input["mutationId"] = request.mutationId;
    input["editingInstance"] = request.editingInstance;
    return input.dump();
}

// Non-allocating stop callback functor that cancels an inner operation without
// touching its own storage after cancel() unwinds.
struct CancelInnerOp {
    std::weak_ptr<nodetool::detail::TaskState> inner;
    void operator()() const {
        if (auto state = inner.lock()) state->cancel(false);
    }
};

// Links `op` to `out`, forwarding caller stop requests to `op` while keeping the
// stop callback lifetime TSan-safe.
template<class A, class B, class F> void linkOp(Op<A> op, Completion<B> out, F onResult) {
    using Callback = std::stop_callback<CancelInnerOp>;
    // Shared between the calling frame and the forward lambda so the callback lives
    // until both finish without concurrent reads/writes of the optional.
    auto stopGuard = std::make_shared<std::optional<Callback>>();
    auto inner = std::move(op).forward([out, stopGuard, onResult = std::move(onResult)](Result<A> value) mutable {
        onResult(std::move(value), out);
    });
    stopGuard->emplace(out.stopToken(), CancelInnerOp{std::move(inner)});
}

} // namespace

bool hasLocalWriteSchema(const std::filesystem::path& database) {
    return datastore::hasLocalWriteSchema(database);
}

Result<std::size_t> migrateDatabase(const LocalOptions& options) {
    datastore::DatastoreOptions dsOpts;
    dsOpts.database = options.database;
    dsOpts.writeBytecode = options.writeBytecode;
    dsOpts.writeManifest = options.writeManifest;
    dsOpts.writeHeapBytes = options.writeHeapBytes;
    dsOpts.projectFolders = options.projectFolders;
    dsOpts.appName = options.appName;
    return datastore::Datastore::migrateDatabaseApplied(dsOpts);
}

// Thread-safe state shared between LocalDocuments, saver(), writeCaller(), and
// watch callbacks, whose operations can outlive this facade.
struct LocalDocuments::Shared {
    Shared(std::shared_ptr<datastore::Datastore> datastorePtr, bool ownsStoreFlag, DocumentGrants initialGrants)
        : store(std::move(datastorePtr)), ownsStore(ownsStoreFlag), grants(std::move(initialGrants)) {}

    // Shared with the app (when borrowed) and with async closures that may outlive this facade.
    const std::shared_ptr<datastore::Datastore> store;
    const bool ownsStore = false;

    mutable std::mutex mutex;
    DocumentGrants grants;      // guarded by mutex
    bool shuttingDown = false;  // guarded by mutex
    std::stop_source stop;      // thread-safe: silences watch delivery on shutdown
};

namespace {

Op<SaveResult> submitSave(const std::shared_ptr<LocalDocuments::Shared>& shared, SaveRequest request) {
    if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
        return failed<SaveResult>(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
    }
    if (request.editingInstance.empty()) {
        request.editingInstance = std::string(shared->store->instanceId());
    }
    auto inputJson = buildLocalSaveInput(request);
    if (!inputJson) return failed<SaveResult>(inputJson.error());

    std::string ownerId;
    {
        std::lock_guard lock(shared->mutex);
        if (shared->shuttingDown) {
            return failed<SaveResult>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(shared->grants.writeDocuments, request.kind)) {
            return failed<SaveResult>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
        ownerId = shared->grants.ownerId;
    }

    Completion<SaveResult> out;
    auto op = out.operation();
    auto callOp = shared->store->callWriteAs(std::move(ownerId), "save", std::move(inputJson).value(),
                                             Priority::Interactive);
    const DocumentKind docKind = request.kind;
    std::string docId = request.id;
    std::string writerInstance = request.editingInstance;
    linkOp(std::move(callOp), std::move(out),
           [shared, docKind, docId = std::move(docId),
            writerInstance = std::move(writerInstance)](Result<Bytes> reply, Completion<SaveResult> done) mutable {
               if (!reply) {
                   done.complete(reply.error());
                   return;
               }
               const Json row = Json::parse(textOf(reply.value()), nullptr, false);
               if (row.is_discarded() || !row.is_object()) {
                   done.complete(Error{Errc::Corrupt, "save reply is not a JSON object", {}});
                   return;
               }
               SaveResult result{revisionOf(row), row.value("projectId", std::string()), row.value("replayed", false)};
               if (result.revision.updatedAt.empty()) {
                   done.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}});
                   return;
               }
               if (!result.replayed) {
                   shared->store->changes().publish(datastore::ChangeEvent{
                       std::string(saveKindName(docKind)),
                       docId,
                       result.projectId,
                       "updated",
                       result.revision.updatedAt,
                       writerInstance,
                       result.revision.schemaVersion,
                   });
               }
               done.complete(std::move(result));
           });
    return op;
}

} // namespace

Result<std::unique_ptr<LocalDocuments>> LocalDocuments::open(std::shared_ptr<datastore::Datastore> store,
                                                             LocalDocumentsOptions options) {
    if (!store) {
        return Error{Errc::Invalid, "local Documents needs a non-null Datastore", "datastore"};
    }
    if (options.grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Documents needs DocumentGrants::ownerId", "ownerId"};
    }
    auto shared = std::make_shared<Shared>(std::move(store), false, std::move(options.grants));
    return std::make_unique<LocalDocuments>(std::move(shared), std::move(options.work));
}

Result<std::unique_ptr<LocalDocuments>> LocalDocuments::open(std::shared_ptr<datastore::Datastore> store,
                                                             DocumentGrants grants, std::shared_ptr<Lane> work) {
    return open(std::move(store), LocalDocumentsOptions{std::move(grants), std::move(work)});
}

Result<std::unique_ptr<LocalDocuments>> LocalDocuments::open(LocalOptions options, DocumentGrants grants) {
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Documents needs DocumentGrants::ownerId", "ownerId"};
    }

    datastore::DatastoreOptions dsOpts;
    dsOpts.database = std::move(options.database);
    dsOpts.writeBytecode = std::move(options.writeBytecode);
    dsOpts.writeManifest = std::move(options.writeManifest);
    dsOpts.writeHeapBytes = options.writeHeapBytes;
    dsOpts.projectFolders = std::move(options.projectFolders);
    dsOpts.userId = grants.ownerId;
    dsOpts.instanceId = std::move(options.instanceId);
    dsOpts.appName = std::move(options.appName);

    auto opened = datastore::Datastore::open(std::move(dsOpts));
    if (!opened) return opened.error();

    auto shared = std::make_shared<Shared>(std::move(opened).value(), true, std::move(grants));
    return std::make_unique<LocalDocuments>(std::move(shared), std::move(options.work));
}

LocalDocuments::LocalDocuments(std::shared_ptr<Shared> shared, std::shared_ptr<Lane> work)
    : m_shared(std::move(shared)), m_work(work ? work : std::make_shared<Lane>(1)),
      m_ownsWork(work == nullptr) {}

LocalDocuments::~LocalDocuments() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

std::function<Op<Bytes>(std::string, std::string, Priority)> LocalDocuments::writeCaller() const {
    return [shared = m_shared](std::string procedure, std::string input, Priority priority) {
        std::string ownerId;
        {
            std::lock_guard lock(shared->mutex);
            if (shared->shuttingDown) {
                return failed<Bytes>(Error{Errc::Cancelled, "Documents is shutting down", {}});
            }
            ownerId = shared->grants.ownerId;
        }
        return shared->store->callWriteAs(std::move(ownerId), std::move(procedure), std::move(input), priority);
    };
}

const std::shared_ptr<datastore::Datastore>& LocalDocuments::datastore() const noexcept { return m_shared->store; }

Op<DocumentEnvelope> LocalDocuments::load(DocumentKind kind, std::string id, Priority p) {
    std::string ownerId;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<DocumentEnvelope>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(m_shared->grants.readDocuments, kind) && !granted(m_shared->grants.writeDocuments, kind)) {
            return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
        }
        ownerId = m_shared->grants.ownerId;
    }

    const std::string input = Json{{"kind", documentKindName(kind)}, {"id", id}}.dump();
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    auto callOp = m_shared->store->callWriteAs(std::move(ownerId), "load", input, p);
    linkOp(std::move(callOp), std::move(out),
           [kind, id = std::move(id)](Result<Bytes> reply, Completion<DocumentEnvelope> done) mutable {
               if (!reply) {
                   done.complete(reply.error());
                   return;
               }
               const std::string text = textOf(reply.value());
               const Json row = Json::parse(text, nullptr, false);
               if (row.is_discarded() || !row.is_object()) {
                   done.complete(Error{Errc::Corrupt, "load reply is not a JSON object", {}});
                   return;
               }
               done.complete(DocumentEnvelope{kind, std::move(id), revisionOf(row), bytesOf(text)});
           });
    return op;
}

Op<DocumentEnvelope> LocalDocuments::create(DocumentKind kind, Bytes input) {
    std::string ownerId;
    std::string defaultProjectId;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<DocumentEnvelope>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(m_shared->grants.writeDocuments, kind)) {
            return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
        ownerId = m_shared->grants.ownerId;
        defaultProjectId = m_shared->grants.projectId;
    }
    if (!m_shared->store->hasWriteProcedure("create")) {
        return failed<DocumentEnvelope>(Error{Errc::Unsupported, "create is not in the local backend yet", {}});
    }

    const Json body = Json::parse(textOf(input), nullptr, false);
    if (body.is_discarded() || !body.is_object()) {
        return failed<DocumentEnvelope>(Error{Errc::Invalid, "create input is not a JSON object", {}});
    }
    Json payload = body;
    payload["kind"] = saveKindName(kind);
    if (!defaultProjectId.empty() && !payload.contains("projectId") && !payload.contains("project_id")) {
        payload["projectId"] = defaultProjectId;
    }

    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    auto callOp = m_shared->store->callWriteAs(std::move(ownerId), "create", payload.dump(), Priority::Interactive);
    linkOp(std::move(callOp), std::move(out),
           [shared = m_shared, kind, defaultProjectId = std::move(defaultProjectId)](
               Result<Bytes> reply, Completion<DocumentEnvelope> done) mutable {
               if (!reply) {
                   done.complete(reply.error());
                   return;
               }
               const std::string text = textOf(reply.value());
               const Json row = Json::parse(text, nullptr, false);
               if (row.is_discarded() || !row.is_object() || !row.contains("id") || !row["id"].is_string()) {
                   done.complete(Error{Errc::Corrupt, "create reply is not a JSON object with id", {}});
                   return;
               }
               const std::string createdId = row["id"].get<std::string>();
               const Revision rev = revisionOf(row);
               std::string projId = projectIdOf(row);
               if (projId.empty()) projId = std::move(defaultProjectId);
               shared->store->changes().publish(datastore::ChangeEvent{
                   std::string(saveKindName(kind)),
                   createdId,
                   std::move(projId),
                   "created",
                   rev.updatedAt.empty() ? std::nullopt : std::optional<std::string>(rev.updatedAt),
                   std::string(shared->store->instanceId()),
                   rev.schemaVersion,
               });
               done.complete(DocumentEnvelope{kind, createdId, rev, bytesOf(text)});
           });
    return op;
}

Op<SaveResult> LocalDocuments::save(SaveRequest request) { return submitSave(m_shared, std::move(request)); }

Op<void> LocalDocuments::remove(DocumentKind kind, std::string id) {
    std::string ownerId;
    std::string projectId;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<void>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(m_shared->grants.writeDocuments, kind)) {
            return failed<void>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
        ownerId = m_shared->grants.ownerId;
        projectId = m_shared->grants.projectId;
    }
    if (!m_shared->store->hasWriteProcedure("remove")) {
        return failed<void>(Error{Errc::Unsupported, "remove is not in the local backend yet", {}});
    }

    const std::string payload = Json{{"kind", saveKindName(kind)}, {"id", id}}.dump();
    Completion<void> out;
    auto op = out.operation();
    auto callOp = m_shared->store->callWriteAs(std::move(ownerId), "remove", payload, Priority::Interactive);
    linkOp(std::move(callOp), std::move(out),
           [shared = m_shared, kind, id = std::move(id),
            projectId = std::move(projectId)](Result<Bytes> reply, Completion<void> done) mutable {
               if (!reply) {
                   done.complete(reply.error());
                   return;
               }
               shared->store->changes().publish(datastore::ChangeEvent{
                   std::string(saveKindName(kind)),
                   id,
                   std::move(projectId),
                   "deleted",
                   std::nullopt,
                   std::string(shared->store->instanceId()),
                   0,
               });
               done.complete(Result<void>{});
           });
    return op;
}

Subscription LocalDocuments::watch(WatchFilter filter, std::shared_ptr<Receiver> on, WatchCallback fn) {
    if (!on || !fn) return {};
    return m_shared->store->changes().subscribe(
        std::move(on), [shared = m_shared, filter = std::move(filter), fn = std::move(fn)](datastore::ChangeEvent ev) {
            if (shared->stop.stop_requested()) return;
            const auto docKind = documentKindFromChangeKind(ev.kind);
            if (!docKind.has_value()) return;
            if (filter.kind.has_value() && *filter.kind != *docKind) return;
            if (!filter.documentId.empty() && !ev.id.empty() && filter.documentId != ev.id) return;
            if (!filter.projectId.empty() && !ev.projectId.empty() && filter.projectId != ev.projectId) return;

            {
                std::lock_guard lock(shared->mutex);
                if (shared->shuttingDown) return;
                if (!granted(shared->grants.readDocuments, *docKind) &&
                    !granted(shared->grants.writeDocuments, *docKind)) {
                    return;
                }
                if (!shared->grants.projectId.empty() && !ev.projectId.empty() &&
                    shared->grants.projectId != ev.projectId) {
                    return;
                }
            }

            const auto mapped = changeEventFromString(ev.change);
            if (!mapped.has_value()) return;

            DocumentEvent docEvent;
            docEvent.kind = *docKind;
            docEvent.id = std::move(ev.id);
            docEvent.event = *mapped;
            if (*mapped != ChangeEvent::Deleted && ev.revision.has_value()) {
                docEvent.revision.updatedAt = std::move(*ev.revision);
                docEvent.revision.schemaVersion = ev.schemaVersion;
            }
            docEvent.writerInstance = std::move(ev.writerInstanceId);
            fn(docEvent);
        });
}

Subscription LocalDocuments::watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                                   std::function<void(const DocumentEvent&)> fn) {
    return watch(WatchFilter{kind, {}, std::move(id)}, std::move(on), std::move(fn));
}

std::string_view LocalDocuments::backend() const noexcept { return "local"; }

bool LocalDocuments::holdsWriterLock() const { return m_shared->store && m_shared->store->holdsWriterLock(); }

std::string_view LocalDocuments::instanceId() const noexcept { return m_shared->store->instanceId(); }

DocumentGrants LocalDocuments::grants() const {
    std::lock_guard lock(m_shared->mutex);
    return m_shared->grants;
}

void LocalDocuments::setProject(std::string projectId) {
    std::lock_guard lock(m_shared->mutex);
    m_shared->grants.projectId = std::move(projectId);
}

ShutdownStatus LocalDocuments::shutdown(std::chrono::steady_clock::time_point deadline) {
    {
        std::lock_guard lock(m_shared->mutex);
        m_shared->shuttingDown = true;
    }
    m_shared->stop.request_stop();
    const auto storeStatus =
        m_shared->ownsStore && m_shared->store ? m_shared->store->shutdown(deadline) : ShutdownStatus::Complete;
    const auto workStatus = m_ownsWork ? m_work->shutdown(deadline) : ShutdownStatus::Complete;
    return storeStatus == ShutdownStatus::Complete ? workStatus : storeStatus;
}

std::function<Op<SaveResult>(SaveRequest)> LocalDocuments::saver() const {
    return [shared = m_shared](SaveRequest request) { return submitSave(shared, std::move(request)); };
}

} // namespace nodetool::documents::local
