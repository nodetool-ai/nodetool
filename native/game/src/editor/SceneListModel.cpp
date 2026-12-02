#include "SceneListModel.h"
#include <QList>
#include <unordered_set>

namespace nodetool::game {

SceneListModel::SceneListModel(QObject *parent) : QAbstractListModel(parent) {}

int SceneListModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant SceneListModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case NameRole:
    return row.name;
  case SceneIdRole:
    return row.sceneId;
  case EntityCountRole:
    return row.entityCount;
  case IsEntryRole:
    return row.isEntry;
  case IsActiveRole:
    return row.isActive;
  default:
    return {};
  }
}

QHash<int, QByteArray> SceneListModel::roleNames() const {
  return {
      {SceneIdRole, QByteArrayLiteral("sceneId")},
      {NameRole, QByteArrayLiteral("name")},
      {EntityCountRole, QByteArrayLiteral("entityCount")},
      {IsEntryRole, QByteArrayLiteral("isEntry")},
      {IsActiveRole, QByteArrayLiteral("isActive")},
  };
}

void SceneListModel::sync(const schema::NativeGameDocument *document,
                          const QString &activeSceneId) {
  std::vector<Row> next;
  if (document != nullptr) {
    auto buildRows = [&](const auto &scenes, const std::string &initialSceneId) {
      next.reserve(scenes.size());
      for (const auto &scene : scenes) {
        const QString id = QString::fromStdString(scene.id);
        const QString name = scene.name.empty() ? id : QString::fromStdString(scene.name);
        next.push_back(Row{
            .sceneId = id,
            .name = name,
            .entityCount = static_cast<int>(scene.entities.size()),
            .isEntry = (scene.id == initialSceneId),
            .isActive = (id == activeSceneId),
        });
      }
    };
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(document)) {
      buildRows(doc3d->scenes, doc3d->initialSceneId);
    } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(document)) {
      buildRows(doc2d->scenes, doc2d->initialSceneId);
    }
  }

  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.name != target.name) {
      cur.name = target.name;
      changed.push_back(NameRole);
      changed.push_back(Qt::DisplayRole);
    }
    if (cur.entityCount != target.entityCount) {
      cur.entityCount = target.entityCount;
      changed.push_back(EntityCountRole);
    }
    if (cur.isEntry != target.isEntry) {
      cur.isEntry = target.isEntry;
      changed.push_back(IsEntryRole);
    }
    if (cur.isActive != target.isActive) {
      cur.isActive = target.isActive;
      changed.push_back(IsActiveRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  // Fast path: identical scene ID sequence.
  bool sameKeys = (rows_.size() == next.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].sceneId != next[i].sceneId) {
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

  // Remove scenes no longer present (back-to-front in contiguous runs).
  std::unordered_set<QString> nextIds;
  nextIds.reserve(next.size());
  for (const auto &row : next) {
    nextIds.insert(row.sceneId);
  }
  for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
    if (!nextIds.contains(rows_[static_cast<std::size_t>(i)].sceneId)) {
      int start = i;
      while (start > 0 && !nextIds.contains(rows_[static_cast<std::size_t>(start - 1)].sceneId)) {
        --start;
      }
      beginRemoveRows(QModelIndex(), start, i);
      rows_.erase(rows_.begin() + start, rows_.begin() + i + 1);
      endRemoveRows();
      i = start;
    }
  }

  // Reconcile surviving order, insert new scenes, and emit dataChanged on edits.
  for (std::size_t i = 0; i < next.size(); ++i) {
    const int pos = static_cast<int>(i);
    if (i < rows_.size() && rows_[i].sceneId == next[i].sceneId) {
      emitIfChanged(pos, rows_[i], next[i]);
      continue;
    }
    int existing = -1;
    for (std::size_t j = i + 1; j < rows_.size(); ++j) {
      if (rows_[j].sceneId == next[i].sceneId) {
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
