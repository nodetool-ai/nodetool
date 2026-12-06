#include "server/BundledServer.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFile>
#include <QFileInfo>
#include <QGuiApplication>
#include <QHostAddress>
#include <QLockFile>
#include <QMetaObject>
#include <QPointer>
#include <QProcess>
#include <QRandomGenerator>
#include <QStandardPaths>
#include <QTcpServer>
#include <QTimer>
#include <QWindow>

#include <array>
#include <chrono>
#include <memory>
#include <optional>
#include <utility>
#include <vector>

namespace nt::server {
namespace {

constexpr int kStartTimeoutMs = 90000;
constexpr int kStopTimeoutMs = 5000;
// How long a window that is being opened has to join before an owner that
// quits stops the server.
constexpr qint64 kHandoffMs = 30000;
constexpr int kUserPollMs = 250;
constexpr int kSidecarStartTimeoutMs = 30000;
constexpr int kHealthPollMs = 250;

const char* const kUsersVariable = "NT_BUNDLED_SERVER_USERS";
const char* const kUrlVariable = "NT_BUNDLED_SERVER_URL";

QString backendDir() {
    const QString env = qEnvironmentVariable("NT_BUNDLED_BACKEND_DIR");
    if (!env.isEmpty()) return env;
    const QDir appDir(QCoreApplication::applicationDirPath());
#if defined(Q_OS_MACOS)
    return appDir.filePath(QStringLiteral("../Resources/backend"));
#elif defined(Q_OS_WIN)
    return appDir.filePath(QStringLiteral("backend"));
#else
    // The AppImage holds the app in usr/bin.
    return appDir.filePath(QStringLiteral("../share/nodetool-timeline/backend"));
#endif
}

QString nodeBinary() {
#if defined(Q_OS_WIN)
    return QStringLiteral("runtime/node.exe");
#else
    return QStringLiteral("runtime/node");
#endif
}

int freePort() {
    QTcpServer probe;
    if (!probe.listen(QHostAddress::LocalHost, 0)) return 0;
    return probe.serverPort();
}

struct DeleteLater {
    void operator()(QObject* obj) const noexcept {
        if (obj) { obj->deleteLater(); }
    }
};

// Thread-safe post onto the calling Qt thread; anchor freed via deleteLater().
class HealthReceiver final : public nodetool::Receiver {
public:
    HealthReceiver() : m_anchor(std::make_unique<QObject>().release()) {}
    ~HealthReceiver() override = default;
    HealthReceiver(const HealthReceiver&) = delete;
    HealthReceiver& operator=(const HealthReceiver&) = delete;
    void post(std::function<void()> fn) override {
        QMetaObject::invokeMethod(m_anchor.get(), std::move(fn), Qt::QueuedConnection);
    }

private:
    std::unique_ptr<QObject, DeleteLater> m_anchor;
};

nodetool::net::Request healthRequest(const QUrl& url) {
    nodetool::net::Request request;
    request.method = "GET";
    request.url = url.resolved(QUrl(QStringLiteral("/health"))).toEncoded().toStdString();
    request.maxRedirects = 0;
    request.connectTimeout = std::chrono::milliseconds(2000);
    request.timeout = std::chrono::milliseconds(2000);
    return request;
}

std::unique_ptr<nodetool::net::Client> healthClient() {
    nodetool::net::ClientOptions clientOptions;
    clientOptions.maxConcurrent = 1;
    clientOptions.useSystemProxy = false;
    clientOptions.egress = nodetool::net::EgressPolicy::loopbackOnly({"/health"});
    return std::make_unique<nodetool::net::Client>(std::move(clientOptions));
}

bool healthy(nodetool::net::Client& client, const std::shared_ptr<nodetool::Receiver>& receiver, const QUrl& url) {
    nodetool::net::Request request = healthRequest(url);

    // Shared between the async completion callback and this stack frame; Task
    // cancels before this frame exits, so waiting is only touched while alive.
    auto reply = std::make_shared<std::optional<nodetool::Result<nodetool::net::Response>>>();
    QEventLoop wait;
    QPointer<QEventLoop> waiting(&wait);
    auto task = client.send(std::move(request)).then(receiver, [reply, waiting](nodetool::Result<nodetool::net::Response> r) {
        reply->emplace(std::move(r));
        if (waiting) { waiting->quit(); }
    });
    if (!reply->has_value()) {
        wait.exec();
    }
    return reply->has_value() && reply->value().has_value() && reply->value().value().head.status == 200;
}

// True while another app process holds its lock in `dir`, or a window that
// is being opened announced itself less than kHandoffMs ago. Removes the
// locks of processes that are gone and expired announcements.
bool otherUsers(const QString& dir) {
    const QDir users(dir);
    bool found = false;
    for (const QFileInfo& entry : users.entryInfoList({QStringLiteral("*.lock")}, QDir::Files)) {
        QLockFile lock(entry.filePath());
        // Only a lock whose process is gone is stale, however old it is.
        lock.setStaleLockTime(0);
        if (lock.tryLock(0)) {
            lock.unlock();
        } else if (lock.error() == QLockFile::LockFailedError) {
            found = true;
        }
    }
    const qint64 now = QDateTime::currentMSecsSinceEpoch();
    for (const QFileInfo& entry : users.entryInfoList({QStringLiteral("*.handoff")}, QDir::Files)) {
        if (now - entry.lastModified().toMSecsSinceEpoch() < kHandoffMs) {
            found = true;
        } else {
            QFile::remove(entry.filePath());
        }
    }
    return found;
}

// UI thread only. A process that this app process started from its backend
// folder: the bundled server or the provider sidecar. Owned by its
// QCoreApplication parent, found by its object name. stopBundledServer()
// stops it after the last save. A process that ends another way kills it
// when the application destroys the host.
class BundledProcessHost : public QObject {
public:
    BundledProcessHost(const QString& name, QString usersDir, QObject* parent)
        : QObject(parent), m_usersDir(std::move(usersDir)) {
        setObjectName(name);
    }
    // A member: the host owns the process and kills it, if still running, when destroyed.
    QProcess* process() { return &m_process; }
    QProcess::ProcessState state() const { return m_process.state(); }
    const QString& usersDir() const { return m_usersDir; }
    void setUsersDir(QString usersDir) { m_usersDir = std::move(usersDir); }

