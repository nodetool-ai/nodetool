#include "EditorController.h"
#include "NativeGameComponents.h"
#include "NativeGameJsonCodec.h"
#include "NativeGameReflection.h"
#include "core/PlayerInput.h"
#include "core/VisualHierarchy3D.h"
#include "scripts/ScriptHost.h"
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLocalSocket>
#include <QQuaternion>
#include <QSaveFile>
#include <QUuid>
#include <QVector3D>
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace nodetool::game {
namespace {
using AuthoredEntity =
    std::variant<schema::NativeGameEntity, schema::NativeGame2dEntity>;

QVariant variant(const Json &value) {
  const Json wrapped{{"v", value}};
  return QJsonDocument::fromJson(QByteArray::fromStdString(wrapped.dump()))
      .object()
      .value(QStringLiteral("v"))
      .toVariant();
}

Json jsonFromVariant(const QVariant &value) {
  const auto wrapped =
      QJsonDocument(QJsonObject{{"v", QJsonValue::fromVariant(value)}})
          .toJson(QJsonDocument::Compact);
  return Json::parse(wrapped.toStdString()).at("v");
}

QString qstringFromView(std::string_view sv) {
  return QString::fromUtf8(sv.data(), static_cast<qsizetype>(sv.size()));
}

QStringList
variantDiscriminatorOptions(const schema::reflect::VariantMeta &variantMeta) {
  QStringList options;
  for (const auto &opt : variantMeta.options) {
    for (const auto disc : opt.discriminatorValues) {
      options.push_back(qstringFromView(disc));
    }
  }
  return options;
}

const schema::reflect::VariantOptionMeta *
findVariantOptionForDiscriminator(const schema::reflect::VariantMeta &variantMeta,
                                  std::string_view discriminator) {
  for (const auto &opt : variantMeta.options) {
    for (const auto value : opt.discriminatorValues) {
      if (value == discriminator) {
        return &opt;
      }
    }
  }
  return nullptr;
}

struct ResolvedVariant {
  QString activeVariant;
  const schema::reflect::VariantOptionMeta *option = nullptr;
};

ResolvedVariant
resolveActiveVariant(const schema::reflect::VariantMeta &variantMeta,
                     const Json &obj) {
  ResolvedVariant result;
  if (variantMeta.discriminatorField.empty() || !obj.is_object()) {
    return result;
  }
  const std::string discKey(variantMeta.discriminatorField);
  if (!obj.contains(discKey) || !obj.at(discKey).is_string()) {
    return result;
  }
  const auto discValue = obj.at(discKey).get<std::string>();
  result.activeVariant = QString::fromStdString(discValue);
  result.option = findVariantOptionForDiscriminator(variantMeta, discValue);
  return result;
}

void appendReflectedFields(
    QVariantList &out, const schema::reflect::StructMeta &meta, const Json &obj,
    const QString &section, const QString &prefix, int depth = 0,
    const schema::reflect::VariantMeta *activeVariantMeta = nullptr,
    const QString &componentPrefix = {}) {
  using schema::reflect::FieldKind;
  if (depth > 2) {
    return;
  }
  for (const auto &field : meta.fields) {
    const std::string key(field.jsonKey);
    const bool present = obj.is_object() && obj.contains(key);
    const QString fieldPath = prefix + QString::fromStdString(key);
    if (field.kind == FieldKind::Struct) {
      if (!present && field.optional) {
        continue;
      }
      if (const auto nested = schema::reflect::findStructMeta(field.typeName)) {
        const Json &sub = present && obj.at(key).is_object() ? obj.at(key)
                                                             : Json::object();
        appendReflectedFields(out, *nested, sub, QString::fromStdString(key),
                              fieldPath + ".", depth + 1, nullptr,
                              componentPrefix);
      }
      continue;
    }
    if (field.kind == FieldKind::Variant) {
      if (!present && field.optional) {
        continue;
      }
      if (const auto variantMeta =
              schema::reflect::findVariantMeta(field.typeName)) {
        if (present && obj.at(key).is_object()) {
          const auto resolved = resolveActiveVariant(*variantMeta, obj.at(key));
          if (resolved.option != nullptr) {
            if (const auto nested =
                    schema::reflect::findStructMeta(resolved.option->structName)) {
              appendReflectedFields(out, *nested, obj.at(key),
                                    QString::fromStdString(key),
                                    fieldPath + ".", depth + 1, &*variantMeta,
                                    componentPrefix);
            }
          }
        }
      }
      continue;
    }
    QString kind;
    if (field.kind == FieldKind::String) {
      kind = field.pattern.find('#') != std::string_view::npos ? "color"
                                                               : "string";
    } else if (field.kind == FieldKind::Int) {
      kind = "int";
    } else if (field.kind == FieldKind::Double) {
      kind = "double";
    } else if (field.kind == FieldKind::Bool) {
      kind = "bool";
    } else if (field.kind == FieldKind::Enum) {
      kind = "enum";
    } else if (field.kind == FieldKind::Tuple &&
               (field.tupleSize == 2 || field.tupleSize == 3 ||
                field.tupleSize == 4)) {
      kind = field.tupleSize == 2   ? "vec2"
             : field.tupleSize == 3 ? "vec3"
                                    : "quat";
    } else {
      continue;
    }
    if (!present && field.optional && key != "name" && key != "parentId" &&
        depth == 0) {
      continue;
    }
    Json currentValue;
    if (present) {
      currentValue = obj.at(key);
    } else if (field.hasDefault && !field.defaultJson.empty()) {
      currentValue = Json::parse(std::string(field.defaultJson));
    } else if (kind == "bool") {
      currentValue = false;
    } else if (kind == "int" || kind == "double") {
      currentValue = 0;
    } else if (kind == "vec2") {
      currentValue = Json::array({0.0, 0.0});
    } else if (kind == "vec3") {
      currentValue = Json::array({0.0, 0.0, 0.0});
    } else if (kind == "quat") {
      currentValue = Json::array({0.0, 0.0, 0.0, 1.0});
    } else {
      currentValue = "";
    }
    QStringList enumValues;
    for (const auto sv : field.enumValues) {
      enumValues.push_back(qstringFromView(sv));
    }
    if (activeVariantMeta != nullptr &&
        !activeVariantMeta->discriminatorField.empty() &&
        field.jsonKey == activeVariantMeta->discriminatorField) {
      const auto allVariantOpts =
          variantDiscriminatorOptions(*activeVariantMeta);
      if (!allVariantOpts.isEmpty()) {
        kind = QStringLiteral("enum");
        enumValues = allVariantOpts;
      }
    }
    QString relativeFieldPath = fieldPath;
    if (!componentPrefix.isEmpty() && fieldPath.startsWith(componentPrefix)) {
      relativeFieldPath = fieldPath.mid(componentPrefix.size());
    }
    out.push_back(QVariantMap{
        {"path", fieldPath},
        {"fieldPath", relativeFieldPath},
        {"section", section},
        {"label", QString::fromStdString(key)},
        {"kind", kind},
        {"value", variant(currentValue)},
        {"readOnly", fieldPath == "id"},
        {"hasMin", field.hasMin},
        {"min", field.minValue},
        {"hasMax", field.hasMax},
        {"max", field.maxValue},
        {"enumValues", enumValues},
    });
  }
}

bool isDescriptorInDimension(
    const schema::components::ComponentDescriptor &desc, bool docIs2D) {
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  if (docIs2D) {
    return !hasFlag(desc.flags, ComponentFlags::Dim3D);
  }
  return !hasFlag(desc.flags, ComponentFlags::Dim2D);
}

QString reflectionKindString(schema::components::ReflectionTarget target) {
  using schema::components::ReflectionTarget;
  switch (target) {
  case ReflectionTarget::Struct:
    return QStringLiteral("struct");
  case ReflectionTarget::Variant:
    return QStringLiteral("variant");
  case ReflectionTarget::None:
    return QStringLiteral("none");
  }
  return QStringLiteral("none");
}

bool isComponentAttached(const AuthoredEntity &entity,
                         schema::components::AuthoredComponentId id) {
  using schema::components::AuthoredComponentId;
  const auto *e3d = std::get_if<schema::NativeGameEntity>(&entity);
  const auto *e2d = std::get_if<schema::NativeGame2dEntity>(&entity);
  switch (id) {
  case AuthoredComponentId::Transform3D:
    return e3d != nullptr;
  case AuthoredComponentId::Body3D:
    return e3d != nullptr && e3d->body.has_value();
  case AuthoredComponentId::Collider3D:
    return e3d != nullptr && e3d->collider.has_value();
  case AuthoredComponentId::Character3D:
    return e3d != nullptr && e3d->character.has_value();
  case AuthoredComponentId::Visual3D:
    return e3d != nullptr && e3d->visual.has_value();
  case AuthoredComponentId::Camera3D:
    return e3d != nullptr && e3d->camera3d.has_value();
  case AuthoredComponentId::Animator3D:
    return e3d != nullptr && e3d->animator3d.has_value();
  case AuthoredComponentId::Light3D:
    return e3d != nullptr && e3d->light3d.has_value();
  case AuthoredComponentId::Decal3D:
    return e3d != nullptr && e3d->decal3d.has_value();
  case AuthoredComponentId::Particles3D:
    return e3d != nullptr && e3d->particles.has_value();
  case AuthoredComponentId::Transform2D:
    return e2d != nullptr;
  case AuthoredComponentId::Body2D:
    return e2d != nullptr && e2d->body2d.has_value();
  case AuthoredComponentId::Collider2D:
    return e2d != nullptr && e2d->collider2d.has_value();
  case AuthoredComponentId::Sprite2D:
    return e2d != nullptr && e2d->sprite.has_value();
  case AuthoredComponentId::Animator2D:
    return e2d != nullptr && e2d->animator.has_value();
  case AuthoredComponentId::Tilemap2D:
    return e2d != nullptr && e2d->tilemap.has_value();
  case AuthoredComponentId::Camera2D:
    return e2d != nullptr && e2d->camera2d.has_value();
  case AuthoredComponentId::Light2D:
    return e2d != nullptr && e2d->light2d.has_value();
  case AuthoredComponentId::Gameplay:
    return e3d != nullptr ? e3d->gameplay.has_value()
                          : (e2d != nullptr && e2d->gameplay.has_value());
  case AuthoredComponentId::Props:
    return e3d != nullptr ? !e3d->props.empty()
                          : (e2d != nullptr && !e2d->props.empty());
  case AuthoredComponentId::AssetRefs:
    return e3d != nullptr ? !e3d->assetIds.empty()
                          : (e2d != nullptr && !e2d->assetIds.empty());
  case AuthoredComponentId::Behaviors:
    return e3d != nullptr ? !e3d->behaviors.empty()
                          : (e2d != nullptr && !e2d->behaviors.empty());
  case AuthoredComponentId::PrefabInstance:
    return e3d != nullptr ? e3d->prefabId.has_value()
                          : (e2d != nullptr && e2d->prefabId.has_value());
  case AuthoredComponentId::Count:
    break;
  }
  return false;
}

Json buildDefaultComponentPayload(
    const schema::components::ComponentDescriptor &desc,
    const AuthoredEntity &entity, const QString &variantOption,
    const QVariantMap &initParams) {
  using schema::components::AuthoredComponentId;
  using schema::components::ReflectionTarget;

  std::string chosenVariant;
  if (desc.reflectionKind == ReflectionTarget::Variant) {
    chosenVariant = variantOption.isEmpty() ? std::string(desc.defaultVariant)
                                            : variantOption.toStdString();
    const auto variantMeta =
        schema::reflect::findVariantMeta(desc.reflectionName);
    if (!variantMeta ||
        findVariantOptionForDiscriminator(*variantMeta, chosenVariant) ==
            nullptr) {
      throw Error("validation_error",
                  "Unknown variant option for " + std::string(desc.key) + ": " +
                      chosenVariant);
    }
  }

  Json payload = Json::object();
  switch (desc.id) {
  case AuthoredComponentId::Body3D: {
    bool hasMeshCollider = false;
    if (const auto *e3d = std::get_if<schema::NativeGameEntity>(&entity);
        e3d != nullptr && e3d->collider.has_value()) {
      hasMeshCollider = std::holds_alternative<schema::NativeGameColliderOption1>(
          *e3d->collider);
    }
    payload = Json{{"type", hasMeshCollider ? "static" : "dynamic"},
                   {"mass", 1.0},
                   {"velocity", Json::array({0.0, 0.0, 0.0})}};
    break;
  }
  case AuthoredComponentId::Collider3D: {
    if (chosenVariant == "mesh") {
      payload = Json{{"shape", "mesh"},
                     {"sensor", false},
                     {"layer", 0},
                     {"mask", 65535}};
    } else {
      payload = Json{{"shape", chosenVariant},
                     {"halfExtents", Json::array({0.5, 0.5, 0.5})},
                     {"radius", 0.5},
                     {"halfHeight", 0.5},
                     {"sensor", false},
                     {"layer", 0},
                     {"mask", 65535}};
    }
    break;
  }
  case AuthoredComponentId::Character3D:
    payload = Json{{"speed", 5.0},
                   {"jumpSpeed", 6.0},
                   {"maxSlopeDegrees", 45.0},
                   {"stepHeight", 0.3}};
    break;
  case AuthoredComponentId::Visual3D: {
    if (chosenVariant == "model") {
      payload = Json{{"kind", "model"}};
    } else {
      payload = Json{{"kind", "primitive"},
                     {"shape", "box"},
                     {"color", Json::array({0.7, 0.7, 0.7, 1.0})},
                     {"size", Json::array({1.0, 1.0, 1.0})}};
    }
    break;
  }
  case AuthoredComponentId::Camera3D:
    payload = Json{
        {"projection",
         {{"kind", "perspective"}, {"fov", 60.0}, {"near", 0.1}, {"far", 1000.0}}},
        {"behavior", {{"kind", "fixed"}}}};
    break;
  case AuthoredComponentId::Animator3D:
    payload =
        Json{{"clips", Json::object()}, {"playbackRate", 1.0}, {"loop", true}};
    break;
  case AuthoredComponentId::Light3D: {
    if (chosenVariant == "directional") {
      payload = Json{{"kind", "directional"},
                     {"color", "#ffffff"},
                     {"intensity", 1.0},
                     {"castShadow", false}};
    } else {
      payload = Json{{"kind", "point"},
                     {"color", "#ffffff"},
                     {"intensity", 1.0},
                     {"range", 10.0},
                     {"decay", 2.0}};
    }
    break;
  }
  case AuthoredComponentId::Decal3D:
    payload = Json{{"size", {{"x", 1.0}, {"y", 1.0}, {"z", 1.0}}},
                   {"opacity", 1.0},
                   {"renderOrder", 0}};
    break;
  case AuthoredComponentId::Particles3D:
    payload = Json{{"emitters", Json::array({Json{{"id", "emitter-1"}}})}};
    break;
  case AuthoredComponentId::Body2D:
    payload =
        Json{{"type", "static"}, {"velocity", {{"x", 0.0}, {"y", 0.0}}}};
    break;
  case AuthoredComponentId::Collider2D:
    payload = Json{{"width", 1.0},
                   {"height", 1.0},
                   {"sensor", false},
                   {"category", 1},
                   {"mask", 4294967295ULL}};
    break;
  case AuthoredComponentId::Sprite2D:
    payload = Json{{"width", 1.0}, {"height", 1.0}, {"layer", 0}};
    break;
  case AuthoredComponentId::Animator2D:
    payload = Json{
        {"frames",
         Json::array({Json{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}}})},
        {"ticksPerFrame", 6},
        {"loop", true}};
    break;
  case AuthoredComponentId::Tilemap2D:
    payload = Json{{"tiles", Json::array()}, {"layer", 0}};
    break;
  case AuthoredComponentId::Camera2D:
    payload = Json{{"width", 16.0}, {"height", 9.0}, {"zoom", 1.0}};
    break;
  case AuthoredComponentId::Light2D:
    payload = Json{{"color", "#ffffff"},
                   {"intensity", 1.0},
                   {"radius", 4.0},
                   {"falloff", 1.0}};
    break;
  case AuthoredComponentId::Gameplay:
    payload = Json{{"health", 100.0}, {"scoreValue", 0.0}, {"collectible", false}};
    break;
  case AuthoredComponentId::Transform3D:
  case AuthoredComponentId::Transform2D:
  case AuthoredComponentId::Props:
  case AuthoredComponentId::AssetRefs:
  case AuthoredComponentId::Behaviors:
  case AuthoredComponentId::PrefabInstance:
  case AuthoredComponentId::Count:
    throw Error("validation_error",
                "Component cannot be added: " + std::string(desc.key));
  }

  for (auto it = initParams.cbegin(); it != initParams.cend(); ++it) {
    payload[it.key().toStdString()] = jsonFromVariant(it.value());
  }
  return payload;
}

Json switchVariantPayload(const schema::components::ComponentDescriptor &desc,
                          const AuthoredEntity &entity, const Json &currentObj,
                          const QString &newVariant) {
  const auto variantMeta =
      schema::reflect::findVariantMeta(desc.reflectionName);
  if (!variantMeta) {
    throw Error("validation_error",
                "Component is not a variant: " + std::string(desc.key));
  }
  const std::string targetDisc = newVariant.toStdString();
  const auto *targetOption =
      findVariantOptionForDiscriminator(*variantMeta, targetDisc);
  if (targetOption == nullptr) {
    throw Error("validation_error",
                "Unknown variant option for " + std::string(desc.key) + ": " +
                    targetDisc);
  }
  const auto currentResolved = resolveActiveVariant(*variantMeta, currentObj);
  if (currentResolved.option != nullptr &&
      currentResolved.option->structName == targetOption->structName &&
      currentObj.is_object()) {
    Json updated = currentObj;
    updated[std::string(variantMeta->discriminatorField)] = targetDisc;
    return updated;
  }

  Json next = buildDefaultComponentPayload(desc, entity, newVariant, {});
  const auto targetStruct =
      schema::reflect::findStructMeta(targetOption->structName);
  const auto currentStruct =
      currentResolved.option != nullptr
          ? schema::reflect::findStructMeta(currentResolved.option->structName)
          : std::nullopt;
  if (targetStruct && currentStruct && currentObj.is_object()) {
    for (const auto &targetField : targetStruct->fields) {
      if (targetField.jsonKey == variantMeta->discriminatorField) {
        continue;
      }
      const std::string fieldKey(targetField.jsonKey);
      if (!currentObj.contains(fieldKey)) {
        continue;
      }
      for (const auto &curField : currentStruct->fields) {
        if (curField.jsonKey == targetField.jsonKey &&
            curField.kind == targetField.kind &&
            curField.typeName == targetField.typeName) {
          next[fieldKey] = currentObj.at(fieldKey);
          break;
        }
      }
    }
  }
  return next;
}

const std::string &documentIdOf(const schema::NativeGameDocument &doc) {
  static const std::string empty;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return doc3d->id;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return doc2d->id;
  }
  return empty;
}

