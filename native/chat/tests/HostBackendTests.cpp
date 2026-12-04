// The chat session against HostProviderChatBackend and loopback fake
// Anthropic and OpenAI vendors. No live vendor calls. The OpenAI fake lists
// gpt-5 model ids, which take the Responses API. Agent turns run CodeAct and
// web_fetch in the provider guest; web_fetch waits for an approval.
#include "backend/HostProviderChatBackend.h"
#include "fake_vendor_server.h"
#include "model/MessageModel.h"
#include "runtime/ChatSession.h"
#include "test_app/TestAppHost.h"
#include "test_app/TestAppSettings.h"
#include <QFileInfo>
#include <QMessageAuthenticationCode>
#include <QSettings>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QThread>
#include <QtTest>
#include <algorithm>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <set>
#ifndef _WIN32
#include <sys/stat.h>
#endif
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
bool loopbackHttp(const std::string &url) {
  return url.starts_with("http://127.0.0.1:");
}
bool anyAddress(const sockaddr *) { return true; }

// Minimal HTTP/1.1 keep-alive loopback server on a dedicated QThread implementing
// /ready HMAC instance proof and settings.* tRPC routes for handoff tests.
// Thread-safe: m_mutex guards rules and values.
class FakeLocalSettingsServer final : public QObject {
  Q_OBJECT
public:
  explicit FakeLocalSettingsServer(QString secret) : m_secret(std::move(secret)) {}
  FakeLocalSettingsServer(const FakeLocalSettingsServer &) = delete;
  FakeLocalSettingsServer &operator=(const FakeLocalSettingsServer &) = delete;
  FakeLocalSettingsServer(FakeLocalSettingsServer &&) = delete;
  FakeLocalSettingsServer &operator=(FakeLocalSettingsServer &&) = delete;

  bool start() {
    m_thread = std::make_unique<QThread>();
    moveToThread(m_thread.get());
    bool ok = false;
    QObject::connect(m_thread.get(), &QThread::started, this, [this, &ok] {
      m_server = std::make_unique<QTcpServer>();
      QObject::connect(m_server.get(), &QTcpServer::newConnection, this, [this] {
        while (auto *socket = m_server->nextPendingConnection()) {
          QObject::connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
            handleSocket(socket);
          });
          QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
        }
      });
      ok = m_server->listen(QHostAddress::LocalHost, 0);
      if (ok) {
        m_port = m_server->serverPort();
      }
      {
        std::lock_guard lock(m_startMutex);
        m_started = true;
      }
      m_startCv.notify_one();
    });
    m_thread->start();
    std::unique_lock lock(m_startMutex);
    m_startCv.wait(lock, [this] { return m_started; });
    return ok;
  }

  void stop() {
    if (!m_thread) {
      return;
    }
    QMetaObject::invokeMethod(
        this,
        [this] {
          if (m_server) {
            m_server->close();
            m_server.reset();
          }
          m_thread->quit();
        },
        Qt::QueuedConnection);
    m_thread->wait(5000);
    m_thread.reset();
  }

  ~FakeLocalSettingsServer() override { stop(); }

  quint16 port() const noexcept { return m_port; }
  std::string origin() const { return "http://127.0.0.1:" + std::to_string(m_port); }

  int requests() const {
    std::lock_guard lock(m_mutex);
    return m_requests;
  }

