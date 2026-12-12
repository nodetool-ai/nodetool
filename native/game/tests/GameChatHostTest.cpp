#include "editor/EditorBootstrap.h"
#include "editor/EditorController.h"
#include "editor/GameChatHost.h"
#if GAME_EDITOR_HAS_CHAT
#include "editor/GameChatConnection.h"
#include "editor/host/GameHost.h"
#include "backend/ChatBackend.h"
#include "runtime/ChatSession.h"
#include <QAbstractItemModel>
#include <nodetool/secrets/secrets.h>
#include <QJsonDocument>
#include <QMetaProperty>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QWebSocket>
#include <QWebSocketServer>
#include <algorithm>
#include <atomic>
#include <mutex>
#include <thread>
#endif

#include <QByteArray>
#include <QDir>
#include <QGuiApplication>
#include <QImage>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QSignalSpy>
#include <QTemporaryDir>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
#include <QtTest/QtTest>

using namespace nodetool::game;

namespace {

Json makeSample3D(const std::string &docId = "0123456789abcdef0123456789abcdef") {
  return Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 4},
      {"dimension", "3d"},
      {"id", docId},
      {"title", "Audit Arena 3D"},
      {"initialSceneId", "main"},
      {"assets",
       Json::array({{{"id", "hero_model"},
                     {"kind", "model"},
                     {"path", "hero.glb"},
                     {"digest", std::string(64, 'b')},
                     {"size", 64}}})},
      {"scripts",
       Json::array({{{"id", "mover"},
                     {"language", "luau"},
                     {"source", "return { onUpdate = function(ctx) end }"}}})},
      {"scenes",
       Json::array({{{"id", "main"},
                     {"name", "Main Arena"},
                     {"entities",
                      Json::array({{{"id", "hero"},
                                    {"name", "Hero"},
                                    {"transform",
                                     {{"position", Json::array({0.0, 1.0, 0.0})},
                                      {"rotation", Json::array({0.0, 0.0, 0.0, 1.0})},
                                      {"scale", Json::array({1.0, 1.0, 1.0})}}},
                                    {"visual",
                                     {{"kind", "primitive"},
                                      {"shape", "box"},
                                      {"color", Json::array({0.2, 0.7, 0.9, 1.0})},
                                      {"size", Json::array({1.0, 1.0, 1.0})}}}},
                                   {{"id", "rigged"},
                                    {"name", "Rigged Hero"},
                                    {"visual",
                                     {{"kind", "model"}, {"assetId", "hero_model"}}}},
                                   {{"id", "floor"},
                                    {"name", "Floor"},
                                    {"transform",
                                     {{"position", Json::array({0.0, -0.5, 0.0})},
                                      {"rotation", Json::array({0.0, 0.0, 0.0, 1.0})},
                                      {"scale", Json::array({1.0, 1.0, 1.0})}}},
                                    {"visual",
                                     {{"kind", "primitive"},
                                      {"shape", "box"},
                                      {"color", Json::array({0.35, 0.35, 0.4, 1.0})},
                                      {"size", Json::array({10.0, 1.0, 10.0})}}}}})}}})},
  };
}

Json makeSample2D() {
  return Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 5},
      {"dimension", "2d"},
      {"id", "fedcba9876543210fedcba9876543210"},
      {"title", "Audit Platformer 2D"},
      {"initialSceneId", "level1"},
      {"gravity", {{"x", 0.0}, {"y", -18.0}}},
      {"scenes",
       Json::array({{{"id", "level1"},
                     {"name", "Level 1"},
                     {"entities",
                      Json::array({{{"id", "player"},
                                    {"name", "Player"},
                                    {"transform",
                                     {{"x", 0.0},
                                      {"y", 1.0},
                                      {"rotation", 0.0},
                                      {"scaleX", 1.0},
                                      {"scaleY", 1.0}}}}})}}})},
  };
}

#if GAME_EDITOR_HAS_CHAT
// A loopback chat server: answers every tRPC call with empty data and
// accepts the chat WebSocket. Records the raw request heads.
class FakeChatServer final : public QObject {
public:
  QTcpServer http;
  QWebSocketServer websocket{QStringLiteral("game-chat-test"), QWebSocketServer::NonSecureMode};
  QPointer<QWebSocket> peer;
  QList<QPointer<QWebSocket>> peers;
  QList<QByteArray> requests;
  FakeChatServer() {
    connect(&http, &QTcpServer::newConnection, this, [this] {
      while (http.hasPendingConnections()) {
        auto *socket = http.nextPendingConnection();
        connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
          const auto pending = socket->peek(socket->bytesAvailable());
          const auto headerEnd = pending.indexOf("\r\n\r\n");
          if (headerEnd < 0) {
            return;
          }
          requests.append(pending.left(headerEnd));
          if (pending.toLower().contains("upgrade: websocket")) {
            QObject::disconnect(socket, nullptr, this, nullptr);
            websocket.handleConnection(socket);
            return;
          }
          socket->readAll();
          const QByteArray body = R"({"result":{"data":{}}})";
          socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " +
                        QByteArray::number(body.size()) + "\r\n\r\n" + body);
          socket->disconnectFromHost();
        });
      }
    });
    connect(&websocket, &QWebSocketServer::newConnection, this, [this] {
      while (auto *accepted = websocket.nextPendingConnection()) {
        accepted->setParent(this);
        peer = accepted;
        peers.append(accepted);
        connect(accepted, &QWebSocket::textMessageReceived, this, [accepted](const QString &text) {
          if (text.contains(QStringLiteral("set_mode"))) {
            // The server's first acknowledgement is MsgPack.
            accepted->sendBinaryMessage(
                QByteArray::fromHex("81a76d657373616765b04d6f64652073657420746f2074657874"));
          }
        });
      }
    });
  }
  ~FakeChatServer() override {
    http.close();
    websocket.close();
    while (auto *pending = websocket.nextPendingConnection()) {
      delete pending;
    }
    for (const auto &socket : peers) {
      delete socket.data();
    }
  }
  bool listen() { return http.listen(QHostAddress::LocalHost, 0); }
  QUrl url() const { return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(http.serverPort())); }
  bool sawBearer(const QByteArray &token) const {
    return std::any_of(requests.cbegin(), requests.cend(),
                       [&](const QByteArray &head) { return head.contains("Bearer " + token); });
  }
};

