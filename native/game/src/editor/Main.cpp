#include "EditorBootstrap.h"
#include "EditorController.h"
#include "editor/host/EditorMode.h"
#include "editor/host/GameHost.h"
#include "editor/host/HostGameAssetStage.h"
#include "editor/host/HostGameStore.h"
#include <QCoreApplication>
#include <QStandardPaths>
#include <nodetool/qt/receiver.h>
#include <thread>
#if GAME_EDITOR_HAS_CHAT
#include "GameChatHost.h"
#include "runtime/ChatSession.h"
#include <QSettings>
#include <QUrl>
#include <memory>
#endif
#include <QCommandLineParser>
#include <QEventLoop>
#include <QDir>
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
#include <optional>
using namespace nodetool::game;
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
  parser.addOption({"game-id", "Open a game from the server by id (host mode)", "id"});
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
  // Removes the host-mode session directory of staged assets on every return.
  // Declared before the controller, so it runs after the controller and its
  // asset stage are gone.
  struct SessionDirectory {
    QString path;
    SessionDirectory() = default;
    SessionDirectory(const SessionDirectory &) = delete;
    SessionDirectory &operator=(const SessionDirectory &) = delete;
    ~SessionDirectory() {
      if (!path.isEmpty()) {
        QDir(path).removeRecursively();
      }
    }
  } sessionDirectory;
  EditorController controller;
  if (parser.isSet("server")) {
    controller.setServerUrl(parser.value("server").trimmed());
  }
  if (parser.isSet("game-id")) {
    controller.setCloudGameId(parser.value("game-id").trimmed());
  }
  if (mode.kind == EditorMode::Kind::Host) {
    // The host opens on a helper thread. The UI thread waits in its event loop.
    // The helper owns only its options and a receiver. The result is posted to
    // the UI thread and checked there. The receiver drops it when the loop is
    // gone. The helper is joined before the locals it posts to go away.
    std::optional<nodetool::Result<std::shared_ptr<GameHost>>> openedHost;
    {
      QEventLoop waitForHost;
      nodetool::app::RemoteOptions options;
      options.baseUrl = mode.server;
      options.token = qEnvironmentVariable("NODETOOL_TOKEN");
      options.cacheRoot = QDir(QStandardPaths::writableLocation(QStandardPaths::CacheLocation))
                              .filePath(QStringLiteral("game-media"));
      auto receiver = nodetool::qt::Receiver::create(&waitForHost);
      std::jthread opener([options = std::move(options), receiver, &openedHost, &waitForHost]() mutable {
        auto result = GameHost::openRemote(std::move(options));
        // The posted function runs on the UI thread, only while waitForHost lives.
        receiver->post([&openedHost, &waitForHost, result = std::move(result)]() mutable {
          openedHost.emplace(std::move(result));
          waitForHost.quit();
        });
      });
      waitForHost.exec();
      opener.join();
      // Delivers a result posted after exec returned, while the loop still lives.
      QCoreApplication::sendPostedEvents(&waitForHost);
    }
    if (!openedHost || !openedHost->has_value()) {
      std::cerr << "Cannot connect to " << mode.server.toString().toStdString() << ": "
                << (openedHost ? openedHost->error().message : std::string("no answer")) << '\n';
      return 1;
    }
    auto host = openedHost->value();
    const QString dataDir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
    const QString sessionDir = QDir(QDir::tempPath())
                                   .filePath(QStringLiteral("nodetool-game-editor-%1")
                                                 .arg(QCoreApplication::applicationPid()));
    sessionDirectory.path = sessionDir;
    auto store = std::make_unique<HostGameStore>(host, QDir(dataDir).filePath(QStringLiteral("game-drafts")));
    // nativeGames.get names the workspace that holds the assets. The store records it per game.
    auto refFor = remoteGameAssetRef([workspaces = store->workspaces()](const std::string &gameId) {
      return workspaces->of(gameId);
    });
    controller.useStorage(std::move(store), std::make_unique<HostGameAssetStage>(host, sessionDir, std::move(refFor)));
    GameHost::release(std::move(host));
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
  GameChatHost chatHost(controller);
  const bool interactiveSession = !parser.isSet("screenshot") && !parser.isSet("quit-after");
  if (interactiveSession) {
    chatSession.usePreferences(std::make_unique<QSettings>("NodeTool", "GameEditorChat"));
  }
  controller.setAssistantSession(&chatSession);
  const auto syncHostContext = [&chatSession, &chatHost] {
    chatSession.setProperty("hostContext", chatHost.hostContext());
  };
  syncHostContext();
  QObject::connect(&chatHost, &GameChatHost::contextChanged, &chatSession, syncHostContext);
  chatSession.setHostTools(GameChatHost::tools());
  QObject::connect(
      &chatSession, &nt::chat::ChatSession::hostToolRequested, &chatHost,
      [&chatSession, &chatHost](const QString &id, const QString &name, const QVariantMap &args) {
        const QVariantMap result = chatHost.execute(name, args, id);
        if (result.value(QStringLiteral("deferred")).toBool()) {
          return;
        }
        const QString error = result.value(QStringLiteral("ok")).toBool()
                                  ? QString()
                                  : result.value(QStringLiteral("error")).toString();
        chatSession.completeHostTool(id, result, error);
      });
  QObject::connect(
      &chatHost, &GameChatHost::toolCompleted, &chatSession,
      [&chatSession](const QString &id, const QVariantMap &result, const QString &error) {
        chatSession.completeHostTool(id, result, error);
      });
  if (interactiveSession) {
    QString serverUrl = parser.isSet("server") ? parser.value("server").trimmed() : QString();
    if (serverUrl.isEmpty()) {
      serverUrl = qEnvironmentVariable("NODETOOL_SERVER_URL").trimmed();
    }
    if (serverUrl.isEmpty()) {
      serverUrl = QStringLiteral("http://127.0.0.1:7777");
    }
    chatSession.connectToServer(QUrl(serverUrl), qEnvironmentVariable("NODETOOL_TOKEN"));
  }
#endif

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
      QDir().mkpath(info.absolutePath());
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
