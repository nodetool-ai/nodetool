#pragma once

#include <filesystem>
#include <nodetool/core/result.h>
#include <optional>
#include <string>

namespace nodetool::game {

// Copies the SQLite database `source` to `destination` with the online
// backup API, from a read-only connection. The copy is one consistent
// snapshot even while another process commits to `source`, and it includes
// the commits in the -wal file. Blocks: call it off the UI thread.
nodetool::Result<void> snapshotDatabase(const std::filesystem::path &source,
                                        const std::filesystem::path &destination);

// The folder of the workspace row that holds game `gameId` (a full id or an
// exact 12-character prefix) in the SQLite database `database`, as the
// documents module guest resolves it: games.workspace_id to
// nodetool_workspaces.path of the same user. Nullopt when the database, the
// game or the row is missing, the prefix is ambiguous, or the path is not
// absolute (a virtual workspace). Opens the database read-only. Blocks: call
// it off the UI thread.
std::optional<std::filesystem::path> gameWorkspaceFolder(const std::filesystem::path &database,
                                                         const std::string &gameId);

} // namespace nodetool::game
