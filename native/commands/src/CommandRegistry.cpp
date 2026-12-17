#include "CommandRegistry.h"
#include "CommandScore.h"
#include <QKeySequence>
#include <QList>
#include <QSettings>
#include <algorithm>
#include <unordered_set>
#include <utility>

namespace nodetool::commands {
namespace {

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

bool intersects(const QStringList &a, const QStringList &b) {
  return std::ranges::any_of(a, [&](const QString &tag) { return b.contains(tag); });
}

} // namespace

CommandRegistry::CommandRegistry(QObject *parent) : CommandRegistry(QString{}, parent) {}

CommandRegistry::CommandRegistry(QString settingsGroup, QObject *parent)
    : QAbstractListModel(parent), settingsGroup_(std::move(settingsGroup)) {
  loadOverrides();
}

int CommandRegistry::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant CommandRegistry::data(const QModelIndex &index, int role) const {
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
  case WhenRole:
    return row.when;
  case WhenNotRole:
    return row.whenNot;
  case NoRepeatRole:
    return row.noRepeat;
  case EnabledRole:
    return row.enabled;
  default:
    return {};
  }
}

QHash<int, QByteArray> CommandRegistry::roleNames() const {
  return {
      {CommandIdRole, QByteArrayLiteral("commandId")},
      {LabelRole, QByteArrayLiteral("label")},
      {CategoryRole, QByteArrayLiteral("category")},
      {ScopeRole, QByteArrayLiteral("scope")},
      {ShortcutRole, QByteArrayLiteral("shortcut")},
      {ShortcutDisplayRole, QByteArrayLiteral("shortcutDisplay")},
      {DefaultShortcutRole, QByteArrayLiteral("defaultShortcut")},
      {IsCustomizedRole, QByteArrayLiteral("isCustomized")},
      {WhenRole, QByteArrayLiteral("when")},
      {WhenNotRole, QByteArrayLiteral("whenNot")},
      {NoRepeatRole, QByteArrayLiteral("noRepeat")},
      {EnabledRole, QByteArrayLiteral("enabled")},
  };
}

bool CommandRegistry::registerCommand(CommandSpec spec) {
  if (spec.commandId.isEmpty()) {
    return false;
  }
  spec.defaultShortcut = normalizeSequence(spec.defaultShortcut);
  if (const auto it = commandIndex_.find(spec.commandId); it != commandIndex_.end()) {
    commands_[it->second] = std::move(spec);
  } else {
    commandIndex_.emplace(spec.commandId, commands_.size());
    commands_.push_back(std::move(spec));
  }
  rebuildVisibleRows();
  return true;
}

void CommandRegistry::registerCommands(std::vector<CommandSpec> specs) {
  for (auto &spec : specs) {
    if (spec.commandId.isEmpty()) {
      continue;
    }
    spec.defaultShortcut = normalizeSequence(spec.defaultShortcut);
    if (const auto it = commandIndex_.find(spec.commandId); it != commandIndex_.end()) {
      commands_[it->second] = std::move(spec);
    } else {
      commandIndex_.emplace(spec.commandId, commands_.size());
      commands_.push_back(std::move(spec));
    }
  }
  rebuildVisibleRows();
}

bool CommandRegistry::addCommand(const QVariantMap &spec) {
  return registerCommand(CommandSpec{
      .commandId = spec.value(QStringLiteral("commandId")).toString(),
      .label = spec.value(QStringLiteral("label")).toString(),
      .category = spec.value(QStringLiteral("category")).toString(),
      .scope = spec.value(QStringLiteral("scope")).toString(),
      .defaultShortcut = spec.value(QStringLiteral("defaultShortcut")).toString(),
      .when = spec.value(QStringLiteral("when")).toStringList(),
      .whenNot = spec.value(QStringLiteral("whenNot")).toStringList(),
      .keywords = spec.value(QStringLiteral("keywords")).toStringList(),
      .noRepeat = spec.value(QStringLiteral("noRepeat")).toBool(),
  });
}

