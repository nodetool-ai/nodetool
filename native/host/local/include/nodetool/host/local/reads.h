#pragma once

#include "nodetool/host/documents.h"
#include "nodetool/host/lane.h"

#include <filesystem>
#include <memory>
#include <span>
#include <string>
#include <vector>

namespace nodetool::host::local {

// Immutable after open.
struct ReadOptions {
    std::vector<std::uint8_t> bytecode;  // the read module, compiled by compileBundle
    std::string manifest;                // the module's manifest file
    std::filesystem::path database;      // the NodeTool SQLite database, opened under query_only
    std::string userId;
    std::size_t heapBytes = std::size_t(256) << 20;
    // The write instance (documents) on the Write lane: a writable
    // connection and the project folders it may write. Its first call loads it.
    bool write = false;
    std::vector<std::filesystem::path> folders;
};

// Immutable snapshot.
struct ReadStats {
    double startMs = 0;           // thread start to a loaded module
    std::size_t heapBytes = 0;    // the guest heap after load and a collection
};

// The Read lane (H:6.1): one thread that owns the read instance of the
// service modules and runs one call at a time, in priority order. With
// ReadOptions::write the same class is the Write lane of the write instance.
// Thread-safe: m_state->mutex guards the queue and the flags. The lane
// thread alone touches the module runtime.
class ReadLane {
public:
    // Returns at once. The module loads on the lane in the background, so
    // no call waits for the start when the Host opens.
    static std::unique_ptr<ReadLane> open(ReadOptions options);
    ~ReadLane();
    ReadLane(const ReadLane&) = delete;
    ReadLane& operator=(const ReadLane&) = delete;

    // The generated transport (modules/reads_module.h) calls this.
    Op<Bytes> call(std::string procedure, std::string input, Priority priority);
    // Completes when the module has loaded, or with its load error.
    Op<ReadStats> started();
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;
    explicit ReadLane(std::shared_ptr<State> state);
private:
    // Shared with the lane thread, which can outlive the lane after a
    // shutdown that timed out.
    std::shared_ptr<State> m_state;
};

// The kinds a Rows may read, from Grants::readRows and readDocuments.
// Everything else fails with NotGranted.
struct RowGrants {
    std::vector<Kind> rows;
    std::vector<DocumentKind> documents;
};

// Read-only rows (H:D5, first version). Results are the response JSON of
// the shared read functions. Thread-safe: the grants are immutable, and
// calls forward to the lane.
class Rows {
public:
    Rows(ReadLane& lane, RowGrants grants) : m_lane(lane), m_grants(std::move(grants)) {}
    Op<Bytes> get(Kind kind, std::string_view id, Priority priority = Priority::Default);
    Op<Bytes> getMany(Kind kind, std::span<const std::string> ids, Priority priority = Priority::Default);
    // `query` is the kind's list input as a JSON object.
    Op<Bytes> list(Kind kind, std::string query, Priority priority = Priority::Default);
    Op<Bytes> loadDocument(DocumentKind kind, std::string_view id, Priority priority = Priority::Interactive);
private:
    ReadLane& m_lane;
    const RowGrants m_grants;
};

} // namespace nodetool::host::local