// Collects every Qt log message while it lives. One at a time.
class LogCapture {
public:
  LogCapture() {
    instance() = this;
    previous_ = qInstallMessageHandler(&LogCapture::handle);
  }
  ~LogCapture() {
    qInstallMessageHandler(previous_);
    instance() = nullptr;
  }
  LogCapture(const LogCapture &) = delete;
  LogCapture &operator=(const LogCapture &) = delete;
  QString text() const {
    std::lock_guard lock(mutex_);
    return lines_.join(QLatin1Char('\n'));
  }

private:
  static LogCapture *&instance() {
    static LogCapture *current = nullptr;
    return current;
  }
  static void handle(QtMsgType type, const QMessageLogContext &context, const QString &message) {
    if (auto *self = instance()) {
      {
        std::lock_guard lock(self->mutex_);
        self->lines_.append(message);
      }
      if (self->previous_) {
        self->previous_(type, context, message);
      }
    }
  }
  mutable std::mutex mutex_;
  QStringList lines_;
  QtMessageHandler previous_ = nullptr;
};

// Every readable property of `object` and of its child objects, as text, the
// way QML reads them.
QString exposedText(const QObject *object, int depth = 0) {
  QString out;
  const auto *meta = object->metaObject();
  for (int i = 0; i < meta->propertyCount(); ++i) {
    const auto property = meta->property(i);
    if (!property.isReadable()) {
      continue;
    }
    const QVariant value = property.read(object);
    out += QString::fromLatin1(property.name()) + QLatin1Char('=');
    if (auto *child = value.value<QObject *>(); child && depth < 2) {
      out += exposedText(child, depth + 1);
    } else if (auto *model = value.value<QAbstractItemModel *>(); model) {
      for (int row = 0; row < model->rowCount(); ++row) {
        const auto roles = model->roleNames();
        for (auto it = roles.cbegin(); it != roles.cend(); ++it) {
          out += model->data(model->index(row, 0), it.key()).toString();
        }
      }
    } else {
      out += QString::fromUtf8(QJsonDocument::fromVariant(QVariantList{value}).toJson(QJsonDocument::Compact));
    }
    out += QLatin1Char('\n');
  }
  if (depth < 2) {
    for (const auto *child : object->children()) {
      out += exposedText(child, depth + 1);
    }
  }
  return out;
}

struct SignedOutFlag {
  std::atomic<bool> signedOut{false};
};

// A ServerSession on `url` whose authorizer hands out `token` until the flag is set.
std::shared_ptr<nodetool::session::ServerSession> makeSession(const QUrl &url, const std::string &token,
                                                              std::shared_ptr<SignedOutFlag> flag) {
  nodetool::session::SessionOptions options;
  options.baseUrl = url.toString().toStdString();
  options.accountKey = "game-chat-test";
  options.authorizer = [token, flag](std::stop_token) -> nodetool::Result<nodetool::session::Authorization> {
    return nodetool::session::Authorization{token, [flag] { return flag->signedOut.load(); }};
  };
  auto created = nodetool::session::ServerSession::create(std::move(options));
  return created ? std::move(created).value() : nullptr;
}
#endif

} // namespace

class GameChatHostTest final : public QObject {
  Q_OBJECT

private slots:
#if GAME_EDITOR_HAS_CHAT
  // A5a: host mode with a server takes the URL and the authorizer token from
  // the host. A sign-out of the host's account ends the chat connection, and
  // the token reaches neither a log nor a property QML reads.
  void hostChatUsesTheHostAuthorizerAndSignOutRevokesIt() {
    const QByteArray secret = "tok-game-secret-7f3a91";
    FakeChatServer server;
    QVERIFY(server.listen());
    LogCapture logs;
    auto flag = std::make_shared<SignedOutFlag>();
    auto session = makeSession(server.url(), secret.toStdString(), flag);
    QVERIFY(session);
    auto host = GameHost::adopt(nullptr, nullptr, session);
    nt::chat::ChatSession chat;
    {
      GameChatConnection connection(&chat);
      connection.connectToHost(host);
      QTRY_COMPARE_WITH_TIMEOUT(connection.state(), GameChatConnection::State::Server, 5000);
      QTRY_COMPARE_WITH_TIMEOUT(chat.connectionStatus(), QStringLiteral("connected"), 10000);
      QVERIFY(server.sawBearer(secret));
      QVERIFY(!exposedText(&chat).contains(QString::fromLatin1(secret)));
      QVERIFY(!exposedText(&connection).contains(QString::fromLatin1(secret)));

      flag->signedOut = true;
      QTRY_COMPARE_WITH_TIMEOUT(connection.state(), GameChatConnection::State::SignedOut,
                                GameChatConnection::kSignOutCheckMs * 5);
      QVERIFY(session->isRevoked());
      QCOMPARE(chat.connectionStatus(), QStringLiteral("disconnected"));
      QTRY_VERIFY_WITH_TIMEOUT(!server.peer || server.peer->state() != QAbstractSocket::ConnectedState, 5000);
      QVERIFY(!exposedText(&chat).contains(QString::fromLatin1(secret)));
      QVERIFY(!connection.error().contains(QString::fromLatin1(secret)));
    }
    QVERIFY(!logs.text().contains(QString::fromLatin1(secret)));
    GameHost::release(std::move(host));
  }

