#include "ConsoleLogModel.h"
#include <QList>
#include <unordered_map>
#include <unordered_set>

namespace nodetool::game {
namespace {

QString normalizeLevel(const QString &level) {
  const QString lower = level.trimmed().toLower();
  if (lower == QStringLiteral("error") || lower == QStringLiteral("err")) {
    return QStringLiteral("error");
  }
  if (lower == QStringLiteral("warning") || lower == QStringLiteral("warn")) {
    return QStringLiteral("warning");
  }
  return QStringLiteral("log");
}

QString normalizeSource(const QString &source) {
  const QString lower = source.trimmed().toLower();
  if (lower == QStringLiteral("validation") || lower == QStringLiteral("runtime") ||
      lower == QStringLiteral("script") || lower == QStringLiteral("diagnostic") ||
      lower == QStringLiteral("editor") || lower == QStringLiteral("build")) {
    return lower;
  }
  return QStringLiteral("editor");
}

QString validationSignature(const QString &level, const QString &message, const QString &sceneId,
                            const QString &entityId) {
  return level + QLatin1Char('\x1f') + sceneId + QLatin1Char('\x1f') + entityId +
         QLatin1Char('\x1f') + message;
}

} // namespace

ConsoleLogModel::ConsoleLogModel(QObject *parent) : QAbstractListModel(parent) {}

int ConsoleLogModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant ConsoleLogModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case MessageRole:
    return row.message;
  case EntryIdRole:
    return row.entryId;
  case LevelRole:
    return row.level;
  case SourceRole:
    return row.source;
  case SceneIdRole:
    return row.sceneId;
  case EntityIdRole:
    return row.entityId;
  case EntityNameRole:
    return row.entityName;
  case FirstTickRole:
    return row.firstTick;
  case LastTickRole:
    return row.lastTick;
  case RepeatCountRole:
    return row.repeatCount;
  case IsValidationRole:
    return row.isValidation;
  default:
    return {};
  }
}

QHash<int, QByteArray> ConsoleLogModel::roleNames() const {
  return {
      {EntryIdRole, QByteArrayLiteral("entryId")},
      {LevelRole, QByteArrayLiteral("level")},
      {SourceRole, QByteArrayLiteral("source")},
      {MessageRole, QByteArrayLiteral("message")},
      {SceneIdRole, QByteArrayLiteral("sceneId")},
      {EntityIdRole, QByteArrayLiteral("entityId")},
      {EntityNameRole, QByteArrayLiteral("entityName")},
      {FirstTickRole, QByteArrayLiteral("firstTick")},
      {LastTickRole, QByteArrayLiteral("lastTick")},
      {RepeatCountRole, QByteArrayLiteral("repeatCount")},
      {IsValidationRole, QByteArrayLiteral("isValidation")},
  };
}

void ConsoleLogModel::setSearchText(const QString &text) {
  if (searchText_ == text) {
    return;
  }
  searchText_ = text;
  emit searchTextChanged();
  rebuildVisibleRows();
}

void ConsoleLogModel::setShowErrors(bool show) {
  if (showErrors_ == show) {
    return;
  }
  showErrors_ = show;
  emit showErrorsChanged();
  rebuildVisibleRows();
}

void ConsoleLogModel::setShowWarnings(bool show) {
  if (showWarnings_ == show) {
    return;
  }
  showWarnings_ = show;
  emit showWarningsChanged();
  rebuildVisibleRows();
}

void ConsoleLogModel::setShowLogs(bool show) {
  if (showLogs_ == show) {
    return;
  }
  showLogs_ = show;
  emit showLogsChanged();
  rebuildVisibleRows();
}

void ConsoleLogModel::setValidationDiagnostics(
    const std::vector<ValidationDiagnostic> &diagnostics) {
  std::unordered_map<QString, int> existingIds;
  existingIds.reserve(validationEntries_.size());
  for (const auto &entry : validationEntries_) {
    existingIds.emplace(
        validationSignature(entry.level, entry.message, entry.sceneId, entry.entityId),
        entry.entryId);
  }

  std::vector<Row> nextValidation;
  nextValidation.reserve(diagnostics.size());
  std::unordered_map<QString, int> dupCounter;
  for (const auto &diag : diagnostics) {
    const QString normLevel = normalizeLevel(diag.level);
    const QString sig = validationSignature(normLevel, diag.message, diag.sceneId, diag.entityId);
    const int occurrence = dupCounter[sig]++;
    int entryId = 0;
    if (occurrence == 0) {
      if (const auto it = existingIds.find(sig); it != existingIds.end()) {
        entryId = it->second;
      }
    }
    if (entryId == 0) {
      entryId = nextEntryId_++;
    }
    nextValidation.push_back(Row{
        .rowKey = QStringLiteral("val:") + QString::number(entryId),
        .entryId = entryId,
        .level = normLevel,
        .source = QStringLiteral("validation"),
        .message = diag.message,
        .sceneId = diag.sceneId,
        .entityId = diag.entityId,
        .entityName = diag.entityName,
        .firstTick = -1,
        .lastTick = -1,
        .repeatCount = 1,
        .isValidation = true,
    });
  }

  validationEntries_ = std::move(nextValidation);
  recomputeCounts();
  rebuildVisibleRows();
}

