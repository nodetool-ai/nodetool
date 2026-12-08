#pragma once

#include <nodetool/app_host/app_host.h>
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

using HostMode = nodetool::app::HostMode;

// Local Datastore options. appName defaults to the timeline's writer.lock name.
struct LocalHostOptions : nodetool::app::LocalOptions {
    LocalHostOptions() { appName = "nodetool-timeline"; }
};

// Remote Server options sharing one ServerSession.
using RemoteHostOptions = nodetool::app::RemoteOptions;

// Formats a user-facing error message when writer.lock contention fails openLocal().
using nodetool::app::formatWriterLockError;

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

// The timeline's host: the shared nodetool::app::AppHost (local Datastore or
// one remote ServerSession) plus the timeline's ResourceChangeClient factory.
//
// Ownership: held by std::shared_ptr, like AppHost. It owns its AppHost and
// forwards every service accessor to it. Thread affinity: thread-safe after
// construction. shutdown() is idempotent and joins worker lanes, so call it off
// the UI thread (retireTimelineHostAsync).
class TimelineHost final {
public:
    static nodetool::Result<std::shared_ptr<TimelineHost>> openLocal(LocalHostOptions options);
    static nodetool::Result<std::shared_ptr<TimelineHost>> openRemote(RemoteHostOptions options);

    ~TimelineHost();
    TimelineHost(const TimelineHost&) = delete;
    TimelineHost& operator=(const TimelineHost&) = delete;

    HostMode mode() const noexcept { return m_app->mode(); }
    bool isLocal() const noexcept { return m_app->isLocal(); }
    bool isRemote() const noexcept { return m_app->isRemote(); }

    const std::shared_ptr<nodetool::app::AppHost>& appHost() const noexcept { return m_app; }
    std::shared_ptr<nodetool::datastore::Datastore> datastore() const noexcept { return m_app->datastore(); }
    // AppHost::call and AppHost::supports: the writes no facade carries (daemon.md, step S5).
    nodetool::Op<nodetool::Bytes> call(std::string method, std::string json) const { return m_app->call(std::move(method), std::move(json)); }
    bool supports(std::string_view method) const { return m_app->supports(method); }
    std::shared_ptr<nodetool::session::ServerSession> session() const noexcept { return m_app->session(); }
    std::shared_ptr<nodetool::documents::Documents> documents() const noexcept { return m_app->documents(); }
    std::shared_ptr<nodetool::rows::Rows> rows() const noexcept { return m_app->rows(); }
    std::shared_ptr<nodetool::app::Assets> assets() const noexcept { return m_app->assets(); }
    std::shared_ptr<nodetool::MediaStore> media() const noexcept { return m_app->media(); }
    std::shared_ptr<nodetool::Settings> settings() const noexcept { return m_app->settings(); }
    std::shared_ptr<nodetool::Secrets> secrets() const noexcept { return m_app->secrets(); }

    bool holdsWriterLock() const noexcept { return m_app->holdsWriterLock(); }
    const std::filesystem::path& dataDir() const noexcept { return m_app->dataDir(); }
    const std::filesystem::path& databasePath() const noexcept { return m_app->databasePath(); }
    const QString& userId() const noexcept { return m_app->userId(); }
    const QUrl& baseUrl() const noexcept { return m_app->baseUrl(); }
    const QString& token() const noexcept { return m_app->token(); }
    const QString& expectedInstance() const noexcept { return m_app->expectedInstance(); }

    // Creates a ResourceChangeClient wired to this host's shared ServerSession in Remote mode.
    // Returns nullptr in Local mode (local edits flow through Datastore::changes()).
    std::unique_ptr<sync::ResourceChangeClient> createChangeClient(
        const QString& timelineId,
        const QUrl& overrideUrl = {},
        const QString& resourceType = QStringLiteral("timelinesequence"),
        QObject* parent = nullptr) const;

    // See nodetool::app::AppHost::shutdown. Idempotent.
    nodetool::ShutdownStatus shutdown(
        std::chrono::steady_clock::time_point deadline =
            std::chrono::steady_clock::now() + std::chrono::seconds(5)) {
        return m_app->shutdown(deadline);
    }

private:
    struct PrivateTag {};

public:
    TimelineHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app);

private:
    // Never null. Shared with callers of appHost().
    const std::shared_ptr<nodetool::app::AppHost> m_app;
};

}  // namespace nt::server
