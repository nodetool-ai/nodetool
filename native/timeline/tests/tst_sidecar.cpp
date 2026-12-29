// The provider sidecar of a local timeline (docs/plans/native-apps/sidecar.md,
// step T6): its start through BundledServer, and the features that send their
// tier 1 calls to it. The sidecar is tests/sidecar_stub.mjs, which follows
// contract D and records its arguments, its environment and the commands it
// receives. The local hosts use the real daemon of NODETOOL_DAEMON_PATH.
//
// With NT_SIDECAR_TEST_HOST_DATA_DIR set, this executable is a stand-in app
// (runSidecarHost) that a case starts and then signals or kills.
#include "TestAssetCacheRoot.h"
#include "ai/GenerationController.h"
#include "ai/Take.h"
#include "aiassist/AssistantSession.h"
#include "aiassist/ProductionReview.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"
#include "music/MusicSetup.h"
#include "server/BundledServer.h"
#include "server/OpenGenerationCheck.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/app_host/endpoint.h>
#include <nodetool/app_host/quit_signals.h>
#include <nodetool/daemon/client.h>

#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QRegularExpression>
#include <QScopeGuard>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <QUuid>
#include <QtTest>

#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <filesystem>
#include <future>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#if !defined(Q_OS_WIN)
#include <sys/types.h>
#endif

namespace {

constexpr int kStartWaitMs = 30000;
constexpr const char* kCreated = "2026-12-06T10:00:00.000Z";
// Names the data folder of the stand-in app and makes this executable run as one.
constexpr const char* kHostDataDir = "NT_SIDECAR_TEST_HOST_DATA_DIR";

// The arguments the app passes to the sidecar of `dataDir` (contract D).
QJsonArray sidecarArgs(const QString& dataDir) {
    return QJsonArray{"--data-dir", dataDir, "--exit-on-stdin-close"};
}

#if !defined(Q_OS_WIN)
// True while the process `pid` exists.
bool processRuns(qint64 pid) {
    return ::kill(static_cast<pid_t>(pid), 0) == 0 || errno == EPERM;
}
#endif

QJsonObject readRecord(const QString& path) {
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) return {};
    return QJsonDocument::fromJson(file.readAll()).object();
}

bool sawCommand(const QJsonObject& record, const QString& command) {
    for (const auto& value : record.value("commands").toArray()) {
        if (value.toObject().value("command").toString() == command) return true;
    }
    return false;
}

std::filesystem::path pathOf(const QString& folder) {
    const QByteArray u8 = folder.toUtf8();
    return std::filesystem::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
}

// Sends one procedure through `resolver` and runs the event loop until it
// answers. nullopt when no answer came in time.
std::optional<nodetool::Result<std::string>> trpcAndWait(nodetool::app::EndpointResolver& resolver, std::string procedure,
                                                         bool mutation) {
    // Shared with the continuation, which runs on the thread that completes the call.
    auto answer = std::make_shared<std::promise<nodetool::Result<std::string>>>();
    auto future = answer->get_future();
    (void)resolver.trpc(std::move(procedure), "{}", mutation).forward([answer](nodetool::Result<std::string> result) {
        answer->set_value(std::move(result));
    });
    const bool done = QTest::qWaitFor(
        [&future] { return future.wait_for(std::chrono::seconds(0)) == std::future_status::ready; }, kStartWaitMs);
    if (!done) return std::nullopt;
    return future.get();
}

// Sends one MCP message through `resolver` and runs the event loop until it
// answers. nullopt when no answer came in time.
std::optional<nodetool::Result<nodetool::app::McpAnswer>> mcpAndWait(nodetool::app::EndpointResolver& resolver,
                                                                     nodetool::app::McpRequest request) {
    // Shared with the continuation, which runs on the thread that completes the call.
    auto answer = std::make_shared<std::promise<nodetool::Result<nodetool::app::McpAnswer>>>();
    auto future = answer->get_future();
    (void)resolver.mcp(std::move(request)).forward([answer](nodetool::Result<nodetool::app::McpAnswer> result) {
        answer->set_value(std::move(result));
    });
    const bool done = QTest::qWaitFor(
        [&future] { return future.wait_for(std::chrono::seconds(0)) == std::future_status::ready; }, kStartWaitMs);
    if (!done) return std::nullopt;
    return future.get();
}

