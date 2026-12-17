#include <nodetool/app_host/app_host.h>

#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QCoreApplication>
#include <QElapsedTimer>
#include <QFile>
#include <QHostAddress>
#include <QPointer>
#include <QScopeGuard>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QTest>

#include <array>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <memory>
#include <optional>
#include <thread>
#include <variant>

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

// True while a process holds writer.lock of `dir`.
bool writerLockHeld(const std::filesystem::path& dir) {
    auto got = nodetool::datastore::WriterLock::acquire(dir, nodetool::datastore::LockRecord{"", "tst-probe", "", false});
    if (!got) { return true; }
    if (auto* lock = std::get_if<nodetool::datastore::WriterLock>(&got.value())) {
        lock->release();
        return false;
    }
    return true;
}

}  // namespace

class AppHostTest : public QObject {
    Q_OBJECT

private slots:
    void localOpenServesAllServicesInProcess() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));

        LocalOptions opts;
        opts.owner = LocalOwner::InProcess;
        opts.dataDir = toFsPath(dir.path());
        opts.userId = "user-local";
        opts.appName = "nodetool-app-host-test";
        auto opened = AppHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->isLocal());
        QVERIFY(!host->usesDaemon());
        QVERIFY(host->daemonClient() == nullptr);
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
        // In process, AppHost::supports follows the write module, and call refuses a method outside its list.
        QCOMPARE(host->supports("documents.create"), host->datastore()->hasWriteProcedure("create"));
        QVERIFY(!host->supports("documents.save"));
        QVERIFY(!host->call("documents.save", "{}").wait().has_value());
        // A body or a kind of the wrong type is a failed Op, not an exception.
        for (const char* input : {R"({"kind":"timeline","body":null})", R"({"kind":"timeline","body":[1]})", R"({"kind":7,"body":{}})"}) {
            auto bad = host->call("documents.create", input).wait();
            QVERIFY(!bad.has_value());
            QCOMPARE(bad.error().code, nodetool::Errc::Invalid);
        }

        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
        QVERIFY(!host->holdsWriterLock());
        QVERIFY(host->documents() == nullptr);
        // Idempotent.
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void writerLockContentionFailsFastInProcess() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));

        LocalOptions first;
        first.owner = LocalOwner::InProcess;
        first.dataDir = toFsPath(dir.path());
        first.appName = "nodetool-app-host-primary";
        auto firstOpened = AppHost::openLocal(std::move(first));
        QVERIFY2(firstOpened.has_value(), firstOpened ? "" : firstOpened.error().message.c_str());
        auto firstHost = std::move(firstOpened).value();

        LocalOptions second;
        second.owner = LocalOwner::InProcess;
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
        viewer.owner = LocalOwner::InProcess;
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
        third.owner = LocalOwner::InProcess;
        third.dataDir = toFsPath(dir.path());
        auto thirdOpened = AppHost::openLocal(std::move(third));
        QVERIFY2(thirdOpened.has_value(), thirdOpened ? "" : thirdOpened.error().message.c_str());
        QCOMPARE(thirdOpened.value()->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void autoOwnerFollowsEnvironment() {
        qunsetenv("NODETOOL_DAEMON");
        QCOMPARE(resolveLocalOwner(LocalOwner::Auto), LocalOwner::Daemon);
        qputenv("NODETOOL_DAEMON", "0");
        QCOMPARE(resolveLocalOwner(LocalOwner::Auto), LocalOwner::InProcess);
        qputenv("NODETOOL_DAEMON", "1");
        QCOMPARE(resolveLocalOwner(LocalOwner::Auto), LocalOwner::Daemon);
        QCOMPARE(resolveLocalOwner(LocalOwner::InProcess), LocalOwner::InProcess);
        qunsetenv("NODETOOL_DAEMON");
        QCOMPARE(resolveLocalOwner(LocalOwner::Daemon), LocalOwner::Daemon);
    }

#if defined(NODETOOL_APP_HOST_DAEMON)
    // Daemon mode (daemon.md section 12, row tst_app_host). The daemon is the
    // executable beside this test, started on demand in a fresh folder, which
    // it migrates. NODETOOL_DAEMON=1 selects it, as in an app.
    // A daemon asset row names its file by `workspace_path` in a project folder
    // the media roots do not hold. The media store finds it through the
    // daemon's assets.localPath, as a generated take on a local timeline.
    void localMediaFindsProjectFolderFileDaemon() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        qunsetenv("NODETOOL_DAEMON_PATH");
        qputenv("NODETOOL_DAEMON", "1");
        const auto envGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON"); });
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        const auto keyStoreGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE"); });
        LocalOptions opts;
        opts.dataDir = std::filesystem::canonical(toFsPath(dir.path()));
        opts.userId = "user-local";
        opts.appName = "nodetool-app-host-test";
        auto opened = AppHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->usesDaemon());

        QTemporaryDir projects;
        QVERIFY(projects.isValid());
        const nlohmann::json createInput = {{"name", "Media project"}, {"location", toFsPath(projects.path()).string()}};
        auto created = host->call("projects.create", createInput.dump()).wait();
        QVERIFY2(created.has_value(), created ? "" : created.error().message.c_str());
        const auto createdView = created.value().view();
        const auto project = nlohmann::json::parse(
            std::string_view(reinterpret_cast<const char*>(createdView.data()), createdView.size()), nullptr, false);
        const std::string projectId = project.value("id", std::string());
        QVERIFY(!projectId.empty());

        const auto daemon = host->daemonClient();
        auto staged = daemon->call("assets.stage", {{"name", "take.mp4"}, {"contentType", "video/mp4"}, {"projectId", projectId}}).wait();
        QVERIFY2(staged.has_value(), staged ? "" : staged.error().message.c_str());
        const auto& stage = staged.value().result;
        const std::string handle = stage.value("handle", std::string());
        const std::string assetId = stage.value("assetId", std::string());
        QVERIFY(!handle.empty() && !assetId.empty());
        const QByteArray bytes(4096, 'v');
        {
            QFile file(QString::fromStdString(stage.value("path", std::string())));
            QVERIFY(file.open(QIODevice::WriteOnly));
            QCOMPARE(file.write(bytes), bytes.size());
        }
        auto imported = daemon->call("assets.import", {{"handle", handle}}).wait();
        QVERIFY2(imported.has_value(), imported ? "" : imported.error().message.c_str());

        const nodetool::MediaRef ref{nodetool::MediaRef::Kind::Asset, assetId};
        const std::array<nodetool::MediaRef, 1> refs{ref};
        auto resolved = host->media()->resolve(refs, nodetool::Priority::Interactive).wait();
        QVERIFY2(resolved.has_value(), resolved ? "" : resolved.error().message.c_str());
        auto lease = host->media()->acquire(ref, {nodetool::MediaUse::Export, nodetool::Priority::Interactive}).wait();
        QVERIFY2(lease.has_value(), lease ? "" : lease.error().message.c_str());
        QCOMPARE(lease.value().size(), static_cast<std::uint64_t>(bytes.size()));
        QVERIFY(lease.value().variant() == nodetool::MediaVariant::Original);
    }

    void localOpenServesAllServicesDaemon() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        qunsetenv("NODETOOL_DAEMON_PATH");
        qunsetenv("NODETOOL_DAEMON");
        const auto envGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON"); });
        const std::filesystem::path dataDir = std::filesystem::canonical(toFsPath(dir.path()));

        LocalOptions opts;
        opts.dataDir = dataDir;
        opts.userId = "user-local";
        opts.appName = "nodetool-app-host-test";
        // The daemon of this test gets a master key store with no answer, so no case reads the keychain.
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        const auto keyStoreGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE"); });
        // An app store with a value: daemon mode must not read it (daemon.md Q24).
        auto appItems = nodetool::secrets::memoryItems();
        QVERIFY(appItems->write("APP_STORE_ONLY", "app-value"));
        opts.secretItems = appItems;
        opts.knownSecretNames = {"APP_STORE_ONLY"};
        auto opened = AppHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->isLocal());
        QVERIFY(host->usesDaemon());
        // The secrets are the daemon's rows: the known name is listed, and the app's value is not there.
        auto secretNames = host->secrets()->list().wait();
        QVERIFY2(secretNames.has_value(), secretNames ? "" : secretNames.error().message.c_str());
        QCOMPARE(secretNames.value().size(), std::size_t{1});
        QCOMPARE(secretNames.value().front().name, std::string("APP_STORE_ONLY"));
        QVERIFY(!secretNames.value().front().configured);
        QVERIFY(!host->secrets()->source()->read("APP_STORE_ONLY").has_value());
        QVERIFY(!host->holdsWriterLock());
        QVERIFY(writerLockHeld(dataDir));
        QVERIFY(host->datastore() == nullptr);
        QVERIFY(host->daemonClient() != nullptr);
        QVERIFY(host->documents() != nullptr);
        QCOMPARE(host->documents()->backend(), std::string_view("daemon"));
        QVERIFY(host->rows() != nullptr);
        QVERIFY(host->media() != nullptr);
        QVERIFY(host->settings() != nullptr);
        QVERIFY(host->secrets() != nullptr);
        QVERIFY(host->session() == nullptr);
        QCOMPARE(host->userId(), QStringLiteral("user-local"));
        QCOMPARE(host->databasePath(), dataDir / "nodetool.sqlite3");
        QCOMPARE(localDatastoreKey(*host).size(), 16);
        // A settings read crosses the wire and comes back.
        auto listed = host->settings()->list().wait();
        QVERIFY2(listed.has_value(), listed ? "" : listed.error().message.c_str());
        // AppHost::call routes a gap operation to the wire (daemon.md, step S5).
        QVERIFY(host->supports("projects.create"));
        QVERIFY(host->supports("assets.updateMetadata"));
        QVERIFY(!host->supports("documents.save"));
        QTemporaryDir projects;
        QVERIFY(projects.isValid());
        const nlohmann::json createInput = {{"name", "Call project"}, {"location", toFsPath(projects.path()).string()}};
        auto created = host->call("projects.create", createInput.dump()).wait();
        QVERIFY2(created.has_value(), created ? "" : created.error().message.c_str());
        const auto createdView = created.value().view();
        const auto project = nlohmann::json::parse(
            std::string_view(reinterpret_cast<const char*>(createdView.data()), createdView.size()), nullptr, false);
        QCOMPARE(project.value("name", std::string()), std::string("Call project"));
        auto refused = host->call("documents.save", "{}").wait();
        QVERIFY(!refused.has_value());
        QCOMPARE(refused.error().code, nodetool::Errc::Invalid);
        auto missing = host->call("assets.updateMetadata",
                                  R"({"id":"00000000000000000000000000000000","expectedMetadata":null,"metadata":{}})").wait();
        QVERIFY(!missing.has_value());
        QCOMPARE(missing.error().code, nodetool::Errc::NotFound);

        // The second open succeeds, and both hosts reach one daemon instance.
        LocalOptions second;
        second.dataDir = dataDir;
        second.appName = "nodetool-app-host-second";
        QElapsedTimer timer;
        timer.start();
        auto secondOpened = AppHost::openLocal(std::move(second));
        QVERIFY2(secondOpened.has_value(), secondOpened ? "" : secondOpened.error().message.c_str());
        QVERIFY(timer.elapsed() < 5000);
        auto secondHost = std::move(secondOpened).value();
        QVERIFY(!secondHost->holdsWriterLock());
        const std::string firstDaemon = host->daemonClient()->welcome().daemon.instanceId;
        QVERIFY(!firstDaemon.empty());
        QCOMPARE(secondHost->daemonClient()->welcome().daemon.instanceId, firstDaemon);
        QCOMPARE(host->daemonClient()->stats().launches + secondHost->daemonClient()->stats().launches,
                 std::uint64_t{1});
        QVERIFY(host->daemonClient()->instanceId() != secondHost->daemonClient()->instanceId());

        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
        QVERIFY(host->documents() == nullptr);
        QVERIFY(host->daemonClient() == nullptr);
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
        // The second host is a lease: the daemon stays.
        QVERIFY(writerLockHeld(dataDir));
        QCOMPARE(secondHost->shutdown(), nodetool::ShutdownStatus::Complete);

        // The lock is free after the idle exit (30 s with no connection, 6.3).
        QElapsedTimer idle;
        idle.start();
        while (writerLockHeld(dataDir) && idle.elapsed() < 90000) { QTest::qWait(250); }
        QVERIFY2(!writerLockHeld(dataDir), "the daemon kept writer.lock after its idle time");
        QVERIFY2(idle.elapsed() > 20000, "the daemon left before its idle time");
    }
#endif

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
        if (!result.has_value()) {
            QFAIL("the row read did not finish");
        }
        const auto& fetched = *result;
        QVERIFY2(fetched.has_value(), fetched.has_value() ? "" : fetched.error().message.c_str());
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
        opts.owner = LocalOwner::InProcess;
        opts.dataDir = toFsPath(dir.path());
        auto opened = AppHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        std::weak_ptr<AppHost> weak = opened.value();
        retireAsync(std::move(opened).value());
        QTRY_VERIFY_WITH_TIMEOUT(weak.expired(), 5000);

        // The writer lock is free again once the retired host is gone.
        LocalOptions again;
        again.owner = LocalOwner::InProcess;
        again.dataDir = toFsPath(dir.path());
        auto reopened = AppHost::openLocal(std::move(again));
        QVERIFY2(reopened.has_value(), reopened ? "" : reopened.error().message.c_str());
        QCOMPARE(reopened.value()->shutdown(), nodetool::ShutdownStatus::Complete);
    }
};

QTEST_GUILESS_MAIN(AppHostTest)
#include "tst_app_host.moc"
