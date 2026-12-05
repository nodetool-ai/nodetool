#include <nodetool/app_host/app_host.h>

#include <QCoreApplication>
#include <QElapsedTimer>
#include <QFile>
#include <QHostAddress>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QTest>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <memory>
#include <optional>
#include <thread>

namespace {

using namespace nodetool::app;

std::filesystem::path toFsPath(const QString& path) {
    const QByteArray utf8 = path.toUtf8();
    return std::filesystem::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
}

bool createEmptyFile(const QString& path) {
    QFile file(path);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) { return false; }
    file.close();
    return true;
}

// Loopback HTTP server on the test thread. Answers every request with one tRPC
// JSON body and counts the request lines it saw.
class TinyHttpServer final : public QObject {
public:
    explicit TinyHttpServer(QByteArray body) : m_body(std::move(body)) {
        QObject::connect(&m_server, &QTcpServer::newConnection, this, [this] {
            while (auto* socket = m_server.nextPendingConnection()) {
                socket->setParent(this);
                QObject::connect(socket, &QTcpSocket::readyRead, socket, [this, socket] {
                    m_buffers[socket] += socket->readAll();
                    if (!m_buffers[socket].contains("\r\n\r\n")) { return; }
                    const QByteArray head = m_buffers[socket].left(m_buffers[socket].indexOf("\r\n"));
                    m_buffers.remove(socket);
                    m_requestLines.append(head);
                    socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                  QByteArray::number(m_body.size()) + "\r\nConnection: close\r\n\r\n" + m_body);
                    socket->disconnectFromHost();
                });
            }
        });
    }
    bool listen() { return m_server.listen(QHostAddress::LocalHost, 0); }
    QUrl base() const { return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(m_server.serverPort())); }
    const QList<QByteArray>& requestLines() const { return m_requestLines; }

private:
    QTcpServer m_server;
    const QByteArray m_body;
    QHash<QTcpSocket*, QByteArray> m_buffers;
    QList<QByteArray> m_requestLines;
};

}  // namespace