void ConsoleLogModel::clearValidationDiagnostics() {
  if (validationEntries_.empty()) {
    return;
  }
  validationEntries_.clear();
  recomputeCounts();
  rebuildVisibleRows();
}

void ConsoleLogModel::appendEntry(const QString &level, const QString &source,
                                  const QString &message, const QString &sceneId,
                                  const QString &entityId, const QString &entityName, qint64 tick) {
  const QString normLevel = normalizeLevel(level);
  const QString normSource = normalizeSource(source);

  // Consecutive collapse rule: identical (level, source, message, sceneId, entityId) merges into
  // the newest stored entry in place.
  if (!storedEntries_.empty()) {
    auto &last = storedEntries_.back();
    if (last.level == normLevel && last.source == normSource && last.message == message &&
        last.sceneId == sceneId && last.entityId == entityId) {
      last.repeatCount += 1;
      if (tick >= 0) {
        last.lastTick = tick;
      }
      if (last.entityName.isEmpty() && !entityName.isEmpty()) {
        last.entityName = entityName;
      }
      recomputeCounts();

      // Fast path: update newest visible row in place without rebuilding.
      if (!rows_.empty() && rows_.back().rowKey == last.rowKey) {
        auto &vis = rows_.back();
        QList<int> changed;
        if (vis.repeatCount != last.repeatCount) {
          vis.repeatCount = last.repeatCount;
          changed.push_back(RepeatCountRole);
        }
        if (vis.lastTick != last.lastTick) {
          vis.lastTick = last.lastTick;
          changed.push_back(LastTickRole);
        }
        if (vis.entityName != last.entityName) {
          vis.entityName = last.entityName;
          changed.push_back(EntityNameRole);
        }
        if (!changed.isEmpty()) {
          const QModelIndex idx = index(static_cast<int>(rows_.size()) - 1, 0);
          emit dataChanged(idx, idx, changed);
        }
      } else {
        rebuildVisibleRows();
      }
      return;
    }
  }

  const int entryId = nextEntryId_++;
  Row nextRow{
      .rowKey = QStringLiteral("log:") + QString::number(entryId),
      .entryId = entryId,
      .level = normLevel,
      .source = normSource,
      .message = message,
      .sceneId = sceneId,
      .entityId = entityId,
      .entityName = entityName,
      .firstTick = tick,
      .lastTick = tick,
      .repeatCount = 1,
      .isValidation = false,
  };

  bool evicted = false;
  QString evictedKey;
  if (storedEntries_.size() >= kMaxStoredGroups) {
    evicted = true;
    evictedKey = storedEntries_.front().rowKey;
    storedEntries_.pop_front();
  }
  storedEntries_.push_back(nextRow);
  recomputeCounts();

  const int oldCount = static_cast<int>(rows_.size());
  if (evicted) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].rowKey == evictedKey) {
        const int pos = static_cast<int>(i);
        beginRemoveRows(QModelIndex(), pos, pos);
        rows_.erase(rows_.begin() + pos);
        endRemoveRows();
        break;
      }
    }
  }

  if (matchesFilter(nextRow)) {
    const int pos = static_cast<int>(rows_.size());
    beginInsertRows(QModelIndex(), pos, pos);
    rows_.push_back(std::move(nextRow));
    endInsertRows();
  }

  if (static_cast<int>(rows_.size()) != oldCount) {
    emit countChanged();
  }
}

void ConsoleLogModel::clearStored() {
  if (storedEntries_.empty()) {
    return;
  }
  storedEntries_.clear();
  recomputeCounts();
  rebuildVisibleRows();
}

void ConsoleLogModel::clearAll() {
  if (storedEntries_.empty() && validationEntries_.empty()) {
    return;
  }
  storedEntries_.clear();
  validationEntries_.clear();
  recomputeCounts();
  rebuildVisibleRows();
}

