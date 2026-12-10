#include "server/ChatClient.h"
#include <QByteArray>
#include <QFile>
#include <QImage>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QSignalSpy>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QTemporaryFile>
#include <QWebSocket>
#include <QWebSocketServer>
#include <QtTest>
#include <algorithm>
#include <chrono>
#include <cstddef>
#include <memory>
#include <thread>

using namespace nt::chat;

namespace {

// Minimal loopback HTTP + WebSocket test server for ChatClient unit tests.
// GUI thread only (Qt event loop).
class LoopbackChatServer : public QObject {
public:
  QTcpServer http;
  QWebSocketServer ws{QStringLiteral("chat-client-test"),
                      QWebSocketServer::NonSecureMode};
  QPointer<QWebSocket> peer;
  QList<QByteArray> wsUpgradeHeaders;
  QList<QByteArray> httpRequests;
  QList<QJsonObject> wsFrames;
  QPointer<QTcpSocket> heldSocket;
  bool textModeAck = false;
  bool holdCalls = false;
  bool holdUploads = false;
  bool failUploads = false;
  bool redirectNext = false;
  QByteArray redirectLocation;

  LoopbackChatServer() {
    connect(&http, &QTcpServer::newConnection, this, [this] {
      while (http.hasPendingConnections()) {
        auto *socket = http.nextPendingConnection();
        connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
          const auto pending = socket->peek(socket->bytesAvailable());
          const auto headerEnd = pending.indexOf("\r\n\r\n");
          if (headerEnd < 0) {
            return;
          }
          if (pending.toLower().contains("upgrade: websocket")) {
            wsUpgradeHeaders.append(pending.left(headerEnd));
            QObject::disconnect(socket, nullptr, this, nullptr);
            ws.handleConnection(socket);
            return;
          }
          int contentLength = 0;
          for (const auto &line : pending.left(headerEnd).split('\n')) {
            if (line.toLower().startsWith("content-length:")) {
              contentLength = line.mid(line.indexOf(':') + 1).trimmed().toInt();
            }
          }
          if (pending.size() < headerEnd + 4 + contentLength) {
            return;
          }
          const auto raw = socket->readAll();
          httpRequests.append(raw);
          const auto firstLine = raw.left(raw.indexOf("\r\n"));
          const auto target = firstLine.split(' ').value(1);

          if (redirectNext) {
            redirectNext = false;
            const auto location = redirectLocation.isEmpty()
                                      ? QByteArray("http://127.0.0.1:1/leak")
                                      : redirectLocation;
            socket->write(
                "HTTP/1.1 302 Found\r\n"
                "Location: " +
                location +
                "\r\n"
                "Connection: close\r\n"
                "Content-Length: 0\r\n\r\n");
            socket->disconnectFromHost();
            return;
          }

          if (target.startsWith("/trpc/slow.call") && holdCalls) {
            heldSocket = socket;
            return;
          }
          if (target.startsWith("/trpc/error.call")) {
            const QByteArray body =
                R"({"error":{"message":"Denied by server"}})";
            socket->write(
                "HTTP/1.1 403 Forbidden\r\n"
                "Content-Type: application/json\r\n"
                "Connection: close\r\n"
                "Content-Length: " +
                QByteArray::number(body.size()) + "\r\n\r\n" + body);
            socket->disconnectFromHost();
            return;
          }
          if (target.startsWith("/trpc/")) {
            const QByteArray body =
                R"({"result":{"data":{"ok":true,"path":")" + target + R"("}}})";
            socket->write(
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: application/json\r\n"
                "Connection: close\r\n"
                "Content-Length: " +
                QByteArray::number(body.size()) + "\r\n\r\n" + body);
            socket->disconnectFromHost();
            return;
          }
          if (target.startsWith("/api/assets")) {
            heldSocket = socket;
            if (holdUploads) {
              return;
            }
            const auto status =
                failUploads ? QByteArray("HTTP/1.1 500 Internal Server Error\r\n")
                            : QByteArray("HTTP/1.1 200 OK\r\n");
            const auto body =
                failUploads
                    ? QByteArray(R"({"error":"Upload failed"})")
                    : QByteArray(
                          R"({"id":"1234567890abcdef1234567890abcdef","name":"note.txt","content_type":"text/plain"})");
            socket->write(status +
                          "Content-Type: application/json\r\n"
                          "Connection: close\r\n"
                          "Content-Length: " +
                          QByteArray::number(body.size()) + "\r\n\r\n" + body);
            socket->disconnectFromHost();
            return;
          }
          if (target == "/media/clip.mp3") {
            const QByteArray body("ID3-fake-mp3-bytes");
            socket->write(
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: audio/mpeg; charset=binary\r\n"
                "Connection: close\r\n"
                "Content-Length: " +
                QByteArray::number(body.size()) + "\r\n\r\n" + body);
            socket->disconnectFromHost();
            return;
          }
          if (target == "/media/bad.txt") {
            const QByteArray body("plain text");
            socket->write(
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: text/plain\r\n"
                "Connection: close\r\n"
                "Content-Length: " +
                QByteArray::number(body.size()) + "\r\n\r\n" + body);
            socket->disconnectFromHost();
            return;
          }
          if (target == "/media/pixel.png") {
            QImage img(2, 2, QImage::Format_RGBA8888);
            img.fill(Qt::red);
            QByteArray png;
            QBuffer buf(&png);
            buf.open(QIODevice::WriteOnly);
            img.save(&buf, "PNG");
            socket->write(
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: image/png\r\n"
                "Connection: close\r\n"
                "Content-Length: " +
                QByteArray::number(png.size()) + "\r\n\r\n" + png);
            socket->disconnectFromHost();
            return;
          }
          if (target == "/media/vector.svg") {
            const QByteArray svg("<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
            socket->write(
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: image/svg+xml\r\n"
                "Connection: close\r\n"
                "Content-Length: " +
                QByteArray::number(svg.size()) + "\r\n\r\n" + svg);
            socket->disconnectFromHost();
            return;
          }
          socket->write(
              "HTTP/1.1 404 Not Found\r\n"
              "Connection: close\r\n"
              "Content-Length: 0\r\n\r\n");
          socket->disconnectFromHost();
        });
      }
    });

