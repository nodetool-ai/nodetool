#include "GameCommands.h"
#include <utility>
#include <vector>

namespace nodetool::game {

void registerGameCommands(commands::CommandRegistry &registry) {
  std::vector<commands::CommandSpec> specs;
  auto add = [&](const char *id, const char *label, const char *category, const char *scope,
                 const char *defaultShortcut, QStringList when, QStringList whenNot,
                 bool noRepeat = false) {
    specs.push_back(commands::CommandSpec{
        .commandId = QString::fromLatin1(id),
        .label = QString::fromLatin1(label),
        .category = QString::fromLatin1(category),
        .scope = QString::fromLatin1(scope),
        .defaultShortcut = QString::fromLatin1(defaultShortcut),
        .when = std::move(when),
        .whenNot = std::move(whenNot),
        .keywords = {},
        .noRepeat = noRepeat,
    });
  };

  // `only3D` hides a command in 2D documents. `editing` hides it during play.
  const QStringList only3D{QString::fromLatin1(kGameContext3D)};
  const QStringList editing{QString::fromLatin1(kGameContextPlaying)};

  // Shell & Editor
  add("file.new3d", "New 3D game", "File", "shell", "Ctrl+N", {}, {});
  add("file.new2d", "New 2D game", "File", "shell", "Ctrl+Shift+N", {}, {});
  add("file.open", "Open game document", "File", "shell", "Ctrl+O", {}, {});
  add("editor.save", "Save game", "Editor", "shell", "Ctrl+S", {}, {});
  add("file.saveAs", "Save game as", "File", "shell", "Ctrl+Shift+S", {}, {});
  add("editor.undo", "Undo", "Edit", "panel", "Ctrl+Z", {}, editing);
  add("editor.redo", "Redo", "Edit", "panel", "Ctrl+Shift+Z", {}, editing);
  add("editor.commandPalette", "Open command palette", "Editor", "shell", "Ctrl+Shift+K", {}, {});
  add("editor.shortcuts", "Edit keyboard shortcuts", "Editor", "shell", "Ctrl+/", {}, {});

  // Playback
  add("play.toggle", "Play or pause", "Play", "shell", "", {}, {});
  add("play.step", "Step one tick", "Play", "shell", "", {}, {});
  add("play.stop", "Stop play session", "Play", "shell", "", {}, {});
  add("play.restart", "Restart play session", "Play", "shell", "", {}, {});
  add("play.external", "Play in External Window", "Play", "shell", "Ctrl+Shift+P", {}, {});
  add("play.saveState", "Save play state", "Play", "shell", "", {}, {});
  add("play.loadState", "Load play state", "Play", "shell", "", {}, {});

  // Selection & Editing
  add("edit.copy", "Copy selection", "Edit", "viewport", "Ctrl+C", {}, editing);
  add("edit.paste", "Paste", "Edit", "viewport", "Ctrl+V", {}, editing);
  add("edit.duplicate", "Duplicate selection", "Edit", "viewport", "Ctrl+D", {}, editing);
  add("edit.delete", "Delete selection", "Edit", "viewport", "Del", {}, editing);
  add("edit.selectAll", "Select all entities", "Edit", "viewport", "Ctrl+A", {}, editing);

  // Transform Tools (W/E/R enabled in both 2D and 3D for EditorGestureTest compatibility)
  add("tool.move", "Move tool", "Tools", "viewport", "W", {}, editing);
  add("tool.rotate", "Rotate tool", "Tools", "viewport", "E", {}, editing);
  add("tool.scale", "Scale tool", "Tools", "viewport", "R", {}, editing);
  add("tool.toggleSpace", "Toggle local or world space", "Tools", "viewport", "X", only3D, editing, true);
  add("tool.toggleSnap", "Toggle snapping", "Tools", "viewport", "G", {}, editing, true);
  add("tool.alignGround", "Align selection to ground", "Tools", "viewport", "End", only3D, editing);

  // Viewport Camera
  add("view.frameSelection", "Frame selection", "View", "viewport", "F", {}, editing);
  add("view.front", "Front view", "View", "viewport", "Num+1", only3D, editing);
  add("view.back", "Back view", "View", "viewport", "Ctrl+Num+1", only3D, editing);
  add("view.right", "Right view", "View", "viewport", "Num+3", only3D, editing);
  add("view.left", "Left view", "View", "viewport", "Ctrl+Num+3", only3D, editing);
  add("view.top", "Top view", "View", "viewport", "Num+7", only3D, editing);
  add("view.bottom", "Bottom view", "View", "viewport", "Ctrl+Num+7", only3D, editing);
  add("view.toggleOrtho", "Toggle orthographic view", "View", "viewport", "Num+5", only3D, editing, true);

  // Panels & Dock
  add("panel.hierarchy", "Toggle hierarchy panel", "Panels", "shell", "", {}, editing);
  add("panel.inspector", "Toggle inspector panel", "Panels", "shell", "", {}, editing);
  add("panel.files", "Toggle files panel", "Panels", "shell", "", {}, {});
  add("panel.library", "Toggle library panel", "Panels", "shell", "", {}, {});
  add("panel.assets", "Toggle assets panel", "Panels", "shell", "", {}, editing);
  add("panel.scripts", "Toggle scripts panel", "Panels", "shell", "", {}, editing);
  add("panel.console", "Toggle console panel", "Panels", "shell", "", {}, {});
  add("panel.profiler", "Toggle profiler panel", "Panels", "shell", "", {}, {});
  add("panel.animationGraph", "Toggle animation graph panel", "Panels", "shell", "", only3D, {});
  add("panel.assistant", "Toggle assistant panel", "Panels", "shell", "", {}, {});
  add("dock.maximize", "Maximize or restore active panel", "Panels", "shell", "", {}, {});

  registry.registerCommands(std::move(specs));
}

QStringList gameCommandContexts(bool is2D, bool playing) {
  QStringList contexts;
  if (!is2D) {
    contexts << QString::fromLatin1(kGameContext3D);
  }
  if (playing) {
    contexts << QString::fromLatin1(kGameContextPlaying);
  }
  return contexts;
}

void setGameCommandContexts(commands::CommandRegistry &registry, bool is2D, bool playing) {
  registry.setActiveContexts(gameCommandContexts(is2D, playing));
}

} // namespace nodetool::game
