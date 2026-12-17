// The chat session against HostProviderChatBackend and loopback fake
// Anthropic and OpenAI vendors. No live vendor calls. The OpenAI fake lists
// gpt-5 model ids, which take the Responses API. Agent turns run web_fetch in
// the provider sidecar, and web_fetch waits for an approval.
#include "backend/HostProviderChatBackend.h"
#include "fake_vendor_server.h"
#include "model/MessageModel.h"
#include "runtime/ChatSession.h"
#include "test_app/TestAppHost.h"
#include "test_app/TestAppSettings.h"
#include <QCoreApplication>
#include <QFileInfo>
#include <QJsonArray>
#include <QRegularExpression>
#include <QSettings>
#include <QTemporaryDir>
#include <QtTest>
#include <algorithm>
#include <filesystem>
using namespace nt::chat;
namespace {
QString text(QAbstractItemModel *model, int row) {
  return model->data(model->index(row, 0), MessageModel::TextRole).toString();
}
QList<QVariantMap> parts(QAbstractItemModel *model) {
  QList<QVariantMap> result;
  for (int row = 0; row < model->rowCount(); ++row) {
    auto *list = model->data(model->index(row, 0), MessageModel::PartsRole)
                     .value<QAbstractItemModel *>();
    if (!list) {
      continue;
    }
    const int dataRole = list->roleNames().key("modelData");
    for (int i = 0; i < list->rowCount(); ++i) {
      result.append(list->data(list->index(i, 0), dataRole).toMap());
    }
  }
  return result;
}
// The tool row of `name`, or an empty map.
QVariantMap toolRow(QAbstractItemModel *model, const QString &name) {
  for (const auto &part : parts(model)) {
    if (part["tool"].toBool() && part["name"] == name) {
      return part;
    }
  }
  return {};
}
QVariantMap pendingApproval(QAbstractItemModel *model) {
  for (const auto &part : parts(model)) {
    if (part["type"] == "tool_approval_request" && part["pending"].toBool()) {
      return part;
    }
  }
  return {};
}
} // namespace

