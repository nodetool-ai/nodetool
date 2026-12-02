#include "EntityTreeModel.h"
#include <QList>
#include <functional>
#include <unordered_map>

namespace nodetool::game {
namespace {

bool isTemplateOnlyProps(const std::map<std::string, schema::OpaqueJson> &props) {
  const auto it = props.find("templateOnly");
  return it != props.end() && it->second.raw == "true";
}

void classify3dEntity(const schema::NativeGameEntity &entity,
                      const std::unordered_set<std::string> &assetIds,
                      const std::unordered_set<std::string> &prefabIds, QString &iconName,
                      QString &kindCaption, bool &hasError) {
  hasError = false;
  if (entity.prefabId.has_value() && !prefabIds.contains(*entity.prefabId)) {
    hasError = true;
  }
  if (entity.visual.has_value()) {
    if (const auto *model = std::get_if<schema::NativeGameVisualModel>(&*entity.visual)) {
      if (!assetIds.contains(model->assetId)) {
        hasError = true;
      }
    }
  }
  if (entity.decal3d.has_value() && !assetIds.contains(entity.decal3d->assetId)) {
    hasError = true;
  }

  if (entity.camera3d.has_value()) {
    iconName = QStringLiteral("videocam");
    kindCaption = QStringLiteral("Camera");
  } else if (entity.light3d.has_value()) {
    iconName = QStringLiteral("sunny");
    kindCaption = QStringLiteral("Light");
  } else if (entity.character.has_value()) {
    iconName = QStringLiteral("personOutline");
    kindCaption = QStringLiteral("Character");
  } else if (entity.particles.has_value()) {
    iconName = QStringLiteral("autoAwesome");
    kindCaption = QStringLiteral("Particles");
  } else if (entity.decal3d.has_value()) {
    iconName = QStringLiteral("image");
    kindCaption = QStringLiteral("Decal");
  } else if (entity.visual.has_value()) {
    iconName = QStringLiteral("viewInAr");
    kindCaption = std::holds_alternative<schema::NativeGameVisualModel>(*entity.visual)
                      ? QStringLiteral("Model")
                      : QStringLiteral("Primitive");
  } else if (entity.collider.has_value()) {
    iconName = QStringLiteral("layers");
    kindCaption = QStringLiteral("Collider");
  } else if (entity.body.has_value()) {
    iconName = QStringLiteral("layers");
    kindCaption = QStringLiteral("Body");
  } else if (entity.prefabId.has_value()) {
    iconName = QStringLiteral("categoryOutlined");
    kindCaption = QStringLiteral("Prefab");
  } else {
    iconName = QStringLiteral("layers");
    kindCaption = QStringLiteral("Empty");
  }
}

void classify2dEntity(const schema::NativeGame2dEntity &entity,
                      const std::unordered_set<std::string> &assetIds,
                      const std::unordered_set<std::string> &prefabIds, QString &iconName,
                      QString &kindCaption, bool &hasError) {
  hasError = false;
  if (entity.prefabId.has_value() && !prefabIds.contains(*entity.prefabId)) {
    hasError = true;
  }
  if (entity.sprite.has_value() && !assetIds.contains(entity.sprite->assetId)) {
    hasError = true;
  }
  if (entity.tilemap.has_value() && !assetIds.contains(entity.tilemap->assetId)) {
    hasError = true;
  }

  if (entity.camera2d.has_value()) {
    iconName = QStringLiteral("videocam");
    kindCaption = QStringLiteral("Camera");
  } else if (entity.light2d.has_value()) {
    iconName = QStringLiteral("sunny");
    kindCaption = QStringLiteral("Light");
  } else if (entity.tilemap.has_value()) {
    iconName = QStringLiteral("map");
    kindCaption = QStringLiteral("Tilemap");
  } else if (entity.sprite.has_value()) {
    iconName = QStringLiteral("image");
    kindCaption = QStringLiteral("Sprite");
  } else if (entity.collider2d.has_value()) {
    iconName = QStringLiteral("layers");
    kindCaption =
        entity.collider2d->sensor ? QStringLiteral("Trigger") : QStringLiteral("Collider");
  } else if (entity.body2d.has_value()) {
    iconName = QStringLiteral("layers");
    kindCaption = QStringLiteral("Body");
  } else if (entity.prefabId.has_value()) {
    iconName = QStringLiteral("categoryOutlined");
    kindCaption = QStringLiteral("Prefab");
  } else {
    iconName = QStringLiteral("layers");
    kindCaption = QStringLiteral("Empty");
  }
}

} // namespace

EntityTreeModel::EntityTreeModel(QObject *parent) : QAbstractListModel(parent) {}

int EntityTreeModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant EntityTreeModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case NameRole:
    return row.name;
  case EntityIdRole:
    return row.entityId;
  case ParentIdRole:
    return row.parentId;
  case DepthRole:
    return row.depth;
  case HasChildrenRole:
    return row.hasChildren;
  case ExpandedRole:
    return row.expanded;
  case SelectedRole:
    return row.selected;
  case IsPrefabRole:
    return row.isPrefab;
  case IconNameRole:
    return row.iconName;
  case KindCaptionRole:
    return row.kindCaption;
  case HasErrorRole:
    return row.hasError;
  case IsGroupHeaderRole:
    return row.isGroupHeader;
  default:
    return {};
  }
}

