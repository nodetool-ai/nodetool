#include "EditorBootstrap.h"
#include "EditorController.h"
#include "editor/host/EditorFiles.h"
#include "editor/host/EditorMode.h"
#include "editor/host/GameHost.h"
#include "editor/host/GameWorkspaceModel.h"
#include "editor/host/HostGameAssetStage.h"
#include "editor/host/HostGameStore.h"
#include <QCoreApplication>
#include <QStandardPaths>
#include <atomic>
#include <nodetool/qt/receiver.h>
#include <system_error>
#include <thread>
#if GAME_EDITOR_HAS_CHAT
#include "GameChatHost.h"
#include "editor/GameChatConnection.h"
#include "runtime/ChatSession.h"
#include <QSettings>
#include <QUrl>
#include <memory>
#endif
#include <QCommandLineParser>
#include <QEventLoop>
#include <QFileInfo>
#include <QGuiApplication>
#include <QImage>
#include <QQmlApplicationEngine>
#include <QQmlEngine>
#include <QQuickWindow>
#include <QSGRendererInterface>
#include <QSize>
#include <QTimer>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
#include <iostream>
#include <functional>
#include <optional>
using namespace nodetool::game;
namespace {
// Runs `job` on a helper thread while the UI thread waits in its event loop.
// The helper owns only the job and a receiver. The result is posted to the
// UI thread. The receiver drops it when the loop is gone. The helper is
// joined before the locals it posts to go away.
template <class T> std::optional<T> waitOffUiThread(std::function<T()> job) {
  std::optional<T> result;
  QEventLoop wait;
  auto receiver = nodetool::qt::Receiver::create(&wait);
  std::jthread helper([job = std::move(job), receiver, &result, &wait]() mutable {
    auto value = job();
    // The posted function runs on the UI thread, only while `wait` lives.
    receiver->post([&result, &wait, value = std::move(value)]() mutable {
      result.emplace(std::move(value));
      wait.quit();
    });
  });
  wait.exec();
  helper.join();
  // Delivers a result posted after exec returned, while the loop still lives.
  QCoreApplication::sendPostedEvents(&wait);
  return result;
}
} // namespace
int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  QCommandLineParser parser;
  parser.setApplicationDescription("NodeTool native game editor");
  parser.addHelpOption();
  parser.addPositionalArgument("document", "Native game document");
  parser.addOption({"socket", "User-local agent command socket", "name"});
  parser.addOption(
      {"quit-after", "Close after a bounded test interval in milliseconds", "milliseconds"});
  parser.addOption({"server", "Optional NodeTool server URL for assistant integration", "url"});
  parser.addOption({"game-id", "Open a game by id (host mode): from --server, a server on localhost, or local data", "id"});
  parser.addOption({"data-dir", "Local mode: the NodeTool data folder (default: the server's data folder)", "path"});
  parser.addOption({"project-folder", "Local mode: a folder that holds games/<id> (repeatable, default: the data folder)",
                    "path"});
  parser.addOption({"theme", "Initial UI color scheme (dark, light, or system)", "mode"});
  parser.addOption({"size", "Initial editor window size in WxH pixels", "WxH"});
  parser.addOption({"screenshot", "Render initial window to a PNG path and exit cleanly", "path"});
  parser.process(app);

  int themePreference = -1;
  if (parser.isSet("theme")) {
    const QString themeArg = parser.value("theme").trimmed().toLower();
    if (themeArg == QStringLiteral("dark")) {
      themePreference = 2; // Ui.Theme.Dark
    } else if (themeArg == QStringLiteral("light")) {
      themePreference = 3; // Ui.Theme.Light
    } else if (themeArg == QStringLiteral("system")) {
      themePreference = 1; // Ui.Theme.System
    } else {
      std::cerr << "Invalid --theme value (expected dark, light, or system)\n";
      return 1;
    }
  }

  QSize requestedSize;
  if (parser.isSet("size")) {
    const QString sizeStr = parser.value("size").trimmed().toLower();
    const auto parts = sizeStr.split(QLatin1Char('x'));
    bool okW = false;
    bool okH = false;
    const int w = parts.size() == 2 ? parts[0].toInt(&okW) : 0;
    const int h = parts.size() == 2 ? parts[1].toInt(&okH) : 0;
    if (!okW || !okH || w < 320 || h < 240 || w > 7680 || h > 4320) {
      std::cerr << "Invalid --size value (expected WxH, e.g. 1280x720)\n";
      return 1;
    }
    requestedSize = QSize(w, h);
  }

  const bool useVulkan = qgetenv("QSG_RHI_BACKEND") == "vulkan";
