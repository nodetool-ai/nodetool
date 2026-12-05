#include "editor/host/EditorMode.h"
#include <QtTest>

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
  void gameIdWithoutServerIsUnsupported() {
    auto mode = parseEditorMode({}, QStringLiteral("abc"), {});
    QVERIFY(!mode.has_value());
    QCOMPARE(mode.error().code, nodetool::Errc::Unsupported);
  }
  void badServerIsAnError() {
    QVERIFY(!parseEditorMode({}, QStringLiteral("abc"), QStringLiteral("not a url")).has_value());
    QVERIFY(!parseEditorMode({}, QStringLiteral("abc"), QStringLiteral("ftp://host")).has_value());
  }
};

QTEST_MAIN(EditorModeTest)
#include "EditorModeTest.moc"