std::uint64_t documentRevisionOf(const schema::NativeGameDocument &doc) {
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return static_cast<std::uint64_t>(std::max<std::int64_t>(0, doc3d->revision));
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return static_cast<std::uint64_t>(std::max<std::int64_t>(0, doc2d->revision));
  }
  return 0;
}

const std::vector<schema::NativeGameScript> &
scriptsOf(const schema::NativeGameDocument &doc) {
  static const std::vector<schema::NativeGameScript> empty;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return doc3d->scripts;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return doc2d->scripts;
  }
  return empty;
}

AuthoredEntity findAuthoredEntity(const schema::NativeGameDocument &doc,
                                  const QString &id) {
  const std::string target = id.toStdString();
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    for (const auto &scene : doc3d->scenes) {
      for (const auto &entity : scene.entities) {
        if (entity.id == target) {
          return entity;
        }
      }
    }
  } else if (const auto *doc2d =
                 std::get_if<schema::NativeGame2dDocument>(&doc)) {
    for (const auto &scene : doc2d->scenes) {
      for (const auto &entity : scene.entities) {
        if (entity.id == target) {
          return entity;
        }
      }
    }
  }
  throw Error("validation_error", "Select an entity first");
}

std::string sceneForEntity(const schema::NativeGameDocument &doc,
                           const QString &id) {
  const std::string target = id.toStdString();
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    for (const auto &scene : doc3d->scenes) {
      for (const auto &entity : scene.entities) {
        if (entity.id == target) {
          return scene.id;
        }
      }
    }
  } else if (const auto *doc2d =
                 std::get_if<schema::NativeGame2dDocument>(&doc)) {
    for (const auto &scene : doc2d->scenes) {
      for (const auto &entity : scene.entities) {
        if (entity.id == target) {
          return scene.id;
        }
      }
    }
  }
  throw Error("validation_error", "Entity not found");
}

Json authoredEntityToJson(const AuthoredEntity &entity) {
  return std::visit([](const auto &value) { return schema::toJson(value); },
                    entity);
}

void compileTyped(const schema::NativeGameDocument &doc) {
  ScriptHost host;
  for (const auto &script : scriptsOf(doc)) {
    host.validateSource(script.source, script.id);
  }
}

QString classifyTyped(const TypedOperations &operations) {
  return std::visit(
      [](const auto &ops) -> QString {
        for (const auto &op : ops) {
          if (!std::holds_alternative<schema::NativeGameOperationSetTitle>(op)) {
            return QStringLiteral("restart");
          }
        }
        return QStringLiteral("presentation");
      },
      operations);
}

