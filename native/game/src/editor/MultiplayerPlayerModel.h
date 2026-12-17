#pragma once
#include "editor/host/EditorMultiplayerHost.h"
#include <QAbstractListModel>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class MultiplayerPlayerModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  enum Roles {
    SlotIndexRole = Qt::UserRole + 1,
    PlayerIdRole,
    SpawnSlotRole,
    ControlledEntityIdRole,
    ConnectedRole,
    JoinedRole,
    AuthoritativeTickRole,
    RttMsRole,
    DownstreamKibPerSecRole,
    LastCorrectionMetersRole,
    MaxCorrectionMetersRole,
    BytesReceivedRole,
    ChildPidRole,
  };
  Q_ENUM(Roles)

  explicit MultiplayerPlayerModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  int count() const noexcept { return static_cast<int>(rows_.size()); }

  void sync(const std::vector<PlayerSessionDiagnostics> &players);

signals:
  void countChanged();

private:
  std::vector<PlayerSessionDiagnostics> rows_;
};

} // namespace nodetool::game
