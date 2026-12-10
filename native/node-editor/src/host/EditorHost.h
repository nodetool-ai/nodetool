#pragma once
// The editor's services for one server and account: the shared
// nodetool::app::AppHost plus EditorRpc (D2, D7 and D8 of
// docs/plans/native-apps/node-editor-migration.md).

#include "EditorRpc.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/core/result.h>
#include <nodetool/runs/runs.h>
#include <nodetool/runs/reconnect_policy.h>

#include <QString>
#include <QUrl>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <memory>
#include <vector>

namespace nodetool::node_editor {

// Thread-safe after construction: AppHost guards its services with its own
// mutex, EditorRpc is thread-safe, and the revoked flag is atomic.
//
// Ownership: always held by std::shared_ptr, shared by controllers on the UI
// thread and by worker lanes. open() builds it with a deleter that shuts it
// down on a helper thread when a QCoreApplication exists, so dropping the last
// reference never joins worker threads on the thread that drops it. Without a
// QCoreApplication the deleter shuts it down in place.
class EditorHost final {
public:
    struct RemoteOptions {
        QUrl baseUrl;
        // NODETOOL_TOKEN or the token entered in the status bar. Empty sends none.
        QString token;
        QString userId;
        // Opens the run socket (runs()) on the session. It becomes the change
        // feed's external source, so the tab keeps one /ws. open() fails when
        // the feed refuses the switch.
        bool runSocket = false;
        // The run socket's reconnect schedule.
        nodetool::runs::ReconnectPolicy runPolicy;
        // The MediaStore's cache. Empty uses the "media" folder under the
        // application's QStandardPaths::CacheLocation.
        QString cacheRoot;
    };

    // Local mode (A7): the shared AppHost on a data folder, with no server.
    struct LocalOptions {
        // Who owns the local database. Auto follows NODETOOL_DAEMON=1.
        nodetool::app::LocalOwner owner = nodetool::app::LocalOwner::Auto;
        // Holds nodetool.sqlite3 and writer.lock. Empty uses NODETOOL_DATA_DIR
        // or the shared NodeTool data folder (~/.local/share/nodetool).
        QString dataDir;
        // Holds documents.bin, reads.bin and their manifests. Empty finds them
        // beside the executable, as the build stages them.
        QString moduleDir;
        QString userId = QStringLiteral("1");
        // Folders local media may come from, besides the data folder.
        std::vector<std::filesystem::path> mediaRoots;
        // The secret store. Null reads the OS keychain lazily, on the secrets
        // worker. Tests pass nodetool::secrets::memoryItems().
        std::shared_ptr<nodetool::SecretItems> secretItems;
    };

    // Opens the remote services. It does no network I/O, but it starts worker
    // lanes, so call it off the UI thread (openAsync).
    static nodetool::Result<std::shared_ptr<EditorHost>> open(RemoteOptions options);
    // Runs open() on a helper thread. Deliver the result with Op::then.
    static nodetool::Op<std::shared_ptr<EditorHost>> openAsync(RemoteOptions options);
    // Opens the local services. It creates and migrates the database when the
    // data folder has none. When another app holds writer.lock, it opens
    // read-only and writerLockError() holds formatWriterLockError's message.
    // It blocks on SQLite and starts lanes, so call it off the UI thread
    // (openLocalAsync). EditorRpc then fails every call with Errc::Unsupported.
    static nodetool::Result<std::shared_ptr<EditorHost>> openLocal(LocalOptions options);
    static nodetool::Op<std::shared_ptr<EditorHost>> openLocalAsync(LocalOptions options);

    ~EditorHost();
    EditorHost(const EditorHost &) = delete;
    EditorHost &operator=(const EditorHost &) = delete;

    const nodetool::app::AppHost &app() const noexcept { return *m_app; }
    std::shared_ptr<nodetool::session::ServerSession> session() const noexcept { return m_app->session(); }
    std::shared_ptr<nodetool::documents::Documents> documents() const noexcept { return m_app->documents(); }
    std::shared_ptr<nodetool::rows::Rows> rows() const noexcept { return m_app->rows(); }
    std::shared_ptr<nodetool::Settings> settings() const noexcept { return m_app->settings(); }
    std::shared_ptr<nodetool::Secrets> secrets() const noexcept { return m_app->secrets(); }
    // The remote MediaStore for asset, file and package media. Shared with the
    // AppHost, whose last release shuts it down on a thread of its own.
    std::shared_ptr<nodetool::MediaStore> media() const noexcept { return m_app->media(); }
    EditorRpc &rpc() const noexcept { return *m_rpc; }
    // The server run backend on this host's ServerSession, or null without
    // RemoteOptions::runSocket. Shut down before the session.
    std::shared_ptr<nodetool::runs::Runs> runs() const noexcept { return m_runs; }

    bool isLocal() const noexcept { return m_app->isLocal(); }
    // Local mode only: another app holds the writer role, so saves fail.
    bool readOnly() const noexcept { return !m_writerLockError.isEmpty(); }
    // formatWriterLockError's message when the open fell back to read-only.
    const QString &writerLockError() const noexcept { return m_writerLockError; }

    const QUrl &baseUrl() const noexcept { return m_baseUrl; }
    const QString &token() const noexcept { return m_token; }
    const QString &userId() const noexcept { return m_userId; }

    // Whether this host serves `baseUrl`, `token` and `userId`.
    bool matches(const QUrl &baseUrl, const QString &token, const QString &userId) const;

    // Sign-out: every later request of the session fails with Errc::SignedOut
    // and in-flight ones are cancelled. Idempotent and thread-safe.
    void revoke() noexcept;
    bool revoked() const noexcept { return m_revoked->load(); }

    // Stops EditorRpc, then the AppHost services and the session. Idempotent.
    nodetool::ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline =
                                          std::chrono::steady_clock::now() + std::chrono::seconds(2));

private:
    struct PrivateTag {};
    // Shares `owned` with a deleter that shuts it down off the UI thread.
    static std::shared_ptr<EditorHost> share(std::unique_ptr<EditorHost> owned);

public:
    EditorHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app, std::shared_ptr<std::atomic<bool>> revoked,
               QUrl baseUrl, QString token, QString userId, std::shared_ptr<nodetool::runs::Runs> runs,
               QString writerLockError = {});

private:
    // Never null. Owned here; shared only with callers of the accessors.
    const std::shared_ptr<nodetool::app::AppHost> m_app;
    // Never null. Owned. Shut down before m_app.
    const std::unique_ptr<EditorRpc> m_rpc;
    // Shared with the session's authorizer, which reads it on session threads.
    const std::shared_ptr<std::atomic<bool>> m_revoked;
    const QUrl m_baseUrl;
    const QString m_token;
    const QString m_userId;
    // Owned here; shared with the RunController of the session that opened
    // this host. Shut down first, on the host's shutdown thread.
    const std::shared_ptr<nodetool::runs::Runs> m_runs;
    const QString m_writerLockError;
};

} // namespace nodetool::node_editor
