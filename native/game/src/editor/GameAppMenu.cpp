#include "editor/GameAppMenu.h"

#include "editor/EditorController.h"
#include "editor/host/GameWorkspaceModel.h"

#include <QCoreApplication>
#include <QDesktopServices>
#include <QJsonArray>    // json-boundary: Ui.ContextMenu entries serialization
#include <QJsonDocument> // json-boundary: Ui.ContextMenu entries serialization
#include <QJsonObject>   // json-boundary: Ui.ContextMenu entries serialization
#include <QMetaObject>
#include <QQuickItem>
#include <QQuickWindow>
#include <QTimer>
#include <QUrl>
#include <algorithm>
#include <private/qguiapplication_p.h>
#include <qpa/qplatformmenu.h>
#include <qpa/qplatformtheme.h>

namespace nodetool::game {
namespace {

GameMenuItemSpec sep() {
  GameMenuItemSpec item;
  item.separator = true;
  return item;
}

GameMenuItemSpec actionItem(const char *id, const QString &label, const QString &shortcut = {},
                            bool enabled = true, bool nativeShortcut = false, int role = 0,
                            const QString &icon = {}) {
  GameMenuItemSpec item;
  item.id = QString::fromLatin1(id);
  item.label = label;
  item.shortcut = shortcut;
  item.icon = icon;
  item.enabled = enabled;
  item.nativeShortcut = nativeShortcut;
  item.role = role;
  return item;
}

GameMenuItemSpec checkItem(const char *id, const QString &label, bool checked, bool enabled = true,
                           const QString &shortcut = {}, bool nativeShortcut = false) {
  GameMenuItemSpec item;
  item.id = QString::fromLatin1(id);
  item.label = label;
  item.shortcut = shortcut;
  item.enabled = enabled;
  item.checkable = true;
  item.checked = checked;
  item.nativeShortcut = nativeShortcut;
  return item;
}

GameMenuItemSpec submenuItem(const char *id, const QString &label,
                             std::vector<GameMenuItemSpec> children, bool enabled = true) {
  GameMenuItemSpec item;
  item.id = QString::fromLatin1(id);
  item.label = label;
  item.enabled = enabled;
  item.submenu = std::move(children);
  return item;
}

QJsonArray serializeItems(const std::vector<GameMenuItemSpec> &items) {
  QJsonArray out;
  for (const auto &item : items) {
    if (item.separator) {
      out.append(QJsonObject{{QStringLiteral("separator"), true}});
      continue;
    }
    QJsonObject obj;
    obj.insert(QStringLiteral("id"), item.id);
    obj.insert(QStringLiteral("label"), item.label);
    obj.insert(QStringLiteral("enabled"), item.enabled);
    if (!item.shortcut.isEmpty()) {
      obj.insert(QStringLiteral("shortcut"), item.shortcut);
    }
    if (!item.icon.isEmpty()) {
      obj.insert(QStringLiteral("icon"), item.icon);
    }
    if (item.checkable) {
      obj.insert(QStringLiteral("checked"), item.checked);
    }
    if (!item.submenu.empty()) {
      obj.insert(QStringLiteral("submenu"), serializeItems(item.submenu));
    }
    out.append(obj);
  }
  return out;
}

const GameMenuItemSpec *findItemById(const std::vector<GameMenuItemSpec> &items, const QString &id) {
  for (const auto &item : items) {
    if (!item.separator && item.submenu.empty() && item.id == id) {
      return &item;
    }
    if (!item.submenu.empty()) {
      if (const auto *nested = findItemById(item.submenu, id)) {
        return nested;
      }
    }
  }
  return nullptr;
}

const GameMenuItemSpec *findInMenus(const std::vector<GameMenuSpec> &menus, const QString &id) {
  for (const auto &menu : menus) {
    if (const auto *found = findItemById(menu.items, id)) {
      return found;
    }
  }
  return nullptr;
}

QPlatformMenuItem::MenuRole toPlatformRole(int role) {
  switch (role) {
  case 1:
    return QPlatformMenuItem::QuitRole;
  case 2:
    return QPlatformMenuItem::AboutRole;
  case 3:
    return QPlatformMenuItem::PreferencesRole;
  default:
    return QPlatformMenuItem::NoRole;
  }
}

} // namespace

GameAppMenu::GameAppMenu(EditorController *controller, QObject *parent)
    : QObject(parent), controller_(controller) {
  if (controller_) {
    const auto sync = [this] { notifyStateChanged(); };
    connect(controller_, &EditorController::documentChanged, this, [this] {
      notifyStateChanged();
      if (nativeMenuBarActive_) {
        QTimer::singleShot(0, this, &GameAppMenu::rebuildPlatformMenuBar);
      }
    });
    connect(controller_, &EditorController::activeSceneChanged, this, sync);
    connect(controller_, &EditorController::selectionChanged, this, sync);
    connect(controller_, &EditorController::playbackChanged, this, sync);
    connect(controller_, &EditorController::saveStateChanged, this, sync);
    connect(controller_, &EditorController::storageChanged, this, sync);
    connect(controller_, &EditorController::viewportSettingsChanged, this, sync);
    connect(controller_, &EditorController::scriptDiagnosticChanged, this, sync);
    connect(controller_, &EditorController::shellBridgeChanged, this, [this] {
      if (auto *dock = controller_->dockStore()) {
        connect(dock, SIGNAL(layoutRevisionChanged()), this, SLOT(notifyStateChanged()),
                Qt::UniqueConnection);
        connect(dock, SIGNAL(workspaceChanged()), this, SLOT(notifyStateChanged()),
                Qt::UniqueConnection);
      }
      notifyStateChanged();
      if (nativeMenuBarActive_) {
        QTimer::singleShot(0, this, &GameAppMenu::rebuildPlatformMenuBar);
      }
    });
  }
}

GameAppMenu::~GameAppMenu() {
  if (auto *bar = qobject_cast<QPlatformMenuBar *>(platformBar_.data())) {
    bar->handleReparent(nullptr);
    delete bar; // NOLINT(cppcoreguidelines-owning-memory): QPlatformMenuBar owned via QPointer
  }
}

QStringList GameAppMenu::menuTitles() const {
  return {tr("File"), tr("Edit"), tr("Entity"), tr("Scene"),
          tr("Play"), tr("View"), tr("Window"), tr("Help")};
}

QStringList GameAppMenu::menuIds() const {
  return {QStringLiteral("file"), QStringLiteral("edit"), QStringLiteral("entity"),
          QStringLiteral("scene"), QStringLiteral("play"), QStringLiteral("view"),
          QStringLiteral("window"), QStringLiteral("help")};
}

bool GameAppMenu::isPanelShown(const QString &panelId) const {
  if (!controller_ || !controller_->dockStore()) {
    return false;
  }
  bool shown = false;
  QMetaObject::invokeMethod(controller_->dockStore(), "isPanelShown", Qt::DirectConnection,
                            Q_RETURN_ARG(bool, shown), Q_ARG(QString, panelId));
  return shown;
}

QString GameAppMenu::currentThemeMode() const {
  if (!controller_ || !controller_->shellRoot()) {
    return QStringLiteral("system");
  }
  QString mode;
  if (QMetaObject::invokeMethod(controller_->shellRoot(), "themeMode", Qt::DirectConnection,
                                Q_RETURN_ARG(QString, mode)) &&
      !mode.isEmpty()) {
    return mode;
  }
  return QStringLiteral("system");
}

QStringList GameAppMenu::workspaceNames() const {
  if (!controller_ || !controller_->dockStore()) {
    return {};
  }
  return controller_->dockStore()->property("workspaces").toStringList();
}

QString GameAppMenu::activeWorkspaceName() const {
  if (!controller_ || !controller_->dockStore()) {
    return {};
  }
  return controller_->dockStore()->property("workspace").toString();
}

std::vector<GameMenuSpec> GameAppMenu::buildMenus() const {
  const bool hasDoc = controller_ && controller_->hasDocument();
  const bool is2D = controller_ && controller_->is2D();
  const bool playing = controller_ && controller_->playing();
  const bool paused = controller_ && controller_->paused();
  const bool canEdit = hasDoc && (!playing || paused);
  const bool hasSelection = controller_ && controller_->hasSelection();
  const bool dirty = controller_ && controller_->dirty();
  const bool readOnly = controller_ && !controller_->readOnlyNotice().isEmpty();
  const bool canUndo = controller_ && controller_->canUndo() && canEdit;
  const bool canRedo = controller_ && controller_->canRedo() && canEdit;
  const bool externalPlayer = controller_ && controller_->externalPlayerAvailable();
  const bool diagRunning = controller_ && controller_->scriptDiagnosticRunning();
  const QString tool = controller_ ? controller_->transformTool() : QStringLiteral("translate");
  const QString space = controller_ ? controller_->coordinateSpace() : QStringLiteral("world");
  const bool snap = controller_ && controller_->snapEnabled();
  const bool ortho = controller_ && controller_->orthographic();
  const int overlays = controller_ ? controller_->overlaysMask() : 0;
  const QString envPreset =
      controller_ ? controller_->activeSceneEnvironmentPreset() : QStringLiteral("custom");
  const QString theme = currentThemeMode();

  std::vector<GameMenuSpec> menus;

  // 1. File
  menus.push_back(GameMenuSpec{
      QStringLiteral("file"),
      tr("File"),
      {
          actionItem("file.new3d", tr("New 3D Game"), QStringLiteral("Ctrl+N"), true, true),
          actionItem("file.new2d", tr("New 2D Game"), QStringLiteral("Ctrl+Shift+N"), true, true),
          actionItem("file.open", tr("Open…"), QStringLiteral("Ctrl+O"), true, true),
          actionItem("file.openFolder", tr("Open Project Folder…")),
          sep(),
          actionItem("file.save", tr("Save"), QStringLiteral("Ctrl+S"), hasDoc && !readOnly, true),
          actionItem("file.saveAs", tr("Save As…"), QStringLiteral("Ctrl+Shift+S"), hasDoc, true),
          actionItem("file.discardDraft", tr("Discard Draft"), {}, dirty),
          sep(),
          actionItem("file.refreshProjects", tr("Refresh Projects")),
          sep(),
          actionItem("file.close", tr("Close Window"), QStringLiteral("Ctrl+W"), true, true),
          actionItem("file.quit", tr("Quit"), QStringLiteral("Ctrl+Q"), true, true, 1),
      },
  });

  // 2. Edit
  menus.push_back(GameMenuSpec{
      QStringLiteral("edit"),
      tr("Edit"),
      {
          actionItem("editor.undo", tr("Undo"), QStringLiteral("Ctrl+Z"), canUndo, false),
          actionItem("editor.redo", tr("Redo"), QStringLiteral("Ctrl+Shift+Z"), canRedo, false),
          sep(),
          actionItem("edit.copy", tr("Copy"), QStringLiteral("Ctrl+C"), hasSelection && canEdit, false),
          actionItem("edit.paste", tr("Paste"), QStringLiteral("Ctrl+V"), canEdit, false),
          actionItem("edit.duplicate", tr("Duplicate"), QStringLiteral("Ctrl+D"),
                     hasSelection && canEdit, false),
          actionItem("edit.delete", tr("Delete"), QStringLiteral("Del"), hasSelection && canEdit,
                     false),
          sep(),
          actionItem("edit.selectAll", tr("Select All"), QStringLiteral("Ctrl+A"), canEdit, false),
          actionItem("edit.deselect", tr("Deselect"), {}, hasSelection),
          sep(),
          actionItem("editor.commandPalette", tr("Command Palette…"), QStringLiteral("Ctrl+Shift+K"),
                     true, true),
          actionItem("editor.shortcuts", tr("Keyboard Shortcuts…"), QStringLiteral("Ctrl+/"), true,
                     true),
      },
  });

  // 3. Entity
  std::vector<GameMenuItemSpec> addEntityItems;
  if (is2D) {
    addEntityItems = {
        actionItem("entity.add.sprite", tr("Sprite"), {}, canEdit),
        actionItem("entity.add.wall", tr("Wall"), {}, canEdit),
        actionItem("entity.add.collectible", tr("Collectible"), {}, canEdit),
        actionItem("entity.add.trigger", tr("Trigger"), {}, canEdit),
        actionItem("entity.add.camera", tr("Camera"), {}, canEdit),
        actionItem("entity.add.empty", tr("Empty"), {}, canEdit),
    };
  } else {
    addEntityItems = {
        actionItem("entity.add.box", tr("Box"), {}, canEdit),
        actionItem("entity.add.sphere", tr("Sphere"), {}, canEdit),
        actionItem("entity.add.light", tr("Light"), {}, canEdit),
        actionItem("entity.add.camera", tr("Camera"), {}, canEdit),
        actionItem("entity.add.character", tr("Character"), {}, canEdit),
        actionItem("entity.add.empty", tr("Empty"), {}, canEdit),
    };
  }

  menus.push_back(GameMenuSpec{
      QStringLiteral("entity"),
      tr("Entity"),
      {
          submenuItem("entity.add", tr("Add Entity"), std::move(addEntityItems), canEdit),
          sep(),
          checkItem("tool.move", tr("Move Tool"), tool == QLatin1String("translate"), canEdit,
                    QStringLiteral("W")),
          checkItem("tool.rotate", tr("Rotate Tool"), tool == QLatin1String("rotate"), canEdit,
                    QStringLiteral("E")),
          checkItem("tool.scale", tr("Scale Tool"), tool == QLatin1String("scale"), canEdit,
                    QStringLiteral("R")),
          sep(),
          checkItem("tool.toggleSpace", tr("Local Space"), space == QLatin1String("local"),
                    !is2D && canEdit, QStringLiteral("X")),
          checkItem("tool.toggleSnap", tr("Snapping"), snap, canEdit, QStringLiteral("G")),
          actionItem("tool.alignGround", tr("Align to Ground"), QStringLiteral("End"),
                     !is2D && hasSelection && canEdit),
          sep(),
          actionItem("entity.applyPlayTransform", tr("Apply Play Transform"), {},
                     playing && hasSelection),
      },
  });

  // 4. Scene
  menus.push_back(GameMenuSpec{
      QStringLiteral("scene"),
      tr("Scene"),
      {
          actionItem("scene.add", tr("Add Scene"), {}, canEdit),
          submenuItem("scene.environment", tr("Environment Preset"),
                      {
                          checkItem("scene.env.day", tr("Day"), envPreset == QLatin1String("day"),
                                    canEdit),
                          checkItem("scene.env.sunset", tr("Sunset"),
                                    envPreset == QLatin1String("sunset"), canEdit),
                          checkItem("scene.env.night", tr("Night"),
                                    envPreset == QLatin1String("night"), canEdit),
                          checkItem("scene.env.studio", tr("Studio"),
                                    envPreset == QLatin1String("studio"), canEdit),
                          checkItem("scene.env.overcast", tr("Overcast"),
                                    envPreset == QLatin1String("overcast"), canEdit),
                      },
                      canEdit),
          sep(),
          actionItem("scene.runDiagnostics", tr("Run Script Diagnostics"), {},
                     hasDoc && !diagRunning),
          actionItem("scene.cancelDiagnostics", tr("Cancel Script Diagnostics"), {}, diagRunning),
      },
  });

  // 5. Play
  menus.push_back(GameMenuSpec{
      QStringLiteral("play"),
      tr("Play"),
      {
          actionItem("play.toggle", playing && !paused ? tr("Pause") : tr("Play"),
                     QStringLiteral("F5"), hasDoc, true),
          actionItem("play.step", tr("Step One Tick"), QStringLiteral("F10"), playing && paused,
                     true),
          actionItem("play.stop", tr("Stop"), QStringLiteral("Shift+F5"), playing, true),
          actionItem("play.restart", tr("Restart from Tick 0"), QStringLiteral("Ctrl+Shift+R"),
                     playing, true),
          sep(),
          actionItem("play.external", tr("Play in External Window"), QStringLiteral("Ctrl+Shift+P"),
                     hasDoc && externalPlayer, true),
          sep(),
          actionItem("play.saveState", tr("Save Play State"), {}, playing),
          actionItem("play.loadState", tr("Load Play State"), {}, playing),
      },
  });

  // 6. View
  menus.push_back(GameMenuSpec{
      QStringLiteral("view"),
      tr("View"),
      {
          actionItem("view.frameSelection", tr("Frame Selection"), QStringLiteral("F"),
                     hasSelection && canEdit),
          sep(),
          submenuItem("view.camera", tr("Camera Preset"),
                      {
                          actionItem("view.front", tr("Front"), QStringLiteral("Num+1"),
                                     !is2D && canEdit),
                          actionItem("view.back", tr("Back"), QStringLiteral("Ctrl+Num+1"),
                                     !is2D && canEdit),
                          actionItem("view.right", tr("Right"), QStringLiteral("Num+3"),
                                     !is2D && canEdit),
                          actionItem("view.left", tr("Left"), QStringLiteral("Ctrl+Num+3"),
                                     !is2D && canEdit),
                          actionItem("view.top", tr("Top"), QStringLiteral("Num+7"),
                                     !is2D && canEdit),
                          actionItem("view.bottom", tr("Bottom"), QStringLiteral("Ctrl+Num+7"),
                                     !is2D && canEdit),
                      },
                      !is2D && canEdit),
          checkItem("view.toggleOrtho", tr("Orthographic Projection"), ortho, !is2D && canEdit,
                    QStringLiteral("Num+5")),
          sep(),
          submenuItem("view.overlays", tr("Overlays"),
                      {
                          checkItem("view.overlay.grid", tr("Grid"), (overlays & 1) != 0, hasDoc),
                          checkItem("view.overlay.colliders", tr("Colliders"), (overlays & 2) != 0,
                                    hasDoc),
                          checkItem("view.overlay.lights", tr("Lights"), (overlays & 4) != 0,
                                    hasDoc),
                          checkItem("view.overlay.cameras", tr("Cameras"), (overlays & 8) != 0,
                                    hasDoc),
                          checkItem("view.overlay.selection", tr("Selection"), (overlays & 16) != 0,
                                    hasDoc),
                          checkItem("view.overlay.gizmo", tr("Gizmo"), (overlays & 32) != 0,
                                    hasDoc),
                          sep(),
                          actionItem("view.overlay.allOn", tr("Show All Overlays"), {}, hasDoc),
                          actionItem("view.overlay.allOff", tr("Hide All Overlays"), {}, hasDoc),
                      },
                      hasDoc),
          sep(),
          submenuItem("view.theme", tr("Theme"),
                      {
                          checkItem("view.theme.system", tr("System"),
                                    theme == QLatin1String("system")),
                          checkItem("view.theme.dark", tr("Dark"), theme == QLatin1String("dark")),
                          checkItem("view.theme.light", tr("Light"),
                                    theme == QLatin1String("light")),
                      }),
          sep(),
          actionItem("dock.maximize", tr("Maximize Active Panel"), QStringLiteral("Shift+Space"),
                     true, false),
          actionItem("view.fullScreen", tr("Toggle Full Screen")),
      },
  });

  // 7. Window (Panels & Layout)
  std::vector<GameMenuItemSpec> workspaceItems;
  const QStringList workspaces = workspaceNames();
  const QString activeWs = activeWorkspaceName();
  for (int i = 0; i < workspaces.size(); ++i) {
    GameMenuItemSpec ws;
    ws.id = QStringLiteral("window.workspace.%1").arg(i);
    ws.label = workspaces[i];
    ws.checkable = true;
    ws.checked = (workspaces[i] == activeWs);
    workspaceItems.push_back(std::move(ws));
  }
  if (!workspaceItems.empty()) {
    workspaceItems.push_back(sep());
  }
  workspaceItems.push_back(actionItem("window.resetLayout", tr("Reset to Saved Layout")));

  menus.push_back(GameMenuSpec{
      QStringLiteral("window"),
      tr("Window"),
      {
          checkItem("panel.hierarchy", tr("Hierarchy"), isPanelShown(QStringLiteral("hierarchy"))),
          checkItem("panel.inspector", tr("Inspector"), isPanelShown(QStringLiteral("inspector"))),
          checkItem("panel.files", tr("Files"), isPanelShown(QStringLiteral("files"))),
          checkItem("panel.library", tr("Library"), isPanelShown(QStringLiteral("library"))),
          checkItem("panel.assets", tr("Assets"), isPanelShown(QStringLiteral("assets"))),
          checkItem("panel.scripts", tr("Scripts"), isPanelShown(QStringLiteral("scripts"))),
          checkItem("panel.console", tr("Console"), isPanelShown(QStringLiteral("console"))),
          checkItem("panel.profiler", tr("Profiler"), isPanelShown(QStringLiteral("profiler"))),
          checkItem("panel.animationGraph", tr("Animation Graph"),
                    isPanelShown(QStringLiteral("animation-graph")), !is2D),
          checkItem("panel.assistant", tr("Assistant"), isPanelShown(QStringLiteral("assistant"))),
          sep(),
          submenuItem("window.layout", tr("Workspace Layout"), std::move(workspaceItems)),
          sep(),
          actionItem("window.minimize", tr("Minimize"), QStringLiteral("Ctrl+M"), true, true),
      },
  });

  // 8. Help
  menus.push_back(GameMenuSpec{
      QStringLiteral("help"),
      tr("Help"),
      {
          actionItem("editor.commandPalette", tr("Command Palette…")),
          actionItem("editor.shortcuts", tr("Keyboard Shortcuts…")),
          sep(),
          actionItem("help.docs", tr("NodeTool Documentation")),
          actionItem("help.about", tr("About NodeTool Game Editor"), {}, true, false, 2),
      },
  });

  return menus;
}

QString GameAppMenu::menuEntriesJson(const QString &menuId) const {
  const auto menus = buildMenus();
  for (const auto &menu : menus) {
    if (menu.id == menuId) {
      return QString::fromUtf8(
          QJsonDocument(serializeItems(menu.items)).toJson(QJsonDocument::Compact));
    }
  }
  return QStringLiteral("[]");
}

bool GameAppMenu::trigger(const QString &actionId) {
  if (!controller_) {
    return false;
  }

  // File actions
  if (actionId == QLatin1String("file.new3d")) {
    controller_->newDocument(false);
    return true;
  }
  if (actionId == QLatin1String("file.new2d")) {
    controller_->newDocument(true);
    return true;
  }
  if (actionId == QLatin1String("file.save")) {
    if (controller_->shellRoot()) {
      QMetaObject::invokeMethod(controller_->shellRoot(), "saveWithFeedback", Qt::DirectConnection);
      return true;
    }
    return controller_->save();
  }
  if (actionId == QLatin1String("file.discardDraft")) {
    return controller_->discardDraft();
  }
  if (actionId == QLatin1String("file.refreshProjects")) {
    controller_->workspace()->refreshProjects();
    return true;
  }
  if (actionId == QLatin1String("file.open") || actionId == QLatin1String("file.saveAs") ||
      actionId == QLatin1String("file.openFolder") || actionId == QLatin1String("file.close") ||
      actionId == QLatin1String("file.quit") || actionId == QLatin1String("view.fullScreen") ||
      actionId == QLatin1String("window.minimize") || actionId == QLatin1String("help.about")) {
    emit shellActionRequested(actionId);
    return true;
  }

  // Edit actions
  if (actionId == QLatin1String("edit.deselect")) {
    controller_->clearSelection();
    return true;
  }

  // Entity creation presets
  if (actionId.startsWith(QLatin1String("entity.add."))) {
    const QString preset = actionId.mid(QStringLiteral("entity.add.").size());
    return !controller_->addEntityPreset(preset).isEmpty();
  }
  if (actionId == QLatin1String("entity.applyPlayTransform")) {
    return controller_->applySimulation();
  }

  // Scene actions
  if (actionId == QLatin1String("scene.add")) {
    return !controller_->addScene().isEmpty();
  }
  if (actionId.startsWith(QLatin1String("scene.env."))) {
    const QString preset = actionId.mid(QStringLiteral("scene.env.").size());
    return controller_->applyEnvironmentPreset(preset);
  }
  if (actionId == QLatin1String("scene.runDiagnostics")) {
    return controller_->runScriptDiagnostic();
  }
  if (actionId == QLatin1String("scene.cancelDiagnostics")) {
    controller_->cancelScriptDiagnostic();
    return true;
  }

  // Overlay toggles
  if (actionId == QLatin1String("view.overlay.grid")) {
    controller_->setOverlaysMask(controller_->overlaysMask() ^ 1);
    return true;
  }
  if (actionId == QLatin1String("view.overlay.colliders")) {
    controller_->setOverlaysMask(controller_->overlaysMask() ^ 2);
    return true;
  }
  if (actionId == QLatin1String("view.overlay.lights")) {
    controller_->setOverlaysMask(controller_->overlaysMask() ^ 4);
    return true;
  }
  if (actionId == QLatin1String("view.overlay.cameras")) {
    controller_->setOverlaysMask(controller_->overlaysMask() ^ 8);
    return true;
  }
  if (actionId == QLatin1String("view.overlay.selection")) {
    controller_->setOverlaysMask(controller_->overlaysMask() ^ 16);
    return true;
  }
  if (actionId == QLatin1String("view.overlay.gizmo")) {
    controller_->setOverlaysMask(controller_->overlaysMask() ^ 32);
    return true;
  }
  if (actionId == QLatin1String("view.overlay.allOn")) {
    controller_->setOverlaysMask(63);
    return true;
  }
  if (actionId == QLatin1String("view.overlay.allOff")) {
    controller_->setOverlaysMask(0);
    return true;
  }

  // Theme selection
  if (actionId.startsWith(QLatin1String("view.theme."))) {
    const QString mode = actionId.mid(QStringLiteral("view.theme.").size());
    if (controller_->shellRoot()) {
      bool ok = false;
      QMetaObject::invokeMethod(controller_->shellRoot(), "setThemeMode", Qt::DirectConnection,
                                Q_RETURN_ARG(bool, ok), Q_ARG(QString, mode));
      if (ok) {
        notifyStateChanged();
      }
      return ok;
    }
    return false;
  }

  // Workspace layout switching
  if (actionId.startsWith(QLatin1String("window.workspace."))) {
    bool ok = false;
    const int index = actionId.mid(QStringLiteral("window.workspace.").size()).toInt(&ok);
    if (ok && controller_->dockStore()) {
      QMetaObject::invokeMethod(controller_->dockStore(), "switchWorkspace", Qt::DirectConnection,
                                Q_ARG(int, index));
      notifyStateChanged();
      return true;
    }
    return false;
  }
  if (actionId == QLatin1String("window.resetLayout")) {
    if (controller_->dockStore()) {
      QMetaObject::invokeMethod(controller_->dockStore(), "resetWorkspace", Qt::DirectConnection);
      notifyStateChanged();
      return true;
    }
    return false;
  }

  // Help documentation
  if (actionId == QLatin1String("help.docs")) {
    return QDesktopServices::openUrl(QUrl(QStringLiteral("https://nodetool.ai")));
  }

  // All remaining registered shell/editor/play/tool/view/panel commands route through EditorContent.executeCommand
  if (controller_->shellRoot()) {
    if (QMetaObject::invokeMethod(controller_->shellRoot(), "executeCommand", Qt::DirectConnection,
                                  Q_ARG(QString, actionId))) {
      return true;
    }
  }

  // Direct headless fallback when no shellRoot is attached (unit tests).
  if (actionId == QLatin1String("editor.undo")) {
    return controller_->undo();
  }
  if (actionId == QLatin1String("editor.redo")) {
    return controller_->redo();
  }
  if (actionId == QLatin1String("edit.copy")) {
    return controller_->copySelection();
  }
  if (actionId == QLatin1String("edit.paste")) {
    return controller_->pasteSelection();
  }
  if (actionId == QLatin1String("edit.duplicate")) {
    return controller_->duplicateSelection();
  }
  if (actionId == QLatin1String("edit.delete")) {
    return controller_->deleteSelection();
  }
  if (actionId == QLatin1String("edit.selectAll")) {
    controller_->selectAll();
    return true;
  }
  if (actionId == QLatin1String("play.toggle")) {
    return controller_->togglePlayPause();
  }
  if (actionId == QLatin1String("play.step")) {
    return controller_->step();
  }
  if (actionId == QLatin1String("play.stop")) {
    controller_->stop();
    return true;
  }
  if (actionId == QLatin1String("play.restart")) {
    return controller_->restartPlay();
  }
  if (actionId == QLatin1String("play.saveState")) {
    return controller_->savePlayState();
  }
  if (actionId == QLatin1String("play.loadState")) {
    return controller_->loadPlayState();
  }
  if (actionId == QLatin1String("tool.move")) {
    controller_->setTransformTool(QStringLiteral("translate"));
    return true;
  }
  if (actionId == QLatin1String("tool.rotate")) {
    controller_->setTransformTool(QStringLiteral("rotate"));
    return true;
  }
  if (actionId == QLatin1String("tool.scale")) {
    controller_->setTransformTool(QStringLiteral("scale"));
    return true;
  }
  if (actionId == QLatin1String("tool.toggleSpace")) {
    controller_->setCoordinateSpace(controller_->coordinateSpace() == QLatin1String("world")
                                        ? QStringLiteral("local")
                                        : QStringLiteral("world"));
    return true;
  }
  if (actionId == QLatin1String("tool.toggleSnap")) {
    controller_->setSnapEnabled(!controller_->snapEnabled());
    return true;
  }
  if (actionId == QLatin1String("tool.alignGround")) {
    controller_->alignSelectionToGround();
    return true;
  }
  if (actionId == QLatin1String("view.frameSelection")) {
    controller_->frameSelection();
    return true;
  }
  if (actionId == QLatin1String("view.front") || actionId == QLatin1String("view.back") ||
      actionId == QLatin1String("view.right") || actionId == QLatin1String("view.left") ||
      actionId == QLatin1String("view.top") || actionId == QLatin1String("view.bottom")) {
    controller_->setCameraPreset(actionId.mid(QStringLiteral("view.").size()));
    return true;
  }
  if (actionId == QLatin1String("view.toggleOrtho")) {
    controller_->setOrthographic(!controller_->orthographic());
    return true;
  }
  return false;
}

void GameAppMenu::notifyStateChanged() {
  ++revision_;
  emit menuChanged();
  refreshPlatformMenuItems();
}

void GameAppMenu::attachToItem(QQuickItem *anchorItem) {
  if (anchorItem_ == anchorItem) {
    return;
  }
  if (anchorItem_) {
    disconnect(anchorItem_, nullptr, this, nullptr);
  }
  anchorItem_ = anchorItem;
  if (anchorItem_) {
    connect(anchorItem_, &QQuickItem::windowChanged, this, &GameAppMenu::rebuildPlatformMenuBar);
  }
  rebuildPlatformMenuBar();
}

void GameAppMenu::rebuildPlatformMenuBar() {
  platformEntries_.clear();
  if (auto *bar = qobject_cast<QPlatformMenuBar *>(platformBar_.data())) {
    bar->handleReparent(nullptr);
    delete bar; // NOLINT(cppcoreguidelines-owning-memory): QPlatformMenuBar owned via QPointer
  }
  attachedWindow_ = anchorItem_ ? anchorItem_->window() : nullptr;

  bool active = false;
#if defined(Q_OS_MACOS)
  // Install the native OS global menu bar on macOS; other platforms show the in-window GameMenuBar.
  if (attachedWindow_) {
    if (auto *theme = QGuiApplicationPrivate::platformTheme()) {
      if (auto *bar = theme->createPlatformMenuBar()) {
        bar->setParent(this);
        platformBar_ = bar;
        for (const auto &menuSpec : buildMenus()) {
          if (auto *menu = theme->createPlatformMenu()) {
            menu->setParent(bar);
            menu->setText(menuSpec.title);
            menu->setEnabled(true);
            menu->setVisible(true);
            populatePlatformMenu(menu, menuSpec.items);
            bar->insertMenu(menu, nullptr);
          }
        }
        bar->handleReparent(attachedWindow_);
        active = true;
      }
    }
  }
#endif
  if (nativeMenuBarActive_ != active) {
    nativeMenuBarActive_ = active;
    emit nativeMenuBarActiveChanged();
  }
}

void GameAppMenu::populatePlatformMenu(QPlatformMenu *menu,
                                       const std::vector<GameMenuItemSpec> &items) {
  connect(menu, &QPlatformMenu::aboutToShow, this, &GameAppMenu::refreshPlatformMenuItems);
  auto *theme = QGuiApplicationPrivate::platformTheme();
  if (!theme) {
    return;
  }
  for (const auto &spec : items) {
    auto *item = theme->createPlatformMenuItem();
    if (!item) {
      continue;
    }
    item->setParent(menu);
    if (spec.separator) {
      item->setIsSeparator(true);
      item->setVisible(true);
      menu->insertMenuItem(item, nullptr);
      continue;
    }
    applyItemState(item, spec);
    if (!spec.submenu.empty()) {
      if (auto *submenu = theme->createPlatformMenu()) {
        submenu->setParent(menu);
        submenu->setText(spec.label);
        submenu->setEnabled(spec.enabled);
        submenu->setVisible(true);
        populatePlatformMenu(submenu, spec.submenu);
        item->setMenu(submenu);
      }
    } else {
      connect(item, &QPlatformMenuItem::activated, this,
              [this, id = spec.id] { trigger(id); });
      platformEntries_.push_back(PlatformEntry{item, menu, spec.id});
    }
    menu->insertMenuItem(item, nullptr);
  }
}

void GameAppMenu::applyItemState(QPlatformMenuItem *item, const GameMenuItemSpec &spec) {
  item->setText(spec.label);
  item->setEnabled(spec.enabled);
  item->setVisible(true);
  item->setCheckable(spec.checkable);
  item->setChecked(spec.checkable && spec.checked);
  item->setRole(toPlatformRole(spec.role));
  if (spec.nativeShortcut && !spec.shortcut.isEmpty()) {
    item->setShortcut(QKeySequence::fromString(spec.shortcut, QKeySequence::PortableText));
  }
}

void GameAppMenu::refreshPlatformMenuItems() {
  if (platformEntries_.empty()) {
    return;
  }
  const auto menus = buildMenus();
  for (const auto &entry : platformEntries_) {
    auto *item = qobject_cast<QPlatformMenuItem *>(entry.item.data());
    if (!item || !entry.menu) {
      continue;
    }
    if (const auto *spec = findInMenus(menus, entry.id)) {
      item->setText(spec->label);
      item->setEnabled(spec->enabled);
      item->setCheckable(spec->checkable);
      item->setChecked(spec->checkable && spec->checked);
      entry.menu->syncMenuItem(item);
    }
  }
}

} // namespace nodetool::game