QString textOf(const std::optional<nodetool::Result<std::string>>& answer) {
    if (!answer) return QStringLiteral("no answer");
    return QString::fromStdString(answer->has_value() ? answer->value() : "error: " + answer->error().message);
}

// Loads a timeline with the document id "timeline" and one video track into `model`.
bool loadTimeline(TimelineModel& model) {
    const auto parsed = nt::parseTimelineJson(
        R"({"id":"timeline","name":"Test","fps":30,"width":1280,"height":720,"durationMs":0,)"
        R"("tracks":[{"id":"track","name":"Video","type":"video","index":0,"visible":true,"locked":false}],)"
        R"("clips":[],"markers":[]})");
    if (!parsed.timeline) return false;
    model.setTimeline(*parsed.timeline);
    return true;
}

// The stand-in app: it quits on SIGTERM and SIGINT as the timeline does
// (main.cpp), starts the sidecar of the folder in kHostDataDir, prints "ready"
// once the sidecar answers, and runs until a signal ends it.
int runSidecarHost(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    QStandardPaths::setTestModeEnabled(true);
    nodetool::app::quitOnTerminationSignals(app);
    QObject context;
    nt::server::requestSidecar(qEnvironmentVariable(kHostDataDir), &context,
                               [](const nt::server::SidecarEndpoint&, const QString& error) {
                                   if (!error.isEmpty()) {
                                       std::fprintf(stderr, "sidecar host: %s\n", qPrintable(error));
                                       QCoreApplication::exit(2);
                                       return;
                                   }
                                   std::printf("ready\n");
                                   std::fflush(stdout);
                               });
    return app.exec();
}

}  // namespace

class SidecarTest : public QObject {
    Q_OBJECT
    TestAssetCacheRoot m_cache;
    QTemporaryDir m_scratch;
    QString m_record;
    std::shared_ptr<nt::server::TimelineHost> m_host;
    // A new data folder for each case, so no owner of an earlier case holds its lock.
    std::unique_ptr<QTemporaryDir> m_data;

    // Opens a local host on a new folder and makes it the active host. With
    // `daemon` the daemon owns the folder, else the in-process store.
    bool openHost(bool daemon) {
        if (daemon) {
            qunsetenv("NODETOOL_DAEMON");
        } else {
            qputenv("NODETOOL_DAEMON", "0");
            // The in-process store opens an existing database file only.
            QFile database(QDir(dataDir()).filePath("nodetool.sqlite3"));
            if (!database.open(QIODevice::WriteOnly)) return false;
        }
        nt::server::LocalHostOptions options;
        options.dataDir = pathOf(dataDir());
        options.userId = "local-u";
        auto opened = nt::server::TimelineHost::openLocal(std::move(options));
        if (!opened) {
            qWarning("openLocal: %s", opened.error().message.c_str());
            return false;
        }
        m_host = std::move(opened).value();
        nt::server::setActiveTimelineHost(m_host);
        return m_host->appHost()->usesDaemon() == daemon;
    }

    QString dataDir() const { return QFileInfo(m_data->path()).canonicalFilePath(); }

    // Stores one generation with one attempt of `provider` whose
    // provider_status is `providerStatus` and whose next_check_at is
    // `nextCheckAt` (null when empty), through the daemon connection of the
    // open host. The submission was accepted, as every stored attempt's is.
    bool putGeneration(const char* providerStatus, const char* nextCheckAt = nullptr, const char* provider = "fal_ai") {
        const auto client = m_host->appHost()->daemonClient();
        if (!client) return false;
        const auto newId = [] { return QUuid::createUuid().toString(QUuid::Id128).toStdString(); };
        const std::string generation = newId();
        const nlohmann::json prediction = {{"id", generation}, {"provider", provider}, {"model", "fal-ai/video"},
                                           {"lifecycle_owner", "durable"}, {"status", "running"}, {"created_at", kCreated},
                                           {"parameters", {{"prompt", "a red fox"}}}};
        nlohmann::json attempt = {{"id", newId()}, {"generation_id", generation}, {"attempt_number", 1},
                                  {"provider", provider}, {"submission_status", "accepted"}, {"provider_status", providerStatus},
                                  {"created_at", kCreated}, {"updated_at", kCreated}};
        if (nextCheckAt) attempt["next_check_at"] = nextCheckAt;
        for (const auto& [kind, row] : {std::pair{"prediction", prediction}, std::pair{"generation_attempt", attempt}}) {
            auto put = client->call("rows.put", {{"kind", kind}, {"row", row}}).wait();
            if (!put) {
                qWarning("rows.put %s: %s", kind, put.error().message.c_str());
                return false;
            }
        }
        return true;
    }