std::string computeAssetKey(const QString &path,
                            const schema::NativeGameDocument &doc) {
  std::string key = path.toStdString();
  key.push_back('\0');
  auto appendCommon = [&](const auto &asset) {
    key.append(asset.id);
    key.push_back('\x1f');
    const auto kind = schema::toJsonString(asset.kind);
    key.append(kind.data(), kind.size());
    key.push_back('\x1f');
    key.append(asset.path);
    key.push_back('\x1f');
    key.append(asset.digest);
    key.push_back('\x1f');
    key.append(std::to_string(asset.size));
    key.push_back('\x1f');
    for (const auto &dep : asset.dependencies) {
      key.append(dep);
      key.push_back(',');
    }
    key.push_back('\x1e');
  };
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    key.append("3d:");
    for (const auto &asset : doc3d->assets) {
      appendCommon(asset);
      if (asset.importSettings.has_value()) {
        key.append(std::to_string(asset.importSettings->maxVertices));
        key.push_back(':');
        key.append(std::to_string(asset.importSettings->maxIndices));
        key.push_back(':');
        key.append(std::to_string(asset.importSettings->maxNodes));
        key.push_back('\x1e');
      }
    }
  } else if (const auto *doc2d =
                 std::get_if<schema::NativeGame2dDocument>(&doc)) {
    key.append("2d:");
    for (const auto &asset : doc2d->assets) {
      appendCommon(asset);
      if (asset.sampling.has_value()) {
        const auto s = schema::toJsonString(*asset.sampling);
        key.append(s.data(), s.size());
      }
      key.push_back('\x1e');
    }
  }
  return key;
}

Json saveReportToJson(const JsonSaveHostReport &report) {
  Json diags = Json::array();
  for (const auto &msg : report.diagnostics) {
    diags.push_back(msg);
  }
  return {{"persistence", report.persistence},
          {"replay", report.replay},
          {"diagnostics", std::move(diags)}};
}

std::uint64_t requireExpectedRevision(const Json &request) {
  if (!request.contains("expectedRevision")) {
    throw Error("validation_error", "expectedRevision is required");
  }
  const auto &rev = request.at("expectedRevision");
  if (rev.is_boolean() ||
      (!rev.is_number_unsigned() && !(rev.is_number_integer() && rev.get<std::int64_t>() >= 0))) {
    throw Error("validation_error", "expectedRevision must be a non-negative integer");
  }
  return rev.get<std::uint64_t>();
}

void ensureExpectedRevision(const Json &request, std::uint64_t current) {
  if (requireExpectedRevision(request) != current) {
    throw Error("conflict", "Document revision changed");
  }
}

QString requireNonEmptyStringField(const Json &request, const char *fieldName) {
  if (!request.contains(fieldName) || !request.at(fieldName).is_string()) {
    throw Error("validation_error", std::string(fieldName) + " must be a string");
  }
  const auto value = request.at(fieldName).get<std::string>();
  if (value.empty()) {
    throw Error("validation_error", std::string(fieldName) + " cannot be empty");
  }
  return QString::fromStdString(value);
}

std::optional<QString> optionalStringField(const Json &request, const char *fieldName) {
  if (!request.contains(fieldName) || request.at(fieldName).is_null()) {
    return std::nullopt;
  }
  if (!request.at(fieldName).is_string()) {
    throw Error("validation_error", std::string(fieldName) + " must be a string");
  }
  return QString::fromStdString(request.at(fieldName).get<std::string>());
}
} // namespace

EditorController::EditorController(QObject *parent) : QObject(parent) {
  assetTimer_.setInterval(20);
  connect(&assetTimer_, &QTimer::timeout, this, [this] {
    if (!assetLoad_.valid() || assetLoad_.wait_for(std::chrono::seconds(0)) !=
                                   std::future_status::ready) {
      return;
    }
    auto loaded = assetLoad_.get();
    if (loaded.key != assetKey_) {
      launchAssets();
      return;
    }
    models_ = std::move(loaded.models);
    images_ = std::move(loaded.images);
    try {
      const auto *doc3d =
          document_
              ? std::get_if<schema::NativeGame3dDocument>(&document_->typed())
              : nullptr;
      if (loaded.error.isEmpty() && doc3d && !doc3d->assets.empty()) {
        std::vector<AssetManifestEntry> manifestEntries;
        manifestEntries.reserve(doc3d->assets.size());
        for (const auto &asset : doc3d->assets) {
          AssetManifestEntry entry;
          entry.id = asset.id;
          entry.kind = std::string(schema::toJsonString(asset.kind));
          entry.path = asset.path;
          entry.digest = asset.digest;
          entry.size =
              static_cast<std::size_t>(std::max<std::int64_t>(0, asset.size));
          entry.dependencies = asset.dependencies;
          if (asset.importSettings.has_value()) {
            AssetImportSettings settings;
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::
                        kOmitted_maxVertices) &&
                asset.importSettings->maxVertices >= 0) {
              settings.maxVertices =
                  static_cast<std::size_t>(asset.importSettings->maxVertices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::
                        kOmitted_maxIndices) &&
                asset.importSettings->maxIndices >= 0) {
              settings.maxIndices =
                  static_cast<std::size_t>(asset.importSettings->maxIndices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxNodes) &&
                asset.importSettings->maxNodes >= 0) {
              settings.maxNodes =
                  static_cast<std::size_t>(asset.importSettings->maxNodes);
            }
            entry.importSettings = settings;
          }
          manifestEntries.push_back(std::move(entry));
        }
        PreparedAssets prepared(QFileInfo(path_).absolutePath().toStdString(),
                                std::move(manifestEntries));
        fonts_ = prepareHudFonts3DTyped(prepared, doc3d->assets);
      } else {
        fonts_ = std::make_shared<RenderFonts>();
      }
    } catch (const std::exception &error) {
      loaded.error = QString::fromUtf8(error.what());
    }
    if (!loaded.error.isEmpty()) {
      diagnostic_ = loaded.error;
    }
    if (viewport_) {
      viewport_->setModels(models_);
      viewport_->setImages(images_);
      viewport_->setFonts(fonts_);
    }
    emit changed();
  });
  assetTimer_.start();
  timer_.setInterval(16);
  connect(&timer_, &QTimer::timeout, this, [this] {
    if (viewport_) {
      viewport_->update();
    }
  });
  connect(&server_, &QLocalServer::newConnection, this, [this] {
    while (server_.hasPendingConnections()) {
      auto *socket = server_.nextPendingConnection();
      if (connections_ >= 16) {
        socket->disconnectFromServer();
        socket->deleteLater();
        continue;
      }
      ++connections_;
      connect(socket, &QLocalSocket::disconnected, this,
              [this] { --connections_; });
      socket->setReadBufferSize(4 * 1024 * 1024 + 1);
      auto buffer = std::make_shared<QByteArray>();
      connect(socket, &QLocalSocket::readyRead, socket, [this, socket, buffer] {
        buffer->append(socket->readAll());
        if (buffer->size() > 4 * 1024 * 1024) {
          socket->disconnectFromServer();
          return;
        }
        while (buffer->contains('\n')) {
          const auto end = buffer->indexOf('\n');
          const auto line = buffer->left(end);
          buffer->remove(0, end + 1);
          Json response;
          Json request;
          try {
            request = Json::parse(line.toStdString());
            if (request.value("protocolVersion", 1) != 1) {
              throw Error("protocol_error",
                          "Unsupported editor protocol version");
            }
            const auto id = request.at("requestId").get<std::string>();
            if (id.empty() || id.size() > 128) {
              throw Error("validation_error", "Request ID required");
            }
            if (requests_.contains(id)) {
              const auto &cached = requests_.at(id);
              if (cached.first != request) {
                throw Error("conflict",
                            "Request ID reused with different payload");
              }
              socket->write(QByteArray::fromStdString(cached.second.dump()) +
                            '\n');
              continue;
            }
            response = {
                {"requestId", request.value("requestId", std::string{})},
                {"status", "ok"},
                {"result", dispatch(request)}};
          } catch (const Error &e) {
            response = {
                {"requestId", request.value("requestId", std::string{})},
                {"status", "error"},
                {"error",
                 {{"code", e.code},
                  {"message", e.what()},
                  {"currentRevision", revision()}}}};
          } catch (const std::exception &e) {
            response = {
                {"status", "error"},
                {"error",
                 {{"code", "validation_error"}, {"message", e.what()}}}};
          }
          const auto bytes = QByteArray::fromStdString(response.dump()) + '\n';
          if (request.is_object() && request.contains("requestId") &&
              request["requestId"].is_string()) {
            const auto id = request["requestId"].get<std::string>();
            const auto size = request.dump().size() + response.dump().size();
            while (!requestOrder_.empty() &&
                   (requests_.size() >= 64 ||
                    requestBytes_ + size > 16 * 1024 * 1024)) {
              const auto old = requestOrder_.front();
              requestOrder_.pop_front();
              requestBytes_ -= requests_[old].first.dump().size() +
                               requests_[old].second.dump().size();
              requests_.erase(old);
            }
            if (size <= 16 * 1024 * 1024 && !requests_.contains(id)) {
              requests_[id] = {request, response};
              requestOrder_.push_back(id);
              requestBytes_ += size;
            }
          }
          if (socket->bytesToWrite() + bytes.size() > 8 * 1024 * 1024) {
            socket->disconnectFromServer();
            return;
          }
          socket->write(bytes);
        }
      });
      connect(socket, &QLocalSocket::disconnected, socket,
              &QObject::deleteLater);
    }
  });
}

EditorController::~EditorController() {
  halt();
  if (assetCancel_) {
    assetCancel_->store(true);
  }
  if (assetLoad_.valid()) {
    assetLoad_.wait();
  }
}

void EditorController::halt() {
  if (playback_.joinable()) {
    playback_.request_stop();
    playback_.join();
  }
  advancing_ = false;
  timer_.stop();
  if (!playbackError_.empty()) {
    diagnostic_ = QString::fromStdString(playbackError_);
  }
}

void EditorController::resume() {
  if (!session_ || !document_) {
    return;
  }
  halt();
  advancing_ = true;
  playbackError_.clear();
  timer_.start();
  const bool docIs2D = is2D();
  playback_ = std::jthread([this, docIs2D](std::stop_token stop) {
    auto next = std::chrono::steady_clock::now();
    while (!stop.stop_requested()) {
      try {
        std::map<std::string, bool> inputActions;
        {
          std::scoped_lock lock(inputMutex_);
          inputActions = actions_;
        }
        auto frame = jsonSaves_.stepTyped(
            *session_, movementInputTyped(inputActions, docIs2D));
        mailbox_->publishTyped(std::move(frame));
      } catch (const std::exception &e) {
        playbackError_ = e.what();
        const auto error = QString::fromUtf8(e.what());
        QMetaObject::invokeMethod(
            this,
            [this, error] {
              diagnostic_ = error;
              timer_.stop();
              emit changed();
            },
            Qt::QueuedConnection);
        break;
      }
      next += std::chrono::microseconds(16667);
      std::this_thread::sleep_until(next);
    }
    advancing_ = false;
  });
}