#if QT_CONFIG(vulkan)
  QVulkanInstance vulkan;
  if (useVulkan) {
    QQuickWindow::setGraphicsApi(QSGRendererInterface::Vulkan);
    vulkan.setApiVersion(QVersionNumber(1, 1));
    if (!vulkan.create()) {
      std::cerr << "Cannot create requested Vulkan instance: " << vulkan.errorCode() << '\n';
      return 1;
    }
  }
#else
  if (useVulkan) {
    std::cerr << "Vulkan was requested, but this Qt build has no Vulkan support\n";
    return 1;
  }
#endif
  const auto optional = [&parser](const char *name) {
    return parser.isSet(name) ? parser.value(name) : QString();
  };
  auto parsedMode = parseEditorMode(parser.positionalArguments(), optional("game-id"), optional("server"));
  if (!parsedMode) {
    std::cerr << parsedMode.error().message << '\n';
    return 2;
  }
  const EditorMode mode = parsedMode.value();
  // The one read of NODETOOL_SERVER_URL and NODETOOL_TOKEN (A5a).
  const SessionOptions sessionOptions = readSessionOptions(optional("server"));
  // The host the assistant connects through in host mode. Released on a
  // helper thread on every return, so its shutdown never blocks this thread.
  struct ChatHostRef {
    std::shared_ptr<GameHost> host;
    ChatHostRef() = default;
    ChatHostRef(const ChatHostRef &) = delete;
    ChatHostRef &operator=(const ChatHostRef &) = delete;
    ~ChatHostRef() { GameHost::release(std::move(host)); }
  } chatHost;
  // Removes the host-mode session directory of staged assets and the
  // read-only database snapshot on every return. Declared before the
  // controller, so it runs after the controller and its asset stage are gone.
  // The host may still hold the snapshot open, so a helper thread shuts the
  // host down first and then removes the directory, while the UI thread waits
  // in its event loop.
  struct SessionDirectory {
    QString path;
    std::shared_ptr<GameHost> host;
    SessionDirectory() = default;
    SessionDirectory(const SessionDirectory &) = delete;
    SessionDirectory &operator=(const SessionDirectory &) = delete;
    ~SessionDirectory() {
      if (path.isEmpty() && !host) {
        return;
      }
      waitOffUiThread<bool>([path = path, host = std::move(host)]() mutable {
        if (host) {
          (void)host->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
          host.reset();
        }
        return path.isEmpty() || removeDirectory(path);
      });
    }
  } sessionDirectory;
  EditorController controller;
  if (parser.isSet("server")) {
    controller.setServerUrl(parser.value("server").trimmed());
  }
  if (parser.isSet("game-id")) {
    controller.setCloudGameId(parser.value("game-id").trimmed());
  }
  const bool interactiveSession = !parser.isSet("screenshot") && !parser.isSet("quit-after");
  const auto openRemoteHost = [token = sessionOptions.token](const QUrl &url) {
    nodetool::app::RemoteOptions options;
    options.baseUrl = url;
    options.token = token;
    options.cacheRoot =
        joinPath(QStandardPaths::writableLocation(QStandardPaths::CacheLocation), QStringLiteral("game-media"));
    return GameHost::openRemote(std::move(options));
  };
  if (mode.kind == EditorMode::Kind::Host) {
    sessionDirectory.path = editorSessionDirectory(QCoreApplication::applicationPid());
    // A6b: --server wins. Otherwise a live server at SessionOptions::server
    // gives remote mode, and no server gives local mode. A Busy data folder
    // probes the server again before it opens read-only. All on a helper thread.
    if (mode.server.isEmpty() && !probeSupported(sessionOptions.server)) {
      std::cerr << "Cannot probe " << sessionOptions.server.toString().toStdString()
                << ": this build has no TLS support. Opening local data.\n";
    }
    HostChoice choice;
    choice.server = mode.server;
    choice.probe = sessionOptions.server;
    // --game-id loads/saves DocumentKind::NativeGame, which nodetool-daemon does not serve yet.
    choice.local.owner = nodetool::app::LocalOwner::InProcess;
    choice.local.dataDir = localDataDir(optional("data-dir"));
    // A6c: on a writer-lock conflict the game opens read-only from a copy
    // of the database in the session directory.
    choice.local.snapshotDir = joinPath(sessionDirectory.path, QStringLiteral("read-only")).toStdU16String();
    // Local mode reads the workspace folder of each game from this database.
    const auto localDatabase = choice.local.dataDir / "nodetool.sqlite3";
    for (const auto &folder : parser.values("project-folder")) {
      choice.local.projectFolders.emplace_back(QFileInfo(folder).absoluteFilePath().toStdU16String());
    }
    auto chosen = waitOffUiThread<HostChoiceResult>(
        [choice = std::move(choice), openRemoteHost] { return openGameHost(choice, openRemoteHost, probeServer); });
    std::optional<nodetool::Result<std::shared_ptr<GameHost>>> openedHost;
    QString target;
    if (chosen) {
      openedHost.emplace(std::move(chosen->host));
      target = chosen->target;
    }
    if (!openedHost || !openedHost->has_value()) {
      std::cerr << "Cannot open " << target.toStdString() << ": "
                << (openedHost ? openedHost->error().message : std::string("no answer")) << '\n';
      return 1;
    }
    auto host = openedHost->value();
    sessionDirectory.host = host;
    const QString dataDir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
    const QString sessionDir = sessionDirectory.path;
    auto store = std::make_unique<HostGameStore>(host, joinPath(dataDir, QStringLiteral("game-drafts")));
    if (!host->readOnlyReason().isEmpty()) {
      std::cerr << host->readOnlyReason().toStdString() << '\n';
      store->setReadOnly(host->readOnlyReason());
    }
    // Remote: nativeGames.get names the workspace that holds the assets. The
    // store records it per game. Local: absolute paths under the folder of the
    // game's workspace row.
    auto refFor = host->isRemote() ? remoteGameAssetRef([workspaces = store->workspaces()](const std::string &gameId) {
      return workspaces->of(gameId);
    })
                                   : localGameAssetRef(host->projectFolders(), localDatabase);
    controller.useStorage(std::move(store), std::make_unique<HostGameAssetStage>(host, sessionDir, std::move(refFor)));
    controller.workspace()->setHost(host);
    chatHost.host = std::move(host);
  }
  // Background workspace host for interactive launches without --game-id, so
  // ProjectSelector, Files, and Library connect to a running server or local
  // NodeTool database immediately without blocking window startup.
  struct WorkspaceHostOpener {
    std::shared_ptr<std::atomic<bool>> alive = std::make_shared<std::atomic<bool>>(true);
    std::jthread worker;
    ~WorkspaceHostOpener() {
      alive->store(false);
      if (worker.joinable()) {
        worker.join();
      }
    }
  } workspaceHostOpener;
  if (mode.kind != EditorMode::Kind::Host &&
      (interactiveSession || parser.isSet("server") || parser.isSet("data-dir"))) {
    HostChoice choice;
    if (parser.isSet("server")) {
      const QUrl explicitServer(parser.value("server").trimmed(), QUrl::StrictMode);
      if (explicitServer.isValid() && !explicitServer.host().isEmpty()) {
        choice.server = explicitServer;
      }
    }
    choice.probe = sessionOptions.server;
    choice.firstProbe = std::chrono::milliseconds(250);
    choice.local.dataDir = localDataDir(optional("data-dir"));
    choice.local.readOnlyFallback = true;
    for (const auto &folder : parser.values("project-folder")) {
      choice.local.projectFolders.emplace_back(QFileInfo(folder).absoluteFilePath().toStdU16String());
    }
    const bool explicitDataDir = parser.isSet("data-dir");
    const auto receiver = nodetool::qt::Receiver::create(&controller);
    const auto alive = workspaceHostOpener.alive;
    controller.workspace()->projectFiles()->setFolderResolving(true);
    workspaceHostOpener.worker = std::jthread([choice = std::move(choice), openRemoteHost, explicitDataDir,
                                               receiver, alive, &controller, &sessionDirectory]() mutable {
      std::shared_ptr<GameHost> host;
      std::error_code ec;
      const bool hasLocalDb =
          explicitDataDir || std::filesystem::is_regular_file(choice.local.dataDir / "nodetool.sqlite3", ec);
      if (!choice.server.isEmpty()) {
        if (auto res = openRemoteHost(choice.server)) {
          host = std::move(res).value();
        } else {
          std::cerr << "Workspace host remote open failed: " << res.error().message << '\n';
        }
      } else if (probeSupported(choice.probe) && probeServer(choice.probe, choice.firstProbe)) {
        if (auto res = openRemoteHost(choice.probe)) {
          host = std::move(res).value();
        } else {
          std::cerr << "Workspace host remote open failed: " << res.error().message << '\n';
        }
      } else if (hasLocalDb) {
        if (auto res = GameHost::openLocal(std::move(choice.local))) {
          host = std::move(res).value();
        } else {
          std::cerr << "Workspace host local open failed: " << res.error().message << '\n';
        }
      }
      if (!alive->load()) {
        if (host) {
          (void)host->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
          host.reset();
        }
        return;
      }
      receiver->post([alive, host = std::move(host), &controller, &sessionDirectory]() mutable {
        if (!alive->load()) {
          GameHost::release(std::move(host));
          return;
        }
        if (host) {
          sessionDirectory.host = host;
          controller.workspace()->setHost(std::move(host));
        } else {
          controller.workspace()->projectFiles()->setFolderResolving(false);
        }
      });
    });
  }
  if (mode.kind != EditorMode::Kind::Empty) {
    // The document loads on the store's lane. Wait for it before the window exists.
    std::optional<bool> opened;
    QEventLoop waitForOpen;
    controller.open(mode.kind == EditorMode::Kind::Host ? mode.gameId : mode.path, true,
                    [&opened, &waitForOpen](bool ok) {
      opened = ok;
      waitForOpen.quit();
    });
    if (!opened) {
      waitForOpen.exec();
    }
    if (!opened.value_or(false)) {
      std::cerr << controller.diagnostic().toStdString() << '\n';
      return 1;
    }
  }
  if (parser.isSet("socket") && !controller.listen(parser.value("socket"))) {
    std::cerr << "Cannot bind editor agent socket\n";
    return 1;
  }

