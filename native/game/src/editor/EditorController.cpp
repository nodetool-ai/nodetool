#include "EditorController.h"
#include "NativeGameComponents.h"
#include "NativeGameJsonCodec.h"
#include "NativeGameReflection.h"
#include "core/PlayerInput.h"
#include "core/VisualHierarchy3D.h"
#include "scripts/ScriptHost.h"
#include <QColor>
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
using AuthoredEntity = std::variant<schema::NativeGameEntity, schema::NativeGame2dEntity>;

QVariant variant(const Json &value) {
  const Json wrapped{{"v", value}};
  return QJsonDocument::fromJson(QByteArray::fromStdString(wrapped.dump()))
      .object()
      .value(QStringLiteral("v"))
      .toVariant();
}

Json jsonFromVariant(const QVariant &value) {
  const auto wrapped = QJsonDocument(QJsonObject{{"v", QJsonValue::fromVariant(value)}})
                           .toJson(QJsonDocument::Compact);
  return Json::parse(wrapped.toStdString()).at("v");
}

QString qstringFromView(std::string_view sv) {
  return QString::fromUtf8(sv.data(), static_cast<qsizetype>(sv.size()));
}

QStringList variantDiscriminatorOptions(const schema::reflect::VariantMeta &variantMeta) {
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

ResolvedVariant resolveActiveVariant(const schema::reflect::VariantMeta &variantMeta,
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

void appendReflectedFields(QVariantList &out, const schema::reflect::StructMeta &meta,
                           const Json &obj, const QString &section, const QString &prefix,
                           int depth = 0,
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
        const Json &sub = present && obj.at(key).is_object() ? obj.at(key) : Json::object();
        appendReflectedFields(out, *nested, sub, QString::fromStdString(key), fieldPath + ".",
                              depth + 1, nullptr, componentPrefix);
      }
      continue;
    }
    if (field.kind == FieldKind::Variant) {
      if (!present && field.optional) {
        continue;
      }
      if (const auto variantMeta = schema::reflect::findVariantMeta(field.typeName)) {
        if (present && obj.at(key).is_object()) {
          const auto resolved = resolveActiveVariant(*variantMeta, obj.at(key));
          if (resolved.option != nullptr) {
            if (const auto nested = schema::reflect::findStructMeta(resolved.option->structName)) {
              appendReflectedFields(out, *nested, obj.at(key), QString::fromStdString(key),
                                    fieldPath + ".", depth + 1, &*variantMeta, componentPrefix);
            }
          }
        }
      }
      continue;
    }
    QString kind;
    if (field.kind == FieldKind::String) {
      kind = field.pattern.find('#') != std::string_view::npos ? "color" : "string";
    } else if (field.kind == FieldKind::Int) {
      kind = "int";
    } else if (field.kind == FieldKind::Double) {
      kind = "double";
    } else if (field.kind == FieldKind::Bool) {
      kind = "bool";
    } else if (field.kind == FieldKind::Enum) {
      kind = "enum";
    } else if (field.kind == FieldKind::Tuple &&
               (field.tupleSize == 2 || field.tupleSize == 3 || field.tupleSize == 4)) {
      kind = field.tupleSize == 2 ? "vec2" : field.tupleSize == 3 ? "vec3" : "quat";
    } else {
      continue;
    }
    if (!present && field.optional && key != "name" && key != "parentId" && depth == 0) {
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
    if (activeVariantMeta != nullptr && !activeVariantMeta->discriminatorField.empty() &&
        field.jsonKey == activeVariantMeta->discriminatorField) {
      const auto allVariantOpts = variantDiscriminatorOptions(*activeVariantMeta);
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

bool isDescriptorInDimension(const schema::components::ComponentDescriptor &desc, bool docIs2D) {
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

bool isComponentAttached(const AuthoredEntity &entity, schema::components::AuthoredComponentId id) {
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
    return e3d != nullptr ? !e3d->props.empty() : (e2d != nullptr && !e2d->props.empty());
  case AuthoredComponentId::AssetRefs:
    return e3d != nullptr ? !e3d->assetIds.empty() : (e2d != nullptr && !e2d->assetIds.empty());
  case AuthoredComponentId::Behaviors:
    return e3d != nullptr ? !e3d->behaviors.empty() : (e2d != nullptr && !e2d->behaviors.empty());
  case AuthoredComponentId::PrefabInstance:
    return e3d != nullptr ? e3d->prefabId.has_value()
                          : (e2d != nullptr && e2d->prefabId.has_value());
  case AuthoredComponentId::Count:
    break;
  }
  return false;
}

Json buildDefaultComponentPayload(const schema::components::ComponentDescriptor &desc,
                                  const AuthoredEntity &entity, const QString &variantOption,
                                  const QVariantMap &initParams) {
  using schema::components::AuthoredComponentId;
  using schema::components::ReflectionTarget;

  std::string chosenVariant;
  if (desc.reflectionKind == ReflectionTarget::Variant) {
    chosenVariant =
        variantOption.isEmpty() ? std::string(desc.defaultVariant) : variantOption.toStdString();
    const auto variantMeta = schema::reflect::findVariantMeta(desc.reflectionName);
    if (!variantMeta || findVariantOptionForDiscriminator(*variantMeta, chosenVariant) == nullptr) {
      throw Error("validation_error",
                  "Unknown variant option for " + std::string(desc.key) + ": " + chosenVariant);
    }
  }

  Json payload = Json::object();
  switch (desc.id) {
  case AuthoredComponentId::Body3D: {
    bool hasMeshCollider = false;
    if (const auto *e3d = std::get_if<schema::NativeGameEntity>(&entity);
        e3d != nullptr && e3d->collider.has_value()) {
      hasMeshCollider = std::holds_alternative<schema::NativeGameColliderOption1>(*e3d->collider);
    }
    payload = Json{{"type", hasMeshCollider ? "static" : "dynamic"},
                   {"mass", 1.0},
                   {"velocity", Json::array({0.0, 0.0, 0.0})}};
    break;
  }
  case AuthoredComponentId::Collider3D: {
    if (chosenVariant == "mesh") {
      payload = Json{{"shape", "mesh"}, {"sensor", false}, {"layer", 0}, {"mask", 65535}};
    } else {
      payload = Json{{"shape", chosenVariant}, {"halfExtents", Json::array({0.5, 0.5, 0.5})},
                     {"radius", 0.5},          {"halfHeight", 0.5},
                     {"sensor", false},        {"layer", 0},
                     {"mask", 65535}};
    }
    break;
  }
  case AuthoredComponentId::Character3D:
    payload =
        Json{{"speed", 5.0}, {"jumpSpeed", 6.0}, {"maxSlopeDegrees", 45.0}, {"stepHeight", 0.3}};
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
        {"projection", {{"kind", "perspective"}, {"fov", 60.0}, {"near", 0.1}, {"far", 1000.0}}},
        {"behavior", {{"kind", "fixed"}}}};
    break;
  case AuthoredComponentId::Animator3D:
    payload = Json{{"clips", Json::object()}, {"playbackRate", 1.0}, {"loop", true}};
    break;
  case AuthoredComponentId::Light3D: {
    if (chosenVariant == "directional") {
      payload = Json{
          {"kind", "directional"}, {"color", "#ffffff"}, {"intensity", 1.0}, {"castShadow", false}};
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
    payload =
        Json{{"size", {{"x", 1.0}, {"y", 1.0}, {"z", 1.0}}}, {"opacity", 1.0}, {"renderOrder", 0}};
    break;
  case AuthoredComponentId::Particles3D:
    payload = Json{{"emitters", Json::array({Json{{"id", "emitter-1"}}})}};
    break;
  case AuthoredComponentId::Body2D:
    payload = Json{{"type", "static"}, {"velocity", {{"x", 0.0}, {"y", 0.0}}}};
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
    payload =
        Json{{"frames", Json::array({Json{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}}})},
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
    payload = Json{{"color", "#ffffff"}, {"intensity", 1.0}, {"radius", 4.0}, {"falloff", 1.0}};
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
    throw Error("validation_error", "Component cannot be added: " + std::string(desc.key));
  }

  for (auto it = initParams.cbegin(); it != initParams.cend(); ++it) {
    payload[it.key().toStdString()] = jsonFromVariant(it.value());
  }
  return payload;
}

Json switchVariantPayload(const schema::components::ComponentDescriptor &desc,
                          const AuthoredEntity &entity, const Json &currentObj,
                          const QString &newVariant) {
  const auto variantMeta = schema::reflect::findVariantMeta(desc.reflectionName);
  if (!variantMeta) {
    throw Error("validation_error", "Component is not a variant: " + std::string(desc.key));
  }
  const std::string targetDisc = newVariant.toStdString();
  const auto *targetOption = findVariantOptionForDiscriminator(*variantMeta, targetDisc);
  if (targetOption == nullptr) {
    throw Error("validation_error",
                "Unknown variant option for " + std::string(desc.key) + ": " + targetDisc);
  }
  const auto currentResolved = resolveActiveVariant(*variantMeta, currentObj);
  if (currentResolved.option != nullptr &&
      currentResolved.option->structName == targetOption->structName && currentObj.is_object()) {
    Json updated = currentObj;
    updated[std::string(variantMeta->discriminatorField)] = targetDisc;
    return updated;
  }

  Json next = buildDefaultComponentPayload(desc, entity, newVariant, {});
  const auto targetStruct = schema::reflect::findStructMeta(targetOption->structName);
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
        if (curField.jsonKey == targetField.jsonKey && curField.kind == targetField.kind &&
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

const std::vector<schema::NativeGameScript> &scriptsOf(const schema::NativeGameDocument &doc) {
  static const std::vector<schema::NativeGameScript> empty;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return doc3d->scripts;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return doc2d->scripts;
  }
  return empty;
}

AuthoredEntity findAuthoredEntity(const schema::NativeGameDocument &doc, const QString &id,
                                  std::string_view preferredScene = {}) {
  const std::string target = id.toStdString();
  if (target.empty()) {
    throw Error("validation_error", "Select an entity first");
  }
  auto search = [&](const auto &scenes) -> std::optional<AuthoredEntity> {
    if (!preferredScene.empty()) {
      for (const auto &scene : scenes) {
        if (scene.id != preferredScene) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (entity.id == target) {
            return AuthoredEntity{entity};
          }
        }
      }
    }
    for (const auto &scene : scenes) {
      for (const auto &entity : scene.entities) {
        if (entity.id == target) {
          return AuthoredEntity{entity};
        }
      }
    }
    return std::nullopt;
  };
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    if (auto found = search(doc3d->scenes)) {
      return *found;
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    if (auto found = search(doc2d->scenes)) {
      return *found;
    }
  }
  throw Error("validation_error", "Select an entity first");
}

std::string sceneForEntity(const schema::NativeGameDocument &doc, const QString &id,
                           std::string_view preferredScene = {}) {
  const std::string target = id.toStdString();
  if (target.empty()) {
    throw Error("validation_error", "Entity not found");
  }
  auto search = [&](const auto &scenes) -> std::optional<std::string> {
    if (!preferredScene.empty()) {
      for (const auto &scene : scenes) {
        if (scene.id != preferredScene) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (entity.id == target) {
            return scene.id;
          }
        }
      }
    }
    for (const auto &scene : scenes) {
      for (const auto &entity : scene.entities) {
        if (entity.id == target) {
          return scene.id;
        }
      }
    }
    return std::nullopt;
  };
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    if (auto found = search(doc3d->scenes)) {
      return *found;
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    if (auto found = search(doc2d->scenes)) {
      return *found;
    }
  }
  throw Error("validation_error", "Entity not found");
}

std::string makeUniqueEntityId(const std::string &base, std::unordered_set<std::string> &usedIds,
                               const std::string &suffix = {}) {
  std::string root = base;
  if (root.empty()) {
    root = "entity";
  }
  if (!suffix.empty()) {
    const std::string candidate = root + suffix;
    if (!usedIds.contains(candidate)) {
      usedIds.insert(candidate);
      return candidate;
    }
    for (int n = 2; n < 100000; ++n) {
      const std::string numbered = candidate + std::to_string(n);
      if (!usedIds.contains(numbered)) {
        usedIds.insert(numbered);
        return numbered;
      }
    }
  } else {
    if (!usedIds.contains(root)) {
      usedIds.insert(root);
      return root;
    }
    for (int n = 2; n < 100000; ++n) {
      const std::string numbered = root + "_" + std::to_string(n);
      if (!usedIds.contains(numbered)) {
        usedIds.insert(numbered);
        return numbered;
      }
    }
  }
  throw Error("resource_limit", "Could not allocate unique entity ID");
}

QString backendDisplayName(const std::string &raw) {
  if (raw == "0") {
    return QStringLiteral("Null");
  }
  if (raw == "1") {
    return QStringLiteral("Vulkan");
  }
  if (raw == "2") {
    return QStringLiteral("OpenGL");
  }
  if (raw == "3") {
    return QStringLiteral("D3D11");
  }
  if (raw == "4") {
    return QStringLiteral("Metal");
  }
  if (raw == "5") {
    return QStringLiteral("D3D12");
  }
  return QString::fromStdString(raw);
}

Json authoredEntityToJson(const AuthoredEntity &entity) {
  return std::visit([](const auto &value) { return schema::toJson(value); }, entity);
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

std::string computeAssetKey(const QString &path, const schema::NativeGameDocument &doc) {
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
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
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
    if (!assetLoad_.valid() ||
        assetLoad_.wait_for(std::chrono::seconds(0)) != std::future_status::ready) {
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
          document_ ? std::get_if<schema::NativeGame3dDocument>(&document_->typed()) : nullptr;
      if (loaded.error.isEmpty() && doc3d && !doc3d->assets.empty()) {
        std::vector<AssetManifestEntry> manifestEntries;
        manifestEntries.reserve(doc3d->assets.size());
        for (const auto &asset : doc3d->assets) {
          AssetManifestEntry entry;
          entry.id = asset.id;
          entry.kind = std::string(schema::toJsonString(asset.kind));
          entry.path = asset.path;
          entry.digest = asset.digest;
          entry.size = static_cast<std::size_t>(std::max<std::int64_t>(0, asset.size));
          entry.dependencies = asset.dependencies;
          if (asset.importSettings.has_value()) {
            AssetImportSettings settings;
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxVertices) &&
                asset.importSettings->maxVertices >= 0) {
              settings.maxVertices = static_cast<std::size_t>(asset.importSettings->maxVertices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxIndices) &&
                asset.importSettings->maxIndices >= 0) {
              settings.maxIndices = static_cast<std::size_t>(asset.importSettings->maxIndices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxNodes) &&
                asset.importSettings->maxNodes >= 0) {
              settings.maxNodes = static_cast<std::size_t>(asset.importSettings->maxNodes);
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
      emit diagnosticChanged();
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
    const qulonglong tick = currentTick();
    const double score = currentScore();
    const double cpuMs = renderCpuMs();
    const double gpuMs = gpuFrameMs();
    if (tick != lastObservedTick_ || score != lastObservedScore_ || cpuMs != lastObservedCpuMs_ ||
        gpuMs != lastObservedGpuMs_) {
      lastObservedTick_ = tick;
      lastObservedScore_ = score;
      lastObservedCpuMs_ = cpuMs;
      lastObservedGpuMs_ = gpuMs;
      emit playbackChanged();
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
      connect(socket, &QLocalSocket::disconnected, this, [this] { --connections_; });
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
              throw Error("protocol_error", "Unsupported editor protocol version");
            }
            const auto id = request.at("requestId").get<std::string>();
            if (id.empty() || id.size() > 128) {
              throw Error("validation_error", "Request ID required");
            }
            if (requests_.contains(id)) {
              const auto &cached = requests_.at(id);
              if (cached.first != request) {
                throw Error("conflict", "Request ID reused with different payload");
              }
              socket->write(QByteArray::fromStdString(cached.second.dump()) + '\n');
              continue;
            }
            response = {{"requestId", request.value("requestId", std::string{})},
                        {"status", "ok"},
                        {"result", dispatch(request)}};
          } catch (const Error &e) {
            response = {
                {"requestId", request.value("requestId", std::string{})},
                {"status", "error"},
                {"error",
                 {{"code", e.code}, {"message", e.what()}, {"currentRevision", revision()}}}};
          } catch (const std::exception &e) {
            response = {{"status", "error"},
                        {"error", {{"code", "validation_error"}, {"message", e.what()}}}};
          }
          const auto bytes = QByteArray::fromStdString(response.dump()) + '\n';
          if (request.is_object() && request.contains("requestId") &&
              request["requestId"].is_string()) {
            const auto id = request["requestId"].get<std::string>();
            const auto size = request.dump().size() + response.dump().size();
            while (!requestOrder_.empty() &&
                   (requests_.size() >= 64 || requestBytes_ + size > 16 * 1024 * 1024)) {
              const auto old = requestOrder_.front();
              requestOrder_.pop_front();
              requestBytes_ -=
                  requests_[old].first.dump().size() + requests_[old].second.dump().size();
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
      connect(socket, &QLocalSocket::disconnected, socket, &QObject::deleteLater);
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
        auto frame = jsonSaves_.stepTyped(*session_, movementInputTyped(inputActions, docIs2D));
        mailbox_->publishTyped(std::move(frame));
      } catch (const std::exception &e) {
        playbackError_ = e.what();
        const auto error = QString::fromUtf8(e.what());
        QMetaObject::invokeMethod(
            this,
            [this, error] {
              diagnostic_ = error;
              timer_.stop();
              emit diagnosticChanged();
              emit playbackChanged();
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

Json EditorController::document() const { return schema::toJson(typedDocument()); }

qulonglong EditorController::revision() const {
  return document_ ? static_cast<qulonglong>(documentRevisionOf(document_->typed())) : 0;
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
          row.insert(QStringLiteral("parentId"), QString::fromStdString(*entity.parentId));
        }
        rows.push_back(std::move(row));
      }
    }
  };
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    appendScenes(doc3d->scenes);
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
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
                 QString::fromUtf8(kindSv.data(), static_cast<qsizetype>(kindSv.size())));
      row.insert(QStringLiteral("path"), QString::fromStdString(asset.path));
      row.insert(QStringLiteral("digest"), QString::fromStdString(asset.digest));
      row.insert(QStringLiteral("size"), static_cast<qint64>(asset.size));
      rows.push_back(std::move(row));
    }
  };
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    appendAssets(doc3d->assets);
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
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
    row.insert(QStringLiteral("stateVersion"), static_cast<qint64>(script.stateVersion));
    rows.push_back(std::move(row));
  }
  return rows;
}

std::string EditorController::resolveActiveSceneId(const schema::NativeGameDocument &doc) const {
  const std::string requested = activeSceneId_.toStdString();
  auto resolve = [&](const auto &scenes, const std::string &initial) -> std::string {
    if (!requested.empty()) {
      for (const auto &scene : scenes) {
        if (scene.id == requested) {
          return scene.id;
        }
      }
    }
    if (!initial.empty()) {
      for (const auto &scene : scenes) {
        if (scene.id == initial) {
          return scene.id;
        }
      }
    }
    if (!scenes.empty()) {
      return scenes.front().id;
    }
    return {};
  };
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return resolve(doc3d->scenes, doc3d->initialSceneId);
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return resolve(doc2d->scenes, doc2d->initialSceneId);
  }
  return {};
}

EditorController::AuthoredEntity
EditorController::findActiveAuthoredEntity(const schema::NativeGameDocument &doc,
                                           const QString &id) const {
  return findAuthoredEntity(doc, id, resolveActiveSceneId(doc));
}

std::string EditorController::sceneForActiveEntity(const schema::NativeGameDocument &doc,
                                                   const QString &id) const {
  return sceneForEntity(doc, id, resolveActiveSceneId(doc));
}

bool EditorController::repairSelectionAndScene() {
  bool selectionDidChange = false;
  if (!document_) {
    if (!activeSceneId_.isEmpty()) {
      activeSceneId_.clear();
      emit activeSceneChanged();
    }
    if (!selectedIds_.isEmpty() || !selected_.isEmpty()) {
      selectedIds_.clear();
      selected_.clear();
      selectionDidChange = true;
    }
    return selectionDidChange;
  }
  const auto &doc = document_->typed();
  const QString resolvedScene = QString::fromStdString(resolveActiveSceneId(doc));
  if (activeSceneId_ != resolvedScene) {
    activeSceneId_ = resolvedScene;
    emit activeSceneChanged();
  }
  std::unordered_set<QString> validIds;
  const std::string sceneStr = resolvedScene.toStdString();
  auto collectIds = [&](const auto &scenes) {
    for (const auto &scene : scenes) {
      if (scene.id == sceneStr) {
        for (const auto &entity : scene.entities) {
          validIds.insert(QString::fromStdString(entity.id));
        }
        break;
      }
    }
  };
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    collectIds(doc3d->scenes);
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    collectIds(doc2d->scenes);
  }
  QStringList kept;
  for (const auto &id : selectedIds_) {
    if (validIds.contains(id) && !kept.contains(id)) {
      kept.push_back(id);
    }
  }
  if (kept != selectedIds_) {
    selectedIds_ = kept;
    selectionDidChange = true;
  }
  const QString nextPrimary =
      selectedIds_.isEmpty() ? QString{}
                             : (selectedIds_.contains(selected_) ? selected_ : selectedIds_.back());
  if (selected_ != nextPrimary) {
    selected_ = nextPrimary;
    selectionDidChange = true;
  }
  return selectionDidChange;
}

void EditorController::syncModels() {
  const auto *doc = document_ ? &document_->typed() : nullptr;
  const QString resolvedScene =
      doc ? QString::fromStdString(resolveActiveSceneId(*doc)) : QString{};
  sceneModel_.sync(doc, resolvedScene);
  entityTreeModel_.sync(doc, resolvedScene, selectedIds_);
  inspectorModel_.sync(doc, resolvedScene, selected_,
                       drag_.has_value() ? &drag_->preview : nullptr);
  addableComponentModel_.sync(doc, resolvedScene, selected_);
}

void EditorController::syncSelectionModels() {
  entityTreeModel_.setSelectedIds(selectedIds_);
  const auto *doc = document_ ? &document_->typed() : nullptr;
  const QString resolvedScene =
      doc ? QString::fromStdString(resolveActiveSceneId(*doc)) : QString{};
  inspectorModel_.sync(doc, resolvedScene, selected_);
  addableComponentModel_.sync(doc, resolvedScene, selected_);
}

QString EditorController::selectedName() const {
  if (!document_ || selected_.isEmpty()) {
    return {};
  }
  try {
    const auto authored = findActiveAuthoredEntity(document_->typed(), selected_);
    return std::visit([](const auto &e) { return QString::fromStdString(e.name); }, authored);
  } catch (...) {
    return {};
  }
}

QString EditorController::selectedParentId() const {
  if (!document_ || selected_.isEmpty()) {
    return {};
  }
  try {
    const auto authored = findActiveAuthoredEntity(document_->typed(), selected_);
    return std::visit(
        [](const auto &e) {
          return e.parentId.has_value() ? QString::fromStdString(*e.parentId) : QString{};
        },
        authored);
  } catch (...) {
    return {};
  }
}

QString EditorController::documentTitle() const {
  if (!document_) {
    return {};
  }
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    return QString::fromStdString(doc3d->title);
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    return QString::fromStdString(doc2d->title);
  }
  return {};
}