const schema::NativeGameDocument &EditorController::typedDocument() const {
  if (!document_) {
    throw Error("unavailable", "Open a game first");
  }
  return document_->typed();
}

Json EditorController::document() const {
  return schema::toJson(typedDocument());
}

qulonglong EditorController::revision() const {
  return document_ ? static_cast<qulonglong>(documentRevisionOf(document_->typed()))
                   : 0;
}

QVariantList EditorController::entities() const {
  QVariantList rows;
  if (!document_) {
    return rows;
  }
  auto appendScenes = [&](const auto &scenes) {
    for (const auto &scene : scenes) {
      const QString sceneId = QString::fromStdString(scene.id);
      for (const auto &entity : scene.entities) {
        QVariantMap row;
        row.insert(QStringLiteral("id"), QString::fromStdString(entity.id));
        row.insert(QStringLiteral("name"), QString::fromStdString(entity.name));
        row.insert(QStringLiteral("sceneId"), sceneId);
        if (entity.parentId.has_value()) {
          row.insert(QStringLiteral("parentId"),
                     QString::fromStdString(*entity.parentId));
        }
        rows.push_back(std::move(row));
      }
    }
  };
  if (const auto *doc3d =
          std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    appendScenes(doc3d->scenes);
  } else if (const auto *doc2d =
                 std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    appendScenes(doc2d->scenes);
  }
  return rows;
}

QVariantList EditorController::assets() const {
  QVariantList rows;
  if (!document_) {
    return rows;
  }
  auto appendAssets = [&](const auto &items) {
    for (const auto &asset : items) {
      const auto kindSv = schema::toJsonString(asset.kind);
      QVariantMap row;
      row.insert(QStringLiteral("id"), QString::fromStdString(asset.id));
      row.insert(QStringLiteral("kind"),
                 QString::fromUtf8(kindSv.data(),
                                   static_cast<qsizetype>(kindSv.size())));
      row.insert(QStringLiteral("path"), QString::fromStdString(asset.path));
      row.insert(QStringLiteral("digest"),
                 QString::fromStdString(asset.digest));
      row.insert(QStringLiteral("size"), static_cast<qint64>(asset.size));
      rows.push_back(std::move(row));
    }
  };
  if (const auto *doc3d =
          std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    appendAssets(doc3d->assets);
  } else if (const auto *doc2d =
                 std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    appendAssets(doc2d->assets);
  }
  return rows;
}

QVariantList EditorController::scripts() const {
  QVariantList rows;
  if (!document_) {
    return rows;
  }
  for (const auto &script : scriptsOf(document_->typed())) {
    QVariantMap row;
    row.insert(QStringLiteral("id"), QString::fromStdString(script.id));
    row.insert(QStringLiteral("source"), QString::fromStdString(script.source));
    row.insert(QStringLiteral("stateVersion"),
               static_cast<qint64>(script.stateVersion));
    rows.push_back(std::move(row));
  }
  return rows;
}

QVariantMap EditorController::selection() const {
  try {
    return variant(
               authoredEntityToJson(findAuthoredEntity(typedDocument(), selected_)))
        .toMap();
  } catch (...) {
    return {};
  }
}

QString EditorController::saveState() const {
  return dirty_ ? QStringLiteral("Unsaved draft") : QStringLiteral("Saved");
}

void EditorController::openDocumentTyped(schema::NativeGameDocument doc,
                                         QString path) {
  auto candidate = std::make_unique<Document>(std::move(doc));
  compileTyped(candidate->typed());
  stop();
  document_ = std::move(candidate);
  path_ = std::move(path);
  selected_.clear();
  dirty_ = false;
  savedBase_ = document_->typed();
  localRevision_.reset();
  diagnostic_.clear();
  drag_.reset();
  camera_.reset();
  publish();
}

void EditorController::openDocument(Json doc, QString path) {
  openDocumentTyped(validateDocumentTyped(doc), std::move(path));
}

Json EditorController::read(const QString &path) {
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly) || file.size() > 4 * 1024 * 1024) {
    throw Error("file_error", "Cannot read bounded game document");
  }
  return Json::parse(file.readAll().toStdString());
}

void EditorController::write(const QString &path, const Json &value) {
  QSaveFile file(path);
  if (!file.open(QIODevice::WriteOnly)) {
    throw Error("file_error", "Cannot write game document");
  }
  const auto bytes = QByteArray::fromStdString(value.dump(2));
  if (file.write(bytes) != bytes.size() || !file.commit()) {
    throw Error("file_error", "Atomic document save failed");
  }
}

