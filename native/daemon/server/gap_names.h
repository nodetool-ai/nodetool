#pragma once

#include "folder_lock.h"
#include "gap_files.h"

#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <filesystem>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

struct sqlite3;

// The names, fingerprints and file paths of the gap store (gap_store.cpp)
// that the asset management writes (asset_manage.cpp) share. Free functions
// with no state: each is safe on any thread.
namespace nodetool::daemon::server::gapnames {

std::string lower(std::string text);
// Unicode-aware trimmed lowercase tag normalization matching normalizeSearchTags in TS.
std::string normalizeTag(std::string_view raw);
// new Date(ms).toISOString().
std::string isoOf(std::int64_t ms);
// normalizeAssetContentType of asset-paths.ts.
std::string normalizeContentType(const std::string& contentType, const std::string& fileName);
// The file extension of a content type, "bin" for an unknown one.
std::string fileExtension(const std::string& contentType);
// projectAssetFileStem of project-asset.ts (with Unicode NFC normalization and Unicode whitespace).
std::string fileStem(const std::string& name, const std::string& contentType);
// Whether metadata marks a shipped system entity (top-level or under nodetool_entity).
bool isSystemEntityMetadata(const nlohmann::ordered_json& metadata);
// Workspace.key of runtime-core: normalized project-relative path, or nullopt if escaping or inside .nodetool.
std::optional<std::string> workspaceKey(const std::string& path);

// Safe checked JSON number conversion to non-negative uint64_t / int64_t (zero UB on out-of-range floats).
std::optional<std::uint64_t> parseNonNegativeUint64(const nlohmann::ordered_json& value);
std::optional<std::int64_t> parseNonNegativeInt64(const nlohmann::ordered_json& value);

struct Hashes {
    std::string full;     // SHA-256 of every byte
    std::string partial;  // partialContentHash of asset-services
};
std::optional<Hashes> hashesOf(const std::filesystem::path& path, std::uint64_t size);
// Computes full + partial hashes directly through a pinned directory handle (O_NOFOLLOW).
std::optional<Hashes> hashesOfEntry(const gapfiles::PinnedDir& dir, std::string_view name,
                                    gapfiles::FileFacts* outFacts = nullptr);

// keepFingerprint of project-asset-file.ts: `next` without the keys the server owns, then each owned key `current` has.
nlohmann::ordered_json keepOwned(const nlohmann::ordered_json& next, const nlohmann::ordered_json& current, bool withCopyKeys);
// Removes all server-owned workspace/external/collect/copy keys from caller-supplied metadata.
nlohmann::ordered_json stripServerOwnedKeys(const nlohmann::ordered_json& metadata);
// withWorkspaceFingerprint of project-asset-file.ts.
nlohmann::ordered_json withFingerprint(const nlohmann::ordered_json& metadata, const gapfiles::FileFacts& facts, const std::string& partialHash);

// Whether two project-relative paths alias each other on the filesystem hosting `root`
// (exact match, Unicode NFC match, or case-insensitive fold on macOS/Windows/Linux casefold dirs).
bool isSameProjectPathAlias(const std::filesystem::path& root, std::string_view a, std::string_view b);

// Atomic SQLite transaction commit markers in `document_mutations` (`__asset_op_commit__`)
// shared between gap_store.cpp recovery and asset_manage.cpp cross-project copy/move.
enum class CommitCheck : std::uint8_t { Committed, NotCommitted, Error };
bool hasDocumentMutationsTable(sqlite3* db);
bool recordAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId,
                         const std::string& assetId, const std::string& projectId,
                         const std::string& target, const std::string& updatedAt);
CommitCheck checkAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId);
void deleteAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId);

// A change event of a row of `ownerId`. A loose row names its owner's Personal project.
wire::ChangeEvent eventOf(std::string kind, std::string id, std::string projectId, wire::Change change, const std::string& updatedAt,
                          const std::string& ownerId);

// A stored workspace path as a path under `folder`. Nullopt: the path leaves the folder.
std::optional<std::filesystem::path> pathUnder(const std::filesystem::path& folder, const std::string& stored);
// `path` with every link resolved, while it is a regular file inside `folder`.
std::optional<std::filesystem::path> fileInside(const std::filesystem::path& folder, const std::filesystem::path& path);
// verifiedExternalPath of external-asset-lookup.ts: canonical regular file matching recorded external_size/external_mtime.
std::optional<std::filesystem::path> verifiedExternalPath(const std::string& externalPath, const nlohmann::ordered_json& metadata);
// The stored files of an old server asset under <data folder>/assets.
std::vector<std::filesystem::path> legacyFiles(const std::filesystem::path& assets, const std::string& userId, const std::string& id,
                                               const std::string& contentType);
// Best-effort removal of stale derived files (<id>_thumb.jpg, <id>_proxy.{mp4,webm,json}), plus legacy bytes when `withStoredBytes`.
void deleteDerivedFiles(const std::filesystem::path& assetsDir, const std::string& userId, const std::string& id,
                        const std::string& contentType, bool withStoredBytes);

// RAII set of savefiles::FolderLock guards acquired in deterministic sorted (userId, projectId)
// order so multi-project operations (copyToProject, moveToProject) cannot deadlock.
// Owning worker thread only; releases locks in reverse order on destruction.
class FolderLockSet {
public:
    FolderLockSet() = default;
    FolderLockSet(const FolderLockSet&) = delete;
    FolderLockSet& operator=(const FolderLockSet&) = delete;
    FolderLockSet(FolderLockSet&&) noexcept = default;
    FolderLockSet& operator=(FolderLockSet&&) noexcept = default;
    ~FolderLockSet() {
        while (!m_locks.empty()) m_locks.pop_back();
    }

    // Acquires locks for all unique (userId, projectId) pairs in sorted order.
    // Returns false (releasing any acquired locks) if any lock times out.
    bool acquire(const std::filesystem::path& database, const std::set<std::pair<std::string, std::string>>& targets);

private:
    std::vector<std::unique_ptr<savefiles::FolderLock>> m_locks;
};

} // namespace nodetool::daemon::server::gapnames
