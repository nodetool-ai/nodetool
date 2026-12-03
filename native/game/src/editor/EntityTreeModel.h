#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <unordered_set>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class EntityTreeModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(QString filterText READ filterText WRITE setFilterText NOTIFY filterTextChanged)
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  enum Roles {
    EntityIdRole = Qt::UserRole + 1,
    NameRole,
    ParentIdRole,
    DepthRole,
    HasChildrenRole,
    ExpandedRole,
    SelectedRole,
    IsPrefabRole,
    IconNameRole,
    KindCaptionRole,
    HasErrorRole,
    IsGroupHeaderRole,
  };
  Q_ENUM(Roles)

  explicit EntityTreeModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  QString filterText() const { return filterText_; }
  void setFilterText(const QString &filterText);
  int count() const noexcept { return static_cast<int>(rows_.size()); }

  Q_INVOKABLE void toggleExpanded(const QString &entityId);
  Q_INVOKABLE void expandAll();
  Q_INVOKABLE void collapseAll();
  Q_INVOKABLE int rowForEntity(const QString &entityId) const;

  void sync(const schema::NativeGameDocument *document, const QString &activeSceneId,
            const QStringList &selectedIds);
  void setSelectedIds(const QStringList &selectedIds);

signals:
  void filterTextChanged();
  void countChanged();

private:
  struct SourceNode {
    QString entityId;
    QString name;
    QString parentId;
    bool isPrefab = false;
    bool isTemplate = false;
    QString iconName;
    QString kindCaption;
    bool hasError = false;
  };

  struct Row {
    QString rowKey;
    QString entityId;
    QString name;
    QString parentId;
    int depth = 0;
    bool hasChildren = false;
    bool expanded = true;
    bool selected = false;
    bool isPrefab = false;
    QString iconName;
    QString kindCaption;
    bool hasError = false;
    bool isGroupHeader = false;
  };

  void rebuildVisibleRows();
  void applyDiff(std::vector<Row> next);

  std::vector<SourceNode> sourceEntities_;
  std::vector<SourceNode> sourcePrefabs_;
  std::unordered_set<QString> collapsedIds_;
  std::unordered_set<QString> selectedSet_;
  QString filterText_;
  std::vector<Row> rows_;
};

} // namespace nodetool::game
