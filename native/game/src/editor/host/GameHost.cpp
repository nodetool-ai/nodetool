#include "editor/host/GameHost.h"

#include "editor/host/DatabaseSnapshot.h"
#include "editor/host/EditorMode.h"
#include <QCoreApplication>
#include <iostream>
#include <system_error>

namespace nodetool::game {

GameHost::GameHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app,
                   std::shared_ptr<nodetool::documents::Documents> documents,
                   std::shared_ptr<nodetool::MediaStore> media,
                   std::shared_ptr<nodetool::session::ServerSession> session,
                   std::shared_ptr<nodetool::Secrets> secrets,
                   std::vector<std::filesystem::path> projectFolders,
                   std::filesystem::path providerGuestBundle, QString readOnlyReason,
                   std::shared_ptr<nodetool::rows::Rows> rows, QUrl baseUrl, QString userId,
                   std::filesystem::path localDatabase)
    : app_(std::move(app)), documents_(std::move(documents)), rows_(std::move(rows)),
      media_(std::move(media)), session_(std::move(session)), secrets_(std::move(secrets)),
      projectFolders_(std::move(projectFolders)),
      providerGuestBundle_(std::move(providerGuestBundle)),
      readOnlyReason_(std::move(readOnlyReason)), baseUrl_(std::move(baseUrl)),
      userId_(std::move(userId)), localDatabase_(std::move(localDatabase)) {}

