#pragma once
#include <atomic>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <QUrl>
#include <future>
#include <memory>
#include <mutex>
#include <nodetool/app_host/app_host.h>
#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/media/media.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>
#include <nodetool/secrets/secrets.h>
#include <nodetool/session/session.h>
#include <stop_token>
#include <thread>
#include <vector>

class QObject;

namespace nodetool::game {

// How GameHost::openLocal opens the local datastore (game-editor-migration
// A6a). Immutable value.
struct LocalGameOptions {
  // Who owns the local database: Auto selects nodetool-daemon unless NODETOOL_DAEMON=0.
  nodetool::app::LocalOwner owner = nodetool::app::LocalOwner::Auto;
  // Holds nodetool.sqlite3 and writer.lock.
  std::filesystem::path dataDir;
  // The folders the documents module may read and write game sources in, and
  // the media roots of the game assets. Empty grants `dataDir` only.
  std::vector<std::filesystem::path> projectFolders;
  // Holds documents.bin and documents.manifest.json. Empty uses
  // localDocumentsModuleDir().
  std::filesystem::path moduleDir;
  // Provider keys. Null opens the system keychain lazily, on the secrets
  // worker. Tests pass nodetool::secrets::memoryItems().
  std::shared_ptr<nodetool::SecretItems> secretItems;
  // A6c: when another app holds writer.lock, openLocal copies the database
  // here and opens the copy, read-only. Empty fails with Errc::Busy instead.
  std::filesystem::path snapshotDir;
  // When true and another app holds writer.lock, openLocal opens the existing
  // SQLite database directly with DatastoreOptions::readOnly instead of copying
  // it to snapshotDir. Instant even on large databases; supports rows and media.
  bool readOnlyFallback = false;
};

// The documents module of an installed editor (modules/ beside the
// executable, or Resources/modules in a macOS bundle), else the module the
// build tree made. Reads the file system: call off the UI thread.
std::filesystem::path localDocumentsModuleDir();

// The foundation services the game editor uses in host mode
// (game-editor-migration A4a): Documents for the game document, MediaStore
// for its assets, and for the assistant (A5) the ServerSession of a remote
// host or the Secrets of a host with no server. It wraps
// nodetool::app::AppHost, or adopted services in tests.
//
// Ownership: held by std::shared_ptr. The store, the asset stage and main
// share it past a reconnect. Thread affinity: thread-safe after
// construction. The accessors return the services fixed at construction.
// shutdown() is idempotent and joins worker lanes, so it never runs on the UI
// thread: release() drops a reference on a helper thread, and the destructor
// shuts down with a 2 s deadline on whichever thread drops the last
// reference.
class GameHost final {
public:
  // Blocks while the session opens. Call off the UI thread.
  static nodetool::Result<std::shared_ptr<GameHost>> openRemote(nodetool::app::RemoteOptions options);
  // Opens the local datastore with the documents module, takes writer.lock,
  // and serves local media from the project folders. Fails with Errc::Busy
  // and the formatWriterLockError text when another app holds writer.lock.
  // Blocks while the datastore opens. Call off the UI thread.
  static nodetool::Result<std::shared_ptr<GameHost>> openLocal(LocalGameOptions options);
  // Wraps services a caller owns, for tests and other compositions. shutdown()
  // shuts down the documents, the media store and the session.
  static std::shared_ptr<GameHost> adopt(std::shared_ptr<nodetool::documents::Documents> documents,
                                         std::shared_ptr<nodetool::MediaStore> media,
                                         std::shared_ptr<nodetool::session::ServerSession> session = nullptr,
                                         std::shared_ptr<nodetool::Secrets> secrets = nullptr,
                                         std::shared_ptr<nodetool::rows::Rows> rows = nullptr,
                                         QUrl baseUrl = {},
                                         QString userId = QStringLiteral("1"),
                                         std::filesystem::path localDatabase = {});

  ~GameHost();
  GameHost(const GameHost &) = delete;
  GameHost &operator=(const GameHost &) = delete;