QHash<int, QByteArray> EntityTreeModel::roleNames() const {
  return {
      {EntityIdRole, QByteArrayLiteral("entityId")},
      {NameRole, QByteArrayLiteral("name")},
      {ParentIdRole, QByteArrayLiteral("parentId")},
      {DepthRole, QByteArrayLiteral("depth")},
      {HasChildrenRole, QByteArrayLiteral("hasChildren")},
      {ExpandedRole, QByteArrayLiteral("expanded")},
      {SelectedRole, QByteArrayLiteral("selected")},
      {IsPrefabRole, QByteArrayLiteral("isPrefab")},
      {IconNameRole, QByteArrayLiteral("iconName")},
      {KindCaptionRole, QByteArrayLiteral("kindCaption")},
      {HasErrorRole, QByteArrayLiteral("hasError")},
      {IsGroupHeaderRole, QByteArrayLiteral("isGroupHeader")},
  };
}

void EntityTreeModel::setFilterText(const QString &filterText) {
  if (filterText_ == filterText) {
    return;
  }
  filterText_ = filterText;
  emit filterTextChanged();
  rebuildVisibleRows();
}

void EntityTreeModel::toggleExpanded(const QString &entityId) {
  if (entityId.isEmpty()) {
    return;
  }
  if (collapsedIds_.contains(entityId)) {
    collapsedIds_.erase(entityId);
  } else {
    collapsedIds_.insert(entityId);
  }
  rebuildVisibleRows();
}

void EntityTreeModel::expandAll() {
  if (collapsedIds_.empty()) {
    return;
  }
  collapsedIds_.clear();
  rebuildVisibleRows();
}

void EntityTreeModel::collapseAll() {
  std::unordered_set<QString> nextCollapsed;
  for (const auto &node : sourceEntities_) {
    if (!node.parentId.isEmpty()) {
      nextCollapsed.insert(node.parentId);
    }
  }
  if (nextCollapsed == collapsedIds_) {
    return;
  }
  collapsedIds_ = std::move(nextCollapsed);
  rebuildVisibleRows();
}