namespace {
std::filesystem::path installedProviderGuestBundle() {
  namespace fs = std::filesystem;
  if (!QCoreApplication::instance()) {
    return {};
  }
  const fs::path appDir = QCoreApplication::applicationDirPath().toStdU16String();
  for (const fs::path &candidate :
       {appDir / "modules" / "provider-sidecar.mjs", appDir / ".." / "Resources" / "modules" / "provider-sidecar.mjs"}) {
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

std::filesystem::path localReadsModuleDir() {
  namespace fs = std::filesystem;
  const auto holdsModule = [](const fs::path &dir) {
    std::error_code ec;
    return fs::is_regular_file(dir / "reads.bin", ec) && fs::is_regular_file(dir / "reads.manifest.json", ec);
  };
  if (QCoreApplication::instance()) {
    const fs::path appDir = QCoreApplication::applicationDirPath().toStdU16String();
    for (const fs::path &candidate : {appDir / "modules", appDir / ".." / "Resources" / "modules"}) {
      if (holdsModule(candidate)) {
        return candidate.lexically_normal();
      }
    }
  }
  return fs::path(GAME_READS_MODULE_DIR);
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
  local.owner = options.owner;
  local.dataDir = options.dataDir;
  local.writeModuleDir = options.moduleDir.empty() ? localDocumentsModuleDir() : options.moduleDir;
  local.readModuleDir = (!options.moduleDir.empty() &&
                         std::filesystem::is_regular_file(options.moduleDir / "reads.bin", ec))
                            ? options.moduleDir
                            : localReadsModuleDir();
  local.projectFolders = options.projectFolders;
  local.appName = "nodetool-game-editor";
  local.secretItems = options.secretItems;
  auto opened = nodetool::app::AppHost::openLocal(local);
  QString readOnlyReason;
  std::filesystem::path activeDatabase = options.dataDir / "nodetool.sqlite3";
  if (!opened && opened.error().code == nodetool::Errc::Busy && options.readOnlyFallback) {
    // Another non-daemon app (such as nodetool-cli) holds writer.lock; open read-only in-process
    // without copying the database so Projects, Files, and Library still load immediately.
    readOnlyReason = QString::fromStdString(opened.error().message) +
                     QStringLiteral(" Opened read-only.");
    local.owner = nodetool::app::LocalOwner::InProcess;
    local.readOnly = true;
    opened = nodetool::app::AppHost::openLocal(std::move(local));
  } else if (!opened && opened.error().code == nodetool::Errc::Busy && !options.snapshotDir.empty()) {
    // A6c: another app writes this data folder. Open a copy of its database,
    // so the game loads, and refuse every save. Sources and assets stay in
    // the project folders the copy names.
    readOnlyReason = QString::fromStdString(opened.error().message) +
                     QStringLiteral(" The game is open read-only: saves are refused.");
    std::filesystem::remove_all(options.snapshotDir, ec);
    std::filesystem::create_directories(options.snapshotDir, ec);
    // The online backup API reads one consistent snapshot while the other
    // app commits. A plain file copy of the database and its -wal can tear.
    const auto from = options.dataDir / "nodetool.sqlite3";
    if (std::filesystem::exists(from, ec)) {
      auto copied = snapshotDatabase(from, options.snapshotDir / "nodetool.sqlite3");
      if (!copied) {
        return copied.error();
      }
    }
    local.owner = nodetool::app::LocalOwner::InProcess;
    local.dataDir = options.snapshotDir;
    local.mediaRoots = {options.dataDir};
    activeDatabase = options.snapshotDir / "nodetool.sqlite3";
    opened = nodetool::app::AppHost::openLocal(std::move(local));
  }
  if (!opened) {
    return opened.error();
  }
  auto app = std::move(opened).value();
  if (!app->databasePath().empty()) {
    activeDatabase = app->databasePath();
  }
  auto documents = app->documents();
  auto rows = app->rows();
  auto media = app->media();
  auto secrets = app->secrets();
  const auto userId = app->userId();
  return std::make_shared<GameHost>(PrivateTag{}, std::move(app), std::move(documents), std::move(media), nullptr,
                                    std::move(secrets), std::move(options.projectFolders),
                                    installedProviderGuestBundle(), std::move(readOnlyReason), std::move(rows),
                                    QUrl{}, userId, std::move(activeDatabase));
}

HostChoiceResult openGameHost(
    HostChoice choice,
    const std::function<nodetool::Result<std::shared_ptr<GameHost>>(const QUrl &)> &openRemote,
    const std::function<bool(const QUrl &, std::chrono::milliseconds)> &probe) {
  const auto remote = [&openRemote](const QUrl &url) { return HostChoiceResult{openRemote(url), url.toString()}; };
  if (!choice.server.isEmpty()) {
    return remote(choice.server);
  }
  if (probe(choice.probe, choice.firstProbe)) {
    return remote(choice.probe);
  }
  const QString target = QString::fromStdU16String(choice.local.dataDir.u16string());
  // The first open takes no snapshot, so a Busy answer can still pick remote mode.
  auto snapshotDir = std::exchange(choice.local.snapshotDir, {});
  auto opened = GameHost::openLocal(choice.local);
  if (opened || opened.error().code != nodetool::Errc::Busy) {
    return {std::move(opened), target};
  }
  if (probe(choice.probe, choice.busyProbe)) {
    return remote(choice.probe);
  }
  if (snapshotDir.empty()) {
    return {std::move(opened), target};
  }
  choice.local.snapshotDir = std::move(snapshotDir);
  return {GameHost::openLocal(std::move(choice.local)), target};
}

WorkspaceHostOpener::WorkspaceHostOpener(QObject *target)
    : receiver_(nodetool::qt::Receiver::create(target)) {}

WorkspaceHostOpener::~WorkspaceHostOpener() { cancel(); }

bool WorkspaceHostOpener::start(HostChoice choice, bool explicitDataDir, OpenRemoteFn openRemote,
                                ReadyFn onReady, ProbeFn probe, OpenLocalFn openLocal) {
  if (!receiver_ || !state_->alive.load()) {
    return false;
  }
  if (state_->inFlight.exchange(true)) {
    return false;
  }
  if (worker_.joinable()) {
    worker_.join();
  }
  if (!probe) {
    probe = probeServer;
  }
  if (!openLocal) {
    openLocal = GameHost::openLocal;
  }
  const std::uint64_t generation = state_->generation.fetch_add(1) + 1;
  const auto receiver = receiver_;
  const auto state = state_;
  worker_ = std::jthread([choice = std::move(choice), explicitDataDir,
                          openRemote = std::move(openRemote), onReady = std::move(onReady),
                          probe = std::move(probe), openLocal = std::move(openLocal), receiver,
                          state, generation]() mutable {
    std::shared_ptr<GameHost> host;
    QString error;
    std::error_code ec;
    const bool hasLocalDb =
        explicitDataDir ||
        std::filesystem::is_regular_file(choice.local.dataDir / "nodetool.sqlite3", ec);
    if (!choice.server.isEmpty()) {
      if (openRemote) {
        if (auto res = openRemote(choice.server)) {
          host = std::move(res).value();
        } else {
          error = QString::fromStdString(res.error().message);
          std::cerr << "Workspace host remote open failed: " << res.error().message << '\n';
        }
      }
    } else if (probeSupported(choice.probe) && probe && probe(choice.probe, choice.firstProbe)) {
      if (openRemote) {
        if (auto res = openRemote(choice.probe)) {
          host = std::move(res).value();
        } else {
          error = QString::fromStdString(res.error().message);
          std::cerr << "Workspace host remote open failed: " << res.error().message << '\n';
        }
      }
    } else if (hasLocalDb && openLocal) {
      if (auto res = openLocal(std::move(choice.local))) {
        host = std::move(res).value();
      } else if (res.error().code == nodetool::Errc::ServerOwnsFolder &&
                 !res.error().subject.empty() && openRemote) {
        const QUrl serverUrl(QString::fromStdString(res.error().subject), QUrl::StrictMode);
        if (serverUrl.isValid() && !serverUrl.host().isEmpty()) {
          if (auto remote = openRemote(serverUrl)) {
            host = std::move(remote).value();
          } else {
            error = QString::fromStdString(remote.error().message);
            std::cerr << "Workspace host owning-server open failed: " << remote.error().message
                      << '\n';
          }
        } else {
          error = QString::fromStdString(res.error().message);
          std::cerr << "Workspace host local open failed: " << res.error().message << '\n';
        }
      } else {
        error = QString::fromStdString(res.error().message);
        std::cerr << "Workspace host local open failed: " << res.error().message << '\n';
      }
    }
    std::shared_ptr<GameHost> staleHost;
    bool keep = false;
    {
      std::lock_guard lock(state->pendingMutex);
      keep = state->alive.load() && state->generation.load() == generation;
      if (keep) {
        staleHost = std::exchange(state->pendingHost, std::move(host));
      } else {
        staleHost = std::move(host);
      }
    }
    if (staleHost) {
      (void)staleHost->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
      staleHost.reset();
    }
    if (!keep) {
      state->inFlight.store(false);
      return;
    }
    // The posted lambda holds no GameHost reference, so Receiver::~Receiver()
    // during cancel() never shuts down a GameHost synchronously on the UI thread.
    receiver->post([state, generation, error = std::move(error),
                    onReady = std::move(onReady)]() mutable {
      std::shared_ptr<GameHost> delivered;
      {
        std::lock_guard lock(state->pendingMutex);
        delivered = std::move(state->pendingHost);
      }
      state->inFlight.store(false);
      if (!state->alive.load() || state->generation.load() != generation) {
        GameHost::release(std::move(delivered));
        return;
      }
      if (onReady) {
        onReady(std::move(delivered), std::move(error));
      }
    });
  });
  return true;
}

void WorkspaceHostOpener::cancel() {
  state_->alive.store(false);
  state_->generation.fetch_add(1);
  if (worker_.joinable()) {
    worker_.join();
  }
  std::shared_ptr<GameHost> pending;
  {
    std::lock_guard lock(state_->pendingMutex);
    pending = std::move(state_->pendingHost);
  }
  GameHost::release(std::move(pending));
  state_->inFlight.store(false);
  receiver_.reset();
}

GameHost::~GameHost() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

nodetool::Result<std::shared_ptr<GameHost>> GameHost::openRemote(nodetool::app::RemoteOptions options) {
  auto opened = nodetool::app::AppHost::openRemote(std::move(options));
  if (!opened) {
    return opened.error();
  }
  auto app = std::move(opened).value();
  auto documents = app->documents();
  auto rows = app->rows();
  auto media = app->media();
  auto session = app->session();
  auto secrets = app->secrets();
  const auto baseUrl = app->baseUrl();
  const auto userId = app->userId();
  return std::make_shared<GameHost>(PrivateTag{}, std::move(app), std::move(documents), std::move(media),
                                    std::move(session), std::move(secrets), std::vector<std::filesystem::path>{},
                                    std::filesystem::path{}, QString{}, std::move(rows), baseUrl, userId);
}

std::shared_ptr<GameHost> GameHost::adopt(std::shared_ptr<nodetool::documents::Documents> documents,
                                          std::shared_ptr<nodetool::MediaStore> media,
                                          std::shared_ptr<nodetool::session::ServerSession> session,
                                          std::shared_ptr<nodetool::Secrets> secrets,
                                          std::shared_ptr<nodetool::rows::Rows> rows,
                                          QUrl baseUrl, QString userId,
                                          std::filesystem::path localDatabase) {
  return std::make_shared<GameHost>(PrivateTag{}, nullptr, std::move(documents), std::move(media),
                                    std::move(session), std::move(secrets), std::vector<std::filesystem::path>{},
                                    std::filesystem::path{}, QString{}, std::move(rows), std::move(baseUrl),
                                    std::move(userId), std::move(localDatabase));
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
