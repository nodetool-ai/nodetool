#include <nodetool/documents/local.h>

#include "timeline_validation.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <condition_variable>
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

// A row's revision, camelCase or, for a workflow row, snake_case. A workflow
// load answers {role, workflow}, so the revision is in the nested row. A native
// game loads as its document, whose integer revision is the Documents revision (R3).
Revision revisionOf(const Json& reply, DocumentKind kind = DocumentKind::Timeline) {
    const bool nested = kind != DocumentKind::NativeGame && reply.contains("workflow") && reply["workflow"].is_object();
    const Json& row = nested ? reply["workflow"] : reply;
    Revision revision;
    if (kind == DocumentKind::NativeGame && !row.contains("updatedAt")) {
        if (row.contains("revision") && row["revision"].is_number_integer()) {
            revision.updatedAt = std::to_string(row["revision"].get<long long>());
        }
        return revision;
    }
    if (row.contains("updatedAt") && row["updatedAt"].is_string()) revision.updatedAt = row["updatedAt"];
    else if (row.contains("updated_at") && row["updated_at"].is_string()) revision.updatedAt = row["updated_at"];
    const char* versionKey = row.contains("schemaVersion") ? "schemaVersion" : "schema_version";
    if (row.contains(versionKey) && row[versionKey].is_number_integer()) revision.schemaVersion = row[versionKey];
    return revision;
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
    if (kind == "nativegame" || kind == "native_game") return DocumentKind::NativeGame;
    if (kind == "jsscript") return DocumentKind::JsScript;
    if (kind == "application") return DocumentKind::Application;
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
    if (request.kind == DocumentKind::Workflow && !request.options.saveType.empty()) {
        const auto& options = request.options;
        if (options.saveType != "autosave" && options.saveType != "checkpoint") {
            return Error{Errc::Invalid, "saveType is autosave, checkpoint or empty", {}};
        }
        // saveWorkflowDocument makes a version row of this type and prunes old autosaves.
        // The local backend has no rate limit, so force has no effect.
        Json version{{"saveType", options.saveType}, {"maxAutosaves", options.maxAutosaves}};
        if (!options.description.empty()) version["description"] = options.description;
        input["body"]["version"] = std::move(version);
    }
    input["kind"] = saveKindName(request.kind);
    input["id"] = request.id;
    input["baseUpdatedAt"] = request.base.updatedAt;
    input["mutationId"] = request.mutationId;
    input["editingInstance"] = request.editingInstance;
    // A kind with no native save schema passes: the module checks it.
    if (auto valid = detail::validateSaveInputJson(request.kind, input); !valid) {
        return valid.error();
    }
    return input.dump();
}

// Thread-safe stop callback functor that cancels an inner operation without
// touching its own storage after inner.lock() unwinds.
struct CancelInnerOp {
    std::weak_ptr<nodetool::detail::TaskState> inner;
    void operator()() const {
        if (auto state = inner.lock()) state->cancel(false);
    }
};

