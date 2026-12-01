#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class AddableComponentModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  enum Roles {
    ComponentKeyRole = Qt::UserRole + 1,
    DisplayNameRole,
    ReflectionKindRole,
    CustomWidgetRole,
    RequiresEditorInputRole,
    RequiresEnvironmentRole,
    DefaultVariantRole,
    VariantOptionsRole,
    HasVariantsRole,
  };
  Q_ENUM(Roles)

  explicit AddableComponentModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  int count() const noexcept { return static_cast<int>(rows_.size()); }

  void sync(const schema::NativeGameDocument *document, const QString &sceneId,
            const QString &entityId);

signals:
  void countChanged();

private:
  struct Row {
    QString componentKey;
    QString displayName;
    QString reflectionKind;
    bool customWidget = false;
    bool requiresEditorInput = false;
    bool requiresEnvironment = false;
    QString defaultVariant;
    QStringList variantOptions;
    bool hasVariants = false;
  };

  std::vector<Row> rows_;
};

} // namespace nodetool::game
