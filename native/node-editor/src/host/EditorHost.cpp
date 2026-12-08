#include "EditorHost.h"

#include <nodetool/runs/server.h>

#include <QCoreApplication>
#include <QDir>
#include <QFileInfo>
#include <QStandardPaths>

#include <utility>

namespace nodetool::node_editor {
namespace {
std::filesystem::path fsPath(const QString &path) {
    const QByteArray utf8 = path.toUtf8();
    return std::filesystem::path(std::u8string(reinterpret_cast<const char8_t *>(utf8.constData()),
                                               static_cast<std::size_t>(utf8.size())));
}
// The data folder of the daemon, timeline, CLI and Electron
// (getNodetoolDataDir in packages/config/src/paths.ts), so every native app
// opens the same library.
QString defaultNodetoolDataDir() {
    const QString env = qEnvironmentVariable("NODETOOL_DATA_DIR").trimmed();
    if (!env.isEmpty()) { return env; }
#ifdef Q_OS_WIN
    QString base = qEnvironmentVariable("APPDATA").trimmed();
    if (base.isEmpty()) { base = QDir::home().filePath(QStringLiteral("AppData/Roaming")); }
#else
    QString base = qEnvironmentVariable("XDG_DATA_HOME").trimmed();
    if (base.isEmpty() || QDir::isRelativePath(base)) { base = QDir::home().filePath(QStringLiteral(".local/share")); }
#endif
    return QDir(base).filePath(QStringLiteral("nodetool"));
}
// Whether `dir` holds the documents and reads module bundles.
bool hasModules(const QString &dir) {
    if (dir.isEmpty()) { return false; }
    const QDir folder(dir);
    for (const char *name : {"documents.bin", "documents.manifest.json", "reads.bin", "reads.manifest.json"}) {
        if (!QFileInfo::exists(folder.filePath(QLatin1String(name)))) { return false; }
    }
    return true;
}
} // namespace

EditorHost::EditorHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app,
                       std::shared_ptr<std::atomic<bool>> revoked, QUrl baseUrl, QString token, QString userId,
                       std::shared_ptr<nodetool::runs::Runs> runs, QString writerLockError)
    : m_app(std::move(app)), m_rpc(std::make_unique<EditorRpc>(m_app->session())), m_revoked(std::move(revoked)),
      m_baseUrl(std::move(baseUrl)), m_token(std::move(token)), m_userId(std::move(userId)), m_runs(std::move(runs)),
      m_writerLockError(std::move(writerLockError)) {}

EditorHost::~EditorHost() { (void)shutdown(); }

nodetool::Result<std::shared_ptr<EditorHost>> EditorHost::open(RemoteOptions options) {
    auto revoked = std::make_shared<std::atomic<bool>>(false);
    nodetool::app::RemoteOptions appOptions;
    appOptions.baseUrl = options.baseUrl;
    appOptions.token = options.token;
    appOptions.cacheRoot = !options.cacheRoot.isEmpty() ? options.cacheRoot
        : QDir(QStandardPaths::writableLocation(QStandardPaths::CacheLocation)).filePath(QStringLiteral("media"));
    if (!options.userId.isEmpty()) {
        // Matches the old Qt clients. The full server ignores a client x-user-id.
        appOptions.extraHeaders.emplace_back("x-user-id", options.userId.toStdString());
    }
    if (!options.userId.isEmpty() && options.userId != QStringLiteral("1")) {
        appOptions.accountKey = options.userId;
    }
    if (!options.token.isEmpty()) {
        // The token is the account's credential. A sign-out flips the flag,
        // which every later request reads through signedOut.
        appOptions.authorizer = [token = options.token.toStdString(),
                                 revoked](std::stop_token) -> nodetool::Result<nodetool::session::Authorization> {
            if (revoked->load()) {
                return nodetool::Error{nodetool::Errc::SignedOut, "account signed out", {}};
            }
            return nodetool::session::Authorization{token, [revoked] { return revoked->load(); }};
        };
    }
    auto opened = nodetool::app::AppHost::openRemote(std::move(appOptions));
    if (!opened) {
        return opened.error();
    }
    // Before any caller can subscribe: the host is not published yet.
    std::shared_ptr<nodetool::runs::Runs> runs;
    if (options.runSocket) {
        // A pinned session refuses, and a feed that opened its own socket would
        // give this tab a second /ws, so either fails the open.
        auto session = opened.value()->session();
        if (!session || !session->changeFeed().useExternalSource()) {
            return nodetool::Error{nodetool::Errc::Unsupported, "the change feed cannot use the editor socket", {}};
        }
        nodetool::runs::server::ServerOptions runOptions;
        runOptions.session = session;
        runOptions.userId = options.userId.isEmpty() ? std::string("1") : options.userId.toStdString();
        runOptions.policy = std::move(options.runPolicy);
        auto server = nodetool::runs::server::open(std::move(runOptions));
        if (!server) {
            return server.error();
        }
        runs = std::move(server).value();
    }
    return share(std::make_unique<EditorHost>(PrivateTag{}, std::move(opened).value(), std::move(revoked),
                                              std::move(options.baseUrl), std::move(options.token),
                                              std::move(options.userId), std::move(runs)));
}