int EditorController::entityCount() const {
  if (!document_) {
    return 0;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId) {
        return static_cast<int>(scene.entities.size());
      }
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId) {
        return static_cast<int>(scene.entities.size());
      }
    }
  }
  return 0;
}

bool EditorController::needsPlayRestart() const {
  return bool(session_) && (editEffect_ == QStringLiteral("restart") || !playbackError_.empty() ||
                            session_->irrecoverable());
}

bool EditorController::canUndo() const {
  if (!document_ || undoDepth_ == 0) {
    return false;
  }
  return externalEdit_ || (localRevision_.has_value() && *localRevision_ == revision());
}

bool EditorController::canRedo() const {
  if (!document_ || redoDepth_ == 0) {
    return false;
  }
  return externalEdit_ || (localRevision_.has_value() && *localRevision_ == revision());
}

qulonglong EditorController::currentTick() const {
  const auto frame = mailbox_ ? mailbox_->latestTyped() : nullptr;
  if (!frame) {
    return 0;
  }
  if (const auto *f3d = std::get_if<schema::NativeFrame3D>(frame.get())) {
    return static_cast<qulonglong>(std::max<std::int64_t>(0, f3d->tick));
  }
  if (const auto *f2d = std::get_if<schema::NativeFrame2D>(frame.get())) {
    return static_cast<qulonglong>(std::max<std::int64_t>(0, f2d->tick));
  }
  return 0;
}

