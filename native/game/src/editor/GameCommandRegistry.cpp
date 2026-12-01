#include "GameCommandRegistry.h"
#include <QKeySequence>
#include <QList>
#include <QSettings>
#include <unordered_set>

namespace nodetool::game {
namespace {

constexpr auto kSettingsGroup = "nodetool.game-shortcuts.v1";

QString normalizeSequence(const QString &raw) {
  const QString trimmed = raw.trimmed();
  if (trimmed.isEmpty()) {
    return {};
  }
  const QKeySequence seq = QKeySequence::fromString(trimmed, QKeySequence::PortableText);
  if (seq.isEmpty()) {
    return trimmed;
  }
  return seq.toString(QKeySequence::PortableText);
}

QString nativeDisplaySequence(const QString &portable) {
  if (portable.isEmpty()) {
    return {};
  }
  const QKeySequence seq = QKeySequence::fromString(portable, QKeySequence::PortableText);
  if (seq.isEmpty()) {
    return portable;
  }
  return seq.toString(QKeySequence::NativeText);
}

} // namespace

GameCommandRegistry::GameCommandRegistry(QObject *parent) : QAbstractListModel(parent) {
  registerDefaultCommands();
  loadOverrides();
  rebuildVisibleRows();
}

int GameCommandRegistry::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant GameCommandRegistry::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case LabelRole:
    return row.label;
  case CommandIdRole:
    return row.commandId;
  case CategoryRole:
    return row.category;
  case ScopeRole:
    return row.scope;
  case ShortcutRole:
    return row.shortcut;
  case ShortcutDisplayRole:
    return row.shortcutDisplay;
  case DefaultShortcutRole:
    return row.defaultShortcut;
  case IsCustomizedRole:
    return row.isCustomized;
  case WhilePlayingRole:
    return row.whilePlaying;
  case Supports2DRole:
    return row.supports2D;
  case Supports3DRole:
    return row.supports3D;
  case NoRepeatRole:
    return row.noRepeat;
  case EnabledRole:
    return row.enabled;
  default:
    return {};
  }
}

QHash<int, QByteArray> GameCommandRegistry::roleNames() const {
  return {
      {CommandIdRole, QByteArrayLiteral("commandId")},
      {LabelRole, QByteArrayLiteral("label")},
      {CategoryRole, QByteArrayLiteral("category")},
      {ScopeRole, QByteArrayLiteral("scope")},
      {ShortcutRole, QByteArrayLiteral("shortcut")},
      {ShortcutDisplayRole, QByteArrayLiteral("shortcutDisplay")},
      {DefaultShortcutRole, QByteArrayLiteral("defaultShortcut")},
      {IsCustomizedRole, QByteArrayLiteral("isCustomized")},
      {WhilePlayingRole, QByteArrayLiteral("whilePlaying")},
      {Supports2DRole, QByteArrayLiteral("supports2D")},
      {Supports3DRole, QByteArrayLiteral("supports3D")},
      {NoRepeatRole, QByteArrayLiteral("noRepeat")},
      {EnabledRole, QByteArrayLiteral("enabled")},
  };
}

void GameCommandRegistry::setFilterText(const QString &text) {
  if (filterText_ == text) {
    return;
  }
  filterText_ = text;
  emit filterTextChanged();
  rebuildVisibleRows();
}

void GameCommandRegistry::setIs2D(bool is2D) {
  if (is2D_ == is2D) {
    return;
  }
  is2D_ = is2D;
  emit is2DChanged();
  rebuildVisibleRows();
}

void GameCommandRegistry::setPlaying(bool playing) {
  if (playing_ == playing) {
    return;
  }
  playing_ = playing;
  emit playingChanged();
  rebuildVisibleRows();
}

QString GameCommandRegistry::shortcutForCommand(const QString &commandId) const {
  const CommandDef *cmd = findCommand(commandId);
  if (cmd == nullptr) {
    return {};
  }
  return effectiveShortcut(*cmd);
}

QString GameCommandRegistry::shortcutConflict(const QString &commandId,
                                              const QString &sequence) const {
  const CommandDef *owner = findCommand(commandId);
  if (owner == nullptr) {
    return {};
  }
  const QString normalized = normalizeSequence(sequence);
  if (normalized.isEmpty()) {
    return {};
  }
  for (const auto &other : commands_) {
    if (other.commandId == commandId) {
      continue;
    }
    const bool sharesDimension =
        (owner->supports2D && other.supports2D) || (owner->supports3D && other.supports3D);
    if (!sharesDimension) {
      continue;
    }
    if (effectiveShortcut(other) == normalized) {
      return other.commandId;
    }
  }
  return {};
}

