#pragma once

#include "gap_files.h"
#include "folder_lock.h"

#include "nodetool/core/folder_roots.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <cstddef>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <tuple>
#include <vector>

// Durable staged file batch journal and startup crash recovery for rows.write,
// sql.batch, and sql.tx.commit (daemon-generic-store.md section 3.5 and T3).
namespace nodetool::daemon::server::filebatch {

inline constexpr std::string_view kJournalDirName = ".nodetool-file-journal";
inline constexpr std::string_view kRowsWriteMutationKind = "__rows_write__";
inline constexpr std::string_view kSqlFileMutationKind = "__sql_file_batch__";
inline constexpr std::string_view kLiveFileMutationKind = "__doc_live_file__";
inline constexpr std::string_view kSqlPrivateDocId = "__private__";

struct FileOp {
    enum class Kind : std::uint8_t { Publish, Move, Remove };
    Kind kind = Kind::Publish;
    std::filesystem::path path;        // target (Publish/Remove) or source (Move)
    std::filesystem::path destination; // target (Move)
    std::string staged;                // handle (32 hex) or path (Publish)
    bool checkExpectHash = false;
    std::optional<std::string> expectHash; // nullopt => expect absent file
    bool checkExpectDestHash = false;
    std::optional<std::string> expectDestHash; // Move only: nullopt => expect absent destination
};

// Staged handle metadata resolved from the staging registry (GapStore, N3).
struct StagedRef {
    std::string userId;
    std::filesystem::path folder;
    std::filesystem::path staging;
    std::filesystem::path journal;
    gapfiles::DirIdentity folderIdentity;
};

// One registered workspace row identity from nodetool_workspaces (F4 / N3).
struct RegisteredWorkspace {
    std::string id;
    std::filesystem::path path;
};

// Thread-safe table pinning live directory identities ((st_dev, st_ino) on POSIX;
// (volumeSerial, fileIndex) on Windows) for every adopted workspace root (N3).
// Existing pins are retained across temporary unavailability while the workspace
// registration id remains active, and retired/re-adopted when unlinked or relinked
// under a new registration id (F4).
class PinnedRoots {
public:
    void adopt(const std::vector<std::filesystem::path>& folders);
    // F4: retires pins for paths no longer present in `allRegistered`, OR when all
    // previously pinned registration IDs for a path were replaced by new registration IDs
    // (explicit unlink + relink even without an intervening refresh). Retains pins for
    // active registrations even if temporarily unavailable on disk.
    void reconcileRegistered(const std::vector<RegisteredWorkspace>& allRegistered);
    void retire(const std::filesystem::path& folder);
    [[nodiscard]] gapfiles::DirIdentity lookup(const std::filesystem::path& folder) const;

private:
    struct Entry {
        std::set<std::string> workspaceIds;
        gapfiles::DirIdentity identity;
    };
    mutable std::mutex m_mutex;
    std::map<std::string, Entry> m_entries; // guarded by m_mutex
};

// Thread-safe callbacks into the staging registry (GapStore) and pinned roots (N3).
struct StagedRegistry {
    std::function<std::optional<StagedRef>(std::string_view handle)> lookup;
    std::function<void(std::string handle)> consume;
    std::function<gapfiles::DirIdentity(const std::filesystem::path& root)> rootIdentity;
};

// Validates a wire `files` array into typed FileOps. Pure function, thread-safe.
Result<std::vector<FileOp>> parseFileOps(const nlohmann::json& filesJson);

// Thread-safe hooks & durability sync trace shared between Daemon (IO thread)
// and write workers (RowWriteStore / SqlStore). Every field is guarded by `mutex`.
struct Hooks {
    std::mutex mutex;
    std::string crashPoint;               // guarded by mutex (only active under NODETOOL_DAEMON_TEST_HOOKS)
    std::string failOp;                   // guarded by mutex: test fault hook ("unlink", "sync_dir", "cleanup", "journal_root_sync")
    std::vector<std::string> lastTrace;   // guarded by mutex: write/sync ordering of last file batch
    std::vector<std::string> conflicts;   // guarded by mutex: external-edit conflicts & incomplete recovery paths
    // W3P6-6: production warning log sink (e.g. posted to daemon IO-thread Log); falls back to stderr if unset.
    std::function<void(std::string)> onWarn; // guarded by mutex
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::function<void(std::string_view, const std::filesystem::path&)> onApplyStep; // guarded by mutex
#endif

