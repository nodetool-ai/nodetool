#include "LogModel.h"
#include <QList>
#include <unordered_map>
#include <unordered_set>

namespace nodetool::logpanel {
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

QString validationSignature(const QString &level, const QString &message,
                            const QString &targetId) {
  return level + QLatin1Char('\x1f') + targetId + QLatin1Char('\x1f') + message;
}

} // namespace

LogModel::LogModel(QObject *parent) : QAbstractListModel(parent) {}

QString LogModel::normalizeSource(const QString &source) const {
  const QString lower = source.trimmed().toLower();
  if (lower.isEmpty()) {
    return fallbackSource_;
  }
  if (knownSources_.isEmpty() || knownSources_.contains(lower)) {
    return lower;
  }
  return fallbackSource_;
}

void LogModel::setKnownSources(const QStringList &sources) {
  QStringList normalized;
  normalized.reserve(sources.size());
  for (const auto &source : sources) {
    normalized.push_back(source.trimmed().toLower());
  }
  if (knownSources_ == normalized) {
    return;
  }
  knownSources_ = std::move(normalized);
  emit knownSourcesChanged();
}

void LogModel::setFallbackSource(const QString &source) {
  const QString normalized = source.trimmed().toLower();
  if (fallbackSource_ == normalized) {
    return;
  }
  fallbackSource_ = normalized;
  emit fallbackSourceChanged();
}

void LogModel::setPinnedSource(const QString &source) {
  const QString normalized = source.trimmed().toLower();
  if (pinnedSource_ == normalized) {
    return;
  }
  pinnedSource_ = normalized;
  for (auto &row : validationEntries_) {
    row.source = pinnedSource_;
  }
  emit pinnedSourceChanged();
  rebuildVisibleRows();
}

int LogModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant LogModel::data(const QModelIndex &index, int role) const {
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
  case TargetIdRole:
    return row.targetId;
  case TargetLabelRole:
    return row.targetLabel;
  case TargetNameRole:
    return row.targetName;
  case FirstSequenceRole:
    return row.firstSequence;
  case LastSequenceRole:
    return row.lastSequence;
  case RepeatCountRole:
    return row.repeatCount;
  case IsValidationRole:
    return row.isValidation;
  default:
    return {};
  }
}

QHash<int, QByteArray> LogModel::roleNames() const {
  return {
      {EntryIdRole, QByteArrayLiteral("entryId")},
      {LevelRole, QByteArrayLiteral("level")},
      {SourceRole, QByteArrayLiteral("source")},
      {MessageRole, QByteArrayLiteral("message")},
      {TargetIdRole, QByteArrayLiteral("targetId")},
      {TargetLabelRole, QByteArrayLiteral("targetLabel")},
      {TargetNameRole, QByteArrayLiteral("targetName")},
      {FirstSequenceRole, QByteArrayLiteral("firstSequence")},
      {LastSequenceRole, QByteArrayLiteral("lastSequence")},
      {RepeatCountRole, QByteArrayLiteral("repeatCount")},
      {IsValidationRole, QByteArrayLiteral("isValidation")},
  };
}

void LogModel::setSearchText(const QString &text) {
  if (searchText_ == text) {
    return;
  }
  searchText_ = text;
  emit searchTextChanged();
  rebuildVisibleRows();
}

void LogModel::setShowErrors(bool show) {
  if (showErrors_ == show) {
    return;
  }
  showErrors_ = show;
  emit showErrorsChanged();
  rebuildVisibleRows();
}

void LogModel::setShowWarnings(bool show) {
  if (showWarnings_ == show) {
    return;
  }
  showWarnings_ = show;
  emit showWarningsChanged();
  rebuildVisibleRows();
}

void LogModel::setShowLogs(bool show) {
  if (showLogs_ == show) {
    return;
  }
  showLogs_ = show;
  emit showLogsChanged();
  rebuildVisibleRows();
}