    void stop() {
        if (m_process.state() == QProcess::NotRunning) return;
        if (otherUsers(m_usersDir)) {
            waitForOtherUsers();
        }
#if defined(Q_OS_WIN)
        // terminate() posts WM_CLOSE, which a console process without a
        // window never receives.
        m_process.kill();
#else
        m_process.terminate();
#endif
        if (!m_process.waitForFinished(kStopTimeoutMs)) {
            m_process.kill();
            m_process.waitForFinished(kStopTimeoutMs);
        }
        // QDir("") is the working directory: never remove that.
        if (!m_usersDir.isEmpty()) QDir(m_usersDir).removeRecursively();
    }

private:
    // The windows go away at once. The process stays, holding the server and,
    // in an AppImage, the mount it runs from, until the windows it opened close.
    void waitForOtherUsers() {
        if (qobject_cast<QGuiApplication*>(QCoreApplication::instance())) {
            for (QWindow* window : QGuiApplication::topLevelWindows()) window->hide();
        }
        QEventLoop wait;
        QTimer poll;
        connect(&poll, &QTimer::timeout, &wait, [this, &wait] {
            if (!otherUsers(m_usersDir) || m_process.state() == QProcess::NotRunning) wait.quit();
        });
        poll.start(kUserPollMs);
        wait.exec();
    }