    // Runs checkOpenGenerations on the open host and waits for its answer.
    std::optional<bool> checkAndWait(QObject& context) {
        std::optional<bool> open;
        if (!nt::server::checkOpenGenerations(*m_host, &context, [&open](bool answer) { open = answer; })) return std::nullopt;
        // The answer comes from the event loop, never inside the call.
        if (open) return std::nullopt;
        (void)QTest::qWaitFor([&open] { return open.has_value(); }, kStartWaitMs);
        return open;
    }

private slots:
    void initTestCase() {
        QStandardPaths::setTestModeEnabled(true);
        QVERIFY(m_scratch.isValid());
        qputenv("NT_SIDECAR_SCRIPT", QByteArray(NT_SIDECAR_STUB));
        qputenv("NODETOOL_TIMELINE_CACHE_DIR", QDir(m_scratch.path()).filePath("cache").toUtf8());
        // The daemon of this test gets a master key store with no answer, so no case reads the keychain.
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        qunsetenv("NODETOOL_SERVER_URL");
        qunsetenv("NODETOOL_LOCAL_DATASTORE");
        m_record = QDir(m_scratch.path()).filePath("record.json");
        qputenv("NT_SIDECAR_STUB_RECORD", m_record.toUtf8());
    }

    void init() {
        m_data = std::make_unique<QTemporaryDir>();
        QVERIFY(m_data->isValid());
        QFile::remove(m_record);
        qunsetenv("NT_SIDECAR_STUB_MODE");
    }

    void cleanup() {
        nt::server::stopSidecar();
        nt::server::setActiveTimelineHost(nullptr);
        if (m_host) {
            (void)m_host->shutdown();
            m_host.reset();
        }
        qunsetenv("NODETOOL_DAEMON");
        qunsetenv("NT_SIDECAR_STUB_MODE");
    }

    // The start passes a free port, a new token and the data folder, and
    // answers after GET /health returns 200. The token is in no log line.
    void startPassesPortTokenAndDataDir() {
        const QByteArray previousDaemon = qgetenv("NODETOOL_DAEMON_PATH");
        const auto restore = qScopeGuard([previousDaemon] { qputenv("NODETOOL_DAEMON_PATH", previousDaemon); });
        qputenv("NODETOOL_DAEMON_PATH", "/opt/nodetool/nodetool-daemon");
        QTemporaryDir data;
        QObject context;
        std::optional<nt::server::SidecarEndpoint> endpoint;
        QString error;
        nt::server::requestSidecar(data.path(), &context, [&](const nt::server::SidecarEndpoint& answer, const QString& failure) {
            endpoint = answer;
            error = failure;
        });
        QVERIFY(!endpoint);
        QTRY_VERIFY_WITH_TIMEOUT(endpoint.has_value(), kStartWaitMs);
        if (!endpoint) QFAIL("the sidecar did not answer");
        const nt::server::SidecarEndpoint first = *endpoint;
        QVERIFY2(error.isEmpty(), qPrintable(error));
        QVERIFY(nt::server::sidecarRunning());

        const QJsonObject record = readRecord(m_record);
        QCOMPARE(record.value("args").toArray(), sidecarArgs(data.path()));
        QCOMPARE(first.url, QUrl(QStringLiteral("http://127.0.0.1:%1").arg(record.value("port").toInt())));
        QVERIFY(record.value("port").toInt() > 0);
        QCOMPARE(record.value("tokenLength").toInt(), 64);
        QVERIFY(record.value("tokenIsHex64").toBool());
        QCOMPARE(first.token.size(), 64);
        QCOMPARE(record.value("daemonPath").toString(), QStringLiteral("/opt/nodetool/nodetool-daemon"));
        QVERIFY(!record.value("compileCache").toString().isEmpty());
        QVERIFY(record.value("healthRequests").toInt() >= 2);
        QVERIFY(!qEnvironmentVariableIsSet("NODETOOL_SIDECAR_TOKEN"));

        // A second call for the same folder reuses the running sidecar.
        std::optional<nt::server::SidecarEndpoint> again;
        nt::server::requestSidecar(data.path(), &context, [&](const nt::server::SidecarEndpoint& answer, const QString&) { again = answer; });
        QTRY_VERIFY(again.has_value());
        if (!again) QFAIL("the second call did not answer");
        const nt::server::SidecarEndpoint second = *again;
        QCOMPARE(second.url, first.url);
        QCOMPARE(second.token, first.token);

        QFile log(nt::server::sidecarLogPath());
        QVERIFY(log.open(QIODevice::ReadOnly));
        const QByteArray lines = log.readAll();
        QVERIFY(lines.contains("stub sidecar: listening on"));
        QVERIFY(!lines.contains(first.token.toUtf8()));

        nt::server::stopSidecar();
        QVERIFY(!nt::server::sidecarRunning());
    }

