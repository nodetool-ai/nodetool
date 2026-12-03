#pragma once

#include "nodetool/host/host.h"
#include "nodetool/host/local/documents.h"
#include "nodetool/host/local/reads.h"

#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace nodetool::host::local {

// Immutable after open.
struct LocalOptions {
    std::filesystem::path database;          // the NodeTool SQLite database of the data folder
    std::vector<std::uint8_t> readBytecode;  // the read module, as module-build.mjs compiled it
    std::string readManifest;                // its manifest file, with the bytecode hash
    std::size_t readHeapBytes = std::size_t(256) << 20;
    // The write instance of documents. Empty: local writes are off.
    std::vector<std::uint8_t> writeBytecode;
    std::string writeManifest;
    std::size_t writeHeapBytes = std::size_t(512) << 20;
    // The project folders the write instance may write.
    std::vector<std::filesystem::path> projectFolders;
    // The configured local server. Nonzero: probed at open, and an older
    // server that answers keeps local writes off (ServerOwnsFolder).
    std::uint16_t localServerPort = 0;
};

// A first start in local mode: creates the database at options.database when
// it is missing and applies every pending migration, through the migrate
// procedure of the write module. Answers the number of migrations applied.
// Needs writeBytecode. Blocks until the migrations end. Worker threads only.
Result<std::size_t> migrateDatabase(const LocalOptions& options);

// The local backend (H:8.4): rows from the read guest on the Read lane, and
// documents from the write guest on the Write lane. open() starts the Read
// lane, and the read guest loads on it in the background, so open returns
// before the guest has started. The write guest loads at its first call.
// Local media is not in this version: its calls fail with Unsupported.
// Thread-safe: m_scopeMutex guards the session scope of m_grants. Every
// other member is immutable after open, and the lanes are thread-safe.
class LocalHost final : public Host {
public:
    // Invalid without grants.ownerId. NotFound when the database is missing.
    static Result<std::unique_ptr<LocalHost>> open(LocalOptions options, Grants grants);
    ~LocalHost() override;
    LocalHost(const LocalHost&) = delete;
    LocalHost& operator=(const LocalHost&) = delete;

    // Reads of the kinds in Grants::readRows and readDocuments.
    Rows& rows() noexcept { return *m_rows; }
    // Completes when the read guest has loaded, or with its load error.
    Op<ReadStats> readStarted() { return m_reads->started(); }
    // Calls a procedure of the write instance, such as the settings
    // procedures that Host::settings() uses (settings::module). The function
    // holds the Write lane, never this Host. When local writes are off, it
    // fails with their refusal.
    std::function<Op<Bytes>(std::string procedure, std::string input, Priority priority)> writeCaller() const;

    MediaStore& media() override;
    Documents& documents() override;
    Grants grants() const override;
    void setProject(std::string projectId) override;
    void grantMediaRoot(std::filesystem::path root) override;
    std::string_view backend() const noexcept override { return "local"; }
    std::string_view instanceId() const noexcept override { return m_instanceId; }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override;

    struct Parts;
    LocalHost(Grants grants, std::unique_ptr<ReadLane> reads, std::shared_ptr<ReadLane> writes, Error writeRefusal);

private:
    mutable std::mutex m_scopeMutex;
    Grants m_grants;  // projectId and mediaRoots change under m_scopeMutex
    const std::string m_instanceId;
    std::unique_ptr<ReadLane> m_reads;
    // Shared with LocalDocuments' saves, which can outlive the Host. Null
    // when local writes are off.
    std::shared_ptr<ReadLane> m_writes;
    std::unique_ptr<Rows> m_rows;  // borrows *m_reads, so it is destroyed first
    std::unique_ptr<Parts> m_parts;
    Error m_writeRefusal;
};

} // namespace nodetool::host::local