    QString m_usersDir;
    QProcess m_process;
};

// Starts `program` in `process`, with both output channels appended to
// `logPath`. Returns false with the reason in `error`.
bool launch(QProcess& process, const QString& program, const QStringList& arguments,
            const QProcessEnvironment& environment, const QString& workingDirectory, const QString& logPath,
            const QString& what, QString* error) {
    process.setProcessEnvironment(environment);
    process.setWorkingDirectory(workingDirectory);
    process.setProcessChannelMode(QProcess::MergedChannels);
    process.setStandardOutputFile(logPath, QIODevice::Append);
    process.start(program, arguments);
    if (process.waitForStarted()) return true;
    *error = QStringLiteral("%1 did not start: %2").arg(what, process.errorString());
    return false;
}

// The app's local data folder, created when missing.
QString appDataDir() {
    const QString dataDir = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
    QDir().mkpath(dataDir);
    return dataDir;
}

QString executableName(const QString& base) {
#if defined(Q_OS_WIN)
    return base + QStringLiteral(".exe");
#else
    return base;
#endif
}

// The daemon the app ships, as the daemon client finds it: NODETOOL_DAEMON_PATH,
// then beside the executable, then ../Helpers of a macOS bundle. Empty when none exists.
QString shippedDaemon() {
    const QString configured = qEnvironmentVariable("NODETOOL_DAEMON_PATH");
    if (!configured.isEmpty()) return configured;
    const QDir appDir(QCoreApplication::applicationDirPath());
    const QString name = executableName(QStringLiteral("nodetool-daemon"));
    for (const QString& candidate : {appDir.filePath(name), appDir.filePath(QStringLiteral("../Helpers/") + name)}) {
        if (QFileInfo(candidate).isExecutable()) return QFileInfo(candidate).absoluteFilePath();
    }
    return {};
}

struct SidecarProgram {
    QString node;
    QString script;
    QString error;
};

// backend/runtime/node with backend/sidecar.mjs in a package. A development
// run names the bundle in NT_SIDECAR_SCRIPT and takes NODETOOL_NODE, the
// backend's Node, or `node` on PATH.
SidecarProgram sidecarProgram() {
    const QDir backend(backendDir());
    const QString developmentScript = qEnvironmentVariable("NT_SIDECAR_SCRIPT");
    SidecarProgram program;
    program.script = developmentScript.isEmpty() ? backend.filePath(QStringLiteral("sidecar.mjs")) : developmentScript;
    program.node = qEnvironmentVariable("NODETOOL_NODE");
    if (program.node.isEmpty() && QFileInfo(backend.filePath(nodeBinary())).isExecutable()) {
        program.node = backend.filePath(nodeBinary());
    }
    if (program.node.isEmpty() && !developmentScript.isEmpty()) {
        program.node = QStandardPaths::findExecutable(executableName(QStringLiteral("node")));
    }
    if (!QFileInfo(program.script).isFile()) {
        program.error = QStringLiteral("This app has no provider sidecar (%1). Set NT_SIDECAR_SCRIPT to "
                                       "packages/sidecar/dist/sidecar.mjs in a development run.")
                            .arg(QDir::toNativeSeparators(program.script));
    } else if (program.node.isEmpty() || !QFileInfo(program.node).isExecutable()) {
        program.error = QStringLiteral("This app has no Node runtime for the provider sidecar. Set NODETOOL_NODE "
                                       "in a development run.");
    }
    return program;
}

// 32 bytes from the system generator as 64 lowercase hex characters.
QString sidecarToken() {
    std::array<quint32, 8> words{};
    QRandomGenerator::system()->fillRange(words.data(), static_cast<qsizetype>(words.size()));
    const QByteArray bytes(reinterpret_cast<const char*>(words.data()), static_cast<qsizetype>(sizeof(words)));
    return QString::fromLatin1(bytes.toHex());
}

// UI thread only. The provider sidecar this process started, and the waiters
// of a start. Owned by its QCoreApplication parent, found by its object name.
// The QProcess, the poll timer, the network client and the health task are
// members, so no callback of a start outlives the host. The token lives
// here and in the sidecar's environment only.
class SidecarHost final : public BundledProcessHost {
public:
    explicit SidecarHost(QObject* parent)
        : BundledProcessHost(QStringLiteral("nt-sidecar-host"), {}, parent),
          m_receiver(std::make_shared<HealthReceiver>()),
          m_network(healthClient()) {
        m_poll.setSingleShot(true);
        m_poll.setInterval(kHealthPollMs);
        connect(&m_poll, &QTimer::timeout, this, &SidecarHost::pollHealth);
        connect(process(), &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) {
            m_ready = false;
            if (!m_starting) return;
            settle(status == QProcess::CrashExit
                       ? QStringLiteral("The provider sidecar stopped. See %1.").arg(logPath())
                       : QStringLiteral("The provider sidecar exited with code %1. See %2.").arg(code).arg(logPath()));
        });
        // A local timeline's run never calls stopBundledServer(): the sidecar gets SIGTERM at quit.
        connect(QCoreApplication::instance(), &QCoreApplication::aboutToQuit, this, &SidecarHost::shutdown);
    }
    ~SidecarHost() override {
        m_health = {};
        disconnect(process(), nullptr, this, nullptr);
        stopProcess();
    }
    SidecarHost(const SidecarHost&) = delete;
    SidecarHost& operator=(const SidecarHost&) = delete;

    static QString logPath() { return QDir(appDataDir()).filePath(QStringLiteral("sidecar.log")); }

    bool running() const { return state() != QProcess::NotRunning; }

