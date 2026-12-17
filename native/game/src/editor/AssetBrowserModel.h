#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <QUrl>
#include <QVariantMap>
#include <map>
#include <string>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class AssetBrowserModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(QString activeTab READ activeTab WRITE setActiveTab NOTIFY filterChanged)
  Q_PROPERTY(QString kindFilter READ kindFilter WRITE setKindFilter NOTIFY filterChanged)
  Q_PROPERTY(QString searchText READ searchText WRITE setSearchText NOTIFY filterChanged)
  Q_PROPERTY(int assetsCount READ assetsCount NOTIFY countsChanged)
  Q_PROPERTY(int prefabsCount READ prefabsCount NOTIFY countsChanged)
  Q_PROPERTY(int scenesCount READ scenesCount NOTIFY countsChanged)
  Q_PROPERTY(int count READ count NOTIFY countChanged)
  // Increments on every row change, for bindings that read through get().
  Q_PROPERTY(int revision READ revision NOTIFY revisionChanged)

public:
  enum Roles {
    ItemIdRole = Qt::UserRole + 1,
    NameRole,
    KindRole,
    PathRole,
    FileUrlRole,
    ThumbnailUrlRole,
    Digest12Role,
    SizeBytesRole,
    UsageCountRole,
    UsedByIdsRole,
    UsedBySummaryRole,
    RowTabRole,
    // The row as a NodeTool.Media asset map (id, name, content_type, thumb_url, get_url, kind).
    AssetRole,
  };
  Q_ENUM(Roles)

  explicit AssetBrowserModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  QString activeTab() const { return activeTab_; }
  void setActiveTab(const QString &tab);

  QString kindFilter() const { return kindFilter_; }
  void setKindFilter(const QString &kind);

  QString searchText() const { return searchText_; }
  void setSearchText(const QString &text);

  int assetsCount() const noexcept { return assetsCount_; }
  int prefabsCount() const noexcept { return prefabsCount_; }
  int scenesCount() const noexcept { return scenesCount_; }
  Q_INVOKABLE int count() const noexcept { return static_cast<int>(rows_.size()); }
  int revision() const noexcept { return revision_; }
  // Asset lookup by item id (C++ helper; QML reads typed roles via data() / rowForId()).
  QVariantMap get(const QString &itemId) const;
  Q_INVOKABLE int indexOf(const QString &itemId) const;
  Q_INVOKABLE int rowForId(const QString &itemId) const { return indexOf(itemId); }

  void sync(const schema::NativeGameDocument &doc, const QString &documentDirPath = {});
  void sync(const schema::NativeGameDocument *doc, const QString &documentDirPath = {});
  void clear();

  // Returns assetId -> resolved absolute local file path for image thumbnail decoding.
  std::map<std::string, std::string> resolvedAssetPaths() const;

signals:
  void filterChanged();
  void countsChanged();
  void countChanged();
  void revisionChanged();

private:
  struct Row {
    QString rowKey;
    QString itemId;
    QString name;
    QString kind;
    QString path;
    QUrl fileUrl;
    QUrl thumbnailUrl;
    QString digest12;
    qint64 sizeBytes = 0;
    int usageCount = 0;
    QStringList usedByIds;
    QString usedBySummary;
    QString rowTab;
  };

  void rebuildVisibleRows();
  void applyDiff(std::vector<Row> next);

  QString activeTab_ = QStringLiteral("assets");
  QString kindFilter_;
  QString searchText_;
  int assetsCount_ = 0;
  int prefabsCount_ = 0;
  int scenesCount_ = 0;

  std::vector<Row> allAssets_;
  std::vector<Row> allPrefabs_;
  std::vector<Row> allScenes_;
  std::map<std::string, std::string> resolvedAssetPaths_;
  std::vector<Row> rows_;
  int revision_ = 0;
};

} // namespace nodetool::game
