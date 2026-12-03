#pragma once
#include "nodetool/host/local/host.h"
#include <filesystem>
#include <memory>
namespace nt::chat {
// The user id of local mode, as a local server uses it.
inline constexpr const char *kLocalUserId = "1";
// Opens the local Host of the test app on `dataDir`/nodetool.sqlite3. A first
// start creates and migrates the database. `modulesDir` holds reads.bin,
// documents.bin and their manifests. Blocks while it migrates: call it on a
// thread with ThreadRole::Worker, such as the main thread before app.exec().
nodetool::host::Result<std::unique_ptr<nodetool::host::local::LocalHost>>
openTestAppHost(const std::filesystem::path &dataDir,
                const std::filesystem::path &modulesDir);
} // namespace nt::chat