void CommandRegistry::setFilterText(const QString &text) {
  if (filterText_ == text) {
    return;
  }
  filterText_ = text;
  emit filterTextChanged();
  rebuildVisibleRows();
}

void CommandRegistry::setActiveContexts(const QStringList &contexts) {
  if (activeContexts_ == contexts) {
    return;
  }
  activeContexts_ = contexts;
  emit activeContextsChanged();
  rebuildVisibleRows();
}

void CommandRegistry::setSettingsGroup(const QString &group) {
  if (settingsGroup_ == group) {
    return;
  }
  settingsGroup_ = group;
  loadOverrides();
  emit settingsGroupChanged();
  rebuildVisibleRows();
  emit shortcutsChanged();
}

QString CommandRegistry::commandIdAt(int row) const {
  if (row < 0 || static_cast<std::size_t>(row) >= rows_.size()) {
    return {};
  }
  return rows_[static_cast<std::size_t>(row)].commandId;
}

bool CommandRegistry::hasCommand(const QString &commandId) const {
  return findCommand(commandId) != nullptr;
}

QString CommandRegistry::labelForCommand(const QString &commandId) const {
  const CommandSpec *cmd = findCommand(commandId);
  return cmd == nullptr ? QString{} : cmd->label;
}

QString CommandRegistry::shortcutForCommand(const QString &commandId) const {
  const CommandSpec *cmd = findCommand(commandId);
  if (cmd == nullptr) {
    return {};
  }
  return effectiveShortcut(*cmd);
}

QString CommandRegistry::shortcutConflict(const QString &commandId,
                                          const QString &sequence) const {
  const CommandSpec *owner = findCommand(commandId);
  if (owner == nullptr) {
    return {};
  }
  const QString normalized = normalizeSequence(sequence);
  if (normalized.isEmpty()) {
    return {};
  }
  for (const auto &other : commands_) {
    if (other.commandId == commandId || !canBeActiveTogether(*owner, other)) {
      continue;
    }
    if (effectiveShortcut(other) == normalized) {
      return other.commandId;
    }
  }
  return {};
}

