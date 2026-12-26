#pragma once

#include "gap_store.h"

#include <nlohmann/json.hpp>

#include <sqlite3.h>

#include <filesystem>
#include <string_view>

// assets.manage.v1 (gap C1 of daemon-native-store.md): the Library writes of
// the server's assets router (packages/websocket/src/trpc/routers/assets.ts,
// POST /api/assets of http-api.ts and packages/asset-services/src), on the
// rows and the project folders of the daemon.
//
// - assets.updateMetadata with `name`, `parentId` or `favorite` (assets.update):
//   an asset with a file in its project folder takes its file along to the
//   new name or directory. A directory id renames or moves the directory and
//   rewrites the rows under it.
// - assets.createFolder: a directory in a project, a folder row outside one.
// - assets.delete: an asset with its file and its derived files, a folder row
//   with its children, a directory with every asset under it.
// - assets.relinkExternal: the asset points at another file. A file outside
//   the project folder is copied in. An external asset takes the new path.
//
// The gap store's worker runs every write, one at a time, which is the
// project folder lock of the server.
namespace nodetool::daemon::server::assetmanage {

// Whether these writes serve the request: assets.createFolder, assets.delete,
// assets.relinkExternal, assets.updateMetadata, assets.createExternal,
// assets.copyToProject, assets.moveToProject, and assets.collectLinked.
bool handles(std::string_view method);

// Runs one write. `db` is the gap store's write connection, `database` is the
// database file path (for savefiles::FolderLock), and `assetsDir` is
// <data folder>/assets. Gap store worker thread only.
GapOutcome run(sqlite3* db, const std::filesystem::path& database, const std::filesystem::path& assetsDir,
               const GapRequest& request);

} // namespace nodetool::daemon::server::assetmanage
