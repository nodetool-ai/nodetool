#include "editor/EditorController.h"
#include "editor/host/EditorMultiplayerHost.h"
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QProcessEnvironment>
#include <QSignalSpy>
#include <QtTest>
#include <algorithm>
#include <cmath>
#include <set>
#include <string>

using namespace nodetool::game;

namespace {

QByteArray loadPlaygroundFixtureBytes() {
  QFile file(QString::fromUtf8(GAME_PLAYGROUND_FIXTURE));
  if (!file.open(QIODevice::ReadOnly)) {
    return {};
  }
  return file.readAll();
}

QString serverExecutablePath() { return QString::fromUtf8(GAME_SERVER_EXECUTABLE); }

QString sleepHelperExecutable() {
#ifdef Q_OS_WIN
  return QStringLiteral("cmd.exe");
#else
  if (QFileInfo::exists(QStringLiteral("/bin/sleep"))) {
    return QStringLiteral("/bin/sleep");
  }
  return QStringLiteral("/usr/bin/sleep");
#endif
}

QStringList sleepHelperArgs() {
#ifdef Q_OS_WIN
  return {QStringLiteral("/c"), QStringLiteral("ping -n 60 127.0.0.1 >nul")};
#else
  return {QStringLiteral("60")};
#endif
}

} // namespace

class EditorMultiplayerTest final : public QObject {
  Q_OBJECT

private slots:
  void impairmentProfileSpecsAndParsing() {
    const auto noneSpec = EditorMultiplayerHost::profileSpec(ImpairmentProfile::None);
    QCOMPARE(noneSpec.targetRttMs, 0u);
    QCOMPARE(noneSpec.jitterMs, 0u);
    QCOMPARE(noneSpec.packetLossPercent, 0.0);

    const auto lanSpec = EditorMultiplayerHost::profileSpec(ImpairmentProfile::Lan);
    QVERIFY(lanSpec.targetRttMs > 0u && lanSpec.targetRttMs <= 10u);
    QCOMPARE(lanSpec.packetLossPercent, 0.0);

    const auto mobileSpec = EditorMultiplayerHost::profileSpec(ImpairmentProfile::Mobile4G);
    QCOMPARE(mobileSpec.targetRttMs, 100u);
    QCOMPARE(mobileSpec.jitterMs, 20u);
    QCOMPARE(mobileSpec.packetLossPercent, 2.0);

    const auto poorSpec = EditorMultiplayerHost::profileSpec(ImpairmentProfile::Poor);
    QCOMPARE(poorSpec.targetRttMs, 200u);
    QCOMPARE(poorSpec.packetLossPercent, 5.0);

    QCOMPARE(EditorMultiplayerHost::parseProfileName(QStringLiteral("none")),
             ImpairmentProfile::None);
    QCOMPARE(EditorMultiplayerHost::parseProfileName(QStringLiteral("LAN")),
             ImpairmentProfile::Lan);
    QCOMPARE(EditorMultiplayerHost::parseProfileName(QStringLiteral("mobile4g")),
             ImpairmentProfile::Mobile4G);
    QCOMPARE(EditorMultiplayerHost::parseProfileName(QStringLiteral("Poor")),
             ImpairmentProfile::Poor);
  }