double EditorController::currentScore() const {
  const auto frame = mailbox_ ? mailbox_->latestTyped() : nullptr;
  if (!frame) {
    return 0.0;
  }
  if (const auto *f3d = std::get_if<schema::NativeFrame3D>(frame.get())) {
    return f3d->score;
  }
  if (const auto *f2d = std::get_if<schema::NativeFrame2D>(frame.get())) {
    return f2d->score;
  }
  return 0.0;
}

QString EditorController::renderBackend() const {
  if (!viewport_) {
    return {};
  }
  return backendDisplayName(viewport_->reportTyped().backend);
}

double EditorController::renderCpuMs() const {
  if (!viewport_) {
    return 0.0;
  }
  return viewport_->reportTyped().renderCpuMs.value_or(0.0);
}

double EditorController::gpuFrameMs() const {
  if (!viewport_) {
    return 0.0;
  }
  return viewport_->reportTyped().gpuFrameMs.value_or(0.0);
}

bool EditorController::gpuTimestampsSupported() const {
  if (!viewport_) {
    return false;
  }
  return viewport_->reportTyped().gpuTimestampsSupported.value_or(false);
}

void EditorController::setTransformTool(const QString &tool) {
  if (tool != QStringLiteral("translate") && tool != QStringLiteral("rotate") &&
      tool != QStringLiteral("scale")) {
    return;
  }
  if (transformTool_ == tool) {
    return;
  }
  transformTool_ = tool;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setCoordinateSpace(const QString &space) {
  if (space != QStringLiteral("world") && space != QStringLiteral("local")) {
    return;
  }
  if (coordinateSpace_ == space) {
    return;
  }
  coordinateSpace_ = space;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setSnapEnabled(bool enabled) {
  if (snapEnabled_ == enabled) {
    return;
  }
  snapEnabled_ = enabled;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setSnapMove(double value) {
  if (!std::isfinite(value) || value < 0.0 || snapMove_ == value) {
    return;
  }
  snapMove_ = value;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setSnapRotate(double value) {
  if (!std::isfinite(value) || value < 0.0 || snapRotate_ == value) {
    return;
  }
  snapRotate_ = value;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setSnapScale(double value) {
  if (!std::isfinite(value) || value < 0.0 || snapScale_ == value) {
    return;
  }
  snapScale_ = value;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setPivotMode(const QString &mode) {
  if (mode != QStringLiteral("center") && mode != QStringLiteral("active") &&
      mode != QStringLiteral("individual")) {
    return;
  }
  if (pivotMode_ == mode) {
    return;
  }
  pivotMode_ = mode;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setFlyCamera(bool enabled) {
  if (flyCamera_ == enabled) {
    return;
  }
  flyCamera_ = enabled;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setOrthographic(bool enabled) {
  if (orthographic_ == enabled) {
    return;
  }
  orthographic_ = enabled;
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setOverlaysMask(int mask) {
  if (overlaysMask_ == mask) {
    return;
  }
  overlaysMask_ = mask;
  emit viewportSettingsChanged();
  emit changed();
}

QVariantMap EditorController::selection() const {
  try {
    return variant(authoredEntityToJson(findActiveAuthoredEntity(typedDocument(), selected_)))
        .toMap();
  } catch (...) {
    return {};
  }
}

QString EditorController::saveState() const {
  return dirty_ ? QStringLiteral("Unsaved draft") : QStringLiteral("Saved");
}

void EditorController::openDocumentTyped(schema::NativeGameDocument doc, QString path) {
  auto candidate = std::make_unique<Document>(std::move(doc));
  compileTyped(candidate->typed());
  stop();
  document_ = std::move(candidate);
  path_ = std::move(path);
  selected_.clear();
  selectedIds_.clear();
  activeSceneId_.clear();
  activeSceneId_ = QString::fromStdString(resolveActiveSceneId(document_->typed()));
  dirty_ = false;
  undoDepth_ = 0;
  redoDepth_ = 0;
  savedPlaySnapshot_.reset();
  pendingPicks_.clear();
  editEffect_.clear();
  savedBase_ = document_->typed();
  localRevision_.reset();
  diagnostic_.clear();
  drag_.reset();
  camera_.reset();
  syncModels();
  publish();
  emit activeSceneChanged();
  emit selectionChanged();
  emit documentChanged();
  emit saveStateChanged();
  emit playbackChanged();
  emit diagnosticChanged();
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
    emit saveStateChanged();
    emit changed();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::save(const QString &requested) {
  try {
    const auto &current = typedDocument();
    auto target = requested.isEmpty() ? path_ : QFileInfo(requested).absoluteFilePath();
    if (target.isEmpty()) {
      throw Error("file_error", "Choose a save path");
    }
    if (target == path_ && QFile::exists(target)) {
      bool changedExternally = !savedBase_.has_value();
      if (!changedExternally) {
        try {
          changedExternally = validateDocumentTyped(read(target)) != *savedBase_;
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
        throw Error("conflict", "Saved document changed externally. Reopen before saving.");
      }
    }
    write(target, schema::toJson(current));
    savedBase_ = current;
    path_ = target;
    dirty_ = false;
    QFile::remove(path_ + ".draft.json");
    diagnostic_.clear();
    emit saveStateChanged();
    emit diagnosticChanged();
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
      diagnostic_ = QStringLiteral("Edit accepted, but draft recovery could not be written: ") +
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

void EditorController::selectScene(const QString &sceneId) {
  if (!document_ || sceneId.isEmpty() || sceneId == activeSceneId_) {
    return;
  }
  const std::string target = sceneId.toStdString();
  bool found = false;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == target) {
        found = true;
        break;
      }
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == target) {
        found = true;
        break;
      }
    }
  }
  if (!found) {
    return;
  }
  drag_.reset();
  activeSceneId_ = sceneId;
  const bool hadSelection = !selectedIds_.isEmpty() || !selected_.isEmpty();
  selected_.clear();
  selectedIds_.clear();
  syncModels();
  publish();
  emit activeSceneChanged();
  emit documentChanged();
  if (hadSelection) {
    emit selectionChanged();
  }
}

void EditorController::select(const QString &id) {
  QStringList nextIds;
  if (!id.isEmpty()) {
    nextIds.push_back(id);
  }
  if (selected_ == id && selectedIds_ == nextIds) {
    return;
  }
  selected_ = id;
  selectedIds_ = std::move(nextIds);
  syncSelectionModels();
  emit selectionChanged();
  emit changed();
}

void EditorController::selectAdditive(const QString &id) {
  if (id.isEmpty()) {
    return;
  }
  const qsizetype existing = selectedIds_.indexOf(id);
  if (existing >= 0) {
    selectedIds_.removeAt(existing);
    selected_ = selectedIds_.isEmpty() ? QString{} : selectedIds_.back();
  } else {
    selectedIds_.push_back(id);
    selected_ = id;
  }
  syncSelectionModels();
  emit selectionChanged();
  emit changed();
}

void EditorController::selectAll() {
  if (!document_) {
    return;
  }
  QStringList allIds;
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId) {
        for (const auto &entity : scene.entities) {
          allIds.push_back(QString::fromStdString(entity.id));
        }
        break;
      }
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId) {
        for (const auto &entity : scene.entities) {
          allIds.push_back(QString::fromStdString(entity.id));
        }
        break;
      }
    }
  }
  selectedIds_ = std::move(allIds);
  selected_ = selectedIds_.isEmpty() ? QString{} : selectedIds_.back();
  syncSelectionModels();
  emit selectionChanged();
  emit changed();
}

void EditorController::clearSelection() {
  if (selectedIds_.isEmpty() && selected_.isEmpty()) {
    return;
  }
  selectedIds_.clear();
  selected_.clear();
  syncSelectionModels();
  emit selectionChanged();
  emit changed();
}

bool EditorController::copySelection() {
  if (!document_ || selectedIds_.isEmpty()) {
    return false;
  }
  const auto &doc = document_->typed();
  const std::string sceneId = resolveActiveSceneId(doc);
  std::unordered_set<std::string> wanted;
  for (const auto &id : selectedIds_) {
    wanted.insert(id.toStdString());
  }
  std::vector<AuthoredEntity> copied;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id != sceneId) {
        continue;
      }
      for (const auto &entity : scene.entities) {
        if (wanted.contains(entity.id)) {
          copied.emplace_back(entity);
        }
      }
      break;
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id != sceneId) {
        continue;
      }
      for (const auto &entity : scene.entities) {
        if (wanted.contains(entity.id)) {
          copied.emplace_back(entity);
        }
      }
      break;
    }
  }
  if (copied.empty()) {
    return false;
  }
  clipboard_ = std::move(copied);
  clipboardIs2D_ = is2D();
  return true;
}

bool EditorController::pasteEntities(const std::vector<AuthoredEntity> &sourceEntities,
                                     bool sourceIs2D) {
  try {
    if (!document_ || sourceEntities.empty() || sourceIs2D != is2D()) {
      return false;
    }
    const auto &doc = typedDocument();
    const std::string sceneId = resolveActiveSceneId(doc);
    std::unordered_set<std::string> usedIds;
    auto collectUsed = [&](const auto &scenes) {
      for (const auto &scene : scenes) {
        if (scene.id == sceneId) {
          for (const auto &entity : scene.entities) {
            usedIds.insert(entity.id);
          }
          break;
        }
      }
    };
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      collectUsed(doc3d->scenes);
    } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
      collectUsed(doc2d->scenes);
    }

    std::unordered_map<std::string, std::string> idMap;
    for (const auto &entry : sourceEntities) {
      const std::string oldId = std::visit([](const auto &e) { return e.id; }, entry);
      idMap.emplace(oldId, makeUniqueEntityId(oldId, usedIds, "_copy"));
    }

    QStringList createdIds;
    if (sourceIs2D) {
      std::vector<schema::NativeGame2dOperation> ops;
      ops.reserve(sourceEntities.size());
      for (const auto &entry : sourceEntities) {
        auto cloned = std::get<schema::NativeGame2dEntity>(entry);
        const std::string oldId = cloned.id;
        cloned.id = idMap.at(oldId);
        cloned.omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_id);
        bool parentInBatch = false;
        if (cloned.parentId.has_value()) {
          if (const auto it = idMap.find(*cloned.parentId); it != idMap.end()) {
            cloned.parentId = it->second;
            parentInBatch = true;
          } else if (!usedIds.contains(*cloned.parentId)) {
            cloned.parentId.reset();
          }
        }
        if (!parentInBatch) {
          cloned.transform.x += 0.25;
          cloned.transform.omittedFields_.reset();
          cloned.omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_transform);
        }
        createdIds.push_back(QString::fromStdString(cloned.id));
        schema::NativeGame2dOperationAddEntity op;
        op.kind = "addEntity";
        op.sceneId = sceneId;
        op.entity = std::move(cloned);
        op.omittedFields_.reset();
        ops.emplace_back(std::move(op));
      }
      commitTyped(std::move(ops), revision());
    } else {
      std::vector<schema::NativeGameOperation> ops;
      ops.reserve(sourceEntities.size());
      for (const auto &entry : sourceEntities) {
        auto cloned = std::get<schema::NativeGameEntity>(entry);
        const std::string oldId = cloned.id;
        cloned.id = idMap.at(oldId);
        cloned.omittedFields_.reset(schema::NativeGameEntity::kOmitted_id);
        bool parentInBatch = false;
        if (cloned.parentId.has_value()) {
          if (const auto it = idMap.find(*cloned.parentId); it != idMap.end()) {
            cloned.parentId = it->second;
            parentInBatch = true;
          } else if (!usedIds.contains(*cloned.parentId)) {
            cloned.parentId.reset();
          }
        }
        if (!parentInBatch) {
          cloned.transform.position[0] += 0.5;
          cloned.transform.omittedFields_.reset();
          cloned.omittedFields_.reset(schema::NativeGameEntity::kOmitted_transform);
        }
        createdIds.push_back(QString::fromStdString(cloned.id));
        schema::NativeGameOperationAddEntity op;
        op.kind = "addEntity";
        op.sceneId = sceneId;
        op.entity = std::move(cloned);
        op.omittedFields_.reset();
        ops.emplace_back(std::move(op));
      }
      commitTyped(std::move(ops), revision());
    }
    selectedIds_ = std::move(createdIds);
    selected_ = selectedIds_.isEmpty() ? QString{} : selectedIds_.back();
    syncSelectionModels();
    emit selectionChanged();
    emit changed();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::pasteSelection() { return pasteEntities(clipboard_, clipboardIs2D_); }

