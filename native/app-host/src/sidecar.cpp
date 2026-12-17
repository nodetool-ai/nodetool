#include <nodetool/app_host/sidecar.h>

#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
#include <QFileInfo>
#include <QHostAddress>
#include <QMetaObject>
#include <QPointer>
#include <QRandomGenerator>
#include <QStandardPaths>
#include <QTcpServer>
#include <QTimer>

#include <array>
#include <chrono>
#include <utility>
#include <vector>

namespace nodetool::app {
namespace backend {

QString folder() {
    const QString env = qEnvironmentVariable("NT_BUNDLED_BACKEND_DIR");
    if (!env.isEmpty()) return env;
    const QDir appDir(QCoreApplication::applicationDirPath());
#if defined(Q_OS_MACOS)
    return appDir.filePath(QStringLiteral("../Resources/backend"));
#elif defined(Q_OS_WIN)
    return appDir.filePath(QStringLiteral("backend"));
#else
    // The AppImage holds the app in usr/bin.
    return appDir.filePath(QStringLiteral("../share/%1/backend").arg(QCoreApplication::applicationName()));
#endif
}

QString nodeBinary() {
#if defined(Q_OS_WIN)
    return QStringLiteral("runtime/node.exe");
#else
    return QStringLiteral("runtime/node");
#endif
}

QString appDataDir() {
    const QString dataDir = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
    QDir().mkpath(dataDir);
    return dataDir;
}

int freeLoopbackPort() {
    QTcpServer probe;
    if (!probe.listen(QHostAddress::LocalHost, 0)) return 0;
    return probe.serverPort();
}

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

}  // namespace backend

namespace {

constexpr int kStopTimeoutMs = 5000;
constexpr int kStartTimeoutMs = 30000;
constexpr int kHealthPollMs = 250;
constexpr QLatin1StringView kHostName("nt-sidecar-host");

struct DeleteLater {
    void operator()(QObject* object) const noexcept {
        if (object) object->deleteLater();
    }
};

// Thread-safe post onto the Qt thread that made it. The anchor goes with deleteLater().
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

// The LGPL ffmpeg helper the app ships for the provider sidecar: NODETOOL_FFMPEG_PATH,
// then beside the executable, then ../Helpers of a macOS bundle, then the local LGPL
// FFmpeg build output in a development checkout. Empty falls back to PATH in the sidecar.
QString shippedFfmpeg() {
    const QString configured = qEnvironmentVariable("NODETOOL_FFMPEG_PATH");
    if (!configured.isEmpty()) return configured;
    const QDir appDir(QCoreApplication::applicationDirPath());
    const QString name = executableName(QStringLiteral("ffmpeg"));
    for (const QString& candidate : {
             appDir.filePath(name),
             appDir.filePath(QStringLiteral("../Helpers/") + name),
             appDir.filePath(QStringLiteral("../build-ffmpeg-lgpl/install/bin/") + name),
         }) {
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
    const QDir folder(backend::folder());
    const QString developmentScript = qEnvironmentVariable("NT_SIDECAR_SCRIPT");
    SidecarProgram program;
    program.script = developmentScript.isEmpty() ? folder.filePath(QStringLiteral("sidecar.mjs")) : developmentScript;
    bool devFallback = !developmentScript.isEmpty();
    if (!QFileInfo(program.script).isFile() && developmentScript.isEmpty()) {
        // In a repository dev build launched directly (without run.mjs), walk up
        // from the executable directory to find packages/sidecar/dist/sidecar.mjs.
        QDir probe(QCoreApplication::applicationDirPath());
        for (int depth = 0; depth < 7; ++depth) {
            const QString candidate = probe.filePath(QStringLiteral("packages/sidecar/dist/sidecar.mjs"));
            if (QFileInfo(candidate).isFile()) {
                program.script = candidate;
                devFallback = true;
                break;
            }
            if (!probe.cdUp()) { break; }
        }
    }
    program.node = qEnvironmentVariable("NODETOOL_NODE");
    if (program.node.isEmpty() && QFileInfo(folder.filePath(backend::nodeBinary())).isExecutable()) {
        program.node = folder.filePath(backend::nodeBinary());
    }
    if (program.node.isEmpty() && devFallback) {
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
// of a start or of a check. Owned by its QCoreApplication parent, found by its
// object name. The QProcess, the poll timer, the network client and the health
// task are members, so no callback of a start outlives the host. The token
// lives here and in the sidecar's environment only.
class SidecarHost final : public QObject {
public:
    explicit SidecarHost(QObject* parent)
        : QObject(parent), m_receiver(std::make_shared<HealthReceiver>()), m_network(backend::healthClient()) {
        setObjectName(kHostName);
        m_poll.setSingleShot(true);
        m_poll.setInterval(kHealthPollMs);
        connect(&m_poll, &QTimer::timeout, this, &SidecarHost::pollHealth);
        connect(&m_process, &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) {
            m_ready = false;
            if (!m_starting) return;
            if (m_checking) {
                // The sidecar whose port was closed has ended: its waiters get a new one.
                replace();
                return;
            }
            settle(status == QProcess::CrashExit
                       ? QStringLiteral("The provider sidecar stopped. See %1.").arg(sidecarLogPath())
                       : QStringLiteral("The provider sidecar exited with code %1. See %2.").arg(code).arg(sidecarLogPath()));
        });
        // The sidecar gets SIGTERM at quit.
        connect(QCoreApplication::instance(), &QCoreApplication::aboutToQuit, this, &SidecarHost::shutdown);
    }
    ~SidecarHost() override {
        m_health = {};
        disconnect(&m_process, nullptr, this, nullptr);
        stopProcess();
    }
    SidecarHost(const SidecarHost&) = delete;
    SidecarHost& operator=(const SidecarHost&) = delete;

    bool running() const { return m_process.state() != QProcess::NotRunning; }

    std::optional<SidecarEndpoint> readyEndpoint(const QString& dataDir) const {
        if (dataDir != m_dataDir || !m_ready || m_process.state() != QProcess::Running) return std::nullopt;
        return m_endpoint;
    }

    // `unreachableToken`: a call could not connect to the endpoint of this token.
    void request(const QString& dataDir, QObject* context, SidecarDone done, const QString& unreachableToken = {}) {
        const bool sameFolder = dataDir == m_dataDir;
        const bool serving = sameFolder && m_ready && m_process.state() == QProcess::Running;
        if (serving && !unreachableToken.isEmpty() && unreachableToken == m_endpoint.token) {
            m_waiters.push_back({QPointer<QObject>(context), std::move(done)});
            check();
            return;
        }
        if (serving) {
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

    void stopProcess() {
        if (m_process.state() == QProcess::NotRunning) return;
#if defined(Q_OS_WIN)
        // terminate() posts WM_CLOSE, which a console process without a window never receives.
        m_process.kill();
#else
        m_process.terminate();
#endif
        if (!m_process.waitForFinished(kStopTimeoutMs)) {
            m_process.kill();
            m_process.waitForFinished(kStopTimeoutMs);
        }
    }

    // Ends the start with `error` from the event loop, so a caller of
    // requestSidecar() never gets its answer before the call returns.
    void failLater(const QString& error) {
        QTimer::singleShot(0, this, [self = QPointer<SidecarHost>(this), start = m_start, error] {
            if (self && self->m_start == start && self->m_starting) self->settle(error);
        });
    }

    // A call could not connect to the running sidecar, which may have closed
    // its port before its exit. One GET /health decides: 200 keeps it, and
    // any other answer replaces it.
    void check() {
        m_ready = false;
        m_starting = true;
        m_checking = true;
        ++m_start;
        m_elapsed.start();
        pollHealth();
    }

    // Stops the sidecar that failed its check and starts a new one for the
    // same waiters.
    void replace() {
        m_checking = false;
        // Not starting while it stops, so `finished` does not end the waiters' start.
        m_starting = false;
        stopProcess();
        start();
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
        const int port = backend::freeLoopbackPort();
        if (port == 0) {
            failLater(QStringLiteral("No free loopback port for the provider sidecar."));
            return;
        }
        const QString appData = backend::appDataDir();
        const QString token = sidecarToken();
        QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
        env.insert(QStringLiteral("PORT"), QString::number(port));
        env.insert(QStringLiteral("NODETOOL_SIDECAR_TOKEN"), token);
        env.insert(QStringLiteral("NODETOOL_DAEMON_PATH"), daemon);
        if (const QString ffmpeg = shippedFfmpeg(); !ffmpeg.isEmpty()) {
            env.insert(QStringLiteral("NODETOOL_FFMPEG_PATH"), ffmpeg);
        }
        env.insert(QStringLiteral("NODE_COMPILE_CACHE"), QDir(appData).filePath(QStringLiteral("sidecar-compile-cache")));
        QString error;
        // launch() leaves stdin a pipe whose write end m_process holds. When this
        // process ends, the pipe closes and the sidecar exits on the end of stdin.
        const QStringList arguments = {program.script, QStringLiteral("--data-dir"), m_dataDir,
                                       QStringLiteral("--exit-on-stdin-close")};
        if (!backend::launch(m_process, program.node, arguments, env, QFileInfo(program.script).absolutePath(),
                             sidecarLogPath(), QStringLiteral("The provider sidecar"), &error)) {
            failLater(error);
            return;
        }
        m_endpoint = {QUrl(QStringLiteral("http://127.0.0.1:%1").arg(port)), token};
        m_elapsed.start();
        pollHealth();
    }

    void pollHealth() {
        if (!m_starting) return;
        if (m_elapsed.elapsed() > kStartTimeoutMs) {
            settle(QStringLiteral("The provider sidecar did not answer /health in %1 s. See %2.")
                       .arg(kStartTimeoutMs / 1000)
                       .arg(sidecarLogPath()));
            return;
        }
        const QPointer<SidecarHost> self(this);
        const quint64 start = m_start;
        m_health = m_network->send(backend::healthRequest(m_endpoint.url))
                       .then(m_receiver, [self, start](nodetool::Result<nodetool::net::Response> reply) {
                           if (!self || self->m_start != start || !self->m_starting) return;
                           if (reply.has_value() && reply.value().head.status == 200) {
                               self->m_ready = true;
                               self->settle({});
                               return;
                           }
                           if (self->m_checking) {
                               self->replace();
                               return;
                           }
                           self->m_poll.start();
                       });
    }

    // Ends the start: calls every waiter with the endpoint, or with `error`
    // after the process stopped. A waiter may request again.
    void settle(const QString& error) {
        m_starting = false;
        m_checking = false;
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
    // A start, or a check of the running sidecar, waits for /health.
    bool m_starting = false;
    // The wait is a check (check()), not the start of a new process.
    bool m_checking = false;
    quint64 m_start = 0;
    QProcess m_process;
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
    if (auto* found = app->findChild<QObject*>(kHostName, Qt::FindDirectChildrenOnly)) {
        return static_cast<SidecarHost*>(found);
    }
    if (!create) return nullptr;
    return new SidecarHost(app);  // NOLINT(cppcoreguidelines-owning-memory): parented to the QCoreApplication
}

}  // namespace

void requestSidecar(const QString& dataDir, QObject* context, SidecarDone done) {
    SidecarHost* host = sidecarHost(true);
    if (!host) {
        done({}, QStringLiteral("The provider sidecar needs a running application."));
        return;
    }
    host->request(dataDir, context, std::move(done));
}

void requestSidecarAfterFailure(const QString& dataDir, const QString& unreachableToken, QObject* context, SidecarDone done) {
    SidecarHost* host = sidecarHost(true);
    if (!host) {
        done({}, QStringLiteral("The provider sidecar needs a running application."));
        return;
    }
    host->request(dataDir, context, std::move(done), unreachableToken);
}

std::optional<SidecarEndpoint> readySidecar(const QString& dataDir) {
    const SidecarHost* host = sidecarHost(false);
    return host ? host->readyEndpoint(dataDir) : std::nullopt;
}

void stopSidecar() {
    if (SidecarHost* host = sidecarHost(false)) host->shutdown();
}

bool sidecarRunning() {
    const SidecarHost* host = sidecarHost(false);
    return host && host->running();
}

QString sidecarLogPath() { return QDir(backend::appDataDir()).filePath(QStringLiteral("sidecar.log")); }

}  // namespace nodetool::app