// GUI thread only.
class HostBackendTests : public QObject {
  Q_OBJECT
  QTemporaryDir settingsDir;
  std::unique_ptr<fake_vendor::Server> server;
  std::unique_ptr<fake_vendor::Server> openai;
  // Shared app-level datastore composed into LocalDocuments and Settings;
  // declared before domain facades and backend so it outlives their calls.
  std::shared_ptr<nodetool::datastore::Datastore> datastore;
  std::unique_ptr<nodetool::documents::local::LocalDocuments> localDocuments;
  // Declared before the session so it outlives it.
  std::unique_ptr<HostProviderChatBackend> backend;
  std::unique_ptr<ChatSession> session;
  void say(const QString &prompt) {
    session->setDraft(prompt);
    session->send();
  }
  void waitIdle() {
    QTRY_VERIFY_WITH_TIMEOUT(session->turnStatus() != "loading" &&
                                 session->turnStatus() != "streaming" &&
                                 session->turnStatus() != "stopping",
                             15000);
  }
  // The key store and the rule rows outlive a backend, as the keychain and
  // the database outlive one run of the app.
  std::shared_ptr<nodetool::SecretItems> keys;
  std::shared_ptr<nodetool::settings::MemoryStore> rules;
  // Opens a backend and a session on the same keys and rules: a restart.
  // With `dataDir`, the rules, the threads and the messages are in the
  // database of the test app's local documents handle there, opened as the
  // test app opens it.
  void start(const QString &dataDir = {}) {
    session.reset();
    backend.reset();
    localDocuments.reset();
    datastore.reset();
    std::unique_ptr<nodetool::Settings> settings;
    ChatStore store;
    if (dataDir.isEmpty()) {
      settings = nodetool::settings::memory(rules);
    } else {
      auto opened = openTestAppDatastore(dataDir.toStdString(), NODETOOL_SERVICE_MODULE_DIR,
                                         NODETOOL_READ_MODULE_DIR);
      QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
      datastore = std::move(opened).value();
      auto openedDocs = openTestAppDocuments(datastore);
      QVERIFY2(openedDocs.has_value(), openedDocs ? "" : openedDocs.error().message.c_str());
      localDocuments = std::move(openedDocs).value();
      settings = openTestAppSettings(*datastore);
      auto openedStore = openTestAppChatStore(datastore);
      QVERIFY2(openedStore.has_value(), openedStore ? "" : openedStore.error().message.c_str());
      store = std::move(openedStore).value();
    }
    QSettings(QSettings::IniFormat, QSettings::UserScope, "NodeTool",
              "ModelPicker").clear();
    nodetool::ProviderOptions options;
    options.sidecarScript = NODETOOL_PROVIDER_SIDECAR_SCRIPT;
    options.baseUrls = {{"anthropic", server->origin()}, {"openai", openai->origin()}};
    options.publicPolicy.anyUrlForTests = true;
    backend = std::make_unique<HostProviderChatBackend>(
        std::move(options), nodetool::secrets::local(keys, {"OPENAI_API_KEY", "ANTHROPIC_API_KEY"}),
        std::move(settings), std::move(store));
    QCOMPARE(backend->openError(), QString());
    session = std::make_unique<ChatSession>();
    session->connectToBackend(backend.get());
    if (!dataDir.isEmpty()) {
      // A stored chat starts with no thread. The store answers its calls in
      // order, so this list is answered after the session's own.
      std::optional<qsizetype> stored;
      backend->call("threads.list", {{"limit", 100}, {"reverse", true}},
                    [&stored](const QJsonValue &result, const QString &) {
                      stored = result.toObject()["threads"].toArray().size();
                    });
      QTRY_VERIFY_WITH_TIMEOUT(stored.has_value(), 15000);
      if (*stored == 0) {
        session->createThread();
      }
      QTRY_VERIFY_WITH_TIMEOUT(!session->selectedThreadId().isEmpty(), 15000);
    } else {
      QTRY_COMPARE(session->selectedThreadId(), backend->initialThreadId());
    }
    QTRY_VERIFY(!session->historyLoading());
    QTRY_VERIFY_WITH_TIMEOUT(session->modelCatalog()->loaded(), 15000);
  }
private slots:
  void initTestCase() {
    QVERIFY(settingsDir.isValid());
    isolateTestAppSettings(settingsDir.path());
  }
  void init() {
    keys = nodetool::secrets::memoryItems();
    QVERIFY(keys->write("ANTHROPIC_API_KEY", "sk-test-chat"));
    QVERIFY(keys->write("OPENAI_API_KEY", "sk-test-chat"));
    rules = nodetool::settings::memoryStore();
    server = std::make_unique<fake_vendor::Server>(fake_vendor::Dialect::Anthropic);
    openai = std::make_unique<fake_vendor::Server>(fake_vendor::Dialect::OpenAI);
    start();
  }
  void cleanup() {
    session.reset();
    backend.reset();
    localDocuments.reset();
    datastore.reset();
    server.reset();
    openai.reset();
  }
  void useOpenAI() {
    session->setProvider("openai");
    session->setModel("gpt-5-fake-a");
  }
  bool fetchedPage() const {
    const auto requests = openai->requests();
    return std::ranges::any_of(requests, [](const auto &r) { return r.path == "/page"; });
  }
  QVariantMap waitForApproval() {
    QVariantMap approval;
    QTest::qWaitFor([&] { return !(approval = pendingApproval(session->messages())).isEmpty(); }, 15000);
    return approval;
  }
  void pickerListsFakeModels() {
    auto *catalog = session->modelCatalog();
    QCOMPARE(catalog->error(), QString());
    auto providers = catalog->providers();
    providers.sort();
    QCOMPARE(providers, QStringList({"anthropic", "openai"}));
    QStringList ids;
    for (const auto &model : catalog->models()) {
      ids.append(model.toMap()["provider"].toString() + "/" +
                 model.toMap()["id"].toString());
    }
    ids.sort();
    QCOMPARE(ids, QStringList({"anthropic/claude-fake-1", "openai/gpt-5-fake-a",
                               "openai/gpt-5-fake-b"}));
  }
  // A cached model answer that a reload overtakes waits for the new list
  // instead of reading the reset one (F16).
  void modelReloadDuringACachedAnswer() {
    int answered = 0;
    QJsonValue rows;
    backend->call("models.llmByProvider", {{"provider", "openai"}}, [&](QJsonValue value, QString error) {
      QVERIFY2(error.isEmpty(), qPrintable(error));
      rows = value;
      ++answered;
    });
    backend->call("models.providers", {}, [](QJsonValue, QString) {});
    QTRY_COMPARE_WITH_TIMEOUT(answered, 1, 15000);
    QCOMPARE(rows.toArray().size(), 2);
  }
  void streamsReply() {
    bool streamed = false;
    connect(session.get(), &ChatSession::stateChanged, this,
            [&] { streamed = streamed || session->turnStatus() == "streaming"; });
    say("say hi");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle",
             qPrintable(session->turnStatus() + ": " + session->error()));
    QVERIFY(streamed);
    auto *messages = session->messages();
    QCOMPARE(messages->rowCount(), 2);
    QCOMPARE(text(messages, 0), QString("say hi"));
    QCOMPARE(text(messages, 1), QString("Hello world"));
    const auto requests = server->requests();
    QVERIFY(!requests.empty());
    QCOMPARE(QString::fromStdString(requests.back().header("x-api-key")),
             QString("sk-test-chat"));
  }
  void approvalWaitsThenRuns() {
    useOpenAI();
    say("SCENARIO:agent-web");
    const auto approval = waitForApproval();
    QVERIFY(!approval.isEmpty());
    QTest::qWait(200);
    QVERIFY(!fetchedPage());
    session->respondToAction(approval["actionId"].toString(), true, {});
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QVERIFY(fetchedPage());
    const auto row = toolRow(session->messages(), "web_fetch");
    QCOMPARE(row["displayStatus"].toString(), QString("Done"));
    QVERIFY2(row["resultText"].toString().contains("fake page body"), qPrintable(row["resultText"].toString()));
  }
  void approvalDenyReturnsDenial() {
    useOpenAI();
    say("SCENARIO:agent-web");
    const auto approval = waitForApproval();
    QVERIFY(!approval.isEmpty());
    session->respondToAction(approval["actionId"].toString(), false, {});
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QVERIFY(!fetchedPage());
    const auto row = toolRow(session->messages(), "web_fetch");
    QCOMPARE(row["displayStatus"].toString(), QString("Failed"));
    QVERIFY2(row["resultText"].toString().contains("denied"), qPrintable(row["resultText"].toString()));
  }
  // "Always allow" runs the tool, is stored as a tool rule, and after a
  // restart the same tool runs without a card.
  void alwaysAllowSurvivesRestart() {
    useOpenAI();
    say("SCENARIO:agent-web");
    const auto approval = waitForApproval();
    QVERIFY(!approval.isEmpty());
    session->allowActionAlways(approval["actionId"].toString());
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QVERIFY(fetchedPage());
    auto stored = nodetool::settings::memory(rules)->alwaysAllowed().wait();
    QVERIFY(stored && stored.value() == std::vector<std::string>{"web_fetch"});
    const auto before = openai->requests().size();
    start();
    useOpenAI();
    say("SCENARIO:agent-web");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QVERIFY(pendingApproval(session->messages()).isEmpty());
    const auto requests = openai->requests();
    QVERIFY(std::any_of(requests.begin() + static_cast<std::ptrdiff_t>(before), requests.end(),
                        [](const auto &r) { return r.path == "/page"; }));
  }
  // The test app's open path: the first start creates and migrates the
  // database, and "Always allow" is a row in it after a restart.
  void alwaysAllowSurvivesRestartInDatabase() {
    QTemporaryDir data;
    QVERIFY(data.isValid());
    const QString dataDir = data.filePath("first-start");
    start(dataDir);
    QVERIFY(QFileInfo::exists(dataDir + "/nodetool.sqlite3"));
    useOpenAI();
    say("SCENARIO:agent-web");
    const auto approval = waitForApproval();
    QVERIFY(!approval.isEmpty());
    session->allowActionAlways(approval["actionId"].toString());
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QVERIFY(fetchedPage());
    QTRY_VERIFY_WITH_TIMEOUT(!backend->storing(), 15000);
    const auto before = openai->requests().size();
    const auto firstThread = session->selectedThreadId();
    start(dataDir);
    // The first thread is stored with its tool result. A new thread starts
    // the scenario again.
    session->createThread();
    QTRY_VERIFY_WITH_TIMEOUT(session->selectedThreadId() != firstThread && !session->historyLoading(), 15000);
    useOpenAI();
    say("SCENARIO:agent-web");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QVERIFY(pendingApproval(session->messages()).isEmpty());
    const auto requests = openai->requests();
    QVERIFY(std::any_of(requests.begin() + static_cast<std::ptrdiff_t>(before), requests.end(),
                        [](const auto &r) { return r.path == "/page"; }));
    session.reset();
    backend.reset();
    localDocuments.reset();
    datastore.reset();
  }
  // A key saved in the chat's key card reaches the provider, and still does
  // after a restart. No environment variable is read.
  void savedKeyStreamsAfterRestart() {
    QVERIFY(keys->remove("OPENAI_API_KEY"));
    QVERIFY(keys->remove("ANTHROPIC_API_KEY"));
    start();
    session->loadProviderKeys();
    QTRY_VERIFY_WITH_TIMEOUT(!session->providerKeys().isEmpty(), 15000);
    bool listed = false;
    for (const auto &row : session->providerKeys()) {
      if (row.toMap()["key"] == "OPENAI_API_KEY") {
        listed = !row.toMap()["configured"].toBool();
      }
    }
    QVERIFY(listed);
    session->saveProviderKey("OPENAI_API_KEY", " sk-test-chat ");
    QTRY_COMPARE_WITH_TIMEOUT(session->providerKeyStatus(), QString("OpenAI is connected."), 15000);
    QCOMPARE(keys->read("OPENAI_API_KEY"), std::optional<std::string>("sk-test-chat"));
    start();
    useOpenAI();
    say("hello");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QCOMPARE(session->messages()->rowCount(), 2);
    QVERIFY(!text(session->messages(), 1).isEmpty());
  }
  void cancelDuringApproval() {
    useOpenAI();
    say("SCENARIO:agent-web");
    QVERIFY(!waitForApproval().isEmpty());
    session->stop();
    QTRY_COMPARE_WITH_TIMEOUT(session->turnStatus(), QString("idle"), 2000);
    QTest::qWait(200);
    QVERIFY(!fetchedPage());
  }
  void stopCancels() {
    say("SCENARIO:slow");
    QTRY_VERIFY_WITH_TIMEOUT(session->turnStatus() == "streaming", 15000);
    session->stop();
    QTRY_COMPARE_WITH_TIMEOUT(session->turnStatus(), QString("idle"), 2000);
    QTRY_VERIFY_WITH_TIMEOUT(server->closedAt().has_value(), 2000);
    // As a server: a stopped turn stores the user message and no partial text.
    const auto stored = backend->history(session->selectedThreadId());
    QCOMPARE(stored.size(), 1);
    QCOMPARE(stored.last()["role"].toString(), QString("user"));
  }
  // A turn stores its thread and both messages as rows, and a new backend
  // on the same data folder lists them and sends them to the model.
  void turnIsStoredAndListedAfterRestart() {
    QTemporaryDir data;
    QVERIFY(data.isValid());
    const QString dataDir = data.filePath("chat");
    start(dataDir);
    useOpenAI();
    const auto thread = session->selectedThreadId();
    QVERIFY(QRegularExpression("^[0-9a-f]{32}$").match(thread).hasMatch());
    say("remember the word pelican");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QCOMPARE(session->messages()->rowCount(), 2);
    const auto reply = text(session->messages(), 1);
    QVERIFY(!reply.isEmpty());
    QTRY_VERIFY_WITH_TIMEOUT(!backend->storing(), 15000);

    start(dataDir);
    QCOMPARE(session->selectedThreadId(), thread);
    QTRY_VERIFY_WITH_TIMEOUT(!session->historyLoading() && session->messages()->rowCount() == 2, 15000);
    QCOMPARE(text(session->messages(), 0), QString("remember the word pelican"));
    QCOMPARE(text(session->messages(), 1), reply);
    QVERIFY(backend->history(thread).isEmpty());

    // The rows, as the store lists them: the server's message shape.
    QJsonArray rows;
    backend->call("messages.list", {{"thread_id", thread}, {"limit", 100}},
                  [&rows](const QJsonValue &result, const QString &) {
                    rows = result.toObject()["messages"].toArray();
                  });
    QTRY_COMPARE_WITH_TIMEOUT(rows.size(), 2, 15000);
    const auto user = rows[0].toObject();
    const auto assistant = rows[1].toObject();
    QCOMPARE(user["role"].toString(), QString("user"));
    QCOMPARE(user["user_id"].toString(), QString(kLocalUserId));
    QCOMPARE(user["thread_id"].toString(), thread);
    QCOMPARE(user["content"].toArray()[0].toObject()["text"].toString(), QString("remember the word pelican"));
    QCOMPARE(assistant["role"].toString(), QString("assistant"));
    QCOMPARE(assistant["content"].toString(), reply);
    QCOMPARE(assistant["provider"].toString(), QString("openai"));
    QCOMPARE(assistant["model"].toString(), QString("gpt-5-fake-a"));

    // The next turn sends the stored history to the model.
    useOpenAI();
    const auto before = openai->requests().size();
    say("which word?");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    const auto requests = openai->requests();
    QVERIFY(std::any_of(requests.begin() + static_cast<std::ptrdiff_t>(before), requests.end(),
                        [](const auto &r) { return r.body.find("pelican") != std::string::npos; }));
    QTRY_VERIFY_WITH_TIMEOUT(!backend->storing(), 15000);
    QCOMPARE(backend->history(thread).size(), 4);
    session.reset();
    backend.reset();
    localDocuments.reset();
    datastore.reset();
  }
  // A tool of the session's manifest reaches the model. The session runs the
  // call, and the model gets its result.
  void hostToolRunsInTheSession() {
    openai->addAgentScenario("SCENARIO:host-echo", "host_echo", R"({"text":"hi"})");
    session->setHostTools({QVariantMap{
        {"name", "host_echo"},
        {"description", "Echo the text."},
        {"parameters", QVariantMap{{"type", "object"},
                                   {"properties", QVariantMap{{"text", QVariantMap{{"type", "string"}}}}},
                                   {"required", QStringList{"text"}}}}}});
    QStringList called;
    connect(session.get(), &ChatSession::hostToolRequested, this,
            [&](const QString &id, const QString &name, const QVariantMap &args) {
              called.append(name + ":" + args["text"].toString());
              session->completeHostTool(id, {{"echo", args["text"].toString().toUpper()}}, {});
            });
    useOpenAI();
    say("SCENARIO:host-echo");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    QCOMPARE(called, QStringList{"host_echo:hi"});
    const auto requests = openai->requests();
    // The tool is offered, and its result goes back to the model.
    QVERIFY(std::ranges::any_of(requests, [](const auto &r) { return r.body.find("host_echo") != std::string::npos; }));
    QVERIFY(std::ranges::any_of(requests, [](const auto &r) {
      return r.body.find("function_call_output") != std::string::npos && r.body.find("HI") != std::string::npos;
    }));
    const auto stored = backend->history(session->selectedThreadId());
    QCOMPARE(stored.size(), 4);
    QCOMPARE(stored[1].toObject()["tool_calls"].toArray()[0].toObject()["name"].toString(), QString("host_echo"));
    QCOMPARE(stored[2].toObject()["role"].toString(), QString("tool"));
    QVERIFY(stored[2].toObject()["content"].toString().contains("HI"));
  }
  void toolRowsSurviveReload() {
    openai->addAgentScenario("SCENARIO:host-echo", "host_echo", R"({"text":"hi"})");
    session->setHostTools({QVariantMap{
        {"name", "host_echo"},
        {"description", "Echo the text."},
        {"parameters", QVariantMap{{"type", "object"},
                                   {"properties", QVariantMap{{"text", QVariantMap{{"type", "string"}}}}},
                                   {"required", QStringList{"text"}}}}}});
    connect(session.get(), &ChatSession::hostToolRequested, this,
            [&](const QString &id, const QString &, const QVariantMap &args) {
              session->completeHostTool(id, {{"echo", args["text"].toString().toUpper()}}, {});
            });
    useOpenAI();
    const auto thread = session->selectedThreadId();
    say("SCENARIO:host-echo");
    waitIdle();
    session->createThread();
    QTRY_VERIFY(session->selectedThreadId() != thread);
    session->unloadThread(thread);
    session->selectThread(thread);
    QTRY_VERIFY(!session->historyLoading());
    QCOMPARE(toolRow(session->messages(), "host_echo")["displayStatus"].toString(), QString("Done"));
  }
  void settingsFileIsSeparate() {
    const QSettings picker(QSettings::IniFormat, QSettings::UserScope,
                           "NodeTool", "ModelPicker");
    QVERIFY2(picker.fileName().startsWith(settingsDir.path()),
             qPrintable(picker.fileName()));
    const QSettings realApp("NodeTool", "Chat");
    QVERIFY(testAppSettings()->fileName() != realApp.fileName());
    QVERIFY(testAppSettings()->fileName().startsWith(settingsDir.path()));
  }
  // N-5: When a server Secrets facade is passed (whose source() is nullptr),
  // any earlier options.secrets must be cleared so provider calls cannot
  // silently keep using a stale local account's keys.
  void serverSecretsClearsPresetOptionsSecrets() {
    auto staleKeys = nodetool::secrets::memoryItems();
    QVERIFY(staleKeys->write("OPENAI_API_KEY", "sk-stale-other-account"));
    auto staleLocalSecrets = nodetool::secrets::local(staleKeys, {"OPENAI_API_KEY"});

    nodetool::ProviderOptions options;
    options.sidecarScript = NODETOOL_PROVIDER_SIDECAR_SCRIPT;
    options.baseUrls = {{"anthropic", server->origin()}, {"openai", openai->origin()}};
    options.publicPolicy.anyUrlForTests = true;
    options.secrets = staleLocalSecrets->source();
    QVERIFY(options.secrets != nullptr);

    auto serverSecrets = nodetool::secrets::server(
        [](std::string, std::string, bool) -> nodetool::Op<std::string> {
          nodetool::Completion<std::string> c;
          auto op = c.operation();
          c.complete(std::string(R"({"secrets":[]})"));
          return op;
        });
    QVERIFY(serverSecrets->source() == nullptr);

    HostProviderChatBackend serverBacked(std::move(options), std::move(serverSecrets),
                                         nodetool::settings::memory(rules));
    QCOMPARE(serverBacked.openError(), QString());

    bool answered = false;
    QJsonValue providers;
    QString error;
    serverBacked.call("models.providers", {}, [&](QJsonValue value, QString err) {
      providers = std::move(value);
      error = std::move(err);
      answered = true;
    });
    QTRY_VERIFY_WITH_TIMEOUT(answered, 15000);
    QVERIFY2(error.isEmpty(), qPrintable(error));
    QVERIFY2(providers.toArray().isEmpty(),
             qPrintable(QString::fromUtf8(QJsonDocument(providers.toArray()).toJson(QJsonDocument::Compact))));
  }
  // Starting a second TestAppHost against a locked database must fail immediately
  // with Errc::Busy and a clear message telling the user to close the other app.
  void secondHostFailsImmediatelyWhenDatabaseLocked() {
    QTemporaryDir data;
    QVERIFY(data.isValid());
    const std::filesystem::path dataDir = data.filePath("locked-data").toStdString();
    auto opened = openTestAppDatastore(dataDir, NODETOOL_SERVICE_MODULE_DIR);
    QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
    auto store = std::move(opened).value();
    QVERIFY(store->holdsWriterLock());
    auto docs = openTestAppDocuments(store);
    QVERIFY2(docs.has_value(), docs ? "" : docs.error().message.c_str());
    auto appSettings = openTestAppSettings(*store);

    auto localSet = appSettings->setToolRule("web_fetch", nodetool::ToolRule::AlwaysAllow).wait();
    QVERIFY2(localSet.has_value(), localSet ? "" : localSet.error().message.c_str());
    QCOMPARE(localSet.value(), (std::vector<std::string>{"web_fetch"}));

    // Second open on the same dataDir fails immediately with Busy and clear guidance.
    auto second = openTestAppDatastore(dataDir, NODETOOL_SERVICE_MODULE_DIR);
    QVERIFY(!second.has_value());
    QCOMPARE(second.error().code, nodetool::Errc::Busy);
    QCOMPARE(second.error().subject, std::string("writer_locked"));
    QVERIFY(!second.error().retryable);
    QVERIFY2(second.error().message.find("Database is already open in another app") != std::string::npos,
             second.error().message.c_str());
    QVERIFY2(second.error().message.find("Close the other app and try again.") != std::string::npos,
             second.error().message.c_str());
#ifndef _WIN32
    const std::string expectedHolder =
        "(nodetool-chat, PID " + std::to_string(QCoreApplication::applicationPid()) + ")";
    QVERIFY2(second.error().message.find(expectedHolder) != std::string::npos,
             second.error().message.c_str());
#endif

    // Closing the first host releases writer.lock so a new host opens cleanly.
    appSettings.reset();
    docs.value().reset();
    store.reset();

    auto reopened = openTestAppDatastore(dataDir, NODETOOL_SERVICE_MODULE_DIR);
    QVERIFY2(reopened.has_value(), reopened ? "" : reopened.error().message.c_str());
    auto reopenedSettings = openTestAppSettings(*reopened.value());
    auto rulesAfter = reopenedSettings->alwaysAllowed().wait();
    QVERIFY2(rulesAfter.has_value(), rulesAfter ? "" : rulesAfter.error().message.c_str());
    QCOMPARE(rulesAfter.value(), (std::vector<std::string>{"web_fetch"}));
  }
  void modelWaitersStopOnCloseOrDestroy() {
    auto makeBackend = [&] {
      nodetool::ProviderOptions options;
      options.sidecarScript = NODETOOL_PROVIDER_SIDECAR_SCRIPT;
      options.baseUrls = {{"anthropic", server->origin()}, {"openai", openai->origin()}};
      options.publicPolicy.anyUrlForTests = true;
      return std::make_unique<HostProviderChatBackend>(
          std::move(options),
          nodetool::secrets::local(keys, {"OPENAI_API_KEY", "ANTHROPIC_API_KEY"}),
          nodetool::settings::memory(rules));
    };

    // Case 1: first waiter closes the backend -> second waiter is skipped cleanly.
    {
      auto local = makeBackend();
      QCOMPARE(local->openError(), QString());
      bool firstCalled = false;
      bool secondCalled = false;
      local->call("models.llmByProvider", {{"provider", "anthropic"}},
                  [&](QJsonValue, QString) {
                    firstCalled = true;
                    local->close();
                  });
      local->call("models.llmByProvider", {{"provider", "openai"}},
                  [&](QJsonValue, QString) { secondCalled = true; });
      QTRY_VERIFY_WITH_TIMEOUT(firstCalled, 15000);
      QCoreApplication::processEvents();
      QVERIFY(!secondCalled);
    }

    // Case 2: first waiter destroys the backend -> no UAF and second waiter is skipped.
    {
      auto local = makeBackend();
      QCOMPARE(local->openError(), QString());
      bool firstCalled = false;
      bool secondCalled = false;
      local->call("models.llmByProvider", {{"provider", "anthropic"}},
                  [&](QJsonValue, QString) {
                    firstCalled = true;
                    local.reset();
                  });
      local->call("models.llmByProvider", {{"provider", "openai"}},
                  [&](QJsonValue, QString) { secondCalled = true; });
      QTRY_VERIFY_WITH_TIMEOUT(firstCalled, 15000);
      QCoreApplication::processEvents();
      QVERIFY(!secondCalled);
    }
  }
};
QTEST_MAIN(HostBackendTests)
#include "HostBackendTests.moc"
