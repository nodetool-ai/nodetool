#include "test_app/TestAppHost.h"
#include <fstream>
#include <iterator>
#include <optional>
#include <string>
#include <vector>
namespace nt::chat {
namespace {
namespace fs = std::filesystem;
using nodetool::Errc;
using nodetool::Error;
std::optional<std::string> readFile(const fs::path &path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) {
    return std::nullopt;
  }
  return std::string(std::istreambuf_iterator<char>(in), {});
}
} // namespace

nodetool::Result<std::unique_ptr<nodetool::documents::local::LocalDocuments>>
openTestAppHost(const fs::path &dataDir, const fs::path &modulesDir) {
  nodetool::documents::local::LocalOptions options;
  options.database = dataDir / "nodetool.sqlite3";
  for (const char *name : {"documents.bin", "documents.manifest.json"}) {
    if (!readFile(modulesDir / name)) {
      return Error{Errc::NotFound, "no service module file " + (modulesDir / name).string(), name};
    }
  }
  const auto bytecode = [&](const char *name) {
    const auto text = readFile(modulesDir / name).value_or(std::string());
    return std::vector<std::uint8_t>(text.begin(), text.end());
  };
  options.writeBytecode = bytecode("documents.bin");
  options.writeManifest = readFile(modulesDir / "documents.manifest.json").value_or(std::string());
  // The write module needs a folder grant. The chat saves no project
  // documents, so it grants an empty folder of its own.
  std::error_code error;
  options.projectFolders = {dataDir / "projects"};
  fs::create_directories(options.projectFolders.front(), error);
  if (error) {
    return Error{Errc::Internal, "cannot make " + options.projectFolders.front().string() + ": " + error.message(), "dataDir"};
  }
  if (!fs::is_regular_file(options.database, error)) {
    auto migrated = nodetool::documents::local::migrateDatabase(options);
    if (!migrated) {
      return migrated.error();
    }
  }
  nodetool::documents::DocumentGrants grants;
  grants.ownerId = kLocalUserId;
  return nodetool::documents::local::LocalDocuments::open(std::move(options), std::move(grants));
}

std::unique_ptr<nodetool::Settings>
openTestAppSettings(const nodetool::documents::local::LocalDocuments &documents) {
  auto readMode = documents.modeReader();
  return nodetool::settings::switching(
      nodetool::settings::module(documents.writeCaller()),
      nodetool::settings::server(documents.serverCaller()),
      [readMode = std::move(readMode)] {
        return readMode() == nodetool::documents::local::BackendMode::Server;
      });
}
} // namespace nt::chat