bool ConsoleLogModel::matchesFilter(const Row &row) const {
  if (row.level == QStringLiteral("error") && !showErrors_) {
    return false;
  }
  if (row.level == QStringLiteral("warning") && !showWarnings_) {
    return false;
  }
  if (row.level == QStringLiteral("log") && !showLogs_) {
    return false;
  }
  const QString query = searchText_.trimmed();
  if (query.isEmpty()) {
    return true;
  }
  return row.message.contains(query, Qt::CaseInsensitive) ||
         row.entityId.contains(query, Qt::CaseInsensitive) ||
         row.entityName.contains(query, Qt::CaseInsensitive) ||
         row.sceneId.contains(query, Qt::CaseInsensitive) ||
         row.source.contains(query, Qt::CaseInsensitive);
}

void ConsoleLogModel::recomputeCounts() {
  int errors = 0;
  int warnings = 0;
  int logs = 0;
  auto accumulate = [&](const Row &row) {
    if (row.level == QStringLiteral("error")) {
      errors += row.repeatCount;
    } else if (row.level == QStringLiteral("warning")) {
      warnings += row.repeatCount;
    } else {
      logs += row.repeatCount;
    }
  };
  for (const auto &row : validationEntries_) {
    accumulate(row);
  }
  for (const auto &row : storedEntries_) {
    accumulate(row);
  }
  if (errors != errorCount_ || warnings != warningCount_ || logs != logCount_) {
    errorCount_ = errors;
    warningCount_ = warnings;
    logCount_ = logs;
    emit countsChanged();
  }
}

void ConsoleLogModel::rebuildVisibleRows() {
  std::vector<Row> next;
  next.reserve(validationEntries_.size() + storedEntries_.size());
  for (const auto &row : validationEntries_) {
    if (matchesFilter(row)) {
      next.push_back(row);
    }
  }
  for (const auto &row : storedEntries_) {
    if (matchesFilter(row)) {
      next.push_back(row);
    }
  }
  applyDiff(std::move(next));
}

void ConsoleLogModel::applyDiff(std::vector<Row> next) {
  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.entryId != target.entryId) {
      cur.entryId = target.entryId;
      changed.push_back(EntryIdRole);
    }
    if (cur.level != target.level) {
      cur.level = target.level;
      changed.push_back(LevelRole);
    }
    if (cur.source != target.source) {
      cur.source = target.source;
      changed.push_back(SourceRole);
    }
    if (cur.message != target.message) {
      cur.message = target.message;
      changed.push_back(MessageRole);
      changed.push_back(Qt::DisplayRole);
    }
    if (cur.sceneId != target.sceneId) {
      cur.sceneId = target.sceneId;
      changed.push_back(SceneIdRole);
    }
    if (cur.entityId != target.entityId) {
      cur.entityId = target.entityId;
      changed.push_back(EntityIdRole);
    }
    if (cur.entityName != target.entityName) {
      cur.entityName = target.entityName;
      changed.push_back(EntityNameRole);
    }
    if (cur.firstTick != target.firstTick) {
      cur.firstTick = target.firstTick;
      changed.push_back(FirstTickRole);
    }
    if (cur.lastTick != target.lastTick) {
      cur.lastTick = target.lastTick;
      changed.push_back(LastTickRole);
    }
    if (cur.repeatCount != target.repeatCount) {
      cur.repeatCount = target.repeatCount;
      changed.push_back(RepeatCountRole);
    }
    if (cur.isValidation != target.isValidation) {
      cur.isValidation = target.isValidation;
      changed.push_back(IsValidationRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  bool sameKeys = (rows_.size() == next.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].rowKey != next[i].rowKey) {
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

  std::unordered_set<QString> nextKeys;
  nextKeys.reserve(next.size());
  for (const auto &row : next) {
    nextKeys.insert(row.rowKey);
  }
  for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
    if (!nextKeys.contains(rows_[static_cast<std::size_t>(i)].rowKey)) {
      int start = i;
      while (start > 0 && !nextKeys.contains(rows_[static_cast<std::size_t>(start - 1)].rowKey)) {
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
    if (i < rows_.size() && rows_[i].rowKey == next[i].rowKey) {
      emitIfChanged(pos, rows_[i], next[i]);
      continue;
    }
    int existing = -1;
    for (std::size_t j = i + 1; j < rows_.size(); ++j) {
      if (rows_[j].rowKey == next[i].rowKey) {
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
