#pragma once

#include <nodetool/datastore/datastore.h>
#include <nodetool/rows/rows.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::rows::local {

using ReadOptions = nodetool::datastore::ReadLaneOptions;
using ReadStats = nodetool::datastore::LaneStats;
using ReadLane = nodetool::datastore::ReadLane;
using WatchCallback = std::function<void(const RowEvent&)>;

// Immutable after open. Standalone convenience options for opening LocalRows
// with its own internally-owned read-only Datastore.
struct LocalOptions {
    std::filesystem::path database;
    std::vector<std::uint8_t> readBytecode;
    std::string readManifest;
    std::size_t readHeapBytes = std::size_t(256) << 20U;
};

// Read-only rows on the local Datastore ReadLane, with in-process watch()
// notifications backed by Datastore::changes().
// Thread-safe: m_shared->mutex guards mutable grants and shutdown flag; Datastore
// is independently thread-safe.
class LocalRows final : public Rows {
public:
    // Borrows a shared app-level Datastore. Shutting down or destroying this
    // LocalRows does not shut down `store`.
    // Invalid when `store` is null or `grants.ownerId` is empty.
    static Result<std::unique_ptr<LocalRows>> open(std::shared_ptr<datastore::Datastore> store, RowGrants grants);

    // Standalone convenience overload: opens an internally-owned read-only Datastore.
    // Invalid without grants.ownerId. NotFound when the database is missing.
    static Result<std::unique_ptr<LocalRows>> open(LocalOptions options, RowGrants grants);

    struct Shared;
    explicit LocalRows(std::shared_ptr<Shared> shared);
    ~LocalRows() override;
    LocalRows(const LocalRows&) = delete;
    LocalRows& operator=(const LocalRows&) = delete;

    const std::shared_ptr<datastore::Datastore>& datastore() const noexcept;

    // Completes when the read guest has loaded, or with its load error.
    Op<ReadStats> started();

    Op<Bytes> get(Kind kind, std::string_view id, Priority priority = Priority::Default) override;
    Op<Bytes> getMany(Kind kind, std::span<const std::string> ids, Priority priority = Priority::Default) override;
    Op<Bytes> list(Kind kind, std::string query, Priority priority = Priority::Default) override;
    Op<RowPage> listPage(Kind kind, ListOptions options, Priority priority = Priority::Default) override;
    Op<Bytes> loadDocument(DocumentKind kind, std::string_view id, Priority priority = Priority::Interactive) override;
    Subscription watch(Kind kind, std::shared_ptr<Receiver> on, WatchCallback fn) override;

    std::string_view backend() const noexcept override { return "local"; }
    std::string_view instanceId() const noexcept override;
    RowGrants grants() const override;
    void setProject(std::string projectId) override;
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override;

private:
    // Shared with in-flight op guards until completion; watch() callbacks hold only weak_ptr<Shared>.
    std::shared_ptr<Shared> m_shared;
};

// Free-function open overloads matching local::open(...) usage.
inline Result<std::unique_ptr<LocalRows>> open(std::shared_ptr<datastore::Datastore> store, RowGrants grants) {
    return LocalRows::open(std::move(store), std::move(grants));
}

inline Result<std::unique_ptr<LocalRows>> open(LocalOptions options, RowGrants grants) {
    return LocalRows::open(std::move(options), std::move(grants));
}

} // namespace nodetool::rows::local