nodetool::Result<std::shared_ptr<EditorHost>> EditorHost::openLocal(LocalOptions options) {
    const QString dataDir = !options.dataDir.isEmpty() ? options.dataDir : defaultNodetoolDataDir();
    if (!QDir().mkpath(dataDir)) {
        return nodetool::Error{nodetool::Errc::Invalid, "cannot create the data folder", dataDir.toStdString()};
    }
    if (nodetool::app::resolveLocalOwner(options.owner) == nodetool::app::LocalOwner::Daemon) {
        nodetool::app::LocalOptions appOptions;
        appOptions.owner = nodetool::app::LocalOwner::Daemon;
        appOptions.dataDir = fsPath(dataDir);
        appOptions.userId = options.userId.toStdString();
        appOptions.appName = "nodetool-node-editor";
        appOptions.mediaRoots = std::move(options.mediaRoots);
        appOptions.secretItems = std::move(options.secretItems);
        auto opened = nodetool::app::AppHost::openLocal(std::move(appOptions));
        if (!opened) {
            return opened.error();
        }
        return share(std::make_unique<EditorHost>(PrivateTag{}, std::move(opened).value(),
                                                  std::make_shared<std::atomic<bool>>(false), QUrl(), QString(),
                                                  std::move(options.userId), nullptr));
    }
    QString moduleDir = !options.moduleDir.isEmpty()
        ? options.moduleDir
        : (QCoreApplication::instance() ? QCoreApplication::applicationDirPath() : QString());
    if (!hasModules(moduleDir) && options.moduleDir.isEmpty() && !moduleDir.isEmpty()) {
        const QString nested = QDir(moduleDir).filePath(QStringLiteral("modules"));
        if (hasModules(nested)) { moduleDir = nested; }
    }
    if (!hasModules(moduleDir)) {
        return nodetool::Error{nodetool::Errc::NotFound, "the documents and reads module bundles are missing",
                               moduleDir.toStdString()};
    }
    const auto local = [&](bool readOnly) {
        nodetool::app::LocalOptions appOptions;
        appOptions.owner = nodetool::app::LocalOwner::InProcess;
        appOptions.dataDir = fsPath(dataDir);
        appOptions.userId = options.userId.toStdString();
        appOptions.appName = "nodetool-node-editor";
        appOptions.mediaRoots = options.mediaRoots;
        appOptions.secretItems = options.secretItems;
        appOptions.readOnly = readOnly;
        appOptions.writeModuleDir = fsPath(moduleDir);
        appOptions.readModuleDir = fsPath(moduleDir);
        return appOptions;
    };
    // Every start migrates: a first start has no database, and an older one
    // lacks tables that saves need. The migration takes writer.lock, so it
    // fails with Errc::Busy while another app holds the writer role. Then the
    // lock holder migrated, and this app opens read-only below.
    {
        nodetool::datastore::DatastoreOptions migration;
        migration.dataDir = fsPath(dataDir);
        migration.appName = "nodetool-node-editor";
        migration.writeModuleDir = fsPath(moduleDir);
        migration.projectFolders = {fsPath(dataDir)};
        const bool exists = QFileInfo::exists(QDir(dataDir).filePath(QStringLiteral("nodetool.sqlite3")));
        if (auto migrated = nodetool::datastore::Datastore::migrateDatabase(migration);
            !migrated && !(exists && migrated.error().code == nodetool::Errc::Busy)) {
            return migrated.error();
        }
    }
    auto opened = nodetool::app::AppHost::openLocal(local(false));
    QString lockError;
    if (!opened && opened.error().code == nodetool::Errc::Busy) {
        // The lock holder keeps the single writer role (architecture review T18).
        lockError = nodetool::app::formatWriterLockError(opened.error(), fsPath(dataDir));
        opened = nodetool::app::AppHost::openLocal(local(true));
    }
    if (!opened) {
        return opened.error();
    }
    return share(std::make_unique<EditorHost>(PrivateTag{}, std::move(opened).value(),
                                              std::make_shared<std::atomic<bool>>(false), QUrl(), QString(),
                                              std::move(options.userId), nullptr, std::move(lockError)));
}