  std::shared_ptr<nodetool::app::AppHost> app() const { return app_; }
  std::shared_ptr<nodetool::documents::Documents> documents() const { return documents_; }
  // Row queries (projects, assets). Null when adopted without rows.
  std::shared_ptr<nodetool::rows::Rows> rows() const { return rows_; }
  // Asset writes (import, folders, rename, move, relink). Null when adopted without an AppHost.
  std::shared_ptr<nodetool::app::Assets> assets() const { return app_ ? app_->assets() : nullptr; }
  // Null when the host opened without a media cache.
  std::shared_ptr<nodetool::MediaStore> media() const { return media_; }
  // The server connection. Null for a host with no server.
  std::shared_ptr<nodetool::session::ServerSession> session() const { return session_; }
  // Provider keys. Null when the host has none.
  std::shared_ptr<nodetool::Secrets> secrets() const { return secrets_; }
  const QUrl &baseUrl() const noexcept { return baseUrl_; }
  const QString &userId() const noexcept { return userId_; }
  bool isRemote() const noexcept { return session_ != nullptr; }
  bool usesDaemon() const noexcept { return app_ && app_->usesDaemon(); }
  // Local mode: the granted project folders, which hold games/<id>/assets.
  // Empty for a remote or adopted host.
  const std::vector<std::filesystem::path> &projectFolders() const noexcept { return projectFolders_; }
  // Local mode: path to the SQLite database (or its read-only snapshot) used to resolve
  // project workspace folders. Empty for a remote host.
  const std::filesystem::path &localDatabase() const noexcept { return localDatabase_; }
  // Local mode: the provider guest of an installed editor, which openLocal
  // found beside the executable or in Resources of a macOS bundle. Empty in a
  // build tree, where the chat uses the bundle the build made.
  const std::filesystem::path &providerGuestBundle() const noexcept { return providerGuestBundle_; }
  // Why the host is read-only: the formatWriterLockError text of a local host
  // that opened a snapshot. Empty for a writable host.
  const QString &readOnlyReason() const noexcept { return readOnlyReason_; }

  nodetool::ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

  // Drops `host` on a helper thread, so that a last reference never shuts the
  // host down on the calling thread. Safe on the UI thread.
  static void release(std::shared_ptr<GameHost> host);

private:
  struct PrivateTag {};

public:
  GameHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app,
           std::shared_ptr<nodetool::documents::Documents> documents,
           std::shared_ptr<nodetool::MediaStore> media,
           std::shared_ptr<nodetool::session::ServerSession> session,
           std::shared_ptr<nodetool::Secrets> secrets,
           std::vector<std::filesystem::path> projectFolders = {},
           std::filesystem::path providerGuestBundle = {}, QString readOnlyReason = {},
           std::shared_ptr<nodetool::rows::Rows> rows = nullptr, QUrl baseUrl = {},
           QString userId = QStringLiteral("1"), std::filesystem::path localDatabase = {});

private:
  // Immutable after construction.
  const std::shared_ptr<nodetool::app::AppHost> app_;
  const std::shared_ptr<nodetool::documents::Documents> documents_;
  const std::shared_ptr<nodetool::rows::Rows> rows_;
  const std::shared_ptr<nodetool::MediaStore> media_;
  const std::shared_ptr<nodetool::session::ServerSession> session_;
  const std::shared_ptr<nodetool::Secrets> secrets_;
  const std::vector<std::filesystem::path> projectFolders_;
  const std::filesystem::path providerGuestBundle_;
  const QString readOnlyReason_;
  const QUrl baseUrl_;
  const QString userId_;
  const std::filesystem::path localDatabase_;

  std::mutex shutdownMutex_;
  bool shutdownDone_ = false; // guarded by shutdownMutex_
};

// How --game-id picks its host (game-editor-migration A6b). Immutable value.
struct HostChoice {
  // --server. Empty when the flag is not set: the probe picks the mode.
  QUrl server;
  // SessionOptions::server, the URL the probe asks.
  QUrl probe;
  LocalGameOptions local;
  std::chrono::milliseconds firstProbe{750};
  // The second, longer probe after openLocal fails with Errc::Busy. A live
  // server that answered slowly holds writer.lock, and remote mode reaches it.
  std::chrono::milliseconds busyProbe{5000};
};

struct HostChoiceResult {
  nodetool::Result<std::shared_ptr<GameHost>> host;
  // The URL or the data folder the host opened, for messages.
  QString target;
};

// Picks and opens the host of --game-id: --server, else a server that answers
// the first probe, else local data. When the local datastore is Busy, probes
// again with busyProbe and opens remote mode if the server answers. Only then
// does openLocal open a read-only snapshot. Blocks: call off the UI thread.
// `openRemote` and `probe` are the real calls in main and fakes in tests.
HostChoiceResult openGameHost(
    HostChoice choice,
    const std::function<nodetool::Result<std::shared_ptr<GameHost>>(const QUrl &)> &openRemote,
    const std::function<bool(const QUrl &, std::chrono::milliseconds)> &probe);