    void setCrashPoint(std::string point);
    std::string crashPointCopy();
    void setFailOp(std::string op);
    std::string failOpCopy();
    bool consumeFailOp(std::string_view expected);
    void clearTrace();
    void recordTrace(std::string step);
    std::vector<std::string> traceCopy();
    void setOnWarn(std::function<void(std::string)> fn);
    void recordConflict(std::string conflict);
    std::vector<std::string> conflictsCopy();
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    void setOnApplyStep(std::function<void(std::string_view, const std::filesystem::path&)> fn);
    void fireOnApplyStep(std::string_view event, const std::filesystem::path& path);
#endif
};

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
// RAII SQLite VFS wrapper that observes real SQLite xSync calls on WAL files
// and records them into `Hooks` without global mutable state (N29, rule 14).
// Must outlive every SQLite connection opened with its `name()`.
class SyncTraceVfs {
public:
    SyncTraceVfs(std::string name, std::shared_ptr<Hooks> hooks);
    ~SyncTraceVfs();
    SyncTraceVfs(const SyncTraceVfs&) = delete;
    SyncTraceVfs& operator=(const SyncTraceVfs&) = delete;

    [[nodiscard]] const char* name() const noexcept { return m_registered ? m_name.c_str() : nullptr; }

private:
    std::string m_name;
    // Shared with Daemon and workers; accessed via pAppData while registered.
    std::shared_ptr<Hooks> m_hooks;
    sqlite3_vfs* m_base = nullptr;
    sqlite3_vfs m_vfs{};
    bool m_registered = false;
};
#endif

// Mutation key (kind, docId, mutationId) identifying a pending journal on disk.
using PendingMutationKey = std::tuple<std::string, std::string, std::string>;

// Scans `<dbDir>/.nodetool-file-journal/<dbHash>/` for pending journals AND
// unconfirmed `.cleanup-pending` markers so commit-record pruning never deletes
// a mutation whose journal cleanup has not been durably synced (N2 & N12).
// Returns std::nullopt if the database journal root exists and cannot be read.
std::optional<std::set<PendingMutationKey>> pendingJournalMutations(const std::filesystem::path& database);

// Returns the 64-hex per-database journal namespace for `database` (N2).
std::string databaseJournalHash(const std::filesystem::path& database);

// Returns all historical Windows database journal namespace hashes (Pass-2 ASCII-lowercase,
// Unicode-lowercase, and Pass-3 Unicode-uppercase) for a canonical Windows path (P3-NEW1).
std::vector<std::string> historicalWindowsJournalHashes(std::string_view canonicalPathUtf8);

// Derives the single-component 64-hex journal directory name from the full
// mutation identity (N2). Pure function.
std::string journalDirName(std::string_view mutationKind, std::string_view mutationDocId, std::string_view mutationId);

// One prepared file batch journal on disk. Owned by the write worker thread
// for the duration of a single transaction. Holds the project folder locks
// from expectHash verification through publication and commit or rollback (N8).
class PreparedBatch {
public:
    struct Entry {
        FileOp::Kind kind = FileOp::Kind::Publish;
        std::filesystem::path target;
        std::filesystem::path destination;
        std::filesystem::path stagedCopy;
        std::string stagedHandle;
        std::filesystem::path origStagedPart;
        std::filesystem::path origStagedJson;
        bool existedBefore = false;
        std::filesystem::path backupPath;
        std::string origHash;
        std::string newHash;
        bool destExistedBefore = false;
        std::filesystem::path destBackupPath;
        std::string destOrigHash;
        bool checkExpectHash = false;
        bool expectAbsent = false;
        std::string expectHash;
        bool checkExpectDestHash = false;
        bool expectDestAbsent = false;
        std::string expectDestHash;
        std::filesystem::path capturedPath;
        std::filesystem::path srcCapturedPath;
        std::filesystem::path destStageDir;
        std::filesystem::path destStagePath;
        std::filesystem::path destCapturedPath;
        std::filesystem::path destUndoCapturePath;
        bool removeCaptured = false;
        bool srcCaptured = false;
        bool destCaptured = false;
        bool stageDirCreatedByUs = false;
        bool stageCreatedByUs = false;
        bool stageCollision = false;
        std::uint64_t stageDevice = 0;
        std::uint64_t stageInode = 0;
        bool destPlaced = false;
        std::uint64_t destPlacedDevice = 0;
        std::uint64_t destPlacedInode = 0;
    };