private:
  void handleSocket(QTcpSocket *socket) {
    QByteArray buf = socket->property("buf").toByteArray() + socket->readAll();
    for (;;) {
      const qsizetype hdrEnd = buf.indexOf("\r\n\r\n");
      if (hdrEnd < 0) {
        break;
      }
      const QByteArray headerBlock = buf.left(hdrEnd);
      const QList<QByteArray> lines = headerBlock.split('\n');
      if (lines.isEmpty()) {
        break;
      }
      const QList<QByteArray> reqLine = lines.first().trimmed().split(' ');
      if (reqLine.size() < 2) {
        break;
      }
      const QByteArray method = reqLine[0];
      const QByteArray target = reqLine[1];
      qsizetype contentLength = 0;
      QByteArray nonce;
      for (qsizetype i = 1; i < lines.size(); ++i) {
        const QByteArray line = lines[i].trimmed();
        const qsizetype colon = line.indexOf(':');
        if (colon <= 0) {
          continue;
        }
        const QByteArray name = line.left(colon).trimmed().toLower();
        const QByteArray val = line.mid(colon + 1).trimmed();
        if (name == "content-length") {
          contentLength = val.toLongLong();
        } else if (name == "x-nodetool-instance-nonce") {
          nonce = val;
        }
      }
      const qsizetype totalLen = hdrEnd + 4 + contentLength;
      if (buf.size() < totalLen) {
        break;
      }
      const QByteArray body = buf.mid(hdrEnd + 4, contentLength);
      buf.remove(0, totalLen);
      respond(socket, method, target, nonce, body);
    }
    socket->setProperty("buf", buf);
  }

  QByteArray groupsJson() const {
    QJsonArray tools;
    for (const auto &name : m_alwaysAllow) {
      tools.append(QJsonObject{{"name", QString::fromStdString(name)},
                               {"description", ""},
                               {"category", "external"},
                               {"rule", "always_allow"}});
    }
    const QJsonObject data{
        {"groups", QJsonArray{QJsonObject{{"id", "web"}, {"title", "Web"}, {"tools", tools}}}}};
    return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}})
        .toJson(QJsonDocument::Compact);
  }

  void respond(QTcpSocket *socket, const QByteArray &method, const QByteArray &target,
               const QByteArray &nonce, const QByteArray &body) {
    if (target == "/ready") {
      QByteArray extra;
      if (!nonce.isEmpty()) {
        const QByteArray proof = QMessageAuthenticationCode::hash(
                                     nonce, m_secret.toUtf8(), QCryptographicHash::Sha256)
                                     .toHex();
        extra = "x-nodetool-instance-proof: " + proof + "\r\n";
      }
      const QByteArray payload = R"({"ready":true})";
      socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n" + extra +
                    "Content-Length: " + QByteArray::number(payload.size()) +
                    "\r\nConnection: keep-alive\r\n\r\n" + payload);
      socket->flush();
      return;
    }

    std::lock_guard lock(m_mutex);
    ++m_requests;
    QByteArray payload;
    if (target.startsWith("/trpc/settings.toolPermissions.list")) {
      payload = groupsJson();
    } else if (method == "POST" && target.startsWith("/trpc/settings.toolPermissions.set")) {
      const QJsonObject obj = QJsonDocument::fromJson(body).object();
      const std::string name = obj["name"].toString().toStdString();
      if (obj["rule"].toString() == "always_allow") {
        m_alwaysAllow.insert(name);
      } else {
        m_alwaysAllow.erase(name);
      }
      payload = groupsJson();
    } else if (method == "POST" && target.startsWith("/trpc/settings.update")) {
      const QJsonObject settingsObj = QJsonDocument::fromJson(body).object()["settings"].toObject();
      for (auto it = settingsObj.begin(); it != settingsObj.end(); ++it) {
        m_values[it.key().toStdString()] = it.value().toString().toStdString();
      }
      payload = R"({"result":{"data":{"message":"Settings updated successfully"}}})";
    } else if (target.startsWith("/trpc/settings.list")) {
      QJsonArray rows;
      for (const auto &[k, v] : m_values) {
        rows.append(QJsonObject{{"env_var", QString::fromStdString(k)},
                                {"value", QString::fromStdString(v)},
                                {"is_secret", false}});
      }
      const QJsonObject data{{"settings", rows}};
      payload = QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}})
                    .toJson(QJsonDocument::Compact);
    } else {
      payload = R"({"error":{"message":"not found","data":{"code":"NOT_FOUND","httpStatus":404}}})";
      socket->write("HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: " +
                    QByteArray::number(payload.size()) + "\r\nConnection: keep-alive\r\n\r\n" +
                    payload);
      socket->flush();
      return;
    }
    socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                  QByteArray::number(payload.size()) + "\r\nConnection: keep-alive\r\n\r\n" +
                  payload);
    socket->flush();
  }

  QString m_secret;
  std::unique_ptr<QThread> m_thread;
  std::unique_ptr<QTcpServer> m_server;
  quint16 m_port = 0;
  std::mutex m_startMutex;
  std::condition_variable m_startCv;
  bool m_started = false;
  mutable std::mutex m_mutex;
  int m_requests = 0;
  std::set<std::string> m_alwaysAllow;
  std::map<std::string, std::string> m_values;
};
} // namespace

