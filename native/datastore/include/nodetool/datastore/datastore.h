#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/datastore/change_bus.h>
#include <nodetool/datastore/writer_lock.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::datastore {

// Whether `database` has the document_mutations table and all required columns
// local writes need (including left_file_json). Opens SQLite read-only with UTF-8 path.
bool hasLocalWriteSchema(const std::filesystem::path& database);

// Immutable snapshot from write or read guest startup.
struct LaneStats {
    double startMs = 0;
    std::size_t heapBytes = 0;
};

// Immutable after open.
struct WriteLaneOptions {
    std::vector<std::uint8_t> bytecode;
    std::string manifest;
    std::filesystem::path database;
    std::string userId;
    std::size_t heapBytes = std::size_t(512) << 20U;
    std::vector<std::filesystem::path> folders;
    // Optional in-process ChangeBus and Datastore instanceId for commit-path publication.
    std::weak_ptr<ChangeBus> changeBus;
    std::string instanceId;
};

// Serial local Write lane: one thread that owns the QuickJS write module and runs
// one call at a time in priority order. Loads lazily on the first call.
// The lane thread holds a shared reference to WriterLock until the QuickJS
// ModuleRuntime (and its SQLite handle) is destroyed on shutdown.
// Thread-safe: m_state->mutex guards the queue, flags, and thread handoff.
// The lane thread alone touches the QuickJS ModuleRuntime and drops its WriterLock reference.
class WriteLane {
public:
    // Requires a held WriterLock from the same directory as `options.database`;
    // returns Errc::Invalid if `lock` is unlocked or points to a different directory.
    static Result<std::unique_ptr<WriteLane>> open(WriteLaneOptions options, WriterLock lock);
    // Overload sharing one WriterLock across WriteLane and ReadLane worker threads
    // so writer.lock is released strictly after every SQLite handle has closed.
    static Result<std::unique_ptr<WriteLane>> open(WriteLaneOptions options, std::shared_ptr<WriterLock> lock);
    ~WriteLane();
    WriteLane(const WriteLane&) = delete;
    WriteLane& operator=(const WriteLane&) = delete;

    Op<Bytes> call(std::string procedure, std::string input, Priority priority = Priority::Default,
                   std::string userIdOverride = {});
    Op<LaneStats> started();
    bool hasProcedure(std::string_view procedure) const;
    bool holdsWriterLock() const noexcept;
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;
    explicit WriteLane(std::shared_ptr<State> state);

private:
    // Shared with the lane thread, which can outlive WriteLane after a timed-out shutdown.
    std::shared_ptr<State> m_state;
};

// Immutable after open.
struct ReadLaneOptions {
    std::vector<std::uint8_t> bytecode;
    std::string manifest;
    std::filesystem::path database;
    std::string userId;
    std::size_t heapBytes = std::size_t(256) << 20U;
};

// Serial local Read lane: one thread that owns the QuickJS read module under SQLite
// query_only and runs one call at a time in priority order. Loads eagerly on its
// background thread upon open.
// When supplied with a shared WriterLock, the lane thread retains it until the
// QuickJS ModuleRuntime (and its SQLite handle) is destroyed on shutdown.
// Thread-safe: m_state->mutex guards the queue, flags, and thread handoff.
// The lane thread alone touches the QuickJS ModuleRuntime.
class ReadLane {
public:
    static std::unique_ptr<ReadLane> open(ReadLaneOptions options, std::shared_ptr<WriterLock> writerLock = nullptr);
    ~ReadLane();
    ReadLane(const ReadLane&) = delete;
    ReadLane& operator=(const ReadLane&) = delete;

    Op<Bytes> call(std::string procedure, std::string input, Priority priority = Priority::Default,
                   std::string userIdOverride = {});
    Op<LaneStats> started();
    bool hasProcedure(std::string_view procedure) const;
    bool holdsWriterLock() const noexcept;
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;
    explicit ReadLane(std::shared_ptr<State> state);

private:
    // Shared with the lane thread, which can outlive ReadLane after a timed-out shutdown.
    std::shared_ptr<State> m_state;
};