    void request(const QString& dataDir, QObject* context, SidecarDone done) {
        const bool sameFolder = dataDir == m_dataDir;
        if (sameFolder && m_ready && process()->state() == QProcess::Running) {
            QMetaObject::invokeMethod(
                this, [guard = QPointer<QObject>(context), done = std::move(done), endpoint = m_endpoint] {
                    if (guard) done(endpoint, {});
                }, Qt::QueuedConnection);
            return;
        }
        if (sameFolder && m_starting) {
            m_waiters.push_back({QPointer<QObject>(context), std::move(done)});
            return;
        }
        if (m_starting) settle(QStringLiteral("The local project changed before the provider sidecar answered."));
        stopProcess();
        m_waiters.push_back({QPointer<QObject>(context), std::move(done)});
        m_dataDir = dataDir;
        start();
    }

    void shutdown() {
        if (m_starting) settle(QStringLiteral("The app is closing."));
        m_ready = false;
        stopProcess();
    }

private:
    struct Waiter {
        QPointer<QObject> context;
        SidecarDone done;
    };

    // Stops the process and removes its users folder, also after a crash.
    void stopProcess() {
        stop();
        if (!usersDir().isEmpty()) QDir(usersDir()).removeRecursively();
    }

    // Ends the start with `error` from the event loop, so a caller of
    // requestSidecar() never gets its answer before the call returns.
    void failLater(const QString& error) {
        QTimer::singleShot(0, this, [self = QPointer<SidecarHost>(this), start = m_start, error] {
            if (self && self->m_start == start && self->m_starting) self->settle(error);
        });
    }

    void start() {
        m_ready = false;
        m_starting = true;
        m_endpoint = {};
        ++m_start;
        const SidecarProgram program = sidecarProgram();
        if (!program.error.isEmpty()) {
            failLater(program.error);
            return;
        }
        const QString daemon = shippedDaemon();
        if (daemon.isEmpty()) {
            failLater(QStringLiteral("This app has no nodetool-daemon for the provider sidecar."));
            return;
        }
        const int port = freePort();
        if (port == 0) {
            failLater(QStringLiteral("No free loopback port for the provider sidecar."));
            return;
        }
        const QString dataDir = appDataDir();
        const QString usersDir =
            QDir(dataDir).filePath(QStringLiteral("sidecar-users/%1").arg(QCoreApplication::applicationPid()));
        QDir(usersDir).removeRecursively();
        QDir().mkpath(usersDir);
        setUsersDir(usersDir);

        const QString token = sidecarToken();
        QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
        env.insert(QStringLiteral("PORT"), QString::number(port));
        env.insert(QStringLiteral("NODETOOL_SIDECAR_TOKEN"), token);
        env.insert(QStringLiteral("NODETOOL_DAEMON_PATH"), daemon);
        env.insert(QStringLiteral("NODE_COMPILE_CACHE"), QDir(dataDir).filePath(QStringLiteral("sidecar-compile-cache")));
        QString error;
        if (!launch(*process(), program.node, {program.script, QStringLiteral("--data-dir"), m_dataDir}, env,
                    QFileInfo(program.script).absolutePath(), logPath(), QStringLiteral("The provider sidecar"),
                    &error)) {
            failLater(error);
            return;
        }
        m_endpoint = {QUrl(QStringLiteral("http://127.0.0.1:%1").arg(port)), token};
        m_elapsed.start();
        pollHealth();
    }

    void pollHealth() {
        if (!m_starting) return;
        if (m_elapsed.elapsed() > kSidecarStartTimeoutMs) {
            settle(QStringLiteral("The provider sidecar did not answer /health in %1 s. See %2.")
                       .arg(kSidecarStartTimeoutMs / 1000)
                       .arg(logPath()));
            return;
        }
        const QPointer<SidecarHost> self(this);
        const quint64 start = m_start;
        m_health = m_network->send(healthRequest(m_endpoint.url))
                       .then(m_receiver, [self, start](nodetool::Result<nodetool::net::Response> reply) {
                           if (!self || self->m_start != start || !self->m_starting) return;
                           if (reply.has_value() && reply.value().head.status == 200) {
                               self->m_ready = true;
                               self->settle({});
                               return;
                           }
                           self->m_poll.start();
                       });
    }

