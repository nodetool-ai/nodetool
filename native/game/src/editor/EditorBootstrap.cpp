#include "EditorBootstrap.h"
#include <QQmlEngine>
#include <QUrl>
#include <QVariant>
#include <QtQml/qqmlextensionplugin.h>

Q_IMPORT_QML_PLUGIN(NodeTool_GameEditorPlugin)

namespace nodetool::game {

void registerGameEditorTypes() {
  static const bool registered = [] {
    qmlRegisterUncreatableType<EditorController>("NodeTool.Game", 1, 0, "EditorController",
                                                 "Provided by host");
    qmlRegisterType<GameViewport>("NodeTool.Game", 1, 0, "GameViewport");
    return true;
  }();
  (void)registered;
}

bool loadGameEditorWindow(QQmlApplicationEngine &engine, EditorController &controller) {
  registerGameEditorTypes();
  engine.addImportPath(QStringLiteral("qrc:/qt/qml"));
  engine.setInitialProperties({{QStringLiteral("editor"), QVariant::fromValue(&controller)}});
  engine.load(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/GameEditor/Editor.qml")));
  return !engine.rootObjects().empty();
}

} // namespace nodetool::game