bool GameCommandRegistry::setShortcut(const QString &commandId, const QString &sequence) {
  const CommandDef *cmd = findCommand(commandId);
  if (cmd == nullptr) {
    return false;
  }
  const QString normalized = normalizeSequence(sequence);
  if (normalized == cmd->defaultShortcut) {
    overrides_.erase(commandId);
    removeSavedOverride(commandId);
  } else {
    overrides_[commandId] = normalized;
    saveOverride(commandId, normalized);
  }
  rebuildVisibleRows();
  emit shortcutsChanged();
  return true;
}

void GameCommandRegistry::resetShortcut(const QString &commandId) {
  if (!overrides_.contains(commandId)) {
    return;
  }
  overrides_.erase(commandId);
  removeSavedOverride(commandId);
  rebuildVisibleRows();
  emit shortcutsChanged();
}

void GameCommandRegistry::resetAllShortcuts() {
  if (overrides_.empty()) {
    return;
  }
  overrides_.clear();
  QSettings settings;
  settings.beginGroup(QLatin1String(kSettingsGroup));
  settings.remove(QString{});
  settings.endGroup();
  rebuildVisibleRows();
  emit shortcutsChanged();
}

QString GameCommandRegistry::matchShortcut(const QString &sequence, bool is2D, bool playing) const {
  const QString normalized = normalizeSequence(sequence);
  if (normalized.isEmpty()) {
    return {};
  }
  for (const auto &cmd : commands_) {
    const bool dimOk = is2D ? cmd.supports2D : cmd.supports3D;
    if (!dimOk) {
      continue;
    }
    if (playing && !cmd.whilePlaying) {
      continue;
    }
    if (effectiveShortcut(cmd) == normalized) {
      return cmd.commandId;
    }
  }
  return {};
}

QString GameCommandRegistry::formatSequence(const QString &sequence) const {
  return nativeDisplaySequence(normalizeSequence(sequence));
}

void GameCommandRegistry::registerDefaultCommands() {
  auto add = [&](const char *id, const char *label, const char *category, const char *scope,
                 const char *defaultShortcut, bool supports2D, bool supports3D, bool whilePlaying,
                 bool noRepeat = false) {
    CommandDef def{
        .commandId = QString::fromLatin1(id),
        .label = QString::fromLatin1(label),
        .category = QString::fromLatin1(category),
        .scope = QString::fromLatin1(scope),
        .defaultShortcut = normalizeSequence(QString::fromLatin1(defaultShortcut)),
        .supports2D = supports2D,
        .supports3D = supports3D,
        .whilePlaying = whilePlaying,
        .noRepeat = noRepeat,
    };
    commandIndex_.emplace(def.commandId, commands_.size());
    commands_.push_back(std::move(def));
  };

  // Shell & Editor
  add("editor.save", "Save game", "Editor", "shell", "Ctrl+S", true, true, true);
  add("editor.undo", "Undo", "Edit", "panel", "Ctrl+Z", true, true, false);
  add("editor.redo", "Redo", "Edit", "panel", "Ctrl+Shift+Z", true, true, false);
  add("editor.commandPalette", "Open command palette", "Editor", "shell", "Ctrl+Shift+K", true,
      true, true);
  add("editor.shortcuts", "Edit keyboard shortcuts", "Editor", "shell", "", true, true, true);

  // Playback
  add("play.toggle", "Play or pause", "Play", "shell", "", true, true, true);
  add("play.step", "Step one tick", "Play", "shell", "", true, true, true);
  add("play.stop", "Stop play session", "Play", "shell", "", true, true, true);
  add("play.restart", "Restart play session", "Play", "shell", "", true, true, true);
  add("play.external", "Play in External Window", "Play", "shell", "Ctrl+Shift+P", true, true,
      true);
  add("play.saveState", "Save play state", "Play", "shell", "", true, true, true);
  add("play.loadState", "Load play state", "Play", "shell", "", true, true, true);

  // Selection & Editing
  add("edit.copy", "Copy selection", "Edit", "viewport", "Ctrl+C", true, true, false);
  add("edit.paste", "Paste", "Edit", "viewport", "Ctrl+V", true, true, false);
  add("edit.duplicate", "Duplicate selection", "Edit", "viewport", "Ctrl+D", true, true, false);
  add("edit.delete", "Delete selection", "Edit", "viewport", "Del", true, true, false);
  add("edit.selectAll", "Select all entities", "Edit", "viewport", "Ctrl+A", true, true, false);

  // Transform Tools (W/E/R enabled in both 2D and 3D for EditorGestureTest compatibility)
  add("tool.move", "Move tool", "Tools", "viewport", "W", true, true, false);
  add("tool.rotate", "Rotate tool", "Tools", "viewport", "E", true, true, false);
  add("tool.scale", "Scale tool", "Tools", "viewport", "R", true, true, false);
  add("tool.toggleSpace", "Toggle local or world space", "Tools", "viewport", "X", false, true,
      false, true);
  add("tool.toggleSnap", "Toggle snapping", "Tools", "viewport", "G", true, true, false, true);
  add("tool.alignGround", "Align selection to ground", "Tools", "viewport", "End", false, true,
      false);

  // Viewport Camera
  add("view.frameSelection", "Frame selection", "View", "viewport", "F", true, true, false);
  add("view.front", "Front view", "View", "viewport", "Num+1", false, true, false);
  add("view.back", "Back view", "View", "viewport", "Ctrl+Num+1", false, true, false);
  add("view.right", "Right view", "View", "viewport", "Num+3", false, true, false);
  add("view.left", "Left view", "View", "viewport", "Ctrl+Num+3", false, true, false);
  add("view.top", "Top view", "View", "viewport", "Num+7", false, true, false);
  add("view.bottom", "Bottom view", "View", "viewport", "Ctrl+Num+7", false, true, false);
  add("view.toggleOrtho", "Toggle orthographic view", "View", "viewport", "Num+5", false, true,
      false, true);

  // Panels & Dock
  add("panel.hierarchy", "Toggle hierarchy panel", "Panels", "shell", "", true, true, false);
  add("panel.inspector", "Toggle inspector panel", "Panels", "shell", "", true, true, false);
  add("panel.assets", "Toggle assets panel", "Panels", "shell", "", true, true, false);
  add("panel.scripts", "Toggle scripts panel", "Panels", "shell", "", true, true, false);
  add("panel.console", "Toggle console panel", "Panels", "shell", "", true, true, true);
  add("panel.profiler", "Toggle profiler panel", "Panels", "shell", "", true, true, true);
  add("panel.animationGraph", "Toggle animation graph panel", "Panels", "shell", "", false, true,
      true);
  add("panel.assistant", "Toggle assistant panel", "Panels", "shell", "", true, true, true);
  add("dock.maximize", "Maximize or restore active panel", "Panels", "shell", "", true, true, true);
}

