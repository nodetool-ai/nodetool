#include "server/BundledServer.h"

#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFileInfo>
#include <QProcess>
#include <QStandardPaths>
#include <QTimer>

#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

namespace nodetool::node_editor {
namespace {

constexpr int kStartTimeoutMs = 90000;
constexpr int kStopTimeoutMs = 5000;

QString backendDir() {
    const QString env = qEnvironmentVariable("NT_BUNDLED_BACKEND_DIR");
    if (!env.isEmpty()) return env;
    return QDir(QCoreApplication::applicationDirPath()).filePath(QStringLiteral("../Resources/backend"));
}

// A loopback port the OS reports free. Zero when none could be bound.
int freePort() {
#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return 0;
    const SOCKET fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (fd == INVALID_SOCKET) { WSACleanup(); return 0; }
#else
    const int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return 0;
#endif
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = 0;
    socklen_t length = sizeof(address);
    int port = 0;
    if (bind(fd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) == 0 &&  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        getsockname(fd, reinterpret_cast<sockaddr*>(&address), &length) == 0) {  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        port = ntohs(address.sin_port);
    }
#ifdef _WIN32
    closesocket(fd);
    WSACleanup();
#else
    close(fd);
#endif
    return port;
}

// GET /health on the server's origin only. Blocks until the reply or the timeout.
bool healthy(net::Client& client, const QUrl& url, int timeoutMs = 2000) {
    const QUrl health = url.resolved(QUrl(QStringLiteral("/health")));
    net::OriginRule rule;
    rule.origins = {health.adjusted(QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment).toString(QUrl::StripTrailingSlash).toStdString()};
    net::Request request;
    request.url = health.toString().toStdString();
    request.timeout = std::chrono::milliseconds(timeoutMs);
    request.connectTimeout = std::chrono::milliseconds(timeoutMs);
    request.egress = net::EgressPolicy::allowlist({std::move(rule)});
    auto reply = std::move(client.send(std::move(request))).wait();
    return reply && reply.value().head.status == 200;
}

void stopOnQuit(QProcess* server) {
    QObject::connect(QCoreApplication::instance(), &QCoreApplication::aboutToQuit, server, [server] {
        if (server->state() == QProcess::NotRunning) return;
        server->terminate();
        if (!server->waitForFinished(kStopTimeoutMs)) {
            server->kill();
            server->waitForFinished(kStopTimeoutMs);
        }
    });
}

}  // namespace

bool serverAnswers(const QUrl& url, int timeoutMs) {
    net::Client client;
    return healthy(client, url, timeoutMs);
}

QUrl startBundledServer(QString* error) {
    if (!qEnvironmentVariableIsEmpty("NODETOOL_SERVER_URL")) return {};
    const QDir backend(backendDir());
    const QString entry = backend.filePath(QStringLiteral("server.mjs"));
    const QString node = backend.filePath(QStringLiteral("runtime/node"));
    if (!QFileInfo::exists(entry) || !QFileInfo(node).isExecutable()) return {};

    const int port = freePort();
    if (port == 0) {
        *error = QStringLiteral("no free loopback port for the bundled server");
        return {};
    }
    const QString dataDir = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
    QDir().mkpath(dataDir);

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

    // Parented to the application, which owns it until the app quits.
    auto* server = new QProcess(QCoreApplication::instance());
    server->setProcessEnvironment(env);
    server->setWorkingDirectory(backend.absolutePath());
    server->setProcessChannelMode(QProcess::MergedChannels);
    server->setStandardOutputFile(QDir(dataDir).filePath(QStringLiteral("server.log")), QIODevice::Append);
    server->start(node, {entry});
    if (!server->waitForStarted()) {
        *error = QStringLiteral("the bundled server did not start: %1").arg(server->errorString());
        server->deleteLater();
        return {};
    }
    stopOnQuit(server);

    const QUrl url(QStringLiteral("http://127.0.0.1:%1").arg(port));
    net::Client client;
    QElapsedTimer elapsed;
    elapsed.start();
    while (elapsed.elapsed() < kStartTimeoutMs) {
        if (server->state() == QProcess::NotRunning) {
            *error = QStringLiteral("the bundled server exited with code %1, see %2/server.log")
                         .arg(server->exitCode())
                         .arg(dataDir);
            return {};
        }
        if (healthy(client, url)) return url;
        QEventLoop pause;
        QTimer::singleShot(250, &pause, &QEventLoop::quit);
        pause.exec();
    }
    *error = QStringLiteral("the bundled server did not answer /health in %1 s, see %2/server.log")
                 .arg(kStartTimeoutMs / 1000)
                 .arg(dataDir);
    return {};
}

}  // namespace nodetool::node_editor
