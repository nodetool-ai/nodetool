#include "app/startup/LocalDatastoreStartup.h"
#include "assets/AssetMedia.h"
#include "server/AutosaveController.h"
#include "server/BundledServer.h"
#include "server/GenerationTarget.h"
#include "server/ServerSource.h"
#include "server/SessionRpc.h"
#include "server/TimelineHost.h"
#include "server/TimelineHostContext.h"
#include "server/TimelineMediaHost.h"
#include "server/sync/ResourceChangeClient.h"
#include "TestHttpServer.h"
#include "TrickleHttpServer.h"

#include <QBuffer>
#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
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

#include <sqlite3.h>

#include <array>
#include <atomic>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <thread>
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
                                {QStringLiteral("trackId"), QStringLiteral("t1")},
                                {QStringLiteral("name"), QStringLiteral("Clip 1")},
                                {QStringLiteral("startMs"), startMs},
                                {QStringLiteral("durationMs"), 1000},
                                {QStringLiteral("mediaType"), QStringLiteral("video")},
                                {QStringLiteral("sourceType"), QStringLiteral("imported")},
                                {QStringLiteral("status"), QStringLiteral("generated")},
                                {QStringLiteral("locked"), false},
                                {QStringLiteral("versions"), QJsonArray{}}}}},
        {QStringLiteral("markers"), QJsonArray{}},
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
        opts.owner = nodetool::app::LocalOwner::InProcess;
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

        qputenv("NODETOOL_DAEMON", "0");
        const auto daemonGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON"); });

        LocalHostOptions firstOpts;
        firstOpts.owner = nodetool::app::LocalOwner::InProcess;
        firstOpts.dataDir = toFsPath(dir.path());
        firstOpts.appName = "nodetool-timeline-primary";
        auto firstOpened = TimelineHost::openLocal(std::move(firstOpts));
        QVERIFY2(firstOpened.has_value(), firstOpened ? "" : firstOpened.error().message.c_str());
        auto firstHost = std::move(firstOpened).value();
        QVERIFY(firstHost->holdsWriterLock());

        // Second TimelineHost::openLocal on the same folder must fail fast with Errc::Busy
        // and a clear user-facing error telling the user to close the other NodeTool app.
        LocalHostOptions secondOpts;
        secondOpts.owner = nodetool::app::LocalOwner::InProcess;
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
        qputenv("NODETOOL_DAEMON", "0");
        const auto daemonGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON"); });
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

    void defaultStartupUsesDaemonUnlessOverridden() {
        const auto savedDaemon = qgetenv("NODETOOL_DAEMON");
        const bool hadDaemon = qEnvironmentVariableIsSet("NODETOOL_DAEMON");
        const auto savedServer = qgetenv("NODETOOL_SERVER_URL");
        const bool hadServer = qEnvironmentVariableIsSet("NODETOOL_SERVER_URL");
        const auto savedExpect = qgetenv("NODETOOL_TIMELINE_EXPECT_INSTANCE");
        const bool hadExpect = qEnvironmentVariableIsSet("NODETOOL_TIMELINE_EXPECT_INSTANCE");
        const auto restoreEnv = qScopeGuard([=] {
            if (hadDaemon) { qputenv("NODETOOL_DAEMON", savedDaemon); } else { qunsetenv("NODETOOL_DAEMON"); }
            if (hadServer) { qputenv("NODETOOL_SERVER_URL", savedServer); } else { qunsetenv("NODETOOL_SERVER_URL"); }
            if (hadExpect) { qputenv("NODETOOL_TIMELINE_EXPECT_INSTANCE", savedExpect); } else { qunsetenv("NODETOOL_TIMELINE_EXPECT_INSTANCE"); }
        });

        auto parseArgs = [](std::vector<std::string> storage, nt::app::LocalDatastoreConfig& cfg,
                            std::vector<std::string>& remaining) -> int {
            std::vector<char*> argv;
            argv.reserve(storage.size() + 1);
            for (auto& s : storage) { argv.push_back(s.data()); }
            argv.push_back(nullptr);
            int argc = static_cast<int>(storage.size());
            const int rc = nt::app::takeLocalDatastoreArgs(argc, argv.data(), cfg);
            remaining.clear();
            for (int i = 1; i < argc; ++i) { remaining.emplace_back(argv[i]); }
            return rc;
        };

        qunsetenv("NODETOOL_DAEMON");
        qunsetenv("NODETOOL_SERVER_URL");
        qunsetenv("NODETOOL_TIMELINE_EXPECT_INSTANCE");

        // No flags: interactive startup defaults to daemon, while fixture files do not eagerly enable local mode.
        {
            nt::app::LocalDatastoreConfig cfg;
            std::vector<std::string> remaining;
            QCOMPARE(parseArgs({"nodetool-timeline"}, cfg, remaining), 0);
            QVERIFY(cfg.defaultToDaemon);
            QVERIFY(!cfg.enabled);
            QVERIFY(remaining.empty());
        }

        // `--timeline ID` with no server resolves to local://timeline/ID via daemon by default.
        {
            nt::app::LocalDatastoreConfig cfg;
            std::vector<std::string> remaining;
            QCOMPARE(parseArgs({"nodetool-timeline", "--timeline", "tl-42"}, cfg, remaining), 0);
            QVERIFY(cfg.defaultToDaemon);
            QVERIFY(cfg.enabled);
            QCOMPARE(cfg.timelineId, QStringLiteral("tl-42"));
            QCOMPARE(remaining, (std::vector<std::string>{"local://timeline/tl-42"}));
        }

        // Explicit server flag suppresses daemon default.
        {
            nt::app::LocalDatastoreConfig cfg;
            std::vector<std::string> remaining;
            QCOMPARE(parseArgs({"nodetool-timeline", "--server", "http://127.0.0.1:7777", "--timeline", "tl-42"},
                               cfg, remaining),
                     0);
            QVERIFY(!cfg.defaultToDaemon);
            QVERIFY(!cfg.enabled);
        }

        // Explicit NODETOOL_SERVER_URL suppresses daemon default.
        {
            qputenv("NODETOOL_SERVER_URL", "http://127.0.0.1:7777");
            nt::app::LocalDatastoreConfig cfg;
            std::vector<std::string> remaining;
            QCOMPARE(parseArgs({"nodetool-timeline"}, cfg, remaining), 0);
            QVERIFY(!cfg.defaultToDaemon);
            QVERIFY(!cfg.enabled);
            qunsetenv("NODETOOL_SERVER_URL");
        }

        // NODETOOL_DAEMON=0 opts out of daemon default.
        {
            qputenv("NODETOOL_DAEMON", "0");
            nt::app::LocalDatastoreConfig cfg;
            std::vector<std::string> remaining;
            QCOMPARE(parseArgs({"nodetool-timeline"}, cfg, remaining), 0);
            QVERIFY(!cfg.defaultToDaemon);
            QVERIFY(!cfg.enabled);
            qunsetenv("NODETOOL_DAEMON");
        }

        // continueOnOwningServer hands off interactive Timelines list launches (empty timelineId) to the owning server.
        {
            nt::app::LocalDatastoreConfig cfg;
            cfg.enabled = true;
            nt::app::LocalDatastoreOpenResult opened;
            opened.serverUrl = QUrl(QStringLiteral("http://127.0.0.1:8123"));
            opened.serverInstance = QStringLiteral("inst-123");
            QVERIFY(nt::app::continueOnOwningServer(cfg, opened));
            QVERIFY(!cfg.enabled);
            QCOMPARE(qEnvironmentVariable("NODETOOL_SERVER_URL"), QStringLiteral("http://127.0.0.1:8123"));
            QCOMPARE(qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE"), QStringLiteral("inst-123"));
        }

        // continueOnOwningServer rewrites the positional label in place when timelineId is set.
        {
            nt::app::LocalDatastoreConfig cfg;
            cfg.enabled = true;
            cfg.timelineId = QStringLiteral("tl-99");
            cfg.timelineLabel.reserve(256);
            cfg.timelineLabel = "local://timeline/tl-99";
            nt::app::LocalDatastoreOpenResult opened;
            opened.serverUrl = QUrl(QStringLiteral("http://127.0.0.1:8124"));
            opened.serverInstance = QStringLiteral("inst-456");
            QVERIFY(nt::app::continueOnOwningServer(cfg, opened));
            QVERIFY(!cfg.enabled);
            QCOMPARE(QString::fromStdString(cfg.timelineLabel), QStringLiteral("http://127.0.0.1:8124#timeline=tl-99"));
            QCOMPARE(qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE"), QStringLiteral("inst-456"));
        }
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
        opts.owner = nodetool::app::LocalOwner::InProcess;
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

    void sessionRpcStreamingUploadDirectAndPinned() {
        TestHttpServer http;
        http.setFile("/ready", ServedFile("{}"));
        http.setInstanceSecret("pinned-secret");
        http.setPost([](const QByteArray&, const QByteArray&) {
            return QByteArray(R"({"id":"uploaded-1","name":"big.bin"})");
        });

        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString filePath = dir.filePath(QStringLiteral("big.bin"));
        // 192 KiB > 64 KiB upload chunk cap so BodyReader streams across multiple chunks.
        QByteArray payload(qsizetype{192} * 1024, '\0');
        for (qsizetype i = 0; i < payload.size(); ++i) {
            payload[i] = static_cast<char>((static_cast<unsigned>(i) * 31U + 7U) & 0xffU);
        }
        {
            QFile f(filePath);
            QVERIFY(f.open(QIODevice::WriteOnly));
            QCOMPARE(f.write(payload), payload.size());
        }

        // Direct streaming upload.
        const auto directRes = runOnTestWorker([&] {
            SessionRpcClient client(http.base(), QStringLiteral("tok"));
            return client.upload(QJsonObject{{QStringLiteral("name"), QStringLiteral("big.bin")}}, filePath,
                                 QStringLiteral("application/octet-stream"));
        });
        QVERIFY2(directRes.ok(), qPrintable(directRes.describe()));
        QCOMPARE(directRes.data.toObject().value(u"id").toString(), QStringLiteral("uploaded-1"));
        QCOMPARE(http.countRequests("POST", "/api/assets"), 1);
        const auto directReq = http.requests().back();
        QCOMPARE(directReq.headers.value("authorization"), QByteArray("Bearer tok"));
        QVERIFY(directReq.headers.value("content-type").startsWith("multipart/form-data; boundary="));
        QVERIFY(directReq.body.contains(payload));
        QVERIFY(directReq.body.contains(R"("name":"big.bin")"));

        // Pinned-instance streaming upload.
        http.clearRequests();
        const auto pinnedRes = runOnTestWorker([&] {
            SessionRpcClient client(http.base(), QStringLiteral("tok"));
            client.setExpectedInstance(QStringLiteral("pinned-secret"));
            return client.upload(QJsonObject{{QStringLiteral("name"), QStringLiteral("big.bin")}}, filePath,
                                 QStringLiteral("application/octet-stream"));
        });
        QVERIFY2(pinnedRes.ok(), qPrintable(pinnedRes.describe()));
        QCOMPARE(http.countRequests("GET", "/ready"), 1);
        QCOMPARE(http.countRequests("POST", "/api/assets"), 1);
        QVERIFY(http.requests().back().body.contains(payload));

        // Wrong expectedInstance aborts on /ready before uploading any file bytes.
        http.clearRequests();
        const auto wrongRes = runOnTestWorker([&] {
            SessionRpcClient client(http.base(), QStringLiteral("tok"));
            client.setExpectedInstance(QStringLiteral("wrong-secret"));
            return client.upload(QJsonObject{{QStringLiteral("name"), QStringLiteral("big.bin")}}, filePath,
                                 QStringLiteral("application/octet-stream"));
        });
        QVERIFY(!wrongRes.ok());
        QCOMPARE(wrongRes.error.code, QStringLiteral("WRONG_SERVER"));
        QCOMPARE(http.countRequests("GET", "/ready"), 1);
        QCOMPARE(http.countRequests("POST", "/api/assets"), 0);
    }

    void sessionRpcDownloadCapAndErrorTruncation() {
        TestHttpServer http;
        ServedFile errPage(QByteArray(qsizetype{128} * 1024, 'E'));
        errPage.status = 500;
        http.setFile("/big-error", errPage);
        http.setFile("/ok-body", ServedFile(QByteArray(qsizetype{32} * 1024, 'K')));

        // Default bulk download cap must exceed net::kDefaultMaxResponseBytes (512 MiB).
        {
            SessionRpcClient client(http.base());
            QVERIFY(client.maxDownloadBytes() > nodetool::net::kDefaultMaxResponseBytes);
        }

        // Non-2xx error body is truncated to 64 KiB.
        const auto errResp = runOnTestWorker([&] {
            SessionRpcClient client(http.base());
            QBuffer sink;
            sink.open(QIODevice::WriteOnly);
            return client.download(QStringLiteral("/big-error"), sink);
        });
        QCOMPARE(errResp.status, 500);
        QVERIFY(errResp.networkError.isEmpty());
        QCOMPARE(errResp.body.size(), qsizetype(65536));

        // Explicit custom download cap rejects bodies larger than the cap.
        const auto capResp = runOnTestWorker([&] {
            SessionRpcClient client(http.base());
            client.setMaxDownloadBytes(4096);
            QBuffer sink;
            sink.open(QIODevice::WriteOnly);
            return client.download(QStringLiteral("/ok-body"), sink);
        });
        QVERIFY(!capResp.networkError.isEmpty());
    }

    void sessionRpcDeadlineAndStallTimeout() {
        // 1. Positive deadlineMs terminates a trickling server with TIMEOUT even while bytes arrive.
        {
            TrickleHttpServer trickle(3000, {}, true, true);
            QElapsedTimer elapsed;
            elapsed.start();
            const auto res = runOnTestWorker([&] {
                SessionRpcClient client(trickle.base(), {}, 5000);
                client.setDeadlineMs(150);
                return client.query(QStringLiteral("assets.search"), {});
            });
            QVERIFY(!res.ok());
            QCOMPARE(res.error.code, QStringLiteral("TIMEOUT"));
            QVERIFY2(elapsed.elapsed() < 2000, qPrintable(QString::number(elapsed.elapsed())));
        }

        // 2. deadlineMs == 0 disables total elapsed cap while inactivity timeout (timeoutMs) still catches stalls.
        {
            TrickleHttpServer stalled(3000, {}, false, true);
            const auto queryRes = runOnTestWorker([&] {
                SessionRpcClient client(stalled.base(), {}, 80);
                client.setDeadlineMs(0);
                return client.query(QStringLiteral("assets.search"), {});
            });
            QVERIFY(!queryRes.ok());
            QCOMPARE(queryRes.error.code, QStringLiteral("TIMEOUT"));

            const auto dlRes = runOnTestWorker([&] {
                SessionRpcClient client(stalled.base(), {}, 80);
                client.setDeadlineMs(0);
                QBuffer sink;
                sink.open(QIODevice::WriteOnly);
                return client.download(QStringLiteral("/stall"), sink);
            });
            QCOMPARE(dlRes.networkErrorCode, QStringLiteral("TIMEOUT"));
        }

        // 3. deadlineMs == 0 with active streaming transfer succeeds past a short span without premature cutoff.
        {
            TestHttpServer http;
            ServedFile slow(QByteArray(qsizetype{32} * 1024, 'A'));
            slow.chunkDelayMs = 20;
            http.setFile("/slow-ok", slow);
            QByteArray received;
            const auto dlRes = runOnTestWorker([&] {
                SessionRpcClient client(http.base(), {}, 5000);
                client.setDeadlineMs(0);
                QBuffer sink(&received);
                sink.open(QIODevice::WriteOnly);
                return client.download(QStringLiteral("/slow-ok"), sink);
            });
            QCOMPARE(dlRes.status, 200);
            QVERIFY(dlRes.networkError.isEmpty());
            QCOMPARE(received.size(), qsizetype(32 * 1024));
        }
    }

    void concurrentAccessorsAndDeferredAsyncShutdown() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyDatabaseFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));

        LocalHostOptions opts;
        opts.owner = nodetool::app::LocalOwner::InProcess;
        opts.dataDir = toFsPath(dir.path());
        auto opened = TimelineHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();

        std::atomic<bool> stopReaders{false};
        std::vector<std::jthread> readers;
        for (int i = 0; i < 4; ++i) {
            readers.emplace_back([host, &stopReaders] {
                while (!stopReaders.load(std::memory_order_acquire)) {
                    auto r = host->rows();
                    auto m = host->media();
                    auto d = host->documents();
                    auto ds = host->datastore();
                    auto s = host->settings();
                    auto k = host->secrets();
                    Q_UNUSED(r);
                    Q_UNUSED(m);
                    Q_UNUSED(d);
                    Q_UNUSED(ds);
                    Q_UNUSED(s);
                    Q_UNUSED(k);
                }
            });
        }
        QTest::qWait(25);
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
        stopReaders.store(true, std::memory_order_release);
        readers.clear();
        QVERIFY(host->rows() == nullptr);
        QVERIFY(host->media() == nullptr);
        QVERIFY(host->documents() == nullptr);

        // Deferred async retirement returns promptly on UI thread and releases writer.lock asynchronously.
        LocalHostOptions opts2;
        opts2.owner = nodetool::app::LocalOwner::InProcess;
        opts2.dataDir = toFsPath(dir.path());
        auto opened2 = TimelineHost::openLocal(std::move(opts2));
        QVERIFY2(opened2.has_value(), opened2 ? "" : opened2.error().message.c_str());
        auto host2 = std::move(opened2).value();
        const std::weak_ptr<TimelineHost> weakHost = host2;
        QVERIFY(host2->holdsWriterLock());
        retireTimelineHostAsync(std::move(host2));
        QTRY_VERIFY_WITH_TIMEOUT(weakHost.expired(), 5000);
    }

    void localResolveAssetPackageAndNonVolatileKeychain() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(createEmptyDatabaseFile(dir.filePath(QStringLiteral("nodetool.sqlite3"))));

        // Populate local asset (original, proxy, thumb) and package files.
        QVERIFY(QDir().mkpath(dir.filePath(QStringLiteral("assets/user-a"))));
        QVERIFY(QDir().mkpath(dir.filePath(QStringLiteral("packages/demo/audio"))));
        const auto writeText = [](const QString& path, const QByteArray& content) {
            QFile f(path);
            if (!f.open(QIODevice::WriteOnly)) { return false; }
            return f.write(content) == content.size();
        };
        QVERIFY(writeText(dir.filePath(QStringLiteral("assets/user-a/asset123.mp4")), "orig-video"));
        QVERIFY(writeText(dir.filePath(QStringLiteral("assets/user-a/asset123_proxy.mp4")), "proxy-video"));
        QVERIFY(writeText(dir.filePath(QStringLiteral("assets/user-a/asset123_thumb.jpg")), "thumb-jpg"));
        QVERIFY(writeText(dir.filePath(QStringLiteral("packages/demo/audio/click.wav")), "pkg-wav"));

        std::atomic<int> keychainProbes{0};
        LocalHostOptions opts;
        opts.owner = nodetool::app::LocalOwner::InProcess;
        opts.dataDir = toFsPath(dir.path());
        opts.userId = "user-a";
        opts.keychainFactory = [&keychainProbes]() -> std::shared_ptr<nodetool::SecretItems> {
            keychainProbes.fetch_add(1, std::memory_order_relaxed);
            return nullptr;  // Simulate unavailable OS keychain.
        };
        auto opened = TimelineHost::openLocal(std::move(opts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();

        // AT-14: openLocal() MUST NOT probe the OS keychain synchronously on the GUI thread.
        QCOMPARE(keychainProbes.load(std::memory_order_relaxed), 0);

        // AT-14: Unavailable OS keychain returns a clear persistence error (never silently falls back to MemoryItems).
        const auto setRes = runOnTestWorker([&] {
            return host->secrets()->set("OPENAI_API_KEY", "sk-test").wait();
        });
        QVERIFY(!setRes.has_value());
        QCOMPARE(setRes.error().code, nodetool::Errc::Unsupported);
        QCOMPARE(setRes.error().subject, std::string("keychain"));
        QCOMPARE(keychainProbes.load(std::memory_order_relaxed), 1);

        // AT-8: Default resolveAsset resolves proxy (Picture), original (Export), and thumbnail (Thumbnail).
        const auto media = host->media();
        QVERIFY(media != nullptr);
        const auto picLease = runOnTestWorker([&] {
            return media->acquire({nodetool::MediaRef::Kind::Asset, "asset123"},
                                  {nodetool::MediaUse::Picture, nodetool::Priority::Interactive})
                .wait();
        });
        QVERIFY2(picLease.has_value(), picLease ? "" : picLease.error().message.c_str());
        QCOMPARE(picLease.value().variant(), nodetool::MediaVariant::Proxy);

        const auto expLease = runOnTestWorker([&] {
            return media->acquire({nodetool::MediaRef::Kind::Asset, "asset123"},
                                  {nodetool::MediaUse::Export, nodetool::Priority::Interactive})
                .wait();
        });
        QVERIFY2(expLease.has_value(), expLease ? "" : expLease.error().message.c_str());
        QCOMPARE(expLease.value().variant(), nodetool::MediaVariant::Original);

        const auto thumbLease = runOnTestWorker([&] {
            return media->acquire({nodetool::MediaRef::Kind::Asset, "asset123"},
                                  {nodetool::MediaUse::Thumbnail, nodetool::Priority::Interactive})
                .wait();
        });
        QVERIFY2(thumbLease.has_value(), thumbLease ? "" : thumbLease.error().message.c_str());
        QCOMPARE(thumbLease.value().variant(), nodetool::MediaVariant::Thumbnail);

        // AT-8: Default resolvePackage resolves package://<pkg>/<path> and rejects traversal.
        const auto pkgLease = runOnTestWorker([&] {
            return media->acquire({nodetool::MediaRef::Kind::Package, "package://demo/audio/click.wav"},
                                  {nodetool::MediaUse::Audio, nodetool::Priority::Interactive})
                .wait();
        });
        QVERIFY2(pkgLease.has_value(), pkgLease ? "" : pkgLease.error().message.c_str());
        QCOMPARE(pkgLease.value().variant(), nodetool::MediaVariant::Package);

        const auto badPkg = runOnTestWorker([&] {
            return media->acquire({nodetool::MediaRef::Kind::Package, "package://demo/../nodetool.sqlite3"},
                                  {nodetool::MediaUse::Audio, nodetool::Priority::Interactive})
                .wait();
        });
        QVERIFY(!badPkg.has_value());

        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void localTimelineUriAndPerDatastoreAutosaveScoping() {
        QTemporaryDir dirA;
        QTemporaryDir dirB;
        QTemporaryDir cacheDir;
        QVERIFY(dirA.isValid() && dirB.isValid() && cacheDir.isValid());

        const auto migrateAndSeed = [](const QString& folder, const QString& timelineId) -> bool {
            nodetool::datastore::DatastoreOptions dsOpts;
            dsOpts.dataDir = toFsPath(folder);
            // Discover shipped documents.bin from build output.
#ifdef NODETOOL_DATASTORE_MODULE_DIR
            {
                const std::filesystem::path builtDir(NODETOOL_DATASTORE_MODULE_DIR);
                if (std::filesystem::is_regular_file(builtDir / "documents.bin")) {
                    dsOpts.writeModuleDir = builtDir;
                }
            }
#endif
            std::filesystem::path probe = toFsPath(QCoreApplication::applicationDirPath());
            for (int depth = 0; depth < 6 && dsOpts.writeModuleDir.empty() && !probe.empty(); ++depth) {
                for (const auto& candidate : {
                         probe / "documents" / "datastore" / "modules",
                         probe / "modules",
                         probe / "native" / "datastore" / "build" / "modules",
                         probe / "datastore" / "build" / "modules",
                     }) {
                    if (std::filesystem::is_regular_file(candidate / "documents.bin")) {
                        dsOpts.writeModuleDir = candidate;
                        break;
                    }
                }
                probe = probe.parent_path();
            }
            if (dsOpts.writeModuleDir.empty()) { return false; }
            dsOpts.projectFolders = {dsOpts.dataDir};
            if (!nodetool::datastore::Datastore::migrateDatabase(dsOpts)) { return false; }

            sqlite3* db = nullptr;
            const QString dbPath = QDir(folder).filePath(QStringLiteral("nodetool.sqlite3"));
            if (sqlite3_open(dbPath.toUtf8().constData(), &db) != SQLITE_OK) { return false; }
            const auto closeDb = qScopeGuard([db] { sqlite3_close(db); });
            const char* seedImages =
                "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, created_at, updated_at) VALUES "
                "('img-a','user-a','personal:user-a','A','image/png','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),"
                "('img-b','user-a','personal:user-a','B','image/png','2026-01-02T00:00:00Z','2026-01-02T00:00:00Z'),"
                "('audio','user-a','personal:user-a','C','audio/wav','2026-01-03T00:00:00Z','2026-01-03T00:00:00Z');";
            if (sqlite3_exec(db, seedImages, nullptr, nullptr, nullptr) != SQLITE_OK) { return false; }
            const QByteArray docJson =
                QJsonDocument(QJsonObject{{QStringLiteral("id"), timelineId},
                                          {QStringLiteral("projectId"), QStringLiteral("personal:user-a")},
                                          {QStringLiteral("name"), QStringLiteral("Local Cut")},
                                          {QStringLiteral("fps"), 30},
                                          {QStringLiteral("width"), 1920},
                                          {QStringLiteral("height"), 1080},
                                          {QStringLiteral("tracks"), QJsonArray{}},
                                          {QStringLiteral("clips"), QJsonArray{}},
                                          {QStringLiteral("markers"), QJsonArray{}}})
                    .toJson(QJsonDocument::Compact);
            const QString sql = QStringLiteral(
                "INSERT INTO timeline_sequences "
                "(id, user_id, project_id, name, fps, width, height, duration_ms, document, created_at, updated_at) "
                "VALUES (?1, 'user-a', 'personal:user-a', 'Local Cut', 30, 1920, 1080, 0, ?2, "
                "'2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')");
            sqlite3_stmt* stmt = nullptr;
            if (sqlite3_prepare_v2(db, sql.toUtf8().constData(), -1, &stmt, nullptr) != SQLITE_OK) { return false; }
            sqlite3_bind_text(stmt, 1, timelineId.toUtf8().constData(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(stmt, 2, docJson.constData(), -1, SQLITE_TRANSIENT);
            const bool ok = (sqlite3_step(stmt) == SQLITE_DONE);
            sqlite3_finalize(stmt);
            return ok;
        };

        const QString timelineId = QStringLiteral("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        QVERIFY(migrateAndSeed(dirA.path(), timelineId));
        QVERIFY(migrateAndSeed(dirB.path(), timelineId));

        LocalHostOptions optsA;
        optsA.owner = nodetool::app::LocalOwner::InProcess;
        optsA.dataDir = toFsPath(dirA.path());
        optsA.userId = "user-a";
        auto openedA = TimelineHost::openLocal(std::move(optsA));
        QVERIFY2(openedA.has_value(), openedA ? "" : openedA.error().message.c_str());
        auto hostA = std::move(openedA).value();

        LocalHostOptions optsB;
        optsB.owner = nodetool::app::LocalOwner::InProcess;
        optsB.dataDir = toFsPath(dirB.path());
        optsB.userId = "user-a";
        auto openedB = TimelineHost::openLocal(std::move(optsB));
        QVERIFY2(openedB.has_value(), openedB ? "" : openedB.error().message.c_str());
        auto hostB = std::move(openedB).value();

        // AT-10: Two distinct datastores produce distinct canonical datastore keys and autosave subdirs.
        QVERIFY(localDatastoreKey(*hostA) != localDatastoreKey(*hostB));
        QVERIFY(localAutosaveSubdir(*hostA) != localAutosaveSubdir(*hostB));
        QVERIFY(localAutosaveSubdir(*hostA).startsWith(QStringLiteral("local/")));
        QVERIFY(localAutosaveSubdir(*hostA).endsWith(QStringLiteral("/user-a")));

        // AT-6: loadTimelineSource resolves local://timeline/<id> through active local host and scopes raw backup.
        setActiveTimelineHost(hostA);
        const auto target = generationTarget(timelineId);
        QVERIFY(target && isLocalTarget(*target));
        // Entity selection asks assets.search for next_cursor while the local asset list returns next.
        const auto page = [target](const QString& cursor) {
            return runOnTestWorker([target, cursor] {
                TargetClient client(*target);
                QJsonObject input{{"project_id", "personal:user-a"}, {"kind", "entity"}, {"page_size", 1}};
                if (!cursor.isEmpty()) { input.insert("cursor", cursor); }
                return client.query("assets.search", input);
            });
        };
        const auto first = page({});
        QVERIFY2(first.ok(), qPrintable(first.describe()));
        QCOMPARE(first.data.toObject().value("assets").toArray().at(0).toObject().value("id").toString(), "img-b");
        const auto cursor = first.data.toObject().value("next_cursor").toString();
        QVERIFY(!cursor.isEmpty());
        const auto second = page(cursor);
        QVERIFY2(second.ok(), qPrintable(second.describe()));
        QCOMPARE(second.data.toObject().value("assets").toArray().at(0).toObject().value("id").toString(), "img-a");
        const auto parsed = loadTimelineSource(QStringLiteral("local://timeline/") + timelineId,
                                               AssetCacheRoot(cacheDir.path()));
        clearActiveTimelineHost();
        QVERIFY2(parsed.timeline.has_value(), qPrintable(parsed.error));
        if (!parsed.timeline) {
            return;
        }
        QCOMPARE(parsed.timeline->document().idOr(), timelineId);
        QCOMPARE(parsed.timeline->document().nameOr(), QStringLiteral("Local Cut"));
        const QString expectedRaw = QDir(cacheDir.path())
                                        .filePath(localAutosaveSubdir(*hostA) + QStringLiteral("/timelines/") +
                                                  timelineId + QStringLiteral(".json"));
        QVERIFY2(QFileInfo::exists(expectedRaw), qPrintable(expectedRaw));

        QCOMPARE(hostA->shutdown(), nodetool::ShutdownStatus::Complete);
        QCOMPARE(hostB->shutdown(), nodetool::ShutdownStatus::Complete);
    }

    void remoteDroppedMediaLeaseSurvivesAfterReturn() {
        TestHttpServer http;
        const QByteArray payload("fake-image-payload-bytes");
        http.setFile("/media/img.png", ServedFile(payload));
        http.setJson([&](const QByteArray& path, const QUrl&) {
            if (path == "/trpc/assets.get") {
                return QJsonDocument(
                           QJsonObject{
                               {QStringLiteral("result"),
                                QJsonObject{{QStringLiteral("data"),
                                             QJsonObject{{QStringLiteral("id"), QStringLiteral("img1")},
                                                         {QStringLiteral("user_id"), QStringLiteral("1")},
                                                         {QStringLiteral("content_type"), QStringLiteral("image/png")},
                                                         {QStringLiteral("size"), payload.size()},
                                                         {QStringLiteral("updated_at"),
                                                          QStringLiteral("2026-10-01T00:00:00.000Z")},
                                                         {QStringLiteral("get_url"), QStringLiteral("/media/img.png")}}}}}})
                    .toJson(QJsonDocument::Compact);
            }
            return QByteArray("{}");
        });

        QTemporaryDir cacheDir;
        QVERIFY(cacheDir.isValid());
        nt::assets::MediaProtection protection(cacheDir.path());
        const QJsonObject asset{{QStringLiteral("id"), QStringLiteral("img1")},
                                {QStringLiteral("content_type"), QStringLiteral("image/png")}};
        const QJsonObject rawClip{{QStringLiteral("id"), QStringLiteral("c1")},
                                  {QStringLiteral("mediaType"), QStringLiteral("image")},
                                  {QStringLiteral("currentAssetId"), QStringLiteral("img1")}};

        const auto clip = runOnTestWorker([&] {
            return nt::assets::resolveDroppedMediaFromRemote(
                http.base(), {}, QStringLiteral("1"), [] { return false; }, asset, rawClip, protection, 0);
        });
        QVERIFY(!clip.mediaPath.empty());
        QVERIFY(clip.media.picture != nullptr);

        // AT-5: Lease must remain readable AFTER resolveDroppedMediaFromRemote() returns.
        auto reader = clip.media.picture->openReader();
        QVERIFY(reader != nullptr);
        std::vector<std::byte> buf(static_cast<std::size_t>(payload.size()));
        const auto readRes = reader->read(0, buf);
        QVERIFY2(readRes.has_value(), readRes ? "" : readRes.error().message.c_str());
        QCOMPARE(readRes.value(), static_cast<std::size_t>(payload.size()));
        QCOMPARE(QByteArray(reinterpret_cast<const char*>(buf.data()), static_cast<qsizetype>(buf.size())), payload);
    }
};

QTEST_MAIN(TimelineHostTest)
#include "tst_timeline_host.moc"