bool EditorController::duplicateSelection() {
  if (!document_ || selectedIds_.isEmpty()) {
    return false;
  }
  const auto &doc = document_->typed();
  const std::string sceneId = resolveActiveSceneId(doc);
  std::unordered_set<std::string> wanted;
  for (const auto &id : selectedIds_) {
    wanted.insert(id.toStdString());
  }
  std::vector<AuthoredEntity> snapshot;
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id != sceneId) {
        continue;
      }
      for (const auto &entity : scene.entities) {
        if (wanted.contains(entity.id)) {
          snapshot.emplace_back(entity);
        }
      }
      break;
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id != sceneId) {
        continue;
      }
      for (const auto &entity : scene.entities) {
        if (wanted.contains(entity.id)) {
          snapshot.emplace_back(entity);
        }
      }
      break;
    }
  }
  return pasteEntities(snapshot, is2D());
}

bool EditorController::deleteSelection() {
  try {
    if (!document_ || selectedIds_.isEmpty()) {
      return false;
    }
    const auto &doc = typedDocument();
    const std::string sceneId = resolveActiveSceneId(doc);
    std::unordered_set<std::string> doomed;
    for (const auto &id : selectedIds_) {
      doomed.insert(id.toStdString());
    }
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      std::vector<schema::NativeGameOperation> ops;
      for (const auto &scene : doc3d->scenes) {
        if (scene.id != sceneId) {
          continue;
        }
        // Unparent surviving children of doomed entities before removal.
        for (const auto &entity : scene.entities) {
          if (!doomed.contains(entity.id) && entity.parentId.has_value() &&
              doomed.contains(*entity.parentId)) {
            auto updated = entity;
            updated.parentId.reset();
            schema::NativeGameOperationUpdateEntity uOp;
            uOp.kind = "updateEntity";
            uOp.sceneId = sceneId;
            uOp.entity = std::move(updated);
            uOp.omittedFields_.reset();
            ops.emplace_back(std::move(uOp));
          }
        }
        for (const auto &entity : scene.entities) {
          if (doomed.contains(entity.id)) {
            schema::NativeGameOperationRemoveEntity rOp;
            rOp.kind = "removeEntity";
            rOp.sceneId = sceneId;
            rOp.entityId = entity.id;
            rOp.omittedFields_.reset();
            ops.emplace_back(std::move(rOp));
          }
        }
        break;
      }
      if (ops.empty()) {
        return false;
      }
      commitTyped(std::move(ops), revision());
    } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
      std::vector<schema::NativeGame2dOperation> ops;
      for (const auto &scene : doc2d->scenes) {
        if (scene.id != sceneId) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (!doomed.contains(entity.id) && entity.parentId.has_value() &&
              doomed.contains(*entity.parentId)) {
            auto updated = entity;
            updated.parentId.reset();
            schema::NativeGame2dOperationUpdateEntity uOp;
            uOp.kind = "updateEntity";
            uOp.sceneId = sceneId;
            uOp.entity = std::move(updated);
            uOp.omittedFields_.reset();
            ops.emplace_back(std::move(uOp));
          }
        }
        for (const auto &entity : scene.entities) {
          if (doomed.contains(entity.id)) {
            schema::NativeGameOperationRemoveEntity rOp;
            rOp.kind = "removeEntity";
            rOp.sceneId = sceneId;
            rOp.entityId = entity.id;
            rOp.omittedFields_.reset();
            ops.emplace_back(std::move(rOp));
          }
        }
        break;
      }
      if (ops.empty()) {
        return false;
      }
      commitTyped(std::move(ops), revision());
    }
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::reparentEntity(const QString &entityId, const QString &newParentId) {
  try {
    const auto &doc = typedDocument();
    const std::string sceneId = resolveActiveSceneId(doc);
    const std::string childStr = entityId.toStdString();
    const std::string parentStr = newParentId.toStdString();
    if (childStr.empty()) {
      throw Error("validation_error", "Entity ID cannot be empty");
    }
    if (childStr == parentStr) {
      throw Error("validation_error", "Entity cannot be its own parent");
    }

    auto checkCycleAndBuildParentMap = [&](const auto &entities) {
      std::unordered_map<std::string, std::string> parents;
      bool foundChild = false;
      bool foundParent = parentStr.empty();
      for (const auto &e : entities) {
        if (e.id == childStr) {
          foundChild = true;
        }
        if (!parentStr.empty() && e.id == parentStr) {
          foundParent = true;
        }
        if (e.parentId.has_value()) {
          parents.emplace(e.id, *e.parentId);
        }
      }
      if (!foundChild) {
        throw Error("validation_error", "Entity not found in active scene");
      }
      if (!foundParent) {
        throw Error("validation_error", "Target parent not found in active scene");
      }
      if (!parentStr.empty()) {
        std::unordered_set<std::string> visited;
        std::string cur = parentStr;
        while (!cur.empty()) {
          if (cur == childStr) {
            throw Error("validation_error", "Reparenting would create a hierarchy cycle");
          }
          if (!visited.insert(cur).second) {
            break;
          }
          const auto it = parents.find(cur);
          if (it == parents.end()) {
            break;
          }
          cur = it->second;
        }
      }
    };

    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      for (const auto &scene : doc3d->scenes) {
        if (scene.id != sceneId) {
          continue;
        }
        checkCycleAndBuildParentMap(scene.entities);
        for (const auto &entity : scene.entities) {
          if (entity.id == childStr) {
            auto updated = entity;
            if (parentStr.empty()) {
              updated.parentId.reset();
            } else {
              updated.parentId = parentStr;
            }
            schema::NativeGameOperationUpdateEntity op;
            op.kind = "updateEntity";
            op.sceneId = sceneId;
            op.entity = std::move(updated);
            op.omittedFields_.reset();
            commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
            return true;
          }
        }
      }
    } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
      for (const auto &scene : doc2d->scenes) {
        if (scene.id != sceneId) {
          continue;
        }
        checkCycleAndBuildParentMap(scene.entities);
        for (const auto &entity : scene.entities) {
          if (entity.id == childStr) {
            auto updated = entity;
            if (parentStr.empty()) {
              updated.parentId.reset();
            } else {
              updated.parentId = parentStr;
            }
            schema::NativeGame2dOperationUpdateEntity op;
            op.kind = "updateEntity";
            op.sceneId = sceneId;
            op.entity = std::move(updated);
            op.omittedFields_.reset();
            commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
            return true;
          }
        }
      }
    }
    throw Error("validation_error", "Active scene not found");
  } catch (const std::exception &e) {
    return fail(e);
  }
}