int EntityTreeModel::rowForEntity(const QString &entityId) const {
  if (entityId.isEmpty()) {
    return -1;
  }
  for (std::size_t i = 0; i < rows_.size(); ++i) {
    if (!rows_[i].isGroupHeader && rows_[i].entityId == entityId) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

void EntityTreeModel::setSelectedIds(const QStringList &selectedIds) {
  selectedSet_.clear();
  for (const auto &id : selectedIds) {
    if (!id.isEmpty()) {
      selectedSet_.insert(id);
    }
  }
  for (std::size_t i = 0; i < rows_.size(); ++i) {
    const bool nowSelected = !rows_[i].isGroupHeader && selectedSet_.contains(rows_[i].entityId);
    if (rows_[i].selected != nowSelected) {
      rows_[i].selected = nowSelected;
      const QModelIndex idx = index(static_cast<int>(i), 0);
      emit dataChanged(idx, idx, {SelectedRole});
    }
  }
}

void EntityTreeModel::sync(const schema::NativeGameDocument *document, const QString &activeSceneId,
                           const QStringList &selectedIds) {
  selectedSet_.clear();
  for (const auto &id : selectedIds) {
    if (!id.isEmpty()) {
      selectedSet_.insert(id);
    }
  }

  sourceEntities_.clear();
  sourcePrefabs_.clear();

  if (document != nullptr) {
    const std::string targetScene = activeSceneId.toStdString();
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(document)) {
      std::unordered_set<std::string> assetIds;
      for (const auto &asset : doc3d->assets) {
        assetIds.insert(asset.id);
      }
      std::unordered_set<std::string> prefabIds;
      for (const auto &prefab : doc3d->prefabs) {
        prefabIds.insert(prefab.id);
      }
      const schema::NativeGameScene *scenePtr = nullptr;
      for (const auto &scene : doc3d->scenes) {
        if (scene.id == targetScene) {
          scenePtr = &scene;
          break;
        }
      }
      if (scenePtr == nullptr) {
        for (const auto &scene : doc3d->scenes) {
          if (scene.id == doc3d->initialSceneId) {
            scenePtr = &scene;
            break;
          }
        }
      }
      if (scenePtr == nullptr && !doc3d->scenes.empty()) {
        scenePtr = &doc3d->scenes.front();
      }
      if (scenePtr != nullptr) {
        for (const auto &entity : scenePtr->entities) {
          SourceNode node;
          node.entityId = QString::fromStdString(entity.id);
          node.name = entity.name.empty() ? node.entityId : QString::fromStdString(entity.name);
          node.parentId =
              entity.parentId.has_value() ? QString::fromStdString(*entity.parentId) : QString{};
          node.isTemplate = isTemplateOnlyProps(entity.props);
          node.isPrefab = entity.prefabId.has_value() || node.isTemplate;
          classify3dEntity(entity, assetIds, prefabIds, node.iconName, node.kindCaption,
                           node.hasError);
          if (node.isTemplate) {
            sourcePrefabs_.push_back(std::move(node));
          } else {
            sourceEntities_.push_back(std::move(node));
          }
        }
      }
      for (const auto &prefab : doc3d->prefabs) {
        SourceNode node;
        node.entityId = QString::fromStdString(prefab.id);
        node.name = prefab.name.empty() ? node.entityId : QString::fromStdString(prefab.name);
        node.isPrefab = true;
        node.isTemplate = true;
        node.iconName = QStringLiteral("categoryOutlined");
        node.kindCaption = QStringLiteral("Prefab");
        sourcePrefabs_.push_back(std::move(node));
      }
    } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(document)) {
      std::unordered_set<std::string> assetIds;
      for (const auto &asset : doc2d->assets) {
        assetIds.insert(asset.id);
      }
      std::unordered_set<std::string> prefabIds;
      for (const auto &prefab : doc2d->prefabs) {
        prefabIds.insert(prefab.id);
      }
      const schema::NativeGame2dScene *scenePtr = nullptr;
      for (const auto &scene : doc2d->scenes) {
        if (scene.id == targetScene) {
          scenePtr = &scene;
          break;
        }
      }
      if (scenePtr == nullptr) {
        for (const auto &scene : doc2d->scenes) {
          if (scene.id == doc2d->initialSceneId) {
            scenePtr = &scene;
            break;
          }
        }
      }
      if (scenePtr == nullptr && !doc2d->scenes.empty()) {
        scenePtr = &doc2d->scenes.front();
      }
      if (scenePtr != nullptr) {
        for (const auto &entity : scenePtr->entities) {
          SourceNode node;
          node.entityId = QString::fromStdString(entity.id);
          node.name = entity.name.empty() ? node.entityId : QString::fromStdString(entity.name);
          node.parentId =
              entity.parentId.has_value() ? QString::fromStdString(*entity.parentId) : QString{};
          node.isTemplate = isTemplateOnlyProps(entity.props);
          node.isPrefab = entity.prefabId.has_value() || node.isTemplate;
          classify2dEntity(entity, assetIds, prefabIds, node.iconName, node.kindCaption,
                           node.hasError);
          if (node.isTemplate) {
            sourcePrefabs_.push_back(std::move(node));
          } else {
            sourceEntities_.push_back(std::move(node));
          }
        }
      }
      for (const auto &prefab : doc2d->prefabs) {
        SourceNode node;
        node.entityId = QString::fromStdString(prefab.id);
        node.name = prefab.name.empty() ? node.entityId : QString::fromStdString(prefab.name);
        node.isPrefab = true;
        node.isTemplate = true;
        node.iconName = QStringLiteral("categoryOutlined");
        node.kindCaption = QStringLiteral("Prefab");
        sourcePrefabs_.push_back(std::move(node));
      }
    }
  }

  rebuildVisibleRows();
}

