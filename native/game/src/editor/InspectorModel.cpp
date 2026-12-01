#include "InspectorModel.h"
#include "NativeGameComponents.h"
#include "NativeGameReflection.h"
#include <QColor>
#include <QList>
#include <algorithm>
#include <cmath>
#include <unordered_set>

namespace nodetool::game {
namespace {

QString qstringFromView(std::string_view sv) {
  return QString::fromUtf8(sv.data(), static_cast<qsizetype>(sv.size()));
}

QString hexFromRgba(const std::array<double, 4> &rgba) {
  const auto clamp01 = [](double v) { return std::isfinite(v) ? std::clamp(v, 0.0, 1.0) : 0.0; };
  const QColor color =
      QColor::fromRgbF(static_cast<float>(clamp01(rgba[0])), static_cast<float>(clamp01(rgba[1])),
                       static_cast<float>(clamp01(rgba[2])), static_cast<float>(clamp01(rgba[3])));
  return color.name(QColor::HexRgb);
}

const schema::reflect::FieldMeta *
findFieldMeta(const std::optional<schema::reflect::StructMeta> &meta,
              std::string_view jsonKey) noexcept {
  if (!meta) {
    return nullptr;
  }
  for (const auto &field : meta->fields) {
    if (field.jsonKey == jsonKey) {
      return &field;
    }
  }
  return nullptr;
}

QStringList variantOptionsFromMeta(const std::optional<schema::reflect::VariantMeta> &meta) {
  QStringList out;
  if (!meta) {
    return out;
  }
  for (const auto &opt : meta->options) {
    for (const auto disc : opt.discriminatorValues) {
      out.push_back(qstringFromView(disc));
    }
  }
  return out;
}

QStringList enumOptionsFromField(const schema::reflect::FieldMeta *field) {
  QStringList out;
  if (field == nullptr) {
    return out;
  }
  for (const auto sv : field->enumValues) {
    out.push_back(qstringFromView(sv));
  }
  return out;
}

std::optional<InspectorModel::AuthoredEntity>
findEntityInDocument(const schema::NativeGameDocument &document, const QString &activeSceneId,
                     const QString &entityId) {
  const std::string targetScene = activeSceneId.toStdString();
  const std::string targetEntity = entityId.toStdString();
  if (targetEntity.empty()) {
    return std::nullopt;
  }
  auto searchScenes =
      [&](const auto &scenes,
          const std::string &initialSceneId) -> std::optional<InspectorModel::AuthoredEntity> {
    const auto searchOne =
        [&](const std::string &sceneId) -> std::optional<InspectorModel::AuthoredEntity> {
      for (const auto &scene : scenes) {
        if (scene.id != sceneId) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (entity.id == targetEntity) {
            return InspectorModel::AuthoredEntity{entity};
          }
        }
      }
      return std::nullopt;
    };
    if (!targetScene.empty()) {
      if (auto found = searchOne(targetScene)) {
        return found;
      }
    }
    if (!initialSceneId.empty() && initialSceneId != targetScene) {
      if (auto found = searchOne(initialSceneId)) {
        return found;
      }
    }
    for (const auto &scene : scenes) {
      for (const auto &entity : scene.entities) {
        if (entity.id == targetEntity) {
          return InspectorModel::AuthoredEntity{entity};
        }
      }
    }
    return std::nullopt;
  };

  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document)) {
    return searchScenes(doc3d->scenes, doc3d->initialSceneId);
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document)) {
    return searchScenes(doc2d->scenes, doc2d->initialSceneId);
  }
  return std::nullopt;
}

} // namespace

InspectorModel::InspectorModel(QObject *parent) : QAbstractListModel(parent) {}

int InspectorModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant InspectorModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case DisplayNameRole:
    return row.displayName;
  case RowKindRole:
    return row.rowKind;
  case RowKeyRole:
    return row.rowKey;
  case ComponentKeyRole:
    return row.componentKey;
  case RemovableRole:
    return row.removable;
  case ExpandedRole:
    return row.expanded;
  case DiscriminatorFieldRole:
    return row.discriminatorField;
  case ActiveVariantRole:
    return row.activeVariant;
  case VariantOptionsRole:
    return row.variantOptions;
  case FieldPathRole:
    return row.fieldPath;
  case LabelRole:
    return row.label;
  case ValueKindRole:
    return row.valueKind;
  case BoolValueRole:
    return row.boolValue;
  case IntValueRole:
    return row.intValue;
  case DoubleValueRole:
    return row.doubleValue;
  case StringValueRole:
    return row.stringValue;
  case VecXRole:
    return row.vecX;
  case VecYRole:
    return row.vecY;
  case VecZRole:
    return row.vecZ;
  case VecWRole:
    return row.vecW;
  case EnumOptionsRole:
    return row.enumOptions;
  case HasMinRole:
    return row.hasMin;
  case MinValueRole:
    return row.minValue;
  case HasMaxRole:
    return row.hasMax;
  case MaxValueRole:
    return row.maxValue;
  case ReadOnlyRole:
    return row.readOnly;
  case CustomWidgetRole:
    return row.customWidget;
  default:
    return {};
  }
}

