#pragma once
#include "EditorController.h"
#include <QQmlApplicationEngine>

namespace nodetool::game {

// Registers all NodeTool.Game C++ QML types idempotently for both the
// standalone game-editor executable and QML-based editor test hosts.
void registerGameEditorTypes();

// Configures initial properties and loads the shared NodeTool.GameEditor root
// window. Returns true when at least one root object was created.
bool loadGameEditorWindow(QQmlApplicationEngine &engine, EditorController &controller);

} // namespace nodetool::game
