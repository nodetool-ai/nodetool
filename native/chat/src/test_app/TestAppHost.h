#pragma once
#include "nodetool/documents/local.h"
#include "nodetool/settings/settings.h"
#include <filesystem>
#include <memory>
namespace nt::chat {
// The user id of local mode, as a local server uses it.
inline constexpr const char *kLocalUserId = "1";
// Opens the local Documents handle of the test app on `dataDir`/nodetool.sqlite3. A first
// start creates and migrates the database. `modulesDir` holds documents.bin and
// documents.manifest.json. Blocks while it migrates: call it on a
// thread with ThreadRole::Worker, such as the main thread before app.exec().
nodetool::Result<std::unique_ptr<nodetool::documents::local::LocalDocuments>>
openTestAppHost(const std::filesystem::path &dataDir,
                const std::filesystem::path &modulesDir);

// Returns an ownership-aware Settings facade backed by `documents` that routes to
// the local SQLite write module in Local mode and to the verified local server in
// Server mode, retrying cleanly across live Local <-> Server ownership transitions.
std::unique_ptr<nodetool::Settings>
openTestAppSettings(const nodetool::documents::local::LocalDocuments &documents);
} // namespace nt::chat
