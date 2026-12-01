#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <optional>
#include <unordered_set>
#include <variant>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class InspectorModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  using AuthoredEntity = std::variant<schema::NativeGameEntity, schema::NativeGame2dEntity>;

  enum RowKind {
    EntityHeaderRow = 0,
    ComponentHeaderRow = 1,
    FieldRow = 2,
    CustomNoticeRow = 3,
  };
  Q_ENUM(RowKind)

  enum Roles {
    RowKindRole = Qt::UserRole + 1,
    RowKeyRole,
    ComponentKeyRole,
    DisplayNameRole,
    RemovableRole,
    ExpandedRole,
    DiscriminatorFieldRole,
    ActiveVariantRole,
    VariantOptionsRole,
    FieldPathRole,
    LabelRole,
    ValueKindRole,
    BoolValueRole,
    IntValueRole,
    DoubleValueRole,
    StringValueRole,
    VecXRole,
    VecYRole,
    VecZRole,
    VecWRole,
    EnumOptionsRole,
    HasMinRole,
    MinValueRole,
    HasMaxRole,
    MaxValueRole,
    ReadOnlyRole,
    CustomWidgetRole,
  };
  Q_ENUM(Roles)

  explicit InspectorModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  int count() const noexcept { return static_cast<int>(rows_.size()); }

  Q_INVOKABLE void toggleComponentExpanded(const QString &componentKey);
  Q_INVOKABLE bool isComponentExpanded(const QString &componentKey) const;

  void sync(const schema::NativeGameDocument *document, const QString &activeSceneId,
            const QString &entityId, const AuthoredEntity *overrideEntity = nullptr);
  void refreshValues(const AuthoredEntity &entity);
  void clear();

signals:
  void countChanged();

private:
  struct Row {
    int rowKind = FieldRow;
    QString rowKey;
    QString componentKey;
    QString displayName;
    bool removable = false;
    bool expanded = true;
    QString discriminatorField;
    QString activeVariant;
    QStringList variantOptions;
    QString fieldPath;
    QString label;
    QString valueKind;
    bool boolValue = false;
    int intValue = 0;
    double doubleValue = 0.0;
    QString stringValue;
    double vecX = 0.0;
    double vecY = 0.0;
    double vecZ = 0.0;
    double vecW = 0.0;
    QStringList enumOptions;
    bool hasMin = false;
    double minValue = 0.0;
    bool hasMax = false;
    double maxValue = 0.0;
    bool readOnly = false;
    bool customWidget = false;
  };

  std::vector<Row> buildRows(const AuthoredEntity &entity) const;
  void applyDiff(std::vector<Row> next);

  std::optional<AuthoredEntity> currentEntity_;
  std::unordered_set<QString> collapsedComponents_;
  std::vector<Row> rows_;
};

} // namespace nodetool::game