// Links `op` to `out`, forwarding caller stop requests (and an optional facade stop token)
// to `op` while keeping the stop callback lifetimes TSan-safe.
template<class A, class B, class F>
void linkOp(Op<A> op, Completion<B> out, F onResult, std::stop_token extraStop = {}) {
    using Callback = std::stop_callback<CancelInnerOp>;
    struct StopGuards {
        std::optional<Callback> caller;
        std::optional<Callback> extra;
    };
    // Shared between the calling frame and the forward lambda so the callbacks live
    // until both finish without concurrent reads/writes of the optionals.
    auto stopGuards = std::make_shared<StopGuards>();
    auto inner = std::move(op).forward([out, stopGuards, onResult = std::move(onResult)](Result<A> value) mutable {
        onResult(std::move(value), out);
    });
    stopGuards->caller.emplace(out.stopToken(), CancelInnerOp{inner});
    if (extraStop.stop_possible()) {
        stopGuards->extra.emplace(extraStop, CancelInnerOp{std::move(inner)});
    }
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
// in-flight op guards. Watch callbacks capture only std::weak_ptr<Shared> so an
// undropped Subscription never keeps Datastore or writer.lock alive.
struct LocalDocuments::Shared {
    Shared(std::shared_ptr<datastore::Datastore> datastorePtr, bool ownsStoreFlag, DocumentGrants initialGrants)
        : store(std::move(datastorePtr)), ownsStore(ownsStoreFlag), grants(std::move(initialGrants)) {}

    // Shared with the app (when borrowed) and with async closures that may outlive this facade.
    const std::shared_ptr<datastore::Datastore> store;
    const bool ownsStore = false;

    mutable std::mutex mutex;
    std::condition_variable opsDone;
    DocumentGrants grants;      // guarded by mutex
    bool shuttingDown = false;  // guarded by mutex
    std::size_t activeOps = 0;  // guarded by mutex
    std::stop_source stop;      // thread-safe: silences watch delivery on shutdown
    std::stop_source opsStop;   // thread-safe: cancels this facade's in-flight ops on shutdown
};

namespace {

// Thread-safe RAII token tracking one in-flight operation on a LocalDocuments facade.
// Constructed while holding shared->mutex after incrementing activeOps; destruction
// decrements activeOps under shared->mutex and notifies opsDone when zero.
class ActiveOpGuard {
public:
    explicit ActiveOpGuard(std::shared_ptr<LocalDocuments::Shared> shared) : m_shared(std::move(shared)) {}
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
    std::shared_ptr<LocalDocuments::Shared> m_shared;
};

std::shared_ptr<ActiveOpGuard> beginActiveOpLocked(const std::shared_ptr<LocalDocuments::Shared>& shared) {
    ++shared->activeOps;
    // Shared only with std::function forward lambdas (which require copyability).
    return std::make_shared<ActiveOpGuard>(shared);
}

Op<SaveResult> submitSave(const std::shared_ptr<LocalDocuments::Shared>& shared, const std::shared_ptr<Lane>& work,
                          SaveRequest request) {
    if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
        return failed<SaveResult>(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
    }
    if (request.editingInstance.empty()) {
        request.editingInstance = std::string(shared->store->instanceId());
    }
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(shared->mutex);
        if (shared->shuttingDown) {
            return failed<SaveResult>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(shared->grants.writeDocuments, request.kind)) {
            return failed<SaveResult>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
        ownerId = shared->grants.ownerId;
        guard = beginActiveOpLocked(shared);
    }

    // Parse JSON, assemble the local save envelope, and run strict timeline schema validation
    // on the work lane so LocalDocuments::save returns immediately on the caller/UI thread.
    auto prepOp = work->submit<std::string>(
        Priority::Interactive,
        [shared, guard, request = std::move(request)](std::stop_token laneStop) -> Result<std::string> {
            if (laneStop.stop_requested() || shared->opsStop.stop_requested()) {
                return nodetool::detail::cancelled();
            }
            auto inputJson = buildLocalSaveInput(request);
            if (!inputJson) return inputJson.error();
            if (laneStop.stop_requested() || shared->opsStop.stop_requested()) {
                return nodetool::detail::cancelled();
            }
            return inputJson;
        });

    Completion<SaveResult> out;
    auto op = out.operation();
    linkOp(
        std::move(prepOp), std::move(out),
        [shared, guard = std::move(guard), ownerId = std::move(ownerId)](Result<std::string> prepared,
                                                                         Completion<SaveResult> done) mutable {
            if (!prepared) {
                done.complete(prepared.error());
                return;
            }
            if (done.stopToken().stop_requested() || shared->opsStop.stop_requested()) {
                done.complete(nodetool::detail::cancelled());
                return;
            }
            auto callOp = shared->store->callWriteAs(std::move(ownerId), "save", std::move(prepared).value(),
                                                     Priority::Interactive, shared->opsStop.get_token());
            linkOp(std::move(callOp), std::move(done),
                   [guard = std::move(guard)](Result<Bytes> reply, Completion<SaveResult> finalDone) mutable {
                       if (!reply) {
                           finalDone.complete(reply.error());
                           return;
                       }
                       const Json row = Json::parse(textOf(reply.value()), nullptr, false);
                       if (row.is_discarded() || !row.is_object()) {
                           finalDone.complete(Error{Errc::Corrupt, "save reply is not a JSON object", {}});
                           return;
                       }
                       SaveResult result{revisionOf(row), row.value("projectId", std::string()),
                                         row.value("replayed", false)};
                       if (result.revision.updatedAt.empty()) {
                           finalDone.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}});
                           return;
                       }
                       finalDone.complete(std::move(result));
                   });
        },
        shared->opsStop.get_token());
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
        std::shared_ptr<ActiveOpGuard> guard;
        {
            std::lock_guard lock(shared->mutex);
            if (shared->shuttingDown) {
                return failed<Bytes>(Error{Errc::Cancelled, "Documents is shutting down", {}});
            }
            ownerId = shared->grants.ownerId;
            guard = beginActiveOpLocked(shared);
        }
        Completion<Bytes> out;
        auto op = out.operation();
        auto callOp = shared->store->callWriteAs(std::move(ownerId), std::move(procedure), std::move(input), priority,
                                                 shared->opsStop.get_token());
        linkOp(std::move(callOp), std::move(out),
               [guard = std::move(guard)](Result<Bytes> reply, Completion<Bytes> done) mutable {
                   done.complete(std::move(reply));
               });
        return op;
    };
}