// Immutable after open.
struct DatastoreOptions {
    // Data folder holding the database and `writer.lock`.
    // When `database` is empty and `dataDir` is set, defaults to `dataDir / "nodetool.sqlite3"`.
    std::filesystem::path dataDir;
    // Explicit path to the NodeTool SQLite database file.
    std::filesystem::path database;
    // Optional directory containing `documents.bin` and `documents.manifest.json`.
    std::filesystem::path writeModuleDir;
    // Optional directory containing `reads.bin` and `reads.manifest.json`.
    std::filesystem::path readModuleDir;
    // Optional preloaded module bundles (take precedence over *ModuleDir when non-empty).
    std::vector<std::uint8_t> writeBytecode;
    std::string writeManifest;
    std::vector<std::uint8_t> readBytecode;
    std::string readManifest;
    // Default user ID forwarded to guest procedures when callers do not override it.
    std::string userId = "1";
    // Project folders the write module may access.
    std::vector<std::filesystem::path> projectFolders;
    std::size_t writeHeapBytes = std::size_t(512) << 20U;
    std::size_t readHeapBytes = std::size_t(256) << 20U;
    // Optional 32-hex instance identifier. Auto-generated when empty.
    std::string instanceId;
    // Application name recorded in `<dbDir>/writer.lock` for contention errors.
    std::string appName = "nodetool";
    // Opens the read lane only, on a read-only SQLite handle, without
    // `writer.lock`. Another app may hold the writer role meanwhile. Writes fail
    // with Errc::NotGranted. Use it after `open` failed with Errc::Busy.
    bool readOnly = false;
};

// Shared local SQLite datastore foundation owned by an app and shared across domain
// facades (LocalDocuments, LocalRows, Settings, etc.).
// Owns WriterLock (via WriteLane), optional WriteLane, optional ReadLane, schema
// verification, and the in-process ChangeBus.
// Thread-safe: m_shared->mutex guards shutdown state; WriteLane, ReadLane, and
// ChangeBus are independently thread-safe.
class Datastore {
public:
    // Opens the local datastore. Acquires `<dbDir>/writer.lock` non-blocking before
    // touching SQLite (fails fast with Errc::Busy if another app holds the lock),
    // checks `hasLocalWriteSchema`, and starts the configured WriteLane and/or ReadLane.
    static Result<std::shared_ptr<Datastore>> open(DatastoreOptions options);

    // Creates the database when missing and applies all pending migrations through
    // the write module's `migrate` procedure while holding `<dbDir>/writer.lock`.
    // Blocks until migrations finish. Worker threads only.
    static Result<void> migrateDatabase(const DatastoreOptions& options);

    // Same as migrateDatabase(), returning the number of migrations applied.
    static Result<std::size_t> migrateDatabaseApplied(const DatastoreOptions& options);

    struct Shared;
    explicit Datastore(std::shared_ptr<Shared> shared);
    ~Datastore();
    Datastore(const Datastore&) = delete;
    Datastore& operator=(const Datastore&) = delete;

    // General write-module RPC used by LocalDocuments, settings::module, and other
    // local write domains.
    Op<Bytes> callWrite(std::string procedure, Bytes paramsJson, Priority priority = Priority::Default,
                        std::stop_token stop = {});
    Op<Bytes> callWrite(std::string procedure, std::string paramsJson, Priority priority = Priority::Default,
                        std::stop_token stop = {});
    Op<Bytes> callWriteAs(std::string userId, std::string procedure, std::string paramsJson,
                          Priority priority = Priority::Default, std::stop_token stop = {});

    // General read-module RPC used by LocalRows and other local read domains.
    Op<Bytes> callRead(std::string procedure, Bytes paramsJson, Priority priority = Priority::Default,
                       std::stop_token stop = {});
    Op<Bytes> callRead(std::string procedure, std::string paramsJson, Priority priority = Priority::Default,
                       std::stop_token stop = {});
    Op<Bytes> callReadAs(std::string userId, std::string procedure, std::string paramsJson,
                         Priority priority = Priority::Default, std::stop_token stop = {});

    // Returns a thread-safe callable matching nodetool::ModuleCall (used by settings::module).
    // Holds internal shared state, never this facade.
    std::function<Op<Bytes>(std::string procedure, std::string input, Priority priority)> writeCaller() const;

    Op<LaneStats> writeStarted();
    Op<LaneStats> readStarted();
    bool hasWriteProcedure(std::string_view procedure) const;
    bool hasReadProcedure(std::string_view procedure) const;

    ChangeBus& changes() noexcept;
    const ChangeBus& changes() const noexcept;

    std::string_view instanceId() const noexcept;
    const std::filesystem::path& databasePath() const noexcept;
    bool holdsWriterLock() const noexcept;

    // Shuts down ReadLane and WriteLane in order so SQLite closes strictly before
    // WriterLock is released. Idempotent.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    // Shared with writeCaller() closures, which may outlive this Datastore facade.
    std::shared_ptr<Shared> m_shared;
};

} // namespace nodetool::datastore
