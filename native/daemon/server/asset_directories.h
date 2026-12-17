#pragma once

#include "save_sql.h"
#include "store_common.h"

#include <nlohmann/json.hpp>

#include <sqlite3.h>

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>

// Project directory reads for assets.list and assets.get
// (packages/websocket/src/trpc/routers/assets.ts,
// packages/websocket/src/lib/asset-response.ts,
// packages/asset-services/src/project-asset-directories.ts).
//
// Free functions with no mutable state: safe on any read thread that owns `db`.
namespace nodetool::daemon::server::assetdirs {

struct DirectoryRef {
    std::string projectId;
    std::string path;
};

// listsByDirectory of @nodetool-ai/protocol.
bool listsByDirectory(std::string_view projectId) noexcept;

// parseProjectDirectoryId of @nodetool-ai/protocol.
std::optional<DirectoryRef> parseDirectoryId(const std::string& id);

// directoryFolderId of @nodetool-ai/protocol.
std::string directoryFolderId(const std::string& userId, const std::string& projectId, const std::string& path);

// responseParentId of packages/websocket/src/lib/asset-response.ts:
// for a project asset with a file, returns the directory folder id of that file.
std::optional<std::string> responseParentId(const std::string& userId, const std::string& projectId,
                                            const std::optional<std::string>& workspacePath,
                                            const std::optional<std::string>& storedParentId);

// directoryFolderResponse of packages/websocket/src/lib/asset-response.ts.
nlohmann::json directoryFolderEntry(const std::string& userId, const std::string& projectId, const std::string& path,
                                    std::int64_t modifiedMs);

// Resolves a directory id for assets.get. Nullopt when `id` is not a directory
// id so the caller falls through to the row lookup. Returns JSON null when the
// project is missing or not owned; throws Refusal(GrantDenied) outside `scope`.
std::optional<nlohmann::json> getDirectoryAsset(sqlite3* db, const std::string& userId, const std::string& id,
                                                const store::Scope& scope);

// Lists one project directory (or all directories when `content_type` is
// "folder") as the server's assets.list does. `formatAsset` turns one row into
// the JSON object assets.list answers.
nlohmann::json listProjectDirectoryAssets(sqlite3* db, const std::string& userId, const std::string& projectId,
                                          const nlohmann::json& query, std::int64_t limit,
                                          const std::function<nlohmann::json(const savesql::Row&)>& formatAsset);

} // namespace nodetool::daemon::server::assetdirs
