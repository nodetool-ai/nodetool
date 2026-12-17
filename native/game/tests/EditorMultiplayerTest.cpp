#include "editor/EditorController.h"
#include "editor/host/EditorMultiplayerHost.h"
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QProcessEnvironment>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>
#include <algorithm>
#include <cmath>
#include <memory>
#include <set>
#include <string>
#include <vector>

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

  void monotonicDelayQueuePreservesFifoWhenSwitchingToNone() {
    // Regression for A4-F18: switching impairment from Poor (delayed) to None (0ms)
    // must not allow packet B to bypass already-queued packet A.
    MonotonicDelayQueue<int> queue;
    QVERIFY(queue.canDeliverImmediately(0));

    // Packet A arrives under Poor profile (100 ms one-way delay) at t=1000.
    QVERIFY(!queue.canDeliverImmediately(100));
    QVERIFY(queue.enqueue(1000, 100, 64, 1, 1024));

    // Switch to None (0 ms delay) at t=1020 before A's release deadline (1100).
    // Packet B must NOT deliver immediately because A is still queued.
    QVERIFY(!queue.canDeliverImmediately(0));
    QVERIFY(queue.enqueue(1020, 0, 64, 2, 1024));

    std::vector<int> delivered;
    queue.flushReady(1050, [&](int v) { delivered.push_back(v); });
    QVERIFY(delivered.empty());

    queue.flushReady(1100, [&](int v) { delivered.push_back(v); });
    QCOMPARE(delivered, (std::vector<int>{1, 2}));
    QVERIFY(queue.empty());
    QCOMPARE(queue.queuedBytes(), std::size_t(0));
    QVERIFY(queue.canDeliverImmediately(0));
  }

  void launchAndStopAreNonBlockingAndCancelable() {
    // Regression for A4-F12: launch() and stop() must never block the GUI thread
    // waiting synchronously for child process startup or exit.
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());
    QVERIFY2(QFileInfo::exists(serverExecutablePath()), "game-server executable must exist");

    EditorMultiplayerHost host;
    MultiplayerLaunchConfig config;
    config.documentBytes = fixtureBytes;
    config.playerCount = 2;
    config.impairment = ImpairmentProfile::None;
    config.serverExecutable = serverExecutablePath();
    config.childEnvironment =
        EditorController::externalPlayerEnvironment(QProcessEnvironment::systemEnvironment());

    QElapsedTimer launchTimer;
    launchTimer.start();
    QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
    const qint64 launchElapsedMs = launchTimer.elapsed();
    QVERIFY2(launchElapsedMs < 500,
             qPrintable(QStringLiteral("launch() blocked GUI thread for %1 ms").arg(launchElapsedMs)));
    QVERIFY(host.isRunning());
    const QString tempDir = host.lastTempDirectoryPath();
    QVERIFY(QDir(tempDir).exists());

    // Immediately cancel startup before server ready banner arrives.
    QElapsedTimer stopTimer;
    stopTimer.start();
    host.stop();
    const qint64 stopElapsedMs = stopTimer.elapsed();
    QVERIFY2(stopElapsedMs < 500,
             qPrintable(QStringLiteral("stop() blocked GUI thread for %1 ms").arg(stopElapsedMs)));
    QVERIFY(!host.isRunning());

    QVERIFY2(QTest::qWaitFor(
                 [&] {
                   return host.activeChildProcessCount() == 0 && !QDir(tempDir).exists();
                 },
                 5000),
             "Cancelled launch did not release child processes and temp directory");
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
      const QString tempDir = host.lastTempDirectoryPath();
      QVERIFY(!tempDir.isEmpty());
      QVERIFY(QDir(tempDir).exists());

      // Wait until server is ready and both players complete handshake and advance authoritative tick.
      QVERIFY2(QTest::qWaitFor(
                   [&] {
                     const auto &d = host.diagnostics();
                     return d.loopbackPort > 0u && d.connectedPlayers == 2 &&
                            d.authoritativeTick >= 6u;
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
                     const auto &d = host.diagnostics();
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
      QCOMPARE(host.activeConnectionCount(), std::size_t(0));
      QVERIFY2(QTest::qWaitFor(
                   [&] {
                     return host.activeChildProcessCount() == 0 && !QDir(tempDir).exists();
                   },
                   5000),
               "Temporary multiplayer directory and child processes must clean up on stop()");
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
                     const auto &d = host.diagnostics();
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
      QCOMPARE(host.activeConnectionCount(), std::size_t(0));
      QVERIFY2(QTest::qWaitFor(
                   [&] {
                     return host.activeChildProcessCount() == 0 && !QDir(tempDir).exists();
                   },
                   5000),
               "4P child processes and temp directory must clean up on stop()");
    }
  }

  void externalPlayerModeSpawnsSingleClientSetAndRecoversFromCrashAndBadExe() {
    // Regression for A4-F13 (mid-launch player executable failure cleans up server/temp dir),
    // A4-F14 (external player mode creates ZERO duplicate in-process clients against --max-players),
    // and crash recovery.
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());
    QVERIFY2(QFileInfo::exists(sleepHelperExecutable()), "Sleep helper executable missing");

    EditorMultiplayerHost host;
    QSignalSpy crashSpy(&host, &EditorMultiplayerHost::playerCrashed);
    QSignalSpy errSpy(&host, &EditorMultiplayerHost::sessionError);

    // 1. A4-F13: Nonexistent playerExecutable triggers failure after server starts ->
    // server and temp dir must be cleaned up automatically without orphans.
    {
      MultiplayerLaunchConfig badCfg;
      badCfg.documentBytes = fixtureBytes;
      badCfg.playerCount = 2;
      badCfg.serverExecutable = serverExecutablePath();
      badCfg.spawnPlayerProcesses = true;
      badCfg.playerExecutable = QStringLiteral("/nonexistent/nodetool-missing-player-bin");
      QVERIFY(host.launch(badCfg));
      const QString badTempDir = host.lastTempDirectoryPath();
      QVERIFY2(QTest::qWaitFor(
                   [&] {
                     return !host.isRunning() && errSpy.count() >= 1 &&
                            host.activeChildProcessCount() == 0 && !QDir(badTempDir).exists();
                   },
                   10000),
               "Failed external player launch must clean up server and temp directory");
    }

    // 2. A4-F14: External player mode with 2 child processes must have 0 in-process
    // connections so the server's 2 --max-players slots remain exclusively for external players.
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

    QVERIFY2(QTest::qWaitFor(
                 [&] {
                   return host.diagnostics().loopbackPort > 0u &&
                          host.activeChildProcessCount() == std::size_t(3);
                 },
                 10000),
             "Server + 2 external player processes did not start in time");
    // Must be 0 in-process connections (no 2x client duplication!).
    QCOMPARE(host.activeConnectionCount(), std::size_t(0));

    // Kill player 0 child process with SIGKILL and verify complete teardown.
    QVERIFY(host.simulatePlayerCrash(0));
    QVERIFY2(QTest::qWaitFor(
                 [&] {
                   return !host.isRunning() && crashSpy.count() >= 1 &&
                          host.activeChildProcessCount() == 0 && !QDir(tempDir).exists();
                 },
                 5000),
             "Host did not detect player crash and clean up all resources");
    QCOMPARE(host.activeConnectionCount(), std::size_t(0));
    QVERIFY(!host.diagnostics().lastError.isEmpty());

    // Verify a clean relaunch succeeds immediately after crash recovery.
    config.spawnPlayerProcesses = false;
    QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
    const QString secondTempDir = host.lastTempDirectoryPath();
    QVERIFY(QDir(secondTempDir).exists());
    QVERIFY(secondTempDir != tempDir);
    QVERIFY(QTest::qWaitFor([&] { return host.diagnostics().connectedPlayers == 2; }, 10000));

    host.stop();
    QCOMPARE(host.activeConnectionCount(), std::size_t(0));
    QVERIFY(QTest::qWaitFor(
        [&] { return host.activeChildProcessCount() == 0 && !QDir(secondTempDir).exists(); },
        5000));
  }

  void emptyChildEnvironmentDoesNotInheritParentSecretsAndDrainsNoisyOutput() {
    // Regression for A4-F16 (empty childEnvironment must NOT inherit parent secrets)
    // and A4-F17 (noisy child stdout/stderr is drained without stalling or unbounded memory).
#ifdef Q_OS_WIN
    QSKIP("POSIX /bin/sh child probe test");
#else
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());

    qputenv("NODETOOL_TEST_SECRET_A4F16", "super-secret-leak-check");
    const auto restoreEnv = qScopeGuard([] { qunsetenv("NODETOOL_TEST_SECRET_A4F16"); });

    QTemporaryDir probeDir;
    QVERIFY(probeDir.isValid());
    const QString envDumpPath = probeDir.filePath(QStringLiteral("child_env.txt"));

    EditorMultiplayerHost host;
    MultiplayerLaunchConfig config;
    config.documentBytes = fixtureBytes;
    config.playerCount = 2;
    config.serverExecutable = serverExecutablePath();
    config.spawnPlayerProcesses = true;
    config.playerExecutable = QStringLiteral("/bin/sh");
    // Emit > 128 KiB to stdout & stderr and dump env to file, then sleep so host stays alive.
    config.playerExtraArguments = {
        QStringLiteral("-c"),
        QStringLiteral("env > \"%1\"; "
                       "i=0; while [ $i -lt 256 ]; do "
                       "printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'; "
                       "printf 'err_0123456789abcdef0123456789abcdef0123456789abcdef0123456789ab' >&2; "
                       "i=$((i+1)); done; "
                       "sleep 30")
            .arg(envDumpPath),
    };
    // Explicitly empty childEnvironment and inheritParentEnvironment = false (default).
    config.inheritParentEnvironment = false;
    config.childEnvironment = QProcessEnvironment{};
    QVERIFY(config.childEnvironment.isEmpty());

    QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
    QVERIFY2(QTest::qWaitFor([&] { return QFileInfo::exists(envDumpPath); }, 10000),
             "External child did not write env dump");
    QTest::qWait(150);

    QFile f(envDumpPath);
    QVERIFY(f.open(QIODevice::ReadOnly));
    const QByteArray envContents = f.readAll();
    QVERIFY2(!envContents.contains("NODETOOL_TEST_SECRET_A4F16"),
             "Empty sanitized childEnvironment must not inherit parent secret variables");
    QVERIFY(host.serverStdoutBufferSize() <= EditorMultiplayerHost::kMaxServerStdoutBufferBytes);
    QVERIFY(host.serverStderrTailSize() <= EditorMultiplayerHost::kMaxDiagnosticTailBytes);

    host.stop();
    QVERIFY(QTest::qWaitFor([&] { return host.activeChildProcessCount() == 0; }, 5000));