  void launchAndStopTwoPlayersConsecutivelyTwice() {
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY2(!fixtureBytes.isEmpty(), "Failed to load multiplayer-playground.json fixture");
    QVERIFY2(QFileInfo::exists(serverExecutablePath()), "game-server executable must exist");

    EditorMultiplayerHost host;
    for (int cycle = 0; cycle < 2; ++cycle) {
      MultiplayerLaunchConfig config;
      config.documentBytes = fixtureBytes;
      config.playerCount = 2;
      config.impairment = ImpairmentProfile::None;
      config.serverExecutable = serverExecutablePath();
      config.childEnvironment =
          EditorController::externalPlayerEnvironment(QProcessEnvironment::systemEnvironment());
      config.seed = static_cast<std::uint32_t>(10 + cycle);

      QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
      QVERIFY(host.isRunning());
      QVERIFY(host.diagnostics().loopbackPort > 0u);
      const QString tempDir = host.lastTempDirectoryPath();
      QVERIFY(!tempDir.isEmpty());
      QVERIFY(QDir(tempDir).exists());

      // Wait until both players complete handshake, receive ownership, and advance authoritative tick.
      QVERIFY2(QTest::qWaitFor(
                   [&] {
                     const auto d = host.diagnostics();
                     return d.connectedPlayers == 2 && d.authoritativeTick >= 6u;
                   },
                   10000),
               "Both players did not join and advance ticks in time");

      // Submit movement input on both players and allow ping/pong & reconciliation ticks to run.
      for (int i = 0; i < 6; ++i) {
        QVERIFY(host.submitPlayerInput(0, {1.0f, 0.0f, 0.0f}, i == 0));
        QVERIFY(host.submitPlayerInput(1, {-1.0f, 0.0f, 0.0f}, false));
        QTest::qWait(35);
      }

      QVERIFY2(QTest::qWaitFor(
                   [&] {
                     const auto d = host.diagnostics();
                     return d.avgRttMs >= 0.0 && d.totalDownstreamKibPerSec > 0.0 &&
                            d.players.size() == 2 && d.players[0].bytesReceived > 0 &&
                            d.players[1].bytesReceived > 0;
                   },
                   6000),
               "Expected live bandwidth and RTT diagnostics");

      const auto diag = host.diagnostics();
      QCOMPARE(diag.requestedPlayers, 2);
      QCOMPARE(diag.connectedPlayers, 2);
      QCOMPARE(diag.players.size(), std::size_t(2));
      QVERIFY(diag.players[0].playerId != diag.players[1].playerId);
      QVERIFY(!diag.players[0].controlledEntityId.isEmpty());
      QVERIFY(!diag.players[1].controlledEntityId.isEmpty());
      QVERIFY(diag.players[0].controlledEntityId != diag.players[1].controlledEntityId);
      QVERIFY(std::isfinite(diag.lastCorrectionMeters));
      QVERIFY(std::isfinite(diag.maxCorrectionMeters));
      QVERIFY(diag.maxCorrectionMeters >= 0.0);

      host.stop();
      QVERIFY(!host.isRunning());
      QCOMPARE(host.activeChildProcessCount(), std::size_t(0));
      QCOMPARE(host.activeConnectionCount(), std::size_t(0));
      QVERIFY2(!QDir(tempDir).exists(),
               "Temporary multiplayer directory must be deleted on stop()");
    }
  }

  void launchAndStopFourPlayersConsecutivelyTwice() {
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());

