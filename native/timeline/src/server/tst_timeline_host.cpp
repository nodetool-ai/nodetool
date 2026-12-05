#include "app/startup/LocalDatastoreStartup.h"
#include "server/AutosaveController.h"
#include "server/BundledServer.h"
#include "server/TimelineHost.h"
#include "server/TimelineHostContext.h"
#include "server/TimelineMediaHost.h"
#include "server/sync/ResourceChangeClient.h"
#include "TestHttpServer.h"

#include <QCoreApplication>
#include <QDir>
#include <QEventLoop>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlEngine>
#include <QScopeGuard>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QTest>
#include <QUndoStack>
#include <QWebSocket>
#include <QWebSocketServer>

#include <array>
#include <atomic>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace {

using namespace nt::server;

std::filesystem::path toFsPath(const QString& path) {
    const QByteArray utf8 = path.toUtf8();
    return std::filesystem::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
}

bool createEmptyDatabaseFile(const QString& dbPath) {
    QFile file(dbPath);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) { return false; }
    // Minimal placeholder file so Datastore::open sees an existing regular file.
    file.close();
    return true;
}

class SyncReceiver final : public nodetool::Receiver {
public:
    void post(std::function<void()> fn) override {
        QMetaObject::invokeMethod(qApp, std::move(fn), Qt::QueuedConnection);
    }
};

class BumpCommand final : public QUndoCommand {
public:
    explicit BumpCommand(int* value) : m_value(value) {}
    void redo() override { ++*m_value; }
    void undo() override { --*m_value; }

private:
    int* m_value;
};

QJsonObject sampleTimelineDoc(int startMs) {
    return QJsonObject{
        {QStringLiteral("id"), QStringLiteral("seq-host")},
        {QStringLiteral("projectId"), QStringLiteral("proj-1")},
        {QStringLiteral("name"), QStringLiteral("Host Test")},
        {QStringLiteral("fps"), 30},
        {QStringLiteral("width"), 1920},
        {QStringLiteral("height"), 1080},
        {QStringLiteral("updatedAt"), QStringLiteral("2026-10-01T00:00:00.000Z")},
        {QStringLiteral("tracks"), QJsonArray{}},
        {QStringLiteral("clips"),
         QJsonArray{QJsonObject{{QStringLiteral("id"), QStringLiteral("c1")},
                                {QStringLiteral("startMs"), startMs}}}},
    };
}

}  // namespace

class TimelineHostTest : public QObject {
    Q_OBJECT

private slots:
    void cleanup() {
        clearActiveTimelineHost();
        qunsetenv("NODETOOL_LOCAL_DATASTORE");
        qunsetenv("NODETOOL_DATA_DIR");
        qunsetenv("NODETOOL_WRITE_MODULE_DIR");
        qunsetenv("NODETOOL_READ_MODULE_DIR");
    }

    void localDatastoreOpenAndMediaLease() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString dbPath = dir.filePath(QStringLiteral("nodetool.sqlite3"));
        QVERIFY(createEmptyDatabaseFile(dbPath));

        const QString samplePath = dir.filePath(QStringLiteral("clip.bin"));
        {
            QFile sample(samplePath);
            QVERIFY(sample.open(QIODevice::WriteOnly));
            QCOMPARE(sample.write("nodetool-local-media"), 20);
        }

