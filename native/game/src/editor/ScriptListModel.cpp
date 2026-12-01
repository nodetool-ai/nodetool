#include "ScriptListModel.h"
#include <QList>
#include <algorithm>
#include <unordered_map>
#include <unordered_set>

namespace nodetool::game {
namespace {

int countLines(const std::string &source) {
  if (source.empty()) {
    return 0;
  }
  return 1 + static_cast<int>(std::count(source.begin(), source.end(), '\n'));
}

QString formatUsedBySummary(const std::vector<QString> &users) {
  if (users.empty()) {
    return {};
  }
  constexpr std::size_t kMaxInline = 3;
  QString summary;
  const std::size_t shown = std::min(users.size(), kMaxInline);
  for (std::size_t i = 0; i < shown; ++i) {
    if (i > 0) {
      summary += QStringLiteral(", ");
    }
    summary += users[i];
  }
  if (users.size() > kMaxInline) {
    summary += QStringLiteral(" +%1 more").arg(static_cast<int>(users.size() - kMaxInline));
  }
  return summary;
}

template <typename EntityT>
void collectEntityScriptUsages(const EntityT &entity, const QString &ownerLabel,
                               std::unordered_map<std::string, std::vector<QString>> &usages,
                               std::unordered_map<std::string, std::unordered_set<QString>> &seen) {
  auto record = [&](const std::string &scriptId) {
    if (scriptId.empty()) {
      return;
    }
    if (seen[scriptId].insert(ownerLabel).second) {
      usages[scriptId].push_back(ownerLabel);
    }
  };
  for (const auto &behavior : entity.behaviors) {
    record(behavior.scriptId);
  }
  for (const auto &overrideEntry : entity.prefabOverrides) {
    if (overrideEntry.behaviors.has_value()) {
      for (const auto &behavior : *overrideEntry.behaviors) {
        record(behavior.scriptId);
      }
    }
  }
}

template <typename DocT>
std::vector<std::pair<const schema::NativeGameScript *, std::vector<QString>>>
collectDocumentScripts(const DocT &doc) {
  std::unordered_map<std::string, std::vector<QString>> usages;
  std::unordered_map<std::string, std::unordered_set<QString>> seen;

  for (const auto &scene : doc.scenes) {
    const QString sceneId = QString::fromStdString(scene.id);
    for (const auto &entity : scene.entities) {
      const QString entityLabel = entity.name.empty() ? QString::fromStdString(entity.id)
                                                      : QString::fromStdString(entity.name);
      const QString ownerLabel =
          doc.scenes.size() > 1 ? (sceneId + QLatin1Char('/') + entityLabel) : entityLabel;
      collectEntityScriptUsages(entity, ownerLabel, usages, seen);
    }
  }

  for (const auto &prefab : doc.prefabs) {
    const QString prefabLabel = prefab.name.empty() ? QString::fromStdString(prefab.id)
                                                    : QString::fromStdString(prefab.name);
    for (const auto &entity : prefab.entities) {
      const QString entityLabel = entity.name.empty() ? QString::fromStdString(entity.id)
                                                      : QString::fromStdString(entity.name);
      const QString ownerLabel =
          QStringLiteral("prefab:") + prefabLabel + QLatin1Char('/') + entityLabel;
      collectEntityScriptUsages(entity, ownerLabel, usages, seen);
    }
  }

  std::vector<std::pair<const schema::NativeGameScript *, std::vector<QString>>> result;
  result.reserve(doc.scripts.size());
  for (const auto &script : doc.scripts) {
    auto it = usages.find(script.id);
    if (it != usages.end()) {
      result.emplace_back(&script, std::move(it->second));
    } else {
      result.emplace_back(&script, std::vector<QString>{});
    }
  }
  return result;
}

} // namespace

ScriptListModel::ScriptListModel(QObject *parent) : QAbstractListModel(parent) {}

int ScriptListModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant ScriptListModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case ScriptIdRole:
    return row.scriptId;
  case SourceRole:
    return row.source;
  case LanguageRole:
    return row.language;
  case StateVersionRole:
    return row.stateVersion;
  case LineCountRole:
    return row.lineCount;
  case ByteSizeRole:
    return row.byteSize;
  case UsedByCountRole:
    return row.usedByCount;
  case UsedBySummaryRole:
    return row.usedBySummary;
  default:
    return {};
  }
}