    // A sidecar that stops listening and then exits on its own, as after its
    // daemon link gave up, is replaced: the retry of the next call starts a new
    // sidecar instead of sending to the closed port again.
    void exitedSidecarIsReplaced() {
        const QByteArray previousDaemon = qgetenv("NODETOOL_DAEMON_PATH");
        const auto restore = qScopeGuard([previousDaemon] {
            qputenv("NODETOOL_DAEMON_PATH", previousDaemon);
            qunsetenv("NT_SIDECAR_STUB_TRPC");
        });
        qputenv("NODETOOL_DAEMON_PATH", "/opt/nodetool/nodetool-daemon");
        const QString routes = QDir(m_scratch.path()).filePath("trpc.json");
        QFile file(routes);
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write(R"({"stub.echo":"ok"})");
        file.close();
        qputenv("NT_SIDECAR_STUB_TRPC", routes.toUtf8());
        QTemporaryDir data;
        const QString dir = QFileInfo(data.path()).absoluteFilePath();
        const auto resolver = nodetool::app::sidecarResolver(dir.toStdString());

        QCOMPARE(textOf(trpcAndWait(*resolver, "stub.echo", false)), QStringLiteral("\"ok\""));
        const int firstPid = readRecord(m_record).value("pid").toInt();
        const auto before = nt::server::readySidecar(dir);
        QVERIFY(before.has_value());
        if (!before) QFAIL("no sidecar endpoint");
        const QString firstToken = before->token;

        // The stub stops listening and exits 1.5 s later.
        QCOMPARE(textOf(trpcAndWait(*resolver, "stub.exit", true)), QStringLiteral("null"));
        QVERIFY(nt::server::sidecarRunning());

        // The next call meets the closed port. Its retry reaches a new sidecar.
        QCOMPARE(textOf(trpcAndWait(*resolver, "stub.echo", false)), QStringLiteral("\"ok\""));
        QVERIFY(readRecord(m_record).value("pid").toInt() != firstPid);
        const auto after = nt::server::readySidecar(dir);
        QVERIFY(after.has_value());
        if (!after) QFAIL("no sidecar endpoint after the replacement");
        QVERIFY(after->token != firstToken);
    }