    EditorMultiplayerHost host;
    for (int cycle = 0; cycle < 2; ++cycle) {
      MultiplayerLaunchConfig config;
      config.documentBytes = fixtureBytes;
      config.playerCount = 4;
      config.impairment = ImpairmentProfile::Lan;
      config.serverExecutable = serverExecutablePath();
      config.seed = static_cast<std::uint32_t>(40 + cycle);

      QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
      const QString tempDir = host.lastTempDirectoryPath();
      QVERIFY(QDir(tempDir).exists());

      QVERIFY2(QTest::qWaitFor(
                   [&] {
                     const auto d = host.diagnostics();
                     return d.connectedPlayers == 4 && d.authoritativeTick >= 6u;
                   },
                   10000),
               "All 4 players did not join in time");

      const auto diag = host.diagnostics();
      QCOMPARE(diag.players.size(), std::size_t(4));
      std::set<std::uint32_t> playerIds;
      std::set<QString> entities;
      for (const auto &p : diag.players) {
        QVERIFY(p.joined);
        QVERIFY(p.playerId > 0u);
        playerIds.insert(p.playerId);
        if (!p.controlledEntityId.isEmpty()) {
          entities.insert(p.controlledEntityId);
        }
      }
      QCOMPARE(playerIds.size(), std::size_t(4));
      QCOMPARE(entities.size(), std::size_t(4));

      host.stop();
      QVERIFY(!host.isRunning());
      QCOMPARE(host.activeChildProcessCount(), std::size_t(0));
      QCOMPARE(host.activeConnectionCount(), std::size_t(0));
      QVERIFY(!QDir(tempDir).exists());
    }
  }

  void playerCrashReleasesAllProcessesConnectionsAndTempDir() {
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());
    QVERIFY2(QFileInfo::exists(sleepHelperExecutable()), "Sleep helper executable missing");

    EditorMultiplayerHost host;
    QSignalSpy crashSpy(&host, &EditorMultiplayerHost::playerCrashed);

    MultiplayerLaunchConfig config;
    config.documentBytes = fixtureBytes;
    config.playerCount = 2;
    config.impairment = ImpairmentProfile::None;
    config.serverExecutable = serverExecutablePath();
    config.spawnPlayerProcesses = true;
    config.playerExecutable = sleepHelperExecutable();
    config.playerExtraArguments = sleepHelperArgs();

    QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
    const QString tempDir = host.lastTempDirectoryPath();
    QVERIFY(QDir(tempDir).exists());
    // 1 game-server + 2 spawned child player processes = 3 active child processes.
    QCOMPARE(host.activeChildProcessCount(), std::size_t(3));

    QVERIFY2(QTest::qWaitFor([&] { return host.diagnostics().connectedPlayers == 2; }, 10000),
             "Players did not join before crash simulation");

    // Kill player 0 child process with SIGKILL and verify complete teardown.
    QVERIFY(host.simulatePlayerCrash(0));
    QVERIFY2(QTest::qWaitFor([&] { return !host.isRunning() && crashSpy.count() >= 1; }, 5000),
             "Host did not detect player crash and stop cleanly");

    QCOMPARE(host.activeChildProcessCount(), std::size_t(0));
    QCOMPARE(host.activeConnectionCount(), std::size_t(0));
    QVERIFY2(!QDir(tempDir).exists(), "Temp directory must be deleted after player crash");
    QVERIFY(!host.diagnostics().lastError.isEmpty());

    // Verify a clean relaunch succeeds immediately after crash recovery.
    config.spawnPlayerProcesses = false;
    QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
    const QString secondTempDir = host.lastTempDirectoryPath();
    QVERIFY(QDir(secondTempDir).exists());
    QVERIFY(secondTempDir != tempDir);
    QVERIFY(QTest::qWaitFor([&] { return host.diagnostics().connectedPlayers == 2; }, 10000));

    host.stop();
    QCOMPARE(host.activeChildProcessCount(), std::size_t(0));
    QCOMPARE(host.activeConnectionCount(), std::size_t(0));
    QVERIFY(!QDir(secondTempDir).exists());
  }

  void impairmentProfileMeasurablyAffectsRttAndControllerIntegration() {
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());

    EditorController editor;
    editor.setMultiplayerServerExecutable(serverExecutablePath());
    editor.openDocument(Json::parse(fixtureBytes.constData(),
                                    fixtureBytes.constData() + fixtureBytes.size()));

    // Verify authored multiplayer & touch controls settings editing via EditorController.
    QVERIFY(editor.editDocumentSetting(QStringLiteral("multiplayer.enabled"), true));
    QVERIFY(editor.editDocumentSetting(QStringLiteral("multiplayer.maxPlayers"), 4));
    QVERIFY(editor.editDocumentSetting(QStringLiteral("multiplayer.snapshotRate"), 20));
    QVERIFY(editor.editDocumentSetting(QStringLiteral("multiplayer.reconnectGraceSeconds"), 30.0));
    QVERIFY(editor.editDocumentSetting(QStringLiteral("multiplayer.endpoint"),
                                       QStringLiteral("wss://match.example.com/ws")));
    QVERIFY(editor.multiplayerEnabled());
    QCOMPARE(editor.multiplayerMaxPlayers(), 4);
    QCOMPARE(editor.multiplayerSnapshotRate(), 20);
    QCOMPARE(editor.multiplayerReconnectGraceSeconds(), 30.0);
    QCOMPARE(editor.multiplayerEndpoint(), QStringLiteral("wss://match.example.com/ws"));

    QVERIFY(editor.editDocumentSetting(QStringLiteral("touchControls.enabled"), true));
    QVERIFY(editor.editDocumentSetting(QStringLiteral("touchControls.layout"),
                                       QStringLiteral("dpad_buttons")));
    QVERIFY(editor.editDocumentSetting(QStringLiteral("touchControls.deadzone"), 0.18));
    QVERIFY(editor.editDocumentSetting(QStringLiteral("touchControls.lookSensitivity"), 1.5));
    QVERIFY(editor.touchControlsEnabled());
    QCOMPARE(editor.touchControlsLayout(), QStringLiteral("dpad_buttons"));
    QCOMPARE(editor.touchControlsDeadzone(), 0.18);
    QCOMPARE(editor.touchControlsLookSensitivity(), 1.5);

    // Invalid player count must fail cleanly.
    QVERIFY(!editor.launchLocalMultiplayer(3));

    // Launch with Mobile4G impairment profile (100ms RTT / 20ms jitter / 2% drop).
    editor.setMultiplayerImpairmentProfile(QStringLiteral("mobile4g"));
    QCOMPARE(editor.multiplayerImpairmentProfile(), QStringLiteral("mobile4g"));
    QVERIFY(editor.launchLocalMultiplayer(2));
    QVERIFY(editor.multiplayerRunning());
    QCOMPARE(editor.multiplayerPlayerCount(), 2);

    QVERIFY2(QTest::qWaitFor(
                 [&] {
                   return editor.multiplayerConnectedPlayers() == 2 &&
                          editor.multiplayerAvgRttMs() >= 45.0;
                 },
                 10000),
             "Mobile4G impairment profile did not produce elevated RTT");

    QVERIFY(editor.multiplayerPort() > 0);
    auto *playerModel = editor.multiplayerPlayerModel();
    QVERIFY(playerModel != nullptr);
    QCOMPARE(playerModel->rowCount(), 2);
    QCOMPARE(playerModel->count(), 2);
    const QModelIndex p0 = playerModel->index(0, 0);
    const QModelIndex p1 = playerModel->index(1, 0);
    QCOMPARE(playerModel->data(p0, MultiplayerPlayerModel::SlotIndexRole).toInt(), 0);
    QCOMPARE(playerModel->data(p1, MultiplayerPlayerModel::SlotIndexRole).toInt(), 1);
    QVERIFY(playerModel->data(p0, MultiplayerPlayerModel::JoinedRole).toBool());
    QVERIFY(playerModel->data(p1, MultiplayerPlayerModel::JoinedRole).toBool());
    QVERIFY(!playerModel->data(p0, MultiplayerPlayerModel::ControlledEntityIdRole)
                 .toString()
                 .isEmpty());
    QVERIFY(!playerModel->data(p1, MultiplayerPlayerModel::ControlledEntityIdRole)
                 .toString()
                 .isEmpty());
    QVERIFY(playerModel->data(p0, MultiplayerPlayerModel::RttMsRole).toDouble() >= 0.0);
    QVERIFY(playerModel->data(p0, MultiplayerPlayerModel::DownstreamKibPerSecRole).toDouble() >=
            0.0);

    // Switch live to Poor profile and confirm property reflects update.
    editor.setMultiplayerImpairmentProfile(QStringLiteral("poor"));
    QCOMPARE(editor.multiplayerImpairmentProfile(), QStringLiteral("poor"));

    const QString tempDir = editor.multiplayerHost()->lastTempDirectoryPath();
    editor.stopLocalMultiplayer();
    QVERIFY(!editor.multiplayerRunning());
    QCOMPARE(playerModel->rowCount(), 0);
    QCOMPARE(playerModel->count(), 0);
    QCOMPARE(editor.multiplayerHost()->activeChildProcessCount(), std::size_t(0));
    QCOMPARE(editor.multiplayerHost()->activeConnectionCount(), std::size_t(0));
    QVERIFY(!QDir(tempDir).exists());
  }
};

QTEST_MAIN(EditorMultiplayerTest)
#include "EditorMultiplayerTest.moc"