        LocalHostOptions opts;
        opts.dataDir = toFsPath(dir.path());
        opts.userId = "user-local";
        opts.appName = "nodetool-timeline-test";
        auto opened = TimelineHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());

        auto host = std::move(opened).value();
        QVERIFY(host->isLocal());
        QVERIFY(!host->isRemote());
        QVERIFY(host->holdsWriterLock());
        QVERIFY(host->datastore() != nullptr);
        QVERIFY(host->documents() != nullptr);
        QVERIFY(host->rows() != nullptr);
        QVERIFY(host->media() != nullptr);
        QVERIFY(host->settings() != nullptr);
        QVERIFY(host->secrets() != nullptr);
        QVERIFY(host->session() == nullptr);
        QVERIFY(host->createChangeClient(QStringLiteral("seq")) == nullptr);
        QCOMPARE(host->userId(), QStringLiteral("user-local"));

        // Verify local MediaStore serves files under dataDir without any HTTP server.
        auto receiver = std::make_shared<SyncReceiver>();
        auto leaseOut = std::make_shared<std::optional<nodetool::Result<nodetool::MediaLease>>>();
        QEventLoop loop;
        QPointer<QEventLoop> waiting(&loop);
        auto task = host->media()
                        ->acquire({nodetool::MediaRef::Kind::File, samplePath.toStdString()},
                                  {nodetool::MediaUse::Picture, nodetool::Priority::Interactive})
                        .then(receiver, [leaseOut, waiting](nodetool::Result<nodetool::MediaLease> r) {
                            leaseOut->emplace(std::move(r));
                            if (waiting) { waiting->quit(); }
                        });
        if (!leaseOut->has_value()) { loop.exec(); }
        if (!leaseOut->has_value()) { QFAIL("MediaStore acquire did not complete"); }
        const auto& leaseResult = leaseOut->value();
        QVERIFY2(leaseResult.has_value(), leaseResult ? "" : leaseResult.error().message.c_str());
        const auto& lease = leaseResult.value();
        QCOMPARE(lease.size(), std::uint64_t{20});
        auto reader = lease.openReader();
        QVERIFY(reader != nullptr);
        std::array<std::byte, 20> buf{};
        const auto readRes = reader->read(0, buf);
        QVERIFY(readRes.has_value());
        QCOMPARE(readRes.value(), std::size_t{20});
        QCOMPARE(QByteArray(reinterpret_cast<const char*>(buf.data()), 20), QByteArray("nodetool-local-media"));

        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
        QVERIFY(!host->holdsWriterLock());
    }

    void localDatastoreFailFastWriterLockContention() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString dbPath = dir.filePath(QStringLiteral("nodetool.sqlite3"));
        QVERIFY(createEmptyDatabaseFile(dbPath));

        LocalHostOptions firstOpts;
        firstOpts.dataDir = toFsPath(dir.path());
        firstOpts.appName = "nodetool-timeline-primary";
        auto firstOpened = TimelineHost::openLocal(std::move(firstOpts));
        QVERIFY2(firstOpened.has_value(), firstOpened ? "" : firstOpened.error().message.c_str());
        auto firstHost = std::move(firstOpened).value();
        QVERIFY(firstHost->holdsWriterLock());

        // Second TimelineHost::openLocal on the same folder must fail fast with Errc::Busy
        // and a clear user-facing error telling the user to close the other NodeTool app.
        LocalHostOptions secondOpts;
        secondOpts.dataDir = toFsPath(dir.path());
        secondOpts.appName = "nodetool-timeline-second";
        auto secondOpened = TimelineHost::openLocal(std::move(secondOpts));
        QVERIFY(!secondOpened.has_value());
        QCOMPARE(secondOpened.error().code, nodetool::Errc::Busy);
        const QString msg = QString::fromStdString(secondOpened.error().message);
        QVERIFY2(msg.contains(QStringLiteral("Another NodeTool app")), qPrintable(msg));
        QVERIFY2(msg.contains(QStringLiteral("Close the other NodeTool app")), qPrintable(msg));

        // Startup helper also surfaces writerLocked == true and the same clear error.
        nt::app::LocalDatastoreConfig cfg;
        cfg.enabled = true;
        cfg.dataDir = dir.path();
        const auto startupFail = nt::app::openLocalDatastoreHost(cfg);
        QVERIFY(!startupFail.host);
        QVERIFY(startupFail.writerLocked);
        QVERIFY2(startupFail.error.contains(QStringLiteral("Close the other NodeTool app")),
                 qPrintable(startupFail.error));

        // Releasing the first host releases writer.lock so a new open succeeds.
        QCOMPARE(firstHost->shutdown(), nodetool::ShutdownStatus::Complete);
        firstHost.reset();

        const auto startupOk = nt::app::openLocalDatastoreHost(cfg);
        QVERIFY2(startupOk.host != nullptr, qPrintable(startupOk.error));
        QVERIFY(!startupOk.writerLocked);
        QVERIFY(startupOk.host->holdsWriterLock());
        QCOMPARE(startupOk.host->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void localDatastoreArgsAndNoBundledServerSpawn() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString dbPath = dir.filePath(QStringLiteral("nodetool.sqlite3"));
        QVERIFY(createEmptyDatabaseFile(dbPath));

        std::vector<std::string> storage = {
            "nodetool-timeline", "--local-datastore", "--data-dir", dir.path().toStdString(), "fixture.json"};
        std::vector<char*> argv;
        argv.reserve(storage.size() + 1);
        for (auto& s : storage) { argv.push_back(s.data()); }
        argv.push_back(nullptr);
        int argc = static_cast<int>(storage.size());

        nt::app::LocalDatastoreConfig cfg;
        QCOMPARE(nt::app::takeLocalDatastoreArgs(argc, argv.data(), cfg), 0);
        QVERIFY(cfg.enabled);
        QCOMPARE(cfg.dataDir, dir.path());
        QCOMPARE(argc, 2);
        QCOMPARE(QString::fromLocal8Bit(argv[1]), QStringLiteral("fixture.json"));

        // With an active local host installed, startBundledServer must NOT spawn Node.js.
        const auto opened = nt::app::openLocalDatastoreHost(cfg);
        QVERIFY2(opened.host != nullptr, qPrintable(opened.error));
        setActiveTimelineHost(opened.host);
        QString serverError;
        QVERIFY(startBundledServer(&serverError).isEmpty());
        QVERIFY(serverError.isEmpty());

        // AutosaveController wired to the local host uses local watch (no WebSocket).
        QUndoStack undo;
        int startMs = 0;
        SaveTarget localTarget;
        localTarget.timelineId = QStringLiteral("seq-host");
        localTarget.backupDir = dir.path();
        localTarget.host = opened.host;
        AutosaveController autosave(AssetCacheRoot(dir.path()), localTarget, &undo,
                                    [&] { return rootFromJson(sampleTimelineDoc(startMs)); },
                                    QStringLiteral("2026-10-01T00:00:00.000Z"));
        autosave.setAutosave(false);
        QCoreApplication::processEvents();
        QCOMPARE(autosave.host(), opened.host);
        QVERIFY(autosave.session() == nullptr);
        QCOMPARE(autosave.externalState(), QStringLiteral("idle"));

        clearActiveTimelineHost();
        QCOMPARE(opened.host->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void remoteHostSharesSingleServerSessionAcrossAllDomains() {
        QTemporaryDir cacheDir;
        QVERIFY(cacheDir.isValid());

        TestHttpServer http;
        http.setJson([](const QByteArray&, const QUrl&) {
            return QJsonDocument(QJsonObject{
                                     {QStringLiteral("result"),
                                      QJsonObject{{QStringLiteral("data"), sampleTimelineDoc(42)}}}})
                .toJson(QJsonDocument::Compact);
        });
        http.setPost([](const QByteArray&, const QByteArray&) {
            return QJsonDocument(QJsonObject{
                                     {QStringLiteral("result"),
                                      QJsonObject{{QStringLiteral("data"),
                                                   QJsonObject{{QStringLiteral("updatedAt"),
                                                                QStringLiteral("2026-10-01T00:00:01.000Z")},
                                                               {QStringLiteral("projectId"),
                                                                QStringLiteral("proj-1")}}}}}})
                .toJson(QJsonDocument::Compact);
        });

        QWebSocketServer wsServer(QStringLiteral("host-sync"), QWebSocketServer::NonSecureMode);
        QVERIFY(wsServer.listen(QHostAddress::LocalHost, 0));
        QPointer<QWebSocket> wsPeer;
        QByteArray wsAuthHeader;
        connect(&wsServer, &QWebSocketServer::newConnection, this, [&] {
            auto* peer = wsServer.nextPendingConnection();
            peer->setParent(&wsServer);
            wsPeer = peer;
            wsAuthHeader = peer->request().rawHeader("Authorization");
            connect(peer, &QWebSocket::textMessageReceived, this, [peer](const QString& text) {
                const auto obj = QJsonDocument::fromJson(text.toUtf8()).object();
                if (obj.value(QStringLiteral("command")).toString() == u"set_mode") {
                    peer->sendTextMessage(QStringLiteral(R"({"message":"Mode set to text"})"));
                }
            });
        });

        RemoteHostOptions opts;
        opts.baseUrl = http.base();
        opts.token = QStringLiteral("shared-session-token");
        opts.cacheRoot = cacheDir.path();
        auto opened = TimelineHost::openRemote(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->isRemote());
        QVERIFY(!host->isLocal());
        QVERIFY(host->session() != nullptr);
        QVERIFY(host->documents() != nullptr);
        QVERIFY(host->rows() != nullptr);
        QVERIFY(host->media() != nullptr);
        QVERIFY(host->settings() != nullptr);
        QVERIFY(host->secrets() != nullptr);

        // 1. Rows query through the shared ServerSession.
        auto receiver = std::make_shared<SyncReceiver>();
        auto rowOut = std::make_shared<std::optional<nodetool::Result<nodetool::Bytes>>>();
        QEventLoop rowLoop;
        QPointer<QEventLoop> rowWaiting(&rowLoop);
        auto rowTask = host->rows()
                           ->get(nodetool::rows::Kind::Timeline, "seq-host", nodetool::Priority::Interactive)
                           .then(receiver, [rowOut, rowWaiting](nodetool::Result<nodetool::Bytes> r) {
                               rowOut->emplace(std::move(r));
                               if (rowWaiting) { rowWaiting->quit(); }
                           });
        if (!rowOut->has_value()) { rowLoop.exec(); }
        if (!rowOut->has_value()) { QFAIL("Rows::get did not complete"); }
        const auto& rowResult = rowOut->value();
        QVERIFY2(rowResult.has_value(), rowResult ? "" : rowResult.error().message.c_str());
        QCOMPARE(http.countRequests("GET", "/trpc/timeline.get"), 1);

        // 2. Documents save via AutosaveController sharing the same ServerSession.
        QUndoStack undo;
        int startMs = 10;
        SaveTarget target;
        target.server = http.base();
        target.token = QStringLiteral("shared-session-token");
        target.timelineId = QStringLiteral("seq-host");
        target.backupDir = cacheDir.path();
        target.host = host;
        AutosaveController autosave(AssetCacheRoot(cacheDir.path()), target, &undo,
                                    [&] { return rootFromJson(sampleTimelineDoc(startMs)); },
                                    QStringLiteral("2026-10-01T00:00:00.000Z"));
        autosave.setExternalSync(false);
        autosave.setAutosave(false);
        QCOMPARE(autosave.session(), host->session());
        undo.push(std::make_unique<BumpCommand>(&startMs).release());  // owned by undo stack
        const auto saved = autosave.saveNow();
        QVERIFY2(saved.ok, qPrintable(saved.error));
        QCOMPARE(saved.updatedAt, QStringLiteral("2026-10-01T00:00:01.000Z"));
        QCOMPARE(http.countRequests("POST", "/trpc/timeline.update"), 1);

        // 3. ResourceChangeClient created from host shares the same ServerSession.
        auto changeClient = host->createChangeClient(QStringLiteral("seq-host"), wsServer.serverUrl());
        QVERIFY(changeClient != nullptr);
        QCOMPARE(changeClient->session(), host->session());
        QSignalSpy changedSpy(changeClient.get(), &sync::ResourceChangeClient::changed);
        changeClient->start();
        QTRY_VERIFY_WITH_TIMEOUT(changeClient->connected(), 2000);
        QVERIFY(wsPeer != nullptr);
        QCOMPARE(wsAuthHeader, QByteArray("Bearer shared-session-token"));
        wsPeer->sendTextMessage(QStringLiteral(
            R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated","resource":{"id":"seq-host","updated_at":"2026-10-01T00:00:02.000Z"}})"));
        QTRY_COMPARE_WITH_TIMEOUT(changedSpy.size(), 1, 2000);
        changeClient->stop();
        changeClient.reset();

        // 4. MediaHost reads from the shared host.
        QCOMPARE(mediaHostFor(host)(), host->media());

        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void timelineHostContextBackwardsCompatibility() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyDatabaseFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));

        LocalHostOptions opts;
        opts.dataDir = toFsPath(dir.path());
        auto opened = TimelineHost::openLocal(std::move(opts));
        QVERIFY(opened.has_value());
        auto host = std::move(opened).value();

        QQmlEngine engine;
        installTimelineHost(engine, host);
        QCOMPARE(timelineHost(&engine), host);
        QCOMPARE(mediaHost(&engine)(), host->media());
        QCOMPARE(settingsHost(&engine)(), host->settings());
        QCOMPARE(secretsHost(&engine)(), host->secrets());

        // Existing tests can still override mediaHost via installMediaHost().
        bool overrideCalled = false;
        installMediaHost(engine, [&overrideCalled]() -> std::shared_ptr<nodetool::MediaStore> {
            overrideCalled = true;
            return {};
        });
        QVERIFY(mediaHost(&engine)() == nullptr);
        QVERIFY(overrideCalled);
        QCOMPARE(timelineHost(&engine), host);

        // serverMediaHost() resolves activeTimelineHost() when installed.
        setActiveTimelineHost(host);
        auto mediaFn = serverMediaHost(dir.path());
        QCOMPARE(mediaFn(), host->media());
        clearActiveTimelineHost();

        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
    }
};

QTEST_MAIN(TimelineHostTest)
#include "tst_timeline_host.moc"