// GUI thread only.
class HostBackendTests : public QObject {
  Q_OBJECT
  QTemporaryDir settingsDir;
  std::unique_ptr<fake_vendor::Server> server;
  std::unique_ptr<fake_vendor::Server> openai;
  // The test app's local Host, when a test opens one. Declared before the
  // backend so it outlives the backend's settings calls.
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
  // With `dataDir`, the rules are in the database of the test app's local
  // documents handle there, opened as the test app opens it.
  void start(const QString &dataDir = {}) {
    session.reset();
    backend.reset();
    localDocuments.reset();
    std::unique_ptr<nodetool::Settings> settings;
    if (dataDir.isEmpty()) {
      settings = nodetool::settings::memory(rules);
    } else {
      auto opened = openTestAppHost(dataDir.toStdString(), NODETOOL_SERVICE_MODULE_DIR);
      QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
      localDocuments = std::move(opened).value();
      settings = openTestAppSettings(*localDocuments);
    }
    QSettings(QSettings::IniFormat, QSettings::UserScope, "NodeTool",
              "ModelPicker").clear();
    nodetool::ProviderOptions options;
    options.guestBundle = NODETOOL_PROVIDER_GUEST_BUNDLE;
    options.baseUrls = {{"anthropic", server->origin()}, {"openai", openai->origin()}};
    options.publicPolicy = {"http,https", loopbackHttp, anyAddress};
    backend = std::make_unique<HostProviderChatBackend>(
        std::move(options), nodetool::secrets::local(keys, {"OPENAI_API_KEY", "ANTHROPIC_API_KEY"}),
        std::move(settings));
    QCOMPARE(backend->openError(), QString());
    session = std::make_unique<ChatSession>();
    session->connectToBackend(backend.get());
    QTRY_COMPARE(session->selectedThreadId(), backend->initialThreadId());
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
    const auto before = openai->requests().size();
    start(dataDir);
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
  // N-5: When a server Secrets facade is passed (whose source() is nullptr),
  // any earlier options.secrets must be cleared so provider calls cannot
  // silently keep using a stale local account's keys.
  void serverSecretsClearsPresetOptionsSecrets() {
    auto staleKeys = nodetool::secrets::memoryItems();
    QVERIFY(staleKeys->write("OPENAI_API_KEY", "sk-stale-other-account"));
    auto staleLocalSecrets = nodetool::secrets::local(staleKeys, {"OPENAI_API_KEY"});

    nodetool::ProviderOptions options;
    options.guestBundle = NODETOOL_PROVIDER_GUEST_BUNDLE;
    options.baseUrls = {{"anthropic", server->origin()}, {"openai", openai->origin()}};
    options.publicPolicy = {"http,https", loopbackHttp, anyAddress};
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
  // E-19: Chat's settings facade must keep working before and after a live
  // Local -> Server ownership handoff on the same data folder (never stuck on
  // ServerOwnsFolder).
  void settingsSurviveLocalToServerHandoff() {
    QTemporaryDir data;
    QVERIFY(data.isValid());
    const std::filesystem::path dataDir = data.filePath("handoff-data").toStdString();
    auto opened = openTestAppHost(dataDir, NODETOOL_SERVICE_MODULE_DIR);
    QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
    auto docs = std::move(opened).value();
    auto appSettings = openTestAppSettings(*docs);

    // Local mode: tool rule write and read succeed.
    auto localSet = appSettings->setToolRule("web_fetch", nodetool::ToolRule::AlwaysAllow).wait();
    QVERIFY2(localSet.has_value(), localSet ? "" : localSet.error().message.c_str());
    QCOMPARE(localSet.value(), (std::vector<std::string>{"web_fetch"}));

    // Start a verified local server for the same dataDir and hand off ownership.
    const QString secret =
        QStringLiteral("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    FakeLocalSettingsServer localServer(secret);
    QVERIFY(localServer.start());

    const std::filesystem::path canonicalDb = std::filesystem::canonical(dataDir / "nodetool.sqlite3");
    const std::filesystem::path instancePath = dataDir / "server.instance.json";
    const QJsonObject instanceJson{
        {"secret", secret},
        {"port", static_cast<int>(localServer.port())},
        {"baseUrl", QString::fromStdString(localServer.origin())},
        {"dbPath", QString::fromStdString(canonicalDb.string())},
    };
    {
      std::ofstream out(instancePath, std::ios::binary);
      const QByteArray bytes = QJsonDocument(instanceJson).toJson(QJsonDocument::Compact);
      out.write(bytes.constData(), bytes.size());
    }
#ifndef _WIN32
    QCOMPARE(::chmod(instancePath.c_str(), 0600), 0);
#endif

    auto reprobed = docs->reprobe();
    QVERIFY2(reprobed.has_value(), reprobed ? "" : reprobed.error().message.c_str());
    QCOMPARE(reprobed.value(), nodetool::documents::local::BackendMode::Server);

    // Server mode: settings writes and reads must route to the server instead of
    // failing with ServerOwnsFolder.
    auto serverSet = appSettings->setToolRule("browser", nodetool::ToolRule::AlwaysAllow).wait();
    QVERIFY2(serverSet.has_value(), serverSet ? "" : serverSet.error().message.c_str());
    QCOMPARE(serverSet.value(), (std::vector<std::string>{"browser"}));

    auto serverUpdate = appSettings->update({{"FONT_PATH", "/tmp/font"}}).wait();
    QVERIFY2(serverUpdate.has_value(), serverUpdate ? "" : serverUpdate.error().message.c_str());

    auto serverList = appSettings->alwaysAllowed().wait();
    QVERIFY2(serverList.has_value(), serverList ? "" : serverList.error().message.c_str());
    QCOMPARE(serverList.value(), (std::vector<std::string>{"browser"}));
    QVERIFY(localServer.requests() >= 3);

    // Server stops -> reactive failover without calling reprobe() first:
    // settings calls must wait in the barrier queue and succeed against local SQLite.
    localServer.stop();
    std::error_code ec;
    std::filesystem::remove(instancePath, ec);

    auto localAfter = appSettings->alwaysAllowed().wait();
    QVERIFY2(localAfter.has_value(), localAfter ? "" : localAfter.error().message.c_str());
    QCOMPARE(localAfter.value(), (std::vector<std::string>{"web_fetch"}));
    QCOMPARE(docs->mode(), nodetool::documents::local::BackendMode::Local);

    auto localWriteAfter = appSettings->setToolRule("execute_code", nodetool::ToolRule::AlwaysAllow).wait();
    QVERIFY2(localWriteAfter.has_value(), localWriteAfter ? "" : localWriteAfter.error().message.c_str());
    QCOMPARE(localWriteAfter.value(), (std::vector<std::string>{"execute_code", "web_fetch"}));
  }
};
QTEST_MAIN(HostBackendTests)
#include "HostBackendTests.moc"