bool EditorController::open(const QString &path, bool recover) {
  try {
    auto authored = validateDocumentTyped(read(path));
    const auto durable = authored;
    const auto draftPath = path + ".draft.json";
    bool recovered = false;
    if (recover && QFile::exists(draftPath)) {
      auto pending = validateDocumentTyped(read(draftPath));
      if (documentIdOf(pending) == documentIdOf(authored) &&
          documentRevisionOf(pending) >= documentRevisionOf(authored)) {
        authored = std::move(pending);
        recovered = true;
      }
    }
    openDocumentTyped(std::move(authored), QFileInfo(path).absoluteFilePath());
    dirty_ = recovered;
    savedBase_ = durable;
    emit changed();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::save(const QString &requested) {
  try {
    const auto &current = typedDocument();
    auto target =
        requested.isEmpty() ? path_ : QFileInfo(requested).absoluteFilePath();
    if (target.isEmpty()) {
      throw Error("file_error", "Choose a save path");
    }
    if (target == path_ && QFile::exists(target)) {
      bool changedExternally = !savedBase_.has_value();
      if (!changedExternally) {
        try {
          changedExternally =
              validateDocumentTyped(read(target)) != *savedBase_;
        } catch (const Error &err) {
          if (err.code == "file_error") {
            throw;
          }
          changedExternally = true;
        } catch (...) {
          changedExternally = true;
        }
      }
      if (changedExternally) {
        throw Error(
            "conflict",
            "Saved document changed externally. Reopen before saving.");
      }
    }
    write(target, schema::toJson(current));
    savedBase_ = current;
    path_ = target;
    dirty_ = false;
    QFile::remove(path_ + ".draft.json");
    diagnostic_.clear();
    emit changed();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

void EditorController::draft() {
  if (!path_.isEmpty() && document_) {
    try {
      write(path_ + ".draft.json", schema::toJson(document_->typed()));
    } catch (const std::exception &e) {
      diagnostic_ =
          QStringLiteral(
              "Edit accepted, but draft recovery could not be written: ") +
          QString::fromUtf8(e.what());
    }
  }
}

bool EditorController::discardDraft() {
  if (path_.isEmpty()) {
    return false;
  }
  QFile::remove(path_ + ".draft.json");
  return open(path_, false);
}

void EditorController::select(const QString &id) {
  selected_ = id;
  emit changed();
}

void EditorController::pickViewport(double x, double y) {
  if (!viewport_ || !document_ || is2D()) {
    return;
  }
  if (!std::isfinite(x) || !std::isfinite(y)) {
    return;
  }
  viewport_->requestPick(static_cast<float>(x), static_cast<float>(y));
}

QString EditorController::selectedJson() const {
  try {
    return QString::fromStdString(
        authoredEntityToJson(findAuthoredEntity(typedDocument(), selected_))
            .dump(2));
  } catch (...) {
    return {};
  }
}

QString EditorController::source(const QString &id) const {
  if (document_) {
    const std::string target = id.toStdString();
    for (const auto &script : scriptsOf(document_->typed())) {
      if (script.id == target) {
        return QString::fromStdString(script.source);
      }
    }
  }
  return {};
}

QString EditorController::classify(const QString &text) const {
  try {
    const auto ops = Json::parse(text.toStdString());
    for (const auto &op : ops) {
      if (op.at("kind") != "setTitle") {
        return "restart";
      }
    }
    return "presentation";
  } catch (...) {
    return "restart";
  }
}

void EditorController::commit(const Json &operations, std::uint64_t expected) {
  const bool running = advancing_;
  halt();
  try {
    if (!document_) {
      throw Error("unavailable", "Open a game first");
    }
    auto candidate = Document(document_->typed());
    candidate.transact({{"requestId", "prepare"},
                        {"expectedRevision", expected},
                        {"operations", operations}});
    compileTyped(candidate.typed());
    const auto effect = classify(QString::fromStdString(operations.dump()));
    std::unique_ptr<Session> prepared;
    if (session_ && effect == "restart") {
      prepared = std::make_unique<Session>(candidate.typed());
    }
    document_->transact(
        {{"requestId",
          QUuid::createUuid().toString(QUuid::Id128).toStdString()},
         {"expectedRevision", expected},
         {"operations", operations}});
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    dirty_ = true;
    editEffect_ = effect;
    diagnostic_.clear();
    draft();
    publish();
    if (running) {
      resume();
    }
  } catch (...) {
    if (running) {
      resume();
    }
    throw;
  }
}

void EditorController::commitTyped(const TypedOperations &operations,
                                   std::uint64_t expected) {
  const bool running = advancing_;
  halt();
  try {
    if (!document_) {
      throw Error("unavailable", "Open a game first");
    }
    auto makeTransaction = [&](std::string requestId) -> TypedTransaction {
      if (const auto *ops3d =
              std::get_if<std::vector<schema::NativeGameOperation>>(
                  &operations)) {
        schema::NativeGameTransaction tx;
        tx.requestId = std::move(requestId);
        tx.expectedRevision = static_cast<std::int64_t>(expected);
        tx.operations = *ops3d;
        tx.omittedFields_.reset();
        return tx;
      }
      const auto &ops2d =
          std::get<std::vector<schema::NativeGame2dOperation>>(operations);
      schema::NativeGame2dTransaction tx;
      tx.requestId = std::move(requestId);
      tx.expectedRevision = static_cast<std::int64_t>(expected);
      tx.operations = ops2d;
      tx.omittedFields_.reset();
      return tx;
    };
    auto candidate = Document(document_->typed());
    candidate.transactTyped(makeTransaction("prepare"));
    compileTyped(candidate.typed());
    const auto effect = classifyTyped(operations);
    std::unique_ptr<Session> prepared;
    if (session_ && effect == "restart") {
      prepared = std::make_unique<Session>(candidate.typed());
    }
    document_->transactTyped(makeTransaction(
        QUuid::createUuid().toString(QUuid::Id128).toStdString()));
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    dirty_ = true;
    editEffect_ = effect;
    diagnostic_.clear();
    draft();
    publish();
    if (running) {
      resume();
    }
  } catch (...) {
    if (running) {
      resume();
    }
    throw;
  }
}

bool EditorController::transact(const QString &text, qulonglong expected) {
  try {
    commit(Json::parse(text.toStdString()), expected);
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editEntity(const QString &text) {
  try {
    auto entity = Json::parse(text.toStdString());
    if (entity.at("id") != selected_.toStdString()) {
      throw Error("validation_error",
                  "Entity identity cannot change in the inspector");
    }
    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForEntity(typedDocument(), selected_)},
                         {"entity", entity}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

QVariantList EditorController::selectedFields() const {
  QVariantList out;
  if (!document_ || selected_.isEmpty()) {
    return out;
  }
  const auto meta = schema::reflect::findStructMeta(
      is2D() ? "NativeGame2dEntity" : "NativeGameEntity");
  if (!meta) {
    return out;
  }
  try {
    const auto entity =
        authoredEntityToJson(findAuthoredEntity(document_->typed(), selected_));
    appendReflectedFields(out, *meta, entity, "Entity", "");
  } catch (...) {
    return {};
  }
  return out;
}

QVariantList EditorController::selectedComponents() const {
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  using schema::components::ReflectionTarget;

  QVariantList out;
  if (!document_ || selected_.isEmpty()) {
    return out;
  }
  try {
    const bool docIs2D = is2D();
    const auto authored = findAuthoredEntity(document_->typed(), selected_);
    const auto entityJson = authoredEntityToJson(authored);
    for (const auto &desc : schema::components::allAuthoredComponents()) {
      if (!isDescriptorInDimension(desc, docIs2D)) {
        continue;
      }
      if (!isComponentAttached(authored, desc.id)) {
        continue;
      }
      const QString key = qstringFromView(desc.key);
      const QString displayName = qstringFromView(desc.displayName);
      const std::string keyStr(desc.key);
      const Json &compObj =
          entityJson.contains(keyStr) ? entityJson.at(keyStr) : Json::object();

      QVariantList fields;
      QString activeVariant;
      QStringList variantOptions;
      QString discriminatorField;
      const QString prefix = key + QStringLiteral(".");

      if (desc.reflectionKind == ReflectionTarget::Struct) {
        if (const auto meta =
                schema::reflect::findStructMeta(desc.reflectionName)) {
          appendReflectedFields(fields, *meta, compObj, key, prefix, 1, nullptr,
                                prefix);
        }
      } else if (desc.reflectionKind == ReflectionTarget::Variant) {
        if (const auto variantMeta =
                schema::reflect::findVariantMeta(desc.reflectionName)) {
          discriminatorField = qstringFromView(variantMeta->discriminatorField);
          variantOptions = variantDiscriminatorOptions(*variantMeta);
          const auto resolved = resolveActiveVariant(*variantMeta, compObj);
          activeVariant = resolved.activeVariant;
          if (resolved.option != nullptr) {
            if (const auto meta =
                    schema::reflect::findStructMeta(resolved.option->structName)) {
              appendReflectedFields(fields, *meta, compObj, key, prefix, 1,
                                    &*variantMeta, prefix);
            }
          }
        }
      }

      out.push_back(QVariantMap{
          {"key", key},
          {"displayName", displayName},
          {"removable", hasFlag(desc.flags, ComponentFlags::Removable)},
          {"customWidget", hasFlag(desc.flags, ComponentFlags::CustomWidget)},
          {"reflectionKind", reflectionKindString(desc.reflectionKind)},
          {"activeVariant", activeVariant},
          {"variantOptions", variantOptions},
          {"discriminatorField", discriminatorField},
          {"fields", fields},
      });
    }
  } catch (...) {
    return {};
  }
  return out;
}

QVariantList EditorController::addableComponents() const {
  using schema::components::AuthoredComponentId;
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  using schema::components::ReflectionTarget;

  QVariantList out;
  if (!document_ || selected_.isEmpty()) {
    return out;
  }
  try {
    const auto &doc = document_->typed();
    const bool docIs2D = is2D();
    const std::string entityId = selected_.toStdString();
    const std::string sceneId = sceneForEntity(doc, selected_);

    for (const auto &desc : schema::components::allAuthoredComponents()) {
      if (!isDescriptorInDimension(desc, docIs2D)) {
        continue;
      }
      if (!hasFlag(desc.flags, ComponentFlags::Removable) ||
          hasFlag(desc.flags, ComponentFlags::Required) ||
          desc.id == AuthoredComponentId::PrefabInstance) {
        continue;
      }
      if (!canAttachComponent(doc, sceneId, entityId, desc.id).allowed) {
        continue;
      }

      QStringList variantOptions;
      if (desc.reflectionKind == ReflectionTarget::Variant) {
        if (const auto variantMeta =
                schema::reflect::findVariantMeta(desc.reflectionName)) {
          variantOptions = variantDiscriminatorOptions(*variantMeta);
        }
      }

      out.push_back(QVariantMap{
          {"key", qstringFromView(desc.key)},
          {"displayName", qstringFromView(desc.displayName)},
          {"reflectionKind", reflectionKindString(desc.reflectionKind)},
          {"customWidget", hasFlag(desc.flags, ComponentFlags::CustomWidget)},
          {"requiresEditorInput",
           hasFlag(desc.flags, ComponentFlags::RequiresEditorInput)},
          {"requiresEnvironment",
           hasFlag(desc.flags, ComponentFlags::RequiresEnvironment)},
          {"defaultVariant", qstringFromView(desc.defaultVariant)},
          {"variantOptions", variantOptions},
      });
    }
  } catch (...) {
    return {};
  }
  return out;
}

bool EditorController::addComponent(const QString &componentKey,
                                    const QString &variantOption,
                                    const QVariantMap &initParams) {
  using schema::components::AuthoredComponentId;
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  try {
    const auto &doc = typedDocument();
    const auto authored = findAuthoredEntity(doc, selected_);
    const std::string keyStr = componentKey.toStdString();
    const auto dimFlag = is2D() ? ComponentFlags::Dim2D : ComponentFlags::Dim3D;
    const auto *desc =
        schema::components::findAuthoredComponentByKey(keyStr, dimFlag);
    if (desc == nullptr) {
      throw Error("validation_error",
                  "Unknown or incompatible component: " + keyStr);
    }
    if (!hasFlag(desc->flags, ComponentFlags::Removable) ||
        hasFlag(desc->flags, ComponentFlags::Required) ||
        desc->id == AuthoredComponentId::PrefabInstance) {
      throw Error("validation_error", "Component cannot be added: " + keyStr);
    }
    if (isComponentAttached(authored, desc->id)) {
      throw Error("validation_error",
                  "Component is already attached: " + keyStr);
    }

    auto entityJson = authoredEntityToJson(authored);
    entityJson[keyStr] =
        buildDefaultComponentPayload(*desc, authored, variantOption, initParams);

    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForEntity(doc, selected_)},
                         {"entity", std::move(entityJson)}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::removeComponent(const QString &componentKey) {
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  try {
    const auto &doc = typedDocument();
    const auto authored = findAuthoredEntity(doc, selected_);
    const std::string keyStr = componentKey.toStdString();
    if (keyStr == "id" || keyStr == "name") {
      throw Error("validation_error",
                  "Required entity field cannot be removed: " + keyStr);
    }
    const auto dimFlag = is2D() ? ComponentFlags::Dim2D : ComponentFlags::Dim3D;
    const auto *desc =
        schema::components::findAuthoredComponentByKey(keyStr, dimFlag);
    if (desc == nullptr) {
      throw Error("validation_error", "Unknown component: " + keyStr);
    }
    if (hasFlag(desc->flags, ComponentFlags::Required) ||
        !hasFlag(desc->flags, ComponentFlags::Removable)) {
      throw Error("validation_error",
                  "Required component cannot be removed: " + keyStr);
    }
    if (!isComponentAttached(authored, desc->id)) {
      throw Error("validation_error", "Component is not attached: " + keyStr);
    }

    auto entityJson = authoredEntityToJson(authored);
    entityJson.erase(keyStr);

    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForEntity(doc, selected_)},
                         {"entity", std::move(entityJson)}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editComponentField(const QString &componentKey,
                                          const QString &fieldPath,
                                          const QVariant &value) {
  using schema::components::ComponentFlags;
  using schema::components::ReflectionTarget;
  try {
    const auto &doc = typedDocument();
    const auto authored = findAuthoredEntity(doc, selected_);
    const std::string keyStr = componentKey.toStdString();
    const auto dimFlag = is2D() ? ComponentFlags::Dim2D : ComponentFlags::Dim3D;
    const auto *desc =
        schema::components::findAuthoredComponentByKey(keyStr, dimFlag);
    if (desc == nullptr) {
      throw Error("validation_error",
                  "Unknown or incompatible component: " + keyStr);
    }
    if (!isComponentAttached(authored, desc->id)) {
      throw Error("validation_error", "Component is not attached: " + keyStr);
    }
    const auto segments = fieldPath.split('.', Qt::SkipEmptyParts);
    if (segments.isEmpty()) {
      throw Error("validation_error", "Field path cannot be empty");
    }

    auto entityJson = authoredEntityToJson(authored);
    if (desc->reflectionKind == ReflectionTarget::Variant &&
        segments.size() == 1) {
      if (const auto variantMeta =
              schema::reflect::findVariantMeta(desc->reflectionName)) {
        if (!variantMeta->discriminatorField.empty() &&
            segments[0].toStdString() == variantMeta->discriminatorField) {
          entityJson[keyStr] = switchVariantPayload(
              *desc, authored,
              entityJson.contains(keyStr) ? entityJson.at(keyStr)
                                          : Json::object(),
              value.toString());
          commit(Json::array({{{"kind", "updateEntity"},
                               {"sceneId", sceneForEntity(doc, selected_)},
                               {"entity", std::move(entityJson)}}}),
                 revision());
          return true;
        }
      }
    }

    if (!entityJson.contains(keyStr) || !entityJson[keyStr].is_object()) {
      entityJson[keyStr] = Json::object();
    }
    Json *cursor = &entityJson[keyStr];
    for (qsizetype i = 0; i + 1 < segments.size(); ++i) {
      const auto segKey = segments[i].toStdString();
      if (!cursor->contains(segKey) || !(*cursor)[segKey].is_object()) {
        (*cursor)[segKey] = Json::object();
      }
      cursor = &(*cursor)[segKey];
    }
    const auto leaf = segments.last().toStdString();
    const Json converted = jsonFromVariant(value);
    if (converted.is_null()) {
      cursor->erase(leaf);
    } else {
      (*cursor)[leaf] = converted;
    }

    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForEntity(doc, selected_)},
                         {"entity", std::move(entityJson)}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editEntityField(const QString &path,
                                       const QVariant &value) {
  try {
    const auto segments = path.split('.', Qt::SkipEmptyParts);
    if (segments.isEmpty()) {
      throw Error("validation_error", "Field path cannot be empty");
    }
    if (segments.size() == 1 && segments[0] == "id") {
      throw Error("validation_error",
                  "Entity identity cannot change in the inspector");
    }
    const auto &doc = typedDocument();
    const auto authored = findAuthoredEntity(doc, selected_);
    auto entity = authoredEntityToJson(authored);
    if (segments.size() == 2) {
      const auto dimFlag = is2D() ? schema::components::ComponentFlags::Dim2D
                                  : schema::components::ComponentFlags::Dim3D;
      const std::string compKey = segments[0].toStdString();
      if (const auto *desc = schema::components::findAuthoredComponentByKey(
              compKey, dimFlag);
          desc != nullptr &&
          desc->reflectionKind == schema::components::ReflectionTarget::Variant &&
          isComponentAttached(authored, desc->id)) {
        if (const auto variantMeta =
                schema::reflect::findVariantMeta(desc->reflectionName)) {
          if (!variantMeta->discriminatorField.empty() &&
              segments[1].toStdString() == variantMeta->discriminatorField) {
            entity[compKey] = switchVariantPayload(
                *desc, authored,
                entity.contains(compKey) ? entity.at(compKey) : Json::object(),
                value.toString());
            commit(Json::array({{{"kind", "updateEntity"},
                                 {"sceneId", sceneForEntity(doc, selected_)},
                                 {"entity", std::move(entity)}}}),
                   revision());
            return true;
          }
        }
      }
    }
    Json *cursor = &entity;
    for (qsizetype i = 0; i + 1 < segments.size(); ++i) {
      const auto key = segments[i].toStdString();
      if (!cursor->contains(key) || !(*cursor)[key].is_object()) {
        (*cursor)[key] = Json::object();
      }
      cursor = &(*cursor)[key];
    }
    const auto leaf = segments.last().toStdString();
    const Json converted = jsonFromVariant(value);
    if (converted.is_null() ||
        (leaf == "parentId" && converted.is_string() &&
         converted.get<std::string>().empty())) {
      cursor->erase(leaf);
    } else {
      (*cursor)[leaf] = converted;
    }
    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForEntity(doc, selected_)},
                         {"entity", entity}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editScript(const QString &id,
                                  const QString &sourceText) {
  try {
    const auto &doc = typedDocument();
    const std::string targetId = id.toStdString();
    schema::NativeGameScript script;
    script.id = targetId;
    script.source = sourceText.toStdString();
    script.stateVersion = 1;
    script.omittedFields_.reset();
    for (const auto &existing : scriptsOf(doc)) {
      if (existing.id == targetId) {
        script = existing;
        script.source = sourceText.toStdString();
        script.omittedFields_.reset(schema::NativeGameScript::kOmitted_source);
        break;
      }
    }
    schema::NativeGameOperationSetScript op;
    op.kind = "setScript";
    op.script = std::move(script);
    op.omittedFields_.reset();
    if (is2D()) {
      commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)},
                  revision());
    } else {
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)},
                  revision());
    }
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::undo() {
  const bool running = advancing_;
  halt();
  try {
    if (!document_) {
      throw Error("unavailable", "Open a game first");
    }
    if (!externalEdit_ && (!localRevision_ || *localRevision_ != revision())) {
      throw Error("conflict", "An agent edited after your last command. Review "
                              "the current document before undoing.");
    }
    Document candidate = *document_;
    candidate.undoTyped(revision());
    compileTyped(candidate.typed());
    std::unique_ptr<Session> prepared;
    if (session_) {
      prepared = std::make_unique<Session>(candidate.typed());
    }
    *document_ = std::move(candidate);
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    dirty_ = true;
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    draft();
    publish();
    if (running) {
      resume();
    }
    return true;
  } catch (const std::exception &e) {
    if (running) {
      resume();
    }
    return fail(e);
  }
}

bool EditorController::redo() {
  const bool running = advancing_;
  halt();
  try {
    if (!document_) {
      throw Error("unavailable", "Open a game first");
    }
    if (!externalEdit_ && (!localRevision_ || *localRevision_ != revision())) {
      throw Error("conflict", "An agent edited after your last command. Review "
                              "the current document before redoing.");
    }
    Document candidate = *document_;
    candidate.redoTyped(revision());
    compileTyped(candidate.typed());
    std::unique_ptr<Session> prepared;
    if (session_) {
      prepared = std::make_unique<Session>(candidate.typed());
    }
    *document_ = std::move(candidate);
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    dirty_ = true;
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    draft();
    publish();
    if (running) {
      resume();
    }
    return true;
  } catch (const std::exception &e) {
    if (running) {
      resume();
    }
    return fail(e);
  }
}

bool EditorController::beginDrag(const QString &mode) {
  try {
    if (mode != "translate" && mode != "rotate" && mode != "scale") {
      throw Error("validation_error", "Unknown transform tool");
    }
    auto entity = findAuthoredEntity(typedDocument(), selected_);
    drag_ = Drag{revision(), mode, entity, entity};
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

void EditorController::previewDrag(double x, double y, double z, double snap) {
  if (!drag_ || !document_) {
    return;
  }
  if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z) ||
      !std::isfinite(snap) || snap < 0) {
    diagnostic_ = "Invalid transform gesture";
    return;
  }
  auto &d = *drag_;
  d.preview = d.entity;
  double values[] = {x, y, z};
  for (auto &v : values) {
    if (snap > 0) {
      v = std::round(v / snap) * snap;
    }
  }
  if (auto *e2d = std::get_if<schema::NativeGame2dEntity>(&d.preview)) {
    const auto &original =
        std::get<schema::NativeGame2dEntity>(d.entity).transform;
    auto &t = e2d->transform;
    if (d.mode == "rotate") {
      t.rotation = original.rotation + values[0];
    } else if (d.mode == "scale") {
      t.scaleX = original.scaleX + values[0];
      t.scaleY = original.scaleY + values[1];
    } else {
      t.x = original.x + values[0];
      t.y = original.y + values[1];
    }
    t.omittedFields_.reset();
    e2d->omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_transform);
  } else if (auto *e3d = std::get_if<schema::NativeGameEntity>(&d.preview)) {
    const auto &original =
        std::get<schema::NativeGameEntity>(d.entity).transform;
    auto &t = e3d->transform;
    if (d.mode == "rotate") {
      const auto &r = original.rotation;
      const auto q =
          QQuaternion::fromEulerAngles(float(values[0]), float(values[1]),
                                       float(values[2])) *
          QQuaternion(float(r[3]), float(r[0]), float(r[1]), float(r[2]));
      t.rotation = {q.x(), q.y(), q.z(), q.scalar()};
    } else if (d.mode == "scale") {
      for (int i = 0; i < 3; ++i) {
        t.scale[i] = original.scale[i] + values[i];
      }
    } else {
      for (int i = 0; i < 3; ++i) {
        t.position[i] = original.position[i] + values[i];
      }
    }
    t.omittedFields_.reset();
    e3d->omittedFields_.reset(schema::NativeGameEntity::kOmitted_transform);
  }
  try {
    mailbox_->publishTyped(buildPreviewFrame(document_->typed(), &d.preview));
    if (viewport_) {
      viewport_->update();
    }
  } catch (const std::exception &e) {
    diagnostic_ = QString::fromUtf8(e.what());
  }
}

bool EditorController::endDrag() {
  if (!drag_) {
    return false;
  }
  const auto drag = *drag_;
  drag_.reset();
  try {
    const std::string sceneId = sceneForEntity(typedDocument(), selected_);
    if (const auto *e3d = std::get_if<schema::NativeGameEntity>(&drag.preview)) {
      schema::NativeGameOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = *e3d;
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)},
                  drag.revision);
    } else if (const auto *e2d =
                   std::get_if<schema::NativeGame2dEntity>(&drag.preview)) {
      schema::NativeGame2dOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = *e2d;
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)},
                  drag.revision);
    }
    return true;
  } catch (const std::exception &e) {
    publish();
    return fail(e);
  }
}