#endif
  }

  void assetRootStagingPreservesRelativeAssetsAndPinsLifetime() {
    // Regression for A4-F15: passing assetRootDirectory + assetPin writes the staged document
    // beside document-relative assets, retains the pin until children exit, removes ONLY the
    // staged document file on stop, and preserves the asset files.
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());

    QTemporaryDir projectDir;
    QVERIFY(projectDir.isValid());
    QVERIFY(QDir(projectDir.path()).mkpath(QStringLiteral("assets")));
    const QString markerAssetPath =
        QDir(projectDir.path()).filePath(QStringLiteral("assets/marker.txt"));
    {
      QFile asset(markerAssetPath);
      QVERIFY(asset.open(QIODevice::WriteOnly));
      asset.write("relative-asset-payload");
    }

    auto pinOwner = std::make_shared<int>(42);
    std::weak_ptr<int> weakPin = pinOwner;

    EditorMultiplayerHost host;
    MultiplayerLaunchConfig config;
    config.documentBytes = fixtureBytes;
    config.assetRootDirectory = projectDir.path();
    config.assetPin = pinOwner;
    config.playerCount = 2;
    config.serverExecutable = serverExecutablePath();
    pinOwner.reset(); // Host now holds the only reference to the asset pin.

    QVERIFY2(host.launch(config), qPrintable(host.diagnostics().lastError));
    config.assetPin.reset(); // Host now holds the only reference to the asset pin.
    const QString stagedDoc = host.lastStagedDocumentPath();
    QVERIFY(!stagedDoc.isEmpty());
    QCOMPARE(QFileInfo(stagedDoc).absolutePath(), QFileInfo(projectDir.path()).absoluteFilePath());
    QVERIFY(QFileInfo::exists(stagedDoc));
    QVERIFY(!weakPin.expired());

    QVERIFY(QTest::qWaitFor([&] { return host.diagnostics().connectedPlayers == 2; }, 10000));
    QVERIFY(!weakPin.expired());

    host.stop();
    QVERIFY2(QTest::qWaitFor(
                 [&] {
                   return host.activeChildProcessCount() == 0 && !QFileInfo::exists(stagedDoc) &&
                          weakPin.expired();
                 },
                 5000),
             "Staged doc and asset pin must be released after child processes exit");
    QVERIFY2(QFileInfo::exists(markerAssetPath),
             "Stopping multiplayer must NEVER delete user asset files in assetRootDirectory");
  }

  void controllerIntegrationOpenDocumentStopsSessionAndSignalsAreGranular() {
    // Regression for A4-F19 (openDocumentTyped stops active multiplayer session)
    // and A4-F20 (per-property NOTIFY signals avoid unrelated binding churn at 62.5 Hz).
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY(!fixtureBytes.isEmpty());

    EditorController editor;
    editor.setMultiplayerServerExecutable(serverExecutablePath());
    const Json docJson =
        Json::parse(fixtureBytes.constData(), fixtureBytes.constData() + fixtureBytes.size());
    editor.openDocument(docJson);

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

    // A4-F20: During steady-state polling, lifecycle/config signals MUST NOT fire spuriously.
    QSignalSpy runningSpy(&editor, &EditorController::multiplayerRunningChanged);
    QSignalSpy portSpy(&editor, &EditorController::multiplayerPortChanged);
    QSignalSpy countSpy(&editor, &EditorController::multiplayerPlayerCountChanged);
    QSignalSpy impairmentSpy(&editor, &EditorController::multiplayerImpairmentProfileChanged);
    QSignalSpy errorSpy(&editor, &EditorController::multiplayerErrorChanged);
    QSignalSpy tickSpy(&editor, &EditorController::multiplayerAuthoritativeTickChanged);

    QVERIFY2(QTest::qWaitFor([&] { return tickSpy.count() >= 2; }, 5000),
             "Expected live authoritative tick updates during polling");
    QCOMPARE(runningSpy.count(), 0);
    QCOMPARE(portSpy.count(), 0);
    QCOMPARE(countSpy.count(), 0);
    QCOMPARE(impairmentSpy.count(), 0);
    QCOMPARE(errorSpy.count(), 0);

    // Switch live to Poor profile and confirm ONLY impairment signal reflects the update.
    editor.setMultiplayerImpairmentProfile(QStringLiteral("poor"));
    QCOMPARE(editor.multiplayerImpairmentProfile(), QStringLiteral("poor"));
    QCOMPARE(impairmentSpy.count(), 1);
    QCOMPARE(runningSpy.count(), 0);
    QCOMPARE(portSpy.count(), 0);

    // A4-F19: Opening another document must stop the active multiplayer session cleanly.
    const QString tempDir = editor.multiplayerHost()->lastTempDirectoryPath();
    editor.openDocument(docJson);
    QVERIFY(!editor.multiplayerRunning());
    QCOMPARE(playerModel->rowCount(), 0);
    QCOMPARE(playerModel->count(), 0);
    QCOMPARE(editor.multiplayerHost()->activeConnectionCount(), std::size_t(0));
    QVERIFY2(QTest::qWaitFor(
                 [&] {
                   return editor.multiplayerHost()->activeChildProcessCount() == 0 &&
                          !QDir(tempDir).exists();
                 },
                 5000),
             "Opening another document must stop and clean up previous multiplayer session");

    // Idempotent stopLocalMultiplayer() when already idle must not fail or crash.
    editor.stopLocalMultiplayer();
    QVERIFY(!editor.multiplayerRunning());
  }

  void multiplayerOffscreenCaptureSynchronizesWithFinalPreparedFrame() {
    // Regression for R3-21: game-player --server ... --capture ... --tick N must complete
    // its entire multiplayer preparation loop and join the simulation worker BEFORE
    // capturing or serializing the audio/render report.
    const QByteArray fixtureBytes = loadPlaygroundFixtureBytes();
    QVERIFY2(!fixtureBytes.isEmpty(), "Failed to load multiplayer-playground.json fixture");
    const QString serverExe = serverExecutablePath();
    QVERIFY2(QFileInfo::exists(serverExe), "game-server executable must exist");
    const QString playerExe =
        QFileInfo(serverExe).dir().filePath(QStringLiteral("game-player"));
    QVERIFY2(QFileInfo::exists(playerExe), "game-player executable must exist next to game-server");

    QTemporaryDir tmpDir;
    QVERIFY(tmpDir.isValid());
    const QString docPath = tmpDir.filePath(QStringLiteral("playground.json"));
    const QString capturePath = tmpDir.filePath(QStringLiteral("mp-capture.png"));
    const QString reportPath = tmpDir.filePath(QStringLiteral("mp-report.json"));
    {
      QFile f(docPath);
      QVERIFY(f.open(QIODevice::WriteOnly));
      QCOMPARE(f.write(fixtureBytes), fixtureBytes.size());
    }

    EditorMultiplayerHost host;
    MultiplayerLaunchConfig cfg;
    cfg.documentBytes = fixtureBytes;
    cfg.playerCount = 2;
    cfg.impairment = ImpairmentProfile::None;
    cfg.serverExecutable = serverExe;
    cfg.spawnPlayerProcesses = true;
    cfg.playerExecutable = sleepHelperExecutable();
    QVERIFY2(host.launch(cfg), qPrintable(host.diagnostics().lastError));
    QVERIFY2(QTest::qWaitFor([&] { return host.diagnostics().loopbackPort > 0u; }, 8000),
             "Multiplayer server did not report loopback port");
    const std::uint16_t port = host.diagnostics().loopbackPort;

    QProcess player;
    QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
    env.remove(QStringLiteral("QT_QPA_PLATFORM"));
    env.remove(QStringLiteral("QT_QUICK_BACKEND"));
    env.insert(QStringLiteral("QSG_RHI_BACKEND"), QStringLiteral("metal"));
    player.setProcessEnvironment(env);
    player.start(playerExe,
                 {docPath,
                  QStringLiteral("--server"),
                  QStringLiteral("ws://127.0.0.1:%1/ws").arg(port),
                  QStringLiteral("--capture"), capturePath,
                  QStringLiteral("--tick"), QStringLiteral("6"),
                  QStringLiteral("--width"), QStringLiteral("128"),
                  QStringLiteral("--height"), QStringLiteral("128"),
                  QStringLiteral("--report"), reportPath});
    QVERIFY2(player.waitForStarted(5000), "Failed to start game-player");
    QVERIFY2(player.waitForFinished(20000), "game-player multiplayer capture timed out");
    const QByteArray stderrOut = player.readAllStandardError();
    QVERIFY2(player.exitStatus() == QProcess::NormalExit && player.exitCode() == 0,
             qPrintable(QStringLiteral("game-player failed (%1): %2")
                            .arg(player.exitCode())
                            .arg(QString::fromUtf8(stderrOut))));

    QVERIFY(QFileInfo::exists(capturePath));
    QImage captured(capturePath);
    QVERIFY(!captured.isNull());
    QCOMPARE(captured.size(), QSize(128, 128));

    QFile rf(reportPath);
    QVERIFY(rf.open(QIODevice::ReadOnly));
    const Json report = Json::parse(rf.readAll().toStdString());
    QVERIFY(report.contains("committedTick"));
    QVERIFY(report.at("committedTick").get<std::uint64_t>() >= 1ULL);
    QVERIFY(report.contains("audio"));
    QVERIFY(report.at("audio").is_object());

    host.stop();
  }
};

QTEST_MAIN(EditorMultiplayerTest)
#include "EditorMultiplayerTest.moc"