    // Validates paths against FolderRoots, rejects overlapping paths (N15),
    // acquires project FolderLocks in stable order (N8), checks expectHash
    // (returning file_changed on mismatch before mutating any project path),
    // copies staged files via confined no-follow opens (N3) & backups durably,
    // and writes & syncs journal.json + parent directory entries (N13).
    static std::variant<PreparedBatch, wire::WireError> prepare(sqlite3* db,
                                                                const std::filesystem::path& database,
                                                                std::string mutationKind,
                                                                std::string mutationDocId,
                                                                std::string mutationId,
                                                                const std::vector<FileOp>& ops,
                                                                const FolderRoots& roots,
                                                                std::string callerUserId = {},
                                                                StagedRegistry stagedRegistry = {},
                                                                std::shared_ptr<Hooks> hooks = nullptr);

    // Applies all file operations in order with full durability syncs.
    // On failure, rolls back every touched op (including the failing one, N10)
    // and preserves the journal if restoration fails.
    std::optional<wire::WireError> apply();

    // Called immediately before SQLite COMMIT (records trace & fires before_commit hook).
    void beforeCommit();

    // Called immediately after durable SQLite COMMIT. Removes journal & backups
    // with directory sync; deletes the private mutation row ONLY when cleanup
    // and its parent directory sync both succeed (N12). Returns true if durable cleanup succeeded.
    bool afterDurableCommit(sqlite3* db, bool deletePrivateMutationRow);

    // Called if SQLite COMMIT fails after apply(). Undoes applied ops in reverse
    // order and cleans up the journal only if restoration succeeded (N10).
    void rollbackApplied();

    [[nodiscard]] const std::string& mutationKind() const noexcept { return m_mutationKind; }
    [[nodiscard]] const std::string& mutationDocId() const noexcept { return m_mutationDocId; }
    [[nodiscard]] const std::string& mutationId() const noexcept { return m_mutationId; }

private:
    [[nodiscard]] bool cleanupJournalDir();
    [[nodiscard]] bool undoRange(std::size_t count);

    std::filesystem::path m_dbDir;
    std::filesystem::path m_journalParent;
    std::filesystem::path m_journalRoot;
    std::filesystem::path m_journalDir;
    std::string m_databasePath;
    std::string m_databaseHash;
    std::string m_mutationKind;
    std::string m_mutationDocId;
    std::string m_mutationId;
    std::vector<Entry> m_entries;
    std::size_t m_applied = 0;
    StagedRegistry m_stagedRegistry;
    std::shared_ptr<Hooks> m_hooks;
    // Held from Phase 1 verification through apply + commit/rollback (N8).
    std::vector<std::unique_ptr<savefiles::FolderLock>> m_folderLocks;
};

struct RecoveryReport {
    std::size_t committedCleaned = 0;
    std::size_t uncommittedUndone = 0;
    std::vector<std::string> conflicts;
    // Set when startup must refuse to serve clients (e.g. ambiguous pre-Pass-2 legacy
    // journal in a directory containing multiple databases, P2-NEW2).
    std::optional<std::string> fatalError;
};

// Runs startup crash recovery for all pending batch journals under
// <dbDir>/.nodetool-file-journal/ before the daemon accepts clients.
// Safe to call repeatedly (idempotent across crashes during recovery).
RecoveryReport recoverAll(const std::filesystem::path& database, const std::filesystem::path& dbDir,
                          std::shared_ptr<Hooks> hooks = nullptr);

} // namespace nodetool::daemon::server::filebatch
