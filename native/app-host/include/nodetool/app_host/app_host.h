#pragma once

// The composition every native app opens its foundation services through:
// one local Datastore or one shared ServerSession, plus the Documents, Rows,
// MediaStore, Settings and Secrets facades on top of it. Apps wrap AppHost
// and add their own pieces (the timeline adds its change client and autosave
// paths).

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/datastore/datastore.h>
#include <nodetool/datastore/writer_lock.h>
#include <nodetool/documents/documents.h>
#include <nodetool/media/local.h>
#include <nodetool/media/media.h>
#include <nodetool/rows/rows.h>
#include <nodetool/secrets/secrets.h>
#include <nodetool/session/session.h>
#include <nodetool/settings/settings.h>

#include <QString>
#include <QUrl>

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace nodetool::daemon {
class Client;
}

namespace nodetool::app {

enum class HostMode : std::uint8_t {
    Local,
    Remote,
};

// Who owns the local database (docs/plans/native-apps/daemon.md, section 3).
// InProcess: this process opens the Datastore and holds writer.lock.
// Daemon: nodetool-daemon holds both, and this process is one of its clients.
// Auto: NODETOOL_DAEMON=1 selects Daemon. Any other value, or none, selects InProcess.
enum class LocalOwner : std::uint8_t { Auto, InProcess, Daemon };

// What Auto means in this process, from NODETOOL_DAEMON.
LocalOwner resolveLocalOwner(LocalOwner owner);

// Immutable options for opening AppHost in Local Datastore mode (no Node.js server).
struct LocalOptions {
    LocalOwner owner = LocalOwner::Auto;
    std::filesystem::path dataDir;
    std::filesystem::path database;
    std::filesystem::path writeModuleDir;
    std::filesystem::path readModuleDir;
    std::vector<std::uint8_t> writeBytecode;
    std::string writeManifest;
    std::vector<std::uint8_t> readBytecode;
    std::string readManifest;
    std::string userId = "1";
    std::vector<std::filesystem::path> projectFolders;
    std::vector<std::filesystem::path> mediaRoots;
    std::string instanceId;
    // Names the app in writer.lock. Empty falls back to "nodetool".
    std::string appName;
    // Opens without writer.lock and without the write module, on a read-only
    // SQLite handle (DatastoreOptions::readOnly). Use it after openLocal
    // failed with Errc::Busy: the lock holder keeps the single writer role.
    bool readOnly = false;
    std::function<nodetool::Result<nodetool::media::local::ResolvedFile>(
        const nodetool::MediaRef&, nodetool::MediaUse, std::stop_token)>
        resolveAsset;
    std::function<nodetool::Result<nodetool::media::local::ResolvedFile>(
        const nodetool::MediaRef&, std::stop_token)>
        resolvePackage;
    // Optional Settings/Secrets overrides for local mode (tests or custom credential stores).
    std::shared_ptr<nodetool::settings::MemoryStore> memorySettings;
    std::shared_ptr<nodetool::SecretItems> secretItems;
    // Optional factory invoked lazily on the secrets worker thread when secretItems is null.
    // Defaults to nodetool::secrets::keychainItems.
    std::function<std::shared_ptr<nodetool::SecretItems>()> keychainFactory;
    std::vector<std::string> knownSecretNames;
    nodetool::SecretChecker secretChecker;
};

// Immutable options for opening AppHost in Remote Server mode sharing one ServerSession.
struct RemoteOptions {
    QUrl baseUrl;
    QString token;
    QString accountKey;
    QString expectedInstance;
    // Empty opens no MediaStore.
    QString cacheRoot;
    std::vector<std::filesystem::path> sharedFolders;
    nodetool::session::Authorizer authorizer;
    // Passed to SessionOptions::extraHeaders when AppHost creates the session.
    std::vector<std::pair<std::string, std::string>> extraHeaders;
    unsigned connections = 6;
    // Optional pre-built ServerSession shared across domains. When supplied, AppHost
    // borrows it and shuts down only the domain facades it created, leaving session->shutdown()
    // to the caller unless ownsSessionShutdown is true.
    std::shared_ptr<nodetool::session::ServerSession> session;
    bool ownsSessionShutdown = true;
};

// Formats a user-facing error message when writer.lock contention fails openLocal().
QString formatWriterLockError(const nodetool::Error& error, const std::filesystem::path& dataDir = {});

// Shares a MediaStore whose last release shuts it down on a thread of its own,
// or inline when the release runs on a runOffUiThread helper.
std::shared_ptr<nodetool::MediaStore> shareMediaStore(std::unique_ptr<nodetool::MediaStore> store);

namespace detail {
// Runs `job` on a helper QThread when QCoreApplication exists (joined on
// QCoreApplication::destroyed), or synchronously otherwise. A call from a
// helper thread runs inline and does not read QCoreApplication, so a host
// dropped there cannot race the application's destruction.
void runOffUiThread(std::function<void()> job);
}  // namespace detail

// Shuts `host` down and drops it on a helper QThread when QCoreApplication is active
// (joining on QCoreApplication::destroyed if still running), or synchronously when no
// QCoreApplication exists. Safe to call on the Qt UI thread without blocking.
// `Host` is AppHost or an app wrapper with the same shutdown(deadline).
template <class Host>
void retireAsync(std::shared_ptr<Host> host) {
    if (!host) {
        return;
    }
    detail::runOffUiThread([owned = std::move(host)]() mutable {
        (void)owned->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        owned.reset();
    });
}

class AppHost;

// Returns true iff `host` is a Remote host whose (baseUrl, token, expectedInstance) matches.
bool hostMatchesRemoteTarget(const AppHost& host, const QUrl& baseUrl, const QString& token,
                             const QString& expectedInstance);

// Returns a deterministic short hash identifying a local host's datastore location
// (canonical database path or data directory).
QString localDatastoreKey(const AppHost& host);

// Unified host for persistence, row reads, media leases, settings and secrets.
// Supports both Local Datastore mode (nodetool_datastore + documents::local + rows::local +
// media::local, no Node.js server required) and Remote mode (one shared ServerSession across
// documents::server, rows::server and media::remote).
//
// Ownership: callers hold it by std::shared_ptr; controllers on the UI thread and lanes on
// worker threads may share it. Thread affinity: thread-safe after construction. Service
// accessors return strong copies by value under m_shutdownMutex. shutdown() is idempotent and
// joins worker lanes, so call it off the UI thread (see retireAsync). The destructor calls
// shutdown with a 2 s deadline.
class AppHost final {
public:
    static nodetool::Result<std::shared_ptr<AppHost>> openLocal(LocalOptions options);
    static nodetool::Result<std::shared_ptr<AppHost>> openRemote(RemoteOptions options);