    connect(&ws, &QWebSocketServer::newConnection, this, [this] {
      peer = ws.nextPendingConnection();
      peer->setParent(&ws);
      connect(peer, &QWebSocket::textMessageReceived, this,
              [this](const QString &text) {
                const auto obj = QJsonDocument::fromJson(text.toUtf8()).object();
                wsFrames.append(obj);
                if (obj["command"] == "set_mode") {
                  if (textModeAck) {
                    peer->sendTextMessage(R"({"message":"Mode set to text"})");
                  } else {
                    peer->sendBinaryMessage(QByteArray::fromHex(
                        "81a76d657373616765b04d6f64652073657420746f2074657874"));
                  }
                }
              });
    });
  }

  bool listen() { return http.listen(QHostAddress::LocalHost, 0); }

  QUrl url() const {
    return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(http.serverPort()));
  }

  int countFrames(const QString &key, const QString &value) const {
    return static_cast<int>(std::count_if(
        wsFrames.cbegin(), wsFrames.cend(),
        [&](const QJsonObject &frame) { return frame[key] == value; }));
  }
};

// Listening loopback server used as a 3xx redirect target to verify ChatClient
// never follows redirects (maxRedirects = 0). GUI thread only.
class RedirectTargetServer : public QObject {
public:
  QTcpServer server;
  int requestCount = 0;

  RedirectTargetServer() {
    connect(&server, &QTcpServer::newConnection, this, [this] {
      while (server.hasPendingConnections()) {
        ++requestCount;
        auto *socket = server.nextPendingConnection();
        socket->write(
            "HTTP/1.1 200 OK\r\n"
            "Content-Type: application/json\r\n"
            "Connection: close\r\n"
            "Content-Length: 23\r\n\r\n"
            R"({"result":{"data":{}}})");
        socket->disconnectFromHost();
      }
    });
  }

  bool listen() { return server.listen(QHostAddress::LocalHost, 0); }

  QByteArray leakUrl() const {
    return QStringLiteral("http://127.0.0.1:%1/leak")
        .arg(server.serverPort())
        .toUtf8();
  }
};

} // namespace

