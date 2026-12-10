#include "test_app/TestAppHost.h"
#include "nodetool/rows/local.h"
#include <system_error>
namespace nt::chat {
namespace {
namespace fs = std::filesystem;
using nodetool::Errc;
using nodetool::Error;
} // namespace

nodetool::Result<std::shared_ptr<nodetool::datastore::Datastore>>
openTestAppDatastore(const fs::path &dataDir, const fs::path &modulesDir,
                     const fs::path &readModulesDir) {
  nodetool::datastore::DatastoreOptions options;
  options.dataDir = dataDir;
  options.database = dataDir / "nodetool.sqlite3";
  options.writeModuleDir = modulesDir;
  options.readModuleDir = readModulesDir;
  options.userId = kLocalUserId;
  options.appName = "nodetool-chat";

  // The write module needs a folder grant. The chat saves no project
  // documents, so it grants an empty folder of its own.
  std::error_code error;
  options.projectFolders = {dataDir / "projects"};
  fs::create_directories(options.projectFolders.front(), error);
  if (error) {
    return Error{Errc::Internal,
                 "cannot make " + options.projectFolders.front().string() + ": " + error.message(),
                 "dataDir"};
  }
  if (!fs::is_regular_file(options.database, error)) {
    auto migrated = nodetool::datastore::Datastore::migrateDatabase(options);
    if (!migrated) {
      return migrated.error();
    }
  }
  return nodetool::datastore::Datastore::open(std::move(options));
}

nodetool::Result<std::unique_ptr<nodetool::documents::local::LocalDocuments>>
openTestAppDocuments(std::shared_ptr<nodetool::datastore::Datastore> datastore) {
  nodetool::documents::DocumentGrants grants;
  grants.ownerId = kLocalUserId;
  return nodetool::documents::local::open(
      std::move(datastore),
      nodetool::documents::local::LocalDocumentsOptions{std::move(grants), nullptr});
}

nodetool::Result<ChatStore>
openTestAppChatStore(std::shared_ptr<nodetool::datastore::Datastore> datastore) {
  nodetool::rows::RowGrants grants;
  grants.ownerId = kLocalUserId;
  grants.readRows = {nodetool::rows::Kind::Thread, nodetool::rows::Kind::Message};
  auto write = datastore->writeCaller();
  auto rows = nodetool::rows::local::open(std::move(datastore), std::move(grants));
  if (!rows) {
    return rows.error();
  }
  return ChatStore{std::move(rows).value(), std::move(write)};
}

std::unique_ptr<nodetool::Settings>
openTestAppSettings(const nodetool::datastore::Datastore &datastore) {
  return nodetool::settings::module(datastore.writeCaller());
}
} // namespace nt::chat
