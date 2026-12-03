// The chat session against HostProviderChatBackend and loopback fake
// Anthropic and OpenAI vendors. No live vendor calls. The OpenAI fake lists
// gpt-5 model ids, which take the Responses API. Agent turns run CodeAct and
// web_fetch in the provider guest; web_fetch waits for an approval.
#include "backend/HostProviderChatBackend.h"
#include "fake_vendor_server.h"
#include "model/MessageModel.h"
#include "runtime/ChatSession.h"
#include "test_app/TestAppSettings.h"
#include <QSettings>
#include <QTemporaryDir>
#include <QtTest>
#include <algorithm>
using namespace nt::chat;
namespace {
// Thread-safe: an immutable map.
class MapSecrets final : public nodetool::host::SecretSource {
public:
  std::optional<std::string> read(std::string_view name) override {
    if (name == "ANTHROPIC_API_KEY" || name == "OPENAI_API_KEY") {
      return std::string("sk-test-chat");
    }
    return std::nullopt;
  }
};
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
bool loopbackHttp(const std::string &url) {
  return url.starts_with("http://127.0.0.1:");
}
bool anyAddress(const sockaddr *) { return true; }
} // namespace

// GUI thread only.
class HostBackendTests : public QObject {
  Q_OBJECT
  QTemporaryDir settingsDir;
  std::unique_ptr<fake_vendor::Server> server;
  std::unique_ptr<fake_vendor::Server> openai;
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
private slots:
  void initTestCase() {
    QVERIFY(settingsDir.isValid());
    isolateTestAppSettings(settingsDir.path());
  }
  void init() {
    QSettings(QSettings::IniFormat, QSettings::UserScope, "NodeTool",
              "ModelPicker").clear();
    server = std::make_unique<fake_vendor::Server>(fake_vendor::Dialect::Anthropic);
    openai = std::make_unique<fake_vendor::Server>(fake_vendor::Dialect::OpenAI);
    nodetool::host::ProviderOptions options;
    options.guestBundle = NODETOOL_PROVIDER_GUEST_BUNDLE;
    options.baseUrls = {{"anthropic", server->origin()}, {"openai", openai->origin()}};
    options.publicPolicy = {"http,https", loopbackHttp, anyAddress};
    options.secrets = std::make_shared<MapSecrets>();
    backend = std::make_unique<HostProviderChatBackend>(std::move(options));
    QCOMPARE(backend->openError(), QString());
    session = std::make_unique<ChatSession>();
    session->connectToBackend(backend.get());
    QTRY_COMPARE(session->selectedThreadId(), backend->initialThreadId());
    QTRY_VERIFY(!session->historyLoading());
    QTRY_VERIFY_WITH_TIMEOUT(session->modelCatalog()->loaded(), 15000);
  }
  void cleanup() {
    session.reset();
    backend.reset();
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
  void codeActShowsResultRow() {
    useOpenAI();
    say("SCENARIO:agent-code");
    waitIdle();
    QVERIFY2(session->turnStatus() == "idle", qPrintable(session->error()));
    const auto row = toolRow(session->messages(), "execute_code");
    QVERIFY(!row.isEmpty());
    QCOMPARE(row["displayStatus"].toString(), QString("Done"));
    QVERIFY2(row["resultText"].toString().contains("\"result\": 3"), qPrintable(row["resultText"].toString()));
    // The prompt, the live tool row, the answer.
    QCOMPARE(session->messages()->rowCount(), 3);
    QCOMPARE(text(session->messages(), 2), QString("Done."));
    const auto stored = backend->history(session->selectedThreadId());
    QStringList roles;
    for (const auto value : stored) {
      roles.append(value.toObject()["role"].toString());
    }
    QCOMPARE(roles, QStringList({"user", "assistant", "tool", "assistant"}));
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
    const auto stored = backend->history(session->selectedThreadId());
    QCOMPARE(stored.size(), 2);
    QVERIFY(stored.last()["content"].toString().contains("tick"));
  }
  void toolRowsSurviveReload() {
    useOpenAI();
    const auto thread = session->selectedThreadId();
    say("SCENARIO:agent-code");
    waitIdle();
    session->createThread();
    QTRY_VERIFY(session->selectedThreadId() != thread);
    session->unloadThread(thread);
    session->selectThread(thread);
    QTRY_VERIFY(!session->historyLoading());
    QCOMPARE(toolRow(session->messages(), "execute_code")["displayStatus"].toString(), QString("Done"));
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
};
QTEST_MAIN(HostBackendTests)
#include "HostBackendTests.moc"
