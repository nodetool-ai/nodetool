#include "editor/host/EditorMode.h"
#include <QSslSocket>
#include <QTcpServer>
#include <QTcpSocket>
#include <QtTest>
#include <future>

using namespace nodetool::game;

class EditorModeTest final : public QObject {
  Q_OBJECT
private slots:
  void sessionOptionsReadTheEnvironmentOnce() {
    qputenv("NODETOOL_SERVER_URL", "http://127.0.0.1:7801");
    qputenv("NODETOOL_TOKEN", "env-token");
    auto options = readSessionOptions({});
    QCOMPARE(options.server, QUrl(QStringLiteral("http://127.0.0.1:7801")));
    QCOMPARE(options.token, QStringLiteral("env-token"));
    // --server wins over the variable.
    options = readSessionOptions(QStringLiteral(" https://api.example.test "));
    QCOMPARE(options.server, QUrl(QStringLiteral("https://api.example.test")));
    qunsetenv("NODETOOL_SERVER_URL");
    qunsetenv("NODETOOL_TOKEN");
    options = readSessionOptions({});
    QCOMPARE(options.server, QUrl(QStringLiteral("http://127.0.0.1:7777")));
    QVERIFY(options.token.isEmpty());
  }
  void pathGivesFileMode() {
    auto mode = parseEditorMode({"/tmp/game.json"}, {}, {});
    QVERIFY(mode.has_value());
    QCOMPARE(mode.value().kind, EditorMode::Kind::File);
    QCOMPARE(mode.value().path, QStringLiteral("/tmp/game.json"));
  }
  void serverWithAPathStaysFileMode() {
    auto mode = parseEditorMode({"/tmp/game.json"}, {}, QStringLiteral("http://127.0.0.1:7777"));
    QVERIFY(mode.has_value());
    QCOMPARE(mode.value().kind, EditorMode::Kind::File);
  }
  void nothingGivesAnEmptyEditor() {
    auto mode = parseEditorMode({}, {}, {});
    QVERIFY(mode.has_value());
    QCOMPARE(mode.value().kind, EditorMode::Kind::Empty);
  }
  void gameIdWithServerGivesHostMode() {
    auto mode = parseEditorMode({}, QStringLiteral(" abc "), QStringLiteral("https://api.example.test"));
    QVERIFY(mode.has_value());
    QCOMPARE(mode.value().kind, EditorMode::Kind::Host);
    QCOMPARE(mode.value().gameId, QStringLiteral("abc"));
    QCOMPARE(mode.value().server, QUrl(QStringLiteral("https://api.example.test")));
  }
  void pathAndGameIdIsAnError() {
    auto mode = parseEditorMode({"/tmp/game.json"}, QStringLiteral("abc"), QStringLiteral("http://localhost:7777"));
    QVERIFY(!mode.has_value());
    QCOMPARE(mode.error().code, nodetool::Errc::Invalid);
    QVERIFY(QString::fromStdString(mode.error().message).contains("not both"));
  }
  void twoPathsIsAnError() {
    QVERIFY(!parseEditorMode({"a.json", "b.json"}, {}, {}).has_value());
  }
  void emptyGameIdIsAnError() {
    auto mode = parseEditorMode({}, QStringLiteral("  "), QStringLiteral("http://localhost:7777"));
    QVERIFY(!mode.has_value());
    QCOMPARE(mode.error().code, nodetool::Errc::Invalid);
  }
  void gameIdWithoutServerLeavesTheBackendToTheProbe() {
    auto mode = parseEditorMode({}, QStringLiteral("abc"), {});
    QVERIFY(mode.has_value());
    QCOMPARE(mode.value().kind, EditorMode::Kind::Host);
    QCOMPARE(mode.value().gameId, QStringLiteral("abc"));
    QVERIFY(mode.value().server.isEmpty());
  }
  void probeFindsALiveServer() {
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QByteArray request;
    connect(&server, &QTcpServer::newConnection, &server, [&server, &request] {
      auto *socket = server.nextPendingConnection();
      connect(socket, &QTcpSocket::readyRead, socket, [socket, &request] {
        request += socket->readAll();
        if (request.contains("\r\n\r\n")) {
          socket->write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
          socket->disconnectFromHost();
        }
      });
    });
    const QUrl url(QStringLiteral("http://127.0.0.1:%1").arg(server.serverPort()));
    auto probe = std::async(std::launch::async, [url] { return probeServer(url, std::chrono::seconds(5)); });
    QVERIFY(QTest::qWaitFor([&] { return probe.wait_for(std::chrono::seconds(0)) == std::future_status::ready; }, 10000));
    QVERIFY(probe.get());
    QVERIFY(request.startsWith("GET /health HTTP/1.1\r\n"));
  }
  void probeRejectsAnotherService() {
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    connect(&server, &QTcpServer::newConnection, &server, [&server] {
      auto *socket = server.nextPendingConnection();
      connect(socket, &QTcpSocket::readyRead, socket, [socket] {
        socket->readAll();
        socket->write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        socket->disconnectFromHost();
      });
    });
    const QUrl url(QStringLiteral("http://127.0.0.1:%1").arg(server.serverPort()));
    auto probe = std::async(std::launch::async, [url] { return probeServer(url, std::chrono::seconds(5)); });
    QVERIFY(QTest::qWaitFor([&] { return probe.wait_for(std::chrono::seconds(0)) == std::future_status::ready; }, 10000));
    QVERIFY(!probe.get());
  }
  // F6: an https server gets a TLS handshake, not a refusal before any byte.
  void probeSpeaksTlsToAnHttpsServer() {
    if (!QSslSocket::supportsSsl()) {
      QSKIP("This Qt build has no TLS backend");
    }
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QByteArray first;
    connect(&server, &QTcpServer::newConnection, &server, [&server, &first] {
      auto *socket = server.nextPendingConnection();
      connect(socket, &QTcpSocket::readyRead, socket, [socket, &first] {
        first += socket->readAll();
        socket->disconnectFromHost();
      });
    });
    const QUrl url(QStringLiteral("https://127.0.0.1:%1").arg(server.serverPort()));
    auto probe = std::async(std::launch::async, [url] { return probeServer(url, std::chrono::seconds(2)); });
    QVERIFY(QTest::qWaitFor([&] { return probe.wait_for(std::chrono::seconds(0)) == std::future_status::ready; }, 10000));
    QVERIFY(!probe.get());
    QVERIFY(!first.isEmpty());
    QCOMPARE(static_cast<unsigned char>(first.at(0)), static_cast<unsigned char>(0x16));
  }
  void probeOfAClosedPortIsQuick() {
    quint16 port = 0;
    {
      QTcpServer reserve;
      QVERIFY(reserve.listen(QHostAddress::LocalHost));
      port = reserve.serverPort();
    }
    QElapsedTimer timer;
    timer.start();
    QVERIFY(!probeServer(QUrl(QStringLiteral("http://127.0.0.1:%1").arg(port)), kServerProbeTimeout));
    QVERIFY(timer.elapsed() < 2000);
    QVERIFY(!probeServer(QUrl(QStringLiteral("https://127.0.0.1:%1").arg(port)), kServerProbeTimeout));
  }
  void localDataDirFollowsTheServer() {
    QCOMPARE(localDataDir(QStringLiteral("/tmp/scratch-data/")), std::filesystem::path("/tmp/scratch-data"));
#ifndef Q_OS_WIN
    qputenv("XDG_DATA_HOME", "/tmp/xdg-data");
    QCOMPARE(localDataDir({}), std::filesystem::path("/tmp/xdg-data/nodetool"));
    qunsetenv("XDG_DATA_HOME");
    QCOMPARE(localDataDir({}), std::filesystem::path((QDir::homePath() + "/.local/share/nodetool").toStdString()));
#endif
  }
  void badServerIsAnError() {
    QVERIFY(!parseEditorMode({}, QStringLiteral("abc"), QStringLiteral("not a url")).has_value());
    QVERIFY(!parseEditorMode({}, QStringLiteral("abc"), QStringLiteral("ftp://host")).has_value());
  }
};

QTEST_MAIN(EditorModeTest)
#include "EditorModeTest.moc"
