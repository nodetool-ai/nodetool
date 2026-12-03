#pragma once

#include "nodetool/host/host.h"
#include "nodetool/host/local/reads.h"

#include <filesystem>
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
};

// The local backend (H:8.4): rows from the read guest on the Read lane.
// open() starts the lane, and the guest loads on it in the background, so
// open returns before the guest has started. Local media and documents are
// not in this version: their calls fail with Unsupported.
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

    MediaStore& media() override;
    Documents& documents() override;
    Grants grants() const override;
    void setProject(std::string projectId) override;
    void grantMediaRoot(std::filesystem::path root) override;
    std::string_view backend() const noexcept override { return "local"; }
    std::string_view instanceId() const noexcept override { return m_instanceId; }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override;

    struct Parts;
    LocalHost(Grants grants, std::unique_ptr<ReadLane> reads, std::unique_ptr<Parts> parts);

private:
    mutable std::mutex m_scopeMutex;
    Grants m_grants;  // projectId and mediaRoots change under m_scopeMutex
    const std::string m_instanceId;
    std::unique_ptr<ReadLane> m_reads;
    std::unique_ptr<Rows> m_rows;  // borrows *m_reads, so it is destroyed first
    std::unique_ptr<Parts> m_parts;
};

} // namespace nodetool::host::local
