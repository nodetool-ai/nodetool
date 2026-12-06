// Local mode with no Node process and no server: one chat turn runs through
// the Host provider guest against a fake vendor, calls a host tool,
// and a second process on the same data folder reads the thread back. One
// case stores the thread in the datastore of the process, the other through
// nodetool-daemon (rows.write.v1), where the second process reads it from the
// same daemon.
#include "local/LocalChat.h"
#include "fake_vendor_server.h"
#include "model/MessageModel.h"
#include "runtime/ChatSession.h"
#include "test_app/TestAppSettings.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/daemon/client.h>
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
#include <exception>
#include <filesystem>
#include <optional>

namespace {
namespace fs = std::filesystem;
constexpr auto kReadEnv = "NT_LOCALCHAT_READ_DIR";
// "daemon": the reading process opens the folder through nodetool-daemon.
constexpr auto kOwnerEnv = "NT_LOCALCHAT_OWNER";
using nodetool::app::LocalOwner;

bool loopbackHttp(const std::string& url) { return url.starts_with("http://127.0.0.1:"); }
bool anyAddress(const sockaddr*) { return true; }

fs::path fsPath(const QString& path) { return fs::path(path.toStdString()); }

// The host tool of the turn, as an app such as the timeline advertises its own.
constexpr auto kToolName = "ui_test_add_marker";
QVariantList hostTools() {
    const QVariantMap properties{{"timeMs", QVariantMap{{"type", "number"}}}, {"label", QVariantMap{{"type", "string"}}}};
    return {QVariantMap{{"name", kToolName},
                        {"description", "Add a marker at a time in milliseconds."},
                        {"parameters", QVariantMap{{"type", "object"},
                                                   {"properties", properties},
                                                   {"required", QStringList{"timeMs"}},
                                                   {"additionalProperties", false}}}}};
}

// Opens the local host of `dataDir` as the app does, with a key store in
// memory in place of the keychain. The first open makes the database.
nodetool::Result<std::shared_ptr<nodetool::app::AppHost>> openHost(const QString& dataDir, LocalOwner owner) {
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
    options.owner = owner;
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
int readBack(const QString& dataDir, LocalOwner owner) {
    auto opened = openHost(dataDir, owner);
    if (!opened) {
        std::fprintf(stderr, "open: %s\n", opened.error().message.c_str());
        return 2;
    }
    const auto host = std::move(opened).value();
    if (host->usesDaemon() != (owner == LocalOwner::Daemon)) { return 6; }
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

    void turnCallsAHostToolAndASecondProcessReadsTheThread() { runTurn(LocalOwner::InProcess); }

    // Gap G2 of the daemon plan: the same turn with nodetool-daemon as the
    // owner of the database. No datastore opens in this process.
    void daemonTurnCallsAHostToolAndASecondProcessReadsTheThread() {
        // The daemon owns the secrets (daemon.md D9). With this variable it
        // reads no key store, so the test touches no keychain. The daemon
        // and the reading process inherit it.
        qputenv("SECRETS_MASTER_KEY", "tst-localchat-master-key");
        runTurn(LocalOwner::Daemon);
    }

private:
    void runTurn(LocalOwner owner) {
        QTemporaryDir data;
        QVERIFY(data.isValid());
        const QString dataDir = data.filePath("local");
        fake_vendor::Server openai(fake_vendor::Dialect::OpenAI);

        const QJsonObject args{{"timeMs", 1250}, {"label", "Beat"}};
        openai.addAgentScenario("SCENARIO:add-marker", kToolName,
                                QJsonDocument(args).toJson(QJsonDocument::Compact).toStdString());

        auto opened = openHost(dataDir, owner);
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        const auto host = std::move(opened).value();
        QVERIFY(host->isLocal());
        QVERIFY(host->session() == nullptr);  // no server
        QCOMPARE(host->usesDaemon(), owner == LocalOwner::Daemon);
        QCOMPARE(host->datastore() == nullptr, owner == LocalOwner::Daemon);
        const fs::path database = host->databasePath();
        if (owner == LocalOwner::Daemon) {
            // LocalOptions::secretItems is the store of the in-process owner only.
            const auto stored = host->secrets()->set("OPENAI_API_KEY", "sk-test-chat").wait();
            QVERIFY2(stored.has_value(), stored ? "" : stored.error().message.c_str());
            // The provider reads the key from the daemon on a worker thread.
            const auto read = host->daemonClient()->call("secrets.get", {{"name", "OPENAI_API_KEY"}}).wait();
            QVERIFY2(read.has_value(), read ? "" : read.error().message.c_str());
            QVERIFY2(read.value().result.value("value", std::string()) == "sk-test-chat", read.value().result.dump().c_str());
        }
        QString threadId;
        {
            nodetool::ProviderOptions options;
            options.baseUrls = {{"openai", openai.origin()}};
            options.publicPolicy = {"http,https", loopbackHttp, anyAddress};
            const auto backend = nt::chat::openLocalChatBackend(*host, std::move(options));
            QVERIFY(backend != nullptr);
            QCOMPARE(backend->openError(), QString());

            // The wiring of an app's chat block: the session gets the host
            // tools and the app runs each call.
            nt::chat::ChatSession session;
            session.setHostTools(hostTools());
            QStringList called;
            QVariantList markers;
            connect(&session, &nt::chat::ChatSession::hostToolRequested, this,
                    [&](const QString& id, const QString& name, const QVariantMap& toolArgs) {
                        called.append(name);
                        markers.append(toolArgs);
                        const QVariantMap result{{"ok", true}, {"marker", toolArgs}};
                        session.completeHostTool(id, result, QString());
                    });
            session.connectToBackend(backend.get());
            // The store answers in order: this list ends after the session's own.
            const auto stored = callBackend(*backend, "threads.list", {{"limit", 100}});
            if (!stored.has_value()) {
                QFAIL("threads.list did not answer");
            }
            QCOMPARE(stored->value("threads").toArray().size(), 0);
            session.createThread();
            QTRY_VERIFY_WITH_TIMEOUT(!session.selectedThreadId().isEmpty(), 30000);
            threadId = session.selectedThreadId();
            session.setProvider("openai");
            session.setModel("gpt-5-fake-a");
            session.setDraft("SCENARIO:add-marker");
            // A send while the new thread still loads its stored history is
            // refused and keeps the draft, so the send repeats until it is taken.
            QTRY_VERIFY_WITH_TIMEOUT((session.send(), session.draft().isEmpty()), 30000);
            // The turn starts after the stored user message, so "idle" alone
            // can be the state before it. The tool call shows the turn ran.
            if (!QTest::qWaitFor([&] { return !called.isEmpty() || session.turnStatus() == "error"; }, 60000)) {
                const auto state = QStringLiteral("status %1, error '%2', %3 messages, %4 provider requests")
                                       .arg(session.turnStatus(), session.error())
                                       .arg(session.messages()->rowCount())
                                       .arg(openai.requests().size());
                QFAIL(qPrintable(state));
            }
            QTRY_VERIFY_WITH_TIMEOUT(session.turnStatus() == "idle" || session.turnStatus() == "error", 60000);
            QVERIFY2(session.turnStatus() == "idle", qPrintable(session.error()));
            if (called.isEmpty()) {
                // The provider requests, so a turn with no tool call shows where it stopped.
                for (const auto& request : openai.requests()) {
                    qWarning().noquote() << "provider request" << QString::fromStdString(request.path)
                                         << QString::fromStdString(request.body).left(600);
                }
            }
            QCOMPARE(called, QStringList{kToolName});
            QCOMPARE(markers.size(), 1);
            QCOMPARE(markers[0].toMap().value("label").toString(), QString("Beat"));
            QTRY_VERIFY_WITH_TIMEOUT(!backend->storing(), 30000);
        }
        QCOMPARE(host->shutdown(), nodetool::ShutdownStatus::Complete);

        QProcess reader;
        auto env = QProcessEnvironment::systemEnvironment();
        env.insert(kReadEnv, dataDir);
        env.insert(kOwnerEnv, owner == LocalOwner::Daemon ? "daemon" : "process");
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
        QCOMPARE(call["tool_calls"].toArray()[0].toObject()["name"].toString(), QString(kToolName));
        const auto toolResult = messages[2].toObject();
        QCOMPARE(toolResult["role"].toString(), QString("tool"));
        QVERIFY(toolResult["content"].toString().contains("Beat"));
        QCOMPARE(messages[3].toObject()["role"].toString(), QString("assistant"));
        QVERIFY(!messages[3].toObject()["content"].toString().isEmpty());
        if (owner == LocalOwner::Daemon) { stopDaemon(database); }
    }

    // Ends the daemon of `database`, so the data folder can be removed.
    static void stopDaemon(const fs::path& database) {
        nodetool::daemon::ConnectOptions connect;
        connect.database = database;
        connect.appName = "tst-localchat";
        connect.startOnDemand = false;
        auto client = nodetool::daemon::Client::connect(std::move(connect));
        QVERIFY2(client.has_value(), "the daemon still serves the folder after both processes");
        QVERIFY(client.value()->call("daemon.stop").wait().has_value());
        (void)client.value()->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    }
};

int main(int argc, char** argv) {
    try {
        QGuiApplication app(argc, argv);
        if (const auto dir = qEnvironmentVariable(kReadEnv); !dir.isEmpty()) {
            const bool daemon = qEnvironmentVariable(kOwnerEnv) == QLatin1String("daemon");
            return readBack(dir, daemon ? LocalOwner::Daemon : LocalOwner::InProcess);
        }
        LocalChatTest test;
        return QTest::qExec(&test, argc, argv);
    } catch (const std::exception& error) {
        std::fputs(error.what(), stderr);
        return 1;
    }
}
#include "LocalChatTests.moc"
