#pragma once

#include <nodetool/rows/rows.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::rows::local {

// Immutable after open.
struct ReadOptions {
    std::vector<std::uint8_t> bytecode;  // the read module, compiled by compileBundle
    std::string manifest;                // the module's manifest file
    std::filesystem::path database;      // the NodeTool SQLite database, opened under query_only
    std::string userId;
    std::size_t heapBytes = std::size_t(256) << 20U;
};

// Immutable snapshot from read guest startup.
struct ReadStats {
    double startMs = 0;         // thread start to a loaded module
    std::size_t heapBytes = 0;  // the guest heap after load and a collection
};

// The local Read lane: one thread that owns the read instance of the reads
// service module and runs one call at a time, in priority order.
// Thread-safe: m_state->mutex guards the queue, flags, and thread handoff.
// The lane thread alone touches the QuickJS ModuleRuntime.
class ReadLane {
public:
    // Returns at once. The module loads on the lane in the background.
    static std::unique_ptr<ReadLane> open(ReadOptions options);
    ~ReadLane();
    ReadLane(const ReadLane&) = delete;
    ReadLane& operator=(const ReadLane&) = delete;

    // The generated transport (generated/reads_module.h) calls this.
    Op<Bytes> call(std::string procedure, std::string input, Priority priority);
    // Completes when the module has loaded, or with its load error.
    Op<ReadStats> started();
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;
    explicit ReadLane(std::shared_ptr<State> state);

private:
    // Shared with the lane thread, which can outlive ReadLane after a timed-out shutdown.
    std::shared_ptr<State> m_state;
};

// Immutable after open.
struct LocalOptions {
    std::filesystem::path database;
    std::vector<std::uint8_t> readBytecode;
    std::string readManifest;
    std::size_t readHeapBytes = std::size_t(256) << 20U;
};

// Read-only rows on the local Read lane.
// Thread-safe: grants mutex guards mutable projectId, and calls forward to the lane.
class LocalRows final : public Rows {
public:
    // Invalid without grants.ownerId. NotFound when the database is missing.
    static Result<std::unique_ptr<LocalRows>> open(LocalOptions options, RowGrants grants);

    LocalRows(std::unique_ptr<ReadLane> lane, RowGrants grants, std::string instanceId);
    ~LocalRows() override;
    LocalRows(const LocalRows&) = delete;
    LocalRows& operator=(const LocalRows&) = delete;

    // Completes when the read guest has loaded, or with its load error.
    Op<ReadStats> started();

    Op<Bytes> get(Kind kind, std::string_view id, Priority priority = Priority::Default) override;
    Op<Bytes> getMany(Kind kind, std::span<const std::string> ids, Priority priority = Priority::Default) override;
    Op<Bytes> list(Kind kind, std::string query, Priority priority = Priority::Default) override;
    Op<RowPage> listPage(Kind kind, ListOptions options, Priority priority = Priority::Default) override;
    Op<Bytes> loadDocument(DocumentKind kind, std::string_view id, Priority priority = Priority::Interactive) override;
    Subscription watch(Kind, std::shared_ptr<Receiver>, std::function<void(const RowEvent&)>) override { return {}; }

    std::string_view backend() const noexcept override { return "local"; }
    std::string_view instanceId() const noexcept override { return m_instanceId; }
    RowGrants grants() const override;
    void setProject(std::string projectId) override;
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override;

private:
    mutable std::mutex m_grantsMutex;
    RowGrants m_grants;
    const std::string m_instanceId;
    std::unique_ptr<ReadLane> m_lane;
};

} // namespace nodetool::rows::local
