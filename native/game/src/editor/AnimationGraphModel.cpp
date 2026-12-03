#include "AnimationGraphModel.h"
#include <QList>
#include <cmath>
#include <unordered_set>

namespace nodetool::game {
namespace {

bool sameDouble(double a, double b) noexcept { return std::abs(a - b) <= 1e-9; }

} // namespace

AnimationGraphModel::AnimationGraphModel(QObject *parent) : QAbstractListModel(parent) {}

int AnimationGraphModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant AnimationGraphModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case StateNameRole:
    return row.stateName;
  case ClipNameRole:
    return row.clipName;
  case IsInitialRole:
    return row.isInitial;
  case IsLiveActiveRole:
    return row.isLiveActive;
  case NodeXRole:
    return row.nodeX;
  case NodeYRole:
    return row.nodeY;
  default:
    return {};
  }
}

QHash<int, QByteArray> AnimationGraphModel::roleNames() const {
  return {
      {StateNameRole, QByteArrayLiteral("stateName")},
      {ClipNameRole, QByteArrayLiteral("clipName")},
      {IsInitialRole, QByteArrayLiteral("isInitial")},
      {IsLiveActiveRole, QByteArrayLiteral("isLiveActive")},
      {NodeXRole, QByteArrayLiteral("nodeX")},
      {NodeYRole, QByteArrayLiteral("nodeY")},
  };
}