void GameCommandRegistry::loadOverrides() {
  overrides_.clear();
  QSettings settings;
  settings.beginGroup(QLatin1String(kSettingsGroup));
  const QStringList keys = settings.childKeys();
  for (const auto &key : keys) {
    if (commandIndex_.contains(key)) {
      overrides_[key] = normalizeSequence(settings.value(key).toString());
    }
  }
  settings.endGroup();
}

void GameCommandRegistry::saveOverride(const QString &commandId, const QString &sequence) {
  QSettings settings;
  settings.beginGroup(QLatin1String(kSettingsGroup));
  settings.setValue(commandId, sequence);
  settings.endGroup();
}

void GameCommandRegistry::removeSavedOverride(const QString &commandId) {
  QSettings settings;
  settings.beginGroup(QLatin1String(kSettingsGroup));
  settings.remove(commandId);
  settings.endGroup();
}

QString GameCommandRegistry::effectiveShortcut(const CommandDef &cmd) const {
  if (const auto it = overrides_.find(cmd.commandId); it != overrides_.end()) {
    return it->second;
  }
  return cmd.defaultShortcut;
}

bool GameCommandRegistry::isCommandCustomized(const CommandDef &cmd) const {
  const auto it = overrides_.find(cmd.commandId);
  return it != overrides_.end() && it->second != cmd.defaultShortcut;
}

const GameCommandRegistry::CommandDef *
GameCommandRegistry::findCommand(const QString &commandId) const {
  const auto it = commandIndex_.find(commandId);
  if (it == commandIndex_.end()) {
    return nullptr;
  }
  return &commands_[it->second];
}

void GameCommandRegistry::rebuildVisibleRows() {
  const QString query = filterText_.trimmed();
  const bool filtering = !query.isEmpty();

  std::vector<Row> next;
  next.reserve(commands_.size());
  for (const auto &cmd : commands_) {
    const bool dimOk = is2D_ ? cmd.supports2D : cmd.supports3D;
    if (!dimOk) {
      continue;
    }
    if (playing_ && !cmd.whilePlaying) {
      continue;
    }
    const QString shortcut = effectiveShortcut(cmd);
    const QString display = nativeDisplaySequence(shortcut);
    if (filtering) {
      const bool matches = cmd.label.contains(query, Qt::CaseInsensitive) ||
                           cmd.category.contains(query, Qt::CaseInsensitive) ||
                           cmd.commandId.contains(query, Qt::CaseInsensitive) ||
                           shortcut.contains(query, Qt::CaseInsensitive) ||
                           display.contains(query, Qt::CaseInsensitive);
      if (!matches) {
        continue;
      }
    }
    next.push_back(Row{
        .commandId = cmd.commandId,
        .label = cmd.label,
        .category = cmd.category,
        .scope = cmd.scope,
        .shortcut = shortcut,
        .shortcutDisplay = display,
        .defaultShortcut = cmd.defaultShortcut,
        .isCustomized = isCommandCustomized(cmd),
        .whilePlaying = cmd.whilePlaying,
        .supports2D = cmd.supports2D,
        .supports3D = cmd.supports3D,
        .noRepeat = cmd.noRepeat,
        .enabled = true,
    });
  }

  applyDiff(std::move(next));
}

