#include "nodetool/host/local/host.h"

#include <nlohmann/json.hpp>

#include <random>

namespace nodetool::host::local {

namespace {

template<class T> Op<T> unsupported(std::string_view what) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(Error{Errc::Unsupported, std::string(what) + " is not in the local backend yet", {}});
    return op;
}

// Thread-safe: stateless.
class LocalMedia final : public MediaStore {
public:
    Op<void> resolve(std::span<const MediaRef>, Priority) override { return unsupported<void>("media"); }
    Op<MediaLease> acquire(MediaRef, MediaRequest) override { return unsupported<MediaLease>("media"); }
    void prefetch(MediaRef, MediaRequest) override {}
    Subscription watchProgress(std::shared_ptr<Receiver>, std::function<void(const MediaProgress&)>) override {
        return {};
    }
};

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xf]);
    return id;
}

} // namespace

struct LocalHost::Parts {
    LocalMedia media;
    std::unique_ptr<LocalDocuments> documents;
};

Result<std::size_t> migrateDatabase(const LocalOptions& options) {
    if (options.writeBytecode.empty()) {
        return Error{Errc::Invalid, "migrateDatabase needs the write module", "writeBytecode"};
    }
    std::error_code error;
    std::filesystem::create_directories(options.database.parent_path(), error);
    if (error) return Error{Errc::Internal, "cannot make the data folder: " + error.message(), "database"};
    // A lane of its own, which the migrations leave before any Host opens
    // the database.
    auto lane = ReadLane::open({options.writeBytecode, options.writeManifest, options.database, "migrate",
                                options.writeHeapBytes, true, options.projectFolders});
    auto answer = lane->call("migrate", "{}", Priority::Interactive).wait();
    (void)lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    if (!answer) return answer.error();
    const auto& bytes = answer.value();
    try {
        const auto parsed = nlohmann::json::parse(std::string_view(reinterpret_cast<const char*>(bytes.view().data()), bytes.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        return parsed.at("applied").size();
    } catch (const nlohmann::json::exception& e) {
        return Error{Errc::Internal, std::string("the migrate answer is not valid: ") + e.what(), "migrate"};
    }
}

Result<std::unique_ptr<LocalHost>> LocalHost::open(LocalOptions options, Grants grants) {
    if (grants.ownerId.empty()) return Error{Errc::Invalid, "a local Host needs Grants::ownerId", "ownerId"};
    std::error_code error;
    if (!std::filesystem::is_regular_file(options.database, error)) {
        return Error{Errc::NotFound, "no NodeTool database at " + options.database.string(), "database"};
    }
    // Local writes need the write module, the change_log schema, and no older
    // server on the folder (H:7.5).
    Error refusal{Errc::Unsupported, "local document writes are not configured", "documents"};
    std::shared_ptr<ReadLane> writes;
    if (!options.writeBytecode.empty()) {
        if (!hasLocalWriteSchema(options.database)) {
            refusal = Error{Errc::SchemaMismatch, "the database has no change_log or document_mutations", "database"};
        } else if (options.localServerPort != 0 &&
                   probeLocalServer(options.localServerPort, std::chrono::milliseconds(500)) == ServerProbe::OlderServer) {
            refusal = Error{Errc::ServerOwnsFolder, "a local server without change_log owns this folder", "documents"};
        } else {
            ReadOptions write{std::move(options.writeBytecode), std::move(options.writeManifest), options.database,
                              grants.ownerId, options.writeHeapBytes, true, std::move(options.projectFolders)};
            writes = std::shared_ptr<ReadLane>(ReadLane::open(std::move(write)));
        }
    }
    auto reads = ReadLane::open({std::move(options.readBytecode), std::move(options.readManifest),
                                 std::move(options.database), grants.ownerId, options.readHeapBytes});
    return std::make_unique<LocalHost>(std::move(grants), std::move(reads), std::move(writes), std::move(refusal));
}

LocalHost::LocalHost(Grants grants, std::unique_ptr<ReadLane> reads, std::shared_ptr<ReadLane> writes, Error writeRefusal)
    : m_grants(std::move(grants)), m_instanceId(newInstanceId()), m_reads(std::move(reads)), m_writes(std::move(writes)),
      m_rows(std::make_unique<Rows>(*m_reads, RowGrants{m_grants.readRows, m_grants.readDocuments})),
      m_parts(std::make_unique<Parts>()), m_writeRefusal(writeRefusal) {
    m_parts->documents = std::make_unique<LocalDocuments>(m_writes, std::move(writeRefusal), m_grants.readDocuments,
                                                          m_grants.writeDocuments, m_instanceId);
}

LocalHost::~LocalHost() {
    m_rows.reset();
    (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
}

std::function<Op<Bytes>(std::string, std::string, Priority)> LocalHost::writeCaller() const {
    return [writes = m_writes, refusal = m_writeRefusal](std::string procedure, std::string input, Priority priority) {
        if (!writes) {
            Completion<Bytes> refused;
            auto op = refused.operation();
            refused.complete(refusal);
            return op;
        }
        return writes->call(std::move(procedure), std::move(input), priority);
    };
}

MediaStore& LocalHost::media() { return m_parts->media; }

Documents& LocalHost::documents() { return *m_parts->documents; }

Grants LocalHost::grants() const {
    std::lock_guard lock(m_scopeMutex);
    return m_grants;
}

void LocalHost::setProject(std::string projectId) {
    std::lock_guard lock(m_scopeMutex);
    m_grants.projectId = std::move(projectId);
}

void LocalHost::grantMediaRoot(std::filesystem::path root) {
    std::lock_guard lock(m_scopeMutex);
    m_grants.mediaRoots.push_back(std::move(root));
}

ShutdownStatus LocalHost::shutdown(std::chrono::steady_clock::time_point deadline) {
    const auto writes = m_writes ? m_writes->shutdown(deadline) : ShutdownStatus::Complete;
    const auto reads = m_reads->shutdown(deadline);
    return writes == ShutdownStatus::Complete ? reads : writes;
}

} // namespace nodetool::host::local