const std::shared_ptr<datastore::Datastore>& LocalDocuments::datastore() const noexcept { return m_shared->store; }

Op<DocumentEnvelope> LocalDocuments::load(DocumentKind kind, std::string id, Priority p) {
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<DocumentEnvelope>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(m_shared->grants.readDocuments, kind) && !granted(m_shared->grants.writeDocuments, kind)) {
            return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
        }
        ownerId = m_shared->grants.ownerId;
        guard = beginActiveOpLocked(m_shared);
    }

    const std::string input = Json{{"kind", documentKindName(kind)}, {"id", id}}.dump();
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    // A read-only datastore has no write module: the read module loads the same row.
    auto& store = *m_shared->store;
    auto callOp = !store.hasWriteProcedure("load") && store.hasReadProcedure("documents.load")
        ? store.callReadAs(std::move(ownerId), "documents.load", input, p, m_shared->opsStop.get_token())
        : store.callWriteAs(std::move(ownerId), "load", input, p, m_shared->opsStop.get_token());
    linkOp(std::move(callOp), std::move(out),
           [guard = std::move(guard), kind, id = std::move(id)](Result<Bytes> reply,
                                                                Completion<DocumentEnvelope> done) mutable {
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
               done.complete(DocumentEnvelope{kind, std::move(id), revisionOf(row, kind), bytesOf(text)});
           });
    return op;
}

Op<DocumentEnvelope> LocalDocuments::create(DocumentKind kind, Bytes input) {
    std::string ownerId;
    std::string defaultProjectId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<DocumentEnvelope>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(m_shared->grants.writeDocuments, kind)) {
            return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
        if (!m_shared->store->hasWriteProcedure("create")) {
            return failed<DocumentEnvelope>(Error{Errc::Unsupported, "create is not in the local backend yet", {}});
        }
        ownerId = m_shared->grants.ownerId;
        defaultProjectId = m_shared->grants.projectId;
        guard = beginActiveOpLocked(m_shared);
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
    auto callOp = m_shared->store->callWriteAs(std::move(ownerId), "create", payload.dump(), Priority::Interactive,
                                               m_shared->opsStop.get_token());
    linkOp(std::move(callOp), std::move(out),
           [guard = std::move(guard), kind](Result<Bytes> reply, Completion<DocumentEnvelope> done) mutable {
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
               done.complete(DocumentEnvelope{kind, createdId, rev, bytesOf(text)});
           });
    return op;
}

Op<SaveResult> LocalDocuments::save(SaveRequest request) { return submitSave(m_shared, m_work, std::move(request)); }

Op<void> LocalDocuments::remove(DocumentKind kind, std::string id) {
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<void>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(m_shared->grants.writeDocuments, kind)) {
            return failed<void>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
        if (!m_shared->store->hasWriteProcedure("remove")) {
            return failed<void>(Error{Errc::Unsupported, "remove is not in the local backend yet", {}});
        }
        ownerId = m_shared->grants.ownerId;
        guard = beginActiveOpLocked(m_shared);
    }

    const std::string payload = Json{{"kind", saveKindName(kind)}, {"id", id}}.dump();
    Completion<void> out;
    auto op = out.operation();
    auto callOp = m_shared->store->callWriteAs(std::move(ownerId), "remove", payload, Priority::Interactive,
                                               m_shared->opsStop.get_token());
    linkOp(std::move(callOp), std::move(out),
           [guard = std::move(guard)](Result<Bytes> reply, Completion<void> done) mutable {
               if (!reply) {
                   done.complete(reply.error());
                   return;
               }
               done.complete(Result<void>{});
           });
    return op;
}

