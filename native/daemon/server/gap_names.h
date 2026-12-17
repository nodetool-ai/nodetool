#pragma once

#include "gap_files.h"

#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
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
// projectAssetFileStem of project-asset.ts.
std::string fileStem(const std::string& name, const std::string& contentType);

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
// The stored files of an old server asset under <data folder>/assets.
std::vector<std::filesystem::path> legacyFiles(const std::filesystem::path& assets, const std::string& userId, const std::string& id,
                                               const std::string& contentType);

} // namespace nodetool::daemon::server::gapnames