void EntityTreeModel::rebuildVisibleRows() {
  std::vector<Row> next;
  const QString filter = filterText_.trimmed();
  const bool filtering = !filter.isEmpty();

  auto matchesFilter = [&](const SourceNode &node) -> bool {
    if (!filtering) {
      return true;
    }
    return node.name.contains(filter, Qt::CaseInsensitive) ||
           node.entityId.contains(filter, Qt::CaseInsensitive);
  };

  // Build parent -> children map for scene entities with cycle & dangling-parent safety.
  std::unordered_map<QString, std::size_t> indexById;
  indexById.reserve(sourceEntities_.size());
  for (std::size_t i = 0; i < sourceEntities_.size(); ++i) {
    indexById.emplace(sourceEntities_[i].entityId, i);
  }

  std::vector<std::vector<std::size_t>> children(sourceEntities_.size());
  std::vector<std::size_t> roots;
  std::vector<bool> nodeError(sourceEntities_.size(), false);

  for (std::size_t i = 0; i < sourceEntities_.size(); ++i) {
    nodeError[i] = sourceEntities_[i].hasError;
    const QString &pid = sourceEntities_[i].parentId;
    if (pid.isEmpty()) {
      roots.push_back(i);
      continue;
    }
    const auto parentIt = indexById.find(pid);
    if (parentIt == indexById.end()) {
      nodeError[i] = true;
      roots.push_back(i);
      continue;
    }
    // Cycle check: walk ancestors from parentIt->second.
    bool cyclic = false;
    std::unordered_set<std::size_t> seen;
    seen.insert(i);
    std::size_t cur = parentIt->second;
    while (true) {
      if (!seen.insert(cur).second) {
        cyclic = true;
        break;
      }
      const QString &up = sourceEntities_[cur].parentId;
      if (up.isEmpty()) {
        break;
      }
      const auto upIt = indexById.find(up);
      if (upIt == indexById.end()) {
        break;
      }
      cur = upIt->second;
    }
    if (cyclic) {
      nodeError[i] = true;
      roots.push_back(i);
    } else {
      children[parentIt->second].push_back(i);
    }
  }

  // Compute filter visibility (node matches OR any descendant matches).
  std::vector<bool> visible(sourceEntities_.size(), !filtering);
  std::vector<bool> ancestorOfMatch(sourceEntities_.size(), false);
  if (filtering) {
    std::function<bool(std::size_t)> markVisible = [&](std::size_t idx) -> bool {
      bool selfMatch = matchesFilter(sourceEntities_[idx]);
      bool childMatch = false;
      for (const std::size_t childIdx : children[idx]) {
        if (markVisible(childIdx)) {
          childMatch = true;
        }
      }
      ancestorOfMatch[idx] = childMatch;
      visible[idx] = selfMatch || childMatch;
      return visible[idx];
    };
    for (const std::size_t rootIdx : roots) {
      markVisible(rootIdx);
    }
  }

  // Collect Entities group rows.
  std::vector<Row> entityRows;
  std::function<void(std::size_t, int)> appendSubtree = [&](std::size_t idx, int depth) {
    if (!visible[idx]) {
      return;
    }
    const auto &node = sourceEntities_[idx];
    bool hasVisibleChildren = false;
    for (const std::size_t childIdx : children[idx]) {
      if (visible[childIdx]) {
        hasVisibleChildren = true;
        break;
      }
    }
    const bool isExpanded =
        (filtering && ancestorOfMatch[idx]) || !collapsedIds_.contains(node.entityId);
    entityRows.push_back(Row{
        .rowKey = QStringLiteral("ent:") + node.entityId,
        .entityId = node.entityId,
        .name = node.name,
        .parentId = node.parentId,
        .depth = depth,
        .hasChildren = !children[idx].empty(),
        .expanded = isExpanded,
        .selected = selectedSet_.contains(node.entityId),
        .isPrefab = node.isPrefab,
        .iconName = node.iconName,
        .kindCaption = node.kindCaption,
        .hasError = nodeError[idx],
        .isGroupHeader = false,
    });
    if (hasVisibleChildren && isExpanded) {
      for (const std::size_t childIdx : children[idx]) {
        appendSubtree(childIdx, depth + 1);
      }
    }
  };

  const QString entitiesGroupId = QStringLiteral("group:entities");
  const bool entitiesGroupExpanded = filtering || !collapsedIds_.contains(entitiesGroupId);
  if (!sourceEntities_.empty()) {
    for (const std::size_t rootIdx : roots) {
      appendSubtree(rootIdx, 0);
    }
    if (!filtering || !entityRows.empty()) {
      next.push_back(Row{
          .rowKey = QStringLiteral("hdr:entities"),
          .entityId = entitiesGroupId,
          .name = QStringLiteral("Entities"),
          .parentId = {},
          .depth = 0,
          .hasChildren = !entityRows.empty(),
          .expanded = entitiesGroupExpanded,
          .selected = false,
          .isPrefab = false,
          .iconName = QStringLiteral("layers"),
          .kindCaption = QString::number(sourceEntities_.size()),
          .hasError = false,
          .isGroupHeader = true,
      });
      if (entitiesGroupExpanded) {
        for (auto &row : entityRows) {
          next.push_back(std::move(row));
        }
      }
    }
  }

  // Collect Prefabs group rows.
  std::vector<Row> prefabRows;
  for (const auto &node : sourcePrefabs_) {
    if (!matchesFilter(node)) {
      continue;
    }
    prefabRows.push_back(Row{
        .rowKey = QStringLiteral("pfb:") + node.entityId,
        .entityId = node.entityId,
        .name = node.name,
        .parentId = node.parentId,
        .depth = 0,
        .hasChildren = false,
        .expanded = true,
        .selected = selectedSet_.contains(node.entityId),
        .isPrefab = true,
        .iconName = node.iconName,
        .kindCaption = node.kindCaption,
        .hasError = node.hasError,
        .isGroupHeader = false,
    });
  }

  const QString prefabsGroupId = QStringLiteral("group:prefabs");
  const bool prefabsGroupExpanded = filtering || !collapsedIds_.contains(prefabsGroupId);
  if (!sourcePrefabs_.empty() && (!filtering || !prefabRows.empty())) {
    next.push_back(Row{
        .rowKey = QStringLiteral("hdr:prefabs"),
        .entityId = prefabsGroupId,
        .name = QStringLiteral("Prefabs"),
        .parentId = {},
        .depth = 0,
        .hasChildren = !prefabRows.empty(),
        .expanded = prefabsGroupExpanded,
        .selected = false,
        .isPrefab = true,
        .iconName = QStringLiteral("categoryOutlined"),
        .kindCaption = QString::number(sourcePrefabs_.size()),
        .hasError = false,
        .isGroupHeader = true,
    });
    if (prefabsGroupExpanded) {
      for (auto &row : prefabRows) {
        next.push_back(std::move(row));
      }
    }
  }

  applyDiff(std::move(next));
}