Op<Bytes> LocalDocuments::workflowVersions(VersionCall call, Bytes input) {
    const bool write = call != VersionCall::List && call != VersionCall::Get;
    const std::string procedure = "versions." + std::string(versionCallName(call));
    std::string ownerId;
    std::shared_ptr<ActiveOpGuard> guard;
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<Bytes>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        const bool ok = write ? granted(m_shared->grants.writeDocuments, DocumentKind::Workflow)
                              : granted(m_shared->grants.readDocuments, DocumentKind::Workflow) ||
                                    granted(m_shared->grants.writeDocuments, DocumentKind::Workflow);
        if (!ok) {
            return failed<Bytes>(Error{Errc::NotGranted, "document grant denied", write ? "writeDocuments" : "readDocuments"});
        }
        if (!m_shared->store->hasWriteProcedure(procedure)) {
            return failed<Bytes>(Error{Errc::Unsupported, procedure + " is not in the local backend", {}});
        }
        ownerId = m_shared->grants.ownerId;
        guard = beginActiveOpLocked(m_shared);
    }
    const Json body = Json::parse(textOf(input), nullptr, false);
    if (body.is_discarded() || !body.is_object()) {
        return failed<Bytes>(Error{Errc::Invalid, "version input is not a JSON object", {}});
    }
    Completion<Bytes> out;
    auto op = out.operation();
    auto callOp = m_shared->store->callWriteAs(std::move(ownerId), procedure, body.dump(), Priority::Interactive,
                                               m_shared->opsStop.get_token());
    linkOp(std::move(callOp), std::move(out),
           [guard = std::move(guard)](Result<Bytes> reply, Completion<Bytes> done) mutable {
               done.complete(std::move(reply));
           });
    return op;
}

Subscription LocalDocuments::watch(WatchFilter filter, std::shared_ptr<Receiver> on, WatchCallback fn) {
    if (!on || !fn) return {};
    std::weak_ptr<Shared> weakShared = m_shared;
    return m_shared->store->changes().subscribe(
        std::move(on), [weakShared = std::move(weakShared), filter = std::move(filter),
                        fn = std::move(fn)](datastore::ChangeEvent ev) {
            auto shared = weakShared.lock();
            if (!shared || shared->stop.stop_requested()) return;
            const auto docKind = documentKindFromChangeKind(ev.kind);
            if (!docKind.has_value()) return;
            const auto mapped = changeEventFromString(ev.change);
            if (!mapped.has_value()) return;
            const bool isIdFreeResync = (*mapped == ChangeEvent::Resync && ev.id.empty());

            if (filter.kind.has_value() && *filter.kind != *docKind) return;
            if (!filter.documentId.empty() && !isIdFreeResync && filter.documentId != ev.id) return;
            if (!filter.projectId.empty()) {
                if (isIdFreeResync) {
                    if (!ev.projectId.empty() && filter.projectId != ev.projectId) return;
                } else {
                    if (filter.projectId != ev.projectId) return;
                }
            }

            {
                std::lock_guard lock(shared->mutex);
                if (shared->shuttingDown) return;
                // Owner isolation: never deliver another owner's metadata or unlabeled ID-bearing events.
                if (!(isIdFreeResync && ev.ownerId.empty())) {
                    if (ev.ownerId.empty() || ev.ownerId != shared->grants.ownerId) return;
                }
                if (!granted(shared->grants.readDocuments, *docKind) &&
                    !granted(shared->grants.writeDocuments, *docKind)) {
                    return;
                }
                if (!shared->grants.projectId.empty()) {
                    if (isIdFreeResync) {
                        if (!ev.projectId.empty() && shared->grants.projectId != ev.projectId) return;
                    } else {
                        if (shared->grants.projectId != ev.projectId) return;
                    }
                }
            }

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
    m_shared->opsStop.request_stop();
    bool opsFinished = false;
    {
        std::unique_lock lock(m_shared->mutex);
        opsFinished = m_shared->opsDone.wait_until(lock, deadline, [this] { return m_shared->activeOps == 0; });
    }
    const auto storeStatus =
        m_shared->ownsStore && m_shared->store ? m_shared->store->shutdown(deadline) : ShutdownStatus::Complete;
    const auto workStatus = m_ownsWork ? m_work->shutdown(deadline) : ShutdownStatus::Complete;
    if (!opsFinished || storeStatus != ShutdownStatus::Complete || workStatus != ShutdownStatus::Complete) {
        return ShutdownStatus::TimedOut;
    }
    return ShutdownStatus::Complete;
}

std::function<Op<SaveResult>(SaveRequest)> LocalDocuments::saver() const {
    return [shared = m_shared, work = m_work](SaveRequest request) {
        return submitSave(shared, work, std::move(request));
    };
}

} // namespace nodetool::documents::local