QHash<int, QByteArray> InspectorModel::roleNames() const {
  return {
      {RowKindRole, QByteArrayLiteral("rowKind")},
      {RowKeyRole, QByteArrayLiteral("rowKey")},
      {ComponentKeyRole, QByteArrayLiteral("componentKey")},
      {DisplayNameRole, QByteArrayLiteral("displayName")},
      {RemovableRole, QByteArrayLiteral("removable")},
      {ExpandedRole, QByteArrayLiteral("expanded")},
      {DiscriminatorFieldRole, QByteArrayLiteral("discriminatorField")},
      {ActiveVariantRole, QByteArrayLiteral("activeVariant")},
      {VariantOptionsRole, QByteArrayLiteral("variantOptions")},
      {FieldPathRole, QByteArrayLiteral("fieldPath")},
      {LabelRole, QByteArrayLiteral("label")},
      {ValueKindRole, QByteArrayLiteral("valueKind")},
      {BoolValueRole, QByteArrayLiteral("boolValue")},
      {IntValueRole, QByteArrayLiteral("intValue")},
      {DoubleValueRole, QByteArrayLiteral("doubleValue")},
      {StringValueRole, QByteArrayLiteral("stringValue")},
      {VecXRole, QByteArrayLiteral("vecX")},
      {VecYRole, QByteArrayLiteral("vecY")},
      {VecZRole, QByteArrayLiteral("vecZ")},
      {VecWRole, QByteArrayLiteral("vecW")},
      {EnumOptionsRole, QByteArrayLiteral("enumOptions")},
      {HasMinRole, QByteArrayLiteral("hasMin")},
      {MinValueRole, QByteArrayLiteral("minValue")},
      {HasMaxRole, QByteArrayLiteral("hasMax")},
      {MaxValueRole, QByteArrayLiteral("maxValue")},
      {ReadOnlyRole, QByteArrayLiteral("readOnly")},
      {CustomWidgetRole, QByteArrayLiteral("customWidget")},
  };
}

void InspectorModel::toggleComponentExpanded(const QString &componentKey) {
  if (componentKey.isEmpty()) {
    return;
  }
  if (collapsedComponents_.contains(componentKey)) {
    collapsedComponents_.erase(componentKey);
  } else {
    collapsedComponents_.insert(componentKey);
  }
  if (currentEntity_.has_value()) {
    applyDiff(buildRows(*currentEntity_));
  }
}

bool InspectorModel::isComponentExpanded(const QString &componentKey) const {
  return !collapsedComponents_.contains(componentKey);
}

void InspectorModel::sync(const schema::NativeGameDocument *document, const QString &activeSceneId,
                          const QString &entityId, const AuthoredEntity *overrideEntity) {
  if (overrideEntity != nullptr) {
    refreshValues(*overrideEntity);
    return;
  }
  if (document == nullptr || entityId.isEmpty()) {
    clear();
    return;
  }
  const auto found = findEntityInDocument(*document, activeSceneId, entityId);
  if (!found.has_value()) {
    clear();
    return;
  }
  currentEntity_ = *found;
  applyDiff(buildRows(*currentEntity_));
}

void InspectorModel::refreshValues(const AuthoredEntity &entity) {
  currentEntity_ = entity;
  applyDiff(buildRows(*currentEntity_));
}

void InspectorModel::clear() {
  currentEntity_.reset();
  applyDiff({});
}