class ChatClientTests : public QObject {
  Q_OBJECT
private slots:
  void urlValidationAndRemoteHttpRejection() {
    ChatClient client;
    QSignalSpy errors(&client, &ChatClient::errorOccurred);

    client.connectToServer(QUrl("ftp://example.com"), {});
    QCOMPARE(errors.size(), 1);
    QVERIFY(errors.last().first().toString().contains("HTTP or HTTPS"));

    client.connectToServer(QUrl("https://user:secret@example.com"), {});
    QCOMPARE(errors.size(), 2);
    QVERIFY(errors.last().first().toString().contains("without credentials"));

    client.connectToServer(QUrl("http://example.com:8000"),
                           QStringLiteral("secret-token"));
    QCOMPARE(errors.size(), 3);
    QVERIFY(errors.last().first().toString().contains("HTTPS for remote"));
  }

  void connectSetModePingPongEventsAndDisconnectFromHandler() {
    LoopbackChatServer server;
    QVERIFY(server.listen());

    ChatClient client;
    QStringList statuses;
    QList<QJsonObject> events;
    connect(&client, &ChatClient::statusChanged, this,
            [&](const QString &status) { statuses.append(status); });
    connect(&client, &ChatClient::eventReceived, this,
            [&](const QJsonObject &event) {
              events.append(event);
              if (event["type"] == "disconnect_now") {
                client.disconnectFromServer();
              }
            });

    client.connectToServer(server.url(), QStringLiteral("loopback-token"));
    QTRY_VERIFY(client.ready());
    QVERIFY(statuses.contains(QStringLiteral("connecting")));
    QCOMPARE(statuses.last(), QStringLiteral("connected"));

    QVERIFY(!server.wsUpgradeHeaders.isEmpty());
    const auto upgrade = server.wsUpgradeHeaders.last().toLower();
    QVERIFY(upgrade.contains("x-nodetool-client: native-chat"));
    QVERIFY(upgrade.contains("authorization: bearer loopback-token"));

    QTRY_COMPARE(server.countFrames("command", "set_mode"), 1);
    QTRY_COMPARE(server.countFrames("command", "set_open_project"), 1);
    QCOMPARE(server.wsFrames.last()["data"].toObject()["project_id"].toString(),
             QStringLiteral("default"));

    client.setOpenProject(QStringLiteral("proj-42"));
    QTRY_COMPARE(server.countFrames("command", "set_open_project"), 2);
    QCOMPARE(server.wsFrames.last()["data"].toObject()["project_id"].toString(),
             QStringLiteral("proj-42"));

    QVERIFY(server.peer);
    server.peer->sendTextMessage(R"({"type":"ping"})");
    QTRY_COMPARE(server.countFrames("type", "pong"), 1);
    QCOMPARE(events.size(), 0);

    server.peer->sendTextMessage(R"({"type":"chunk","content":"hello"})");
    QTRY_COMPARE(events.size(), 1);
    QCOMPARE(events.first()["content"].toString(), QStringLiteral("hello"));

    // Disconnect re-entrantly from inside eventReceived signal handler.
    const auto epochBefore = client.epoch();
    server.peer->sendTextMessage(R"({"type":"disconnect_now"})");
    QTRY_VERIFY(!client.ready());
    QVERIFY(client.epoch() > epochBefore);
    QVERIFY(client.token().isEmpty());
    QCOMPARE(statuses.last(), QStringLiteral("disconnected"));

    // Reconnect with JSON text mode ack as well.
    server.textModeAck = true;
    client.connectToServer(server.url(), {});
    QTRY_VERIFY(client.ready());
    client.disconnectFromServer();
    QVERIFY(!client.ready());
  }

