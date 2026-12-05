#include "AssetBrowserModel.h"
#include <QDir>
#include <QFileInfo>
#include <QList>
#include <algorithm>
#include <set>
#include <unordered_map>
#include <unordered_set>

namespace nodetool::game {
namespace {

bool isHdriPath(const std::string &path) {
  const QString qpath = QString::fromStdString(path);
  return qpath.endsWith(QStringLiteral(".hdr"), Qt::CaseInsensitive) ||
         qpath.endsWith(QStringLiteral(".exr"), Qt::CaseInsensitive);
}

QString assetKindString(schema::NativeGameAssetKind kind, const std::string &path,
                        bool referencedAsHdri) {
  if (referencedAsHdri || isHdriPath(path)) {
    return QStringLiteral("hdri");
  }
  switch (kind) {
  case schema::NativeGameAssetKind::Image:
    return QStringLiteral("image");
  case schema::NativeGameAssetKind::Audio:
    return QStringLiteral("audio");
  case schema::NativeGameAssetKind::Font:
    return QStringLiteral("font");
  case schema::NativeGameAssetKind::Model:
    return QStringLiteral("model");
  case schema::NativeGameAssetKind::Collider:
    return QStringLiteral("collider");
  case schema::NativeGameAssetKind::Buffer:
    return QStringLiteral("buffer");
  }
  return QStringLiteral("buffer");
}

QString resolveLocalAssetPath(const std::string &rawPath, const QString &documentDirPath) {
  if (rawPath.empty()) {
    return {};
  }
  const QString qpath = QString::fromStdString(rawPath);
  const QFileInfo info(qpath);
  if (info.isRelative() && !documentDirPath.isEmpty()) {
    return QDir::cleanPath(QDir(documentDirPath).absoluteFilePath(qpath));
  }
  return QDir::cleanPath(info.absoluteFilePath());
}

QString formatSummary(const QStringList &items) {
  if (items.isEmpty()) {
    return {};
  }
  constexpr qsizetype kMaxInline = 3;
  QString out;
  const qsizetype shown = std::min(items.size(), kMaxInline);
  for (qsizetype i = 0; i < shown; ++i) {
    if (i > 0) {
      out += QStringLiteral(", ");
    }
    out += items[i];
  }
  if (items.size() > kMaxInline) {
    out += QStringLiteral(" +%1 more").arg(items.size() - kMaxInline);
  }
  return out;
}

// Extracts JSON string literals from OpaqueJson without pulling in a JSON parser and invokes
// callback whenever a literal matches a bound asset ID.
template <typename Callback>
void scanOpaqueJsonForAssetIds(const schema::OpaqueJson &opaque,
                               const std::unordered_set<std::string> &knownAssets,
                               Callback &&onHit) {
  if (knownAssets.empty() || opaque.raw.empty()) {
    return;
  }
  const std::string &s = opaque.raw;
  std::size_t pos = 0;
  while (pos < s.size()) {
    const std::size_t quote = s.find('"', pos);
    if (quote == std::string::npos) {
      break;
    }
    std::string token;
    std::size_t cur = quote + 1;
    bool closed = false;
    while (cur < s.size()) {
      const char ch = s[cur++];
      if (ch == '\\') {
        if (cur < s.size()) {
          token.push_back(s[cur++]);
        }
        continue;
      }
      if (ch == '"') {
        closed = true;
        break;
      }
      token.push_back(ch);
    }
    if (!closed) {
      break;
    }
    pos = cur;
    if (!token.empty() && knownAssets.contains(token)) {
      onHit(token);
    }
  }
}

template <typename Callback>
void scanPropsForAssets(const std::map<std::string, schema::OpaqueJson> &props,
                        const std::unordered_set<std::string> &knownAssets, Callback &&onHit) {
  for (const auto &[key, val] : props) {
    (void)key;
    scanOpaqueJsonForAssetIds(val, knownAssets, onHit);
  }
}

struct UsageAccumulator {
  std::unordered_map<std::string, QStringList> usedByIds;
  std::unordered_map<std::string, QStringList> usedByLabels;
  std::unordered_map<std::string, std::unordered_set<QString>> seenIds;