#if GAME_EDITOR_HAS_CHAT
  nt::chat::ChatSession chatSession;
  GameChatHost gameChatHost(controller);
  if (interactiveSession) {
    chatSession.usePreferences(std::make_unique<QSettings>("NodeTool", "GameEditorChat"));
  }
  controller.setAssistantSession(&chatSession);
  const auto syncHostContext = [&chatSession, &gameChatHost] {
    chatSession.setProperty("hostContext", gameChatHost.hostContext());
  };
  syncHostContext();
  QObject::connect(&gameChatHost, &GameChatHost::contextChanged, &chatSession, syncHostContext);
  chatSession.setHostTools(GameChatHost::tools());
  QObject::connect(
      &chatSession, &nt::chat::ChatSession::hostToolRequested, &gameChatHost,
      [&chatSession, &gameChatHost](const QString &id, const QString &name, const QVariantMap &args) {
        const QVariantMap result = gameChatHost.execute(name, args, id);
        if (result.value(QStringLiteral("deferred")).toBool()) {
          return;
        }
        const QString error = result.value(QStringLiteral("ok")).toBool()
                                  ? QString()
                                  : result.value(QStringLiteral("error")).toString();
        chatSession.completeHostTool(id, result, error);
      });
  QObject::connect(
      &gameChatHost, &GameChatHost::toolCompleted, &chatSession,
      [&chatSession](const QString &id, const QVariantMap &result, const QString &error) {
        chatSession.completeHostTool(id, result, error);
      });
  // Declared after the session, so it is destroyed first.
  GameChatConnection chatConnection(&chatSession);
  if (interactiveSession) {
    if (chatHost.host) {
      // A5a: the host's server and authorizer. A sign-out disconnects the chat.
      chatConnection.connectToHost(chatHost.host);
    } else {
      // A5c: file mode connects when a server answers, else the panel shows
      // its disconnected state.
      chatConnection.connectToServer(sessionOptions.server, sessionOptions.token);
    }
  }
