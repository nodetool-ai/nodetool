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
#include <utility>
#include <vector>

// The names, fingerprints and file paths of the gap store (gap_store.cpp)
// that the asset management writes (asset_manage.cpp) share. Free functions
// with no state: each is safe on any thread.
namespace nodetool::daemon::server::gapnames {

std::string lower(std::string text);
// new Date(ms).toISOString().
std::string isoOf(std::int64_t ms);
// normalizeAssetContentType of asset-paths.ts.
std::string normalizeContentType(const std::string& contentType, const std::string& fileName);
// The file extension of a content type, "bin" for an unknown one.
std::string fileExtension(const std::string& contentType);
// projectAssetFileStem of project-asset.ts (with Unicode NFC normalization).
std::string fileStem(const std::string& name, const std::string& contentType);
// Whether metadata marks a shipped system entity (top-level or under nodetool_entity).
bool isSystemEntityMetadata(const nlohmann::ordered_json& metadata);
// Workspace.key of runtime-core: normalized project-relative path, or nullopt if escaping or inside .nodetool.
std::optional<std::string> workspaceKey(const std::string& path);

struct Hashes {
    std::string full;     // SHA-256 of every byte
    std::string partial;  // partialContentHash of asset-services
};
std::optional<Hashes> hashesOf(const std::filesystem::path& path, std::uint64_t size);

// keepFingerprint of project-asset-file.ts: `next` without the keys the server owns, then each owned key `current` has.
nlohmann::ordered_json keepOwned(const nlohmann::ordered_json& next, const nlohmann::ordered_json& current, bool withCopyKeys);
// withWorkspaceFingerprint of project-asset-file.ts.
nlohmann::ordered_json withFingerprint(const nlohmann::ordered_json& metadata, const gapfiles::FileFacts& facts, const std::string& partialHash);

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
