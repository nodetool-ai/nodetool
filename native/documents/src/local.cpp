#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "write_lane.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <stop_token>
#include <string>
#include <string_view>
#include <system_error>
#include <utility>
#include <vector>

namespace nodetool::documents::local {

namespace {

using Json = nlohmann::json;

std::string pathToUtf8(const std::filesystem::path& path) {
    const auto u8 = path.u8string();
    return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

std::filesystem::path canonicalDatabasePath(const std::filesystem::path& database) {
    if (database.empty()) return {};
    std::error_code ec;
    auto canonical = std::filesystem::weakly_canonical(database, ec);
    if (!ec && !canonical.empty()) return canonical;
    ec.clear();
    auto abs = std::filesystem::absolute(database, ec);
    if (!ec && !abs.empty()) return abs.lexically_normal();
    return database.lexically_normal();
}

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    id.reserve(32);
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xfU]);
    return id;
}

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

bool granted(const std::vector<DocumentKind>& kinds, DocumentKind kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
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
    sqlite3* raw = nullptr;
    const std::string utf8Path = pathToUtf8(database);
    const int opened = sqlite3_open_v2(utf8Path.c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    if (opened != SQLITE_OK) return false;

    static constexpr std::array<std::string_view, 9> kRequiredColumns = {
        "id",
        "kind",
        "document_id",
        "mutation_id",
        "result_updated_at",
        "schema_version",
        "stripped_json",
        "left_file_json",
        "created_at",
    };
    std::array<bool, kRequiredColumns.size()> found{};

    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db.get(), "PRAGMA table_info(document_mutations)", -1, &stmt, nullptr) != SQLITE_OK) {
        return false;
    }
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        const auto* rawName = sqlite3_column_text(stmt, 1);
        if (rawName == nullptr) continue;
        const std::string_view colName(
            reinterpret_cast<const char*>(rawName));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite UTF-8 text
        for (std::size_t i = 0; i < kRequiredColumns.size(); ++i) {
            if (colName == kRequiredColumns[i]) {
                found[i] = true;
                break;
            }
        }
    }
    return std::ranges::all_of(found, [](bool present) { return present; });
}

Result<std::size_t> migrateDatabase(const LocalOptions& options) {
    if (options.writeBytecode.empty()) {
        return Error{Errc::Invalid, "migrateDatabase needs the write module", "writeBytecode"};
    }
    std::error_code error;
    if (!options.database.parent_path().empty()) {
        std::filesystem::create_directories(options.database.parent_path(), error);
        if (error) return Error{Errc::Internal, "cannot make the data folder: " + error.message(), "database"};
    }

    const std::filesystem::path canonicalDb = canonicalDatabasePath(options.database);
    const std::filesystem::path lockDir = canonicalDb.parent_path();
    auto acquired = WriterLock::acquire(lockDir, "migrate", options.appName);
    if (!acquired) return acquired.error();

    auto laneRes = WriteLane::open({options.writeBytecode, options.writeManifest, canonicalDb, "migrate",
                                    options.writeHeapBytes, options.projectFolders},
                                   std::move(acquired).value());
    if (!laneRes) return laneRes.error();
    auto lane = std::move(laneRes).value();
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

// Thread-safe state shared between LocalDocuments, saver(), and writeCaller(),
// whose operations can outlive this facade.
struct LocalDocuments::Shared {
    Shared(std::shared_ptr<WriteLane> writesPtr, Error refusalError, DocumentGrants initialGrants, std::string instId)
        : writes(std::move(writesPtr)), refusal(std::move(refusalError)), instanceId(std::move(instId)),
          grants(std::move(initialGrants)) {}

    // Immutable after construction; nullable when writes are disabled/refused.
    // Shared with WriteLane operations that can outlive this facade.
    const std::shared_ptr<WriteLane> writes;
    const Error refusal;
    const std::string instanceId;

    mutable std::mutex mutex;
    DocumentGrants grants;  // guarded by mutex
    bool shuttingDown = false;  // guarded by mutex
};

namespace {

Op<SaveResult> submitSave(const std::shared_ptr<LocalDocuments::Shared>& shared, SaveRequest request) {
    if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
        return failed<SaveResult>(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
    }
    if (request.editingInstance.empty()) {
        request.editingInstance = shared->instanceId;
    }
    auto inputJson = buildLocalSaveInput(request);
    if (!inputJson) return failed<SaveResult>(inputJson.error());

    {
        std::lock_guard lock(shared->mutex);
        if (shared->shuttingDown) {
            return failed<SaveResult>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(shared->grants.writeDocuments, request.kind)) {
            return failed<SaveResult>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        }
    }
    if (!shared->writes) return failed<SaveResult>(shared->refusal);

    Completion<SaveResult> out;
    auto op = out.operation();
    auto callOp = shared->writes->call("save", std::move(inputJson).value(), Priority::Interactive);
    linkOp(std::move(callOp), std::move(out), [](Result<Bytes> reply, Completion<SaveResult> done) {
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
        done.complete(std::move(result));
    });
    return op;
}

} // namespace

Result<std::unique_ptr<LocalDocuments>> LocalDocuments::open(LocalOptions options, DocumentGrants grants) {
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Documents needs DocumentGrants::ownerId", "ownerId"};
    }
    std::error_code fsError;
    if (!std::filesystem::is_regular_file(options.database, fsError)) {
        return Error{Errc::NotFound, "no NodeTool database at " + pathToUtf8(options.database), "database"};
    }

    const std::string instanceId = options.instanceId.empty() ? newInstanceId() : std::move(options.instanceId);
    const std::filesystem::path canonicalDb = canonicalDatabasePath(options.database);
    const std::filesystem::path lockDir = canonicalDb.parent_path();

    // Acquire `<dbDir>/writer.lock` immediately (non-blocking) before touching SQLite.
    auto acquired = WriterLock::acquire(lockDir, instanceId, options.appName);
    if (!acquired) return acquired.error();

    Error refusal{Errc::Unsupported, "local document writes are not configured", "documents"};
    if (options.writeBytecode.empty()) {
        return std::make_unique<LocalDocuments>(
            std::make_shared<Shared>(nullptr, std::move(refusal), std::move(grants), instanceId),
            std::move(options.work));
    }
    if (!hasLocalWriteSchema(canonicalDb)) {
        refusal = Error{Errc::SchemaMismatch, "the database has no compatible document_mutations schema", "database"};
        return std::make_unique<LocalDocuments>(
            std::make_shared<Shared>(nullptr, std::move(refusal), std::move(grants), instanceId),
            std::move(options.work));
    }

    WriteLaneOptions laneOpts{std::move(options.writeBytecode), std::move(options.writeManifest), canonicalDb,
                              grants.ownerId,                   options.writeHeapBytes,
                              std::move(options.projectFolders)};
    auto lane = WriteLane::open(std::move(laneOpts), std::move(acquired).value());
    if (!lane) return lane.error();

    auto shared = std::make_shared<Shared>(std::shared_ptr<WriteLane>(std::move(lane).value()), std::move(refusal),
                                           std::move(grants), instanceId);
    return std::make_unique<LocalDocuments>(std::move(shared), std::move(options.work));
}