#endif
  GameHost::release(std::move(chatHost.host));

  if (parser.isSet("screenshot")) {
    const QString screenshotPath = parser.value("screenshot").trimmed();
    if (screenshotPath.isEmpty()) {
      std::cerr << "Invalid --screenshot path\n";
      return 1;
    }
    const QSize targetSize = requestedSize.isValid() ? requestedSize : QSize(1280, 800);
    QQmlEngine engine;
    OffscreenRenderHost host;
#if QT_CONFIG(vulkan)
    const bool initialized = host.initialize(targetSize, useVulkan ? &vulkan : nullptr);
#else
    const bool initialized = host.initialize(targetSize);
#endif
    if (!initialized) {
      std::cerr << "Failed to initialize offscreen QRhi render host\n";
      return 1;
    }
    auto content = loadGameEditorContent(engine, *host.window(), controller);
    if (!content) {
      return 1;
    }
    if (themePreference >= 0) {
      if (auto *theme = engine.singletonInstance<QObject *>(QStringLiteral("NodeTool.UiPrimitives"),
                                                            QStringLiteral("Theme"))) {
        theme->setProperty("preference", themePreference);
      }
    }
    for (int frame = 0; frame < 6; ++frame) {
      host.renderFrame();
    }
    const QImage frame = host.grabImage();
    if (frame.isNull()) {
      std::cerr << "Failed to capture editor screenshot to " << screenshotPath.toStdString()
                << '\n';
      return 1;
    }
    const QFileInfo info(screenshotPath);
    if (!info.absolutePath().isEmpty()) {
      makePath(info.absolutePath());
    }
    if (!frame.save(screenshotPath, "PNG")) {
      std::cerr << "Failed to write editor screenshot to " << screenshotPath.toStdString() << '\n';
      return 1;
    }
    return 0;
  }

  QQmlApplicationEngine engine;
  if (!loadGameEditorWindow(engine, controller)) {
    return 1;
  }
  if (themePreference >= 0) {
    if (auto *theme = engine.singletonInstance<QObject *>(QStringLiteral("NodeTool.UiPrimitives"),
                                                          QStringLiteral("Theme"))) {
      theme->setProperty("preference", themePreference);
    }
  }
  if (requestedSize.isValid()) {
    for (auto *object : engine.rootObjects()) {
      if (auto *window = qobject_cast<QQuickWindow *>(object)) {
        window->resize(requestedSize);
      }
    }
  }
#if QT_CONFIG(vulkan)
  if (useVulkan) {
    for (auto *object : engine.rootObjects()) {
      if (auto *window = qobject_cast<QQuickWindow *>(object)) {
        window->setVulkanInstance(&vulkan);
      }
    }
  }
#endif
  if (parser.isSet("quit-after")) {
    bool valid = false;
    const auto ms = parser.value("quit-after").toInt(&valid);
    if (!valid || ms < 1 || ms > 60000) {
      return 1;
    }
    QTimer::singleShot(ms, &app, [&app, &engine] {
      for (auto *object : engine.rootObjects()) {
        object->setProperty("closingConfirmed", true);
      }
      app.quit();
    });
  }
  return app.exec();
}