QString EditorController::addEntityPreset(const QString &preset) {
  try {
    const auto &doc = typedDocument();
    const std::string sceneId = resolveActiveSceneId(doc);
    const std::string presetStr = preset.trimmed().toLower().toStdString();
    std::unordered_set<std::string> usedIds;

    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      for (const auto &scene : doc3d->scenes) {
        if (scene.id == sceneId) {
          for (const auto &entity : scene.entities) {
            usedIds.insert(entity.id);
          }
          break;
        }
      }
      schema::NativeGameEntity entity;
      entity.transform.position = {0.0, 0.0, 0.0};
      entity.transform.rotation = {0.0, 0.0, 0.0, 1.0};
      entity.transform.scale = {1.0, 1.0, 1.0};
      entity.transform.omittedFields_.reset();
      entity.omittedFields_.reset();

      if (presetStr == "box") {
        entity.id = makeUniqueEntityId("box", usedIds);
        entity.name = "Box";
        schema::NativeGameVisualPrimitive prim;
        prim.kind = "primitive";
        prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
        prim.color = {0.7, 0.7, 0.7, 1.0};
        prim.size = {1.0, 1.0, 1.0};
        prim.omittedFields_.reset();
        entity.visual = prim;
      } else if (presetStr == "sphere") {
        entity.id = makeUniqueEntityId("sphere", usedIds);
        entity.name = "Sphere";
        schema::NativeGameVisualPrimitive prim;
        prim.kind = "primitive";
        prim.shape = schema::NativeGameVisualPrimitiveShape::Sphere;
        prim.color = {0.7, 0.7, 0.7, 1.0};
        prim.size = {1.0, 1.0, 1.0};
        prim.omittedFields_.reset();
        entity.visual = prim;
      } else if (presetStr == "light") {
        entity.id = makeUniqueEntityId("light", usedIds);
        entity.name = "Point Light";
        entity.transform.position = {0.0, 3.0, 0.0};
        schema::NativeGameLight3DPoint pt;
        pt.kind = "point";
        pt.color = "#ffffff";
        pt.intensity = 1.0;
        pt.range = 10.0;
        pt.decay = 2.0;
        pt.omittedFields_.reset();
        entity.light3d = pt;
      } else if (presetStr == "camera") {
        entity.id = makeUniqueEntityId("camera", usedIds);
        entity.name = "Camera";
        entity.transform.position = {0.0, 2.0, 6.0};
        schema::NativeGameCamera3D cam;
        cam.projection.kind = "perspective";
        cam.projection.fov = 60.0;
        cam.projection.near = 0.1;
        cam.projection.far = 1000.0;
        cam.projection.omittedFields_.reset();
        cam.behavior.kind = "fixed";
        cam.behavior.omittedFields_.reset();
        cam.omittedFields_.reset();
        entity.camera3d = cam;
      } else if (presetStr == "character") {
        entity.id = makeUniqueEntityId("character", usedIds);
        entity.name = "Character";
        schema::NativeGameCharacter ch;
        ch.speed = 5.0;
        ch.jumpSpeed = 6.0;
        ch.maxSlopeDegrees = 45.0;
        ch.stepHeight = 0.3;
        ch.omittedFields_.reset();
        entity.character = ch;
        schema::NativeGameColliderOption0 col;
        col.shape = schema::NativeGameColliderOption0Shape::Capsule;
        col.halfExtents = {0.4, 0.9, 0.4};
        col.radius = 0.4;
        col.halfHeight = 0.5;
        col.sensor = false;
        col.layer = 0;
        col.mask = 65535;
        col.omittedFields_.reset();
        entity.collider = col;
        schema::NativeGameVisualPrimitive prim;
        prim.kind = "primitive";
        prim.shape = schema::NativeGameVisualPrimitiveShape::Capsule;
        prim.color = {0.4, 0.7, 0.9, 1.0};
        prim.size = {0.8, 1.8, 0.8};
        prim.omittedFields_.reset();
        entity.visual = prim;
      } else if (presetStr == "empty") {
        entity.id = makeUniqueEntityId("empty", usedIds);
        entity.name = "Empty";
      } else {
        throw Error("validation_error", "Unknown 3D entity preset: " + presetStr);
      }

      const QString createdId = QString::fromStdString(entity.id);
      schema::NativeGameOperationAddEntity op;
      op.kind = "addEntity";
      op.sceneId = sceneId;
      op.entity = std::move(entity);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
      select(createdId);
      return createdId;
    }

    const auto &doc2d = std::get<schema::NativeGame2dDocument>(doc);
    for (const auto &scene : doc2d.scenes) {
      if (scene.id == sceneId) {
        for (const auto &entity : scene.entities) {
          usedIds.insert(entity.id);
        }
        break;
      }
    }
    schema::NativeGame2dEntity entity;
    entity.transform.x = 0.0;
    entity.transform.y = 0.0;
    entity.transform.rotation = 0.0;
    entity.transform.scaleX = 1.0;
    entity.transform.scaleY = 1.0;
    entity.transform.omittedFields_.reset();
    entity.omittedFields_.reset();

    if (presetStr == "sprite") {
      std::string imageAssetId;
      for (const auto &asset : doc2d.assets) {
        if (asset.kind == schema::NativeGameAssetKind::Image) {
          imageAssetId = asset.id;
          break;
        }
      }
      if (imageAssetId.empty()) {
        throw Error("validation_error", "Sprite preset requires at least one image asset");
      }
      entity.id = makeUniqueEntityId("sprite", usedIds);
      entity.name = "Sprite";
      schema::NativeGame2dEntitySprite sp;
      sp.assetId = std::move(imageAssetId);
      sp.width = 1.0;
      sp.height = 1.0;
      sp.layer = 0;
      sp.omittedFields_.reset();
      entity.sprite = std::move(sp);
    } else if (presetStr == "wall") {
      entity.id = makeUniqueEntityId("wall", usedIds);
      entity.name = "Wall";
      schema::NativeGame2dEntityBody2d body;
      body.type = schema::NativeGame2dEntityBody2dType::Static;
      body.velocity.x = 0.0;
      body.velocity.y = 0.0;
      body.velocity.omittedFields_.reset();
      body.omittedFields_.reset();
      entity.body2d = body;
      schema::NativeGame2dEntityCollider2d col;
      col.width = 2.0;
      col.height = 1.0;
      col.sensor = false;
      col.category = 1;
      col.mask = 4294967295LL;
      col.omittedFields_.reset();
      entity.collider2d = col;
    } else if (presetStr == "collectible") {
      entity.id = makeUniqueEntityId("collectible", usedIds);
      entity.name = "Collectible";
      schema::NativeGame2dEntityCollider2d col;
      col.width = 0.8;
      col.height = 0.8;
      col.sensor = true;
      col.category = 1;
      col.mask = 4294967295LL;
      col.omittedFields_.reset();
      entity.collider2d = col;
      schema::NativeGameGameplay gp;
      gp.health = 100.0;
      gp.scoreValue = 10.0;
      gp.collectible = true;
      gp.omittedFields_.reset();
      entity.gameplay = gp;
    } else if (presetStr == "trigger") {
      entity.id = makeUniqueEntityId("trigger", usedIds);
      entity.name = "Trigger";
      schema::NativeGame2dEntityCollider2d col;
      col.width = 2.0;
      col.height = 2.0;
      col.sensor = true;
      col.category = 1;
      col.mask = 4294967295LL;
      col.omittedFields_.reset();
      entity.collider2d = col;
    } else if (presetStr == "camera") {
      entity.id = makeUniqueEntityId("camera", usedIds);
      entity.name = "Camera";
      schema::NativeGame2dEntityCamera2d cam;
      cam.width = 16.0;
      cam.height = 9.0;
      cam.zoom = 1.0;
      cam.omittedFields_.reset();
      entity.camera2d = cam;
    } else if (presetStr == "empty") {
      entity.id = makeUniqueEntityId("empty", usedIds);
      entity.name = "Empty";
    } else {
      throw Error("validation_error", "Unknown 2D entity preset: " + presetStr);
    }

    const QString createdId = QString::fromStdString(entity.id);
    schema::NativeGame2dOperationAddEntity op;
    op.kind = "addEntity";
    op.sceneId = sceneId;
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
    select(createdId);
    return createdId;
  } catch (const std::exception &e) {
    fail(e);
    return {};
  }
}