QHash<int, QByteArray> ScriptListModel::roleNames() const {
  return {
      {ScriptIdRole, QByteArrayLiteral("scriptId")},
      {SourceRole, QByteArrayLiteral("source")},
      {LanguageRole, QByteArrayLiteral("language")},
      {StateVersionRole, QByteArrayLiteral("stateVersion")},
      {LineCountRole, QByteArrayLiteral("lineCount")},
      {ByteSizeRole, QByteArrayLiteral("byteSize")},
      {UsedByCountRole, QByteArrayLiteral("usedByCount")},
      {UsedBySummaryRole, QByteArrayLiteral("usedBySummary")},
  };
}

int ScriptListModel::rowForScript(const QString &scriptId) const {
  if (scriptId.isEmpty()) {
    return -1;
  }
  for (std::size_t i = 0; i < rows_.size(); ++i) {
    if (rows_[i].scriptId == scriptId) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

QString ScriptListModel::sourceForScript(const QString &scriptId) const {
  const int row = rowForScript(scriptId);
  if (row < 0) {
    return {};
  }
  return rows_[static_cast<std::size_t>(row)].source;
}

QString ScriptListModel::languageForScript(const QString &scriptId) const {
  const int row = rowForScript(scriptId);
  if (row < 0) {
    return {};
  }
  return rows_[static_cast<std::size_t>(row)].language;
}

void ScriptListModel::sync(const schema::NativeGameDocument *doc) {
  if (doc == nullptr) {
    clear();
    return;
  }
  sync(*doc);
}

void ScriptListModel::clear() { applyDiff({}); }

void ScriptListModel::sync(const schema::NativeGameDocument &doc) {
  std::vector<Row> next;
  auto populate = [&](const auto &typedDoc) {
    const auto scripts = collectDocumentScripts(typedDoc);
    next.reserve(scripts.size());
    for (const auto &[scriptPtr, users] : scripts) {
      const auto &script = *scriptPtr;
      const auto langView = schema::toJsonString(script.language);
      next.push_back(Row{
          .scriptId = QString::fromStdString(script.id),
          .source = QString::fromStdString(script.source),
          .language = QString::fromUtf8(langView.data(), static_cast<qsizetype>(langView.size())),
          .stateVersion = static_cast<int>(script.stateVersion),
          .lineCount = countLines(script.source),
          .byteSize = static_cast<int>(script.source.size()),
          .usedByCount = static_cast<int>(users.size()),
          .usedBySummary = formatUsedBySummary(users),
      });
    }
  };

  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    populate(*doc3d);
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    populate(*doc2d);
  }

  applyDiff(std::move(next));
}

void ScriptListModel::applyDiff(std::vector<Row> next) {
  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.source != target.source) {
      cur.source = target.source;
      changed.push_back(SourceRole);
    }
    if (cur.language != target.language) {
      cur.language = target.language;
      changed.push_back(LanguageRole);
    }
    if (cur.stateVersion != target.stateVersion) {
      cur.stateVersion = target.stateVersion;
      changed.push_back(StateVersionRole);
    }
    if (cur.lineCount != target.lineCount) {
      cur.lineCount = target.lineCount;
      changed.push_back(LineCountRole);
    }
    if (cur.byteSize != target.byteSize) {
      cur.byteSize = target.byteSize;
      changed.push_back(ByteSizeRole);
    }
    if (cur.usedByCount != target.usedByCount) {
      cur.usedByCount = target.usedByCount;
      changed.push_back(UsedByCountRole);
    }
    if (cur.usedBySummary != target.usedBySummary) {
      cur.usedBySummary = target.usedBySummary;
      changed.push_back(UsedBySummaryRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  bool sameKeys = (rows_.size() == next.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].scriptId != next[i].scriptId) {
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
    nextIds.insert(row.scriptId);
  }
  for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
    if (!nextIds.contains(rows_[static_cast<std::size_t>(i)].scriptId)) {
      int start = i;
      while (start > 0 && !nextIds.contains(rows_[static_cast<std::size_t>(start - 1)].scriptId)) {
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
    if (i < rows_.size() && rows_[i].scriptId == next[i].scriptId) {
      emitIfChanged(pos, rows_[i], next[i]);
      continue;
    }
    int existing = -1;
    for (std::size_t j = i + 1; j < rows_.size(); ++j) {
      if (rows_[j].scriptId == next[i].scriptId) {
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