// Opens a workspace host (remote server or local nodetool-daemon) off the UI
// thread and delivers the result back on `target`'s thread without blocking
// editor startup.
//
// Thread affinity: UI thread only. Blocking probe/open work runs on `worker_`
// and posts completion through `receiver_`. Because `receiver_` is owned by
// this object on the UI thread (not only by the worker lambda), queued
// deliveries survive after `worker_` exits and are drained on the UI thread.
// Ownership: caller owns by value or std::unique_ptr on the UI thread, declared
// after `target` so the destructor joins `worker_` and clears `receiver_`
// before `target` is destroyed.
class WorkspaceHostOpener final {
public:
  using OpenRemoteFn = std::function<nodetool::Result<std::shared_ptr<GameHost>>(const QUrl &)>;
  using OpenLocalFn = std::function<nodetool::Result<std::shared_ptr<GameHost>>(LocalGameOptions)>;
  using ProbeFn = std::function<bool(const QUrl &, std::chrono::milliseconds)>;
  using ReadyFn = std::function<void(std::shared_ptr<GameHost>, QString errorMessage)>;

  explicit WorkspaceHostOpener(QObject *target);
  ~WorkspaceHostOpener();
  WorkspaceHostOpener(const WorkspaceHostOpener &) = delete;
  WorkspaceHostOpener &operator=(const WorkspaceHostOpener &) = delete;

  // Starts an off-UI-thread attempt to open a remote or local workspace host.
  // Returns false when an open attempt is already in flight.
  bool start(HostChoice choice, bool explicitDataDir, OpenRemoteFn openRemote, ReadyFn onReady,
             ProbeFn probe = {}, OpenLocalFn openLocal = {});

  // Discards pending callbacks, joins the worker thread, and drops `receiver_`.
  void cancel();

private:
  // Shared between UI thread, worker thread, and queued UI-thread deliveries so
  // cancellation and destruction never race, touch raw `this`, or destroy a
  // GameHost synchronously on the UI thread.
  struct State {
    std::atomic<bool> alive{true};
    std::atomic<bool> inFlight{false};
    std::atomic<std::uint64_t> generation{0};
    std::mutex pendingMutex;
    std::shared_ptr<GameHost> pendingHost; // guarded by pendingMutex
  };

  // Owned on the UI thread so posted deliveries stay alive until Qt drains them.
  std::shared_ptr<nodetool::qt::Receiver> receiver_;
  std::shared_ptr<State> state_ = std::make_shared<State>();
  std::jthread worker_;
};

// Thread roles on the editor's private lanes (the store lanes and the asset
// stage lane). A lane worker keeps the HostLane role the Lane gives it. These
// lanes exist to block on host calls, and two helpers make that explicit:
// awaitOp below waits on an Op without any role, and ScopedWorkerRole raises
// the role to Worker for the extent of a scope that calls an API which checks
// for it, such as ByteReader::read. Neither changes the role of a lane for
// later jobs.

// Restores the previous thread role on destruction. Use it in a lane job,
// never on the UI thread.
class ScopedWorkerRole {
public:
  ScopedWorkerRole() : previous_(nodetool::detail::threadRole()) { nodetool::setThreadRole(nodetool::ThreadRole::Worker); }
  ~ScopedWorkerRole() { nodetool::setThreadRole(previous_); }
  ScopedWorkerRole(const ScopedWorkerRole &) = delete;
  ScopedWorkerRole &operator=(const ScopedWorkerRole &) = delete;

private:
  nodetool::ThreadRole previous_;
};

// Waits on `op` from a thread that may block, such as a private lane worker.
// Op::wait checks for the Worker role, which lane workers do not have, so
// awaitOp uses Op::forward instead. forward is meant for module internals:
// this is the editor's one use of it, and its callback only fulfils a promise,
// which never blocks, as forward requires. A stop request cancels the
// operation and returns Errc::Cancelled.
template <class T> nodetool::Result<T> awaitOp(nodetool::Op<T> op, std::stop_token stop) {
  auto promise = std::make_shared<std::promise<nodetool::Result<T>>>();
  auto future = promise->get_future();
  auto state = std::move(op).forward(
      [promise](nodetool::Result<T> value) { promise->set_value(std::move(value)); });
  while (future.wait_for(std::chrono::milliseconds(20)) != std::future_status::ready) {
    if (stop.stop_requested()) {
      if (auto live = state.lock()) {
        live->cancel(false);
      }
      // The cancel completes the operation, unless it already completed.
      if (future.wait_for(std::chrono::seconds(2)) != std::future_status::ready) {
        return nodetool::Error{nodetool::Errc::Cancelled, "operation cancelled", {}};
      }
      break;
    }
  }
  return future.get();
}

} // namespace nodetool::game