void EditorController::pickViewport2D(double x, double y, bool additive) {
  if (!document_) {
    return;
  }
  const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed());
  if (!doc2d) {
    return;
  }
  const double vpW = (viewport_ && viewport_->width() > 0.0) ? viewport_->width() : 1280.0;
  const double vpH = (viewport_ && viewport_->height() > 0.0) ? viewport_->height() : 720.0;

  // Match Scene2D camera resolution and aspect-preserving projection.
  double cameraWidth = 16.0;
  double cameraHeight = 9.0;
  double zoom = 1.0;
  double cx = 0.0;
  double cy = 0.0;
  if (doc2d->camera2d.has_value()) {
    if (!doc2d->camera2d->omittedFields_.test(0) && doc2d->camera2d->zoom > 0.0) {
      zoom = doc2d->camera2d->zoom;
    }
    if (!doc2d->camera2d->omittedFields_.test(1) && doc2d->camera2d->width > 0.0) {
      cameraWidth = doc2d->camera2d->width;
    }
    if (!doc2d->camera2d->omittedFields_.test(2) && doc2d->camera2d->height > 0.0) {
      cameraHeight = doc2d->camera2d->height;
    }
  }
  const auto latestFrame = mailbox_ ? mailbox_->latestTyped() : nullptr;
  const schema::NativeFrame2D *f2d =
      latestFrame ? std::get_if<schema::NativeFrame2D>(latestFrame.get()) : nullptr;
  if (f2d && !f2d->omittedFields_.test(schema::NativeFrame2D::kOmitted_camera)) {
    const auto &cam = f2d->camera;
    if (!cam.omittedFields_.test(0) && cam.zoom > 0.0) {
      zoom = cam.zoom;
    }
    if (!cam.omittedFields_.test(1) && cam.width > 0.0) {
      cameraWidth = cam.width;
    }
    if (!cam.omittedFields_.test(2) && cam.height > 0.0) {
      cameraHeight = cam.height;
    }
    if (!cam.omittedFields_.test(3)) {
      cx = cam.x;
    }
    if (!cam.omittedFields_.test(4)) {
      cy = cam.y;
    }
  } else if (camera_.has_value()) {
    if (const auto *cam = std::get_if<schema::NativeFrame2DCamera>(&*camera_)) {
      if (cam->zoom > 0.0) {
        zoom = cam->zoom;
      }
      if (cam->width > 0.0) {
        cameraWidth = cam->width;
      }
      if (cam->height > 0.0) {
        cameraHeight = cam->height;
      }
      cx = cam->x;
      cy = cam->y;
    }
  }

  const double viewWidth = cameraWidth / zoom;
  const double viewHeight = cameraHeight / zoom;
  const double aspect = vpW / std::max(1.0, vpH);
  const double worldWidth = std::max(viewWidth, viewHeight * aspect);
  const double worldHeight = std::max(viewHeight, viewWidth / aspect);
  const double wx = cx + (x / vpW - 0.5) * worldWidth;
  const double wy = cy + (0.5 - y / vpH) * worldHeight;

  const std::string sceneId = resolveActiveSceneId(document_->typed());
  const schema::NativeGame2dScene *activeScene = nullptr;
  for (const auto &scene : doc2d->scenes) {
    if (scene.id == sceneId) {
      activeScene = &scene;
      break;
    }
  }
  if (!activeScene) {
    return;
  }

  // Derive world transforms for entities in the active 2D scene.
  std::unordered_map<std::string, const schema::NativeGame2dEntity *> byId;
  for (const auto &e : activeScene->entities) {
    byId.emplace(e.id, &e);
  }
  std::unordered_map<std::string, schema::NativeGame2dTransform> worldT;
  for (const auto &e : activeScene->entities) {
    std::vector<std::string> chain;
    std::string cur = e.id;
    while (!cur.empty() && !worldT.contains(cur) && chain.size() <= byId.size()) {
      chain.push_back(cur);
      const auto it = byId.find(cur);
      if (it == byId.end()) {
        break;
      }
      cur = it->second->parentId.value_or(std::string{});
    }
    while (!chain.empty()) {
      const std::string id = chain.back();
      chain.pop_back();
      const auto it = byId.find(id);
      if (it == byId.end()) {
        continue;
      }
      auto local = it->second->transform;
      if (it->second->parentId.has_value()) {
        if (const auto pit = worldT.find(*it->second->parentId); pit != worldT.end()) {
          const auto &p = pit->second;
          const double lx = local.x * p.scaleX;
          const double ly = local.y * p.scaleY;
          local.x = p.x + std::cos(p.rotation) * lx - std::sin(p.rotation) * ly;
          local.y = p.y + std::sin(p.rotation) * lx + std::cos(p.rotation) * ly;
          local.rotation = p.rotation + local.rotation;
          local.scaleX = p.scaleX * local.scaleX;
          local.scaleY = p.scaleY * local.scaleY;
        }
      }
      worldT.emplace(id, local);
    }
  }

  QString bestId;
  std::int64_t bestLayer = std::numeric_limits<std::int64_t>::min();
  std::size_t bestOrder = 0;

  for (std::size_t i = 0; i < activeScene->entities.size(); ++i) {
    const auto &entity = activeScene->entities[i];
    const auto wtIt = worldT.find(entity.id);
    if (wtIt == worldT.end()) {
      continue;
    }
    const auto &t = wtIt->second;
    const double dx = wx - t.x;
    const double dy = wy - t.y;
    const double c = std::cos(-t.rotation);
    const double s = std::sin(-t.rotation);
    const double lx = c * dx - s * dy;
    const double ly = s * dx + c * dy;

    double hw = 0.4;
    double hh = 0.4;
    std::int64_t layer = 0;
    if (entity.sprite.has_value()) {
      const double sw = entity.sprite->omittedFields_.test(1) ? 1.0 : entity.sprite->width;
      const double sh = entity.sprite->omittedFields_.test(2) ? 1.0 : entity.sprite->height;
      hw = std::max(0.25, std::abs(sw * t.scaleX) * 0.5);
      hh = std::max(0.25, std::abs(sh * t.scaleY) * 0.5);
      layer = entity.sprite->layer;
    } else if (entity.collider2d.has_value()) {
      hw = std::max(0.25, std::abs(entity.collider2d->width * t.scaleX) * 0.5);
      hh = std::max(0.25, std::abs(entity.collider2d->height * t.scaleY) * 0.5);
    }

    if (std::abs(lx) <= hw && std::abs(ly) <= hh) {
      if (bestId.isEmpty() || layer > bestLayer || (layer == bestLayer && i >= bestOrder)) {
        bestId = QString::fromStdString(entity.id);
        bestLayer = layer;
        bestOrder = i;
      }
    }
  }

  if (bestId.isEmpty()) {
    if (!additive) {
      clearSelection();
    }
  } else if (additive) {
    selectAdditive(bestId);
  } else {
    select(bestId);
  }
}

void EditorController::pickViewport(double x, double y, bool additive) {
  if (!document_ || !std::isfinite(x) || !std::isfinite(y)) {
    return;
  }
  if (is2D()) {
    pickViewport2D(x, y, additive);
    return;
  }
  if (!viewport_) {
    return;
  }
  constexpr std::size_t kMaxPendingPickMeta = 32;
  const quint64 reqId = ++pickRequestSeq_;
  while (pendingPicks_.size() >= kMaxPendingPickMeta) {
    pendingPicks_.pop_front();
  }
  pendingPicks_.push_back(PendingPick{
      .requestId = reqId,
      .sceneId = QString::fromStdString(resolveActiveSceneId(document_->typed())),
      .revision = revision(),
      .additive = additive,
  });
  viewport_->requestPickTagged(static_cast<float>(x), static_cast<float>(y), reqId);
}

void EditorController::handlePickResult(quint64 requestId, const QString &entityId) {
  auto it = std::find_if(pendingPicks_.begin(), pendingPicks_.end(),
                         [requestId](const PendingPick &p) { return p.requestId == requestId; });
  if (it == pendingPicks_.end()) {
    return;
  }
  const PendingPick pending = *it;
  pendingPicks_.erase(it);

  if (!document_) {
    return;
  }
  const QString currentScene = QString::fromStdString(resolveActiveSceneId(document_->typed()));
  if (currentScene != pending.sceneId || revision() != pending.revision) {
    return;
  }
  if (entityId.isEmpty()) {
    if (!pending.additive) {
      clearSelection();
    }
    return;
  }
  if (pending.additive) {
    selectAdditive(entityId);
  } else {
    select(entityId);
  }
}

QVector3D EditorController::quaternionToEulerDegrees(double x, double y, double z, double w) const {
  return QQuaternion(static_cast<float>(w), static_cast<float>(x), static_cast<float>(y),
                     static_cast<float>(z))
      .normalized()
      .toEulerAngles();
}

QQuaternion EditorController::eulerDegreesToQuaternion(double pitch, double yaw,
                                                       double roll) const {
  return QQuaternion::fromEulerAngles(static_cast<float>(pitch), static_cast<float>(yaw),
                                      static_cast<float>(roll))
      .normalized();
}

bool EditorController::setEntityRotationEuler(double pitch, double yaw, double roll) {
  if (!std::isfinite(pitch) || !std::isfinite(yaw) || !std::isfinite(roll)) {
    return false;
  }
  const QQuaternion q = eulerDegreesToQuaternion(pitch, yaw, roll);
  return editComponentField(QStringLiteral("transform"), QStringLiteral("rotation"),
                            QVariantList{static_cast<double>(q.x()), static_cast<double>(q.y()),
                                         static_cast<double>(q.z()),
                                         static_cast<double>(q.scalar())});
}