    ~AppHost();
    AppHost(const AppHost&) = delete;
    AppHost& operator=(const AppHost&) = delete;

    HostMode mode() const noexcept { return m_mode; }
    bool isLocal() const noexcept { return m_mode == HostMode::Local; }
    bool isRemote() const noexcept { return m_mode == HostMode::Remote; }

    // Null in Remote mode, and in Local mode when the daemon owns the database.
    std::shared_ptr<nodetool::datastore::Datastore> datastore() const noexcept;
    // The connection to nodetool-daemon. Null unless the daemon owns the database.
    std::shared_ptr<nodetool::daemon::Client> daemonClient() const noexcept;
    bool usesDaemon() const noexcept { return m_usesDaemon; }
    std::shared_ptr<nodetool::session::ServerSession> session() const noexcept;
    std::shared_ptr<nodetool::documents::Documents> documents() const noexcept;
    std::shared_ptr<nodetool::rows::Rows> rows() const noexcept;
    std::shared_ptr<nodetool::MediaStore> media() const noexcept;
    std::shared_ptr<nodetool::Settings> settings() const noexcept;
    std::shared_ptr<nodetool::Secrets> secrets() const noexcept;

    // False when the daemon owns the database: the daemon holds writer.lock.
    bool holdsWriterLock() const noexcept;
    const std::filesystem::path& dataDir() const noexcept { return m_dataDir; }
    const std::filesystem::path& databasePath() const noexcept { return m_databasePath; }
    const QString& userId() const noexcept { return m_userId; }
    const QUrl& baseUrl() const noexcept { return m_baseUrl; }
    const QString& token() const noexcept { return m_token; }
    const QString& expectedInstance() const noexcept { return m_expectedInstance; }

    // Shuts down domain facades first (rows, documents), then the foundation
    // (Datastore or the daemon connection in Local mode, or ServerSession in
    // Remote mode when owned).
    // MediaStore is shared via shareMediaStore and shuts down asynchronously when
    // its last consumer drops it. Idempotent.
    nodetool::ShutdownStatus shutdown(
        std::chrono::steady_clock::time_point deadline =
            std::chrono::steady_clock::now() + std::chrono::seconds(5));

private:
    struct PrivateTag {};

public:
    AppHost(PrivateTag, HostMode mode);

private:
    const HostMode m_mode;
    std::filesystem::path m_dataDir;
    std::filesystem::path m_databasePath;
    QString m_userId;
    QUrl m_baseUrl;
    QString m_token;
    QString m_expectedInstance;
    bool m_ownsSessionShutdown = false;
    bool m_usesDaemon = false;  // set once in openLocal, before the host is shared

    // Foundation handles (shared with domain facades that borrow them). Guarded by m_shutdownMutex.
    std::shared_ptr<nodetool::datastore::Datastore> m_datastore;
    // Fallback writer.lock held only when Datastore opened with neither write nor read lanes.
    nodetool::datastore::WriterLock m_fallbackWriterLock;
    std::shared_ptr<nodetool::session::ServerSession> m_session;
    // Shared with the Documents, Rows and Settings backends, which send their
    // requests on this one connection (daemon.md 11.2).
    std::shared_ptr<nodetool::daemon::Client> m_daemon;

    // Domain facades, shared with the app's controllers. Guarded by m_shutdownMutex.
    std::shared_ptr<nodetool::documents::Documents> m_documents;
    std::shared_ptr<nodetool::rows::Rows> m_rows;
    std::shared_ptr<nodetool::MediaStore> m_media;
    std::shared_ptr<nodetool::Settings> m_settings;
    std::shared_ptr<nodetool::Secrets> m_secrets;

    mutable std::mutex m_shutdownMutex;
    bool m_shutdownDone = false;  // guarded by m_shutdownMutex
};

}  // namespace nodetool::app