void GameCommandRegistry::applyDiff(std::vector<Row> next) {
  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.label != target.label) {
      cur.label = target.label;
      changed.push_back(LabelRole);
      changed.push_back(Qt::DisplayRole);
    }
    if (cur.category != target.category) {
      cur.category = target.category;
      changed.push_back(CategoryRole);
    }
    if (cur.scope != target.scope) {
      cur.scope = target.scope;
      changed.push_back(ScopeRole);
    }
    if (cur.shortcut != target.shortcut) {
      cur.shortcut = target.shortcut;
      changed.push_back(ShortcutRole);
    }
    if (cur.shortcutDisplay != target.shortcutDisplay) {
      cur.shortcutDisplay = target.shortcutDisplay;
      changed.push_back(ShortcutDisplayRole);
    }
    if (cur.defaultShortcut != target.defaultShortcut) {
      cur.defaultShortcut = target.defaultShortcut;
      changed.push_back(DefaultShortcutRole);
    }
    if (cur.isCustomized != target.isCustomized) {
      cur.isCustomized = target.isCustomized;
      changed.push_back(IsCustomizedRole);
    }
    if (cur.whilePlaying != target.whilePlaying) {
      cur.whilePlaying = target.whilePlaying;
      changed.push_back(WhilePlayingRole);
    }
    if (cur.supports2D != target.supports2D) {
      cur.supports2D = target.supports2D;
      changed.push_back(Supports2DRole);
    }
    if (cur.supports3D != target.supports3D) {
      cur.supports3D = target.supports3D;
      changed.push_back(Supports3DRole);
    }
    if (cur.noRepeat != target.noRepeat) {
      cur.noRepeat = target.noRepeat;
      changed.push_back(NoRepeatRole);
    }
    if (cur.enabled != target.enabled) {
      cur.enabled = target.enabled;
      changed.push_back(EnabledRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  bool sameKeys = (rows_.size() == next.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].commandId != next[i].commandId) {
        sameKeys = false;
        break;
      }
    }
  }
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      emitIfChanged(static_cast<int>(i), rows_[i], next[i]);
    }
    return;
  }

  std::unordered_set<QString> nextIds;
  nextIds.reserve(next.size());
  for (const auto &row : next) {
    nextIds.insert(row.commandId);
  }
  for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
    if (!nextIds.contains(rows_[static_cast<std::size_t>(i)].commandId)) {
      int start = i;
      while (start > 0 && !nextIds.contains(rows_[static_cast<std::size_t>(start - 1)].commandId)) {
        --start;
      }
      beginRemoveRows(QModelIndex(), start, i);
      rows_.erase(rows_.begin() + start, rows_.begin() + i + 1);
      endRemoveRows();
      i = start;
    }
  }

  for (std::size_t i = 0; i < next.size(); ++i) {
    const int pos = static_cast<int>(i);
    if (i < rows_.size() && rows_[i].commandId == next[i].commandId) {
      emitIfChanged(pos, rows_[i], next[i]);
      continue;
    }
    int existing = -1;
    for (std::size_t j = i + 1; j < rows_.size(); ++j) {
      if (rows_[j].commandId == next[i].commandId) {
        existing = static_cast<int>(j);
        break;
      }
    }
    if (existing >= 0) {
      beginMoveRows(QModelIndex(), existing, existing, QModelIndex(), pos);
      Row moved = std::move(rows_[static_cast<std::size_t>(existing)]);
      rows_.erase(rows_.begin() + existing);
      rows_.insert(rows_.begin() + pos, std::move(moved));
      endMoveRows();
      emitIfChanged(pos, rows_[i], next[i]);
    } else {
      beginInsertRows(QModelIndex(), pos, pos);
      rows_.insert(rows_.begin() + pos, next[i]);
      endInsertRows();
    }
  }

  if (static_cast<int>(rows_.size()) != oldCount) {
    emit countChanged();
  }
}

} // namespace nodetool::game
