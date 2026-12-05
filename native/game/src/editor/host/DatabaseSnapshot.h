#pragma once

#include <filesystem>
#include <nodetool/core/result.h>

namespace nodetool::game {

// Copies the SQLite database `source` to `destination` with the online
// backup API, from a read-only connection. The copy is one consistent
// snapshot even while another process commits to `source`, and it includes
// the commits in the -wal file. Blocks: call it off the UI thread.
nodetool::Result<void> snapshotDatabase(const std::filesystem::path &source,
                                        const std::filesystem::path &destination);

} // namespace nodetool::game