class AppHostTest : public QObject {
    Q_OBJECT

private slots:
    void localOpenServesAllServices() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));

        LocalOptions opts;
        opts.dataDir = toFsPath(dir.path());
        opts.userId = "user-local";
        opts.appName = "nodetool-app-host-test";
        auto opened = AppHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->isLocal());
        QVERIFY(host->holdsWriterLock());
        QVERIFY(host->datastore() != nullptr);
        QVERIFY(host->documents() != nullptr);
        QVERIFY(host->rows() != nullptr);
        QVERIFY(host->media() != nullptr);
        QVERIFY(host->settings() != nullptr);
        QVERIFY(host->secrets() != nullptr);
        QVERIFY(host->session() == nullptr);
        QCOMPARE(host->userId(), QStringLiteral("user-local"));
        QCOMPARE(localDatastoreKey(*host).size(), 16);

        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
        QVERIFY(!host->holdsWriterLock());
        QVERIFY(host->documents() == nullptr);
        // Idempotent.
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void writerLockContentionFailsFast() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));

        LocalOptions first;
        first.dataDir = toFsPath(dir.path());
        first.appName = "nodetool-app-host-primary";
        auto firstOpened = AppHost::openLocal(std::move(first));
        QVERIFY2(firstOpened.has_value(), firstOpened ? "" : firstOpened.error().message.c_str());
        auto firstHost = std::move(firstOpened).value();

        LocalOptions second;
        second.dataDir = toFsPath(dir.path());
        second.appName = "nodetool-app-host-second";
        QElapsedTimer timer;
        timer.start();
        auto secondOpened = AppHost::openLocal(std::move(second));
        QVERIFY(timer.elapsed() < 5000);
        QVERIFY(!secondOpened.has_value());
        QCOMPARE(secondOpened.error().code, nodetool::Errc::Busy);
        const QString msg = QString::fromStdString(secondOpened.error().message);
        QVERIFY2(msg.contains(QStringLiteral("Close the other NodeTool app")), qPrintable(msg));

        // readOnly opens beside the lock holder and leaves it the writer.
        LocalOptions viewer;
        viewer.dataDir = toFsPath(dir.path());
        viewer.appName = "nodetool-app-host-viewer";
        viewer.readOnly = true;
        auto viewerOpened = AppHost::openLocal(std::move(viewer));
        QVERIFY2(viewerOpened.has_value(), viewerOpened ? "" : viewerOpened.error().message.c_str());
        QVERIFY(!viewerOpened.value()->holdsWriterLock());
        QVERIFY(viewerOpened.value()->datastore() != nullptr);
        QVERIFY(firstHost->holdsWriterLock());
        QCOMPARE(viewerOpened.value()->shutdown(), nodetool::ShutdownStatus::Complete);
        QVERIFY(firstHost->holdsWriterLock());

        QCOMPARE(firstHost->shutdown(), nodetool::ShutdownStatus::Complete);
        firstHost.reset();

        LocalOptions third;
        third.dataDir = toFsPath(dir.path());
        auto thirdOpened = AppHost::openLocal(std::move(third));
        QVERIFY2(thirdOpened.has_value(), thirdOpened ? "" : thirdOpened.error().message.c_str());
        QCOMPARE(thirdOpened.value()->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void remoteOpenSharesOneSession() {
        TinyHttpServer http(QByteArrayLiteral(R"({"result":{"data":{"id":"wf-1","name":"Flow"}}})"));
        QVERIFY(http.listen());
        QTemporaryDir cacheDir;
        QVERIFY(cacheDir.isValid());

        RemoteOptions opts;
        opts.baseUrl = http.base();
        opts.token = QStringLiteral("app-host-token");
        opts.cacheRoot = cacheDir.path();
        auto opened = AppHost::openRemote(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->isRemote());
        QVERIFY(host->session() != nullptr);
        QVERIFY(host->documents() != nullptr);
        QVERIFY(host->rows() != nullptr);
        QVERIFY(host->media() != nullptr);
        QVERIFY(host->settings() != nullptr);
        QVERIFY(host->secrets() != nullptr);
        QVERIFY(host->datastore() == nullptr);
        QVERIFY(!host->holdsWriterLock());
        QCOMPARE(host->token(), QStringLiteral("app-host-token"));
        QVERIFY(hostMatchesRemoteTarget(*host, http.base(), QStringLiteral("app-host-token"), {}));
        QVERIFY(!hostMatchesRemoteTarget(*host, http.base(), QStringLiteral("other"), {}));

        // The row read runs on a worker; the loopback server answers on this thread.
        std::atomic<bool> done{false};
        std::optional<nodetool::Result<nodetool::Bytes>> result;
        auto op = host->rows()->get(nodetool::rows::Kind::Workflow, "wf-1", nodetool::Priority::Interactive);
        std::thread waiter([&] {
            result.emplace(std::move(op).wait());
            done.store(true);
        });
        QTRY_VERIFY_WITH_TIMEOUT(done.load(), 10000);
        waiter.join();
        QVERIFY2(result->has_value(), result->has_value() ? "" : result->error().message.c_str());
        QVERIFY(!http.requestLines().isEmpty());
        QVERIFY2(http.requestLines().first().contains("/trpc/workflows.get"), http.requestLines().first().constData());

        // Shutdown finishes within its deadline.
        QElapsedTimer timer;
        timer.start();
        QCOMPARE(host->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)),
                 nodetool::ShutdownStatus::Complete);
        QVERIFY(timer.elapsed() < 2500);
        QVERIFY(host->session() == nullptr);
    }

    void remoteOpenRejectsInvalidUrl() {
        RemoteOptions opts;
        auto opened = AppHost::openRemote(std::move(opts));
        QVERIFY(!opened.has_value());
        QCOMPARE(opened.error().code, nodetool::Errc::Invalid);
    }

    void borrowedSessionSurvivesHostShutdown() {
        nodetool::session::SessionOptions sessionOpts;
        sessionOpts.baseUrl = "http://127.0.0.1:9";
        sessionOpts.accountKey = "borrowed";
        auto created = nodetool::session::ServerSession::create(std::move(sessionOpts));
        QVERIFY2(created.has_value(), created ? "" : created.error().message.c_str());
        auto session = std::move(created).value();

        RemoteOptions opts;
        opts.session = session;
        opts.ownsSessionShutdown = false;
        auto opened = AppHost::openRemote(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QCOMPARE(host->session(), session);
        QVERIFY(host->media() == nullptr);  // no cacheRoot
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
        QVERIFY(host->session() == nullptr);
        QCOMPARE(session->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)),
                 nodetool::ShutdownStatus::Complete);
    }

    void retireAsyncDoesNotBlockCaller() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));
        LocalOptions opts;
        opts.dataDir = toFsPath(dir.path());
        auto opened = AppHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        std::weak_ptr<AppHost> weak = opened.value();
        retireAsync(std::move(opened).value());
        QTRY_VERIFY_WITH_TIMEOUT(weak.expired(), 5000);

        // The writer lock is free again once the retired host is gone.
        LocalOptions again;
        again.dataDir = toFsPath(dir.path());
        auto reopened = AppHost::openLocal(std::move(again));
        QVERIFY2(reopened.has_value(), reopened ? "" : reopened.error().message.c_str());
        QCOMPARE(reopened.value()->shutdown(), nodetool::ShutdownStatus::Complete);
    }
};

QTEST_GUILESS_MAIN(AppHostTest)
#include "tst_app_host.moc"