void EditorController::cancelDrag() {
  drag_.reset();
  publish();
}

bool EditorController::start() {
  try {
    halt();
    session_ = std::make_unique<Session>(typedDocument());
    jsonSaves_ = JsonSaveHost{};
    diagnostic_ =
        "Play saves use temporary memory and are cleared when play restarts.";
    publish();
    resume();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

void EditorController::stop() {
  halt();
  session_.reset();
  {
    std::scoped_lock lock(inputMutex_);
    actions_.clear();
  }
  publish();
}

bool EditorController::step() {
  halt();
  try {
    if (!session_) {
      throw Error("unavailable", "Start play first");
    }
    if (!playbackError_.empty()) {
      throw Error("script_error", playbackError_);
    }
    std::map<std::string, bool> inputActions;
    {
      std::scoped_lock lock(inputMutex_);
      inputActions = actions_;
    }
    jsonSaves_.stepTyped(*session_, movementInputTyped(inputActions, is2D()));
    publish();
    return true;
  } catch (const std::exception &e) {
    timer_.stop();
    return fail(e);
  }
}

bool EditorController::applySimulation() {
  halt();
  try {
    if (!session_) {
      throw Error("unavailable", "Start play first");
    }
    const auto &doc = typedDocument();
    auto entity = findAuthoredEntity(doc, selected_);
    const auto frame = session_->frameTyped();
    const std::string targetId = selected_.toStdString();
    const std::string sceneId = sceneForEntity(doc, selected_);
    if (auto *e3d = std::get_if<schema::NativeGameEntity>(&entity)) {
      if (const auto *f3d = std::get_if<schema::NativeFrame3D>(&frame)) {
        for (const auto &runtime : f3d->entities) {
          if (runtime.id == targetId) {
            e3d->transform = runtime.transform;
            e3d->transform.omittedFields_.reset();
            e3d->omittedFields_.reset(
                schema::NativeGameEntity::kOmitted_transform);
            schema::NativeGameOperationUpdateEntity op;
            op.kind = "updateEntity";
            op.sceneId = sceneId;
            op.entity = *e3d;
            op.omittedFields_.reset();
            commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)},
                        revision());
            return true;
          }
        }
      }
    } else if (auto *e2d = std::get_if<schema::NativeGame2dEntity>(&entity)) {
      if (const auto *f2d = std::get_if<schema::NativeFrame2D>(&frame)) {
        for (const auto &runtime : f2d->entities) {
          if (runtime.id == targetId) {
            e2d->transform = runtime.transform;
            e2d->transform.omittedFields_.reset();
            e2d->omittedFields_.reset(
                schema::NativeGame2dEntity::kOmitted_transform);
            schema::NativeGame2dOperationUpdateEntity op;
            op.kind = "updateEntity";
            op.sceneId = sceneId;
            op.entity = *e2d;
            op.omittedFields_.reset();
            commitTyped(
                std::vector<schema::NativeGame2dOperation>{std::move(op)},
                revision());
            return true;
          }
        }
      }
    }
    throw Error("validation_error",
                "Selected entity is not in the running scene");
  } catch (const std::exception &e) {
    return fail(e);
  }
}

