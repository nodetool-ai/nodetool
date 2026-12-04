#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "server_probe.h"
#include "write_lane.h"
#include "writer_owner.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <memory>
#include <random>
#include <string>
#include <string_view>
#include <utility>

namespace nodetool::documents::local {

namespace {

std::string pathToUtf8(const std::filesystem::path& path) {
    const auto u8 = path.u8string();
    return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    id.reserve(32);
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xfU]);
    return id;
}

} // namespace

ServerProbe probeLocalServer(std::uint16_t port, std::chrono::milliseconds timeout) {
    if (port == 0) return ServerProbe::NoServer;
    const auto result =
        internal::probeReady("http://127.0.0.1:" + std::to_string(port), std::nullopt, timeout);
    switch (result.status) {
        case internal::ReadyStatus::NoServer:
            return ServerProbe::NoServer;
        case internal::ReadyStatus::MatchedInstance:
        case internal::ReadyStatus::OtherServer:
            return ServerProbe::Ready;
    }
    return ServerProbe::NoServer;
}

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

    const std::filesystem::path canonicalDb = internal::canonicalDatabasePath(options.database);
    const std::filesystem::path lockDir = canonicalDb.parent_path();
    auto acquired = WriterLock::acquire(lockDir, "migrate");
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

// Thread-safe facade state. All mutable backend ownership and transition state lives inside WriterOwner.
struct LocalDocuments::Shared {
    explicit Shared(std::shared_ptr<internal::WriterOwner> ownerPtr) : owner(std::move(ownerPtr)) {}

    // Shared with LocalDocuments, saver(), and writeCaller() whose ops can outlive the facade.
    std::shared_ptr<internal::WriterOwner> owner;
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
        return shared->owner->callWriteModule(std::move(procedure), std::move(input), priority);
    };
}

std::function<Op<std::string>(std::string, std::string, bool)> LocalDocuments::serverCaller() const {
    return [shared = m_shared](std::string procedure, std::string input, bool mutation) {
        return shared->owner->callServerTrpc(std::move(procedure), std::move(input), mutation);
    };
}

std::function<BackendMode()> LocalDocuments::modeReader() const {
    return [shared = m_shared]() { return shared->owner->mode(); };
}

Op<DocumentEnvelope> LocalDocuments::load(DocumentKind kind, std::string id, Priority p) {
    return m_shared->owner->load(kind, std::move(id), p);
}

Op<DocumentEnvelope> LocalDocuments::create(DocumentKind kind, Bytes input) {
    return m_shared->owner->create(kind, std::move(input));
}

Op<SaveResult> LocalDocuments::save(SaveRequest request) { return m_shared->owner->save(std::move(request)); }

Op<void> LocalDocuments::remove(DocumentKind kind, std::string id) {
    return m_shared->owner->remove(kind, std::move(id));
}

std::string_view LocalDocuments::backend() const noexcept { return m_shared->owner->backendName(); }

BackendMode LocalDocuments::mode() const noexcept { return m_shared->owner->mode(); }

bool LocalDocuments::holdsWriterLock() const { return m_shared->owner->holdsWriterLock(); }

std::uint64_t LocalDocuments::transitionEpoch() const noexcept { return m_shared->owner->transitionEpoch(); }

Result<BackendMode> LocalDocuments::reprobe(std::chrono::steady_clock::time_point deadline) {
    return m_shared->owner->reprobe(deadline);
}

Result<BackendMode> LocalDocuments::reprobe() { return m_shared->owner->reprobe(); }

std::string_view LocalDocuments::instanceId() const noexcept { return m_shared->owner->instanceId(); }

DocumentGrants LocalDocuments::grants() const { return m_shared->owner->grants(); }

void LocalDocuments::setProject(std::string projectId) { m_shared->owner->setProject(std::move(projectId)); }

ShutdownStatus LocalDocuments::shutdown(std::chrono::steady_clock::time_point deadline) {
    const auto ownerStatus = m_shared->owner->shutdown(deadline);
    const auto workStatus = m_work->shutdown(deadline);
    return ownerStatus == ShutdownStatus::Complete ? workStatus : ownerStatus;
}

std::function<Op<SaveResult>(SaveRequest)> LocalDocuments::saver() const {
    return [shared = m_shared](SaveRequest request) { return shared->owner->save(std::move(request)); };
}

} // namespace nodetool::documents::local