    // The provider tools of a local project go to the sidecar's MCP
    // endpoint. The first message starts the sidecar and carries its bearer
    // token and the session headers. A refused token, as of an earlier
    // start, is sent once more.
    void mcpReachesTheSidecar() {
        const QByteArray previousDaemon = qgetenv("NODETOOL_DAEMON_PATH");
        const auto restore = qScopeGuard([previousDaemon] {
            qputenv("NODETOOL_DAEMON_PATH", previousDaemon);
            qunsetenv("NT_SIDECAR_STUB_REFUSE_FIRST");
        });
        qputenv("NODETOOL_DAEMON_PATH", "/opt/nodetool/nodetool-daemon");
        qputenv("NT_SIDECAR_STUB_REFUSE_FIRST", "1");
        QTemporaryDir data;
        const QString dir = QFileInfo(data.path()).absoluteFilePath();
        const auto resolver = nodetool::app::sidecarResolver(dir.toStdString());
        QVERIFY(!resolver->ready().has_value());

        const auto answered = mcpAndWait(*resolver, {R"({"jsonrpc":"2.0","id":7,"method":"tools/list"})", "s-1", "2025-06-18"});
        QVERIFY2(answered.has_value(), "no answer");
        if (!answered) QFAIL("no answer");
        QVERIFY2(answered->has_value(), answered->has_value() ? "" : answered->error().message.c_str());
        QCOMPARE(answered->value().status, 200);
        QCOMPARE(answered->value().sessionId, std::string("stub-session"));
        QCOMPARE(answered->value().body, std::string(R"({"jsonrpc":"2.0","id":7,"result":{"echo":"tools/list"}})"));
        const QJsonArray seen = readRecord(m_record).value("mcp").toArray();
        QCOMPARE(seen.size(), 2);
        for (const auto& entry : seen) {
            QCOMPARE(entry.toObject().value("method").toString(), QStringLiteral("POST"));
            QVERIFY(entry.toObject().value("bearer").toBool());
            QCOMPARE(entry.toObject().value("rpc").toString(), QStringLiteral("tools/list"));
            QCOMPARE(entry.toObject().value("session").toString(), QStringLiteral("s-1"));
        }
    }

    // The sidecar ends with the app that started it. SIGTERM and SIGINT are a
    // normal quit, whose aboutToQuit stops the sidecar with SIGTERM. After
    // SIGKILL nothing in the app runs, and the sidecar exits when its stdin
    // pipe closes.
    void sidecarEndsWithApp_data() {
#if defined(Q_OS_WIN)
        QSKIP("POSIX signals only");
#else
        QTest::addColumn<int>("signalNumber");
        QTest::addColumn<bool>("quits");
        QTest::addColumn<QString>("ended");
        QTest::newRow("SIGTERM") << int(SIGTERM) << true << QStringLiteral("SIGTERM");
        QTest::newRow("SIGINT") << int(SIGINT) << true << QStringLiteral("SIGTERM");
        QTest::newRow("SIGKILL") << int(SIGKILL) << false << QStringLiteral("stdin");
#endif
    }

    void sidecarEndsWithApp() {
#if !defined(Q_OS_WIN)
        QFETCH(int, signalNumber);
        QFETCH(bool, quits);
        QFETCH(QString, ended);
        QTemporaryDir data;
        QProcess app;
        QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
        env.insert(QString::fromLatin1(kHostDataDir), data.path());
        env.insert(QStringLiteral("NODETOOL_DAEMON_PATH"), QStringLiteral("/opt/nodetool/nodetool-daemon"));
        app.setProcessEnvironment(env);
        app.setProcessChannelMode(QProcess::ForwardedErrorChannel);
        qint64 sidecar = 0;
        const auto cleanup = qScopeGuard([&app, &sidecar] {
            if (app.state() != QProcess::NotRunning) {
                app.kill();
                app.waitForFinished();
            }
            // A sidecar that outlived its app in a failing run.
            if (sidecar > 0 && processRuns(sidecar)) ::kill(static_cast<pid_t>(sidecar), SIGKILL);
        });
        app.start(QCoreApplication::applicationFilePath(), {});
        QVERIFY2(app.waitForStarted(), qPrintable(app.errorString()));
        QByteArray output;
        (void)QTest::qWaitFor([&app, &output] {
            output += app.readAllStandardOutput();
            return output.contains("ready\n") || app.state() == QProcess::NotRunning;
        }, kStartWaitMs);
        QVERIFY2(output.contains("ready\n"), output.constData());
        const QJsonObject started = readRecord(m_record);
        sidecar = started.value("pid").toInteger();
        QVERIFY(sidecar > 0);
        QVERIFY(processRuns(sidecar));

        QCOMPARE(::kill(static_cast<pid_t>(app.processId()), signalNumber), 0);
        QVERIFY(app.waitForFinished(15000));
        if (quits) {
            QCOMPARE(app.exitStatus(), QProcess::NormalExit);
            QCOMPARE(app.exitCode(), 0);
        } else {
            QCOMPARE(app.exitStatus(), QProcess::CrashExit);
        }
        QTRY_VERIFY_WITH_TIMEOUT(!processRuns(sidecar), 5000);
        QCOMPARE(readRecord(m_record).value("ended").toString(), ended);
        QCOMPARE(started.value("args").toArray(), sidecarArgs(data.path()));
#endif
    }