void EditorController::navigateCamera(double x, double y, double z) {
  if (!document_) {
    return;
  }
  if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z)) {
    return;
  }
  if (const auto *doc2d =
          std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    if (!camera_.has_value() ||
        !std::holds_alternative<schema::NativeFrame2DCamera>(*camera_)) {
      schema::NativeFrame2DCamera cam;
      cam.width = 16.0;
      cam.height = 9.0;
      cam.zoom = 1.0;
      cam.x = 0.0;
      cam.y = 0.0;
      if (doc2d->camera2d.has_value()) {
        cam.width = doc2d->camera2d->width;
        cam.height = doc2d->camera2d->height;
        cam.zoom = doc2d->camera2d->zoom;
      }
      cam.omittedFields_.reset();
      camera_ = cam;
    }
    auto &cam = std::get<schema::NativeFrame2DCamera>(*camera_);
    cam.x += x;
    cam.y += y;
    cam.zoom = std::clamp(cam.zoom * std::exp(z), 0.01, 100.0);
    publish();
    return;
  }
  const auto *doc3d =
      std::get_if<schema::NativeGame3dDocument>(&document_->typed());
  if (!doc3d) {
    return;
  }
  if (!camera_.has_value() ||
      !std::holds_alternative<schema::NativeGameFixedCamera>(*camera_)) {
    schema::NativeGameFixedCamera cam;
    cam.position = {0.0, 4.0, 8.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
    if (doc3d->camera.has_value()) {
      if (const auto *fc =
              std::get_if<schema::NativeGameFixedCamera>(&*doc3d->camera)) {
        cam = *fc;
      } else if (const auto *fp = std::get_if<schema::NativeGameFirstPersonCamera>(
                     &*doc3d->camera)) {
        cam.fov = fp->fov;
        cam.near = fp->near;
        cam.far = fp->far;
      }
    }
    cam.omittedFields_.reset();
    camera_ = cam;
  }
  auto &cam = std::get<schema::NativeGameFixedCamera>(*camera_);
  cam.position[0] += x;
  cam.position[1] += y;
  cam.position[2] += z;
  cam.target[0] += x;
  cam.target[1] += y;
  cam.target[2] += z;
  publish();
}

void EditorController::setAction(const QString &action, bool active) {
  std::scoped_lock lock(inputMutex_);
  actions_[action.toStdString()] = active;
}

void EditorController::attachViewport(GameViewport *viewport) {
  if (viewport_) {
    disconnect(viewport_, &GameViewport::entityPicked, this, nullptr);
  }
  viewport_ = viewport;
  if (!viewport_) {
    return;
  }
  connect(viewport_, &GameViewport::entityPicked, this,
          &EditorController::select);
  viewport_->setMailbox(mailbox_);
  viewport_->setModels(models_);
  viewport_->setImages(images_);
  viewport_->setFonts(fonts_);
  publish();
}

void EditorController::prepareAssets() {
  if (!document_) {
    return;
  }
  const auto key = computeAssetKey(path_, document_->typed());
  if (key == assetKey_) {
    return;
  }
  assetKey_ = key;
  images_.reset();
  fonts_.reset();
  if (viewport_) {
    viewport_->setImages(images_);
    viewport_->setFonts(fonts_);
  }
  if (assetCancel_) {
    assetCancel_->store(true);
  }
  if (!assetLoad_.valid()) {
    launchAssets();
  }
}

void EditorController::launchAssets() {
  if (!document_) {
    return;
  }
  const auto doc = document_->typed();
  const auto path = path_;
  const auto key = assetKey_;
  assetCancel_ = std::make_shared<std::atomic<bool>>(false);
  auto cancelled = assetCancel_;
  assetLoad_ = std::async(std::launch::async, [doc, path, key, cancelled] {
    auto models = std::make_shared<RenderModels>();
    auto images = std::make_shared<RenderImages>();
    QString error;
    try {
      const auto buildManifest = [](const auto &assetsList) {
        std::vector<AssetManifestEntry> entries;
        entries.reserve(assetsList.size());
        for (const auto &asset : assetsList) {
          AssetManifestEntry entry;
          entry.id = asset.id;
          entry.kind = std::string(schema::toJsonString(asset.kind));
          entry.path = asset.path;
          entry.digest = asset.digest;
          entry.size =
              static_cast<std::size_t>(std::max<std::int64_t>(0, asset.size));
          entry.dependencies = asset.dependencies;
          if (asset.importSettings.has_value()) {
            AssetImportSettings settings;
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::
                        kOmitted_maxVertices) &&
                asset.importSettings->maxVertices >= 0) {
              settings.maxVertices =
                  static_cast<std::size_t>(asset.importSettings->maxVertices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::
                        kOmitted_maxIndices) &&
                asset.importSettings->maxIndices >= 0) {
              settings.maxIndices =
                  static_cast<std::size_t>(asset.importSettings->maxIndices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxNodes) &&
                asset.importSettings->maxNodes >= 0) {
              settings.maxNodes =
                  static_cast<std::size_t>(asset.importSettings->maxNodes);
            }
            entry.importSettings = settings;
          }
          entries.push_back(std::move(entry));
        }
        return entries;
      };
      if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        if (!doc3d->assets.empty()) {
          if (path.isEmpty()) {
            throw Error("asset_error",
                        "Save the document before loading workspace assets");
          }
          PreparedAssets prepared(QFileInfo(path).absolutePath().toStdString(),
                                  buildManifest(doc3d->assets));
          *images = prepareImagesTyped(prepared, doc3d->assets);
          for (const auto &asset : doc3d->assets) {
            if (asset.kind == schema::NativeGameAssetKind::Model) {
              (*models)[asset.id] = prepared.model(
                  asset.id, [cancelled] { return cancelled->load(); });
            }
          }
        }
      } else if (const auto *doc2d =
                     std::get_if<schema::NativeGame2dDocument>(&doc)) {
        if (!doc2d->assets.empty()) {
          if (path.isEmpty()) {
            throw Error("asset_error",
                        "Save the document before loading workspace assets");
          }
          PreparedAssets prepared(QFileInfo(path).absolutePath().toStdString(),
                                  buildManifest(doc2d->assets));
          *images = prepareImagesTyped(prepared, doc2d->assets);
        }
      }
    } catch (const std::exception &e) {
      error = QString::fromUtf8(e.what());
    }
    return AssetResult{key, models, images, error};
  });
}

schema::NativeFrame EditorController::buildPreviewFrame(
    const schema::NativeGameDocument &typedDoc,
    const AuthoredEntity *overrideEntity) const {
  if (const auto *doc2d =
          std::get_if<schema::NativeGame2dDocument>(&typedDoc)) {
    const auto resolved = resolvePrefabsTyped(typedDoc, doc2d->initialSceneId);
    const auto *override2d =
        overrideEntity ? std::get_if<schema::NativeGame2dEntity>(overrideEntity)
                       : nullptr;
    std::vector<schema::NativeFrameEntity2D> frameEntities;
    frameEntities.reserve(resolved.size());
    for (const auto &entry : resolved) {
      const auto &e2d = std::get<RuntimeEntity2D>(entry);
      const auto &a =
          (override2d && e2d.authored.id == override2d->id) ? *override2d
                                                            : e2d.authored;
      schema::NativeFrameEntity2D fe;
      fe.id = a.id;
      fe.name = a.name;
      fe.parentId = a.parentId;
      fe.prefabId = a.prefabId;
      fe.prefabOverrides = a.prefabOverrides;
      fe.transform = a.transform;
      fe.body2d = a.body2d;
      fe.collider2d = a.collider2d;
      fe.sprite = a.sprite;
      fe.animator = a.animator;
      fe.tilemap = a.tilemap;
      fe.camera2d = a.camera2d;
      fe.light2d = a.light2d;
      fe.gameplay = a.gameplay;
      fe.props = a.props;
      fe.assetIds = a.assetIds;
      fe.behaviors = a.behaviors;
      fe.omittedFields_ = a.omittedFields_;
      frameEntities.push_back(std::move(fe));
    }
    schema::NativeFrame2D frame;
    frame.omittedFields_.set();
    frame.tick = 0;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_tick);
    frame.sceneId = doc2d->initialSceneId;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_sceneId);
    frame.score = 0.0;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_score);
    frame.health = 100.0;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_health);
    frame.dimension = "2d";
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_dimension);
    frame.entities = std::move(frameEntities);
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_entities);
    // kOmitted_worldTransforms remains set so Scene2D derives world poses from
    // authored local parent hierarchies during open, stop, and drag previews.
    if (camera_.has_value()) {
      if (const auto *cam2d =
              std::get_if<schema::NativeFrame2DCamera>(&*camera_)) {
        frame.camera = *cam2d;
        frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_camera);
      }
    }
    return frame;
  }

  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDoc);
  const auto resolvedPrefabs =
      resolvePrefabsTyped(typedDoc, doc3d.initialSceneId);
  const auto *override3d =
      overrideEntity ? std::get_if<schema::NativeGameEntity>(overrideEntity)
                     : nullptr;
  std::vector<RuntimeEntity3D> entities3d;
  entities3d.reserve(resolvedPrefabs.size());
  for (const auto &entry : resolvedPrefabs) {
    auto e3d = std::get<RuntimeEntity3D>(entry);
    if (override3d && e3d.authored.id == override3d->id) {
      e3d.authored = *override3d;
    }
    entities3d.push_back(std::move(e3d));
  }
  const schema::NativeGameScene *activeScene = nullptr;
  for (const auto &scene : doc3d.scenes) {
    if (scene.id == doc3d.initialSceneId) {
      activeScene = &scene;
      break;
    }
  }
  const std::string activeCameraId =
      activeScene ? activeScene->activeCameraId.value_or(std::string{})
                  : std::string{};
  schema::NativeGameFixedCamera fallbackCamera;
  if (doc3d.camera.has_value()) {
    if (const auto *fc =
            std::get_if<schema::NativeGameFixedCamera>(&*doc3d.camera)) {
      fallbackCamera = *fc;
    } else if (const auto *fp = std::get_if<schema::NativeGameFirstPersonCamera>(
                   &*doc3d.camera)) {
      fallbackCamera.fov = fp->fov;
      fallbackCamera.near = fp->near;
      fallbackCamera.far = fp->far;
    }
  }
  const bool hasEditorCamera =
      camera_.has_value() &&
      std::holds_alternative<schema::NativeGameFixedCamera>(*camera_);
  if (hasEditorCamera) {
    fallbackCamera = std::get<schema::NativeGameFixedCamera>(*camera_);
  }

  auto resolved = resolveVisualHierarchy3DTyped(
      entities3d, fallbackCamera,
      hasEditorCamera ? std::string_view{} : std::string_view{activeCameraId});

  std::vector<schema::NativeFrameEntity3D> frameEntities;
  frameEntities.reserve(resolved.entities.size());
  for (const auto &e3d : resolved.entities) {
    const auto &a = e3d.authored;
    schema::NativeFrameEntity3D fe;
    fe.id = a.id;
    fe.name = a.name;
    fe.parentId = a.parentId;
    fe.prefabId = a.prefabId;
    fe.prefabOverrides = a.prefabOverrides;
    fe.body = a.body;
    fe.collider = a.collider;
    fe.character = a.character;
    fe.gameplay = a.gameplay;
    if (a.visual.has_value()) {
      fe.visual = std::visit(
          [](const auto &vis) -> schema::NativeFrameEntity3DVisual {
            using T = std::decay_t<decltype(vis)>;
            if constexpr (std::is_same_v<T, schema::NativeGameVisualModel>) {
              schema::NativeFrameEntity3DVisualModel m;
              m.kind = vis.kind;
              m.assetId = vis.assetId;
              m.cameraRelative = vis.cameraRelative;
              m.castShadow = vis.castShadow;
              m.receiveShadow = vis.receiveShadow;
              m.omittedFields_ = vis.omittedFields_;
              return m;
            } else {
              return vis;
            }
          },
          *a.visual);
    }
    fe.camera3d = a.camera3d;
    fe.animator3d = a.animator3d;
    fe.light3d = a.light3d;
    fe.decal3d = a.decal3d;
    fe.particles = a.particles;
    fe.transform = a.transform;
    fe.props = a.props;
    fe.assetIds = a.assetIds;
    fe.behaviors = a.behaviors;
    fe.omittedFields_ = a.omittedFields_;
    frameEntities.push_back(std::move(fe));
  }

  schema::NativeFrame3D frame;
  frame.omittedFields_.set();
  frame.tick = 0;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_tick);
  frame.sceneId = doc3d.initialSceneId;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_sceneId);
  frame.score = 0.0;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_score);
  frame.health = 100.0;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_health);
  frame.hud = doc3d.hud;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_hud);
  frame.dimension = "3d";
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_dimension);
  if (activeScene && activeScene->environment.has_value()) {
    frame.environment = activeScene->environment;
  }
  if (doc3d.presentation.has_value()) {
    frame.presentation = doc3d.presentation;
  }
  frame.worldTransforms = std::move(resolved.worldTransforms);
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_worldTransforms);
  frame.entities = std::move(frameEntities);
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_entities);
  frame.camera = std::move(resolved.camera);
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_camera);
  return frame;
}

