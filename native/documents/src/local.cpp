#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "server_probe.h"
#include "write_lane.h"
#include "writer_owner.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <algorithm>
#include <cstring>
#include <memory>
#include <random>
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
    std::memcpy(out.data(), text.data(), text.size());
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

template<class K> bool granted(const std::vector<K>& kinds, K kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    id.reserve(32);
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xfU]);
    return id;
}

// Three per kind table (CHANGE_LOG_TABLES of @nodetool-ai/models).
constexpr int kChangeLogTriggers = 30;

} // namespace

ServerProbe probeLocalServer(std::uint16_t port, std::chrono::milliseconds timeout) {
    if (port == 0) return ServerProbe::NoServer;
    const auto result =
        internal::probeReady("http://127.0.0.1:" + std::to_string(port), std::nullopt, timeout);
    switch (result.status) {
        case internal::ReadyStatus::NoServer:
            return ServerProbe::NoServer;
        case internal::ReadyStatus::MatchedInstance:
        case internal::ReadyStatus::ChangeLogServer:
            return ServerProbe::ChangeLogServer;
        case internal::ReadyStatus::OlderServer:
            return ServerProbe::OlderServer;
    }
    return ServerProbe::NoServer;
}

bool hasLocalWriteSchema(const std::filesystem::path& database) {
    sqlite3* raw = nullptr;
    const int opened = sqlite3_open_v2(database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    if (opened != SQLITE_OK) return false;
    const auto count = [&](const char* sql) {
        sqlite3_stmt* stmt = nullptr;
        if (sqlite3_prepare_v2(db.get(), sql, -1, &stmt, nullptr) != SQLITE_OK) return -1;
        const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
        return sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : -1;
    };
    return count("select count(*) from sqlite_master where type = 'table' and name in ('document_mutations', 'change_log')") == 2 &&
           count("select count(*) from sqlite_master where type = 'trigger' and tbl_name <> 'change_log' and name like 'change_log_%'") ==
               kChangeLogTriggers;
}

Result<std::size_t> migrateDatabase(const LocalOptions& options) {
    if (options.writeBytecode.empty()) {
        return Error{Errc::Invalid, "migrateDatabase needs the write module", "writeBytecode"};
    }
    std::error_code error;
    std::filesystem::create_directories(options.database.parent_path(), error);
    if (error) return Error{Errc::Internal, "cannot make the data folder: " + error.message(), "database"};

    WriterLock lock;
    if (options.requireSingleWriter) {
        auto acquired = WriterLock::acquire(options.database.parent_path(), "migrate");
        if (!acquired) return acquired.error();
        lock = std::move(acquired).value();
    }

    auto lane = WriteLane::open({options.writeBytecode, options.writeManifest, options.database, "migrate",
                                 options.writeHeapBytes, options.projectFolders},
                                std::move(lock));
    auto answer = lane->call("migrate", "{}", Priority::Interactive).wait();
    (void)lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    if (!answer) return answer.error();
    const auto& bytes = answer.value();
    try {
        const auto parsed = nlohmann::json::parse(
            std::string_view(reinterpret_cast<const char*>(bytes.view().data()), bytes.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        return parsed.at("applied").size();
    } catch (const nlohmann::json::exception& e) {
        return Error{Errc::Internal, std::string("the migrate answer is not valid: ") + e.what(), "migrate"};
    }
}

// Thread-safe facade state. All mutable backend ownership state lives inside WriterOwner.
struct LocalDocuments::Shared {
    explicit Shared(std::shared_ptr<internal::WriterOwner> ownerPtr) : owner(std::move(ownerPtr)) {}

    // Shared with LocalDocuments, saver(), and writeCaller() whose ops can outlive the facade.
    std::shared_ptr<internal::WriterOwner> owner;

    Op<SaveResult> save(SaveRequest request) const {
        if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
            return failed<SaveResult>(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
        }
        const auto currentGrants = owner->grants();
        if (!granted(currentGrants.writeDocuments, request.kind)) {
            return failed<SaveResult>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
        if (request.editingInstance.empty()) {
            request.editingInstance = owner->instanceId();
        }
        const auto active = owner->snapshot();
        if (active.mode == BackendMode::Server && active.server) {
            return active.server->save(std::move(request));
        }
        if (active.mode != BackendMode::Local || !active.writes) {
            return failed<SaveResult>(active.refusal);
        }

        const Json body = Json::parse(textOf(request.body), nullptr, false);
        if (!body.is_object()) return failed<SaveResult>(Error{Errc::Invalid, "save input is not a JSON object", {}});
        Json input = request.kind == DocumentKind::Workflow ? Json{{"body", body}} : body;
        input["kind"] = saveKindName(request.kind);
        input["id"] = request.id;
        input["baseUpdatedAt"] = request.base.updatedAt;
        input["mutationId"] = request.mutationId;
        input["editingInstance"] = request.editingInstance;
        Completion<SaveResult> out;
        auto op = out.operation();
        detail::link(active.writes->call("save", input.dump(), Priority::Interactive), out,
                     [](Result<Bytes> reply, Completion<SaveResult> done) {
                         if (!reply) {
                             done.complete(reply.error());
                             return;
                         }
                         const Json row = Json::parse(textOf(reply.value()), nullptr, false);
                         if (!row.is_object()) {
                             done.complete(Error{Errc::Corrupt, "save reply is not a JSON object", {}});
                             return;
                         }
                         SaveResult result{revisionOf(row), row.value("projectId", std::string()),
                                           row.value("replayed", false)};
                         if (result.revision.updatedAt.empty()) {
                             done.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}});
                             return;
                         }
                         done.complete(std::move(result));
                     });
        return op;
    }
};

Result<std::unique_ptr<LocalDocuments>> LocalDocuments::open(LocalOptions options, DocumentGrants grants) {
    auto owner = internal::WriterOwner::open(std::move(options), std::move(grants), newInstanceId());
    if (!owner) return owner.error();
    return std::make_unique<LocalDocuments>(std::make_shared<Shared>(std::move(owner).value()));
}

LocalDocuments::LocalDocuments(std::shared_ptr<Shared> shared) : m_shared(std::move(shared)) {}

LocalDocuments::LocalDocuments(std::shared_ptr<WriteLane> writes, Error refusal, DocumentGrants grants,
                               std::string instanceId)
    : m_shared(std::make_shared<Shared>(
          internal::WriterOwner::fromExisting(std::move(writes), std::move(refusal), std::move(grants),
                                              std::move(instanceId)))) {}

LocalDocuments::~LocalDocuments() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

std::function<Op<Bytes>(std::string, std::string, Priority)> LocalDocuments::writeCaller() const {
    return [shared = m_shared](std::string procedure, std::string input, Priority priority) {
        const auto active = shared->owner->snapshot();
        if (active.mode != BackendMode::Local || !active.writes) {
            return failed<Bytes>(active.refusal);
        }
        return active.writes->call(std::move(procedure), std::move(input), priority);
    };
}

Op<DocumentEnvelope> LocalDocuments::load(DocumentKind kind, std::string id, Priority p) {
    const auto currentGrants = m_shared->owner->grants();
    if (!granted(currentGrants.readDocuments, kind) && !granted(currentGrants.writeDocuments, kind)) {
        return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
    }
    const auto active = m_shared->owner->snapshot();
    if (active.mode == BackendMode::Server && active.server) {
        return active.server->load(kind, std::move(id), p);
    }
    if (active.mode != BackendMode::Local || !active.writes) {
        return failed<DocumentEnvelope>(active.refusal);
    }
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    const Json input = {{"kind", documentKindName(kind)}, {"id", id}};
    detail::link(active.writes->call("load", input.dump(), p), out,
                 [kind, id](Result<Bytes> reply, Completion<DocumentEnvelope> done) {
                     if (!reply) {
                         done.complete(reply.error());
                         return;
                     }
                     const std::string text = textOf(reply.value());
                     const Json row = Json::parse(text, nullptr, false);
                     if (!row.is_object()) {
                         done.complete(Error{Errc::Corrupt, "load reply is not a JSON object", {}});
                         return;
                     }
                     done.complete(DocumentEnvelope{kind, id, revisionOf(row), bytesOf(text)});
                 });
    return op;
}

Op<DocumentEnvelope> LocalDocuments::create(DocumentKind kind, Bytes input) {
    const auto active = m_shared->owner->snapshot();
    if (active.mode == BackendMode::Server && active.server) {
        return active.server->create(kind, std::move(input));
    }
    return failed<DocumentEnvelope>(Error{Errc::Unsupported, "create is not in the local backend yet", {}});
}

Op<SaveResult> LocalDocuments::save(SaveRequest request) { return m_shared->save(std::move(request)); }

Op<void> LocalDocuments::remove(DocumentKind kind, std::string id) {
    const auto active = m_shared->owner->snapshot();
    if (active.mode == BackendMode::Server && active.server) {
        return active.server->remove(kind, std::move(id));
    }
    return failed<void>(Error{Errc::Unsupported, "remove is not in the local backend yet", {}});
}

std::string_view LocalDocuments::backend() const noexcept { return m_shared->owner->backendName(); }

BackendMode LocalDocuments::mode() const noexcept { return m_shared->owner->mode(); }

bool LocalDocuments::holdsWriterLock() const { return m_shared->owner->holdsWriterLock(); }

std::string_view LocalDocuments::instanceId() const noexcept { return m_shared->owner->instanceId(); }

DocumentGrants LocalDocuments::grants() const { return m_shared->owner->grants(); }

void LocalDocuments::setProject(std::string projectId) { m_shared->owner->setProject(std::move(projectId)); }

ShutdownStatus LocalDocuments::shutdown(std::chrono::steady_clock::time_point deadline) {
    const auto ownerStatus = m_shared->owner->shutdown(deadline);
    const auto workStatus = m_work->shutdown(deadline);
    return ownerStatus == ShutdownStatus::Complete ? workStatus : ownerStatus;
}

std::function<Op<SaveResult>(SaveRequest)> LocalDocuments::saver() const {
    return [shared = m_shared](SaveRequest request) { return shared->save(std::move(request)); };
}

} // namespace nodetool::documents::local