QString EditorController::selectedJson() const {
  try {
    return QString::fromStdString(
        authoredEntityToJson(findActiveAuthoredEntity(typedDocument(), selected_)).dump(2));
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
    candidate.transact(
        {{"requestId", "prepare"}, {"expectedRevision", expected}, {"operations", operations}});
    compileTyped(candidate.typed());
    const auto effect = classify(QString::fromStdString(operations.dump()));
    std::unique_ptr<Session> prepared;
    if (session_ && effect == "restart") {
      prepared = std::make_unique<Session>(candidate.typed());
    }
    document_->transact({{"requestId", QUuid::createUuid().toString(QUuid::Id128).toStdString()},
                         {"expectedRevision", expected},
                         {"operations", operations}});
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    undoDepth_ = std::min<std::size_t>(undoDepth_ + 1, 64);
    redoDepth_ = 0;
    dirty_ = true;
    editEffect_ = effect;
    diagnostic_.clear();
    const bool selectionChangedNow = repairSelectionAndScene();
    syncModels();
    draft();
    publish();
    emit documentChanged();
    emit saveStateChanged();
    emit diagnosticChanged();
    if (selectionChangedNow) {
      emit selectionChanged();
    }
    if (session_) {
      emit playbackChanged();
    }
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

void EditorController::commitTyped(const TypedOperations &operations, std::uint64_t expected) {
  const bool running = advancing_;
  halt();
  try {
    if (!document_) {
      throw Error("unavailable", "Open a game first");
    }
    auto makeTransaction = [&](std::string requestId) -> TypedTransaction {
      if (const auto *ops3d = std::get_if<std::vector<schema::NativeGameOperation>>(&operations)) {
        schema::NativeGameTransaction tx;
        tx.requestId = std::move(requestId);
        tx.expectedRevision = static_cast<std::int64_t>(expected);
        tx.operations = *ops3d;
        tx.omittedFields_.reset();
        return tx;
      }
      const auto &ops2d = std::get<std::vector<schema::NativeGame2dOperation>>(operations);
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
    document_->transactTyped(
        makeTransaction(QUuid::createUuid().toString(QUuid::Id128).toStdString()));
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    undoDepth_ = std::min<std::size_t>(undoDepth_ + 1, 64);
    redoDepth_ = 0;
    dirty_ = true;
    editEffect_ = effect;
    diagnostic_.clear();
    const bool selectionChangedNow = repairSelectionAndScene();
    syncModels();
    draft();
    publish();
    emit documentChanged();
    emit saveStateChanged();
    emit diagnosticChanged();
    if (selectionChangedNow) {
      emit selectionChanged();
    }
    if (session_) {
      emit playbackChanged();
    }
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
      throw Error("validation_error", "Entity identity cannot change in the inspector");
    }
    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForActiveEntity(typedDocument(), selected_)},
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
  const auto meta =
      schema::reflect::findStructMeta(is2D() ? "NativeGame2dEntity" : "NativeGameEntity");
  if (!meta) {
    return out;
  }
  try {
    const auto entity =
        authoredEntityToJson(findActiveAuthoredEntity(document_->typed(), selected_));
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
    const auto authored = findActiveAuthoredEntity(document_->typed(), selected_);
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
      const Json &compObj = entityJson.contains(keyStr) ? entityJson.at(keyStr) : Json::object();

      QVariantList fields;
      QString activeVariant;
      QStringList variantOptions;
      QString discriminatorField;
      const QString prefix = key + QStringLiteral(".");

      if (desc.reflectionKind == ReflectionTarget::Struct) {
        if (const auto meta = schema::reflect::findStructMeta(desc.reflectionName)) {
          appendReflectedFields(fields, *meta, compObj, key, prefix, 1, nullptr, prefix);
        }
      } else if (desc.reflectionKind == ReflectionTarget::Variant) {
        if (const auto variantMeta = schema::reflect::findVariantMeta(desc.reflectionName)) {
          discriminatorField = qstringFromView(variantMeta->discriminatorField);
          variantOptions = variantDiscriminatorOptions(*variantMeta);
          const auto resolved = resolveActiveVariant(*variantMeta, compObj);
          activeVariant = resolved.activeVariant;
          if (resolved.option != nullptr) {
            if (const auto meta = schema::reflect::findStructMeta(resolved.option->structName)) {
              appendReflectedFields(fields, *meta, compObj, key, prefix, 1, &*variantMeta, prefix);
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
    const std::string sceneId = sceneForActiveEntity(doc, selected_);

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
        if (const auto variantMeta = schema::reflect::findVariantMeta(desc.reflectionName)) {
          variantOptions = variantDiscriminatorOptions(*variantMeta);
        }
      }

      out.push_back(QVariantMap{
          {"key", qstringFromView(desc.key)},
          {"displayName", qstringFromView(desc.displayName)},
          {"reflectionKind", reflectionKindString(desc.reflectionKind)},
          {"customWidget", hasFlag(desc.flags, ComponentFlags::CustomWidget)},
          {"requiresEditorInput", hasFlag(desc.flags, ComponentFlags::RequiresEditorInput)},
          {"requiresEnvironment", hasFlag(desc.flags, ComponentFlags::RequiresEnvironment)},
          {"defaultVariant", qstringFromView(desc.defaultVariant)},
          {"variantOptions", variantOptions},
      });
    }
  } catch (...) {
    return {};
  }
  return out;
}

bool EditorController::addComponent(const QString &componentKey, const QString &variantOption,
                                    const QVariantMap &initParams) {
  using schema::components::AuthoredComponentId;
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  try {
    const auto &doc = typedDocument();
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    const std::string keyStr = componentKey.toStdString();
    const auto dimFlag = is2D() ? ComponentFlags::Dim2D : ComponentFlags::Dim3D;
    const auto *desc = schema::components::findAuthoredComponentByKey(keyStr, dimFlag);
    if (desc == nullptr) {
      throw Error("validation_error", "Unknown or incompatible component: " + keyStr);
    }
    if (!hasFlag(desc->flags, ComponentFlags::Removable) ||
        hasFlag(desc->flags, ComponentFlags::Required) ||
        desc->id == AuthoredComponentId::PrefabInstance) {
      throw Error("validation_error", "Component cannot be added: " + keyStr);
    }
    if (isComponentAttached(authored, desc->id)) {
      throw Error("validation_error", "Component is already attached: " + keyStr);
    }

    auto entityJson = authoredEntityToJson(authored);
    entityJson[keyStr] = buildDefaultComponentPayload(*desc, authored, variantOption, initParams);

    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForActiveEntity(doc, selected_)},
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
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    const std::string keyStr = componentKey.toStdString();
    if (keyStr == "id" || keyStr == "name") {
      throw Error("validation_error", "Required entity field cannot be removed: " + keyStr);
    }
    const auto dimFlag = is2D() ? ComponentFlags::Dim2D : ComponentFlags::Dim3D;
    const auto *desc = schema::components::findAuthoredComponentByKey(keyStr, dimFlag);
    if (desc == nullptr) {
      throw Error("validation_error", "Unknown component: " + keyStr);
    }
    if (hasFlag(desc->flags, ComponentFlags::Required) ||
        !hasFlag(desc->flags, ComponentFlags::Removable)) {
      throw Error("validation_error", "Required component cannot be removed: " + keyStr);
    }
    if (!isComponentAttached(authored, desc->id)) {
      throw Error("validation_error", "Component is not attached: " + keyStr);
    }

    auto entityJson = authoredEntityToJson(authored);
    entityJson.erase(keyStr);

    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForActiveEntity(doc, selected_)},
                         {"entity", std::move(entityJson)}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editComponentField(const QString &componentKey, const QString &fieldPath,
                                          const QVariant &value) {
  using schema::components::ComponentFlags;
  using schema::components::ReflectionTarget;
  try {
    const auto &doc = typedDocument();
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    const std::string keyStr = componentKey.toStdString();
    const auto dimFlag = is2D() ? ComponentFlags::Dim2D : ComponentFlags::Dim3D;
    const auto *desc = schema::components::findAuthoredComponentByKey(keyStr, dimFlag);
    if (desc == nullptr) {
      throw Error("validation_error", "Unknown or incompatible component: " + keyStr);
    }
    if (!isComponentAttached(authored, desc->id)) {
      throw Error("validation_error", "Component is not attached: " + keyStr);
    }
    const auto segments = fieldPath.split('.', Qt::SkipEmptyParts);
    if (segments.isEmpty()) {
      throw Error("validation_error", "Field path cannot be empty");
    }

    auto entityJson = authoredEntityToJson(authored);
    if (desc->reflectionKind == ReflectionTarget::Variant && segments.size() == 1) {
      if (const auto variantMeta = schema::reflect::findVariantMeta(desc->reflectionName)) {
        if (!variantMeta->discriminatorField.empty() &&
            segments[0].toStdString() == variantMeta->discriminatorField) {
          entityJson[keyStr] = switchVariantPayload(
              *desc, authored, entityJson.contains(keyStr) ? entityJson.at(keyStr) : Json::object(),
              value.toString());
          commit(Json::array({{{"kind", "updateEntity"},
                               {"sceneId", sceneForActiveEntity(doc, selected_)},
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
    Json converted = jsonFromVariant(value);
    // Support InspectorModel's ergonomic color/vec representations on typed struct fields.
    if (keyStr == "visual" && segments.size() == 1 && leaf == "color" && converted.is_string()) {
      const QColor c(QString::fromStdString(converted.get<std::string>()));
      if (c.isValid()) {
        double alpha = 1.0;
        if (cursor->contains("color") && (*cursor)["color"].is_array() &&
            (*cursor)["color"].size() >= 4 && (*cursor)["color"][3].is_number()) {
          alpha = (*cursor)["color"][3].get<double>();
        }
        converted = Json::array({c.redF(), c.greenF(), c.blueF(), alpha});
      }
    } else if (((keyStr == "body2d" && leaf == "velocity") ||
                (keyStr == "light2d" && leaf == "offset")) &&
               segments.size() == 1 && converted.is_array() && converted.size() >= 2) {
      converted = Json{{"x", converted[0]}, {"y", converted[1]}};
    } else if (keyStr == "decal3d" && leaf == "size" && segments.size() == 1 &&
               converted.is_array() && converted.size() >= 3) {
      converted = Json{{"x", converted[0]}, {"y", converted[1]}, {"z", converted[2]}};
    }
    if (converted.is_null()) {
      cursor->erase(leaf);
    } else {
      (*cursor)[leaf] = converted;
    }

    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForActiveEntity(doc, selected_)},
                         {"entity", std::move(entityJson)}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editEntityField(const QString &path, const QVariant &value) {
  try {
    const auto segments = path.split('.', Qt::SkipEmptyParts);
    if (segments.isEmpty()) {
      throw Error("validation_error", "Field path cannot be empty");
    }
    if (segments.size() == 1 && segments[0] == "id") {
      throw Error("validation_error", "Entity identity cannot change in the inspector");
    }
    const auto &doc = typedDocument();
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    auto entity = authoredEntityToJson(authored);
    if (segments.size() == 2) {
      const auto dimFlag = is2D() ? schema::components::ComponentFlags::Dim2D
                                  : schema::components::ComponentFlags::Dim3D;
      const std::string compKey = segments[0].toStdString();
      if (const auto *desc = schema::components::findAuthoredComponentByKey(compKey, dimFlag);
          desc != nullptr &&
          desc->reflectionKind == schema::components::ReflectionTarget::Variant &&
          isComponentAttached(authored, desc->id)) {
        if (const auto variantMeta = schema::reflect::findVariantMeta(desc->reflectionName)) {
          if (!variantMeta->discriminatorField.empty() &&
              segments[1].toStdString() == variantMeta->discriminatorField) {
            entity[compKey] = switchVariantPayload(
                *desc, authored, entity.contains(compKey) ? entity.at(compKey) : Json::object(),
                value.toString());
            commit(Json::array({{{"kind", "updateEntity"},
                                 {"sceneId", sceneForActiveEntity(doc, selected_)},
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
        (leaf == "parentId" && converted.is_string() && converted.get<std::string>().empty())) {
      cursor->erase(leaf);
    } else {
      (*cursor)[leaf] = converted;
    }
    commit(Json::array({{{"kind", "updateEntity"},
                         {"sceneId", sceneForActiveEntity(doc, selected_)},
                         {"entity", entity}}}),
           revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editScript(const QString &id, const QString &sourceText) {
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
      commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
    } else {
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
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
  if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z) || !std::isfinite(snap) ||
      snap < 0) {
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
    const auto &original = std::get<schema::NativeGame2dEntity>(d.entity).transform;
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
    const auto &original = std::get<schema::NativeGameEntity>(d.entity).transform;
    auto &t = e3d->transform;
    if (d.mode == "rotate") {
      const auto &r = original.rotation;
      const auto q =
          QQuaternion::fromEulerAngles(float(values[0]), float(values[1]), float(values[2])) *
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
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, drag.revision);
    } else if (const auto *e2d = std::get_if<schema::NativeGame2dEntity>(&drag.preview)) {
      schema::NativeGame2dOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = *e2d;
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, drag.revision);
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
    diagnostic_ = "Play saves use temporary memory and are cleared when play restarts.";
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

bool EditorController::togglePlayPause() {
  if (!session_) {
    return start();
  }
  if (advancing_.load()) {
    pause();
    return true;
  }
  return resumePlay();
}

void EditorController::pause() {
  if (!session_) {
    return;
  }
  halt();
  publish();
  emit playbackChanged();
  emit changed();
}

bool EditorController::resumePlay() {
  if (!session_) {
    return start();
  }
  if (!playbackError_.empty()) {
    return fail(Error("script_error", playbackError_));
  }
  resume();
  publish();
  emit playbackChanged();
  emit changed();
  return true;
}

bool EditorController::restartPlay() { return start(); }

bool EditorController::savePlayState() {
  try {
    if (!session_) {
      throw Error("unavailable", "Start play first");
    }
    const bool wasAdvancing = advancing_.load();
    halt();
    savedPlaySnapshot_ = session_->snapshotTyped();
    diagnostic_ = QStringLiteral("Play state saved at tick %1.")
                      .arg(static_cast<qulonglong>(savedPlaySnapshot_->tick));
    if (wasAdvancing) {
      resume();
    }
    publish();
    emit diagnosticChanged();
    emit changed();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::loadPlayState() {
  try {
    if (!savedPlaySnapshot_.has_value()) {
      throw Error("unavailable", "No saved play state");
    }
    const bool wasAdvancing = advancing_.load();
    halt();
    if (!session_) {
      session_ = std::make_unique<Session>(typedDocument());
    }
    session_->restoreTyped(*savedPlaySnapshot_);
    playbackError_.clear();
    diagnostic_ = QStringLiteral("Play state restored to tick %1.")
                      .arg(static_cast<qulonglong>(savedPlaySnapshot_->tick));
    publish();
    if (wasAdvancing) {
      resume();
    }
    emit playbackChanged();
    emit diagnosticChanged();
    emit changed();
    return true;
  } catch (const std::exception &e) {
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
            e3d->omittedFields_.reset(schema::NativeGameEntity::kOmitted_transform);
            schema::NativeGameOperationUpdateEntity op;
            op.kind = "updateEntity";
            op.sceneId = sceneId;
            op.entity = *e3d;
            op.omittedFields_.reset();
            commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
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
            e2d->omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_transform);
            schema::NativeGame2dOperationUpdateEntity op;
            op.kind = "updateEntity";
            op.sceneId = sceneId;
            op.entity = *e2d;
            op.omittedFields_.reset();
            commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
            return true;
          }
        }
      }
    }
    throw Error("validation_error", "Selected entity is not in the running scene");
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
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    if (!camera_.has_value() || !std::holds_alternative<schema::NativeFrame2DCamera>(*camera_)) {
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
  const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed());
  if (!doc3d) {
    return;
  }
  if (!camera_.has_value() || !std::holds_alternative<schema::NativeGameFixedCamera>(*camera_)) {
    schema::NativeGameFixedCamera cam;
    cam.position = {0.0, 4.0, 8.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
    if (doc3d->camera.has_value()) {
      if (const auto *fc = std::get_if<schema::NativeGameFixedCamera>(&*doc3d->camera)) {
        cam = *fc;
      } else if (const auto *fp =
                     std::get_if<schema::NativeGameFirstPersonCamera>(&*doc3d->camera)) {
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

void EditorController::frameSelection() {
  if (!document_) {
    return;
  }
  const auto &doc = document_->typed();
  const std::string sceneId = resolveActiveSceneId(doc);
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    schema::NativeFrame2DCamera cam;
    cam.width = doc2d->camera2d.has_value() ? doc2d->camera2d->width : 16.0;
    cam.height = doc2d->camera2d.has_value() ? doc2d->camera2d->height : 9.0;
    cam.zoom = 1.0;
    cam.x = 0.0;
    cam.y = 0.0;
    if (!selectedIds_.isEmpty()) {
      double sx = 0.0;
      double sy = 0.0;
      int count = 0;
      for (const auto &scene : doc2d->scenes) {
        if (scene.id != sceneId) {
          continue;
        }
        for (const auto &e : scene.entities) {
          if (selectedIds_.contains(QString::fromStdString(e.id))) {
            sx += e.transform.x;
            sy += e.transform.y;
            ++count;
          }
        }
      }
      if (count > 0) {
        cam.x = sx / count;
        cam.y = sy / count;
      }
    }
    cam.omittedFields_.reset();
    camera_ = cam;
    publish();
    emit viewportSettingsChanged();
    return;
  }
  const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc);
  if (!doc3d) {
    return;
  }
  std::array<double, 3> target{0.0, 0.0, 0.0};
  if (!selectedIds_.isEmpty()) {
    double sx = 0.0, sy = 0.0, sz = 0.0;
    int count = 0;
    for (const auto &scene : doc3d->scenes) {
      if (scene.id != sceneId) {
        continue;
      }
      for (const auto &e : scene.entities) {
        if (selectedIds_.contains(QString::fromStdString(e.id))) {
          sx += e.transform.position[0];
          sy += e.transform.position[1];
          sz += e.transform.position[2];
          ++count;
        }
      }
    }
    if (count > 0) {
      target = {sx / count, sy / count, sz / count};
    }
  }
  schema::NativeGameFixedCamera cam;
  cam.target = target;
  cam.position = {target[0], target[1] + 3.5, target[2] + 7.0};
  cam.fov = 60.0;
  cam.omittedFields_.reset();
  camera_ = cam;
  publish();
  emit viewportSettingsChanged();
}

void EditorController::alignSelectionToGround() {
  if (!document_ || selectedIds_.isEmpty() || is2D()) {
    return;
  }
  try {
    const auto &doc3d = std::get<schema::NativeGame3dDocument>(document_->typed());
    const std::string sceneId = resolveActiveSceneId(document_->typed());
    std::vector<schema::NativeGameOperation> ops;
    for (const auto &scene : doc3d.scenes) {
      if (scene.id != sceneId) {
        continue;
      }
      for (const auto &entity : scene.entities) {
        if (!selectedIds_.contains(QString::fromStdString(entity.id))) {
          continue;
        }
        auto updated = entity;
        updated.transform.position[1] = 0.0;
        updated.transform.omittedFields_.reset();
        updated.omittedFields_.reset(schema::NativeGameEntity::kOmitted_transform);
        schema::NativeGameOperationUpdateEntity op;
        op.kind = "updateEntity";
        op.sceneId = sceneId;
        op.entity = std::move(updated);
        op.omittedFields_.reset();
        ops.emplace_back(std::move(op));
      }
    }
    if (!ops.empty()) {
      commitTyped(std::move(ops), revision());
    }
  } catch (const std::exception &e) {
    fail(e);
  }
}

void EditorController::setCameraPreset(const QString &preset) {
  if (!document_ || is2D()) {
    return;
  }
  schema::NativeGameFixedCamera cam;
  if (camera_.has_value() && std::holds_alternative<schema::NativeGameFixedCamera>(*camera_)) {
    cam = std::get<schema::NativeGameFixedCamera>(*camera_);
  } else {
    cam.position = {0.0, 4.0, 8.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
  }
  const double dx = cam.position[0] - cam.target[0];
  const double dy = cam.position[1] - cam.target[1];
  const double dz = cam.position[2] - cam.target[2];
  const double dist = std::max(2.0, std::sqrt(dx * dx + dy * dy + dz * dz));
  cam.up = std::array<double, 3>{0.0, 1.0, 0.0};
  const QString p = preset.trimmed().toLower();
  if (p == QLatin1StringView("front")) {
    cam.position = {cam.target[0], cam.target[1], cam.target[2] + dist};
  } else if (p == QLatin1StringView("back")) {
    cam.position = {cam.target[0], cam.target[1], cam.target[2] - dist};
  } else if (p == QLatin1StringView("right")) {
    cam.position = {cam.target[0] + dist, cam.target[1], cam.target[2]};
  } else if (p == QLatin1StringView("left")) {
    cam.position = {cam.target[0] - dist, cam.target[1], cam.target[2]};
  } else if (p == QLatin1StringView("top")) {
    cam.position = {cam.target[0], cam.target[1] + dist, cam.target[2]};
    cam.up = std::array<double, 3>{0.0, 0.0, -1.0};
  } else if (p == QLatin1StringView("bottom")) {
    cam.position = {cam.target[0], cam.target[1] - dist, cam.target[2]};
    cam.up = std::array<double, 3>{0.0, 0.0, 1.0};
  } else {
    return;
  }
  cam.omittedFields_.reset();
  camera_ = cam;
  publish();
  emit viewportSettingsChanged();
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
  connect(viewport_, &GameViewport::entityPicked, this, &EditorController::select);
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
          entry.size = static_cast<std::size_t>(std::max<std::int64_t>(0, asset.size));
          entry.dependencies = asset.dependencies;
          if (asset.importSettings.has_value()) {
            AssetImportSettings settings;
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxVertices) &&
                asset.importSettings->maxVertices >= 0) {
              settings.maxVertices = static_cast<std::size_t>(asset.importSettings->maxVertices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxIndices) &&
                asset.importSettings->maxIndices >= 0) {
              settings.maxIndices = static_cast<std::size_t>(asset.importSettings->maxIndices);
            }
            if (!asset.importSettings->omittedFields_.test(
                    schema::NativeGameAssetImportSettings::kOmitted_maxNodes) &&
                asset.importSettings->maxNodes >= 0) {
              settings.maxNodes = static_cast<std::size_t>(asset.importSettings->maxNodes);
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
            throw Error("asset_error", "Save the document before loading workspace assets");
          }
          PreparedAssets prepared(QFileInfo(path).absolutePath().toStdString(),
                                  buildManifest(doc3d->assets));
          *images = prepareImagesTyped(prepared, doc3d->assets);
          for (const auto &asset : doc3d->assets) {
            if (asset.kind == schema::NativeGameAssetKind::Model) {
              (*models)[asset.id] =
                  prepared.model(asset.id, [cancelled] { return cancelled->load(); });
            }
          }
        }
      } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        if (!doc2d->assets.empty()) {
          if (path.isEmpty()) {
            throw Error("asset_error", "Save the document before loading workspace assets");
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

schema::NativeFrame
EditorController::buildPreviewFrame(const schema::NativeGameDocument &typedDoc,
                                    const AuthoredEntity *overrideEntity) const {
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&typedDoc)) {
    const auto resolved = resolvePrefabsTyped(typedDoc, doc2d->initialSceneId);
    const auto *override2d =
        overrideEntity ? std::get_if<schema::NativeGame2dEntity>(overrideEntity) : nullptr;
    std::vector<schema::NativeFrameEntity2D> frameEntities;
    frameEntities.reserve(resolved.size());
    for (const auto &entry : resolved) {
      const auto &e2d = std::get<RuntimeEntity2D>(entry);
      const auto &a =
          (override2d && e2d.authored.id == override2d->id) ? *override2d : e2d.authored;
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
      if (const auto *cam2d = std::get_if<schema::NativeFrame2DCamera>(&*camera_)) {
        frame.camera = *cam2d;
        frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_camera);
      }
    }
    return frame;
  }

  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDoc);
  const auto resolvedPrefabs = resolvePrefabsTyped(typedDoc, doc3d.initialSceneId);
  const auto *override3d =
      overrideEntity ? std::get_if<schema::NativeGameEntity>(overrideEntity) : nullptr;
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
      activeScene ? activeScene->activeCameraId.value_or(std::string{}) : std::string{};
  schema::NativeGameFixedCamera fallbackCamera;
  if (doc3d.camera.has_value()) {
    if (const auto *fc = std::get_if<schema::NativeGameFixedCamera>(&*doc3d.camera)) {
      fallbackCamera = *fc;
    } else if (const auto *fp = std::get_if<schema::NativeGameFirstPersonCamera>(&*doc3d.camera)) {
      fallbackCamera.fov = fp->fov;
      fallbackCamera.near = fp->near;
      fallbackCamera.far = fp->far;
    }
  }
  const bool hasEditorCamera =
      camera_.has_value() && std::holds_alternative<schema::NativeGameFixedCamera>(*camera_);
  if (hasEditorCamera) {
    fallbackCamera = std::get<schema::NativeGameFixedCamera>(*camera_);
  }

  auto resolved = resolveVisualHierarchy3DTyped(entities3d, fallbackCamera,
                                                hasEditorCamera ? std::string_view{}
                                                                : std::string_view{activeCameraId});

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
        session_ ? (advancing_ && mailbox_->latestTyped() ? *mailbox_->latestTyped()
                                                          : session_->frameTyped())
                 : buildPreviewFrame(doc);
    if (camera_.has_value()) {
      if (const auto *cam2d = std::get_if<schema::NativeFrame2DCamera>(&*camera_)) {
        if (auto *f2d = std::get_if<schema::NativeFrame2D>(&frame)) {
          f2d->camera = *cam2d;
          f2d->omittedFields_.reset(schema::NativeFrame2D::kOmitted_camera);
        }
      } else if (const auto *cam3d = std::get_if<schema::NativeGameFixedCamera>(&*camera_)) {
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
  if (const auto *error = dynamic_cast<const Error *>(&e); error && error->hasDetails()) {
    diagnostic_ +=
        QStringLiteral("\n") + QString::fromStdString(Json::parse(error->details.raw).dump(2));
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
  if (request.contains("documentId") && request.at("documentId") != documentIdOf(typedDocument())) {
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
  return {{"document", document()}, {"revision", revision()}, {"playing", playing()}};
}
} // namespace nodetool::game