  void trpcCallQueryMutationErrorsRedirectsAndCancel() {
    LoopbackChatServer server;
    QVERIFY(server.listen());

    ChatClient client;
    client.connectToServer(server.url(), QStringLiteral("rpc-token"));
    QTRY_VERIFY(client.ready());

    // GET query
    bool done = false;
    QJsonValue result;
    QString err;
    client.call("threads.list", {{"limit", 5}}, false,
                [&](QJsonValue v, QString e) {
                  result = std::move(v);
                  err = std::move(e);
                  done = true;
                });
    QTRY_VERIFY(done);
    QVERIFY2(err.isEmpty(), qPrintable(err));
    QCOMPARE(result.toObject()["ok"].toBool(), true);
    QVERIFY(server.httpRequests.last().startsWith("GET /trpc/threads.list?input="));
    QVERIFY(server.httpRequests.last().contains("Authorization: Bearer rpc-token"));
    QVERIFY(server.httpRequests.last().contains("X-Nodetool-Client: native-chat"));

    // POST mutation
    done = false;
    result = {};
    err.clear();
    client.call("threads.create", {{"title", "Alpha"}}, true,
                [&](QJsonValue v, QString e) {
                  result = std::move(v);
                  err = std::move(e);
                  done = true;
                });
    QTRY_VERIFY(done);
    QVERIFY2(err.isEmpty(), qPrintable(err));
    QCOMPARE(result.toObject()["ok"].toBool(), true);
    QVERIFY(server.httpRequests.last().startsWith("POST /trpc/threads.create "));
    QVERIFY(server.httpRequests.last().contains(R"({"title":"Alpha"})"));

    // tRPC error envelope
    done = false;
    err.clear();
    client.call("error.call", {}, false, [&](QJsonValue, QString e) {
      err = std::move(e);
      done = true;
    });
    QTRY_VERIFY(done);
    QCOMPARE(err, QStringLiteral("Denied by server"));

    // 3xx redirect must NOT be followed (maxRedirects = 0)
    RedirectTargetServer redirectTarget;
    QVERIFY(redirectTarget.listen());
    server.redirectLocation = redirectTarget.leakUrl();
    server.redirectNext = true;
    done = false;
    err.clear();
    client.call("threads.list", {}, false, [&](QJsonValue, QString e) {
      err = std::move(e);
      done = true;
    });
    QTRY_VERIFY(done);
    QVERIFY(!err.isEmpty());
    QTest::qWait(30);
    QCOMPARE(redirectTarget.requestCount, 0);

    // In-flight call cancelled on disconnectFromServer must not fire callback.
    server.holdCalls = true;
    server.heldSocket.clear();
    bool staleCalled = false;
    client.call("slow.call", {}, false,
                [&](QJsonValue, QString) { staleCalled = true; });
    QTRY_VERIFY(server.heldSocket);
    client.disconnectFromServer();
    QTRY_COMPARE(server.heldSocket->state(), QAbstractSocket::UnconnectedState);
    QTest::qWait(30);
    QVERIFY(!staleCalled);
  }

  void uploadProgressSuccessFailureAndCancel() {
    LoopbackChatServer server;
    QVERIFY(server.listen());

    ChatClient client;
    client.connectToServer(server.url(), QStringLiteral("upload-token"));
    QTRY_VERIFY(client.ready());

    QTemporaryFile file;
    QVERIFY(file.open());
    const QByteArray payload(16384, 'A');
    QCOMPARE(file.write(payload), qint64(payload.size()));
    QVERIFY(file.flush());
    const auto localUrl = QUrl::fromLocalFile(file.fileName());

    // Successful upload with progress reporting
    bool done = false;
    QJsonValue result;
    QString err;
    qint64 lastSent = 0;
    qint64 lastTotal = 0;
    client.upload(
        "up-1", localUrl,
        [&](QJsonValue v, QString e) {
          result = std::move(v);
          err = std::move(e);
          done = true;
        },
        [&](qint64 sent, qint64 total) {
          lastSent = sent;
          lastTotal = total;
        });
    QTRY_VERIFY(done);
    QVERIFY2(err.isEmpty(), qPrintable(err));
    QCOMPARE(result.toObject()["id"].toString(),
             QStringLiteral("1234567890abcdef1234567890abcdef"));
    QVERIFY(lastTotal > payload.size());
    QCOMPARE(lastSent, lastTotal);
    const auto uploadReq = server.httpRequests.last();
    QVERIFY(uploadReq.startsWith("POST /api/assets "));
    QVERIFY(uploadReq.contains("Authorization: Bearer upload-token"));
    QVERIFY(uploadReq.toLower().contains("multipart/form-data; boundary="));
    QVERIFY(uploadReq.contains(payload));

    // HTTP 500 failure
    server.failUploads = true;
    done = false;
    err.clear();
    client.upload(
        "up-fail", localUrl,
        [&](QJsonValue, QString e) {
          err = std::move(e);
          done = true;
        },
        {});
    QTRY_VERIFY(done);
    QVERIFY(!err.isEmpty());
    server.failUploads = false;

    // Cancel in-flight upload via cancelUpload(id)
    server.holdUploads = true;
    server.heldSocket.clear();
    done = false;
    err.clear();
    client.upload(
        "up-cancel", localUrl,
        [&](QJsonValue, QString e) {
          err = std::move(e);
          done = true;
        },
        {});
    QTRY_VERIFY(server.heldSocket);
    client.cancelUpload("up-cancel");
    QTRY_COMPARE(server.heldSocket->state(), QAbstractSocket::UnconnectedState);
    QTRY_VERIFY(done);
    QVERIFY(!err.isEmpty());
  }

