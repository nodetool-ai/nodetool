#include "EditorBootstrap.h"
#include "EditorController.h"
#if GAME_EDITOR_HAS_CHAT
#include "runtime/ChatSession.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSettings>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>
#include <exception>
#include <memory>
#endif
#include <QCommandLineParser>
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
using namespace nodetool::game;
#if GAME_EDITOR_HAS_CHAT
namespace {
QVariantMap makeHostTool(const QString &name, const QString &description,
                         const QVariantMap &properties, const QStringList &required) {
  return {
      {QStringLiteral("name"), name},
      {QStringLiteral("description"), description},
      {QStringLiteral("parameters"), QVariantMap{{QStringLiteral("type"), QStringLiteral("object")},
                                                 {QStringLiteral("properties"), properties},
                                                 {QStringLiteral("required"), required},
                                                 {QStringLiteral("additionalProperties"), false}}}};
}

QVariantList buildGameHostTools() {
  const QVariantMap stringProp{{QStringLiteral("type"), QStringLiteral("string")}};
  const QVariantMap objectProp{{QStringLiteral("type"), QStringLiteral("object")}};
  return {
      makeHostTool(
          QStringLiteral("game_get_state"),
          QStringLiteral("Read the open native game summary, active scene, selection, playback "
                         "state, scripts, and entities."),
          {}, {}),
      makeHostTool(QStringLiteral("game_select_scene"),
                   QStringLiteral("Switch the active scene in the native game editor."),
                   {{QStringLiteral("scene_id"), stringProp}}, {QStringLiteral("scene_id")}),
      makeHostTool(QStringLiteral("game_select_entity"),
                   QStringLiteral("Select an entity in the native game editor by id."),
                   {{QStringLiteral("entity_id"), stringProp}}, {QStringLiteral("entity_id")}),
      makeHostTool(
          QStringLiteral("game_edit_script"),
          QStringLiteral("Create or update a Luau script in the open game document."),
          {{QStringLiteral("script_id"), stringProp}, {QStringLiteral("source"), stringProp}},
          {QStringLiteral("script_id"), QStringLiteral("source")}),
      makeHostTool(QStringLiteral("game_dispatch_rpc"),
                   QStringLiteral("Forward a native-cpp-1 editor RPC JSON request to the open "
                                  "game editor."),
                   {{QStringLiteral("request"), objectProp}}, {QStringLiteral("request")}),
  };
}

QVariantMap buildGameHostContext(const EditorController &controller) {
  const QString dimension = controller.is2D() ? QStringLiteral("2d") : QStringLiteral("3d");
  const QString gameId =
      !controller.cloudGameId().isEmpty() ? controller.cloudGameId() : controller.documentId();
  const QVariantMap gameState{
      {QStringLiteral("surface"), QStringLiteral("game-editor")},
      {QStringLiteral("title"), controller.documentTitle()},
      {QStringLiteral("dimension"), dimension},
      {QStringLiteral("path"), controller.path()},
      {QStringLiteral("activeSceneId"), controller.activeSceneId()},
      {QStringLiteral("entityCount"), controller.entityCount()},
      {QStringLiteral("selectedIds"), controller.selectedIds()},
      {QStringLiteral("playing"), controller.playing()},
      {QStringLiteral("scriptLanguage"), QStringLiteral("luau")},
  };
  QVariantMap context = gameState;
  if (!gameId.isEmpty()) {
    context.insert(QStringLiteral("workflow_id"), gameId);
  }
  context.insert(QStringLiteral("ui_context"),
                 QVariantMap{{QStringLiteral("source"), QStringLiteral("game_editor")},
                             {QStringLiteral("surface"), QStringLiteral("game-editor")},
                             {QStringLiteral("focused"),
                              QVariantMap{{QStringLiteral("type"), QStringLiteral("game")},
                                          {QStringLiteral("id"), gameId}}},
                             {QStringLiteral("game"), gameState}});
  return context;
}

QVariantMap executeGameHostTool(EditorController &controller, const QString &name,
                                const QVariantMap &args, QString &error) {
  if (name == QStringLiteral("game_get_state")) {
    return {{QStringLiteral("ok"), true},
            {QStringLiteral("title"), controller.documentTitle()},
            {QStringLiteral("dimension"),
             controller.is2D() ? QStringLiteral("2d") : QStringLiteral("3d")},
            {QStringLiteral("activeSceneId"), controller.activeSceneId()},
            {QStringLiteral("selectedIds"), controller.selectedIds()},
            {QStringLiteral("entityCount"), controller.entityCount()},
            {QStringLiteral("revision"), controller.revision()},
            {QStringLiteral("playing"), controller.playing()},
            {QStringLiteral("scripts"), controller.scripts()},
            {QStringLiteral("entities"), controller.entities()}};
  }
  if (name == QStringLiteral("game_select_scene")) {
    const QString sceneId = args.value(QStringLiteral("scene_id")).toString().trimmed();
    if (sceneId.isEmpty()) {
      error = QStringLiteral("scene_id must be a non-empty string.");
      return {};
    }
    controller.selectScene(sceneId);
    if (controller.activeSceneId() != sceneId) {
      error = QStringLiteral("Scene not found: %1").arg(sceneId);
      return {};
    }
    return {{QStringLiteral("ok"), true},
            {QStringLiteral("activeSceneId"), controller.activeSceneId()}};
  }
  if (name == QStringLiteral("game_select_entity")) {
    const QVariant rawId = args.value(QStringLiteral("entity_id"));
    if (rawId.metaType().id() != QMetaType::QString) {
      error = QStringLiteral("entity_id must be a string.");
      return {};
    }
    const QString entityId = rawId.toString().trimmed();
    if (entityId.isEmpty()) {
      controller.clearSelection();
      return {{QStringLiteral("ok"), true},
              {QStringLiteral("selectedIds"), controller.selectedIds()}};
    }
    QString entitySceneId;
    for (const QVariant &entry : controller.entities()) {
      const QVariantMap row = entry.toMap();
      if (row.value(QStringLiteral("id")).toString() == entityId) {
        entitySceneId = row.value(QStringLiteral("sceneId")).toString();
        break;
      }
    }
    if (entitySceneId.isEmpty()) {
      error = QStringLiteral("Entity not found: %1").arg(entityId);
      return {};
    }
    if (entitySceneId != controller.activeSceneId()) {
      controller.jumpToEntity(entitySceneId, entityId);
    } else {
      controller.select(entityId);
    }
    return {{QStringLiteral("ok"), true},
            {QStringLiteral("activeSceneId"), controller.activeSceneId()},
            {QStringLiteral("selectedIds"), controller.selectedIds()}};
  }
  if (name == QStringLiteral("game_edit_script")) {
    const QString scriptId = args.value(QStringLiteral("script_id")).toString().trimmed();
    const QVariant rawSource = args.value(QStringLiteral("source"));
    if (scriptId.isEmpty() || rawSource.metaType().id() != QMetaType::QString) {
      error = QStringLiteral("script_id and source must be strings.");
      return {};
    }
    if (!controller.editScript(scriptId, rawSource.toString(), QStringLiteral("luau"))) {
      error = controller.diagnostic().isEmpty()
                  ? QStringLiteral("Failed to update script: %1").arg(scriptId)
                  : controller.diagnostic();
      return {};
    }
    return {{QStringLiteral("ok"), true},
            {QStringLiteral("script_id"), scriptId},
            {QStringLiteral("revision"), controller.revision()}};
  }
  if (name == QStringLiteral("game_dispatch_rpc")) {
    const QVariant requestValue = args.value(QStringLiteral("request"));
    QByteArray requestBytes;
    if (requestValue.metaType().id() == QMetaType::QVariantMap) {
      requestBytes = QJsonDocument(QJsonObject::fromVariantMap(requestValue.toMap()))
                         .toJson(QJsonDocument::Compact);
    } else if (requestValue.metaType().id() == QMetaType::QString) {
      requestBytes = requestValue.toString().toUtf8();
    } else {
      error = QStringLiteral("request must be a JSON object.");
      return {};
    }
    try {
      const Json requestJson =
          Json::parse(requestBytes.constData(), requestBytes.constData() + requestBytes.size());
      const Json responseJson = controller.dispatch(requestJson);
      const std::string dumped = responseJson.dump();
      QJsonParseError parseError;
      const QJsonDocument parsed =
          QJsonDocument::fromJson(QByteArray::fromStdString(dumped), &parseError);
      if (parseError.error != QJsonParseError::NoError) {
        error = QStringLiteral("Failed to decode RPC response: %1").arg(parseError.errorString());
        return {};
      }
      QVariant decoded;
      if (parsed.isObject()) {
        decoded = parsed.object().toVariantMap();
      } else if (parsed.isArray()) {
        decoded = parsed.array().toVariantList();
      } else {
        decoded = QString::fromStdString(dumped);
      }
      return {{QStringLiteral("ok"), true}, {QStringLiteral("result"), decoded}};
    } catch (const std::exception &ex) {
      error = QString::fromUtf8(ex.what());
      return {};
    }
  }
  error = QStringLiteral("Unknown game host tool: %1").arg(name);
  return {};
}
} // namespace
#endif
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
  parser.addOption({"game-id", "Optional cloud game identifier", "id"});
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
  EditorController controller;
  if (parser.isSet("server")) {
    controller.setServerUrl(parser.value("server").trimmed());
  }
  if (parser.isSet("game-id")) {
    controller.setCloudGameId(parser.value("game-id").trimmed());
  }
  if (!parser.positionalArguments().empty() &&
      !controller.open(parser.positionalArguments().first())) {
    std::cerr << controller.diagnostic().toStdString() << '\n';
    return 1;
  }
  if (parser.isSet("socket") && !controller.listen(parser.value("socket"))) {
    std::cerr << "Cannot bind editor agent socket\n";
    return 1;
  }

