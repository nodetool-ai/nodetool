#pragma once
#include "backend/HostProviderChatBackend.h"
#include "nodetool/datastore/datastore.h"
#include "nodetool/documents/local.h"
#include "nodetool/settings/settings.h"
#include <filesystem>
#include <memory>
namespace nt::chat {
// The user id of local mode, as a local server uses it.
inline constexpr const char *kLocalUserId = "1";

// Opens the shared local Datastore of the test app on `dataDir`/nodetool.sqlite3.
// A first start creates and migrates the database. `modulesDir` holds documents.bin
// and documents.manifest.json. `readModulesDir` holds reads.bin and
// reads.manifest.json; empty opens no row reads. Blocks while it migrates:
// call it on a thread with ThreadRole::Worker, such as the main thread before
// app.exec().
nodetool::Result<std::shared_ptr<nodetool::datastore::Datastore>>
openTestAppDatastore(const std::filesystem::path &dataDir,
                     const std::filesystem::path &modulesDir,
                     const std::filesystem::path &readModulesDir = {});

// The threads and messages of the chat in `datastore`: its row reads and the
// write call of its documents module. The store shares the datastore.
nodetool::Result<ChatStore>
openTestAppChatStore(std::shared_ptr<nodetool::datastore::Datastore> datastore);

// Composes a LocalDocuments facade onto the shared app-level `datastore`.
nodetool::Result<std::unique_ptr<nodetool::documents::local::LocalDocuments>>
openTestAppDocuments(std::shared_ptr<nodetool::datastore::Datastore> datastore);

// Returns a Settings facade backed directly by `datastore`'s local SQLite write module.
std::unique_ptr<nodetool::Settings>
openTestAppSettings(const nodetool::datastore::Datastore &datastore);
} // namespace nt::chat
