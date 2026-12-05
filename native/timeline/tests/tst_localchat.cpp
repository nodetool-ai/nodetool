// Local mode with no Node process and no server: one chat turn runs through
// the Host provider guest against a fake vendor, calls a timeline host tool,
// and a second process on the same data folder reads the thread back.
#include "chat/LocalChat.h"
#include "chat/TimelineChatHost.h"
#include "fake_vendor_server.h"
#include "model/MessageModel.h"
#include "runtime/ChatSession.h"
#include "test_app/TestAppSettings.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/datastore/datastore.h>

#include <QElapsedTimer>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QTemporaryDir>
#include <QtTest>

#include <cstdio>
#include <filesystem>
#include <optional>

namespace {
namespace fs = std::filesystem;
constexpr auto kReadEnv = "NT_LOCALCHAT_READ_DIR";

bool loopbackHttp(const std::string& url) { return url.starts_with("http://127.0.0.1:"); }
bool anyAddress(const sockaddr*) { return true; }

fs::path fsPath(const QString& path) { return fs::path(path.toStdString()); }

// Opens the local host of `dataDir` as the app does, with a key store in
// memory in place of the keychain. The first open makes the database.
nodetool::Result<std::shared_ptr<nodetool::app::AppHost>> openHost(const QString& dataDir) {
    const fs::path dir = fsPath(dataDir);
    std::error_code error;
    fs::create_directories(dir, error);
    if (!fs::is_regular_file(dir / "nodetool.sqlite3", error)) {
        nodetool::datastore::DatastoreOptions migrate;
        migrate.dataDir = dir;
        migrate.database = dir / "nodetool.sqlite3";
        migrate.writeModuleDir = NODETOOL_SERVICE_MODULE_DIR;
        migrate.userId = "1";
        migrate.appName = "tst-localchat";
        migrate.projectFolders = {dir};
        if (auto migrated = nodetool::datastore::Datastore::migrateDatabase(migrate); !migrated) {
            return migrated.error();
        }
    }
    nodetool::app::LocalOptions options;
    options.dataDir = dir;
    options.writeModuleDir = NODETOOL_SERVICE_MODULE_DIR;
    options.readModuleDir = NODETOOL_READ_MODULE_DIR;
    options.appName = "tst-localchat";
    options.secretItems = nodetool::secrets::memoryItems();
    (void)options.secretItems->write("OPENAI_API_KEY", "sk-test-chat");
    options.knownSecretNames = {"OPENAI_API_KEY"};
    return nodetool::app::AppHost::openLocal(std::move(options));
}

// One backend call, waited for on the GUI thread.
std::optional<QJsonObject> callBackend(nt::chat::HostProviderChatBackend& backend, const QString& procedure,
                                       const QJsonObject& input) {
    std::optional<QJsonObject> answer;
    QString failure;
    backend.call(procedure, input, [&](const QJsonValue& result, const QString& error) {
        answer = result.toObject();
        failure = error;
    });
    QElapsedTimer timer;
    timer.start();
    while (!answer && timer.elapsed() < 30000) {
        QCoreApplication::processEvents(QEventLoop::AllEvents, 20);
    }
    if (!failure.isEmpty()) {
        std::fprintf(stderr, "%s: %s\n", qPrintable(procedure), qPrintable(failure));
        return std::nullopt;
    }
    return answer;
}

// The second process: opens the folder again and prints its threads, each
// with its messages, as one JSON line.
int readBack(const QString& dataDir) {
    auto opened = openHost(dataDir);
    if (!opened) {
        std::fprintf(stderr, "open: %s\n", opened.error().message.c_str());
        return 2;
    }
    const auto host = std::move(opened).value();
    int status = 0;
    {
        const auto backend = nt::chat::openLocalChatBackend(*host);
        if (!backend) { return 3; }
        const auto listed = callBackend(*backend, "threads.list", {{"limit", 100}});
        if (!listed) { return 4; }
        QJsonArray threads;
        for (const auto row : listed->value("threads").toArray()) {
            auto thread = row.toObject();
            const auto messages = callBackend(*backend, "messages.list", {{"thread_id", thread["id"]}, {"limit", 100}});
            if (!messages) {
                status = 5;
                break;
            }
            thread["messages"] = messages->value("messages");
            threads.append(thread);
        }
        std::fprintf(stdout, "%s\n", QJsonDocument(threads).toJson(QJsonDocument::Compact).constData());
        std::fflush(stdout);
    }
    (void)host->shutdown();
    return status;
}
}  // namespace

// GUI thread only.
class LocalChatTest : public QObject {
    Q_OBJECT
    QTemporaryDir m_settingsDir;

private slots:
    void initTestCase() {
        QVERIFY(m_settingsDir.isValid());
        nt::chat::isolateTestAppSettings(m_settingsDir.path());
    }