  // A revocation that the server reports, with no sign-out, also ends the chat.
  void hostChatEndsWhenTheSessionIsRevoked() {
    FakeChatServer server;
    QVERIFY(server.listen());
    auto session = makeSession(server.url(), "tok-revoked", std::make_shared<SignedOutFlag>());
    QVERIFY(session);
    auto host = GameHost::adopt(nullptr, nullptr, session);
    nt::chat::ChatSession chat;
    GameChatConnection connection(&chat);
    connection.connectToHost(host);
    QTRY_COMPARE_WITH_TIMEOUT(connection.state(), GameChatConnection::State::Server, 5000);
    // Revoked from a thread that is not the UI thread.
    std::thread([session] { session->markRevoked(); }).join();
    QTRY_COMPARE_WITH_TIMEOUT(connection.state(), GameChatConnection::State::SignedOut, 5000);
    QCOMPARE(chat.connectionStatus(), QStringLiteral("disconnected"));
    GameHost::release(std::move(host));
  }

  // A5b: a host with no server runs the chat on HostProviderChatBackend with
  // the host's Secrets. The key shows as configured, its value reaches
  // neither a log nor a property QML reads.
  void hostWithoutServerUsesTheProviderBackend() {
    const std::string secret = "sk-game-provider-secret-c41d";
    LogCapture logs;
    auto items = nodetool::secrets::memoryItems();
    QVERIFY(items->write("ANTHROPIC_API_KEY", secret));
    std::shared_ptr<nodetool::Secrets> secrets =
        nodetool::secrets::local(items, {"ANTHROPIC_API_KEY", "OPENAI_API_KEY"});
    auto host = GameHost::adopt(nullptr, nullptr, nullptr, secrets);
    nt::chat::ChatSession chat;
    {
      GameChatConnection connection(&chat);
      connection.connectToHost(host);
      QCOMPARE(connection.state(), GameChatConnection::State::Backend);
      QVERIFY(connection.backend());
      QTRY_COMPARE_WITH_TIMEOUT(chat.connectionStatus(), QStringLiteral("connected"), 5000);
      chat.loadProviderKeys();
      const auto anthropicConfigured = [&chat] {
        for (const auto &row : chat.providerKeys()) {
          const auto map = row.toMap();
          if (map.value("key").toString() == QStringLiteral("ANTHROPIC_API_KEY")) {
            return map.value("configured").toBool();
          }
        }
        return false;
      };
      QTRY_VERIFY_WITH_TIMEOUT(anthropicConfigured(), 15000);
      QVERIFY(!exposedText(&chat).contains(QString::fromStdString(secret)));
      QVERIFY(!exposedText(&connection).contains(QString::fromStdString(secret)));
    }
    QCOMPARE(chat.connectionStatus(), QStringLiteral("disconnected"));
    QVERIFY(!logs.text().contains(QString::fromStdString(secret)));
    GameHost::release(std::move(host));
  }

  // A host with neither a server nor keys leaves the chat disconnected.
  void hostWithoutServerOrKeysFails() {
    auto host = GameHost::adopt(nullptr, nullptr);
    nt::chat::ChatSession chat;
    GameChatConnection connection(&chat);
    bool factoryCalled = false;
    connection.connectToHost(host, [&factoryCalled](std::shared_ptr<nodetool::Secrets>, QString *) {
      factoryCalled = true;
      return std::unique_ptr<nt::chat::ChatBackend>();
    });
    QCOMPARE(connection.state(), GameChatConnection::State::Failed);
    QVERIFY(!factoryCalled);
    QVERIFY(!connection.backend());
    GameHost::release(std::move(host));
  }

  // A5c: file mode connects to the server of SessionOptions when it answers.
  void fileModeConnectsWhenAServerAnswers() {
    FakeChatServer server;
    QVERIFY(server.listen());
    nt::chat::ChatSession chat;
    GameChatConnection connection(&chat);
    connection.connectToServer(server.url(), QStringLiteral("file-mode-token"));
    QCOMPARE(connection.state(), GameChatConnection::State::Server);
    QTRY_COMPARE_WITH_TIMEOUT(chat.connectionStatus(), QStringLiteral("connected"), 10000);
    QVERIFY(server.sawBearer("file-mode-token"));
  }

  // A5c: with no server the session keeps its disconnected state.
  void fileModeWithoutAServerStaysDisconnected() {
    QTcpServer probe;
    QVERIFY(probe.listen(QHostAddress::LocalHost, 0));
    const QUrl url(QStringLiteral("http://127.0.0.1:%1").arg(probe.serverPort()));
    probe.close();
    nt::chat::ChatSession chat;
    GameChatConnection connection(&chat);
    connection.connectToServer(url, {});
    QTest::qWait(1500);
    QVERIFY(chat.connectionStatus() != QStringLiteral("connected"));
    QTRY_COMPARE_WITH_TIMEOUT(chat.connectionStatus(), QStringLiteral("disconnected"), 10000);
  }