nodetool::Op<std::shared_ptr<EditorHost>> EditorHost::openLocalAsync(LocalOptions options) {
    nodetool::Completion<std::shared_ptr<EditorHost>> completion;
    auto op = completion.operation();
    nodetool::app::detail::runOffUiThread([completion, options = std::move(options)]() mutable {
        if (completion.stopToken().stop_requested()) {
            completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "cancelled", {}});
            return;
        }
        completion.complete(openLocal(std::move(options)));
    });
    return op;
}

std::shared_ptr<EditorHost> EditorHost::share(std::unique_ptr<EditorHost> owned) {
    return std::shared_ptr<EditorHost>(owned.release(), [](EditorHost *raw) {
        std::unique_ptr<EditorHost> host(raw);
        nodetool::app::detail::runOffUiThread([host = std::shared_ptr<EditorHost>(std::move(host))]() mutable {
            (void)host->shutdown();
            host.reset();
        });
    });
}

nodetool::Op<std::shared_ptr<EditorHost>> EditorHost::openAsync(RemoteOptions options) {
    nodetool::Completion<std::shared_ptr<EditorHost>> completion;
    auto op = completion.operation();
    nodetool::app::detail::runOffUiThread([completion, options = std::move(options)]() mutable {
        if (completion.stopToken().stop_requested()) {
            completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "cancelled", {}});
            return;
        }
        completion.complete(open(std::move(options)));
    });
    return op;
}

bool EditorHost::matches(const QUrl &baseUrl, const QString &token, const QString &userId) const {
    return m_baseUrl == baseUrl && m_token == token && m_userId == userId;
}

void EditorHost::revoke() noexcept {
    m_revoked->store(true);
    if (auto session = m_app->session()) {
        session->markRevoked();
    }
}

nodetool::ShutdownStatus EditorHost::shutdown(std::chrono::steady_clock::time_point deadline) {
    // The run socket feeds the session's change feed, so it stops first.
    const auto runs = m_runs ? m_runs->shutdown(deadline) : nodetool::ShutdownStatus::Complete;
    const auto rpc = m_rpc->shutdown(deadline);
    const auto app = m_app->shutdown(deadline);
    return runs == nodetool::ShutdownStatus::TimedOut || rpc == nodetool::ShutdownStatus::TimedOut ||
                   app == nodetool::ShutdownStatus::TimedOut
               ? nodetool::ShutdownStatus::TimedOut
               : nodetool::ShutdownStatus::Complete;
}

} // namespace nodetool::node_editor