    void turnCallsATimelineToolAndASecondProcessReadsTheThread() {
        QTemporaryDir data;
        QVERIFY(data.isValid());
        const QString dataDir = data.filePath("local");
        fake_vendor::Server openai(fake_vendor::Dialect::OpenAI);

        TimelineModel model;
        PlaybackClock clock;
        nt::chat::TimelineChatHost chatHost(model, clock);
        const auto timelineId = chatHost.context().value("timeline_id").toString();
        const QJsonObject args{{"timeline_id", timelineId}, {"timeMs", 1250}, {"label", "Beat"}};
        openai.addAgentScenario("SCENARIO:add-marker", "ui_timeline_add_marker",
                                QJsonDocument(args).toJson(QJsonDocument::Compact).toStdString());

        auto opened = openHost(dataDir);
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        const auto host = std::move(opened).value();
        QVERIFY(host->isLocal());
        QVERIFY(host->session() == nullptr);  // no server
        QString threadId;
        {
            nodetool::ProviderOptions options;
            options.baseUrls = {{"openai", openai.origin()}};
            options.publicPolicy = {"http,https", loopbackHttp, anyAddress};
            const auto backend = nt::chat::openLocalChatBackend(*host, std::move(options));
            QVERIFY(backend != nullptr);
            QCOMPARE(backend->openError(), QString());

            // The wiring of the app's chat block: the session gets the
            // timeline tools and runs each call on the chat host.
            nt::chat::ChatSession session;
            session.setHostTools(nt::chat::TimelineChatHost::tools());
            session.setProperty("hostContext", chatHost.context());
            QStringList called;
            connect(&session, &nt::chat::ChatSession::hostToolRequested, &chatHost,
                    [&](const QString& id, const QString& name, const QVariantMap& toolArgs) {
                        called.append(name);
                        const auto result = chatHost.execute(name, toolArgs);
                        session.completeHostTool(id, result, result.value("error").toString());
                    });
            session.connectToBackend(backend.get());
            // The store answers in order: this list ends after the session's own.
            const auto stored = callBackend(*backend, "threads.list", {{"limit", 100}});
            QVERIFY(stored.has_value());
            QCOMPARE(stored->value("threads").toArray().size(), 0);
            session.createThread();
            QTRY_VERIFY_WITH_TIMEOUT(!session.selectedThreadId().isEmpty(), 30000);
            threadId = session.selectedThreadId();
            session.setProvider("openai");
            session.setModel("gpt-5-fake-a");
            session.setDraft("SCENARIO:add-marker");
            session.send();
            QTRY_VERIFY_WITH_TIMEOUT(session.turnStatus() == "idle" || session.turnStatus() == "error", 60000);
            QVERIFY2(session.turnStatus() == "idle", qPrintable(session.error()));
            QCOMPARE(called, QStringList{"ui_timeline_add_marker"});
            QCOMPARE(model.markers().size(), 1);
            QTRY_VERIFY_WITH_TIMEOUT(!backend->storing(), 30000);
        }
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);

        QProcess reader;
        auto env = QProcessEnvironment::systemEnvironment();
        env.insert(kReadEnv, dataDir);
        reader.setProcessEnvironment(env);
        reader.start(QCoreApplication::applicationFilePath(), QStringList{});
        QVERIFY(reader.waitForFinished(60000));
        const auto errors = reader.readAllStandardError();
        QVERIFY2(reader.exitStatus() == QProcess::NormalExit && reader.exitCode() == 0, errors.constData());
        const auto lines = reader.readAllStandardOutput().trimmed().split('\n');
        const auto threads = QJsonDocument::fromJson(lines.last()).array();
        QCOMPARE(threads.size(), 1);
        const auto thread = threads[0].toObject();
        QCOMPARE(thread["id"].toString(), threadId);
        // Oldest first: the user message, the tool call, the tool result, the reply.
        const auto messages = thread["messages"].toArray();
        QCOMPARE(messages.size(), 4);
        QCOMPARE(messages[0].toObject()["role"].toString(), QString("user"));
        const auto call = messages[1].toObject();
        QCOMPARE(call["role"].toString(), QString("assistant"));
        QCOMPARE(call["tool_calls"].toArray()[0].toObject()["name"].toString(), QString("ui_timeline_add_marker"));
        const auto toolResult = messages[2].toObject();
        QCOMPARE(toolResult["role"].toString(), QString("tool"));
        QVERIFY(toolResult["content"].toString().contains("Beat"));
        QCOMPARE(messages[3].toObject()["role"].toString(), QString("assistant"));
        QVERIFY(!messages[3].toObject()["content"].toString().isEmpty());
    }
};

int main(int argc, char** argv) {
    QGuiApplication app(argc, argv);
    if (const auto dir = qEnvironmentVariable(kReadEnv); !dir.isEmpty()) {
        return readBack(dir);
    }
    LocalChatTest test;
    return QTest::qExec(&test, argc, argv);
}
#include "tst_localchat.moc"