std::vector<InspectorModel::Row> InspectorModel::buildRows(const AuthoredEntity &entity) const {
  using schema::components::AuthoredComponentId;
  using schema::components::ComponentDescriptor;
  using schema::components::ComponentFlags;
  using schema::components::findAuthoredComponentById;
  using schema::components::hasFlag;

  std::vector<Row> out;

  auto applyFieldConstraints = [](Row &row, const schema::reflect::FieldMeta *meta) {
    if (meta == nullptr) {
      return;
    }
    row.hasMin = meta->hasMin;
    row.minValue = meta->minValue;
    row.hasMax = meta->hasMax;
    row.maxValue = meta->maxValue;
    if (!meta->enumValues.empty()) {
      row.enumOptions = enumOptionsFromField(meta);
    }
  };

  auto makeBaseField = [&](const QString &compKey, const QString &fieldPath, const QString &label,
                           const QString &valueKind,
                           const schema::reflect::FieldMeta *meta = nullptr) {
    Row r;
    r.rowKind = FieldRow;
    r.rowKey = QStringLiteral("field:") + (compKey.isEmpty() ? QStringLiteral("entity") : compKey) +
               QStringLiteral("/") + fieldPath;
    r.componentKey = compKey;
    r.fieldPath = fieldPath;
    r.label = label;
    r.displayName = label;
    r.valueKind = valueKind;
    applyFieldConstraints(r, meta);
    return r;
  };

  auto addBool = [&](const QString &compKey, const QString &path, const QString &label, bool val,
                     const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("bool"), meta);
    r.boolValue = val;
    out.push_back(std::move(r));
  };
  auto addInt = [&](const QString &compKey, const QString &path, const QString &label, int64_t val,
                    const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("int"), meta);
    r.intValue = static_cast<int>(val);
    r.doubleValue = static_cast<double>(val);
    out.push_back(std::move(r));
  };
  auto addDouble = [&](const QString &compKey, const QString &path, const QString &label,
                       double val, const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("double"), meta);
    r.doubleValue = val;
    out.push_back(std::move(r));
  };
  auto addString = [&](const QString &compKey, const QString &path, const QString &label,
                       const QString &val, const QString &kind = QStringLiteral("string"),
                       const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, kind, meta);
    r.stringValue = val;
    out.push_back(std::move(r));
  };
  auto addEnum = [&](const QString &compKey, const QString &path, const QString &label,
                     const QString &val, const schema::reflect::FieldMeta *meta) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("enum"), meta);
    r.stringValue = val;
    out.push_back(std::move(r));
  };
  auto addVec2 = [&](const QString &compKey, const QString &path, const QString &label, double x,
                     double y, const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("vec2"), meta);
    r.vecX = x;
    r.vecY = y;
    out.push_back(std::move(r));
  };
  auto addVec3 = [&](const QString &compKey, const QString &path, const QString &label,
                     const std::array<double, 3> &v,
                     const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("vec3"), meta);
    r.vecX = v[0];
    r.vecY = v[1];
    r.vecZ = v[2];
    out.push_back(std::move(r));
  };
  auto addQuat = [&](const QString &compKey, const QString &path, const QString &label,
                     const std::array<double, 4> &q,
                     const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("quat"), meta);
    r.vecX = q[0];
    r.vecY = q[1];
    r.vecZ = q[2];
    r.vecW = q[3];
    out.push_back(std::move(r));
  };
  auto addColorRgba = [&](const QString &compKey, const QString &path, const QString &label,
                          const std::array<double, 4> &c,
                          const schema::reflect::FieldMeta *meta = nullptr) {
    Row r = makeBaseField(compKey, path, label, QStringLiteral("color"), meta);
    r.stringValue = hexFromRgba(c);
    r.vecX = c[0];
    r.vecY = c[1];
    r.vecZ = c[2];
    r.vecW = c[3];
    out.push_back(std::move(r));
  };

  auto addComponentHeader = [&](AuthoredComponentId id, const QString &activeVariant = {},
                                const QString &discriminatorField = {},
                                const QStringList &variantOptions = {}) -> bool {
    const ComponentDescriptor *desc = findAuthoredComponentById(id);
    if (desc == nullptr) {
      return false;
    }
    const QString compKey = qstringFromView(desc->key);
    const bool expanded = !collapsedComponents_.contains(compKey);
    Row hdr;
    hdr.rowKind = ComponentHeaderRow;
    hdr.rowKey = QStringLiteral("comp:") + compKey;
    hdr.componentKey = compKey;
    hdr.displayName = qstringFromView(desc->displayName);
    hdr.label = hdr.displayName;
    hdr.removable = hasFlag(desc->flags, ComponentFlags::Removable);
    hdr.expanded = expanded;
    hdr.customWidget = hasFlag(desc->flags, ComponentFlags::CustomWidget);
    hdr.activeVariant = activeVariant;
    hdr.discriminatorField = discriminatorField;
    hdr.variantOptions = variantOptions;
    out.push_back(std::move(hdr));
    return expanded;
  };

  auto addCustomNotice = [&](AuthoredComponentId id, const QString &summary) {
    const ComponentDescriptor *desc = findAuthoredComponentById(id);
    if (desc == nullptr) {
      return;
    }
    const QString compKey = qstringFromView(desc->key);
    Row row;
    row.rowKind = CustomNoticeRow;
    row.rowKey = QStringLiteral("notice:") + compKey;
    row.componentKey = compKey;
    row.displayName = qstringFromView(desc->displayName);
    row.label = summary;
    row.stringValue = summary;
    row.readOnly = true;
    row.customWidget = true;
    out.push_back(std::move(row));
  };

  auto appendGameplay = [&](const schema::NativeGameGameplay &gp) {
    if (!addComponentHeader(AuthoredComponentId::Gameplay)) {
      return;
    }
    const auto meta = schema::reflect::findStructMeta("NativeGameGameplay");
    const QString key = QStringLiteral("gameplay");
    addDouble(key, QStringLiteral("health"), QStringLiteral("Health"), gp.health,
              findFieldMeta(meta, "health"));
    addDouble(key, QStringLiteral("scoreValue"), QStringLiteral("Score Value"), gp.scoreValue,
              findFieldMeta(meta, "scoreValue"));
    addBool(key, QStringLiteral("collectible"), QStringLiteral("Collectible"), gp.collectible,
            findFieldMeta(meta, "collectible"));
    if (gp.lifetimeTicks.has_value()) {
      addInt(key, QStringLiteral("lifetimeTicks"), QStringLiteral("Lifetime Ticks"),
             *gp.lifetimeTicks, findFieldMeta(meta, "lifetimeTicks"));
    }
  };

  auto appendSharedCustom = [&](const auto &e) {
    if (!e.props.empty()) {
      if (addComponentHeader(AuthoredComponentId::Props)) {
        addCustomNotice(AuthoredComponentId::Props,
                        QStringLiteral("%1 custom prop(s) — edit in JSON view")
                            .arg(static_cast<int>(e.props.size())));
      }
    }
    if (!e.assetIds.empty()) {
      if (addComponentHeader(AuthoredComponentId::AssetRefs)) {
        addCustomNotice(
            AuthoredComponentId::AssetRefs,
            QStringLiteral("%1 referenced asset(s)").arg(static_cast<int>(e.assetIds.size())));
      }
    }
    if (!e.behaviors.empty()) {
      if (addComponentHeader(AuthoredComponentId::Behaviors)) {
        QStringList scriptIds;
        for (const auto &b : e.behaviors) {
          scriptIds.push_back(QString::fromStdString(b.scriptId));
        }
        addCustomNotice(AuthoredComponentId::Behaviors,
                        QStringLiteral("%1 behavior(s): %2")
                            .arg(static_cast<int>(e.behaviors.size()))
                            .arg(scriptIds.join(QStringLiteral(", "))));
      }
    }
    if (e.prefabId.has_value()) {
      if (addComponentHeader(AuthoredComponentId::PrefabInstance)) {
        addCustomNotice(
            AuthoredComponentId::PrefabInstance,
            QStringLiteral("Instance of prefab '%1'").arg(QString::fromStdString(*e.prefabId)));
      }
    }
  };

  if (const auto *e3d = std::get_if<schema::NativeGameEntity>(&entity)) {
    // Entity header + parent ref
    Row header;
    header.rowKind = EntityHeaderRow;
    header.rowKey = QStringLiteral("entity:header");
    header.displayName = QString::fromStdString(e3d->name);
    header.stringValue = QString::fromStdString(e3d->id);
    header.label = e3d->parentId.has_value() ? QString::fromStdString(*e3d->parentId) : QString{};
    header.fieldPath = QStringLiteral("name");
    header.expanded = true;
    out.push_back(std::move(header));

    addString(QString{}, QStringLiteral("parentId"), QStringLiteral("Parent"),
              e3d->parentId.has_value() ? QString::fromStdString(*e3d->parentId) : QString{},
              QStringLiteral("entityRef"));

    // Transform 3D
    if (addComponentHeader(AuthoredComponentId::Transform3D)) {
      const auto meta = schema::reflect::findStructMeta("NativeGameTransform");
      const QString key = QStringLiteral("transform");
      addVec3(key, QStringLiteral("position"), QStringLiteral("Position"), e3d->transform.position,
              findFieldMeta(meta, "position"));
      addQuat(key, QStringLiteral("rotation"), QStringLiteral("Rotation"), e3d->transform.rotation,
              findFieldMeta(meta, "rotation"));
      addVec3(key, QStringLiteral("scale"), QStringLiteral("Scale"), e3d->transform.scale,
              findFieldMeta(meta, "scale"));
    }

    // Body 3D
    if (e3d->body.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Body3D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGameBody");
        const QString key = QStringLiteral("body");
        addEnum(key, QStringLiteral("type"), QStringLiteral("Type"),
                qstringFromView(schema::toJsonString(e3d->body->type)),
                findFieldMeta(meta, "type"));
        addDouble(key, QStringLiteral("mass"), QStringLiteral("Mass"), e3d->body->mass,
                  findFieldMeta(meta, "mass"));
        addVec3(key, QStringLiteral("velocity"), QStringLiteral("Velocity"), e3d->body->velocity,
                findFieldMeta(meta, "velocity"));
      }
    }

    // Collider 3D (Variant)
    if (e3d->collider.has_value()) {
      const auto variantMeta = schema::reflect::findVariantMeta("NativeGameCollider");
      const QStringList variantOpts = variantOptionsFromMeta(variantMeta);
      const QString discField =
          variantMeta ? qstringFromView(variantMeta->discriminatorField) : QStringLiteral("shape");
      if (const auto *prim = std::get_if<schema::NativeGameColliderOption0>(&*e3d->collider)) {
        const QString activeVar = qstringFromView(schema::toJsonString(prim->shape));
        if (addComponentHeader(AuthoredComponentId::Collider3D, activeVar, discField,
                               variantOpts)) {
          const auto meta = schema::reflect::findStructMeta("NativeGameColliderOption0");
          const QString key = QStringLiteral("collider");
          addVec3(key, QStringLiteral("halfExtents"), QStringLiteral("Half Extents"),
                  prim->halfExtents, findFieldMeta(meta, "halfExtents"));
          addDouble(key, QStringLiteral("radius"), QStringLiteral("Radius"), prim->radius,
                    findFieldMeta(meta, "radius"));
          addDouble(key, QStringLiteral("halfHeight"), QStringLiteral("Half Height"),
                    prim->halfHeight, findFieldMeta(meta, "halfHeight"));
          addBool(key, QStringLiteral("sensor"), QStringLiteral("Sensor"), prim->sensor,
                  findFieldMeta(meta, "sensor"));
          addInt(key, QStringLiteral("layer"), QStringLiteral("Layer"), prim->layer,
                 findFieldMeta(meta, "layer"));
          addInt(key, QStringLiteral("mask"), QStringLiteral("Mask"), prim->mask,
                 findFieldMeta(meta, "mask"));
        }
      } else if (const auto *mesh =
                     std::get_if<schema::NativeGameColliderOption1>(&*e3d->collider)) {
        if (addComponentHeader(AuthoredComponentId::Collider3D, QStringLiteral("mesh"), discField,
                               variantOpts)) {
          const auto meta = schema::reflect::findStructMeta("NativeGameColliderOption1");
          const QString key = QStringLiteral("collider");
          addBool(key, QStringLiteral("sensor"), QStringLiteral("Sensor"), mesh->sensor,
                  findFieldMeta(meta, "sensor"));
          addInt(key, QStringLiteral("layer"), QStringLiteral("Layer"), mesh->layer,
                 findFieldMeta(meta, "layer"));
          addInt(key, QStringLiteral("mask"), QStringLiteral("Mask"), mesh->mask,
                 findFieldMeta(meta, "mask"));
        }
      }
    }

    // Character 3D
    if (e3d->character.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Character3D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGameCharacter");
        const QString key = QStringLiteral("character");
        addDouble(key, QStringLiteral("speed"), QStringLiteral("Speed"), e3d->character->speed,
                  findFieldMeta(meta, "speed"));
        addDouble(key, QStringLiteral("jumpSpeed"), QStringLiteral("Jump Speed"),
                  e3d->character->jumpSpeed, findFieldMeta(meta, "jumpSpeed"));
        addDouble(key, QStringLiteral("maxSlopeDegrees"), QStringLiteral("Max Slope"),
                  e3d->character->maxSlopeDegrees, findFieldMeta(meta, "maxSlopeDegrees"));
        addDouble(key, QStringLiteral("stepHeight"), QStringLiteral("Step Height"),
                  e3d->character->stepHeight, findFieldMeta(meta, "stepHeight"));
      }
    }

    // Visual 3D (Variant)
    if (e3d->visual.has_value()) {
      const auto variantMeta = schema::reflect::findVariantMeta("NativeGameVisual");
      const QStringList variantOpts = variantOptionsFromMeta(variantMeta);
      const QString discField =
          variantMeta ? qstringFromView(variantMeta->discriminatorField) : QStringLiteral("kind");
      if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*e3d->visual)) {
        if (addComponentHeader(AuthoredComponentId::Visual3D, QStringLiteral("primitive"),
                               discField, variantOpts)) {
          const auto meta = schema::reflect::findStructMeta("NativeGameVisualPrimitive");
          const QString key = QStringLiteral("visual");
          addEnum(key, QStringLiteral("shape"), QStringLiteral("Shape"),
                  qstringFromView(schema::toJsonString(prim->shape)), findFieldMeta(meta, "shape"));
          addColorRgba(key, QStringLiteral("color"), QStringLiteral("Color"), prim->color,
                       findFieldMeta(meta, "color"));
          addVec3(key, QStringLiteral("size"), QStringLiteral("Size"), prim->size,
                  findFieldMeta(meta, "size"));
          if (prim->material.has_value()) {
            const auto matMeta = schema::reflect::findStructMeta("NativeGameMaterial3D");
            addString(key, QStringLiteral("material.color"), QStringLiteral("Material Color"),
                      QString::fromStdString(prim->material->color), QStringLiteral("color"),
                      findFieldMeta(matMeta, "color"));
            addDouble(key, QStringLiteral("material.metalness"), QStringLiteral("Metalness"),
                      prim->material->metalness, findFieldMeta(matMeta, "metalness"));
            addDouble(key, QStringLiteral("material.roughness"), QStringLiteral("Roughness"),
                      prim->material->roughness, findFieldMeta(matMeta, "roughness"));
            addDouble(key, QStringLiteral("material.opacity"), QStringLiteral("Opacity"),
                      prim->material->opacity, findFieldMeta(matMeta, "opacity"));
            if (prim->material->emissive.has_value()) {
              addString(key, QStringLiteral("material.emissive"), QStringLiteral("Emissive"),
                        QString::fromStdString(*prim->material->emissive), QStringLiteral("color"),
                        findFieldMeta(matMeta, "emissive"));
            }
            addEnum(key, QStringLiteral("material.alphaMode"), QStringLiteral("Alpha Mode"),
                    qstringFromView(schema::toJsonString(prim->material->alphaMode)),
                    findFieldMeta(matMeta, "alphaMode"));
            addDouble(key, QStringLiteral("material.alphaCutoff"), QStringLiteral("Alpha Cutoff"),
                      prim->material->alphaCutoff, findFieldMeta(matMeta, "alphaCutoff"));
          }
          addBool(key, QStringLiteral("castShadow"), QStringLiteral("Cast Shadow"),
                  prim->castShadow.value_or(true), findFieldMeta(meta, "castShadow"));
          addBool(key, QStringLiteral("receiveShadow"), QStringLiteral("Receive Shadow"),
                  prim->receiveShadow.value_or(true), findFieldMeta(meta, "receiveShadow"));
        }
      } else if (const auto *model = std::get_if<schema::NativeGameVisualModel>(&*e3d->visual)) {
        if (addComponentHeader(AuthoredComponentId::Visual3D, QStringLiteral("model"), discField,
                               variantOpts)) {
          const auto meta = schema::reflect::findStructMeta("NativeGameVisualModel");
          const QString key = QStringLiteral("visual");
          addString(key, QStringLiteral("assetId"), QStringLiteral("Model Asset"),
                    QString::fromStdString(model->assetId), QStringLiteral("assetRef"),
                    findFieldMeta(meta, "assetId"));
          addBool(key, QStringLiteral("cameraRelative"), QStringLiteral("Camera Relative"),
                  model->cameraRelative.value_or(false), findFieldMeta(meta, "cameraRelative"));
          addBool(key, QStringLiteral("castShadow"), QStringLiteral("Cast Shadow"),
                  model->castShadow.value_or(true), findFieldMeta(meta, "castShadow"));
          addBool(key, QStringLiteral("receiveShadow"), QStringLiteral("Receive Shadow"),
                  model->receiveShadow.value_or(true), findFieldMeta(meta, "receiveShadow"));
        }
      }
    }

    // Camera 3D
    if (e3d->camera3d.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Camera3D)) {
        const auto projMeta = schema::reflect::findStructMeta("NativeGameCamera3DProjection");
        const QString key = QStringLiteral("camera3d");
        addDouble(key, QStringLiteral("projection.fov"), QStringLiteral("FOV"),
                  e3d->camera3d->projection.fov, findFieldMeta(projMeta, "fov"));
        addDouble(key, QStringLiteral("projection.near"), QStringLiteral("Near Clip"),
                  e3d->camera3d->projection.near, findFieldMeta(projMeta, "near"));
        addDouble(key, QStringLiteral("projection.far"), QStringLiteral("Far Clip"),
                  e3d->camera3d->projection.far, findFieldMeta(projMeta, "far"));
      }
    }

    // Animator 3D
    if (e3d->animator3d.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Animator3D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGameAnimator3D");
        const QString key = QStringLiteral("animator3d");
        addString(key, QStringLiteral("initialClip"), QStringLiteral("Initial Clip"),
                  QString::fromStdString(e3d->animator3d->initialClip), QStringLiteral("string"),
                  findFieldMeta(meta, "initialClip"));
        addDouble(key, QStringLiteral("playbackRate"), QStringLiteral("Playback Rate"),
                  e3d->animator3d->playbackRate, findFieldMeta(meta, "playbackRate"));
        addBool(key, QStringLiteral("loop"), QStringLiteral("Loop"), e3d->animator3d->loop,
                findFieldMeta(meta, "loop"));
      }
    }

    // Light 3D (Variant)
    if (e3d->light3d.has_value()) {
      const auto variantMeta = schema::reflect::findVariantMeta("NativeGameLight3D");
      const QStringList variantOpts = variantOptionsFromMeta(variantMeta);
      const QString discField =
          variantMeta ? qstringFromView(variantMeta->discriminatorField) : QStringLiteral("kind");
      if (const auto *dir = std::get_if<schema::NativeGameLight3DDirectional>(&*e3d->light3d)) {
        if (addComponentHeader(AuthoredComponentId::Light3D, QStringLiteral("directional"),
                               discField, variantOpts)) {
          const auto meta = schema::reflect::findStructMeta("NativeGameLight3DDirectional");
          const QString key = QStringLiteral("light3d");
          addString(key, QStringLiteral("color"), QStringLiteral("Color"),
                    QString::fromStdString(dir->color), QStringLiteral("color"),
                    findFieldMeta(meta, "color"));
          addDouble(key, QStringLiteral("intensity"), QStringLiteral("Intensity"), dir->intensity,
                    findFieldMeta(meta, "intensity"));
          addBool(key, QStringLiteral("castShadow"), QStringLiteral("Cast Shadow"), dir->castShadow,
                  findFieldMeta(meta, "castShadow"));
          if (dir->shadowBias.has_value()) {
            addDouble(key, QStringLiteral("shadowBias"), QStringLiteral("Shadow Bias"),
                      *dir->shadowBias, findFieldMeta(meta, "shadowBias"));
          }
          if (dir->shadowNormalBias.has_value()) {
            addDouble(key, QStringLiteral("shadowNormalBias"), QStringLiteral("Shadow Normal Bias"),
                      *dir->shadowNormalBias, findFieldMeta(meta, "shadowNormalBias"));
          }
        }
      } else if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(&*e3d->light3d)) {
        if (addComponentHeader(AuthoredComponentId::Light3D, QStringLiteral("point"), discField,
                               variantOpts)) {
          const auto meta = schema::reflect::findStructMeta("NativeGameLight3DPoint");
          const QString key = QStringLiteral("light3d");
          addString(key, QStringLiteral("color"), QStringLiteral("Color"),
                    QString::fromStdString(pt->color), QStringLiteral("color"),
                    findFieldMeta(meta, "color"));
          addDouble(key, QStringLiteral("intensity"), QStringLiteral("Intensity"), pt->intensity,
                    findFieldMeta(meta, "intensity"));
          addDouble(key, QStringLiteral("range"), QStringLiteral("Range"), pt->range,
                    findFieldMeta(meta, "range"));
          addDouble(key, QStringLiteral("decay"), QStringLiteral("Decay"), pt->decay,
                    findFieldMeta(meta, "decay"));
          addBool(key, QStringLiteral("castShadow"), QStringLiteral("Cast Shadow"),
                  pt->castShadow.value_or(false), findFieldMeta(meta, "castShadow"));
        }
      }
    }

    // Decal 3D
    if (e3d->decal3d.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Decal3D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGameDecal3D");
        const QString key = QStringLiteral("decal3d");
        addString(key, QStringLiteral("assetId"), QStringLiteral("Image Asset"),
                  QString::fromStdString(e3d->decal3d->assetId), QStringLiteral("assetRef"),
                  findFieldMeta(meta, "assetId"));
        addString(key, QStringLiteral("receiverId"), QStringLiteral("Receiver Entity"),
                  QString::fromStdString(e3d->decal3d->receiverId), QStringLiteral("entityRef"),
                  findFieldMeta(meta, "receiverId"));
        addVec3(key, QStringLiteral("size"), QStringLiteral("Size"),
                {e3d->decal3d->size.x, e3d->decal3d->size.y, e3d->decal3d->size.z});
        addDouble(key, QStringLiteral("opacity"), QStringLiteral("Opacity"), e3d->decal3d->opacity,
                  findFieldMeta(meta, "opacity"));
        addInt(key, QStringLiteral("renderOrder"), QStringLiteral("Render Order"),
               e3d->decal3d->renderOrder, findFieldMeta(meta, "renderOrder"));
      }
    }

    // Particles 3D (CustomWidget)
    if (e3d->particles.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Particles3D)) {
        addCustomNotice(AuthoredComponentId::Particles3D,
                        QStringLiteral("%1 emitter(s) — configure in Particle Editor below")
                            .arg(static_cast<int>(e3d->particles->emitters.size())));
      }
    }

    if (e3d->gameplay.has_value()) {
      appendGameplay(*e3d->gameplay);
    }
    appendSharedCustom(*e3d);
  } else if (const auto *e2d = std::get_if<schema::NativeGame2dEntity>(&entity)) {
    // Entity header + parent ref
    Row header;
    header.rowKind = EntityHeaderRow;
    header.rowKey = QStringLiteral("entity:header");
    header.displayName = QString::fromStdString(e2d->name);
    header.stringValue = QString::fromStdString(e2d->id);
    header.label = e2d->parentId.has_value() ? QString::fromStdString(*e2d->parentId) : QString{};
    header.fieldPath = QStringLiteral("name");
    header.expanded = true;
    out.push_back(std::move(header));

    addString(QString{}, QStringLiteral("parentId"), QStringLiteral("Parent"),
              e2d->parentId.has_value() ? QString::fromStdString(*e2d->parentId) : QString{},
              QStringLiteral("entityRef"));

    // Transform 2D
    if (addComponentHeader(AuthoredComponentId::Transform2D)) {
      const auto meta = schema::reflect::findStructMeta("NativeGame2dTransform");
      const QString key = QStringLiteral("transform");
      addDouble(key, QStringLiteral("x"), QStringLiteral("X"), e2d->transform.x,
                findFieldMeta(meta, "x"));
      addDouble(key, QStringLiteral("y"), QStringLiteral("Y"), e2d->transform.y,
                findFieldMeta(meta, "y"));
      addDouble(key, QStringLiteral("rotation"), QStringLiteral("Rotation"),
                e2d->transform.rotation, findFieldMeta(meta, "rotation"));
      addDouble(key, QStringLiteral("scaleX"), QStringLiteral("Scale X"), e2d->transform.scaleX,
                findFieldMeta(meta, "scaleX"));
      addDouble(key, QStringLiteral("scaleY"), QStringLiteral("Scale Y"), e2d->transform.scaleY,
                findFieldMeta(meta, "scaleY"));
    }

    // Body 2D
    if (e2d->body2d.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Body2D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGame2dEntityBody2d");
        const QString key = QStringLiteral("body2d");
        addEnum(key, QStringLiteral("type"), QStringLiteral("Type"),
                qstringFromView(schema::toJsonString(e2d->body2d->type)),
                findFieldMeta(meta, "type"));
        addVec2(key, QStringLiteral("velocity"), QStringLiteral("Velocity"),
                e2d->body2d->velocity.x, e2d->body2d->velocity.y);
        if (e2d->body2d->gravityScale.has_value()) {
          addDouble(key, QStringLiteral("gravityScale"), QStringLiteral("Gravity Scale"),
                    *e2d->body2d->gravityScale, findFieldMeta(meta, "gravityScale"));
        }
      }
    }

    // Collider 2D
    if (e2d->collider2d.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Collider2D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGame2dEntityCollider2d");
        const QString key = QStringLiteral("collider2d");
        addDouble(key, QStringLiteral("width"), QStringLiteral("Width"), e2d->collider2d->width,
                  findFieldMeta(meta, "width"));
        addDouble(key, QStringLiteral("height"), QStringLiteral("Height"), e2d->collider2d->height,
                  findFieldMeta(meta, "height"));
        addBool(key, QStringLiteral("sensor"), QStringLiteral("Sensor"), e2d->collider2d->sensor,
                findFieldMeta(meta, "sensor"));
        addInt(key, QStringLiteral("category"), QStringLiteral("Category"),
               e2d->collider2d->category, findFieldMeta(meta, "category"));
        addInt(key, QStringLiteral("mask"), QStringLiteral("Mask"), e2d->collider2d->mask,
               findFieldMeta(meta, "mask"));
        if (e2d->collider2d->oneWay.has_value()) {
          addBool(key, QStringLiteral("oneWay"), QStringLiteral("One Way"),
                  *e2d->collider2d->oneWay, findFieldMeta(meta, "oneWay"));
        }
      }
    }

    // Sprite 2D
    if (e2d->sprite.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Sprite2D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGame2dEntitySprite");
        const QString key = QStringLiteral("sprite");
        addString(key, QStringLiteral("assetId"), QStringLiteral("Image Asset"),
                  QString::fromStdString(e2d->sprite->assetId), QStringLiteral("assetRef"),
                  findFieldMeta(meta, "assetId"));
        addDouble(key, QStringLiteral("width"), QStringLiteral("Width"), e2d->sprite->width,
                  findFieldMeta(meta, "width"));
        addDouble(key, QStringLiteral("height"), QStringLiteral("Height"), e2d->sprite->height,
                  findFieldMeta(meta, "height"));
        addInt(key, QStringLiteral("layer"), QStringLiteral("Layer"), e2d->sprite->layer,
               findFieldMeta(meta, "layer"));
        if (e2d->sprite->tint.has_value()) {
          addString(key, QStringLiteral("tint"), QStringLiteral("Tint"),
                    QString::fromStdString(*e2d->sprite->tint), QStringLiteral("color"),
                    findFieldMeta(meta, "tint"));
        }
        if (e2d->sprite->opacity.has_value()) {
          addDouble(key, QStringLiteral("opacity"), QStringLiteral("Opacity"),
                    *e2d->sprite->opacity, findFieldMeta(meta, "opacity"));
        }
        if (e2d->sprite->blend.has_value()) {
          addEnum(key, QStringLiteral("blend"), QStringLiteral("Blend"),
                  qstringFromView(schema::toJsonString(*e2d->sprite->blend)),
                  findFieldMeta(meta, "blend"));
        }
        if (e2d->sprite->unlit.has_value()) {
          addBool(key, QStringLiteral("unlit"), QStringLiteral("Unlit"), *e2d->sprite->unlit,
                  findFieldMeta(meta, "unlit"));
        }
        if (e2d->sprite->flipX.has_value()) {
          addBool(key, QStringLiteral("flipX"), QStringLiteral("Flip X"), *e2d->sprite->flipX,
                  findFieldMeta(meta, "flipX"));
        }
      }
    }

    // Animator 2D (CustomWidget)
    if (e2d->animator.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Animator2D)) {
        addCustomNotice(AuthoredComponentId::Animator2D,
                        QStringLiteral("%1 frame(s) — edit animation frames in JSON view")
                            .arg(static_cast<int>(e2d->animator->frames.size())));
      }
    }

    // Tilemap 2D (CustomWidget)
    if (e2d->tilemap.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Tilemap2D)) {
        addCustomNotice(AuthoredComponentId::Tilemap2D,
                        QStringLiteral("%1 tile(s) — edit tilemap in JSON view")
                            .arg(static_cast<int>(e2d->tilemap->tiles.size())));
      }
    }

    // Camera 2D
    if (e2d->camera2d.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Camera2D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGame2dEntityCamera2d");
        const QString key = QStringLiteral("camera2d");
        addDouble(key, QStringLiteral("zoom"), QStringLiteral("Zoom"), e2d->camera2d->zoom,
                  findFieldMeta(meta, "zoom"));
        addDouble(key, QStringLiteral("width"), QStringLiteral("Width"), e2d->camera2d->width,
                  findFieldMeta(meta, "width"));
        addDouble(key, QStringLiteral("height"), QStringLiteral("Height"), e2d->camera2d->height,
                  findFieldMeta(meta, "height"));
      }
    }

    // Light 2D
    if (e2d->light2d.has_value()) {
      if (addComponentHeader(AuthoredComponentId::Light2D)) {
        const auto meta = schema::reflect::findStructMeta("NativeGame2dEntityLight2d");
        const QString key = QStringLiteral("light2d");
        addString(key, QStringLiteral("color"), QStringLiteral("Color"),
                  QString::fromStdString(e2d->light2d->color), QStringLiteral("color"),
                  findFieldMeta(meta, "color"));
        addDouble(key, QStringLiteral("intensity"), QStringLiteral("Intensity"),
                  e2d->light2d->intensity, findFieldMeta(meta, "intensity"));
        addDouble(key, QStringLiteral("radius"), QStringLiteral("Radius"), e2d->light2d->radius,
                  findFieldMeta(meta, "radius"));
        addDouble(key, QStringLiteral("falloff"), QStringLiteral("Falloff"), e2d->light2d->falloff,
                  findFieldMeta(meta, "falloff"));
        if (e2d->light2d->offset.has_value()) {
          addVec2(key, QStringLiteral("offset"), QStringLiteral("Offset"), e2d->light2d->offset->x,
                  e2d->light2d->offset->y);
        }
      }
    }

    if (e2d->gameplay.has_value()) {
      appendGameplay(*e2d->gameplay);
    }
    appendSharedCustom(*e2d);
  }

  return out;
}

