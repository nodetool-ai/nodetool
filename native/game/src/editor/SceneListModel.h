#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class SceneListModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  enum Roles {
    SceneIdRole = Qt::UserRole + 1,
    NameRole,
    EntityCountRole,
    IsEntryRole,
    IsActiveRole,
  };
  Q_ENUM(Roles)

  explicit SceneListModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  int count() const noexcept { return static_cast<int>(rows_.size()); }

  void sync(const schema::NativeGameDocument *document, const QString &activeSceneId);

signals:
  void countChanged();

private:
  struct Row {
    QString sceneId;
    QString name;
    int entityCount = 0;
    bool isEntry = false;
    bool isActive = false;
  };

  std::vector<Row> rows_;
};

} // namespace nodetool::game