    // Opening a local timeline and binding the features starts nothing (R3).
    void nothingStartsBeforeFirstCall() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QVERIFY(openHost(true));
        TimelineModel timeline;
        QVERIFY(loadTimeline(timeline));
        GenerationController controller(m_cache.root());
        controller.setTimeline(&timeline);
        AssistantSession session;
        session.setTimeline(&timeline);
        QTest::qWait(500);
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));

        controller.open();
        QTRY_VERIFY_WITH_TIMEOUT(controller.ready(), kStartWaitMs);
        QVERIFY(nt::server::sidecarRunning());
        QCOMPARE(readRecord(m_record).value("args").toArray(), sidecarArgs(dataDir()));
    }

    // A sidecar that exits during its start reaches the feature with the log path.
    void startFailureReachesFeature() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QVERIFY(openHost(true));
        qputenv("NT_SIDECAR_STUB_MODE", "exit");
        TimelineModel timeline;
        QVERIFY(loadTimeline(timeline));
        GenerationController controller(m_cache.root());
        controller.setTimeline(&timeline);
        controller.open();
        QTRY_VERIFY_WITH_TIMEOUT(!controller.error().isEmpty(), kStartWaitMs);
        QVERIFY2(controller.error().contains(nt::server::sidecarLogPath()), qPrintable(controller.error()));
        QVERIFY2(controller.error().contains(QStringLiteral("exited with code 3")), qPrintable(controller.error()));
        QVERIFY(!controller.ready());
        QVERIFY(!nt::server::sidecarRunning());
        QFile log(nt::server::sidecarLogPath());
        QVERIFY(log.open(QIODevice::ReadOnly));
        QVERIFY(log.readAll().contains("stub sidecar: the start fails on purpose"));
    }

    // A local GenerationController sends generate_media to the sidecar with the bearer token.
    void localGenerationSendsBearer() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QVERIFY(openHost(true));
        TimelineModel timeline;
        QVERIFY(loadTimeline(timeline));
        GenerationController controller(m_cache.root());
        controller.setTimeline(&timeline);
        controller.open();
        QTRY_VERIFY_WITH_TIMEOUT(controller.ready(), kStartWaitMs);
        controller.submit("video", "test", "model", "a red fox in the snow", 2, "16:9", "720p", {}, {}, 0);
        QVERIFY2(controller.error().isEmpty(), qPrintable(controller.error()));
        QTRY_VERIFY_WITH_TIMEOUT(sawCommand(readRecord(m_record), "generate_media"), 10000);
        const QJsonObject record = readRecord(m_record);
        QVERIFY(sawCommand(record, "set_mode"));
        const auto upgrades = record.value("upgrades").toArray();
        QCOMPARE(upgrades.size(), 1);
        QCOMPARE(upgrades.first().toObject().value("path").toString(), QStringLiteral("/ws"));
        QVERIFY(upgrades.first().toObject().value("bearerMatches").toBool());
    }

    // A take switch in a local timeline reaches the sidecar with the form
    // closed: its take mark starts the sidecar and shows no error.
    void takeSwitchReachesSidecar() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QVERIFY(openHost(true));
        const auto parsed = nt::parseTimelineJson(
            R"({"id":"timeline","name":"Test","fps":30,"width":1280,"height":720,"durationMs":0,)"
            R"("tracks":[{"id":"track","name":"Audio","type":"audio","index":0,"visible":true,"locked":false}],)"
            R"("clips":[{"id":"clip","trackId":"track","name":"sound","startMs":0,"durationMs":4000,"mediaType":"audio",)"
            R"("sourceType":"generated","currentAssetId":"original","activeTakeId":"baseline","status":"generated","locked":false,)"
            R"("versions":[{"id":"baseline","assetId":"original","status":"success","durationMs":4000},)"
            R"({"id":"take","assetId":"generated","status":"success","durationMs":4000,"requestId":"take-request"}]}],"markers":[]})");
        QVERIFY2(parsed.timeline.has_value(), qPrintable(parsed.error));
        TimelineModel timeline;
        timeline.setTimeline(*parsed.timeline);
        GenerationController controller(m_cache.root());
        controller.setTimeline(&timeline);
        QTest::qWait(200);
        QVERIFY(!nt::server::sidecarRunning());
        auto clips = timeline.clipsJson();  // json-boundary: applyTake and commitEdit take JSON clip arrays
        const auto applied = nt::ai::applyTake(clips.first().toObject(), "take");
        QVERIFY2(applied.error.isEmpty(), qPrintable(applied.error));
        clips.replace(0, applied.clip);
        timeline.commitEdit("Switch take", timeline.clipsJson(), clips);  // json-boundary: commitEdit takes before/after JSON arrays
        QTRY_VERIFY_WITH_TIMEOUT(sawCommand(readRecord(m_record), "attach_generation"), kStartWaitMs);
        QVERIFY(nt::server::sidecarRunning());
        QVERIFY2(controller.error().isEmpty(), qPrintable(controller.error()));
    }

    // Chat and ACE-Step setup require the server. Review reads cast from
    // the local host, so none of these operations starts a sidecar.
    void keptRefusalsStillRefuse() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QVERIFY(openHost(true));
        TimelineModel timeline;
        QVERIFY(loadTimeline(timeline));

        AssistantSession session;
        session.setTimeline(&timeline);
        QVERIFY(!session.connectServer());
        QCOMPARE(session.error(), QStringLiteral("Open a server timeline to use the assistant."));

        ProductionReview review(m_cache.root());
        review.setTimeline(&timeline);
        const QJsonObject shot{{"id", "shot"}, {"action", "A fox runs"}, {"entity_ids", QJsonArray{"entity"}}};
        const QJsonObject board{{"id", "board"}, {"updatedAt", "2026-12-01T00:00:00.000Z"},
            {"document", QJsonObject{{"entityIds", QJsonArray{"entity"}}, {"shots", QJsonArray{shot}}}}};
        QVERIFY(review.reviewShot(board, "shot", "image", QJsonObject{{"provider", "test"}, {"id", "model"}}));
        QTRY_VERIFY_WITH_TIMEOUT(!review.busy(), kStartWaitMs);
        QVERIFY2(review.error().contains("entity"), qPrintable(review.error()));
        QCOMPARE(review.summary().value("unresolvedEntityIds").toList(), QVariantList{"entity"});

        MusicSetupModel setup;
        setup.refresh();
        QCOMPARE(setup.state(), QStringLiteral("offline"));

        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));
    }

    // With the in-process owner, the features refuse: the sidecar needs the daemon.
    void inProcessOwnerRefuses() {
        QVERIFY(openHost(false));
        TimelineModel timeline;
        QVERIFY(loadTimeline(timeline));
        GenerationController controller(m_cache.root());
        controller.setTimeline(&timeline);
        controller.open();
        QTRY_VERIFY(!controller.error().isEmpty());
        QVERIFY2(controller.error().contains(QStringLiteral("needs the NodeTool daemon")), qPrintable(controller.error()));
        QVERIFY(!controller.ready());
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));
    }

    // An attempt whose provider has not finished starts the sidecar after the
    // open (sidecar.md 4.4). The first AI call then uses that sidecar.
    void openAttemptStartsSidecar() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QTest::failOnWarning(QRegularExpression(QStringLiteral("unfinished generations|sidecar for recovery")));
        QVERIFY(openHost(true));
        QVERIFY(putGeneration("succeeded"));
        QVERIFY(putGeneration("queued"));
        QObject context;
        QCOMPARE(checkAndWait(context), std::optional<bool>(true));
        QTRY_VERIFY_WITH_TIMEOUT(nt::server::sidecarRunning() && readRecord(m_record).value("healthRequests").toInt() > 0,
                                 kStartWaitMs);
        const QJsonObject started = readRecord(m_record);
        QCOMPARE(started.value("args").toArray(), sidecarArgs(dataDir()));

        TimelineModel timeline;
        QVERIFY(loadTimeline(timeline));
        GenerationController controller(m_cache.root());
        controller.setTimeline(&timeline);
        controller.open();
        QTRY_VERIFY_WITH_TIMEOUT(controller.ready(), kStartWaitMs);
        QCOMPARE(readRecord(m_record).value("pid").toInt(), started.value("pid").toInt());
    }

    // With no attempt, and with attempts whose provider finished, the daemon
    // answers and nothing starts.
    void finishedAttemptsStartNothing() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QTest::failOnWarning(QRegularExpression(QStringLiteral("unfinished generations|sidecar for recovery")));
        QVERIFY(openHost(true));
        QObject context;
        QCOMPARE(checkAndWait(context), std::optional<bool>(false));

        for (const char* status : {"succeeded", "failed", "cancelled", "unresolved"}) QVERIFY(putGeneration(status));
        QCOMPARE(checkAndWait(context), std::optional<bool>(false));
        QTest::qWait(300);
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));
    }

    // The sidecar's recovery polls fal attempts only (listDueGenerationAttempts
    // of packages/daemon-store). The unfinished attempts of another provider,
    // and their outputs, start nothing.
    void unpolledAttemptsStartNothing() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QTest::failOnWarning(QRegularExpression(QStringLiteral("unfinished generations|sidecar for recovery")));
        QVERIFY(openHost(true));
        QVERIFY(putGeneration("unknown", nullptr, "comfy_cloud"));
        QVERIFY(putGeneration("running", nullptr, "comfy_cloud"));
        QVERIFY(putGeneration("succeeded", "2026-12-06T10:05:00.000Z", "comfy_cloud"));
        QObject context;
        QCOMPARE(checkAndWait(context), std::optional<bool>(false));
        QTest::qWait(300);
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));
    }

    // A succeeded attempt starts nothing while its next_check_at is null, and
    // starts the sidecar once it is set: the save of its output is still due.
    void dueOutputStartsSidecar() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QTest::failOnWarning(QRegularExpression(QStringLiteral("unfinished generations|sidecar for recovery")));
        QVERIFY(openHost(true));
        QVERIFY(putGeneration("succeeded"));
        QObject context;
        QCOMPARE(checkAndWait(context), std::optional<bool>(false));
        QTest::qWait(300);
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));

        QVERIFY(putGeneration("succeeded", "2026-12-06T10:05:00.000Z"));
        QCOMPARE(checkAndWait(context), std::optional<bool>(true));
        QTRY_VERIFY_WITH_TIMEOUT(nt::server::sidecarRunning() && readRecord(m_record).value("healthRequests").toInt() > 0,
                                 kStartWaitMs);
        QCOMPARE(readRecord(m_record).value("args").toArray(), sidecarArgs(dataDir()));
    }

    // A server project and an in-process owner send no list and start nothing.
    void serverProjectStartsNothing() {
        nt::server::RemoteHostOptions options;
        options.baseUrl = QUrl(QStringLiteral("http://127.0.0.1:9"));
        auto opened = nt::server::TimelineHost::openRemote(std::move(options));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        const auto remote = std::move(opened).value();
        QObject context;
        bool answered = false;
        QVERIFY(!nt::server::checkOpenGenerations(*remote, &context, [&answered](bool) { answered = true; }));
        (void)remote->shutdown();

        QVERIFY(openHost(false));
        QVERIFY(!nt::server::checkOpenGenerations(*m_host, &context, [&answered](bool) { answered = true; }));
        QTest::qWait(300);
        QVERIFY(!answered);
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));
    }
};

int main(int argc, char** argv) {
    if (qEnvironmentVariableIsSet(kHostDataDir)) return runSidecarHost(argc, argv);
    QCoreApplication app(argc, argv);
    SidecarTest test;
    QTEST_SET_MAIN_SOURCE_PATH
    return QTest::qExec(&test, argc, argv);
}

#include "tst_sidecar.moc"