void LogModel::setPinnedDiagnostics(
    const std::vector<PinnedDiagnostic> &diagnostics) {
  std::unordered_map<QString, int> existingIds;
  existingIds.reserve(validationEntries_.size());
  for (const auto &entry : validationEntries_) {
    existingIds.emplace(
        validationSignature(entry.level, entry.message, entry.targetId),
        entry.entryId);
  }

  std::vector<Row> nextValidation;
  nextValidation.reserve(diagnostics.size());
  std::unordered_map<QString, int> dupCounter;
  for (const auto &diag : diagnostics) {
    const QString normLevel = normalizeLevel(diag.level);
    const QString sig = validationSignature(normLevel, diag.message, diag.targetId);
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
        .source = pinnedSource_,
        .message = diag.message,
        .targetId = diag.targetId,
        .targetLabel = diag.targetLabel,
        .targetName = diag.targetName,
        .firstSequence = -1,
        .lastSequence = -1,
        .repeatCount = 1,
        .isValidation = true,
    });
  }

  validationEntries_ = std::move(nextValidation);
  recomputeCounts();
  rebuildVisibleRows();
}

void LogModel::clearPinnedDiagnostics() {
  if (validationEntries_.empty()) {
    return;
  }
  validationEntries_.clear();
  recomputeCounts();
  rebuildVisibleRows();
}

void LogModel::appendEntry(const QString &level, const QString &source,
                           const QString &message, const QString &targetId,
                           const QString &targetLabel, qint64 sequence,
                           const QString &targetName) {
  const QString normLevel = normalizeLevel(level);
  const QString normSource = normalizeSource(source);

  // Consecutive collapse rule: identical (level, source, message, targetId) merges into
  // the newest stored entry in place.
  if (!storedEntries_.empty()) {
    auto &last = storedEntries_.back();
    if (last.level == normLevel && last.source == normSource && last.message == message &&
        last.targetId == targetId) {
      last.repeatCount += 1;
      if (sequence >= 0) {
        last.lastSequence = sequence;
      }
      // The first repeat that knows the target's name upgrades the label.
      if (last.targetName.isEmpty() && !targetName.isEmpty()) {
        last.targetName = targetName;
        last.targetLabel = targetLabel;
      } else if (last.targetLabel.isEmpty() && !targetLabel.isEmpty()) {
        last.targetLabel = targetLabel;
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
        if (vis.lastSequence != last.lastSequence) {
          vis.lastSequence = last.lastSequence;
          changed.push_back(LastSequenceRole);
        }
        if (vis.targetLabel != last.targetLabel) {
          vis.targetLabel = last.targetLabel;
          changed.push_back(TargetLabelRole);
        }
        if (vis.targetName != last.targetName) {
          vis.targetName = last.targetName;
          changed.push_back(TargetNameRole);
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
      .targetId = targetId,
      .targetLabel = targetLabel,
      .targetName = targetName,
      .firstSequence = sequence,
      .lastSequence = sequence,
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

void LogModel::clearStored() {
  if (storedEntries_.empty()) {
    return;
  }
  storedEntries_.clear();
  recomputeCounts();
  rebuildVisibleRows();
}

void LogModel::clearAll() {
  if (storedEntries_.empty() && validationEntries_.empty()) {
    return;
  }
  storedEntries_.clear();
  validationEntries_.clear();
  recomputeCounts();
  rebuildVisibleRows();
}

bool LogModel::matchesFilter(const Row &row) const {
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
         row.targetLabel.contains(query, Qt::CaseInsensitive) ||
         row.targetName.contains(query, Qt::CaseInsensitive) ||
         row.targetId.contains(query, Qt::CaseInsensitive) ||
         row.source.contains(query, Qt::CaseInsensitive);
}

void LogModel::recomputeCounts() {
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

void LogModel::rebuildVisibleRows() {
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

void LogModel::applyDiff(std::vector<Row> next) {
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
    if (cur.targetId != target.targetId) {
      cur.targetId = target.targetId;
      changed.push_back(TargetIdRole);
    }
    if (cur.targetLabel != target.targetLabel) {
      cur.targetLabel = target.targetLabel;
      changed.push_back(TargetLabelRole);
    }
    if (cur.targetName != target.targetName) {
      cur.targetName = target.targetName;
      changed.push_back(TargetNameRole);
    }
    if (cur.firstSequence != target.firstSequence) {
      cur.firstSequence = target.firstSequence;
      changed.push_back(FirstSequenceRole);
    }
    if (cur.lastSequence != target.lastSequence) {
      cur.lastSequence = target.lastSequence;
      changed.push_back(LastSequenceRole);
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

} // namespace nodetool::logpanel