void InspectorModel::applyDiff(std::vector<Row> next) {
  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.rowKind != target.rowKind) {
      cur.rowKind = target.rowKind;
      changed.push_back(RowKindRole);
    }
    if (cur.componentKey != target.componentKey) {
      cur.componentKey = target.componentKey;
      changed.push_back(ComponentKeyRole);
    }
    if (cur.displayName != target.displayName) {
      cur.displayName = target.displayName;
      changed.push_back(DisplayNameRole);
      changed.push_back(Qt::DisplayRole);
    }
    if (cur.removable != target.removable) {
      cur.removable = target.removable;
      changed.push_back(RemovableRole);
    }
    if (cur.expanded != target.expanded) {
      cur.expanded = target.expanded;
      changed.push_back(ExpandedRole);
    }
    if (cur.discriminatorField != target.discriminatorField) {
      cur.discriminatorField = target.discriminatorField;
      changed.push_back(DiscriminatorFieldRole);
    }
    if (cur.activeVariant != target.activeVariant) {
      cur.activeVariant = target.activeVariant;
      changed.push_back(ActiveVariantRole);
    }
    if (cur.variantOptions != target.variantOptions) {
      cur.variantOptions = target.variantOptions;
      changed.push_back(VariantOptionsRole);
    }
    if (cur.fieldPath != target.fieldPath) {
      cur.fieldPath = target.fieldPath;
      changed.push_back(FieldPathRole);
    }
    if (cur.label != target.label) {
      cur.label = target.label;
      changed.push_back(LabelRole);
    }
    if (cur.valueKind != target.valueKind) {
      cur.valueKind = target.valueKind;
      changed.push_back(ValueKindRole);
    }
    if (cur.boolValue != target.boolValue) {
      cur.boolValue = target.boolValue;
      changed.push_back(BoolValueRole);
    }
    if (cur.intValue != target.intValue) {
      cur.intValue = target.intValue;
      changed.push_back(IntValueRole);
    }
    if (cur.doubleValue != target.doubleValue) {
      cur.doubleValue = target.doubleValue;
      changed.push_back(DoubleValueRole);
    }
    if (cur.stringValue != target.stringValue) {
      cur.stringValue = target.stringValue;
      changed.push_back(StringValueRole);
    }
    if (cur.vecX != target.vecX) {
      cur.vecX = target.vecX;
      changed.push_back(VecXRole);
    }
    if (cur.vecY != target.vecY) {
      cur.vecY = target.vecY;
      changed.push_back(VecYRole);
    }
    if (cur.vecZ != target.vecZ) {
      cur.vecZ = target.vecZ;
      changed.push_back(VecZRole);
    }
    if (cur.vecW != target.vecW) {
      cur.vecW = target.vecW;
      changed.push_back(VecWRole);
    }
    if (cur.enumOptions != target.enumOptions) {
      cur.enumOptions = target.enumOptions;
      changed.push_back(EnumOptionsRole);
    }
    if (cur.hasMin != target.hasMin) {
      cur.hasMin = target.hasMin;
      changed.push_back(HasMinRole);
    }
    if (cur.minValue != target.minValue) {
      cur.minValue = target.minValue;
      changed.push_back(MinValueRole);
    }
    if (cur.hasMax != target.hasMax) {
      cur.hasMax = target.hasMax;
      changed.push_back(HasMaxRole);
    }
    if (cur.maxValue != target.maxValue) {
      cur.maxValue = target.maxValue;
      changed.push_back(MaxValueRole);
    }
    if (cur.readOnly != target.readOnly) {
      cur.readOnly = target.readOnly;
      changed.push_back(ReadOnlyRole);
    }
    if (cur.customWidget != target.customWidget) {
      cur.customWidget = target.customWidget;
      changed.push_back(CustomWidgetRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  // Fast path: identical row keys -> in-place dataChanged only (zero row destruction!).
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