int AnimationGraphModel::rowForState(const QString &stateName) const {
  for (std::size_t i = 0; i < rows_.size(); ++i) {
    if (rows_[i].stateName == stateName) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

QString AnimationGraphModel::resolveLiveStateName(const schema::NativeFrame *latestFrame,
                                                  bool playing) const {
  if (!playing || !hasAnimator3D_ || latestFrame == nullptr || targetEntityId_.isEmpty()) {
    return {};
  }
  const auto *f3d = std::get_if<schema::NativeFrame3D>(latestFrame);
  if (!f3d) {
    return {};
  }
  const std::string targetId = targetEntityId_.toStdString();
  for (const auto &fe : f3d->entities) {
    if (fe.id != targetId) {
      continue;
    }
    if (fe.visual.has_value()) {
      if (const auto *model = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*fe.visual)) {
        if (model->animation.has_value()) {
          const QString liveRef = QStringLiteral("clip:%1").arg(*model->animation);
          for (const auto &row : rows_) {
            if (row.isInitial && row.clipName == liveRef) {
              return row.stateName;
            }
          }
          for (const auto &row : rows_) {
            if (row.clipName == liveRef) {
              return row.stateName;
            }
          }
        }
      }
    }
    if (fe.animator3d.has_value() && !fe.animator3d->initialClip.empty()) {
      return QString::fromStdString(fe.animator3d->initialClip);
    }
    break;
  }
  return {};
}

void AnimationGraphModel::sync(const schema::NativeGameDocument *document,
                               const QString &activeSceneId, const QString &selectedEntityId,
                               const schema::NativeFrame *latestFrame, bool playing) {
  QStringList nextAnimatedIds;
  QString nextTargetId;
  bool nextHasAnimator = false;
  QString nextInitialClip;
  double nextPlaybackRate = 1.0;
  bool nextLoop = true;
  std::vector<Row> nextRows;

  if (document != nullptr) {
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(document)) {
      const std::string targetScene = activeSceneId.toStdString();
      const std::string selectedStd = selectedEntityId.toStdString();
      const schema::NativeGameEntity *selectedEntity = nullptr;
      const schema::NativeGameEntity *firstAnimated = nullptr;

      for (const auto &scene : doc3d->scenes) {
        if (!targetScene.empty() && scene.id != targetScene) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (entity.animator3d.has_value()) {
            nextAnimatedIds.push_back(QString::fromStdString(entity.id));
            if (firstAnimated == nullptr) {
              firstAnimated = &entity;
            }
          }
          if (!selectedStd.empty() && entity.id == selectedStd) {
            selectedEntity = &entity;
          }
        }
        break;
      }

      const schema::NativeGameEntity *targetEntity = nullptr;
      if (selectedEntity != nullptr) {
        targetEntity = selectedEntity;
      } else if (firstAnimated != nullptr) {
        targetEntity = firstAnimated;
      }

      if (targetEntity != nullptr) {
        nextTargetId = QString::fromStdString(targetEntity->id);
        if (targetEntity->animator3d.has_value()) {
          const auto &anim = *targetEntity->animator3d;
          nextHasAnimator = true;
          nextInitialClip = QString::fromStdString(anim.initialClip);
          nextPlaybackRate = anim.playbackRate;
          nextLoop = anim.loop;

          nextRows.reserve(anim.clips.size());
          int idx = 0;
          constexpr double kStartX = 152.0;
          constexpr double kStartY = 20.0;
          constexpr double kColStep = 176.0;
          constexpr double kRowStep = 76.0;
          constexpr int kColumns = 2;
          for (const auto &[stateName, clipRef] : anim.clips) {
            const QString stateQ = QString::fromStdString(stateName);
            const QString clipQ = QString::fromStdString(clipRef);
            const int col = idx % kColumns;
            const int row = idx / kColumns;
            nextRows.push_back(Row{
                .stateName = stateQ,
                .clipName = clipQ,
                .isInitial = (stateQ == nextInitialClip),
                .isLiveActive = false,
                .nodeX = kStartX + static_cast<double>(col) * kColStep,
                .nodeY = kStartY + static_cast<double>(row) * kRowStep,
            });
            ++idx;
          }
        }
      }
    }
  }

  const bool scalarChanged =
      (hasAnimator3D_ != nextHasAnimator) || (targetEntityId_ != nextTargetId) ||
      (initialClip_ != nextInitialClip) || !sameDouble(playbackRate_, nextPlaybackRate) ||
      (loop_ != nextLoop) || (animatedEntityIds_ != nextAnimatedIds);

  hasAnimator3D_ = nextHasAnimator;
  targetEntityId_ = nextTargetId;
  initialClip_ = nextInitialClip;
  playbackRate_ = nextPlaybackRate;
  loop_ = nextLoop;
  animatedEntityIds_ = nextAnimatedIds;

  // Populate live active state on nextRows before diffing so only a single pass is emitted.
  const QString nextLiveClip = [&]() -> QString {
    if (!playing || !hasAnimator3D_ || latestFrame == nullptr || targetEntityId_.isEmpty()) {
      return {};
    }
    const auto *f3d = std::get_if<schema::NativeFrame3D>(latestFrame);
    if (!f3d) {
      return {};
    }
    const std::string targetId = targetEntityId_.toStdString();
    for (const auto &fe : f3d->entities) {
      if (fe.id != targetId) {
        continue;
      }
      if (fe.visual.has_value()) {
        if (const auto *model = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*fe.visual)) {
          if (model->animation.has_value()) {
            const QString liveRef = QStringLiteral("clip:%1").arg(*model->animation);
            for (const auto &row : nextRows) {
              if (row.isInitial && row.clipName == liveRef) {
                return row.stateName;
              }
            }
            for (const auto &row : nextRows) {
              if (row.clipName == liveRef) {
                return row.stateName;
              }
            }
          }
        }
      }
      if (fe.animator3d.has_value() && !fe.animator3d->initialClip.empty()) {
        return QString::fromStdString(fe.animator3d->initialClip);
      }
      break;
    }
    return {};
  }();

  for (auto &row : nextRows) {
    row.isLiveActive = (!nextLiveClip.isEmpty() && row.stateName == nextLiveClip);
  }

  const bool liveChanged = (liveClipName_ != nextLiveClip);
  liveClipName_ = nextLiveClip;

  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.clipName != target.clipName) {
      cur.clipName = target.clipName;
      changed.push_back(ClipNameRole);
    }
    if (cur.isInitial != target.isInitial) {
      cur.isInitial = target.isInitial;
      changed.push_back(IsInitialRole);
    }
    if (cur.isLiveActive != target.isLiveActive) {
      cur.isLiveActive = target.isLiveActive;
      changed.push_back(IsLiveActiveRole);
    }
    if (!sameDouble(cur.nodeX, target.nodeX)) {
      cur.nodeX = target.nodeX;
      changed.push_back(NodeXRole);
    }
    if (!sameDouble(cur.nodeY, target.nodeY)) {
      cur.nodeY = target.nodeY;
      changed.push_back(NodeYRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  bool sameKeys = (rows_.size() == nextRows.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].stateName != nextRows[i].stateName) {
        sameKeys = false;
        break;
      }
    }
  }
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      emitIfChanged(static_cast<int>(i), rows_[i], nextRows[i]);
    }
  } else {
    std::unordered_set<QString> nextIds;
    nextIds.reserve(nextRows.size());
    for (const auto &row : nextRows) {
      nextIds.insert(row.stateName);
    }
    for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
      if (!nextIds.contains(rows_[static_cast<std::size_t>(i)].stateName)) {
        int start = i;
        while (start > 0 &&
               !nextIds.contains(rows_[static_cast<std::size_t>(start - 1)].stateName)) {
          --start;
        }
        beginRemoveRows(QModelIndex(), start, i);
        rows_.erase(rows_.begin() + start, rows_.begin() + i + 1);
        endRemoveRows();
        i = start;
      }
    }
    for (std::size_t i = 0; i < nextRows.size(); ++i) {
      const int pos = static_cast<int>(i);
      if (i < rows_.size() && rows_[i].stateName == nextRows[i].stateName) {
        emitIfChanged(pos, rows_[i], nextRows[i]);
        continue;
      }
      int existing = -1;
      for (std::size_t j = i + 1; j < rows_.size(); ++j) {
        if (rows_[j].stateName == nextRows[i].stateName) {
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
        emitIfChanged(pos, rows_[i], nextRows[i]);
      } else {
        beginInsertRows(QModelIndex(), pos, pos);
        rows_.insert(rows_.begin() + pos, nextRows[i]);
        endInsertRows();
      }
    }
  }

  if (static_cast<int>(rows_.size()) != oldCount) {
    emit countChanged();
  }
  if (scalarChanged) {
    emit graphChanged();
  }
  if (liveChanged) {
    emit liveClipChanged();
  }
}

void AnimationGraphModel::syncLiveFrame(const schema::NativeFrame *latestFrame, bool playing) {
  const QString nextLive = resolveLiveStateName(latestFrame, playing);
  const bool liveChanged = (liveClipName_ != nextLive);
  liveClipName_ = nextLive;
  for (std::size_t i = 0; i < rows_.size(); ++i) {
    const bool active = (!liveClipName_.isEmpty() && rows_[i].stateName == liveClipName_);
    if (rows_[i].isLiveActive != active) {
      rows_[i].isLiveActive = active;
      const QModelIndex idx = index(static_cast<int>(i), 0);
      emit dataChanged(idx, idx, {IsLiveActiveRole});
    }
  }
  if (liveChanged) {
    emit liveClipChanged();
  }
}

} // namespace nodetool::game