void EntityTreeModel::applyDiff(std::vector<Row> next) {
  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.entityId != target.entityId) {
      cur.entityId = target.entityId;
      changed.push_back(EntityIdRole);
    }
    if (cur.name != target.name) {
      cur.name = target.name;
      changed.push_back(NameRole);
      changed.push_back(Qt::DisplayRole);
    }
    if (cur.parentId != target.parentId) {
      cur.parentId = target.parentId;
      changed.push_back(ParentIdRole);
    }
    if (cur.depth != target.depth) {
      cur.depth = target.depth;
      changed.push_back(DepthRole);
    }
    if (cur.hasChildren != target.hasChildren) {
      cur.hasChildren = target.hasChildren;
      changed.push_back(HasChildrenRole);
    }
    if (cur.expanded != target.expanded) {
      cur.expanded = target.expanded;
      changed.push_back(ExpandedRole);
    }
    if (cur.selected != target.selected) {
      cur.selected = target.selected;
      changed.push_back(SelectedRole);
    }
    if (cur.isPrefab != target.isPrefab) {
      cur.isPrefab = target.isPrefab;
      changed.push_back(IsPrefabRole);
    }
    if (cur.iconName != target.iconName) {
      cur.iconName = target.iconName;
      changed.push_back(IconNameRole);
    }
    if (cur.kindCaption != target.kindCaption) {
      cur.kindCaption = target.kindCaption;
      changed.push_back(KindCaptionRole);
    }
    if (cur.hasError != target.hasError) {
      cur.hasError = target.hasError;
      changed.push_back(HasErrorRole);
    }
    if (cur.isGroupHeader != target.isGroupHeader) {
      cur.isGroupHeader = target.isGroupHeader;
      changed.push_back(IsGroupHeaderRole);
    }
    if (!changed.isEmpty()) {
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
