#include "editor/host/GameHost.h"
#include <QCoreApplication>
#include <system_error>

namespace nodetool::game {

GameHost::GameHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app,
                   std::shared_ptr<nodetool::documents::Documents> documents,
                   std::shared_ptr<nodetool::MediaStore> media,
                   std::shared_ptr<nodetool::session::ServerSession> session,
                   std::shared_ptr<nodetool::Secrets> secrets,
                   std::vector<std::filesystem::path> projectFolders,
                   std::filesystem::path providerGuestBundle, QString readOnlyReason)
    : app_(std::move(app)), documents_(std::move(documents)), media_(std::move(media)),
      session_(std::move(session)), secrets_(std::move(secrets)), projectFolders_(std::move(projectFolders)),
      providerGuestBundle_(std::move(providerGuestBundle)), readOnlyReason_(std::move(readOnlyReason)) {}

namespace {
std::filesystem::path installedProviderGuestBundle() {
  namespace fs = std::filesystem;
  if (!QCoreApplication::instance()) {
    return {};
  }
  const fs::path appDir = QCoreApplication::applicationDirPath().toStdU16String();
  for (const fs::path &candidate : {appDir / "provider-guest.js", appDir / ".." / "Resources" / "provider-guest.js"}) {
    std::error_code ec;
    if (fs::is_regular_file(candidate, ec)) {
      return candidate.lexically_normal();
    }
  }
  return {};
}
} // namespace

std::filesystem::path localDocumentsModuleDir() {
  namespace fs = std::filesystem;
  const auto holdsModule = [](const fs::path &dir) {
    std::error_code ec;
    return fs::is_regular_file(dir / "documents.bin", ec) && fs::is_regular_file(dir / "documents.manifest.json", ec);
  };
  if (QCoreApplication::instance()) {
    const fs::path appDir = QCoreApplication::applicationDirPath().toStdU16String();
    for (const fs::path &candidate : {appDir / "modules", appDir / ".." / "Resources" / "modules"}) {
      if (holdsModule(candidate)) {
        return candidate.lexically_normal();
      }
    }
  }
  return fs::path(GAME_DOCUMENTS_MODULE_DIR);
}

nodetool::Result<std::shared_ptr<GameHost>> GameHost::openLocal(LocalGameOptions options) {
  if (options.dataDir.empty()) {
    return nodetool::Error{nodetool::Errc::Invalid, "local mode needs a data folder", {}};
  }
  std::error_code ec;
  std::filesystem::create_directories(options.dataDir, ec);
  if (options.projectFolders.empty()) {
    options.projectFolders.push_back(options.dataDir);
  }
  nodetool::app::LocalOptions local;
  local.dataDir = options.dataDir;
  local.writeModuleDir = options.moduleDir.empty() ? localDocumentsModuleDir() : options.moduleDir;
  local.projectFolders = options.projectFolders;
  local.appName = "nodetool-game-editor";
  local.secretItems = options.secretItems;
  auto opened = nodetool::app::AppHost::openLocal(local);
  QString readOnlyReason;
  if (!opened && opened.error().code == nodetool::Errc::Busy && !options.snapshotDir.empty()) {
    // A6c: another app writes this data folder. Open a copy of its database,
    // so the game loads, and refuse every save. Sources and assets stay in
    // the project folders the copy names.
    readOnlyReason = QString::fromStdString(opened.error().message) +
                     QStringLiteral(" The game is open read-only: saves are refused.");
    std::filesystem::remove_all(options.snapshotDir, ec);
    std::filesystem::create_directories(options.snapshotDir, ec);
    for (const char *name : {"nodetool.sqlite3", "nodetool.sqlite3-wal"}) {
      const auto from = options.dataDir / name;
      if (std::filesystem::exists(from, ec)) {
        std::filesystem::copy_file(from, options.snapshotDir / name, std::filesystem::copy_options::overwrite_existing, ec);
        if (ec) {
          return nodetool::Error{nodetool::Errc::Internal, "cannot copy the database for a read-only open: " + ec.message(), {}};
        }
      }
    }
    local.dataDir = options.snapshotDir;
    local.mediaRoots = {options.dataDir};
    opened = nodetool::app::AppHost::openLocal(std::move(local));
  }
  if (!opened) {
    return opened.error();
  }
  auto app = std::move(opened).value();
  auto documents = app->documents();
  auto media = app->media();
  auto secrets = app->secrets();
  return std::make_shared<GameHost>(PrivateTag{}, std::move(app), std::move(documents), std::move(media), nullptr,
                                    std::move(secrets), std::move(options.projectFolders),
                                    installedProviderGuestBundle(), std::move(readOnlyReason));
}

GameHost::~GameHost() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

nodetool::Result<std::shared_ptr<GameHost>> GameHost::openRemote(nodetool::app::RemoteOptions options) {
  auto opened = nodetool::app::AppHost::openRemote(std::move(options));
  if (!opened) {
    return opened.error();
  }
  auto app = std::move(opened).value();
  auto documents = app->documents();
  auto media = app->media();
  auto session = app->session();
  auto secrets = app->secrets();
  return std::make_shared<GameHost>(PrivateTag{}, std::move(app), std::move(documents), std::move(media),
                                    std::move(session), std::move(secrets));
}

std::shared_ptr<GameHost> GameHost::adopt(std::shared_ptr<nodetool::documents::Documents> documents,
                                          std::shared_ptr<nodetool::MediaStore> media,
                                          std::shared_ptr<nodetool::session::ServerSession> session,
                                          std::shared_ptr<nodetool::Secrets> secrets) {
  return std::make_shared<GameHost>(PrivateTag{}, nullptr, std::move(documents), std::move(media),
                                    std::move(session), std::move(secrets));
}

nodetool::ShutdownStatus GameHost::shutdown(std::chrono::steady_clock::time_point deadline) {
  std::lock_guard lock(shutdownMutex_);
  if (shutdownDone_) {
    return nodetool::ShutdownStatus::Complete;
  }
  shutdownDone_ = true;
  if (app_) {
    return app_->shutdown(deadline);
  }
  auto status = nodetool::ShutdownStatus::Complete;
  if (documents_) {
    status = documents_->shutdown(deadline);
  }
  if (media_ && media_->shutdown(deadline) != nodetool::ShutdownStatus::Complete) {
    status = nodetool::ShutdownStatus::TimedOut;
  }
  if (session_ && session_->shutdown(deadline) != nodetool::ShutdownStatus::Complete) {
    status = nodetool::ShutdownStatus::TimedOut;
  }
  return status;
}

void GameHost::release(std::shared_ptr<GameHost> host) {
  if (!host) {
    return;
  }
  nodetool::app::detail::runOffUiThread([owned = std::move(host)]() mutable { owned.reset(); });
}

} // namespace nodetool::game