#if GAME_EDITOR_HAS_CHAT
  nt::chat::ChatSession chatSession;
  const bool interactiveSession = !parser.isSet("screenshot") && !parser.isSet("quit-after");
  if (interactiveSession) {
    chatSession.usePreferences(std::make_unique<QSettings>("NodeTool", "GameEditorChat"));
  }
  controller.setAssistantSession(&chatSession);
  const auto syncHostContext = [&chatSession, &controller] {
    chatSession.setProperty("hostContext", buildGameHostContext(controller));
  };
  syncHostContext();
  QObject::connect(&controller, &EditorController::documentChanged, &chatSession, syncHostContext);
  QObject::connect(&controller, &EditorController::activeSceneChanged, &chatSession,
                   syncHostContext);
  QObject::connect(&controller, &EditorController::selectionChanged, &chatSession, syncHostContext);
  QObject::connect(&controller, &EditorController::playbackChanged, &chatSession, syncHostContext);
  QObject::connect(&controller, &EditorController::saveStateChanged, &chatSession, syncHostContext);
  chatSession.setHostTools(buildGameHostTools());
  QObject::connect(
      &chatSession, &nt::chat::ChatSession::hostToolRequested, &controller,
      [&chatSession, &controller](const QString &id, const QString &name, const QVariantMap &args) {
        QString error;
        const QVariantMap result = executeGameHostTool(controller, name, args, error);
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