    // Ends the start: calls every waiter with the endpoint, or with `error`
    // after the process stopped. A waiter may request again.
    void settle(const QString& error) {
        m_starting = false;
        m_poll.stop();
        if (!error.isEmpty()) {
            m_ready = false;
            m_endpoint = {};
            stopProcess();
        }
        const SidecarEndpoint endpoint = m_endpoint;
        std::vector<Waiter> waiters = std::exchange(m_waiters, {});
        for (Waiter& waiter : waiters) {
            if (waiter.context) waiter.done(endpoint, error);
        }
    }

    std::vector<Waiter> m_waiters;
    QString m_dataDir;
    SidecarEndpoint m_endpoint;
    bool m_ready = false;
    bool m_starting = false;
    quint64 m_start = 0;
    QTimer m_poll;
    QElapsedTimer m_elapsed;
    // Shared with the health task, which posts its answer through it.
    std::shared_ptr<HealthReceiver> m_receiver;
    std::unique_ptr<nodetool::net::Client> m_network;
    nodetool::Task m_health;
};

SidecarHost* sidecarHost(bool create) {
    auto* app = QCoreApplication::instance();
    if (!app) return nullptr;
    // Only sidecarHost() makes a child with this name.
    if (auto* found = app->findChild<QObject*>(QStringLiteral("nt-sidecar-host"), Qt::FindDirectChildrenOnly)) {
        return static_cast<SidecarHost*>(found);
    }
    if (!create) return nullptr;
    // Qt parent: the application. The host stops the sidecar at quit and when destroyed.
    return new SidecarHost(app);  // NOLINT(cppcoreguidelines-owning-memory): parented to the QCoreApplication
}

// UI thread only. This process's lock in the bundled server's users folder.
// Owned by its QCoreApplication parent. The lock goes when the process exits,
// or with the process if it ends without cleanup.
class BundledServerUser : public QObject {
public:
    BundledServerUser(const QString& usersDir, QObject* parent)
        : QObject(parent),
          m_lock(std::make_unique<QLockFile>(
              QDir(usersDir).filePath(QStringLiteral("%1.lock").arg(QCoreApplication::applicationPid())))) {
        setObjectName(QStringLiteral("nt-bundled-server-user"));
        m_lock->setStaleLockTime(0);
        if (!m_lock->tryLock(0)) return;
        // The window that announced itself has joined: its lock now keeps the server.
        for (const QFileInfo& entry : QDir(usersDir).entryInfoList({QStringLiteral("*.handoff")}, QDir::Files)) {
            QFile::remove(entry.filePath());
        }
    }

private:
    std::unique_ptr<QLockFile> m_lock;
};

}  // namespace

QUrl startBundledServer(QString* error) {
    if (qEnvironmentVariableIntValue("NODETOOL_LOCAL_DATASTORE") != 0) return {};
    if (const auto host = activeTimelineHost(); host && host->isLocal()) return {};
    if (!qEnvironmentVariableIsEmpty("NODETOOL_SERVER_URL")) return {};
    const QDir backend(backendDir());
    const QString entry = backend.filePath(QStringLiteral("server.mjs"));
    const QString node = backend.filePath(nodeBinary());
    if (!QFileInfo::exists(entry) || !QFileInfo(node).isExecutable()) return {};

    const int port = freePort();
    if (port == 0) {
        *error = QStringLiteral("no free loopback port for the bundled server");
        return {};
    }
    const QString dataDir = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
    QDir().mkpath(dataDir);
    const QString usersDir =
        QDir(dataDir).filePath(QStringLiteral("server-users/%1").arg(QCoreApplication::applicationPid()));
    QDir(usersDir).removeRecursively();
    QDir().mkpath(usersDir);

    QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
    env.insert(QStringLiteral("PORT"), QString::number(port));
    env.insert(QStringLiteral("HOST"), QStringLiteral("127.0.0.1"));
    env.insert(QStringLiteral("NODE_ENV"), QStringLiteral("production"));
    env.insert(QStringLiteral("NODE_PATH"), backend.filePath(QStringLiteral("node_modules")));
    env.insert(QStringLiteral("NODE_COMPILE_CACHE"), QDir(dataDir).filePath(QStringLiteral("server-compile-cache")));
    env.insert(QStringLiteral("NODETOOL_PACKS_REQUIRE_ALLOWLIST"), QStringLiteral("1"));
    if (!env.contains(QStringLiteral("NODETOOL_NODE_PROFILE"))) {
        env.insert(QStringLiteral("NODETOOL_NODE_PROFILE"), QStringLiteral("full"));
    }
    env.insert(QStringLiteral("NODETOOL_SHUTDOWN_GRACE_MS"), QString::number(kStopTimeoutMs - 1000));

    const QUrl url(QStringLiteral("http://127.0.0.1:%1").arg(port));
    // Qt parent: the application. It stops the server at quit.
    auto* host = new BundledProcessHost(QStringLiteral("nt-bundled-server-host"), usersDir,  // NOLINT(cppcoreguidelines-owning-memory): parented to the QCoreApplication
                                        QCoreApplication::instance());
    QProcess* server = host->process();
    if (!launch(*server, node, {entry}, env, backend.absolutePath(), QDir(dataDir).filePath(QStringLiteral("server.log")),
                QStringLiteral("the bundled server"), error)) {
        host->deleteLater();
        return {};
    }

    const auto network = healthClient();
    auto receiver = std::make_shared<HealthReceiver>();
    QElapsedTimer elapsed;
    elapsed.start();
    while (elapsed.elapsed() < kStartTimeoutMs) {
        if (server->state() == QProcess::NotRunning) {
            *error = QStringLiteral("the bundled server exited with code %1, see %2/server.log")
                         .arg(server->exitCode())
                         .arg(dataDir);
            host->deleteLater();
            return {};
        }
        if (healthy(*network, receiver, url)) {
            qputenv("NODETOOL_SERVER_URL", url.toString().toUtf8());
            qputenv(kUrlVariable, url.toString().toUtf8());
            qputenv(kUsersVariable, QFile::encodeName(usersDir));
            return url;
        }
        QEventLoop pause;
        QTimer::singleShot(250, &pause, &QEventLoop::quit);
        pause.exec();
    }
    // A server that never answered would otherwise run until the app quits.
    host->stop();
    host->deleteLater();
    *error = QStringLiteral("the bundled server did not answer /health in %1 s, see %2/server.log")
                 .arg(kStartTimeoutMs / 1000)
                 .arg(dataDir);
    return {};
}