  void mediaDownloadAndFetchRespectLimitsMimeAndOrigin() {
    LoopbackChatServer server;
    QVERIFY(server.listen());

    ChatClient client;
    client.connectToServer(server.url(), QStringLiteral("media-token"));
    QTRY_VERIFY(client.ready());

    // Valid audio/mpeg download
    bool done = false;
    QJsonValue fileUrl;
    QString err;
    client.downloadMedia(QUrl("/media/clip.mp3"),
                         [&](QJsonValue v, QString e) {
                           fileUrl = std::move(v);
                           err = std::move(e);
                           done = true;
                         });
    QTRY_VERIFY(done);
    QVERIFY2(err.isEmpty(), qPrintable(err));
    const auto savedPath = QUrl(fileUrl.toString()).toLocalFile();
    QVERIFY(savedPath.endsWith(".mp3"));
    QVERIFY(QFile::exists(savedPath));

    // Unsupported MIME type rejected
    done = false;
    err.clear();
    client.downloadMedia(QUrl("/media/bad.txt"), [&](QJsonValue, QString e) {
      err = std::move(e);
      done = true;
    });
    QTRY_VERIFY(done);
    QVERIFY(!err.isEmpty());

    // Redirect rejected (maxRedirects = 0) for downloadMedia and fetchMedia
    RedirectTargetServer redirectTarget;
    QVERIFY(redirectTarget.listen());
    server.redirectLocation = redirectTarget.leakUrl();
    server.redirectNext = true;
    done = false;
    err.clear();
    client.downloadMedia(QUrl("/media/clip.mp3"), [&](QJsonValue, QString e) {
      err = std::move(e);
      done = true;
    });
    QTRY_VERIFY(done);
    QVERIFY(!err.isEmpty());
    QTest::qWait(30);
    QCOMPARE(redirectTarget.requestCount, 0);

    server.redirectNext = true;
    done = false;
    err.clear();
    client.fetchMedia(QUrl("/media/pixel.png"), [&](QJsonValue, QString e) {
      err = std::move(e);
      done = true;
    });
    QTRY_VERIFY(done);
    QVERIFY(!err.isEmpty());
    QTest::qWait(30);
    QCOMPARE(redirectTarget.requestCount, 0);

    // Cross-origin rejected immediately
    done = false;
    err.clear();
    client.downloadMedia(QUrl("http://127.0.0.1:1/media/clip.mp3"),
                         [&](QJsonValue, QString e) {
                           err = std::move(e);
                           done = true;
                         });
    QVERIFY(done);
    QVERIFY(!err.isEmpty());

    // Valid image/png fetchMedia
    done = false;
    QJsonValue dataUri;
    err.clear();
    client.fetchMedia(QUrl("/media/pixel.png"), [&](QJsonValue v, QString e) {
      dataUri = std::move(v);
      err = std::move(e);
      done = true;
    });
    QTRY_VERIFY(done);
    QVERIFY2(err.isEmpty(), qPrintable(err));
    QVERIFY(dataUri.toString().startsWith("data:image/png;base64,"));

    // SVG image rejected
    done = false;
    err.clear();
    client.fetchMedia(QUrl("/media/vector.svg"), [&](QJsonValue, QString e) {
      err = std::move(e);
      done = true;
    });
    QTRY_VERIFY(done);
    QVERIFY(!err.isEmpty());

    // Temp files removed on disconnect
    client.disconnectFromServer();
    QVERIFY(!QFile::exists(savedPath));
  }