void EditorController::publish() {
  prepareAssets();
  if (document_) {
    auto doc = document_->typed();
    schema::NativeFrame frame =
        session_
            ? (advancing_ && mailbox_->latestTyped() ? *mailbox_->latestTyped()
                                                     : session_->frameTyped())
            : buildPreviewFrame(doc);
    if (camera_.has_value()) {
      if (const auto *cam2d =
              std::get_if<schema::NativeFrame2DCamera>(&*camera_)) {
        if (auto *f2d = std::get_if<schema::NativeFrame2D>(&frame)) {
          f2d->camera = *cam2d;
          f2d->omittedFields_.reset(schema::NativeFrame2D::kOmitted_camera);
        }
      } else if (const auto *cam3d =
                     std::get_if<schema::NativeGameFixedCamera>(&*camera_)) {
        if (auto *f3d = std::get_if<schema::NativeFrame3D>(&frame)) {
          f3d->camera = *cam3d;
          f3d->omittedFields_.reset(schema::NativeFrame3D::kOmitted_camera);
        }
        if (auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
          doc3d->camera = *cam3d;
        }
      }
    }
    mailbox_->publishTyped(std::move(frame));
    if (viewport_) {
      viewport_->setDocumentTyped(std::move(doc));
      viewport_->update();
    }
  }
  emit changed();
}

bool EditorController::fail(const std::exception &e) {
  diagnostic_ = QString::fromUtf8(e.what());
  if (const auto *error = dynamic_cast<const Error *>(&e);
      error && error->hasDetails()) {
    diagnostic_ +=
        QStringLiteral("\n") +
        QString::fromStdString(Json::parse(error->details.raw).dump(2));
  }
  emit changed();
  return false;
}

bool EditorController::listen(const QString &name) {
  server_.setSocketOptions(QLocalServer::UserAccessOption);
  return server_.listen(name);
}

std::span<const std::string_view> EditorController::supportedRpcOperations() noexcept {
  static constexpr std::array<std::string_view, 14> kOperations = {
      "hello",
      "inspect",
      "select",
      "inspectComponents",
      "addComponent",
      "removeComponent",
      "editComponentField",
      "transaction",
      "undo",
      "redo",
      "save",
      "start",
      "step",
      "stop",
  };
  return kOperations;
}

Json EditorController::dispatch(const Json &request) {
  struct External {
    bool &value;
    External(bool &v) : value(v) { value = true; }
    ~External() { value = false; }
  } external(externalEdit_);
  if (!request.is_object()) {
    throw Error("validation_error", "Editor RPC request must be an object");
  }
  if (!request.contains("operation") || !request.at("operation").is_string()) {
    throw Error("validation_error", "Editor RPC operation must be a string");
  }
  const auto op = request.at("operation").get<std::string>();
  if (op == "hello") {
    if (request.contains("documentId")) {
      if (!document_ || request.at("documentId") != documentIdOf(document_->typed())) {
        throw Error("conflict", "Editor document identity changed");
      }
    }
    Json operations = Json::array();
    for (const auto name : supportedRpcOperations()) {
      operations.push_back(std::string(name));
    }
    Json result = {
        {"engine", "native-cpp-1"}, {"operations", std::move(operations)},
        {"revision", revision()},   {"is2D", is2D()},
        {"playing", playing()},
    };
    if (document_) {
      result["documentId"] = documentIdOf(document_->typed());
    }
    return result;
  }
  if (request.contains("documentId") &&
      request.at("documentId") != documentIdOf(typedDocument())) {
    throw Error("conflict", "Editor document identity changed");
  }
  if (op == "inspect") {
    return {{"document", document()},
            {"revision", revision()},
            {"playing", playing()},
            {"dirty", dirty_},
            {"jsonSaveStorage", saveReportToJson(jsonSaves_.reportTyped())},
            {"diagnostic", diagnostic_.toStdString()}};
  }
  if (op == "inspectComponents") {
    const auto &doc = typedDocument();
    if (const auto entityId = optionalStringField(request, "entityId")) {
      if (!entityId->isEmpty()) {
        (void)sceneForEntity(doc, *entityId);
      }
      select(*entityId);
    }
    return {{"entityId", selected_.toStdString()},
            {"selectedComponents", jsonFromVariant(selectedComponents())},
            {"addableComponents", jsonFromVariant(addableComponents())}};
  }
  if (op == "addComponent") {
    const auto &doc = typedDocument();
    ensureExpectedRevision(request, revision());
    const QString componentKey = requireNonEmptyStringField(request, "componentKey");
    const auto entityId = optionalStringField(request, "entityId");
    const auto variantOption = optionalStringField(request, "variantOption");
    QVariantMap initParams;
    if (request.contains("initParams") && !request.at("initParams").is_null()) {
      if (!request.at("initParams").is_object()) {
        throw Error("validation_error", "initParams must be an object");
      }
      initParams = variant(request.at("initParams")).toMap();
    }
    if (entityId.has_value()) {
      (void)sceneForEntity(doc, *entityId);
      select(*entityId);
    }
    if (!addComponent(componentKey, variantOption.value_or(QString{}), initParams)) {
      throw Error("validation_error", diagnostic_.toStdString());
    }
    return {{"document", document()},
            {"revision", revision()},
            {"playing", playing()},
            {"entityId", selected_.toStdString()},
            {"selectedComponents", jsonFromVariant(selectedComponents())},
            {"addableComponents", jsonFromVariant(addableComponents())}};
  }
  if (op == "removeComponent") {
    const auto &doc = typedDocument();
    ensureExpectedRevision(request, revision());
    const QString componentKey = requireNonEmptyStringField(request, "componentKey");
    const auto entityId = optionalStringField(request, "entityId");
    if (entityId.has_value()) {
      (void)sceneForEntity(doc, *entityId);
      select(*entityId);
    }
    if (!removeComponent(componentKey)) {
      throw Error("validation_error", diagnostic_.toStdString());
    }
    return {{"document", document()},
            {"revision", revision()},
            {"playing", playing()},
            {"entityId", selected_.toStdString()},
            {"selectedComponents", jsonFromVariant(selectedComponents())},
            {"addableComponents", jsonFromVariant(addableComponents())}};
  }
  if (op == "editComponentField") {
    const auto &doc = typedDocument();
    ensureExpectedRevision(request, revision());
    const QString componentKey = requireNonEmptyStringField(request, "componentKey");
    const QString fieldPath = requireNonEmptyStringField(request, "fieldPath");
    if (!request.contains("value")) {
      throw Error("validation_error", "value is required");
    }
    const QVariant value = variant(request.at("value"));
    const auto entityId = optionalStringField(request, "entityId");
    if (entityId.has_value()) {
      (void)sceneForEntity(doc, *entityId);
      select(*entityId);
    }
    if (!editComponentField(componentKey, fieldPath, value)) {
      throw Error("validation_error", diagnostic_.toStdString());
    }
    return {{"document", document()},
            {"revision", revision()},
            {"playing", playing()},
            {"entityId", selected_.toStdString()},
            {"selectedComponents", jsonFromVariant(selectedComponents())},
            {"addableComponents", jsonFromVariant(addableComponents())}};
  }
  if (op == "transaction") {
    (void)typedDocument();
    const auto expected = requireExpectedRevision(request);
    if (!request.contains("operations") || !request.at("operations").is_array()) {
      throw Error("validation_error", "operations must be an array");
    }
    commit(request.at("operations"), expected);
  } else if (op == "undo" || op == "redo") {
    (void)typedDocument();
    ensureExpectedRevision(request, revision());
    if (!(op == "undo" ? undo() : redo())) {
      throw Error("edit_error", diagnostic_.toStdString());
    }
  } else if (op == "save") {
    (void)typedDocument();
    if (request.contains("expectedRevision") && !request.at("expectedRevision").is_null()) {
      ensureExpectedRevision(request, revision());
    }
    const auto targetPath = optionalStringField(request, "path");
    if (!save(targetPath.value_or(QString{}))) {
      throw Error("file_error", diagnostic_.toStdString());
    }
  } else if (op == "start") {
    if (!start()) {
      throw Error("script_error", diagnostic_.toStdString());
    }
  } else if (op == "stop") {
    stop();
  } else if (op == "step") {
    if (!step()) {
      throw Error("script_error", diagnostic_.toStdString());
    }
  } else if (op == "select") {
    (void)typedDocument();
    if (!request.contains("entityId") || !request.at("entityId").is_string()) {
      throw Error("validation_error", "entityId must be a string");
    }
    select(QString::fromStdString(request.at("entityId").get<std::string>()));
  } else {
    throw Error("unavailable", "Unsupported editor operation");
  }
  return {{"document", document()},
          {"revision", revision()},
          {"playing", playing()}};
}
} // namespace nodetool::game