  // A host that is already signed out never connects the chat.
  void signedOutHostDoesNotConnect() {
    FakeChatServer server;
    QVERIFY(server.listen());
    auto flag = std::make_shared<SignedOutFlag>();
    flag->signedOut = true;
    auto session = makeSession(server.url(), "tok-old", flag);
    QVERIFY(session);
    auto host = GameHost::adopt(nullptr, nullptr, session);
    nt::chat::ChatSession chat;
    GameChatConnection connection(&chat);
    connection.connectToHost(host);
    QTRY_COMPARE_WITH_TIMEOUT(connection.state(), GameChatConnection::State::SignedOut, 5000);
    QVERIFY(server.requests.isEmpty());
    GameHost::release(std::move(host));
  }
#endif
  void manifestAndScopeValidation() {
    const QVariantList toolList = GameChatHost::tools();
    QCOMPARE(toolList.size(), 26);

    for (const QVariant &entry : toolList) {
      const QVariantMap tool = entry.toMap();
      const QString name = tool.value(QStringLiteral("name")).toString();
      QVERIFY2(name.startsWith(QStringLiteral("ui_game_")), qPrintable(name));
      QVERIFY(GameChatHost::handles(name));
      const QVariantMap params = tool.value(QStringLiteral("parameters")).toMap();
      QCOMPARE(params.value(QStringLiteral("additionalProperties")).toBool(), false);
      const QStringList required = params.value(QStringLiteral("required")).toStringList();
      QVERIFY2(required.contains(QStringLiteral("game_id")), qPrintable(name));
    }

    EditorController controller;
    controller.openDocument(makeSample3D());
    GameChatHost host(controller);

    const QString fullId = host.gameId();
    QCOMPARE(fullId, QStringLiteral("0123456789abcdef0123456789abcdef"));
    const QString shortId = fullId.left(12);

    // Exact match and 12-char prefix both succeed.
    QVERIFY(host.execute(QStringLiteral("ui_game_get_state"), {{QStringLiteral("game_id"), fullId}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(
        host.execute(QStringLiteral("ui_game_get_state"), {{QStringLiteral("game_id"), shortId}})
            .value(QStringLiteral("ok"))
            .toBool());

    // Wrong length or wrong id rejected.
    QVERIFY(!host.execute(QStringLiteral("ui_game_get_state"),
                          {{QStringLiteral("game_id"), fullId.left(11)}})
                 .value(QStringLiteral("ok"))
                 .toBool());
    QVERIFY(!host.execute(QStringLiteral("ui_game_get_state"),
                          {{QStringLiteral("game_id"), QStringLiteral("deadbeef0000")}})
                 .value(QStringLiteral("ok"))
                 .toBool());
    QVERIFY(!host.execute(QStringLiteral("ui_game_get_state"), {})
                 .value(QStringLiteral("ok"))
                 .toBool());

    // Host context uses valid ChatSource "game_assistant".
    const QVariantMap ctx = host.hostContext();
    const QVariantMap uiCtx = ctx.value(QStringLiteral("ui_context")).toMap();
    QCOMPARE(uiCtx.value(QStringLiteral("source")).toString(), QStringLiteral("game_assistant"));
    QCOMPARE(uiCtx.value(QStringLiteral("focused")).toMap().value(QStringLiteral("id")).toString(),
             fullId);
    QVERIFY(ctx.value(QStringLiteral("system_prompt"))
                .toString()
                .contains(QStringLiteral("ui_game_")));
  }

  void documentSceneHierarchyComponentAndScriptTools() {
    QTemporaryDir tmp;
    QVERIFY(tmp.isValid());

    EditorController controller;
    controller.openDocument(makeSample3D());
    GameChatHost host(controller);
    const QString gid = host.gameId();

    auto call = [&](const QString &tool, QVariantMap args = {}, const QString &callId = {}) {
      args.insert(QStringLiteral("game_id"), gid);
      return host.execute(tool, args, callId);
    };

    // Document views + settings + collision matrix.
    QCOMPARE(call(QStringLiteral("ui_game_get_document"),
                  {{QStringLiteral("view"), QStringLiteral("outline")}})
                 .value(QStringLiteral("ok"))
                 .toBool(),
             true);
    QCOMPARE(call(QStringLiteral("ui_game_get_document"),
                  {{QStringLiteral("view"), QStringLiteral("scene")}})
                 .value(QStringLiteral("ok"))
                 .toBool(),
             true);
    QCOMPARE(call(QStringLiteral("ui_game_get_document"),
                  {{QStringLiteral("view"), QStringLiteral("full")}})
                 .value(QStringLiteral("ok"))
                 .toBool(),
             true);

    QVERIFY(call(QStringLiteral("ui_game_settings"),
                 {{QStringLiteral("action"), QStringLiteral("set_document")},
                  {QStringLiteral("title"), QStringLiteral("Renamed Arena")},
                  {QStringLiteral("seed"), 42},
                  {QStringLiteral("tick_rate"), 60.0},
                  {QStringLiteral("width"), 1600},
                  {QStringLiteral("height"), 900}})
                .value(QStringLiteral("ok"))
                .toBool());
    QCOMPARE(controller.documentTitle(), QStringLiteral("Renamed Arena"));
    QCOMPARE(controller.documentSeed(), 42);
    QCOMPARE(controller.documentWidth(), 1600);

    QVERIFY(call(QStringLiteral("ui_game_settings"),
                 {{QStringLiteral("action"), QStringLiteral("set_collision_bit")},
                  {QStringLiteral("layer_a"), 0},
                  {QStringLiteral("layer_b"), 1},
                  {QStringLiteral("enabled"), false}})
                .value(QStringLiteral("ok"))
                .toBool());
    QCOMPARE(controller.collisionMaskBit(0, 1), false);

    // Scene settings + environment preset + add/select/remove scene.
    QVERIFY(call(QStringLiteral("ui_game_scene"),
                 {{QStringLiteral("action"), QStringLiteral("update_settings")},
                  {QStringLiteral("settings"),
                   QVariantMap{{QStringLiteral("name"), QStringLiteral("Arena Prime")},
                               {QStringLiteral("gravityY"), -12.0},
                               {QStringLiteral("fogEnabled"), true}}}})
                .value(QStringLiteral("ok"))
                .toBool());
    QCOMPARE(controller.activeSceneName(), QStringLiteral("Arena Prime"));
    QCOMPARE(controller.activeSceneFogEnabled(), true);

    QVERIFY(call(QStringLiteral("ui_game_scene"),
                 {{QStringLiteral("action"), QStringLiteral("apply_environment_preset")},
                  {QStringLiteral("preset"), QStringLiteral("sunset")}})
                .value(QStringLiteral("ok"))
                .toBool());

    // Hierarchy: preset spawn, reparent, copy/paste, duplicate, delete.
    const QVariantMap added = call(QStringLiteral("ui_game_hierarchy"),
                                   {{QStringLiteral("action"), QStringLiteral("add_preset")},
                                    {QStringLiteral("preset"), QStringLiteral("sphere")}});
    QVERIFY(added.value(QStringLiteral("ok")).toBool());
    const QString sphereId = added.value(QStringLiteral("entityId")).toString();
    QVERIFY(!sphereId.isEmpty());

    QVERIFY(call(QStringLiteral("ui_game_hierarchy"),
                 {{QStringLiteral("action"), QStringLiteral("reparent")},
                  {QStringLiteral("entity_id"), sphereId},
                  {QStringLiteral("new_parent_id"), QStringLiteral("hero")}})
                .value(QStringLiteral("ok"))
                .toBool());

    QVERIFY(call(QStringLiteral("ui_game_select"),
                 {{QStringLiteral("mode"), QStringLiteral("replace")},
                  {QStringLiteral("entity_id"), sphereId}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_hierarchy"),
                 {{QStringLiteral("action"), QStringLiteral("copy")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_hierarchy"),
                 {{QStringLiteral("action"), QStringLiteral("paste")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_hierarchy"),
                 {{QStringLiteral("action"), QStringLiteral("delete")}})
                .value(QStringLiteral("ok"))
                .toBool());

    // Inspect + edit entity + Euler rotation + drag conflict guard.
    const QVariantMap inspected = call(QStringLiteral("ui_game_inspect_entity"),
                                       {{QStringLiteral("entity_id"), QStringLiteral("hero")}});
    QVERIFY(inspected.value(QStringLiteral("ok")).toBool());
    QVERIFY(!inspected.value(QStringLiteral("inspectorRows")).toList().isEmpty());

    QVERIFY(controller.beginDrag(QStringLiteral("translate")));
    const QVariantMap blocked =
        call(QStringLiteral("ui_game_edit_entity"),
             {{QStringLiteral("action"), QStringLiteral("set_field")},
              {QStringLiteral("entity_id"), QStringLiteral("hero")},
              {QStringLiteral("path"), QStringLiteral("name")},
              {QStringLiteral("value"), QStringLiteral("Blocked")}});
    QCOMPARE(blocked.value(QStringLiteral("ok")).toBool(), false);
    QVERIFY(call(QStringLiteral("ui_game_viewport"),
                 {{QStringLiteral("action"), QStringLiteral("cancel_drag")}})
                .value(QStringLiteral("ok"))
                .toBool());

    QVERIFY(call(QStringLiteral("ui_game_edit_entity"),
                 {{QStringLiteral("action"), QStringLiteral("set_field")},
                  {QStringLiteral("entity_id"), QStringLiteral("hero")},
                  {QStringLiteral("path"), QStringLiteral("name")},
                  {QStringLiteral("value"), QStringLiteral("Hero Updated")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_edit_entity"),
                 {{QStringLiteral("action"), QStringLiteral("set_rotation_euler")},
                  {QStringLiteral("entity_id"), QStringLiteral("hero")},
                  {QStringLiteral("pitch"), 0.0},
                  {QStringLiteral("yaw"), 45.0},
                  {QStringLiteral("roll"), 0.0}})
                .value(QStringLiteral("ok"))
                .toBool());

    // Components + particles + animation graph.
    QVERIFY(call(QStringLiteral("ui_game_particles"),
                 {{QStringLiteral("action"), QStringLiteral("add_emitter")},
                  {QStringLiteral("entity_id"), QStringLiteral("hero")},
                  {QStringLiteral("preset"), QStringLiteral("fire")}})
                .value(QStringLiteral("ok"))
                .toBool());
    const QVariantMap pState = call(QStringLiteral("ui_game_particles"),
                                    {{QStringLiteral("action"), QStringLiteral("get")},
                                     {QStringLiteral("entity_id"), QStringLiteral("hero")}});
    QCOMPARE(pState.value(QStringLiteral("hasParticlesComponent")).toBool(), true);
    const QVariantList emitters = pState.value(QStringLiteral("emitters")).toList();
    QVERIFY(!emitters.isEmpty());
    const QString emitterId = emitters.first().toMap().value(QStringLiteral("emitterId")).toString();
    QVERIFY(call(QStringLiteral("ui_game_particles"),
                 {{QStringLiteral("action"), QStringLiteral("set_field")},
                  {QStringLiteral("entity_id"), QStringLiteral("hero")},
                  {QStringLiteral("emitter_id"), emitterId},
                  {QStringLiteral("field"), QStringLiteral("rate")},
                  {QStringLiteral("value"), 55.0}})
                .value(QStringLiteral("ok"))
                .toBool());

    QVERIFY(call(QStringLiteral("ui_game_animation_graph"),
                 {{QStringLiteral("action"), QStringLiteral("ensure")},
                  {QStringLiteral("entity_id"), QStringLiteral("rigged")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_animation_graph"),
                 {{QStringLiteral("action"), QStringLiteral("add_state")},
                  {QStringLiteral("entity_id"), QStringLiteral("rigged")},
                  {QStringLiteral("state_name"), QStringLiteral("run")},
                  {QStringLiteral("gltf_clip_name"), QStringLiteral("clip:1")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_animation_graph"),
                 {{QStringLiteral("action"), QStringLiteral("update_state")},
                  {QStringLiteral("entity_id"), QStringLiteral("rigged")},
                  {QStringLiteral("state_name"), QStringLiteral("run")},
                  {QStringLiteral("new_state_name"), QStringLiteral("sprint")},
                  {QStringLiteral("gltf_clip_name"), QStringLiteral("clip:2")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_animation_graph"),
                 {{QStringLiteral("action"), QStringLiteral("set_settings")},
                  {QStringLiteral("entity_id"), QStringLiteral("rigged")},
                  {QStringLiteral("initial_clip"), QStringLiteral("sprint")},
                  {QStringLiteral("playback_rate"), 1.25},
                  {QStringLiteral("loop"), true}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_animation_graph"),
                 {{QStringLiteral("action"), QStringLiteral("remove_state")},
                  {QStringLiteral("entity_id"), QStringLiteral("rigged")},
                  {QStringLiteral("state_name"), QStringLiteral("sprint")}})
                .value(QStringLiteral("ok"))
                .toBool());

    // Scripts + behaviors + isolated diagnostic soak runner.
    QVERIFY(call(QStringLiteral("ui_game_script"),
                 {{QStringLiteral("action"), QStringLiteral("create")},
                  {QStringLiteral("script_id"), QStringLiteral("spinner")},
                  {QStringLiteral("source"),
                   QStringLiteral("return { onUpdate = function(ctx) end }")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_script"),
                 {{QStringLiteral("action"), QStringLiteral("attach")},
                  {QStringLiteral("entity_id"), QStringLiteral("hero")},
                  {QStringLiteral("script_id"), QStringLiteral("spinner")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QCOMPARE(call(QStringLiteral("ui_game_script"),
                  {{QStringLiteral("action"), QStringLiteral("get")},
                   {QStringLiteral("script_id"), QStringLiteral("spinner")}})
                 .value(QStringLiteral("language"))
                 .toString(),
             QStringLiteral("luau"));

    QSignalSpy diagSpy(&host, &GameChatHost::toolCompleted);
    const QVariantMap diagStarted = call(
        QStringLiteral("ui_game_script_diagnostic"),
        {{QStringLiteral("action"), QStringLiteral("run")},
         {QStringLiteral("seconds"), 1},
         {QStringLiteral("wait"), true}},
        QStringLiteral("diag-call-1"));
    QVERIFY(diagStarted.value(QStringLiteral("ok")).toBool());
    if (diagStarted.value(QStringLiteral("deferred")).toBool()) {
      QTRY_VERIFY_WITH_TIMEOUT(diagSpy.count() == 1, 10000);
      QCOMPARE(diagSpy.at(0).at(0).toString(), QStringLiteral("diag-call-1"));
      QVERIFY(diagSpy.at(0).at(1).toMap().value(QStringLiteral("ok")).toBool());
    }

    // Play + deterministic multi-tick step + console + profiler + history + save/open.
    const QVariantMap stepped = call(
        QStringLiteral("ui_game_play"),
        {{QStringLiteral("action"), QStringLiteral("step")},
         {QStringLiteral("ticks"), 3},
         {QStringLiteral("held_actions"), QVariantList{QStringLiteral("forward")}}});
    QVERIFY(stepped.value(QStringLiteral("ok")).toBool());
    QCOMPARE(stepped.value(QStringLiteral("steppedTicks")).toInt(), 3);
    QVERIFY(call(QStringLiteral("ui_game_play"),
                 {{QStringLiteral("action"), QStringLiteral("save_state")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_play"),
                 {{QStringLiteral("action"), QStringLiteral("load_state")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_play"),
                 {{QStringLiteral("action"), QStringLiteral("stop")}})
                .value(QStringLiteral("ok"))
                .toBool());

    QVERIFY(call(QStringLiteral("ui_game_console"),
                 {{QStringLiteral("action"), QStringLiteral("append")},
                  {QStringLiteral("level"), QStringLiteral("warning")},
                  {QStringLiteral("message"), QStringLiteral("Audit test warning")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_console"),
                 {{QStringLiteral("action"), QStringLiteral("read")}})
                .value(QStringLiteral("warningCount"))
                .toInt() >= 1);

    // The console keeps the raw entity name, also when it equals the id or
    // names no entity, and search matches it.
    QVERIFY(call(QStringLiteral("ui_game_console"),
                 {{QStringLiteral("action"), QStringLiteral("append")},
                  {QStringLiteral("message"), QStringLiteral("Same name")},
                  {QStringLiteral("scene_id"), QStringLiteral("main")},
                  {QStringLiteral("entity_id"), QStringLiteral("crate")},
                  {QStringLiteral("entity_name"), QStringLiteral("crate")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_console"),
                 {{QStringLiteral("action"), QStringLiteral("append")},
                  {QStringLiteral("message"), QStringLiteral("No entity")},
                  {QStringLiteral("entity_name"), QStringLiteral("Narrator")}})
                .value(QStringLiteral("ok"))
                .toBool());
    const auto consoleEntry = [&](const QString &message) {
      const QVariantList entries = call(QStringLiteral("ui_game_console"),
                                        {{QStringLiteral("action"), QStringLiteral("read")},
                                         {QStringLiteral("limit"), 200}})
                                       .value(QStringLiteral("entries"))
                                       .toList();
      for (const QVariant &entry : entries) {
        if (entry.toMap().value(QStringLiteral("message")).toString() == message) {
          return entry.toMap();
        }
      }
      return QVariantMap{};
    };
    const QVariantMap sameName = consoleEntry(QStringLiteral("Same name"));
    QCOMPARE(sameName.value(QStringLiteral("entityName")).toString(), QStringLiteral("crate"));
    QCOMPARE(sameName.value(QStringLiteral("entityId")).toString(), QStringLiteral("crate"));
    QCOMPARE(sameName.value(QStringLiteral("sceneId")).toString(), QStringLiteral("main"));
    const QVariantMap noEntity = consoleEntry(QStringLiteral("No entity"));
    QCOMPARE(noEntity.value(QStringLiteral("entityName")).toString(), QStringLiteral("Narrator"));
    QVERIFY(noEntity.value(QStringLiteral("entityId")).toString().isEmpty());
    const QVariantMap searched = call(QStringLiteral("ui_game_console"),
                                      {{QStringLiteral("action"), QStringLiteral("set_filter")},
                                       {QStringLiteral("search_text"), QStringLiteral("narrator")}});
    QCOMPARE(searched.value(QStringLiteral("entries")).toList().size(), 1);
    QVERIFY(call(QStringLiteral("ui_game_console"),
                 {{QStringLiteral("action"), QStringLiteral("set_filter")},
                  {QStringLiteral("search_text"), QString()}})
                .value(QStringLiteral("ok"))
                .toBool());

    QVERIFY(call(QStringLiteral("ui_game_profiler"),
                 {{QStringLiteral("action"), QStringLiteral("start_recording")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_profiler"),
                 {{QStringLiteral("action"), QStringLiteral("stop_recording")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_profiler"),
                 {{QStringLiteral("action"), QStringLiteral("export_json")}})
                .value(QStringLiteral("jsonBytes"))
                .toInt() > 0);

    // Dry-run transact + undo/redo.
    const QVariantMap dryRun = call(
        QStringLiteral("ui_game_transact"),
        {{QStringLiteral("operations"),
          QVariantList{QVariantMap{{QStringLiteral("kind"), QStringLiteral("setTitle")},
                                   {QStringLiteral("title"), QStringLiteral("Dry Run")}}}},
         {QStringLiteral("dry_run"), true}});
    QVERIFY(dryRun.value(QStringLiteral("ok")).toBool());
    QVERIFY(call(QStringLiteral("ui_game_history"),
                 {{QStringLiteral("action"), QStringLiteral("undo")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QVERIFY(call(QStringLiteral("ui_game_history"),
                 {{QStringLiteral("action"), QStringLiteral("redo")}})
                .value(QStringLiteral("ok"))
                .toBool());

    // Save to disk and re-open. hero.glb is missing: the asset load reports a
    // diagnostic and the process keeps running.
    const QString savePath = tmp.filePath(QStringLiteral("saved-game.json"));
    QSignalSpy ioDone(&host, &GameChatHost::toolCompleted);
    // Without a call ID the result could not be delivered, so the call is refused.
    QVERIFY(!call(QStringLiteral("ui_game_document_io"),
                  {{QStringLiteral("action"), QStringLiteral("save")},
                   {QStringLiteral("path"), savePath}})
                 .value(QStringLiteral("ok"))
                 .toBool());
    const QVariantMap saveStarted = call(QStringLiteral("ui_game_document_io"),
                                         {{QStringLiteral("action"), QStringLiteral("save")},
                                          {QStringLiteral("path"), savePath}},
                                         QStringLiteral("save-call"));
    QVERIFY(saveStarted.value(QStringLiteral("deferred")).toBool());
    QVERIFY(ioDone.isEmpty());
    QTRY_COMPARE_WITH_TIMEOUT(ioDone.count(), 1, 10000);
    QCOMPARE(ioDone.at(0).at(0).toString(), QStringLiteral("save-call"));
    QVERIFY(ioDone.at(0).at(1).toMap().value(QStringLiteral("ok")).toBool());
    QCOMPARE(ioDone.at(0).at(1).toMap().value(QStringLiteral("saveState")).toString(),
             QStringLiteral("Saved"));
    // The answer arrives after the write landed.
    QVERIFY(QFileInfo::exists(savePath));
    QVERIFY(call(QStringLiteral("ui_game_document_io"),
                 {{QStringLiteral("action"), QStringLiteral("open")},
                  {QStringLiteral("path"), savePath}},
                 QStringLiteral("open-call"))
                .value(QStringLiteral("deferred"))
                .toBool());
    QTRY_COMPARE_WITH_TIMEOUT(ioDone.count(), 2, 10000);
    QCOMPARE(ioDone.at(1).at(0).toString(), QStringLiteral("open-call"));
    QVERIFY(ioDone.at(1).at(1).toMap().value(QStringLiteral("ok")).toBool());
    QCOMPARE(ioDone.at(1).at(1).toMap().value(QStringLiteral("path")).toString(), savePath);
    QVERIFY(call(QStringLiteral("ui_game_document_io"),
                 {{QStringLiteral("action"), QStringLiteral("discard_draft")}},
                 QStringLiteral("discard-call"))
                .value(QStringLiteral("deferred"))
                .toBool());
    QTRY_COMPARE_WITH_TIMEOUT(ioDone.count(), 3, 10000);
    QVERIFY(ioDone.at(2).at(1).toMap().value(QStringLiteral("discarded")).toBool());

    // editor.save through run_command also answers when the write lands (D9).
    const QVariantMap commandSave = call(QStringLiteral("ui_game_run_command"),
                                         {{QStringLiteral("command_id"), QStringLiteral("editor.save")}},
                                         QStringLiteral("command-save-call"));
    QVERIFY(commandSave.value(QStringLiteral("deferred")).toBool());
    QTRY_COMPARE_WITH_TIMEOUT(ioDone.count(), 4, 10000);
    QCOMPARE(ioDone.at(3).at(0).toString(), QStringLiteral("command-save-call"));
    QVERIFY(ioDone.at(3).at(1).toMap().value(QStringLiteral("ok")).toBool());

    // Commands & shortcuts.
    const QVariantMap cmds = call(QStringLiteral("ui_game_list_commands"));
    QVERIFY(cmds.value(QStringLiteral("ok")).toBool());
    QVERIFY(cmds.value(QStringLiteral("commands")).toList().size() >= 25);
    // The filter is a substring match in table order, not the palette's fuzzy rank.
    const auto commandIds = [&](const QString &filter) {
      QStringList ids;
      const QVariantList list = call(QStringLiteral("ui_game_list_commands"),
                                     {{QStringLiteral("filter"), filter}})
                                    .value(QStringLiteral("commands"))
                                    .toList();
      for (const QVariant &entry : list) {
        ids << entry.toMap().value(QStringLiteral("commandId")).toString();
      }
      return ids;
    };
    QStringList expectedTools;
    for (const QString &id : commandIds(QString())) {
      if (id.contains(QStringLiteral("tool."))) {
        expectedTools << id;
      }
    }
    QVERIFY(expectedTools.size() >= 2);
    const QStringList toolIds = commandIds(QStringLiteral("tool."));
    QVERIFY(toolIds.size() >= expectedTools.size());
    const QStringList allIds = commandIds(QString());
    for (qsizetype i = 1; i < toolIds.size(); ++i) {
      const QStringList &all = allIds;
      QVERIFY(all.indexOf(toolIds[i - 1]) < all.indexOf(toolIds[i]));
    }
    QVERIFY(commandIds(QStringLiteral("trtt")).isEmpty());
    QVERIFY(call(QStringLiteral("ui_game_run_command"),
                 {{QStringLiteral("command_id"), QStringLiteral("tool.rotate")}})
                .value(QStringLiteral("ok"))
                .toBool());
    QCOMPARE(controller.transformTool(), QStringLiteral("rotate"));
    QVERIFY(call(QStringLiteral("ui_game_shortcuts"),
                 {{QStringLiteral("action"), QStringLiteral("find_conflict")},
                  {QStringLiteral("command_id"), QStringLiteral("tool.rotate")},
                  {QStringLiteral("sequence"), QStringLiteral("W")}})
                .value(QStringLiteral("conflictCommandId"))
                .toString() == QStringLiteral("tool.move"));
  }

  void offscreenShellLayoutAndViewportCapture() {
    EditorController controller;
    controller.openDocument(makeSample2D());

    QQmlEngine engine;
    OffscreenRenderHost renderHost;
#if QT_CONFIG(vulkan)
    QVERIFY(renderHost.initialize(QSize(960, 600), vulkan_));
#else
    QVERIFY(renderHost.initialize(QSize(960, 600)));
#endif
    auto content = loadGameEditorContent(engine, *renderHost.window(), controller);
    QVERIFY(content != nullptr);
    QVERIFY(controller.shellRoot() != nullptr);
    QVERIFY(controller.dockStore() != nullptr);
    QVERIFY(controller.viewport() != nullptr);

    controller.setOffscreenGrabber([&renderHost] {
      renderHost.renderFrame();
      return renderHost.grabImage();
    });
    for (int i = 0; i < 3; ++i) {
      renderHost.renderFrame();
    }

    GameChatHost host(controller);
    const QString gid = host.gameId();
    auto call = [&](const QString &tool, QVariantMap args = {}, const QString &callId = {}) {
      args.insert(QStringLiteral("game_id"), gid);
      return host.execute(tool, args, callId);
    };

    // Dock layout & theme control through EditorShellBridge.
    const QVariantMap layout = call(QStringLiteral("ui_game_layout"),
                                    {{QStringLiteral("action"), QStringLiteral("get")}});
    QVERIFY(layout.value(QStringLiteral("ok")).toBool());
    QCOMPARE(layout.value(QStringLiteral("attached")).toBool(), true);
    QVERIFY(layout.value(QStringLiteral("visiblePanels"))
                .toStringList()
                .contains(QStringLiteral("viewport")));

    QVERIFY(call(QStringLiteral("ui_game_layout"),
                 {{QStringLiteral("action"), QStringLiteral("reveal_panel")},
                  {QStringLiteral("panel_id"), QStringLiteral("console")}})
                .value(QStringLiteral("ok"))
                .toBool());
    const QVariantMap darkTheme = call(QStringLiteral("ui_game_layout"),
                                       {{QStringLiteral("action"), QStringLiteral("set_theme")},
                                        {QStringLiteral("theme"), QStringLiteral("light")}});
    QVERIFY(darkTheme.value(QStringLiteral("ok")).toBool());
    QCOMPARE(darkTheme.value(QStringLiteral("theme")).toString(), QStringLiteral("light"));

    // Viewport capture (cropped viewport + hide_overlays restore).
    const int maskBefore = controller.overlaysMask();
    const QVariantMap shot = call(QStringLiteral("ui_game_capture_viewport"),
                                  {{QStringLiteral("target"), QStringLiteral("viewport")},
                                   {QStringLiteral("width"), 480},
                                   {QStringLiteral("hide_overlays"), true}});
    QVERIFY(shot.value(QStringLiteral("ok")).toBool());
    QCOMPARE(controller.overlaysMask(), maskBefore);
    const QVariantMap imgContent = shot.value(QStringLiteral("image_content")).toMap();
    const QString uri = imgContent.value(QStringLiteral("uri")).toString();
    QVERIFY(uri.startsWith(QStringLiteral("data:image/jpeg;base64,")));
    const QByteArray rawBytes =
        QByteArray::fromBase64(uri.mid(QStringLiteral("data:image/jpeg;base64,").size()).toLatin1());
    QImage decoded;
    QVERIFY(decoded.loadFromData(rawBytes, "JPEG"));
    QVERIFY(decoded.width() > 0 && decoded.width() <= 480);
    QVERIFY(decoded.height() > 0);

    // Full window capture also works.
    const QVariantMap winShot = call(QStringLiteral("ui_game_capture_viewport"),
                                     {{QStringLiteral("target"), QStringLiteral("window")},
                                      {QStringLiteral("width"), 640}});
    QVERIFY(winShot.value(QStringLiteral("ok")).toBool());
    QCOMPARE(winShot.value(QStringLiteral("width")).toInt(), 640);
  }

#if QT_CONFIG(vulkan)
public:
  QVulkanInstance *vulkan_ = nullptr;
#endif
};

int main(int argc, char **argv) {
  if (qgetenv("QT_QPA_PLATFORM") == "offscreen") {
    // The Qt offscreen QPA plugin cannot create a platform Vulkan surface.
    qunsetenv("QSG_RHI_BACKEND");
  }
  QGuiApplication app(argc, argv);
  const bool useVulkan = qgetenv("QSG_RHI_BACKEND") == "vulkan";
#if QT_CONFIG(vulkan)
  QVulkanInstance vulkan;
  if (useVulkan) {
    QQuickWindow::setGraphicsApi(QSGRendererInterface::Vulkan);
    vulkan.setApiVersion(QVersionNumber(1, 1));
    if (!vulkan.create()) {
      return 1;
    }
  }
#else
  if (useVulkan) {
    qCritical("Vulkan was requested, but this Qt build has no Vulkan support");
    return 1;
  }
#endif
  GameChatHostTest test;
#if QT_CONFIG(vulkan)
  if (useVulkan) {
    test.vulkan_ = &vulkan;
  }
#endif
  return QTest::qExec(&test, argc, argv);
}
#include "GameChatHostTest.moc"