bool CommandRegistry::setShortcut(const QString &commandId, const QString &sequence) {
  const CommandSpec *cmd = findCommand(commandId);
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

void CommandRegistry::resetShortcut(const QString &commandId) {
  if (!overrides_.contains(commandId)) {
    return;
  }
  overrides_.erase(commandId);
  removeSavedOverride(commandId);
  rebuildVisibleRows();
  emit shortcutsChanged();
}

void CommandRegistry::resetAllShortcuts() {
  if (overrides_.empty()) {
    return;
  }
  overrides_.clear();
  if (!settingsGroup_.isEmpty()) {
    QSettings settings;
    settings.beginGroup(settingsGroup_);
    settings.remove(QString{});
    settings.endGroup();
  }
  rebuildVisibleRows();
  emit shortcutsChanged();
}

QString CommandRegistry::matchShortcut(const QString &sequence) const {
  return matchShortcutIn(sequence, activeContexts_);
}

QString CommandRegistry::matchShortcutIn(const QString &sequence,
                                         const QStringList &contexts) const {
  const QString normalized = normalizeSequence(sequence);
  if (normalized.isEmpty()) {
    return {};
  }
  for (const auto &cmd : commands_) {
    if (availableIn(cmd, contexts) && effectiveShortcut(cmd) == normalized) {
      return cmd.commandId;
    }
  }
  return {};
}

QString CommandRegistry::formatSequence(const QString &sequence) const {
  return nativeDisplaySequence(normalizeSequence(sequence));
}

void CommandRegistry::loadOverrides() {
  overrides_.clear();
  if (settingsGroup_.isEmpty()) {
    return;
  }
  // Keys load before the app registers its commands. Unknown ids stay inert.
  QSettings settings;
  settings.beginGroup(settingsGroup_);
  const QStringList keys = settings.childKeys();
  for (const auto &key : keys) {
    overrides_[key] = normalizeSequence(settings.value(key).toString());
  }
  settings.endGroup();
}

void CommandRegistry::saveOverride(const QString &commandId, const QString &sequence) {
  if (settingsGroup_.isEmpty()) {
    return;
  }
  QSettings settings;
  settings.beginGroup(settingsGroup_);
  settings.setValue(commandId, sequence);
  settings.endGroup();
}

void CommandRegistry::removeSavedOverride(const QString &commandId) {
  if (settingsGroup_.isEmpty()) {
    return;
  }
  QSettings settings;
  settings.beginGroup(settingsGroup_);
  settings.remove(commandId);
  settings.endGroup();
}

QString CommandRegistry::effectiveShortcut(const CommandSpec &cmd) const {
  if (const auto it = overrides_.find(cmd.commandId); it != overrides_.end()) {
    return it->second;
  }
  return cmd.defaultShortcut;
}

bool CommandRegistry::isCommandCustomized(const CommandSpec &cmd) const {
  const auto it = overrides_.find(cmd.commandId);
  return it != overrides_.end() && it->second != cmd.defaultShortcut;
}

const CommandSpec *CommandRegistry::findCommand(const QString &commandId) const {
  const auto it = commandIndex_.find(commandId);
  if (it == commandIndex_.end()) {
    return nullptr;
  }
  return &commands_[it->second];
}

bool CommandRegistry::availableIn(const CommandSpec &cmd, const QStringList &contexts) {
  return std::ranges::all_of(cmd.when, [&](const QString &tag) { return contexts.contains(tag); }) &&
         !intersects(cmd.whenNot, contexts);
}

bool CommandRegistry::canBeActiveTogether(const CommandSpec &a, const CommandSpec &b) {
  // Two commands share some context set unless one requires a tag the other excludes.
  return !intersects(a.when, b.whenNot) && !intersects(b.when, a.whenNot);
}

void CommandRegistry::rebuildVisibleRows() {
  const QString query = filterText_.trimmed();
  const bool filtering = !query.isEmpty();

  struct Ranked {
    Row row;
    double score = 1.0;
  };
  std::vector<Ranked> ranked;
  ranked.reserve(commands_.size());
  for (const auto &cmd : commands_) {
    if (!availableIn(cmd, activeContexts_)) {
      continue;
    }
    const QString shortcut = effectiveShortcut(cmd);
    const QString display = nativeDisplaySequence(shortcut);
    double score = 1.0;
    if (filtering) {
      QStringList keywords{cmd.category, cmd.commandId};
      if (!shortcut.isEmpty()) {
        keywords << shortcut << display;
      }
      keywords << cmd.keywords;
      score = commandScore(cmd.label, query, keywords);
      if (score <= 0.0) {
        continue;
      }
    }
    ranked.push_back(Ranked{
        .row =
            Row{
                .commandId = cmd.commandId,
                .label = cmd.label,
                .category = cmd.category,
                .scope = cmd.scope,
                .shortcut = shortcut,
                .shortcutDisplay = display,
                .defaultShortcut = cmd.defaultShortcut,
                .when = cmd.when,
                .whenNot = cmd.whenNot,
                .isCustomized = isCommandCustomized(cmd),
                .noRepeat = cmd.noRepeat,
                .enabled = true,
            },
        .score = score,
    });
  }
  if (filtering) {
    std::ranges::stable_sort(ranked, [](const Ranked &a, const Ranked &b) { return a.score > b.score; });
  }
  std::vector<Row> next;
  next.reserve(ranked.size());
  for (auto &entry : ranked) {
    next.push_back(std::move(entry.row));
  }
  applyDiff(std::move(next));
}

void CommandRegistry::applyDiff(std::vector<Row> next) {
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
    if (cur.when != target.when) {
      cur.when = target.when;
      changed.push_back(WhenRole);
    }
    if (cur.whenNot != target.whenNot) {
      cur.whenNot = target.whenNot;
      changed.push_back(WhenNotRole);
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

} // namespace nodetool::commands