LocalDocuments::LocalDocuments(std::shared_ptr<Shared> shared, std::shared_ptr<Lane> work)
    : m_shared(std::move(shared)), m_work(work ? std::move(work) : std::make_shared<Lane>(1)),
      m_ownsWork(work == nullptr) {}

LocalDocuments::LocalDocuments(std::shared_ptr<WriteLane> writes, Error refusal, DocumentGrants grants,
                               std::string instanceId, std::shared_ptr<Lane> work)
    : LocalDocuments(
          std::make_shared<Shared>(std::move(writes), std::move(refusal), std::move(grants), std::move(instanceId)),
          std::move(work)) {}

LocalDocuments::~LocalDocuments() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

std::function<Op<Bytes>(std::string, std::string, Priority)> LocalDocuments::writeCaller() const {
    return [shared = m_shared](std::string procedure, std::string input, Priority priority) {
        {
            std::lock_guard lock(shared->mutex);
            if (shared->shuttingDown) {
                return failed<Bytes>(Error{Errc::Cancelled, "Documents is shutting down", {}});
            }
        }
        if (!shared->writes) return failed<Bytes>(shared->refusal);
        return shared->writes->call(std::move(procedure), std::move(input), priority);
    };
}

Op<DocumentEnvelope> LocalDocuments::load(DocumentKind kind, std::string id, Priority p) {
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<DocumentEnvelope>(Error{Errc::Cancelled, "Documents is shutting down", {}});
        }
        if (!granted(m_shared->grants.readDocuments, kind) && !granted(m_shared->grants.writeDocuments, kind)) {
            return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
        }
    }
    if (!m_shared->writes) return failed<DocumentEnvelope>(m_shared->refusal);

    const std::string input = Json{{"kind", documentKindName(kind)}, {"id", id}}.dump();
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    auto callOp = m_shared->writes->call("load", input, p);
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

Op<DocumentEnvelope> LocalDocuments::create(DocumentKind, Bytes) {
    return failed<DocumentEnvelope>(Error{Errc::Unsupported, "create is not in the local backend yet", {}});
}

Op<SaveResult> LocalDocuments::save(SaveRequest request) { return submitSave(m_shared, std::move(request)); }

Op<void> LocalDocuments::remove(DocumentKind, std::string) {
    return failed<void>(Error{Errc::Unsupported, "remove is not in the local backend yet", {}});
}

std::string_view LocalDocuments::backend() const noexcept { return "local"; }

bool LocalDocuments::holdsWriterLock() const { return m_shared->writes && m_shared->writes->holdsWriterLock(); }

std::string_view LocalDocuments::instanceId() const noexcept { return m_shared->instanceId; }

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
    const auto writeStatus = m_shared->writes ? m_shared->writes->shutdown(deadline) : ShutdownStatus::Complete;
    const auto workStatus = m_ownsWork ? m_work->shutdown(deadline) : ShutdownStatus::Complete;
    return writeStatus == ShutdownStatus::Complete ? workStatus : writeStatus;
}

std::function<Op<SaveResult>(SaveRequest)> LocalDocuments::saver() const {
    return [shared = m_shared](SaveRequest request) { return submitSave(shared, std::move(request)); };
}

} // namespace nodetool::documents::local