  void destructorShutsDownCleanlyWithInFlightWork() {
    LoopbackChatServer server;
    server.holdCalls = true;
    QVERIFY(server.listen());

    bool callbackInvoked = false;
    {
      auto client = std::make_unique<ChatClient>();
      client->connectToServer(server.url(), QStringLiteral("dtor-token"));
      QTRY_VERIFY(client->ready());
      client->call("slow.call", {}, false,
                   [&](QJsonValue, QString) { callbackInvoked = true; });
      QTRY_VERIFY(server.heldSocket);
    }
    QTRY_COMPARE(server.heldSocket->state(), QAbstractSocket::UnconnectedState);
    QTest::qWait(30);
    QVERIFY(!callbackInvoked);
  }

  void wsQueueBudgetOverflowAndDisconnectDiscard() {
    LoopbackChatServer server;
    QVERIFY(server.listen());

    // 1. Message-count budget overflow: send more frames than maxMessages while
    // the GUI event loop is not draining so the worker hits the limit.
    {
      ChatClient client;
      client.setWsQueueLimitsForTest(std::size_t{16} * 1024U * 1024U, 4U);
      QSignalSpy errors(&client, &ChatClient::errorOccurred);
      QStringList statuses;
      connect(&client, &ChatClient::statusChanged, this,
              [&](const QString &status) { statuses.append(status); });

      client.connectToServer(server.url(), QStringLiteral("budget-token"));
      QTRY_VERIFY(client.ready());
      QVERIFY(server.peer);
      const auto budget = client.wsQueueBudgetForTest();
      QVERIFY(budget != nullptr);

      for (int i = 0; i < 12; ++i) {
        server.peer->sendTextMessage(
            QStringLiteral(R"({"type":"chunk","content":"m%1"})").arg(i));
      }
      server.peer->flush();

      const auto deadline =
          std::chrono::steady_clock::now() + std::chrono::seconds(5);
      while (!budget->overflowed.load(std::memory_order_acquire) &&
             std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      QVERIFY(budget->overflowed.load(std::memory_order_acquire));
      QVERIFY(budget->pendingMessages.load(std::memory_order_acquire) <= 4U);

      QTRY_VERIFY(!client.ready());
      QTRY_VERIFY(!errors.isEmpty());
      QVERIFY(errors.last().first().toString().contains("queue limit"));
      QTRY_COMPARE(statuses.last(), QStringLiteral("disconnected"));
      QTRY_COMPARE(server.peer->state(), QAbstractSocket::UnconnectedState);
      QCOMPARE(budget->pendingBytes.load(std::memory_order_acquire),
               std::size_t{0});
      QCOMPARE(budget->pendingMessages.load(std::memory_order_acquire),
               std::size_t{0});
    }

    // 2. Byte budget overflow: two 600+ byte frames exceed a 1024-byte budget.
    // The first frame passed tryAcquire before overflow and must still be
    // delivered so sequence state advances before the disconnect notification.
    {
      ChatClient client;
      client.setWsQueueLimitsForTest(1024U, kDefaultMaxWsQueueMessages);
      QSignalSpy errors(&client, &ChatClient::errorOccurred);
      QList<QJsonObject> received;
      connect(&client, &ChatClient::eventReceived, this,
              [&](const QJsonObject &ev) { received.append(ev); });

      client.connectToServer(server.url(), QStringLiteral("byte-token"));
      QTRY_VERIFY(client.ready());
      QVERIFY(server.peer);
      const auto budget = client.wsQueueBudgetForTest();
      QVERIFY(budget != nullptr);

      const QString firstFrame =
          QStringLiteral(R"({"type":"chunk","seq":1,"content":")") +
          QString(600, QLatin1Char('x')) + QStringLiteral(R"("})");
      const QString secondFrame =
          QStringLiteral(R"({"type":"chunk","seq":2,"content":")") +
          QString(600, QLatin1Char('y')) + QStringLiteral(R"("})");
      server.peer->sendTextMessage(firstFrame);
      server.peer->sendTextMessage(secondFrame);
      server.peer->flush();

      const auto deadline =
          std::chrono::steady_clock::now() + std::chrono::seconds(5);
      while (!budget->overflowed.load(std::memory_order_acquire) &&
             std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      QVERIFY(budget->overflowed.load(std::memory_order_acquire));
      QVERIFY(budget->pendingBytes.load(std::memory_order_acquire) <= 1024U);

      QTRY_VERIFY(!client.ready());
      QTRY_VERIFY(!errors.isEmpty());
      QVERIFY(errors.last().first().toString().contains("queue limit"));
      QTRY_COMPARE(server.peer->state(), QAbstractSocket::UnconnectedState);
      QCOMPARE(received.size(), 1);
      QCOMPARE(received.first()["seq"].toInt(), 1);
      QCOMPARE(budget->pendingBytes.load(std::memory_order_acquire),
               std::size_t{0});
      QCOMPARE(budget->pendingMessages.load(std::memory_order_acquire),
               std::size_t{0});
    }

    // 3. Default limits absorb replay bursts larger than 512 frames without
    // overflowing (server replay buffers up to 2,000 events).
    {
      QCOMPARE(kDefaultMaxWsQueueMessages, std::size_t{8192});
      ChatClient client;
      QSignalSpy errors(&client, &ChatClient::errorOccurred);
      QList<QJsonObject> received;
      connect(&client, &ChatClient::eventReceived, this,
              [&](const QJsonObject &ev) { received.append(ev); });

      client.connectToServer(server.url(), QStringLiteral("replay-burst-token"));
      QTRY_VERIFY(client.ready());
      QVERIFY(server.peer);
      const auto budget = client.wsQueueBudgetForTest();
      QVERIFY(budget != nullptr);

      constexpr int kBurstCount = 650;
      for (int i = 1; i <= kBurstCount; ++i) {
        server.peer->sendTextMessage(
            QStringLiteral(R"({"type":"chunk","seq":%1,"content":"r"})").arg(i));
      }
      server.peer->flush();

      // Wait until the worker has queued all frames before draining the GUI
      // loop so >512 frames are buffered concurrently without overflowing.
      const auto deadline =
          std::chrono::steady_clock::now() + std::chrono::seconds(5);
      while (budget->pendingMessages.load(std::memory_order_acquire) <
                 static_cast<std::size_t>(kBurstCount) &&
             !budget->overflowed.load(std::memory_order_acquire) &&
             std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      QVERIFY(!budget->overflowed.load(std::memory_order_acquire));
      QCOMPARE(budget->pendingMessages.load(std::memory_order_acquire),
               static_cast<std::size_t>(kBurstCount));

      QTRY_COMPARE(received.size(), kBurstCount);
      QVERIFY(!budget->overflowed.load(std::memory_order_acquire));
      QVERIFY(errors.isEmpty());
      QVERIFY(client.ready());
      QCOMPARE(received.first()["seq"].toInt(), 1);
      QCOMPARE(received.last()["seq"].toInt(), kBurstCount);
      QCOMPARE(budget->pendingBytes.load(std::memory_order_acquire),
               std::size_t{0});
      QCOMPARE(budget->pendingMessages.load(std::memory_order_acquire),
               std::size_t{0});
    }

    // 4. Discarded queued callbacks release the budget via RAII on disconnect.
    {
      ChatClient client;
      client.setWsQueueLimitsForTest(std::size_t{16} * 1024U * 1024U, 64U);
      QList<QJsonObject> received;
      connect(&client, &ChatClient::eventReceived, this,
              [&](const QJsonObject &ev) { received.append(ev); });

      client.connectToServer(server.url(), QStringLiteral("discard-token"));
      QTRY_VERIFY(client.ready());
      QVERIFY(server.peer);
      const auto budget = client.wsQueueBudgetForTest();
      QVERIFY(budget != nullptr);

      for (int i = 0; i < 3; ++i) {
        server.peer->sendTextMessage(
            QStringLiteral(R"({"type":"chunk","content":"d%1"})").arg(i));
      }
      server.peer->flush();

      const auto deadline =
          std::chrono::steady_clock::now() + std::chrono::seconds(5);
      while (budget->pendingMessages.load(std::memory_order_acquire) < 3U &&
             std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      QCOMPARE(budget->pendingMessages.load(std::memory_order_acquire),
               std::size_t{3});
      QVERIFY(budget->pendingBytes.load(std::memory_order_acquire) > 0U);

      client.disconnectFromServer();
      QCOMPARE(budget->pendingMessages.load(std::memory_order_acquire),
               std::size_t{0});
      QCOMPARE(budget->pendingBytes.load(std::memory_order_acquire),
               std::size_t{0});
      QTest::qWait(30);
      QVERIFY(received.isEmpty());
    }
  }

  void uploadRejectsNonRegularAndOversizedFiles() {
    LoopbackChatServer server;
    QVERIFY(server.listen());

    ChatClient client;
    client.connectToServer(server.url(), QStringLiteral("upload-limit-token"));
    QTRY_VERIFY(client.ready());
    const auto requestsBefore = server.httpRequests.size();

    // >32 MiB regular file must be rejected cleanly without uploading.
    {
      QTemporaryFile oversized;
      QVERIFY(oversized.open());
      constexpr qint64 kOverLimit = qint64{32} * 1024 * 1024 + 1;
      QVERIFY(oversized.resize(kOverLimit));
      oversized.close();

      bool done = false;
      QString err;
      client.upload(
          "up-huge", QUrl::fromLocalFile(oversized.fileName()),
          [&](QJsonValue, QString e) {
            err = std::move(e);
            done = true;
          },
          {});
      QVERIFY(done);
      QVERIFY(err.contains("32 MiB"));
      QCOMPARE(server.httpRequests.size(), requestsBefore);
    }

#ifndef _WIN32
    // Non-regular character device (/dev/zero) must be rejected without OOM.
    {
      bool done = false;
      QString err;
      client.upload(
          "up-dev-zero", QUrl::fromLocalFile(QStringLiteral("/dev/zero")),
          [&](QJsonValue, QString e) {
            err = std::move(e);
            done = true;
          },
          {});
      QVERIFY(done);
      QVERIFY(!err.isEmpty());
      QCOMPARE(server.httpRequests.size(), requestsBefore);
    }

    // Symlink to a non-regular file (/dev/zero) must also be rejected.
    {
      QTemporaryDir tempDir;
      QVERIFY(tempDir.isValid());
      const QString linkPath = tempDir.filePath(QStringLiteral("zero-link"));
      QVERIFY(QFile::link(QStringLiteral("/dev/zero"), linkPath));

      bool done = false;
      QString err;
      client.upload(
          "up-dev-zero-link", QUrl::fromLocalFile(linkPath),
          [&](QJsonValue, QString e) {
            err = std::move(e);
            done = true;
          },
          {});
      QVERIFY(done);
      QVERIFY(!err.isEmpty());
      QCOMPARE(server.httpRequests.size(), requestsBefore);
    }
#endif
  }

  void teardownClearsBaseUrlAndBackendGuardsFetchMedia() {
    LoopbackChatServer server;
    QVERIFY(server.listen());

    ChatClient client;
    client.connectToServer(server.url(), QStringLiteral("media-guard-token"));
    QTRY_VERIFY(client.ready());
    QCOMPARE(client.baseUrl(), server.url());

    client.disconnectFromServer();
    QVERIFY(client.baseUrl().isEmpty());

    struct DummyBackend final : ChatBackend {
      void open(Events) override {}
      void close() override {}
      void call(const QString &, const QJsonObject &, Reply reply) override {
        reply({}, QStringLiteral("unused"));
      }
      bool send(const QJsonObject &) override { return true; }
    } backend;

    client.connectToServer(server.url(), QStringLiteral("media-guard-token"));
    QTRY_VERIFY(client.ready());
    const auto requestsBefore = server.httpRequests.size();
    client.useBackend(&backend);
    QVERIFY(client.baseUrl().isEmpty());

    bool done = false;
    QString err;
    client.fetchMedia(QUrl(QStringLiteral("/api/assets/test-id")),
                      [&](QJsonValue, QString e) {
                        err = std::move(e);
                        done = true;
                      });
    QVERIFY(done);
    QCOMPARE(err, QStringLiteral("Media needs a NodeTool server"));
    QCOMPARE(server.httpRequests.size(), requestsBefore);
  }
};

QTEST_MAIN(ChatClientTests)
#include "ChatClientTests.moc"
