#pragma once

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

class QObject;

namespace nt::server {
namespace sync {
class ResourceChangeClient;
}

enum class HostMode : std::uint8_t {
    Local,
    Remote,
};

// Immutable options for opening TimelineHost in Local Datastore mode (no Node.js server).
struct LocalHostOptions {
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
    std::string appName = "nodetool-timeline";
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

// Immutable options for opening TimelineHost in Remote Server mode sharing one ServerSession.
struct RemoteHostOptions {
    QUrl baseUrl;
    QString token;
    QString accountKey;
    QString expectedInstance;
    QString cacheRoot;
    std::vector<std::filesystem::path> sharedFolders;
    nodetool::session::Authorizer authorizer;
    unsigned connections = 6;
    // Optional pre-built ServerSession shared across domains. When supplied, TimelineHost
    // borrows it and shuts down only the domain facades it created, leaving session->shutdown()
    // to the caller unless ownsSessionShutdown is true.
    std::shared_ptr<nodetool::session::ServerSession> session;
    bool ownsSessionShutdown = true;
};

// Formats a user-facing error message when writer.lock contention fails openLocal().
QString formatWriterLockError(const nodetool::Error& error, const std::filesystem::path& dataDir = {});

class TimelineHost;

// Retires `host` asynchronously on a dedicated helper QThread when QCoreApplication is active
// (joining on QCoreApplication::destroyed if still running), or synchronously when no
// QCoreApplication exists. Safe to call on the Qt UI thread without blocking.
void retireTimelineHostAsync(std::shared_ptr<TimelineHost> host);

// Returns true iff `host` is a Remote host whose (baseUrl, token, expectedInstance) matches.
bool hostMatchesRemoteTarget(const TimelineHost& host, const QUrl& baseUrl, const QString& token,
                             const QString& expectedInstance);

// Returns a deterministic short hash identifying a local TimelineHost's datastore location
// (canonical database path or data directory), used to isolate local autosave backups.
QString localDatastoreKey(const TimelineHost& host);

// Returns the relative local autosave subdirectory: "local/<dbHash>/<userId>".
QString localAutosaveSubdir(const TimelineHost& host);

// Unified host for timeline persistence, row reads, media leases, and change notifications.
// Supports both Local Datastore mode (nodetool_datastore + documents::local + rows::local +
// media::local, no Node.js server required) and Remote mode (one shared ServerSession across
// documents::server, rows::server, media::remote, and ResourceChangeClient).
//
// Thread affinity: thread-safe after construction. Service accessors return strong copies
// by value under m_shutdownMutex. shutdown() is idempotent and guarded by m_shutdownMutex.
class TimelineHost final {
public:
    static nodetool::Result<std::shared_ptr<TimelineHost>> openLocal(LocalHostOptions options);
    static nodetool::Result<std::shared_ptr<TimelineHost>> openRemote(RemoteHostOptions options);

    ~TimelineHost();
    TimelineHost(const TimelineHost&) = delete;
    TimelineHost& operator=(const TimelineHost&) = delete;

    HostMode mode() const noexcept { return m_mode; }
    bool isLocal() const noexcept { return m_mode == HostMode::Local; }
    bool isRemote() const noexcept { return m_mode == HostMode::Remote; }

    std::shared_ptr<nodetool::datastore::Datastore> datastore() const noexcept;
    std::shared_ptr<nodetool::session::ServerSession> session() const noexcept;
    std::shared_ptr<nodetool::documents::Documents> documents() const noexcept;
    std::shared_ptr<nodetool::rows::Rows> rows() const noexcept;
    std::shared_ptr<nodetool::MediaStore> media() const noexcept;
    std::shared_ptr<nodetool::Settings> settings() const noexcept;
    std::shared_ptr<nodetool::Secrets> secrets() const noexcept;

    bool holdsWriterLock() const noexcept;
    const std::filesystem::path& dataDir() const noexcept { return m_dataDir; }
    const std::filesystem::path& databasePath() const noexcept { return m_databasePath; }
    const QString& userId() const noexcept { return m_userId; }
    const QUrl& baseUrl() const noexcept { return m_baseUrl; }
    const QString& token() const noexcept { return m_token; }
    const QString& expectedInstance() const noexcept { return m_expectedInstance; }

    // Creates a ResourceChangeClient wired to this host's shared ServerSession in Remote mode.
    // Returns nullptr in Local mode (local edits flow through Datastore::changes()).
    std::unique_ptr<sync::ResourceChangeClient> createChangeClient(
        const QString& timelineId,
        const QUrl& overrideUrl = {},
        const QString& resourceType = QStringLiteral("timelinesequence"),
        QObject* parent = nullptr) const;

    // Shuts down domain facades first (rows, documents), then the foundation
    // (Datastore in Local mode, or ServerSession in Remote mode when owned).
    // MediaStore is shared via shareMediaStore and shuts down asynchronously when
    // its last consumer drops it. Idempotent.
    nodetool::ShutdownStatus shutdown(
        std::chrono::steady_clock::time_point deadline =
            std::chrono::steady_clock::now() + std::chrono::seconds(5));

private:
    struct PrivateTag {};

public:
    TimelineHost(PrivateTag, HostMode mode);

private:
    const HostMode m_mode;
    std::filesystem::path m_dataDir;
    std::filesystem::path m_databasePath;
    QString m_userId;
    QUrl m_baseUrl;
    QString m_token;
    QString m_expectedInstance;
    bool m_ownsSessionShutdown = false;

    // Foundation handles (shared with domain facades that borrow them). Guarded by m_shutdownMutex.
    std::shared_ptr<nodetool::datastore::Datastore> m_datastore;
    // Fallback writer.lock held only when Datastore opened with neither write nor read lanes.
    nodetool::datastore::WriterLock m_fallbackWriterLock;
    std::shared_ptr<nodetool::session::ServerSession> m_session;

    // Domain facades (shared with QML/controllers such as AutosaveController, MediaHost, ProviderSettings).
    // Guarded by m_shutdownMutex.
    std::shared_ptr<nodetool::documents::Documents> m_documents;
    std::shared_ptr<nodetool::rows::Rows> m_rows;
    std::shared_ptr<nodetool::MediaStore> m_media;
    std::shared_ptr<nodetool::Settings> m_settings;
    std::shared_ptr<nodetool::Secrets> m_secrets;

    mutable std::mutex m_shutdownMutex;
    bool m_shutdownDone = false;  // guarded by m_shutdownMutex
};

}  // namespace nt::server
