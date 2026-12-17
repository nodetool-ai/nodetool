#include "MultiplayerPlayerModel.h"
#include <QList>
#include <algorithm>
#include <cstddef>

namespace nodetool::game {

MultiplayerPlayerModel::MultiplayerPlayerModel(QObject *parent) : QAbstractListModel(parent) {}

int MultiplayerPlayerModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant MultiplayerPlayerModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case ControlledEntityIdRole:
    return row.controlledEntityId;
  case SlotIndexRole:
    return row.slotIndex;
  case PlayerIdRole:
    return static_cast<qulonglong>(row.playerId);
  case SpawnSlotRole:
    return static_cast<int>(row.spawnSlot);
  case ConnectedRole:
    return row.connected;
  case JoinedRole:
    return row.joined;
  case AuthoritativeTickRole:
    return static_cast<qulonglong>(row.authoritativeTick);
  case RttMsRole:
    return row.rttMs;
  case DownstreamKibPerSecRole:
    return row.downstreamKibPerSec;
  case LastCorrectionMetersRole:
    return row.lastCorrectionMeters;
  case MaxCorrectionMetersRole:
    return row.maxCorrectionMeters;
  case BytesReceivedRole:
    return static_cast<qulonglong>(row.bytesReceived);
  case ChildPidRole:
    return row.childPid;
  default:
    return {};
  }
}

QHash<int, QByteArray> MultiplayerPlayerModel::roleNames() const {
  return {
      {SlotIndexRole, QByteArrayLiteral("slotIndex")},
      {PlayerIdRole, QByteArrayLiteral("playerId")},
      {SpawnSlotRole, QByteArrayLiteral("spawnSlot")},
      {ControlledEntityIdRole, QByteArrayLiteral("controlledEntityId")},
      {ConnectedRole, QByteArrayLiteral("connected")},
      {JoinedRole, QByteArrayLiteral("joined")},
      {AuthoritativeTickRole, QByteArrayLiteral("authoritativeTick")},
      {RttMsRole, QByteArrayLiteral("rttMs")},
      {DownstreamKibPerSecRole, QByteArrayLiteral("downstreamKibPerSec")},
      {LastCorrectionMetersRole, QByteArrayLiteral("lastCorrectionMeters")},
      {MaxCorrectionMetersRole, QByteArrayLiteral("maxCorrectionMeters")},
      {BytesReceivedRole, QByteArrayLiteral("bytesReceived")},
      {ChildPidRole, QByteArrayLiteral("childPid")},
  };
}

void MultiplayerPlayerModel::sync(const std::vector<PlayerSessionDiagnostics> &players) {
  const int oldCount = static_cast<int>(rows_.size());
  const std::size_t commonCount = std::min(rows_.size(), players.size());

  if (players.size() < rows_.size()) {
    beginRemoveRows(QModelIndex(), static_cast<int>(players.size()),
                    static_cast<int>(rows_.size()) - 1);
    rows_.resize(players.size());
    endRemoveRows();
  }

  for (std::size_t i = 0; i < commonCount; ++i) {
    auto &cur = rows_[i];
    const auto &target = players[i];
    QList<int> changed;
    if (cur.slotIndex != target.slotIndex) {
      cur.slotIndex = target.slotIndex;
      changed.push_back(SlotIndexRole);
    }
    if (cur.playerId != target.playerId) {
      cur.playerId = target.playerId;
      changed.push_back(PlayerIdRole);
    }
    if (cur.spawnSlot != target.spawnSlot) {
      cur.spawnSlot = target.spawnSlot;
      changed.push_back(SpawnSlotRole);
    }
    if (cur.controlledEntityId != target.controlledEntityId) {
      cur.controlledEntityId = target.controlledEntityId;
      changed.push_back(ControlledEntityIdRole);
      changed.push_back(Qt::DisplayRole);
    }
    if (cur.connected != target.connected) {
      cur.connected = target.connected;
      changed.push_back(ConnectedRole);
    }
    if (cur.joined != target.joined) {
      cur.joined = target.joined;
      changed.push_back(JoinedRole);
    }
    if (cur.authoritativeTick != target.authoritativeTick) {
      cur.authoritativeTick = target.authoritativeTick;
      changed.push_back(AuthoritativeTickRole);
    }
    if (cur.rttMs != target.rttMs) {
      cur.rttMs = target.rttMs;
      changed.push_back(RttMsRole);
    }
    if (cur.downstreamKibPerSec != target.downstreamKibPerSec) {
      cur.downstreamKibPerSec = target.downstreamKibPerSec;
      changed.push_back(DownstreamKibPerSecRole);
    }
    if (cur.lastCorrectionMeters != target.lastCorrectionMeters) {
      cur.lastCorrectionMeters = target.lastCorrectionMeters;
      changed.push_back(LastCorrectionMetersRole);
    }
    if (cur.maxCorrectionMeters != target.maxCorrectionMeters) {
      cur.maxCorrectionMeters = target.maxCorrectionMeters;
      changed.push_back(MaxCorrectionMetersRole);
    }
    if (cur.bytesReceived != target.bytesReceived) {
      cur.bytesReceived = target.bytesReceived;
      changed.push_back(BytesReceivedRole);
    }
    if (cur.childPid != target.childPid) {
      cur.childPid = target.childPid;
      changed.push_back(ChildPidRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(static_cast<int>(i), 0);
      emit dataChanged(idx, idx, changed);
    }
  }

  if (players.size() > commonCount) {
    beginInsertRows(QModelIndex(), static_cast<int>(commonCount),
                    static_cast<int>(players.size()) - 1);
    rows_.insert(rows_.end(),
                 players.begin() + static_cast<std::ptrdiff_t>(commonCount),
                 players.end());
    endInsertRows();
  }

  if (static_cast<int>(rows_.size()) != oldCount) {
    emit countChanged();
  }
}

} // namespace nodetool::game