  void add(const std::string &assetId, const QString &userId, const QString &userLabel) {
    if (assetId.empty() || userId.isEmpty()) {
      return;
    }
    if (seenIds[assetId].insert(userId).second) {
      usedByIds[assetId].push_back(userId);
      usedByLabels[assetId].push_back(userLabel.isEmpty() ? userId : userLabel);
    }
  }
};

} // namespace

namespace {
QVariantMap assetMap(const auto &row) {
  // content_type is "game/<kind>": never "folder", so NodeTool.Media treats every row as a file.
  return {
      {QStringLiteral("id"), row.itemId},
      {QStringLiteral("name"), row.name},
      {QStringLiteral("kind"), row.kind},
      {QStringLiteral("content_type"), QStringLiteral("game/") + row.kind},
      {QStringLiteral("thumb_url"), row.thumbnailUrl.toString()},
      {QStringLiteral("get_url"), row.fileUrl.toString()},
      {QStringLiteral("size"), row.sizeBytes},
  };
}
} // namespace

AssetBrowserModel::AssetBrowserModel(QObject *parent) : QAbstractListModel(parent) {}

QVariantMap AssetBrowserModel::get(const QString &itemId) const {
  const int row = indexOf(itemId);
  return row < 0 ? QVariantMap{} : assetMap(rows_[static_cast<std::size_t>(row)]);
}

int AssetBrowserModel::indexOf(const QString &itemId) const {
  if (itemId.isEmpty()) {
    return -1;
  }
  for (std::size_t i = 0; i < rows_.size(); ++i) {
    if (rows_[i].itemId == itemId) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

int AssetBrowserModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant AssetBrowserModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case NameRole:
    return row.name;
  case ItemIdRole:
    return row.itemId;
  case KindRole:
    return row.kind;
  case PathRole:
    return row.path;
  case FileUrlRole:
    return row.fileUrl;
  case ThumbnailUrlRole:
    return row.thumbnailUrl;
  case Digest12Role:
    return row.digest12;
  case SizeBytesRole:
    return row.sizeBytes;
  case UsageCountRole:
    return row.usageCount;
  case UsedByIdsRole:
    return row.usedByIds;
  case UsedBySummaryRole:
    return row.usedBySummary;
  case RowTabRole:
    return row.rowTab;
  case AssetRole:
    return assetMap(row);
  default:
    return {};
  }
}

QHash<int, QByteArray> AssetBrowserModel::roleNames() const {
  return {
      {ItemIdRole, QByteArrayLiteral("itemId")},
      {NameRole, QByteArrayLiteral("name")},
      {KindRole, QByteArrayLiteral("kind")},
      {PathRole, QByteArrayLiteral("path")},
      {FileUrlRole, QByteArrayLiteral("fileUrl")},
      {ThumbnailUrlRole, QByteArrayLiteral("thumbnailUrl")},
      {Digest12Role, QByteArrayLiteral("digest12")},
      {SizeBytesRole, QByteArrayLiteral("sizeBytes")},
      {UsageCountRole, QByteArrayLiteral("usageCount")},
      {UsedByIdsRole, QByteArrayLiteral("usedByIds")},
      {UsedBySummaryRole, QByteArrayLiteral("usedBySummary")},
      {RowTabRole, QByteArrayLiteral("rowTab")},
      {AssetRole, QByteArrayLiteral("asset")},
  };
}

void AssetBrowserModel::setActiveTab(const QString &tab) {
  QString normalized = tab.trimmed().toLower();
  if (normalized != QStringLiteral("assets") && normalized != QStringLiteral("prefabs") &&
      normalized != QStringLiteral("scenes")) {
    normalized = QStringLiteral("assets");
  }
  if (activeTab_ == normalized) {
    return;
  }
  activeTab_ = normalized;
  // Rows first, so a filterChanged listener reads the new rows.
  rebuildVisibleRows();
  emit filterChanged();
}

void AssetBrowserModel::setKindFilter(const QString &kind) {
  const QString normalized = kind.trimmed().toLower();
  if (kindFilter_ == normalized) {
    return;
  }
  kindFilter_ = normalized;
  // Rows first, so a filterChanged listener reads the new rows.
  rebuildVisibleRows();
  emit filterChanged();
}

void AssetBrowserModel::setSearchText(const QString &text) {
  if (searchText_ == text) {
    return;
  }
  searchText_ = text;
  // Rows first, so a filterChanged listener reads the new rows.
  rebuildVisibleRows();
  emit filterChanged();
}

std::map<std::string, std::string> AssetBrowserModel::resolvedAssetPaths() const {
  return resolvedAssetPaths_;
}

void AssetBrowserModel::sync(const schema::NativeGameDocument *doc,
                             const QString &documentDirPath) {
  if (doc == nullptr) {
    clear();
    return;
  }
  sync(*doc, documentDirPath);
}

void AssetBrowserModel::clear() {
  allAssets_.clear();
  allPrefabs_.clear();
  allScenes_.clear();
  resolvedAssetPaths_.clear();
  rebuildVisibleRows();
}

void AssetBrowserModel::sync(const schema::NativeGameDocument &doc,
                             const QString &documentDirPath) {
  allAssets_.clear();
  allPrefabs_.clear();
  allScenes_.clear();
  resolvedAssetPaths_.clear();

  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    std::unordered_set<std::string> knownAssets;
    knownAssets.reserve(doc3d->assets.size());
    for (const auto &asset : doc3d->assets) {
      knownAssets.insert(asset.id);
    }

    UsageAccumulator assetUsages;
    UsageAccumulator prefabUsages;
    std::unordered_set<std::string> hdriAssetIds;

    // Document-level HUD / UI font references.
    if (doc3d->ui.has_value()) {
      for (const auto &node : doc3d->ui->nodes) {
        if (const auto *textNode = std::get_if<schema::NativeGameUiTreeNodesItemText>(&node)) {
          if (textNode->fontId.has_value() && knownAssets.contains(*textNode->fontId)) {
            const QString id = QStringLiteral("ui:") + QString::fromStdString(textNode->id);
            assetUsages.add(*textNode->fontId, id, id);
          }
        }
      }
    }

    // Scene and entity references.
    allScenes_.reserve(doc3d->scenes.size());
    for (const auto &scene : doc3d->scenes) {
      std::set<std::string> sceneAssets;
      const QString sceneId = QString::fromStdString(scene.id);
      const QString sceneName = scene.name.empty() ? sceneId : QString::fromStdString(scene.name);

      if (scene.environment.has_value() && scene.environment->sky.has_value()) {
        if (const auto *opaqueSky = std::get_if<schema::OpaqueJson>(&*scene.environment->sky)) {
          scanOpaqueJsonForAssetIds(*opaqueSky, knownAssets, [&](const std::string &assetId) {
            hdriAssetIds.insert(assetId);
            sceneAssets.insert(assetId);
            const QString userId = QStringLiteral("scene:") + sceneId;
            assetUsages.add(assetId, userId, sceneName + QStringLiteral(" (sky)"));
          });
        }
      }

      for (const auto &entity : scene.entities) {
        const QString entityId = QString::fromStdString(entity.id);
        const QString entityLabel =
            entity.name.empty() ? entityId : QString::fromStdString(entity.name);
        auto hitAsset = [&](const std::string &assetId) {
          if (knownAssets.contains(assetId)) {
            sceneAssets.insert(assetId);
            assetUsages.add(assetId, entityId, entityLabel);
          }
        };

        if (entity.prefabId.has_value()) {
          prefabUsages.add(*entity.prefabId, entityId, entityLabel);
        }
        if (entity.visual.has_value()) {
          if (const auto *model = std::get_if<schema::NativeGameVisualModel>(&*entity.visual)) {
            hitAsset(model->assetId);
          }
        }
        if (entity.decal3d.has_value()) {
          hitAsset(entity.decal3d->assetId);
        }
        for (const auto &assetId : entity.assetIds) {
          hitAsset(assetId);
        }
        scanPropsForAssets(entity.props, knownAssets, hitAsset);
        for (const auto &behavior : entity.behaviors) {
          scanPropsForAssets(behavior.props, knownAssets, hitAsset);
        }
        for (const auto &ov : entity.prefabOverrides) {
          if (ov.assetIds.has_value()) {
            for (const auto &assetId : *ov.assetIds) {
              hitAsset(assetId);
            }
          }
          if (ov.props.has_value()) {
            scanPropsForAssets(*ov.props, knownAssets, hitAsset);
          }
          if (ov.behaviors.has_value()) {
            for (const auto &behavior : *ov.behaviors) {
              scanPropsForAssets(behavior.props, knownAssets, hitAsset);
            }
          }
        }
      }

      QStringList sceneAssetList;
      sceneAssetList.reserve(static_cast<qsizetype>(sceneAssets.size()));
      for (const auto &assetId : sceneAssets) {
        sceneAssetList.push_back(QString::fromStdString(assetId));
      }
      QString summary = QStringLiteral("%1 entities").arg(static_cast<int>(scene.entities.size()));
      if (!sceneAssetList.isEmpty()) {
        summary += QStringLiteral(" · %1 assets").arg(sceneAssetList.size());
      }
      allScenes_.push_back(Row{
          .rowKey = QStringLiteral("scene:") + sceneId,
          .itemId = sceneId,
          .name = sceneName,
          .kind = (scene.id == doc3d->initialSceneId) ? QStringLiteral("entry")
                                                      : QStringLiteral("scene"),
          .path = {},
          .fileUrl = {},
          .thumbnailUrl = {},
          .digest12 = {},
          .sizeBytes = static_cast<qint64>(scene.entities.size()),
          .usageCount = static_cast<int>(sceneAssetList.size()),
          .usedByIds = std::move(sceneAssetList),
          .usedBySummary = std::move(summary),
          .rowTab = QStringLiteral("scenes"),
      });
    }

    // Prefab definitions and references.
    allPrefabs_.reserve(doc3d->prefabs.size());
    for (const auto &prefab : doc3d->prefabs) {
      const QString prefabId = QString::fromStdString(prefab.id);
      const QString prefabName =
          prefab.name.empty() ? prefabId : QString::fromStdString(prefab.name);
      for (const auto &entity : prefab.entities) {
        const QString userId = QStringLiteral("prefab:") + prefabId + QLatin1Char('/') +
                               QString::fromStdString(entity.id);
        const QString userLabel = QStringLiteral("prefab:") + prefabName + QLatin1Char('/') +
                                  (entity.name.empty() ? QString::fromStdString(entity.id)
                                                       : QString::fromStdString(entity.name));
        auto hitAsset = [&](const std::string &assetId) {
          if (knownAssets.contains(assetId)) {
            assetUsages.add(assetId, userId, userLabel);
          }
        };
        if (entity.visual.has_value()) {
          if (const auto *model = std::get_if<schema::NativeGameVisualModel>(&*entity.visual)) {
            hitAsset(model->assetId);
          }
        }
        if (entity.decal3d.has_value()) {
          hitAsset(entity.decal3d->assetId);
        }
        for (const auto &assetId : entity.assetIds) {
          hitAsset(assetId);
        }
        scanPropsForAssets(entity.props, knownAssets, hitAsset);
        for (const auto &behavior : entity.behaviors) {
          scanPropsForAssets(behavior.props, knownAssets, hitAsset);
        }
      }

      const QStringList ids = prefabUsages.usedByIds[prefab.id];
      const QStringList labels = prefabUsages.usedByLabels[prefab.id];
      allPrefabs_.push_back(Row{
          .rowKey = QStringLiteral("prefab:") + prefabId,
          .itemId = prefabId,
          .name = prefabName,
          .kind = QStringLiteral("prefab"),
          .path = {},
          .fileUrl = {},
          .thumbnailUrl = {},
          .digest12 = {},
          .sizeBytes = static_cast<qint64>(prefab.entities.size()),
          .usageCount = static_cast<int>(ids.size()),
          .usedByIds = ids,
          .usedBySummary = formatSummary(labels),
          .rowTab = QStringLiteral("prefabs"),
      });
    }

    // Asset rows.
    allAssets_.reserve(doc3d->assets.size());
    for (const auto &asset : doc3d->assets) {
      const QString itemId = QString::fromStdString(asset.id);
      const QString kind = assetKindString(asset.kind, asset.path, hdriAssetIds.contains(asset.id));
      const QString resolvedPath = resolveLocalAssetPath(asset.path, documentDirPath);
      if (!resolvedPath.isEmpty()) {
        resolvedAssetPaths_[asset.id] = resolvedPath.toStdString();
      }
      const QUrl fileUrl = resolvedPath.isEmpty() ? QUrl{} : QUrl::fromLocalFile(resolvedPath);
      const QUrl thumbUrl = (kind == QStringLiteral("image"))
                                ? QUrl(QStringLiteral("image://game-assets/") +
                                       QString::fromUtf8(QUrl::toPercentEncoding(itemId)))
                                : QUrl{};
      const QStringList ids = assetUsages.usedByIds[asset.id];
      const QStringList labels = assetUsages.usedByLabels[asset.id];
      allAssets_.push_back(Row{
          .rowKey = QStringLiteral("asset:") + itemId,
          .itemId = itemId,
          .name = itemId,
          .kind = kind,
          .path = QString::fromStdString(asset.path),
          .fileUrl = fileUrl,
          .thumbnailUrl = thumbUrl,
          .digest12 = QString::fromStdString(asset.digest.substr(0, 12)),
          .sizeBytes = static_cast<qint64>(asset.size),
          .usageCount = static_cast<int>(ids.size()),
          .usedByIds = ids,
          .usedBySummary = formatSummary(labels),
          .rowTab = QStringLiteral("assets"),
      });
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    std::unordered_set<std::string> knownAssets;
    knownAssets.reserve(doc2d->assets.size());
    for (const auto &asset : doc2d->assets) {
      knownAssets.insert(asset.id);
    }

    UsageAccumulator assetUsages;
    UsageAccumulator prefabUsages;

    // Document-level 2D backgrounds.
    for (const auto &bg : doc2d->backgrounds) {
      if (knownAssets.contains(bg.assetId)) {
        const QString userId = QStringLiteral("background:") + QString::fromStdString(bg.id);
        assetUsages.add(bg.assetId, userId, userId);
      }
    }

    // Scene and entity references.
    allScenes_.reserve(doc2d->scenes.size());
    for (const auto &scene : doc2d->scenes) {
      std::set<std::string> sceneAssets;
      const QString sceneId = QString::fromStdString(scene.id);
      const QString sceneName = scene.name.empty() ? sceneId : QString::fromStdString(scene.name);

      if (scene.backgrounds.has_value()) {
        for (const auto &bg : *scene.backgrounds) {
          if (knownAssets.contains(bg.assetId)) {
            sceneAssets.insert(bg.assetId);
            const QString userId = QStringLiteral("scene:") + sceneId + QLatin1Char('/') +
                                   QString::fromStdString(bg.id);
            assetUsages.add(bg.assetId, userId, sceneName + QStringLiteral(" (bg)"));
          }
        }
      }

      for (const auto &entity : scene.entities) {
        const QString entityId = QString::fromStdString(entity.id);
        const QString entityLabel =
            entity.name.empty() ? entityId : QString::fromStdString(entity.name);
        auto hitAsset = [&](const std::string &assetId) {
          if (knownAssets.contains(assetId)) {
            sceneAssets.insert(assetId);
            assetUsages.add(assetId, entityId, entityLabel);
          }
        };

        if (entity.prefabId.has_value()) {
          prefabUsages.add(*entity.prefabId, entityId, entityLabel);
        }
        if (entity.sprite.has_value()) {
          hitAsset(entity.sprite->assetId);
        }
        if (entity.tilemap.has_value()) {
          hitAsset(entity.tilemap->assetId);
        }
        for (const auto &assetId : entity.assetIds) {
          hitAsset(assetId);
        }
        scanPropsForAssets(entity.props, knownAssets, hitAsset);
        for (const auto &behavior : entity.behaviors) {
          scanPropsForAssets(behavior.props, knownAssets, hitAsset);
        }
        for (const auto &ov : entity.prefabOverrides) {
          if (ov.assetIds.has_value()) {
            for (const auto &assetId : *ov.assetIds) {
              hitAsset(assetId);
            }
          }
          if (ov.props.has_value()) {
            scanPropsForAssets(*ov.props, knownAssets, hitAsset);
          }
          if (ov.behaviors.has_value()) {
            for (const auto &behavior : *ov.behaviors) {
              scanPropsForAssets(behavior.props, knownAssets, hitAsset);
            }
          }
        }
      }

      QStringList sceneAssetList;
      sceneAssetList.reserve(static_cast<qsizetype>(sceneAssets.size()));
      for (const auto &assetId : sceneAssets) {
        sceneAssetList.push_back(QString::fromStdString(assetId));
      }
      QString summary = QStringLiteral("%1 entities").arg(static_cast<int>(scene.entities.size()));
      if (!sceneAssetList.isEmpty()) {
        summary += QStringLiteral(" · %1 assets").arg(sceneAssetList.size());
      }
      allScenes_.push_back(Row{
          .rowKey = QStringLiteral("scene:") + sceneId,
          .itemId = sceneId,
          .name = sceneName,
          .kind = (scene.id == doc2d->initialSceneId) ? QStringLiteral("entry")
                                                      : QStringLiteral("scene"),
          .path = {},
          .fileUrl = {},
          .thumbnailUrl = {},
          .digest12 = {},
          .sizeBytes = static_cast<qint64>(scene.entities.size()),
          .usageCount = static_cast<int>(sceneAssetList.size()),
          .usedByIds = std::move(sceneAssetList),
          .usedBySummary = std::move(summary),
          .rowTab = QStringLiteral("scenes"),
      });
    }

    // Prefab definitions.
    allPrefabs_.reserve(doc2d->prefabs.size());
    for (const auto &prefab : doc2d->prefabs) {
      const QString prefabId = QString::fromStdString(prefab.id);
      const QString prefabName =
          prefab.name.empty() ? prefabId : QString::fromStdString(prefab.name);
      for (const auto &entity : prefab.entities) {
        const QString userId = QStringLiteral("prefab:") + prefabId + QLatin1Char('/') +
                               QString::fromStdString(entity.id);
        const QString userLabel = QStringLiteral("prefab:") + prefabName + QLatin1Char('/') +
                                  (entity.name.empty() ? QString::fromStdString(entity.id)
                                                       : QString::fromStdString(entity.name));
        auto hitAsset = [&](const std::string &assetId) {
          if (knownAssets.contains(assetId)) {
            assetUsages.add(assetId, userId, userLabel);
          }
        };
        if (entity.sprite.has_value()) {
          hitAsset(entity.sprite->assetId);
        }
        if (entity.tilemap.has_value()) {
          hitAsset(entity.tilemap->assetId);
        }
        for (const auto &assetId : entity.assetIds) {
          hitAsset(assetId);
        }
        scanPropsForAssets(entity.props, knownAssets, hitAsset);
        for (const auto &behavior : entity.behaviors) {
          scanPropsForAssets(behavior.props, knownAssets, hitAsset);
        }
      }

      const QStringList ids = prefabUsages.usedByIds[prefab.id];
      const QStringList labels = prefabUsages.usedByLabels[prefab.id];
      allPrefabs_.push_back(Row{
          .rowKey = QStringLiteral("prefab:") + prefabId,
          .itemId = prefabId,
          .name = prefabName,
          .kind = QStringLiteral("prefab"),
          .path = {},
          .fileUrl = {},
          .thumbnailUrl = {},
          .digest12 = {},
          .sizeBytes = static_cast<qint64>(prefab.entities.size()),
          .usageCount = static_cast<int>(ids.size()),
          .usedByIds = ids,
          .usedBySummary = formatSummary(labels),
          .rowTab = QStringLiteral("prefabs"),
      });
    }

    // Asset rows.
    allAssets_.reserve(doc2d->assets.size());
    for (const auto &asset : doc2d->assets) {
      const QString itemId = QString::fromStdString(asset.id);
      const QString kind = assetKindString(asset.kind, asset.path, false);
      const QString resolvedPath = resolveLocalAssetPath(asset.path, documentDirPath);
      if (!resolvedPath.isEmpty()) {
        resolvedAssetPaths_[asset.id] = resolvedPath.toStdString();
      }
      const QUrl fileUrl = resolvedPath.isEmpty() ? QUrl{} : QUrl::fromLocalFile(resolvedPath);
      const QUrl thumbUrl = (kind == QStringLiteral("image"))
                                ? QUrl(QStringLiteral("image://game-assets/") +
                                       QString::fromUtf8(QUrl::toPercentEncoding(itemId)))
                                : QUrl{};
      const QStringList ids = assetUsages.usedByIds[asset.id];
      const QStringList labels = assetUsages.usedByLabels[asset.id];
      allAssets_.push_back(Row{
          .rowKey = QStringLiteral("asset:") + itemId,
          .itemId = itemId,
          .name = itemId,
          .kind = kind,
          .path = QString::fromStdString(asset.path),
          .fileUrl = fileUrl,
          .thumbnailUrl = thumbUrl,
          .digest12 = QString::fromStdString(asset.digest.substr(0, 12)),
          .sizeBytes = static_cast<qint64>(asset.size),
          .usageCount = static_cast<int>(ids.size()),
          .usedByIds = ids,
          .usedBySummary = formatSummary(labels),
          .rowTab = QStringLiteral("assets"),
      });
    }
  }

  std::sort(allAssets_.begin(), allAssets_.end(),
            [](const Row &a, const Row &b) { return a.itemId < b.itemId; });
  std::sort(allPrefabs_.begin(), allPrefabs_.end(),
            [](const Row &a, const Row &b) { return a.itemId < b.itemId; });

  rebuildVisibleRows();
}

void AssetBrowserModel::rebuildVisibleRows() {
  const QString query = searchText_.trimmed();
  const bool hasQuery = !query.isEmpty();

  auto matchesSearch = [&](const Row &row) -> bool {
    if (!hasQuery) {
      return true;
    }
    if (row.itemId.contains(query, Qt::CaseInsensitive) ||
        row.name.contains(query, Qt::CaseInsensitive) ||
        row.path.contains(query, Qt::CaseInsensitive) ||
        row.digest12.startsWith(query, Qt::CaseInsensitive) ||
        row.kind.contains(query, Qt::CaseInsensitive) ||
        row.usedBySummary.contains(query, Qt::CaseInsensitive)) {
      return true;
    }
    for (const auto &userId : row.usedByIds) {
      if (userId.contains(query, Qt::CaseInsensitive)) {
        return true;
      }
    }
    return false;
  };

  std::vector<Row> filteredAssets;
  filteredAssets.reserve(allAssets_.size());
  for (const auto &row : allAssets_) {
    if (!kindFilter_.isEmpty() && row.kind != kindFilter_) {
      continue;
    }
    if (matchesSearch(row)) {
      filteredAssets.push_back(row);
    }
  }

  std::vector<Row> filteredPrefabs;
  filteredPrefabs.reserve(allPrefabs_.size());
  for (const auto &row : allPrefabs_) {
    if (matchesSearch(row)) {
      filteredPrefabs.push_back(row);
    }
  }

  std::vector<Row> filteredScenes;
  filteredScenes.reserve(allScenes_.size());
  for (const auto &row : allScenes_) {
    if (matchesSearch(row)) {
      filteredScenes.push_back(row);
    }
  }

  const int nextAssetsCount = static_cast<int>(filteredAssets.size());
  const int nextPrefabsCount = static_cast<int>(filteredPrefabs.size());
  const int nextScenesCount = static_cast<int>(filteredScenes.size());
  const bool countsChangedFlag = (assetsCount_ != nextAssetsCount) ||
                                 (prefabsCount_ != nextPrefabsCount) ||
                                 (scenesCount_ != nextScenesCount);

  assetsCount_ = nextAssetsCount;
  prefabsCount_ = nextPrefabsCount;
  scenesCount_ = nextScenesCount;

  if (activeTab_ == QStringLiteral("prefabs")) {
    applyDiff(std::move(filteredPrefabs));
  } else if (activeTab_ == QStringLiteral("scenes")) {
    applyDiff(std::move(filteredScenes));
  } else {
    applyDiff(std::move(filteredAssets));
  }

  if (countsChangedFlag) {
    emit countsChanged();
  }
}

void AssetBrowserModel::applyDiff(std::vector<Row> next) {
  const int oldCount = static_cast<int>(rows_.size());
  bool touched = false;
  // One revision step per diff, however many rows it changes.
  const auto bumpRevision = [this, &touched] {
    if (touched) {
      ++revision_;
      emit revisionChanged();
    }
  };

  auto emitIfChanged = [this, &touched](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    // The asset map holds id, name, kind, urls and size only.
    bool assetChanged = false;
    if (cur.itemId != target.itemId) {
      cur.itemId = target.itemId;
      changed.push_back(ItemIdRole);
      assetChanged = true;
    }
    if (cur.name != target.name) {
      cur.name = target.name;
      changed.push_back(NameRole);
      changed.push_back(Qt::DisplayRole);
      assetChanged = true;
    }
    if (cur.kind != target.kind) {
      cur.kind = target.kind;
      changed.push_back(KindRole);
      assetChanged = true;
    }
    if (cur.path != target.path) {
      cur.path = target.path;
      changed.push_back(PathRole);
    }
    if (cur.fileUrl != target.fileUrl) {
      cur.fileUrl = target.fileUrl;
      changed.push_back(FileUrlRole);
      assetChanged = true;
    }
    if (cur.thumbnailUrl != target.thumbnailUrl) {
      cur.thumbnailUrl = target.thumbnailUrl;
      changed.push_back(ThumbnailUrlRole);
      assetChanged = true;
    }
    if (cur.digest12 != target.digest12) {
      cur.digest12 = target.digest12;
      changed.push_back(Digest12Role);
    }
    if (cur.sizeBytes != target.sizeBytes) {
      cur.sizeBytes = target.sizeBytes;
      changed.push_back(SizeBytesRole);
      assetChanged = true;
    }
    if (cur.usageCount != target.usageCount) {
      cur.usageCount = target.usageCount;
      changed.push_back(UsageCountRole);
    }
    if (cur.usedByIds != target.usedByIds) {
      cur.usedByIds = target.usedByIds;
      changed.push_back(UsedByIdsRole);
    }
    if (cur.usedBySummary != target.usedBySummary) {
      cur.usedBySummary = target.usedBySummary;
      changed.push_back(UsedBySummaryRole);
    }
    if (cur.rowTab != target.rowTab) {
      cur.rowTab = target.rowTab;
      changed.push_back(RowTabRole);
    }
    if (!changed.isEmpty()) {
      if (assetChanged) {
        changed.push_back(AssetRole);
      }
      touched = true;
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  bool sameKeys = (rows_.size() == next.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].rowKey != next[i].rowKey) {
        sameKeys = false;
        break;
      }
    }
  }
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      emitIfChanged(static_cast<int>(i), rows_[i], next[i]);
    }
    bumpRevision();
    return;
  }

  std::unordered_set<QString> nextKeys;
  nextKeys.reserve(next.size());
  for (const auto &row : next) {
    nextKeys.insert(row.rowKey);
  }
  for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
    if (!nextKeys.contains(rows_[static_cast<std::size_t>(i)].rowKey)) {
      int start = i;
      while (start > 0 && !nextKeys.contains(rows_[static_cast<std::size_t>(start - 1)].rowKey)) {
        --start;
      }
      beginRemoveRows(QModelIndex(), start, i);
      rows_.erase(rows_.begin() + start, rows_.begin() + i + 1);
      endRemoveRows();
      touched = true;
      i = start;
    }
  }

  for (std::size_t i = 0; i < next.size(); ++i) {
    const int pos = static_cast<int>(i);
    if (i < rows_.size() && rows_[i].rowKey == next[i].rowKey) {
      emitIfChanged(pos, rows_[i], next[i]);
      continue;
    }
    int existing = -1;
    for (std::size_t j = i + 1; j < rows_.size(); ++j) {
      if (rows_[j].rowKey == next[i].rowKey) {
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
      touched = true;
      emitIfChanged(pos, rows_[i], next[i]);
    } else {
      beginInsertRows(QModelIndex(), pos, pos);
      rows_.insert(rows_.begin() + pos, next[i]);
      endInsertRows();
      touched = true;
    }
  }

  if (static_cast<int>(rows_.size()) != oldCount) {
    emit countChanged();
  }
  bumpRevision();
}

} // namespace nodetool::game