void joinBundledServer() {
    auto* app = QCoreApplication::instance();
    const QString usersDir = qEnvironmentVariable(kUsersVariable);
    if (!app || usersDir.isEmpty() || !QFileInfo(usersDir).isDir()) return;
    if (app->findChild<QObject*>(QStringLiteral("nt-bundled-server-host"), Qt::FindDirectChildrenOnly) ||
        app->findChild<QObject*>(QStringLiteral("nt-bundled-server-user"), Qt::FindDirectChildrenOnly)) {
        return;
    }
    // Qt parent: the application.
    new BundledServerUser(usersDir, app);
}

void stopBundledServer() {
    auto* app = QCoreApplication::instance();
    if (!app) return;
    stopSidecar();
    // Only startBundledServer() makes a child with this name.
    if (auto* host = app->findChild<QObject*>(QStringLiteral("nt-bundled-server-host"), Qt::FindDirectChildrenOnly)) {
        static_cast<BundledProcessHost*>(host)->stop();
    }
}

void requestSidecar(const QString& dataDir, QObject* context, SidecarDone done) {
    SidecarHost* host = sidecarHost(true);
    if (!host) {
        done({}, QStringLiteral("The provider sidecar needs a running application."));
        return;
    }
    host->request(dataDir, context, std::move(done));
}

void stopSidecar() {
    if (SidecarHost* host = sidecarHost(false)) host->shutdown();
}

bool sidecarRunning() {
    const SidecarHost* host = sidecarHost(false);
    return host && host->running();
}

QString sidecarLogPath() { return SidecarHost::logPath(); }

QUrl bundledServerUrl() {
    return qEnvironmentVariableIsEmpty(kUsersVariable) ? QUrl() : QUrl(qEnvironmentVariable(kUrlVariable));
}

void noteBundledServerHandoff() {
    const QString usersDir = qEnvironmentVariable(kUsersVariable);
    if (usersDir.isEmpty() || !QFileInfo(usersDir).isDir()) return;
    QFile marker(QDir(usersDir).filePath(QStringLiteral("%1-%2.handoff")
        .arg(QCoreApplication::applicationPid()).arg(QDateTime::currentMSecsSinceEpoch())));
    if (marker.open(QIODevice::WriteOnly)) marker.close();
}

QString appRelaunchProgram() {
    const QString appImage = qEnvironmentVariable("APPIMAGE");
    if (!appImage.isEmpty() && QFileInfo(appImage).isExecutable()) return appImage;
    return QCoreApplication::applicationFilePath();
}

}  // namespace nt::server
