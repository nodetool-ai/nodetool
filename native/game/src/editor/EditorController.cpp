#include "EditorController.h"
#include "ConsoleTarget.h"
#include "NativeGameComponents.h"
#include "NativeGameJsonCodec.h"
#include "NativeGameReflection.h"
#include "editor/host/EditorFiles.h"
#include "editor/host/FileGameStore.h"
#include "editor/host/GameAssetStage.h"
#include "core/PlayerInput.h"
#include "core/VisualHierarchy3D.h"
#include "player/QtPlayerInput.h"
#include "scripts/ScriptHost.h"
#include <QColor>
#include <QCoreApplication>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLocalSocket>
#include <QProcess>
#include <QQuaternion>
#include <QQuickItem>
#include <QQuickWindow>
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
void appendConsoleEntry(logpanel::LogModel &model, const QString &level, const QString &source,
                        const QString &message, const QString &sceneId, const QString &entityId,
                        const QString &entityName, qint64 tick) {
  model.appendEntry(level, source, message, ConsoleTarget::encodeId(sceneId, entityId),
                    ConsoleTarget::label(entityId, entityName), tick, entityName);
}
} // namespace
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
    (void)host.validateSource(script.source, script.id, script.language);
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

qulonglong frameTickOf(const schema::NativeFrame *frame) noexcept {
  if (!frame) {
    return 0;
  }
  if (const auto *f3d = std::get_if<schema::NativeFrame3D>(frame)) {
    return static_cast<qulonglong>(std::max<std::int64_t>(0, f3d->tick));
  }
  if (const auto *f2d = std::get_if<schema::NativeFrame2D>(frame)) {
    return static_cast<qulonglong>(std::max<std::int64_t>(0, f2d->tick));
  }
  return 0;
}

double frameScoreOf(const schema::NativeFrame *frame) noexcept {
  if (!frame) {
    return 0.0;
  }
  if (const auto *f3d = std::get_if<schema::NativeFrame3D>(frame)) {
    return f3d->score;
  }
  if (const auto *f2d = std::get_if<schema::NativeFrame2D>(frame)) {
    return f2d->score;
  }
  return 0.0;
}

std::optional<int> frameEntityCountOf(const schema::NativeFrame *frame) noexcept {
  if (!frame) {
    return std::nullopt;
  }
  if (const auto *f3d = std::get_if<schema::NativeFrame3D>(frame)) {
    return static_cast<int>(f3d->entities.size());
  }
  if (const auto *f2d = std::get_if<schema::NativeFrame2D>(frame)) {
    return static_cast<int>(f2d->entities.size());
  }
  return std::nullopt;
}

schema::NativeFrameEntity3D buildFrameEntity3D(const schema::NativeGameEntity &a) {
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
  return fe;
}

schema::NativeGameTransform
composeTransform3DChecked(const schema::NativeGameTransform &parent,
                          const schema::NativeGameTransform &local) {
  const auto rotateVec = [](const std::array<double, 4> &q,
                            const std::array<double, 3> &p) -> std::array<double, 3> {
    const double x = 2.0 * (q[1] * p[2] - q[2] * p[1]);
    const double y = 2.0 * (q[2] * p[0] - q[0] * p[2]);
    const double z = 2.0 * (q[0] * p[1] - q[1] * p[0]);
    return {p[0] + q[3] * x + q[1] * z - q[2] * y, p[1] + q[3] * y + q[2] * x - q[0] * z,
            p[2] + q[3] * z + q[0] * y - q[1] * x};
  };
  for (std::size_t col = 0; col < 3; ++col) {
    std::array<double, 3> axis{0.0, 0.0, 0.0};
    axis[col] = 1.0;
    const auto rotated = rotateVec(local.rotation, axis);
    for (std::size_t row = 0; row < 3; ++row) {
      const double mag = std::max(std::abs(parent.scale[row]), std::abs(parent.scale[col]));
      if (std::abs(rotated[row] * (parent.scale[row] - parent.scale[col])) > mag * 1e-8) {
        throw Error("validation_error",
                    "3D hierarchy rotation crosses differently scaled parent axes",
                    "/transform/rotation");
      }
    }
  }
  const std::array<double, 3> scaled{local.position[0] * parent.scale[0],
                                     local.position[1] * parent.scale[1],
                                     local.position[2] * parent.scale[2]};
  const auto translated = rotateVec(parent.rotation, scaled);
  const auto &a = parent.rotation;
  const auto &b = local.rotation;
  schema::NativeGameTransform result;
  result.rotation = {
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  };
  for (std::size_t i = 0; i < 3; ++i) {
    result.position[i] = parent.position[i] + translated[i];
    result.scale[i] = parent.scale[i] * local.scale[i];
  }
  const auto allFinite = [](const auto &tuple) {
    return std::all_of(tuple.begin(), tuple.end(), [](double v) { return std::isfinite(v); });
  };
  if (!allFinite(result.position) || !allFinite(result.scale) || !allFinite(result.rotation)) {
    throw Error("resource_limit", "Visual hierarchy transform overflow");
  }
  result.omittedFields_.reset();
  return result;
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

schema::NativeGameEnvironment3D makeDefaultEnvironment3d() {
  schema::NativeGameEnvironment3D env;
  env.background = "#202838";
  env.ambient.color = "#ffffff";
  env.ambient.intensity = 0.35;
  env.ambient.omittedFields_.reset();
  env.shadows.enabled = false;
  env.shadows.mapSize = std::int64_t{1024};
  env.shadows.extent = 25.0;
  env.shadows.omittedFields_.reset();
  env.postProcessing.enabled = true;
  env.postProcessing.exposure = 1.0;
  env.postProcessing.toneMapping = "agx";
  env.postProcessing.antialias = "smaa";
  env.postProcessing.omittedFields_.reset();
  env.omittedFields_.reset();
  return env;
}

schema::NativeGameEnvironment3DFog makeDefaultFog3d(const std::string &color) {
  schema::NativeGameEnvironment3DFog fog;
  fog.kind = "height";
  fog.color = color.empty() ? std::string("#c8d6e5") : color;
  fog.density = 0.02;
  fog.baseHeight = 0.0;
  fog.heightFalloff = 0.2;
  fog.maxOpacity = 1.0;
  fog.omittedFields_.reset();
  return fog;
}

schema::NativeGame2dSceneLighting makeDefaultLighting2d() {
  schema::NativeGame2dSceneLighting lighting;
  lighting.ambient.color = "#ffffff";
  lighting.ambient.intensity = 1.0;
  lighting.ambient.omittedFields_.reset();
  lighting.points.clear();
  lighting.omittedFields_.reset();
  return lighting;
}

std::string normalizeHexColor(const QString &raw) {
  const QString trimmed = raw.trimmed();
  const QColor parsed(trimmed);
  if (!parsed.isValid()) {
    throw Error("validation_error", "Invalid color value: " + trimmed.toStdString());
  }
  return parsed.name(QColor::HexRgb).toLower().toStdString();
}

struct EnvironmentPresetSpec {
  const char *name;
  const char *background;
  const char *ambientColor;
  double ambientIntensity;
  double ambientIntensity2D;
  bool fogEnabled;
  const char *fogColor;
  double fogDensity;
  double fogBaseHeight;
  double fogHeightFalloff;
  double fogMaxOpacity;
  bool proceduralSky;
  double skyTurbidity;
  double skyRayleigh;
  const char *skyGroundColor;
  double skyIntensity;
  double exposure;
};

constexpr std::array<EnvironmentPresetSpec, 5> kEnvironmentPresets = {{
    {"day", "#87b8e8", "#dcecff", 0.65, 0.95, true, "#cde1f5", 0.008, 0.0, 0.12, 0.65, true, 3.5,
     1.6, "#5a564e", 1.2, 1.0},
    {"sunset", "#3b2533", "#ffb07c", 0.55, 0.8, true, "#d98762", 0.014, 0.0, 0.15, 0.75, true, 10.0,
     3.0, "#3b2a24", 1.0, 1.05},
    {"night", "#0d1322", "#4e6491", 0.25, 0.35, true, "#121b2e", 0.02, 0.0, 0.2, 0.85, false, 10.0,
     2.0, "#10141c", 0.6, 0.85},
    {"studio", "#23262e", "#f2f4f8", 0.85, 1.0, false, "#23262e", 0.01, 0.0, 0.2, 0.5, false, 10.0,
     2.0, "#23262e", 1.0, 1.0},
    {"overcast", "#8b96a3", "#cfd6de", 0.7, 0.85, true, "#9aa5b2", 0.018, 0.0, 0.18, 0.8, true,
     14.0, 0.8, "#52565c", 0.85, 0.95},
}};

const EnvironmentPresetSpec *findEnvironmentPreset(const QString &name) {
  const std::string key = name.trimmed().toLower().toStdString();
  for (const auto &spec : kEnvironmentPresets) {
    if (key == spec.name) {
      return &spec;
    }
  }
  return nullptr;
}

QString matchEnvironmentPreset3d(const schema::NativeGameEnvironment3D &env) {
  for (const auto &spec : kEnvironmentPresets) {
    const bool bgMatch = QString::fromStdString(env.background)
                             .compare(QLatin1String(spec.background), Qt::CaseInsensitive) == 0;
    const bool ambColorMatch =
        QString::fromStdString(env.ambient.color)
            .compare(QLatin1String(spec.ambientColor), Qt::CaseInsensitive) == 0;
    const bool ambIntMatch = std::abs(env.ambient.intensity - spec.ambientIntensity) < 1e-4;
    const bool fogMatch = env.fog.has_value() == spec.fogEnabled;
    if (bgMatch && ambColorMatch && ambIntMatch && fogMatch) {
      return QString::fromLatin1(spec.name);
    }
  }
  return QStringLiteral("custom");
}

QString matchEnvironmentPreset2d(const QString &bgColor,
                                 const std::optional<schema::NativeGame2dSceneLighting> &lighting) {
  for (const auto &spec : kEnvironmentPresets) {
    if (bgColor.compare(QLatin1String(spec.background), Qt::CaseInsensitive) != 0) {
      continue;
    }
    if (lighting.has_value()) {
      const bool ambColorMatch =
          QString::fromStdString(lighting->ambient.color)
              .compare(QLatin1String(spec.ambientColor), Qt::CaseInsensitive) == 0;
      const bool ambIntMatch =
          std::abs(lighting->ambient.intensity - spec.ambientIntensity2D) < 1e-4;
      if (ambColorMatch && ambIntMatch) {
        return QString::fromLatin1(spec.name);
      }
    }
  }
  return QStringLiteral("custom");
}

std::string makeUniqueBehaviorId(const std::string &scriptId,
                                 const std::vector<schema::NativeGameBehavior> &existing) {
  std::unordered_set<std::string> used;
  used.reserve(existing.size());
  for (const auto &b : existing) {
    used.insert(b.id);
  }
  std::string base = scriptId.empty() ? std::string("behavior") : scriptId;
  if (!used.contains(base)) {
    return base;
  }
  for (int i = 2; i < 10000; ++i) {
    std::string candidate = base + "_" + std::to_string(i);
    if (!used.contains(candidate)) {
      return candidate;
    }
  }
  throw Error("resource_limit", "Could not allocate unique behavior ID");
}

} // namespace

EditorController::EditorController(QObject *parent)
    : QObject(parent), multiplayerHost_(std::make_unique<EditorMultiplayerHost>()),
      store_(std::make_unique<FileGameStore>()), appMenu_(this),
      stage_(std::make_unique<FileGameAssetStage>()) {
  connect(multiplayerHost_.get(), &EditorMultiplayerHost::stateChanged, this,
          [self = QPointer<EditorController>(this)]() {
            if (self) {
              self->syncMultiplayerState();
            }
          });
  connect(multiplayerHost_.get(), &EditorMultiplayerHost::sessionStarted, this,
          [self = QPointer<EditorController>(this)](int playerCount, int port) {
            if (!self) {
              return;
            }
            self->syncMultiplayerState();
            appendConsoleEntry(self->consoleLogModel_, QStringLiteral("info"),
                               QStringLiteral("runtime"),
                               QStringLiteral("Launched local %1-player match on 127.0.0.1:%2 (%3)")
                                   .arg(playerCount)
                                   .arg(port)
                                   .arg(self->multiplayerImpairmentProfile()),
                               self->activeSceneId_, {}, {},
                               static_cast<qint64>(self->currentTick()));
          });
  connect(multiplayerHost_.get(), &EditorMultiplayerHost::diagnosticsUpdated, this,
          [self = QPointer<EditorController>(this)]() {
            if (self) {
              self->syncMultiplayerState();
            }
          });
  connect(multiplayerHost_.get(), &EditorMultiplayerHost::impairmentProfileChanged, this,
          [self = QPointer<EditorController>(this)]() {
            if (self) {
              self->syncMultiplayerState();
            }
          });
  connect(multiplayerHost_.get(), &EditorMultiplayerHost::sessionError, this,
          [self = QPointer<EditorController>(this)](const QString &message) {
            if (!self) {
              return;
            }
            self->diagnostic_ = message;
            appendConsoleEntry(self->consoleLogModel_, QStringLiteral("error"),
                               QStringLiteral("runtime"), message, self->activeSceneId_, {}, {},
                               static_cast<qint64>(self->currentTick()));
            emit self->diagnosticChanged();
            self->syncMultiplayerState();
          });
  connectStore();
  connect(&workspace_, &GameWorkspaceModel::openGameFileRequested, this,
          [this](const QString &filePath) { open(filePath, true); });
  registerGameCommands(commandRegistry_);
  setGameCommandContexts(commandRegistry_, false, false);
  consoleLogModel_.setKnownSources({QStringLiteral("validation"), QStringLiteral("runtime"),
                                    QStringLiteral("script"), QStringLiteral("diagnostic"),
                                    QStringLiteral("editor"), QStringLiteral("build")});
  consoleLogModel_.setFallbackSource(QStringLiteral("editor"));
  consoleLogModel_.setPinnedSource(QStringLiteral("validation"));
  timer_.setInterval(16);
  connect(&timer_, &QTimer::timeout, this, [this] {
    // Acquire one coherent frame snapshot and gate redraws on mailbox serial (R3-6 / R3-8).
    const auto snapshot = mailbox_ ? mailbox_->latestSnapshot() : FrameMailbox::LatestSnapshot{};
    if (viewport_ && snapshot.publicationSerial != lastScheduledViewportSerial_) {
      lastScheduledViewportSerial_ = snapshot.publicationSerial;
      viewport_->update();
    }
    drainRuntimeLogsToConsole();
    if (viewport_ || session_) {
      recordProfilerTick(snapshot.frame);
    }
    const bool isPlaying = playing();
    const bool hasFrame = (snapshot.frame != nullptr);
    if (!lastAnimSyncValid_ || snapshot.publicationSerial != lastAnimSyncSerial_ ||
        hasFrame != lastAnimSyncHasFrame_ || isPlaying != lastAnimSyncPlaying_ ||
        selected_ != lastAnimSyncSelected_) {
      lastAnimSyncValid_ = true;
      lastAnimSyncSerial_ = snapshot.publicationSerial;
      lastAnimSyncHasFrame_ = hasFrame;
      lastAnimSyncPlaying_ = isPlaying;
      lastAnimSyncSelected_ = selected_;
      animationGraphModel_.syncLiveFrame(snapshot.frame.get(), isPlaying);
    }
    const qulonglong tick = frameTickOf(snapshot.frame.get());
    const double score = frameScoreOf(snapshot.frame.get());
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
          // answerRpc disconnects a client whose answers back up. Drop the
          // rest of its lines then, instead of running them unanswered.
          if (socket->state() != QLocalSocket::ConnectedState) {
            buffer->clear();
            return;
          }
          const auto end = buffer->indexOf('\n');
          const auto line = buffer->left(end);
          buffer->remove(0, end + 1);
          Json request;
          std::string id;
          try {
            request = Json::parse(line.toStdString());
            if (request.value("protocolVersion", 1) != 1) {
              throw Error("protocol_error", "Unsupported editor protocol version");
            }
            id = request.at("requestId").get<std::string>();
            if (id.empty() || id.size() > 128) {
              throw Error("validation_error", "Request ID required");
            }
            if (requests_.contains(id) || pendingRequests_.contains(id)) {
              const auto &earlier = requests_.contains(id) ? requests_.at(id).first
                                                           : pendingRequests_.at(id).request;
              if (earlier != request) {
                throw Error("conflict", "Request ID reused with different payload");
              }
              if (requests_.contains(id)) {
                socket->write(QByteArray::fromStdString(requests_.at(id).second.dump()) + '\n');
              } else {
                // The first request still waits for its save. Answer this one with it.
                pendingRequests_.at(id).sockets.emplace_back(socket);
              }
              continue;
            }
          } catch (const Error &e) {
            answerRpc(socket, request,
                      {{"requestId", request.is_object() ? request.value("requestId", std::string{})
                                                         : std::string{}},
                       {"status", "error"},
                       {"error",
                        {{"code", e.code}, {"message", e.what()}, {"currentRevision", revision()}}}});
            continue;
          } catch (const std::exception &e) {
            answerRpc(socket, request,
                      {{"status", "error"},
                       {"error", {{"code", "validation_error"}, {"message", e.what()}}}});
            continue;
          }
          pendingRequests_[id] = PendingRpc{request, {QPointer<QLocalSocket>(socket)}};
          QPointer<EditorController> self(this);
          dispatch(request, [self, id, request](const Json *result, const Error *error) {
            if (!self) {
              return;
            }
            Json response;
            if (result) {
              response = {{"requestId", id}, {"status", "ok"}, {"result", *result}};
            } else {
              response = {{"requestId", id},
                          {"status", "error"},
                          {"error",
                           {{"code", error->code},
                            {"message", error->what()},
                            {"currentRevision", self->revision()}}}};
            }
            auto node = self->pendingRequests_.extract(id);
            if (node.empty()) {
              return;
            }
            for (const auto &waiting : node.mapped().sockets) {
              self->answerRpc(waiting.data(), request, response);
            }
          });
        }
      });
      connect(socket, &QLocalSocket::disconnected, socket, &QObject::deleteLater);
    }
  });
}

void EditorController::answerRpc(QLocalSocket *socket, const Json &request,
                                 const Json &response) {
  if (request.is_object() && request.contains("requestId") && request["requestId"].is_string()) {
    const auto id = request["requestId"].get<std::string>();
    const auto size = request.dump().size() + response.dump().size();
    while (!requestOrder_.empty() &&
           (requests_.size() >= 64 || requestBytes_ + size > 16 * 1024 * 1024)) {
      const auto old = requestOrder_.front();
      requestOrder_.pop_front();
      requestBytes_ -= requests_[old].first.dump().size() + requests_[old].second.dump().size();
      requests_.erase(old);
    }
    // While the first request with this ID waits, an answer to a reuse (a
    // conflict) must not take the ID's cache slot from the first answer.
    if (size <= 16 * 1024 * 1024 && !requests_.contains(id) && !pendingRequests_.contains(id)) {
      requests_[id] = {request, response};
      requestOrder_.push_back(id);
      requestBytes_ += size;
    }
  }
  if (!socket) {
    return;
  }
  const auto bytes = QByteArray::fromStdString(response.dump()) + '\n';
  if (socket->bytesToWrite() + bytes.size() > 8 * 1024 * 1024) {
    socket->disconnectFromServer();
    return;
  }
  socket->write(bytes);
}

EditorController::~EditorController() {
  if (multiplayerHost_) {
    multiplayerHost_->stop();
  }
  cleanupExternalPlayers();
  stopScriptDiagnosticThread();
  halt();
  if (viewport_) {
    viewport_->setInputHandlerTyped({});
    viewport_->setInputEnabled(false);
  }
  // stage_ cancels a running asset load when it is destroyed.
}

void EditorController::halt() {
  if (playback_.joinable()) {
    playback_.request_stop();
    playback_.join();
  }
  advancing_ = false;
  timer_.stop();
  drainRuntimeLogsToConsole();
  // Inspect synchronized worker failure state and session internals ONLY after
  // joining playback_ (R3-10).
  PlaybackFailureState failure;
  {
    std::scoped_lock lock(telemetryMutex_);
    failure = workerPlaybackFailure_;
    workerPlaybackFailure_ = PlaybackFailureState{};
  }
  if (failure.failed && failure.generation == playbackGeneration_) {
    playbackError_ = std::move(failure.error);
    sessionIrrecoverable_ = sessionIrrecoverable_ || failure.irrecoverable;
  }
  if (session_ && session_->irrecoverable()) {
    sessionIrrecoverable_ = true;
  }
  if (!playbackError_.empty()) {
    diagnostic_ = QString::fromStdString(playbackError_);
    if (lastLoggedPlaybackError_ != diagnostic_) {
      lastLoggedPlaybackError_ = diagnostic_;
      appendConsoleEntry(consoleLogModel_, QStringLiteral("error"), QStringLiteral("runtime"),
                         diagnostic_, activeSceneId_, {}, {}, static_cast<qint64>(currentTick()));
    }
  }
}

void EditorController::resume() {
  if (!session_ || !document_) {
    return;
  }
  halt();
  ++playbackGeneration_;
  const std::uint64_t generation = playbackGeneration_;
  session_->recordTimings(true);
  playInput_.lookEnabled = GameViewport::acceptsCameraLookTyped(document_->typed());
  playInput_.paused = false;
  advancing_ = true;
  if (viewport_) {
    viewport_->setInputEnabled(true);
  }
  playbackError_.clear();
  sessionIrrecoverable_ = false;
  lastLoggedPlaybackError_.clear();
  lastProfilerSampleTime_.reset();
  {
    std::scoped_lock lock(telemetryMutex_);
    workerPlaybackFailure_ = PlaybackFailureState{};
  }
  setGameCommandContexts(commandRegistry_, is2D(), playing());
  timer_.start();
  const bool docIs2D = is2D();
  const auto tickPeriodUs = std::chrono::microseconds(std::max<std::int64_t>(
      1000, static_cast<std::int64_t>(std::llround(1000000.0 / documentTickRate_))));
  auto receiver = playbackReceiver_;
  auto self = QPointer<EditorController>(this);
  playback_ = std::jthread([this, self, receiver = std::move(receiver), generation, docIs2D,
                            tickPeriodUs](std::stop_token stop) {
    auto next = std::chrono::steady_clock::now();
    while (!stop.stop_requested()) {
      try {
        auto consumed = player::consumeInputTyped(playInput_);
        const auto look = consumed.look;
        auto tickInput = movementInputTyped(consumed.actions, docIs2D);
        if (look.has_value()) {
          tickInput.look = look;
        }
        auto frame = jsonSaves_.stepTyped(*session_, tickInput);
        {
          std::scoped_lock lock(telemetryMutex_);
          latestTimings_ = session_->timingsTyped();
        }
        captureRuntimeFrameLogs(frame);
        mailbox_->publishTyped(std::move(frame));
      } catch (const std::exception &e) {
        const std::string errStr = e.what();
        const bool irrecoverable = session_->irrecoverable();
        {
          std::scoped_lock lock(telemetryMutex_);
          workerPlaybackFailure_ = PlaybackFailureState{
              .generation = generation,
              .error = errStr,
              .irrecoverable = irrecoverable,
              .failed = true,
          };
        }
        const auto error = QString::fromStdString(errStr);
        receiver->post([self, generation, errStr, error, irrecoverable] {
          if (!self || self->playbackGeneration_ != generation) {
            return;
          }
          self->playbackError_ = errStr;
          self->sessionIrrecoverable_ = self->sessionIrrecoverable_ || irrecoverable;
          self->diagnostic_ = error;
          if (self->lastLoggedPlaybackError_ != error) {
            self->lastLoggedPlaybackError_ = error;
            appendConsoleEntry(self->consoleLogModel_, QStringLiteral("error"),
                               QStringLiteral("runtime"), error, self->activeSceneId_, {}, {},
                               static_cast<qint64>(self->currentTick()));
          }
          if (self->viewport_) {
            self->viewport_->setInputEnabled(false);
          }
          self->timer_.stop();
          setGameCommandContexts(self->commandRegistry_, self->is2D(), self->playing());
          emit self->diagnosticChanged();
          emit self->documentChanged();
          emit self->playbackChanged();
          emit self->changed();
        });
        break;
      }
      next += tickPeriodUs;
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
    const auto langView = schema::toJsonString(script.language);
    row.insert(QStringLiteral("id"), QString::fromStdString(script.id));
    row.insert(QStringLiteral("language"),
               QString::fromUtf8(langView.data(), static_cast<qsizetype>(langView.size())));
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

std::unique_ptr<GameAssetThumbnailProvider> EditorController::createThumbnailProvider() const {
  return std::make_unique<GameAssetThumbnailProvider>(thumbnailPathStore_);
}

void EditorController::syncValidationDiagnostics() {
  if (!document_) {
    consoleLogModel_.clearPinnedDiagnostics();
    return;
  }
  try {
    (void)validateDocumentTyped(document_->typed());
    consoleLogModel_.clearPinnedDiagnostics();
  } catch (const Error &err) {
    logpanel::LogModel::PinnedDiagnostic diag;
    diag.message = QString::fromUtf8(err.what());
    diag.level = QStringLiteral("error");
    consoleLogModel_.setPinnedDiagnostics({std::move(diag)});
  } catch (const std::exception &err) {
    logpanel::LogModel::PinnedDiagnostic diag;
    diag.message = QString::fromUtf8(err.what());
    diag.level = QStringLiteral("error");
    consoleLogModel_.setPinnedDiagnostics({std::move(diag)});
  }
}

void EditorController::syncCollisionMatrixFromDocument(bool resetDefaults) {
  if (resetDefaults) {
    collisionMatrix_.fill(0xFFFFU);
  }
  if (!document_) {
    return;
  }
  std::array<bool, 16> layerSeen{};
  std::array<std::uint16_t, 16> layerMask{};
  layerMask.fill(0U);

  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      for (const auto &entity : scene.entities) {
        if (!entity.collider.has_value()) {
          continue;
        }
        std::int64_t layer = 0;
        std::int64_t mask = 65535;
        if (const auto *prim = std::get_if<schema::NativeGameColliderOption0>(&*entity.collider)) {
          layer = prim->layer;
          mask = prim->mask;
        } else if (const auto *mesh =
                       std::get_if<schema::NativeGameColliderOption1>(&*entity.collider)) {
          layer = mesh->layer;
          mask = mesh->mask;
        } else {
          continue;
        }
        if (layer >= 0 && layer < 16) {
          const auto idx = static_cast<std::size_t>(layer);
          layerSeen[idx] = true;
          layerMask[idx] |= static_cast<std::uint16_t>(mask & 0xFFFF);
        }
      }
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      for (const auto &entity : scene.entities) {
        if (!entity.collider2d.has_value()) {
          continue;
        }
        const auto cat = static_cast<std::uint32_t>(entity.collider2d->category);
        const auto mask = static_cast<std::uint16_t>(entity.collider2d->mask & 0xFFFF);
        for (std::size_t i = 0; i < 16; ++i) {
          if ((cat & (1U << i)) != 0U) {
            layerSeen[i] = true;
            layerMask[i] |= mask;
          }
        }
      }
    }
  }

  for (std::size_t i = 0; i < 16; ++i) {
    if (layerSeen[i]) {
      collisionMatrix_[i] = layerMask[i];
    }
  }
}

void EditorController::captureRuntimeFrameLogs(const schema::NativeFrame &frame) {
  std::vector<PendingRuntimeLog> batch;
  auto process = [&](const auto &typedFrame) {
    const QString sceneId = QString::fromStdString(typedFrame.sceneId);
    const qint64 tick = static_cast<qint64>(typedFrame.tick);
    for (const auto &logItem : typedFrame.logs) {
      batch.push_back(PendingRuntimeLog{
          .level = QStringLiteral("log"),
          .source = QStringLiteral("script"),
          .message = QString::fromStdString(logItem.message),
          .sceneId = sceneId,
          .entityId = QString::fromStdString(logItem.entityId),
          .entityName = {},
          .tick = logItem.tick >= 0 ? static_cast<qint64>(logItem.tick) : tick,
      });
    }
    for (const auto &ev : typedFrame.events) {
      if (const auto *custom = std::get_if<schema::NativeGameEventOption1>(&ev)) {
        if (custom->name.empty()) {
          continue;
        }
        QString level = QStringLiteral("log");
        if (custom->kind == "error") {
          level = QStringLiteral("error");
        } else if (custom->kind == "warning" || custom->kind == "warn") {
          level = QStringLiteral("warning");
        }
        QString msg = QString::fromStdString(custom->name);
        if (custom->data.has_value() && !custom->data->raw.empty() && custom->data->raw != "null" &&
            custom->data->raw != "{}") {
          msg += QStringLiteral(" ") + QString::fromStdString(custom->data->raw);
        }
        batch.push_back(PendingRuntimeLog{
            .level = std::move(level),
            .source = QStringLiteral("runtime"),
            .message = std::move(msg),
            .sceneId = sceneId,
            .entityId = custom->entityId.has_value() ? QString::fromStdString(*custom->entityId)
                                                     : QString{},
            .entityName = {},
            .tick = tick,
        });
      }
    }
  };

  if (const auto *f3d = std::get_if<schema::NativeFrame3D>(&frame)) {
    process(*f3d);
  } else if (const auto *f2d = std::get_if<schema::NativeFrame2D>(&frame)) {
    process(*f2d);
  }

  if (batch.empty()) {
    return;
  }
  constexpr std::size_t kMaxPendingRuntimeLogs = 512;
  std::scoped_lock lock(telemetryMutex_);
  for (auto &item : batch) {
    if (pendingRuntimeLogs_.size() >= kMaxPendingRuntimeLogs) {
      pendingRuntimeLogs_.pop_front();
    }
    pendingRuntimeLogs_.push_back(std::move(item));
  }
}

void EditorController::drainRuntimeLogsToConsole() {
  std::deque<PendingRuntimeLog> local;
  {
    std::scoped_lock lock(telemetryMutex_);
    if (pendingRuntimeLogs_.empty()) {
      return;
    }
    local.swap(pendingRuntimeLogs_);
  }
  for (auto &entry : local) {
    if (entry.entityName.isEmpty() && !entry.entityId.isEmpty() && document_) {
      try {
        const auto authored =
            findAuthoredEntity(document_->typed(), entry.entityId, entry.sceneId.toStdString());
        entry.entityName =
            std::visit([](const auto &e) { return QString::fromStdString(e.name); }, authored);
      } catch (...) {
        // Runtime-spawned entities may not exist in the authored document.
      }
    }
    appendConsoleEntry(consoleLogModel_, entry.level, entry.source, entry.message, entry.sceneId,
                                 entry.entityId, entry.entityName, entry.tick);
  }
}

void EditorController::recordProfilerTick(
    const std::shared_ptr<const schema::NativeFrame> &frameSnapshot) {
  TickTimings timings;
  {
    std::scoped_lock lock(telemetryMutex_);
    timings = latestTimings_;
  }
  static const RenderReport kEmptyReport{};
  const RenderReport &report = viewport_ ? viewport_->reportTyped() : kEmptyReport;

  const auto now = std::chrono::steady_clock::now();
  double frameMs = timings.totalMs + report.renderCpuMs.value_or(0.0);
  if (lastProfilerSampleTime_.has_value()) {
    const double deltaMs =
        std::chrono::duration<double, std::milli>(now - *lastProfilerSampleTime_).count();
    if (std::isfinite(deltaMs) && deltaMs > 0.0) {
      frameMs = deltaMs;
    }
  }
  lastProfilerSampleTime_ = now;

  const auto frame = frameSnapshot ? frameSnapshot : (mailbox_ ? mailbox_->latestTyped() : nullptr);
  const int liveEntities = frameEntityCountOf(frame.get()).value_or(entityCount());
  const std::uint64_t tick = frameTickOf(frame.get());

  // Construct sample directly from const RenderReport& with zero report copy (R3-8).
  ProfilerSampleModel::Sample sample;
  sample.tick = tick;
  sample.frameMs = frameMs;
  sample.simMs = timings.totalMs;
  sample.scriptsMs = timings.scriptsMs;
  sample.physicsMs = timings.physicsMs;
  sample.presentationMs = timings.presentationMs;
  sample.renderCpuMs = report.renderCpuMs.value_or(0.0);
  sample.gpuFrameMs =
      report.gpuTimestampsSupported.value_or(false) ? report.gpuFrameMs : std::nullopt;
  sample.drawCalls = static_cast<int>(report.totalDrawCalls.value_or(report.drawCalls));
  sample.triangles = static_cast<int>(report.totalTriangles.value_or(report.triangles.value_or(0)));
  sample.entities = liveEntities > 0 ? liveEntities : static_cast<int>(report.entitiesRendered);

  profilerSampleModel_.setTickRate(documentTickRate_);
  profilerSampleModel_.recordSample(sample);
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
  particleEmitterModel_.sync(doc, resolvedScene, selected_);
  animationGraphModel_.sync(doc, resolvedScene, selected_,
                            mailbox_ ? mailbox_->latestTyped().get() : nullptr, playing());
  scriptListModel_.sync(doc);
  assetBrowserModel_.sync(doc, stage_->root());
  {
    std::scoped_lock lock(thumbnailPathStore_->mutex);
    thumbnailPathStore_->paths = assetBrowserModel_.resolvedAssetPaths();
  }
  setGameCommandContexts(commandRegistry_, is2D(), playing());
  profilerSampleModel_.setTickRate(documentTickRate_);
  syncValidationDiagnostics();
  syncViewportOverlay();
}

void EditorController::syncSelectionModels() {
  entityTreeModel_.setSelectedIds(selectedIds_);
  const auto *doc = document_ ? &document_->typed() : nullptr;
  const QString resolvedScene =
      doc ? QString::fromStdString(resolveActiveSceneId(*doc)) : QString{};
  inspectorModel_.sync(doc, resolvedScene, selected_);
  addableComponentModel_.sync(doc, resolvedScene, selected_);
  particleEmitterModel_.sync(doc, resolvedScene, selected_);
  animationGraphModel_.sync(doc, resolvedScene, selected_,
                            mailbox_ ? mailbox_->latestTyped().get() : nullptr, playing());
  syncViewportOverlay();
}

void EditorController::syncViewportOverlay() {
  if (!viewport_) {
    return;
  }
  EditorOverlayState state;
  const bool livePlaying = playing() && !paused();
  state.mask = livePlaying ? OverlayNone : static_cast<std::uint32_t>(std::max(0, overlaysMask_));
  state.activeSceneId = activeSceneId_.toStdString();
  state.selectedEntityId = selected_.toStdString();
  state.transformTool = transformTool_.toStdString();
  state.coordinateSpace = coordinateSpace_.toStdString();
  state.hoveredAxis = hoveredGizmoAxis_;
  viewport_->setEditorOverlay(state);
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
  return bool(session_) &&
         (editEffect_ == QStringLiteral("restart") || !playbackError_.empty() ||
          sessionIrrecoverable_);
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
  syncViewportOverlay();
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
  syncViewportOverlay();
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
  emit cameraChanged();
  emit changed();
}

void EditorController::setOverlaysMask(int mask) {
  if (overlaysMask_ == mask) {
    return;
  }
  overlaysMask_ = mask;
  syncViewportOverlay();
  emit viewportSettingsChanged();
  emit changed();
}

void EditorController::setHoveredGizmoAxis(int axis) {
  const int clamped = (axis >= 0 && axis <= 3) ? axis : 0;
  if (hoveredGizmoAxis_ == clamped) {
    return;
  }
  hoveredGizmoAxis_ = clamped;
  syncViewportOverlay();
  emit viewportSettingsChanged();
}

void EditorController::setActiveDragAxis(int axis) {
  const int clamped = (axis >= 0 && axis <= 3) ? axis : 0;
  if (activeDragAxis_ == clamped) {
    return;
  }
  activeDragAxis_ = clamped;
  emit viewportSettingsChanged();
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
  if (saving_) {
    return QStringLiteral("Saving");
  }
  return dirty_ ? QStringLiteral("Unsaved draft") : QStringLiteral("Saved");
}

void EditorController::openDocumentTyped(schema::NativeGameDocument doc, QString path) {
  auto candidate = std::make_unique<Document>(std::move(doc));
  compileTyped(candidate->typed());
  stop();
  stopLocalMultiplayer();
  document_ = std::move(candidate);
  ++documentGeneration_;
  ++renderContentGeneration_;
  ++playbackGeneration_;
  sessionIrrecoverable_ = false;
  previewCache_.valid = false;
  publishedDocSnapshot_.reset();
  lastAnimSyncValid_ = false;
  lastAnimSyncSerial_ = 0;
  lastAnimSyncHasFrame_ = false;
  path_ = std::move(path);
  store_->setLocation(path_);
  stage_->setLocation(path_);
  workspace_.setLocalDocumentPath(path_);
  selected_.clear();
  selectedIds_.clear();
  activeSceneId_.clear();
  activeSceneId_ = QString::fromStdString(resolveActiveSceneId(document_->typed()));
  dirty_ = false;
  staleBase_ = false;
  undoDepth_ = 0;
  redoDepth_ = 0;
  savedPlaySnapshot_.reset();
  cancelPendingPicks();
  editEffect_.clear();
  savedBase_ = document_->typed();
  localRevision_.reset();
  diagnostic_.clear();
  lastLoggedPlaybackError_.clear();
  lastProfilerSampleTime_.reset();
  {
    std::scoped_lock lock(telemetryMutex_);
    latestTimings_ = TickTimings{};
    pendingRuntimeLogs_.clear();
  }
  documentSeed_ = 1;
  documentTickRate_ = 60.0;
  documentWidth_ = 1280;
  documentHeight_ = 720;
  scene2dBackgroundColors_.clear();
  syncCollisionMatrixFromDocument(true);
  drag_.reset();
  hoveredGizmoAxis_ = 0;
  activeDragAxis_ = 0;
  camera_.reset();
  syncModels();
  publish();
  emit activeSceneChanged();
  emit selectionChanged();
  emit documentChanged();
  emit cameraChanged();
  emit saveStateChanged();
  emit playbackChanged();
  emit diagnosticChanged();
}

void EditorController::newDocument(bool is2D) {
  const std::string docId = QUuid::createUuid().toString(QUuid::Id128).toLower().toStdString();
  if (is2D) {
    openDocument(Json{
        {"engine", "native-cpp-1"},
        {"schemaVersion", 5},
        {"dimension", "2d"},
        {"id", docId},
        {"title", "Untitled 2D Game"},
        {"initialSceneId", "main"},
        {"gravity", {{"x", 0.0}, {"y", -18.0}}},
        {"scenes",
         Json::array({{{"id", "main"},
                       {"name", "Main Scene"},
                       {"entities",
                        Json::array({{{"id", "player"},
                                      {"name", "Player"},
                                      {"transform",
                                       {{"x", 0.0},
                                        {"y", 1.0},
                                        {"rotation", 0.0},
                                        {"scaleX", 1.0},
                                        {"scaleY", 1.0}}}}})}}})},
    });
    return;
  }
  openDocument(Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 4},
      {"dimension", "3d"},
      {"id", docId},
      {"title", "Untitled 3D Game"},
      {"initialSceneId", "main"},
      {"scenes",
       Json::array({{{"id", "main"},
                     {"name", "Main Scene"},
                     {"entities",
                      Json::array({{{"id", "floor"},
                                    {"name", "Floor"},
                                    {"transform",
                                     {{"position", Json::array({0.0, -0.5, 0.0})},
                                      {"rotation", Json::array({0.0, 0.0, 0.0, 1.0})},
                                      {"scale", Json::array({1.0, 1.0, 1.0})}}},
                                    {"visual",
                                     {{"kind", "primitive"},
                                      {"shape", "box"},
                                      {"color", Json::array({0.35, 0.35, 0.4, 1.0})},
                                      {"size", Json::array({10.0, 1.0, 10.0})}}}},
                                   {{"id", "cube"},
                                    {"name", "Cube"},
                                    {"transform",
                                     {{"position", Json::array({0.0, 0.5, 0.0})},
                                      {"rotation", Json::array({0.0, 0.0, 0.0, 1.0})},
                                      {"scale", Json::array({1.0, 1.0, 1.0})}}},
                                    {"visual",
                                     {{"kind", "primitive"},
                                      {"shape", "box"},
                                      {"color", Json::array({0.25, 0.65, 0.9, 1.0})},
                                      {"size", Json::array({1.0, 1.0, 1.0})}}}}})}}})},
  });
}

QString EditorController::addScene(const QString &name) {
  if (!document_) {
    return {};
  }
  try {
    std::set<std::string> existingIds;
    std::visit(
        [&](const auto &typed) {
          if constexpr (requires { typed.scenes; }) {
            for (const auto &scene : typed.scenes) {
              existingIds.insert(scene.id);
            }
          }
        },
        document_->typed());
    int index = static_cast<int>(existingIds.size()) + 1;
    std::string sceneId;
    do {
      sceneId = "scene_" + std::to_string(index++);
    } while (existingIds.contains(sceneId));
    const std::string sceneName =
        name.trimmed().isEmpty() ? ("Scene " + std::to_string(index - 1)) : name.trimmed().toStdString();
    const Json sceneObj{
        {"id", sceneId},
        {"name", sceneName},
        {"entities", Json::array()},
    };
    commit(Json::array({{{"kind", "addScene"}, {"scene", sceneObj}}}), revision());
    const QString createdId = QString::fromStdString(sceneId);
    selectScene(createdId);
    return createdId;
  } catch (const std::exception &e) {
    fail(e);
    return {};
  }
}

void EditorController::openDocument(Json doc, QString path) {
  openDocumentTyped(validateDocumentTyped(doc), std::move(path));
}

namespace {
// Keeps the editor's diagnostic codes for store failures.
Error storeFailure(const nodetool::Error &error) {
  switch (error.code) {
  case nodetool::Errc::Conflict:
    return Error("conflict", error.message);
  case nodetool::Errc::Invalid:
    return Error("validation_error", error.message);
  default:
    return Error("file_error", error.message);
  }
}
} // namespace

void EditorController::useStorage(std::unique_ptr<GameStore> store,
                                  std::unique_ptr<GameAssetStage> stage) {
  if (store) {
    store_ = std::move(store);
    connectStore();
  }
  if (stage) {
    stage_ = std::move(stage);
  }
  emit storageChanged();
}

QString EditorController::readOnlyNotice() const { return store_ ? store_->readOnlyReason() : QString(); }

void EditorController::connectStore() {
  connect(store_.get(), &GameStore::changed, this, &EditorController::onStoreChanged);
  connect(store_.get(), &GameStore::removed, this, &EditorController::onStoreRemoved);
}

void EditorController::onStoreChanged(const QString &location, bool external) {
  // A save in flight reports a conflict itself.
  if (!external || location != path_ || saving_ || !document_) {
    return;
  }
  if (!dirty_) {
    openDocumentFromStore(path_, false, {}, editGeneration_);
    return;
  }
  fail(Error("conflict", "The game changed in another editor. Saving now reports a conflict. "
                         "Reload to see the other edit."));
  emit diagnosticChanged();
}

void EditorController::onStoreRemoved(const QString &location) {
  if (location != path_) {
    return;
  }
  fail(Error("conflict", "The game was deleted. Saving is blocked."));
  emit diagnosticChanged();
}

bool EditorController::open(const QString &path, bool recover) {
  if (path.isEmpty()) {
    return fail(Error("file_error", "Choose a game document to open"));
  }
  open(path, recover, {});
  return true;
}

void EditorController::open(const QString &path, bool recover, std::function<void(bool)> done) {
  openDocumentFromStore(path, recover, std::move(done), std::nullopt);
}

void EditorController::openDocumentFromStore(const QString &path, bool recover, std::function<void(bool)> done,
                                             std::optional<quint64> editGuard) {
  const auto request = ++openRequest_;
  QPointer<EditorController> self(this);
  store_->load(path, recover,
               [self, request, editGuard, done = std::move(done)](nodetool::Result<GameStoreLoad> result) {
                 if (!self) {
                   return;
                 }
                 bool ok = false;
                 if (request != self->openRequest_) {
                   // A newer open replaced this one. Keep the store on the shown document.
                   self->store_->setLocation(self->path_);
                 } else if (result && editGuard && *editGuard != self->editGeneration_) {
                   // The user edited while the reload ran. Keep the edit, block a silent overwrite.
                   self->staleBase_ = true;
                   self->fail(Error("conflict", "The game changed in another editor. Saving now reports a "
                                                "conflict. Reload to see the other edit."));
                   emit self->diagnosticChanged();
                 } else if (!result) {
                   self->fail(storeFailure(result.error()));
                 } else {
                   try {
                     auto &loaded = result.value();
                     self->openDocumentTyped(std::move(loaded.document), loaded.location);
                     self->dirty_ = loaded.recovered;
                     self->savedBase_ = std::move(loaded.base);
                     if (loaded.draftConflict) {
                       std::string message = "A draft of this game was written against an older "
                                             "revision. It was not recovered.";
                       if (!loaded.conflictDraft.isEmpty()) {
                         message += " It was kept at " + loaded.conflictDraft.toStdString() +
                                    ". Export it with the exportConflictDraft command.";
                       }
                       self->fail(Error("conflict", message));
                       emit self->diagnosticChanged();
                     }
                     emit self->saveStateChanged();
                     emit self->changed();
                     ok = true;
                   } catch (const std::exception &e) {
                     self->store_->setLocation(self->path_);
                     self->fail(e);
                   }
                 }
                 emit self->openFinished(ok);
                 if (done) {
                   done(ok);
                 }
               });
}

bool EditorController::canStartSave(const QString &requested) {
  try {
    (void)typedDocument();
    // A save that waits for a running one uses the path that save sets.
    if (requested.isEmpty() && path_.isEmpty() && !saving_) {
      throw Error("file_error", "Choose a save path");
    }
  } catch (const std::exception &e) {
    return fail(e);
  }
  return true;
}

bool EditorController::save(const QString &requested) {
  if (!canStartSave(requested)) {
    return false;
  }
  save(requested, {});
  return true;
}

void EditorController::save(const QString &requested, std::function<void(bool)> done) {
  std::vector<std::function<void(bool)>> waiting;
  if (done) {
    waiting.push_back(std::move(done));
  }
  if (saving_) {
    // The first save must land before the next one compares against its base.
    if (!queuedSave_) {
      queuedSave_.emplace();
    }
    queuedSave_->path = requested;
    for (auto &callback : waiting) {
      queuedSave_->done.push_back(std::move(callback));
    }
    return;
  }
  startSave(requested, std::move(waiting));
}

void EditorController::startSave(const QString &requested,
                                 std::vector<std::function<void(bool)>> done) {
  const auto target = requested.isEmpty() ? path_ : QFileInfo(requested).absoluteFilePath();
  if (!document_ || target.isEmpty()) {
    fail(document_ ? Error("file_error", "Choose a save path")
                   : Error("unavailable", "Open a game first"));
    QPointer<EditorController> self(this);
    QTimer::singleShot(0, this, [self, done = std::move(done)] {
      if (!self) {
        return;
      }
      emit self->saveFinished(false);
      for (const auto &callback : done) {
        callback(false);
      }
    });
    return;
  }
  if (staleBase_ && target == path_) {
    fail(Error("conflict", "The game changed on the server. Reload before saving."));
    QPointer<EditorController> self(this);
    QTimer::singleShot(0, this, [self, done = std::move(done)] {
      if (!self) {
        return;
      }
      emit self->saveFinished(false);
      for (const auto &callback : done) {
        callback(false);
      }
    });
    return;
  }
  saving_ = true;
  emit saveStateChanged();
  const auto generation = documentGeneration_;
  const schema::NativeGameDocument current = document_->typed();
  QPointer<EditorController> self(this);
  auto finished = [self, generation, current,
                   done = std::move(done)](nodetool::Result<GameStoreSaved> result) mutable {
    if (self) {
      self->finishSave(result, generation, current, std::move(done));
    }
  };
  if (target == path_) {
    store_->save(current, savedBase_, std::move(finished));
  } else {
    store_->saveAs(target, current, std::move(finished));
  }
}

void EditorController::finishSave(const nodetool::Result<GameStoreSaved> &result,
                                  quint64 generation, const schema::NativeGameDocument &saved,
                                  std::vector<std::function<void(bool)>> done) {
  saving_ = false;
  const bool ok = bool(result);
  if (generation != documentGeneration_) {
    // The editor shows another document now. Report a failure, change nothing else.
    if (!ok) {
      diagnostic_ = QStringLiteral("Saving the previous document failed: ") +
                    QString::fromStdString(result.error().message);
      emit diagnosticChanged();
    }
  } else if (ok) {
    savedBase_ = saved;
    path_ = result.value().location;
    stage_->setLocation(path_);
    workspace_.setLocalDocumentPath(path_);
    // A Save As to another directory cancels a running load. Load against
    // the new root.
    prepareAssets();
    // Edits made while the save ran stay unsaved.
    dirty_ = document_ && document_->typed() != saved;
    diagnostic_.clear();
    syncModels();
    emit diagnosticChanged();
    emit changed();
  } else {
    fail(storeFailure(result.error()));
    emit diagnosticChanged();
  }
  emit saveStateChanged();
  emit saveFinished(ok);
  for (const auto &callback : done) {
    callback(ok);
  }
  if (queuedSave_ && !saving_) {
    auto next = std::move(*queuedSave_);
    queuedSave_.reset();
    startSave(next.path, std::move(next.done));
  }
  if (closeWhenIdle_ && !saving_) {
    closeWhenIdle_ = false;
    emit idleForClose();
  }
}

void EditorController::draft() {
  if (path_.isEmpty() || !document_) {
    return;
  }
  QPointer<EditorController> self(this);
  store_->writeDraft(document_->typed(), [self](nodetool::Result<void> result) {
    if (!self || result || result.error().code == nodetool::Errc::Cancelled) {
      return;
    }
    self->diagnostic_ = QStringLiteral("Edit accepted, but draft recovery could not be written: ") +
                        QString::fromStdString(result.error().message);
    emit self->diagnosticChanged();
  });
}

bool EditorController::discardDraft() {
  if (path_.isEmpty()) {
    return false;
  }
  discardDraft({});
  return true;
}

bool EditorController::saveThenClose() {
  if (!canStartSave(QString{})) {
    return false;
  }
  // The callback belongs to this save, also when it waits behind another.
  QPointer<EditorController> self(this);
  save(QString{}, [self](bool ok) {
    if (self) {
      emit self->closeReady(ok);
    }
  });
  return true;
}

bool EditorController::discardThenClose() {
  QPointer<EditorController> self(this);
  if (path_.isEmpty()) {
    // No stored document and no draft: nothing to discard.
    QTimer::singleShot(0, this, [self] {
      if (self) {
        emit self->closeReady(true);
      }
    });
    return true;
  }
  discardDraft([self](bool ok) {
    if (self) {
      emit self->closeReady(ok);
    }
  });
  return true;
}

void EditorController::requestCloseWhenIdle() {
  if (!saving_ && !queuedSave_) {
    emit idleForClose();
    return;
  }
  closeWhenIdle_ = true;
}

void EditorController::discardDraft(std::function<void(bool)> done) {
  QPointer<EditorController> self(this);
  store_->discardDraft([self, done = std::move(done)](nodetool::Result<void> result) mutable {
    if (!self) {
      return;
    }
    if (!result || self->path_.isEmpty()) {
      if (!result) {
        self->fail(storeFailure(result.error()));
      }
      // Listeners that wait for the reopen learn that none follows.
      emit self->openFinished(false);
      if (done) {
        done(false);
      }
      return;
    }
    self->open(self->path_, false, std::move(done));
  });
}

bool EditorController::exportConflictDraft(const QString &path) {
  exportConflictDraft(path, {});
  return true;
}

void EditorController::exportConflictDraft(const QString &path, std::function<void(bool)> done) {
  QPointer<EditorController> self(this);
  store_->exportConflictDraft(path, [self, done = std::move(done)](nodetool::Result<void> result) {
    if (!self) {
      return;
    }
    if (!result) {
      self->fail(storeFailure(result.error()));
      emit self->diagnosticChanged();
    }
    if (done) {
      done(bool(result));
    }
  });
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
  camera_.reset();
  activeSceneId_ = sceneId;
  const bool hadSelection = !selectedIds_.isEmpty() || !selected_.isEmpty();
  selected_.clear();
  selectedIds_.clear();
  syncModels();
  publish();
  syncViewportOverlay();
  emit activeSceneChanged();
  emit documentChanged();
  emit cameraChanged();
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
  if (paused()) {
    emit playbackChanged();
  }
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
  if (paused()) {
    emit playbackChanged();
  }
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
  if (paused()) {
    emit playbackChanged();
  }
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
  if (paused()) {
    emit playbackChanged();
  }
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

  // Derive world transforms densely by index without per-entity string maps (R3-20).
  const std::size_t entityCount2d = activeScene->entities.size();
  std::unordered_map<std::string_view, std::size_t> byId;
  byId.reserve(entityCount2d);
  for (std::size_t i = 0; i < entityCount2d; ++i) {
    byId.emplace(activeScene->entities[i].id, i);
  }
  std::vector<schema::NativeGame2dTransform> worldT(entityCount2d);
  std::vector<std::uint8_t> resolvedMask(entityCount2d, 0);
  std::vector<std::size_t> chain;
  chain.reserve(8);
  for (std::size_t i = 0; i < entityCount2d; ++i) {
    if (resolvedMask[i]) {
      continue;
    }
    chain.clear();
    std::size_t cur = i;
    while (!resolvedMask[cur] && chain.size() <= entityCount2d) {
      chain.push_back(cur);
      const auto &ent = activeScene->entities[cur];
      if (!ent.parentId.has_value() || ent.parentId->empty()) {
        break;
      }
      const auto pit = byId.find(*ent.parentId);
      if (pit == byId.end()) {
        break;
      }
      cur = pit->second;
    }
    while (!chain.empty()) {
      const std::size_t idx = chain.back();
      chain.pop_back();
      const auto &ent = activeScene->entities[idx];
      auto local = ent.transform;
      if (ent.parentId.has_value() && !ent.parentId->empty()) {
        if (const auto pit = byId.find(*ent.parentId);
            pit != byId.end() && resolvedMask[pit->second]) {
          const auto &p = worldT[pit->second];
          const double ca = std::cos(p.rotation);
          const double sa = std::sin(p.rotation);
          const double lx = local.x * p.scaleX;
          const double ly = local.y * p.scaleY;
          local.x = p.x + ca * lx - sa * ly;
          local.y = p.y + sa * lx + ca * ly;
          local.rotation = p.rotation + local.rotation;
          local.scaleX = p.scaleX * local.scaleX;
          local.scaleY = p.scaleY * local.scaleY;
        }
      }
      worldT[idx] = local;
      resolvedMask[idx] = 1;
    }
  }

  QString bestId;
  std::int64_t bestLayer = std::numeric_limits<std::int64_t>::min();
  std::size_t bestOrder = 0;

  for (std::size_t i = 0; i < entityCount2d; ++i) {
    const auto &entity = activeScene->entities[i];
    if (!resolvedMask[i]) {
      continue;
    }
    const auto &t = worldT[i];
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

void EditorController::cancelPendingPicks() {
  if (pendingPicks_.empty()) {
    return;
  }
  auto pending = std::move(pendingPicks_);
  pendingPicks_.clear();
  for (const auto &p : pending) {
    emit pickCompleted(p.requestId, {});
  }
}

void EditorController::pickViewport(double x, double y, bool additive) {
  (void)pickViewportAsync(x, y, additive);
}

quint64 EditorController::pickViewportAsync(double x, double y, bool additive) {
  if (!document_ || !std::isfinite(x) || !std::isfinite(y)) {
    return 0;
  }
  if (is2D()) {
    pickViewport2D(x, y, additive);
    return 0;
  }
  if (!viewport_) {
    return 0;
  }
  constexpr std::size_t kMaxPendingPickMeta = 32;
  const quint64 reqId = ++pickRequestSeq_;
  while (pendingPicks_.size() >= kMaxPendingPickMeta) {
    const PendingPick evicted = pendingPicks_.front();
    pendingPicks_.pop_front();
    emit pickCompleted(evicted.requestId, {});
  }
  pendingPicks_.push_back(PendingPick{
      .requestId = reqId,
      .sceneId = QString::fromStdString(resolveActiveSceneId(document_->typed())),
      .revision = revision(),
      .additive = additive,
  });
  viewport_->requestPickTagged(static_cast<float>(x), static_cast<float>(y), reqId);
  return reqId;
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
    emit pickCompleted(requestId, {});
    return;
  }
  const QString currentScene = QString::fromStdString(resolveActiveSceneId(document_->typed()));
  if (currentScene != pending.sceneId || revision() != pending.revision) {
    emit pickCompleted(requestId, {});
    return;
  }
  if (entityId.isEmpty()) {
    if (!pending.additive) {
      clearSelection();
    }
    emit pickCompleted(requestId, {});
    return;
  }
  if (pending.additive) {
    selectAdditive(entityId);
  } else {
    select(entityId);
  }
  emit pickCompleted(requestId, entityId);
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

QString EditorController::documentJson() const {
  if (!document_) {
    return {};
  }
  try {
    return QString::fromStdString(document().dump());
  } catch (...) {
    return {};
  }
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
      prepared = std::make_unique<Session>(candidate.typed(),
                                           static_cast<std::uint32_t>(std::max(1, documentSeed_)));
      prepared->recordTimings(true);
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
    ++editGeneration_;
    if (effect != QStringLiteral("presentation")) {
      ++renderContentGeneration_;
    }
    editEffect_ = effect;
    diagnostic_.clear();
    const bool selectionChangedNow = repairSelectionAndScene();
    syncCollisionMatrixFromDocument(false);
    syncModels();
    draft();
    if (effect != QStringLiteral("presentation") || !lastPublishedViewportState_.valid) {
      publish();
    } else {
      emit changed();
    }
    emit documentChanged();
    emit activeSceneChanged();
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
      prepared = std::make_unique<Session>(candidate.typed(),
                                           static_cast<std::uint32_t>(std::max(1, documentSeed_)));
      prepared->recordTimings(true);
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
    ++editGeneration_;
    if (effect != QStringLiteral("presentation")) {
      ++renderContentGeneration_;
    }
    editEffect_ = effect;
    diagnostic_.clear();
    const bool selectionChangedNow = repairSelectionAndScene();
    syncCollisionMatrixFromDocument(false);
    syncModels();
    draft();
    if (effect != QStringLiteral("presentation") || !lastPublishedViewportState_.valid) {
      publish();
    } else {
      emit changed();
    }
    emit documentChanged();
    emit activeSceneChanged();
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

bool EditorController::editScript(const QString &id, const QString &sourceText,
                                  const QString &language) {
  try {
    const auto &doc = typedDocument();
    const std::string targetId = id.toStdString();
    std::optional<schema::NativeGameScriptLanguage> requestedLang;
    if (!language.trimmed().isEmpty()) {
      const std::string langRaw = language.trimmed().toStdString();
      requestedLang = schema::fromJsonString_NativeGameScriptLanguage(langRaw);
      if (!requestedLang.has_value()) {
        throw Error("validation_error", "Unsupported script language: " + langRaw);
      }
    }
    schema::NativeGameScript script;
    script.id = targetId;
    script.language = requestedLang.value_or(schema::NativeGameScriptLanguage::Luau);
    script.source = sourceText.toStdString();
    script.stateVersion = 1;
    script.omittedFields_.reset();
    for (const auto &existing : scriptsOf(doc)) {
      if (existing.id == targetId) {
        script = existing;
        script.source = sourceText.toStdString();
        script.omittedFields_.reset(schema::NativeGameScript::kOmitted_source);
        if (requestedLang.has_value()) {
          script.language = *requestedLang;
          script.omittedFields_.reset(schema::NativeGameScript::kOmitted_language);
        }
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
      prepared = std::make_unique<Session>(candidate.typed(),
                                           static_cast<std::uint32_t>(std::max(1, documentSeed_)));
      prepared->recordTimings(true);
    }
    *document_ = std::move(candidate);
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    if (undoDepth_ > 0) {
      --undoDepth_;
    }
    redoDepth_ = std::min<std::size_t>(redoDepth_ + 1, 64);
    dirty_ = true;
    ++editGeneration_;
    ++renderContentGeneration_;
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    diagnostic_.clear();
    const bool selectionChangedNow = repairSelectionAndScene();
    syncCollisionMatrixFromDocument(false);
    syncModels();
    draft();
    publish();
    emit documentChanged();
    emit activeSceneChanged();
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
      prepared = std::make_unique<Session>(candidate.typed(),
                                           static_cast<std::uint32_t>(std::max(1, documentSeed_)));
      prepared->recordTimings(true);
    }
    *document_ = std::move(candidate);
    if (prepared) {
      session_ = std::move(prepared);
      jsonSaves_ = JsonSaveHost{};
    }
    if (redoDepth_ > 0) {
      --redoDepth_;
    }
    undoDepth_ = std::min<std::size_t>(undoDepth_ + 1, 64);
    dirty_ = true;
    ++editGeneration_;
    ++renderContentGeneration_;
    if (!externalEdit_) {
      localRevision_ = revision();
    }
    diagnostic_.clear();
    const bool selectionChangedNow = repairSelectionAndScene();
    syncCollisionMatrixFromDocument(false);
    syncModels();
    draft();
    publish();
    emit documentChanged();
    emit activeSceneChanged();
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
  double values[] = {x, y, z};
  if (activeDragAxis_ == 1) {
    values[1] = 0.0;
    values[2] = 0.0;
  } else if (activeDragAxis_ == 2) {
    values[0] = 0.0;
    values[2] = 0.0;
  } else if (activeDragAxis_ == 3) {
    values[0] = 0.0;
    values[1] = 0.0;
  }
  for (auto &v : values) {
    if (snap > 0) {
      v = std::round(v / snap) * snap;
    }
  }
  // Mutate only the preview transform and skip publishing identical snapped transforms (R3-2).
  bool transformChanged = false;
  if (auto *e2d = std::get_if<schema::NativeGame2dEntity>(&d.preview)) {
    const auto &original = std::get<schema::NativeGame2dEntity>(d.entity).transform;
    schema::NativeGame2dTransform nextT = original;
    if (d.mode == "rotate") {
      nextT.rotation = original.rotation + values[0];
    } else if (d.mode == "scale") {
      nextT.scaleX = original.scaleX + values[0];
      nextT.scaleY = original.scaleY + values[1];
    } else {
      nextT.x = original.x + values[0];
      nextT.y = original.y + values[1];
    }
    nextT.omittedFields_.reset();
    if (e2d->transform.x != nextT.x || e2d->transform.y != nextT.y ||
        e2d->transform.rotation != nextT.rotation || e2d->transform.scaleX != nextT.scaleX ||
        e2d->transform.scaleY != nextT.scaleY || e2d->transform.omittedFields_ != nextT.omittedFields_) {
      e2d->transform = nextT;
      e2d->omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_transform);
      transformChanged = true;
    }
  } else if (auto *e3d = std::get_if<schema::NativeGameEntity>(&d.preview)) {
    const auto &original = std::get<schema::NativeGameEntity>(d.entity).transform;
    schema::NativeGameTransform nextT = original;
    if (d.mode == "rotate") {
      const auto &r = original.rotation;
      const auto q =
          QQuaternion::fromEulerAngles(float(values[0]), float(values[1]), float(values[2])) *
          QQuaternion(float(r[3]), float(r[0]), float(r[1]), float(r[2]));
      nextT.rotation = {q.x(), q.y(), q.z(), q.scalar()};
    } else if (d.mode == "scale") {
      for (int i = 0; i < 3; ++i) {
        nextT.scale[i] = original.scale[i] + values[i];
      }
    } else {
      for (int i = 0; i < 3; ++i) {
        nextT.position[i] = original.position[i] + values[i];
      }
    }
    nextT.omittedFields_.reset();
    if (e3d->transform.position != nextT.position || e3d->transform.rotation != nextT.rotation ||
        e3d->transform.scale != nextT.scale || e3d->transform.omittedFields_ != nextT.omittedFields_) {
      e3d->transform = nextT;
      e3d->omittedFields_.reset(schema::NativeGameEntity::kOmitted_transform);
      transformChanged = true;
    }
  }
  if (!transformChanged) {
    ++previewDragSkipCount_;
    return;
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
    clearPlayInputs();
    playInput_.lookEnabled = GameViewport::acceptsCameraLookTyped(typedDocument());
    playInput_.paused = false;
    session_ = std::make_unique<Session>(typedDocument(),
                                         static_cast<std::uint32_t>(std::max(1, documentSeed_)));
    session_->recordTimings(true);
    jsonSaves_ = JsonSaveHost{};
    ++playbackGeneration_;
    playbackError_.clear();
    sessionIrrecoverable_ = false;
    lastLoggedPlaybackError_.clear();
    lastProfilerSampleTime_.reset();
    {
      std::scoped_lock lock(telemetryMutex_);
      latestTimings_ = TickTimings{};
      pendingRuntimeLogs_.clear();
      workerPlaybackFailure_ = PlaybackFailureState{};
    }
    diagnostic_ = "Play saves use temporary memory and are cleared when play restarts.";
    setGameCommandContexts(commandRegistry_, is2D(), true);
    publish();
    resume();
    syncViewportOverlay();
    animationGraphModel_.syncLiveFrame(mailbox_ ? mailbox_->latestTyped().get() : nullptr,
                                       playing());
    emit playbackChanged();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

void EditorController::stop() {
  halt();
  ++playbackGeneration_;
  session_.reset();
  playbackError_.clear();
  sessionIrrecoverable_ = false;
  lastProfilerSampleTime_.reset();
  clearPlayInputs();
  if (viewport_) {
    viewport_->setInputEnabled(false);
  }
  setGameCommandContexts(commandRegistry_, is2D(), false);
  publish();
  syncViewportOverlay();
  animationGraphModel_.syncLiveFrame(mailbox_ ? mailbox_->latestTyped().get() : nullptr, playing());
  emit playbackChanged();
}

bool EditorController::step() {
  halt();
  if (viewport_) {
    viewport_->setInputEnabled(false);
  }
  try {
    if (!session_) {
      throw Error("unavailable", "Start play first");
    }
    if (!playbackError_.empty()) {
      throw Error("script_error", playbackError_);
    }
    session_->recordTimings(true);
    playInput_.lookEnabled = GameViewport::acceptsCameraLookTyped(typedDocument());
    auto consumed = player::consumeInputTyped(playInput_);
    const auto look = consumed.look;
    auto tickInput = movementInputTyped(consumed.actions, is2D());
    if (look.has_value()) {
      tickInput.look = look;
    }
    auto frame = jsonSaves_.stepTyped(*session_, tickInput);
    {
      std::scoped_lock lock(telemetryMutex_);
      latestTimings_ = session_->timingsTyped();
    }
    captureRuntimeFrameLogs(frame);
    drainRuntimeLogsToConsole();
    // Reuse the already-built committed step frame instead of calling session_->frameTyped() again (R3-4).
    publish(std::move(frame));
    syncViewportOverlay();
    const auto latest = mailbox_ ? mailbox_->latestTyped() : nullptr;
    animationGraphModel_.syncLiveFrame(latest.get(), playing());
    recordProfilerTick(latest);
    emit playbackChanged();
    return true;
  } catch (const std::exception &e) {
    timer_.stop();
    appendConsoleEntry(consoleLogModel_, QStringLiteral("error"), QStringLiteral("runtime"),
                                 QString::fromUtf8(e.what()), activeSceneId_, {}, {},
                                 static_cast<qint64>(currentTick()));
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
  clearPlayInputs();
  if (viewport_) {
    viewport_->setInputEnabled(false);
  }
  setGameCommandContexts(commandRegistry_, is2D(), playing());
  publish();
  syncViewportOverlay();
  animationGraphModel_.syncLiveFrame(mailbox_ ? mailbox_->latestTyped().get() : nullptr, playing());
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
  // Sync viewport presentation BEFORE starting the worker so the simulation
  // worker remains the exclusive mailbox writer while advancing (R3-3).
  if (!lastPublishedViewportState_.valid) {
    publish();
  }
  resume();
  setGameCommandContexts(commandRegistry_, is2D(), playing());
  syncViewportOverlay();
  animationGraphModel_.syncLiveFrame(mailbox_ ? mailbox_->latestTyped().get() : nullptr, playing());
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
      // Restart worker directly without GUI mailbox republication (R3-3).
      resume();
    } else if (!lastPublishedViewportState_.valid) {
      publish();
    }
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
      session_ = std::make_unique<Session>(typedDocument(),
                                           static_cast<std::uint32_t>(std::max(1, documentSeed_)));
      session_->recordTimings(true);
    }
    session_->restoreTyped(*savedPlaySnapshot_);
    ++playbackGeneration_;
    playbackError_.clear();
    sessionIrrecoverable_ = false;
    lastLoggedPlaybackError_.clear();
    setGameCommandContexts(commandRegistry_, is2D(), playing());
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
      const std::string activeSid = resolveActiveSceneId(document_->typed());
      for (const auto &scene : doc2d->scenes) {
        if (scene.id != activeSid) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (entity.camera2d.has_value()) {
            cam.x = entity.transform.x;
            cam.y = entity.transform.y;
            if (entity.camera2d->width > 0.0) {
              cam.width = entity.camera2d->width;
            }
            if (entity.camera2d->height > 0.0) {
              cam.height = entity.camera2d->height;
            }
            if (entity.camera2d->zoom > 0.0) {
              cam.zoom = entity.camera2d->zoom;
            }
            break;
          }
        }
        break;
      }
      cam.omittedFields_.reset();
      camera_ = cam;
    }
    auto &cam = std::get<schema::NativeFrame2DCamera>(*camera_);
    cam.x += x;
    cam.y += y;
    cam.zoom = std::clamp(cam.zoom * std::exp(z), 0.01, 100.0);
    publish();
    emit cameraChanged();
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
  emit cameraChanged();
}

void EditorController::panViewport(double pixelDx, double pixelDy, double viewportWidth,
                                   double viewportHeight) {
  if (!document_ || !std::isfinite(pixelDx) || !std::isfinite(pixelDy) ||
      !std::isfinite(viewportWidth) || !std::isfinite(viewportHeight)) {
    return;
  }
  const double safeW = std::max(1.0, viewportWidth);
  const double safeH = std::max(1.0, viewportHeight);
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
      const std::string activeSid = resolveActiveSceneId(document_->typed());
      for (const auto &scene : doc2d->scenes) {
        if (scene.id != activeSid) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (entity.camera2d.has_value()) {
            cam.x = entity.transform.x;
            cam.y = entity.transform.y;
            if (entity.camera2d->width > 0.0) {
              cam.width = entity.camera2d->width;
            }
            if (entity.camera2d->height > 0.0) {
              cam.height = entity.camera2d->height;
            }
            if (entity.camera2d->zoom > 0.0) {
              cam.zoom = entity.camera2d->zoom;
            }
            break;
          }
        }
        break;
      }
      cam.omittedFields_.reset();
      camera_ = cam;
    }
    auto &cam = std::get<schema::NativeFrame2DCamera>(*camera_);
    const double zoom = std::max(0.01, cam.zoom);
    const double viewW = cam.width / zoom;
    const double viewH = cam.height / zoom;
    const double aspect = safeW / safeH;
    const double worldW = std::max(viewW, viewH * aspect);
    const double worldH = std::max(viewH, viewW / aspect);
    cam.x -= pixelDx * (worldW / safeW);
    cam.y += pixelDy * (worldH / safeH);
    publish();
    emit cameraChanged();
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
  const QVector3D pos(float(cam.position[0]), float(cam.position[1]), float(cam.position[2]));
  const QVector3D target(float(cam.target[0]), float(cam.target[1]), float(cam.target[2]));
  QVector3D forward = target - pos;
  const double dist = std::max(1.0, double(forward.length()));
  forward = forward.lengthSquared() > 1e-6F ? forward.normalized() : QVector3D(0.0F, 0.0F, -1.0F);
  const auto upArr = cam.up.value_or(std::array<double, 3>{0.0, 1.0, 0.0});
  QVector3D up{static_cast<float>(upArr[0]), static_cast<float>(upArr[1]),
               static_cast<float>(upArr[2])};
  if (up.lengthSquared() <= 1e-6F) {
    up = QVector3D(0.0F, 1.0F, 0.0F);
  }
  QVector3D right = QVector3D::crossProduct(forward, up);
  if (right.lengthSquared() <= 1e-6F) {
    right = QVector3D(1.0F, 0.0F, 0.0F);
  } else {
    right.normalize();
  }
  const QVector3D trueUp = QVector3D::crossProduct(right, forward).normalized();
  const double worldPerPixel =
      (2.0 * dist * std::tan(cam.fov * 0.5 * 3.141592653589793 / 180.0)) / safeH;
  const QVector3D delta =
      right * float(-pixelDx * worldPerPixel) + trueUp * float(pixelDy * worldPerPixel);
  cam.position = {cam.position[0] + delta.x(), cam.position[1] + delta.y(),
                  cam.position[2] + delta.z()};
  cam.target = {cam.target[0] + delta.x(), cam.target[1] + delta.y(), cam.target[2] + delta.z()};
  publish();
  emit cameraChanged();
}

void EditorController::zoomViewport(double zoomDelta) {
  if (!document_ || !std::isfinite(zoomDelta) || zoomDelta == 0.0) {
    return;
  }
  if (std::holds_alternative<schema::NativeGame2dDocument>(document_->typed())) {
    navigateCamera(0.0, 0.0, zoomDelta);
    return;
  }
  const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed());
  if (!doc3d) {
    return;
  }
  if (!camera_.has_value() || !std::holds_alternative<schema::NativeGameFixedCamera>(*camera_)) {
    navigateCamera(0.0, 0.0, 0.0);
  }
  if (!camera_.has_value() || !std::holds_alternative<schema::NativeGameFixedCamera>(*camera_)) {
    return;
  }
  auto &cam = std::get<schema::NativeGameFixedCamera>(*camera_);
  const QVector3D pos(float(cam.position[0]), float(cam.position[1]), float(cam.position[2]));
  const QVector3D target(float(cam.target[0]), float(cam.target[1]), float(cam.target[2]));
  QVector3D offset = pos - target;
  const double dist = std::max(0.1, double(offset.length()));
  const QVector3D dir = offset.lengthSquared() > 1e-6F ? offset.normalized()
                                                       : QVector3D(0.0F, 0.4F, 0.9F).normalized();
  const double nextDist = std::clamp(dist * std::exp(-zoomDelta), 0.5, 500.0);
  const QVector3D nextPos = target + dir * float(nextDist);
  cam.position = {double(nextPos.x()), double(nextPos.y()), double(nextPos.z())};
  publish();
  emit cameraChanged();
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
    emit cameraChanged();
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
  emit cameraChanged();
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
  emit cameraChanged();
}

void EditorController::setAction(const QString &action, bool active) {
  player::setPhysicalActions(playInput_, {action.toStdString()}, active);
}

void EditorController::clearPlayInputs() { player::clearInput(playInput_); }

bool EditorController::externalPlayerAvailable() const {
  return !resolveExternalPlayerExecutable().isEmpty();
}

QString EditorController::resolveExternalPlayerExecutable() const {
  const QStringList candidates = externalPlayerCandidates(QCoreApplication::applicationDirPath());
  for (const auto &candidate : candidates) {
    const QFileInfo info(candidate);
    if (info.exists() && info.isFile() && info.isExecutable()) {
      const QString canonical = info.canonicalFilePath();
      return canonical.isEmpty() ? info.absoluteFilePath() : canonical;
    }
  }
  return {};
}

QString EditorController::prepareExternalPlayerDocument() {
  if (!document_) {
    throw Error("unavailable", "Open a game first");
  }
  // The child resolves asset paths against the document's directory: the
  // pinned generation's directory in host mode. It may not exist yet when no
  // asset was staged.
  auto written = writeExternalPlayerDocument(stage_->pinnedRoot(), QByteArray::fromStdString(document().dump(2)));
  if (!written) {
    throw Error("file_error", written.error().message);
  }
  return written.value();
}

void EditorController::cleanupExternalPlayers() {
  auto runs = std::move(externalPlayers_);
  externalPlayers_.clear();
  for (auto &run : runs) {
    if (run.process) {
      run.process->disconnect(this);
      if (run.process->state() != QProcess::NotRunning) {
        run.process->terminate();
        if (!run.process->waitForFinished(1000)) {
          run.process->kill();
          run.process->waitForFinished(1000);
        }
      }
      run.process->deleteLater();
    }
    if (!run.tempDocumentPath.isEmpty()) {
      removeFile(run.tempDocumentPath);
    }
  }
}

QProcessEnvironment EditorController::externalPlayerEnvironment(const QProcessEnvironment &parent) {
  // The names of nodetool::app's defaultKnownSecretNames, the server token,
  // and the key of the local secret store.
  static const QStringList kSecretNames = {
      QStringLiteral("NODETOOL_TOKEN"),      QStringLiteral("SECRETS_MASTER_KEY"),
      QStringLiteral("OPENAI_API_KEY"),      QStringLiteral("ANTHROPIC_API_KEY"),
      QStringLiteral("GEMINI_API_KEY"),      QStringLiteral("FAL_KEY"),
      QStringLiteral("REPLICATE_API_TOKEN"), QStringLiteral("ELEVENLABS_API_KEY"),
      QStringLiteral("HF_TOKEN"),            QStringLiteral("OPENROUTER_API_KEY"),
      QStringLiteral("GROQ_API_KEY"),        QStringLiteral("DEEPSEEK_API_KEY"),
      QStringLiteral("MISTRAL_API_KEY"),     QStringLiteral("XAI_API_KEY"),
      QStringLiteral("KIE_API_KEY"),         QStringLiteral("HIGGSFIELD_API_KEY_ID"),
      QStringLiteral("HIGGSFIELD_API_KEY_SECRET"), QStringLiteral("RUNPOD_API_KEY"),
      QStringLiteral("CLAUDE_CODE_OAUTH_TOKEN"),
  };
  static const QStringList kSecretSuffixes = {
      QStringLiteral("_API_KEY"), QStringLiteral("_API_TOKEN"), QStringLiteral("_SECRET"),
      QStringLiteral("_KEY_ID"),  QStringLiteral("_KEY_SECRET"),
  };
  QProcessEnvironment child = parent;
  for (const auto &name : parent.keys()) {
    const QString upper = name.toUpper();
    const bool secret = kSecretNames.contains(upper) ||
                        std::any_of(kSecretSuffixes.begin(), kSecretSuffixes.end(),
                                    [&upper](const QString &suffix) { return upper.endsWith(suffix); });
    if (secret) {
      child.remove(name);
    }
  }
  return child;
}

bool EditorController::launchExternalPlayer() {
  try {
    if (!document_) {
      throw Error("unavailable", "Open a game first");
    }
    const QString executable = resolveExternalPlayerExecutable();
    if (executable.isEmpty()) {
      throw Error("unavailable", "External game-player executable not found");
    }
    if (playing() && !paused()) {
      pause();
    }
    const QString tempDocPath = prepareExternalPlayerDocument();
    auto *process = new QProcess(this);
    process->setProgram(executable);
    process->setArguments({tempDocPath});
    process->setProcessEnvironment(externalPlayerEnvironment(QProcessEnvironment::systemEnvironment()));

    auto cleanupRun = [this, procPtr = QPointer<QProcess>(process), tempDocPath]() {
      removeFile(tempDocPath);
      std::erase_if(externalPlayers_,
                    [procPtr](const ExternalPlayerRun &run) { return run.process == procPtr; });
      if (procPtr) {
        procPtr->disconnect(this);
        procPtr->deleteLater();
      }
    };

    connect(process, &QProcess::finished, this,
            [this, process, cleanupRun](int exitCode, QProcess::ExitStatus exitStatus) {
              if (exitStatus != QProcess::NormalExit || exitCode != 0) {
                const QString errOutput =
                    QString::fromUtf8(process->readAllStandardError()).trimmed();
                const QString msg =
                    errOutput.isEmpty()
                        ? QStringLiteral("External player exited with code %1").arg(exitCode)
                        : QStringLiteral("External player exited (%1): %2")
                              .arg(exitCode)
                              .arg(errOutput.left(240));
                appendConsoleEntry(consoleLogModel_, QStringLiteral("warning"), QStringLiteral("runtime"),
                                             msg, activeSceneId_, {}, {},
                                             static_cast<qint64>(currentTick()));
              }
              cleanupRun();
            });
    connect(process, &QProcess::errorOccurred, this,
            [this, process, cleanupRun](QProcess::ProcessError) {
              if (process->state() == QProcess::NotRunning) {
                const QString msg =
                    QStringLiteral("External player failed: %1").arg(process->errorString());
                diagnostic_ = msg;
                appendConsoleEntry(consoleLogModel_, QStringLiteral("error"), QStringLiteral("runtime"),
                                             msg, activeSceneId_, {}, {},
                                             static_cast<qint64>(currentTick()));
                emit diagnosticChanged();
                cleanupRun();
              }
            });

    externalPlayers_.push_back(ExternalPlayerRun{
        .process = process,
        .tempDocumentPath = tempDocPath,
        .assetPin = stage_->pin(),
    });

    process->start();
    if (!process->waitForStarted(2000)) {
      const QString err = process->errorString();
      cleanupRun();
      throw Error("runtime", ("Failed to launch external player: " + err.toStdString()));
    }
    appendConsoleEntry(consoleLogModel_, 
        QStringLiteral("info"), QStringLiteral("runtime"),
        QStringLiteral("Launched external player (%1)").arg(QFileInfo(executable).fileName()),
        activeSceneId_, {}, {}, static_cast<qint64>(currentTick()));
    return true;
  } catch (const std::exception &e) {
    appendConsoleEntry(consoleLogModel_, QStringLiteral("error"), QStringLiteral("runtime"),
                                 QString::fromUtf8(e.what()), activeSceneId_, {}, {},
                                 static_cast<qint64>(currentTick()));
    return fail(e);
  }
}

void EditorController::syncMultiplayerState() {
  if (!multiplayerHost_) {
    return;
  }
  const MultiplayerDiagnostics &diag = multiplayerHost_->diagnostics();
  multiplayerPlayerModel_.sync(diag.players);

  const bool nextRunning = multiplayerHost_->isRunning();
  const int nextPlayerCount = diag.requestedPlayers;
  const int nextConnectedPlayers = diag.connectedPlayers;
  const int nextPort = static_cast<int>(diag.loopbackPort);
  const qulonglong nextTick = static_cast<qulonglong>(diag.authoritativeTick);
  const double nextAvgRtt = diag.avgRttMs;
  const double nextDownstream = diag.totalDownstreamKibPerSec;
  const double nextCorrection = diag.lastCorrectionMeters;
  const double nextMaxCorrection = diag.maxCorrectionMeters;
  const QString &nextError = diag.lastError;
  const QString nextImpairment = multiplayerHost_->impairmentProfileName();

  if (mpState_.running != nextRunning) {
    mpState_.running = nextRunning;
    emit multiplayerRunningChanged();
  }
  if (mpState_.playerCount != nextPlayerCount) {
    mpState_.playerCount = nextPlayerCount;
    emit multiplayerPlayerCountChanged();
  }
  if (mpState_.connectedPlayers != nextConnectedPlayers) {
    mpState_.connectedPlayers = nextConnectedPlayers;
    emit multiplayerConnectedPlayersChanged();
  }
  if (mpState_.port != nextPort) {
    mpState_.port = nextPort;
    emit multiplayerPortChanged();
  }
  if (mpState_.authoritativeTick != nextTick) {
    mpState_.authoritativeTick = nextTick;
    emit multiplayerAuthoritativeTickChanged();
  }
  if (mpState_.avgRttMs != nextAvgRtt) {
    mpState_.avgRttMs = nextAvgRtt;
    emit multiplayerAvgRttMsChanged();
  }
  if (mpState_.downstreamKibPerSec != nextDownstream) {
    mpState_.downstreamKibPerSec = nextDownstream;
    emit multiplayerDownstreamKibPerSecChanged();
  }
  if (mpState_.correctionMeters != nextCorrection) {
    mpState_.correctionMeters = nextCorrection;
    emit multiplayerCorrectionMetersChanged();
  }
  if (mpState_.maxCorrectionMeters != nextMaxCorrection) {
    mpState_.maxCorrectionMeters = nextMaxCorrection;
    emit multiplayerMaxCorrectionMetersChanged();
  }
  if (mpState_.error != nextError) {
    mpState_.error = nextError;
    emit multiplayerErrorChanged();
  }
  if (mpState_.impairmentProfile != nextImpairment) {
    mpState_.impairmentProfile = nextImpairment;
    emit multiplayerImpairmentProfileChanged();
  }
}

bool EditorController::multiplayerRunning() const { return mpState_.running; }

int EditorController::multiplayerPlayerCount() const { return mpState_.playerCount; }

int EditorController::multiplayerConnectedPlayers() const { return mpState_.connectedPlayers; }

int EditorController::multiplayerPort() const { return mpState_.port; }

qulonglong EditorController::multiplayerAuthoritativeTick() const {
  return mpState_.authoritativeTick;
}

double EditorController::multiplayerAvgRttMs() const { return mpState_.avgRttMs; }

double EditorController::multiplayerDownstreamKibPerSec() const {
  return mpState_.downstreamKibPerSec;
}

double EditorController::multiplayerCorrectionMeters() const { return mpState_.correctionMeters; }

double EditorController::multiplayerMaxCorrectionMeters() const {
  return mpState_.maxCorrectionMeters;
}

QString EditorController::multiplayerError() const { return mpState_.error; }

QString EditorController::multiplayerImpairmentProfile() const {
  return mpState_.impairmentProfile;
}

void EditorController::setMultiplayerImpairmentProfile(const QString &profile) {
  if (multiplayerHost_) {
    multiplayerHost_->setImpairmentProfileName(profile);
  }
}

QStringList EditorController::multiplayerImpairmentProfiles() const {
  return EditorMultiplayerHost::availableProfileNames();
}

bool EditorController::launchLocalMultiplayer(int playerCount) {
  try {
    if (!document_) {
      throw Error("unavailable", "Open a game first");
    }
    if (playerCount != 2 && playerCount != 4) {
      throw Error("validation_error", "Local multiplayer supports 2 or 4 players");
    }
    if (playing() && !paused()) {
      pause();
    }
    MultiplayerLaunchConfig config;
    config.documentBytes = QByteArray::fromStdString(document().dump(2));
    if (stage_) {
      config.assetRootDirectory = stage_->pinnedRoot();
      config.assetPin = stage_->pin();
    }
    config.playerCount = playerCount;
    config.impairment =
        multiplayerHost_ ? multiplayerHost_->impairmentProfile() : ImpairmentProfile::None;
    config.serverExecutable = multiplayerServerExecutable_;
    config.childEnvironment = externalPlayerEnvironment(QProcessEnvironment::systemEnvironment());
    config.seed = static_cast<std::uint32_t>(std::max(0, documentSeed_));

    if (!multiplayerHost_->launch(config)) {
      return false;
    }
    return true;
  } catch (const std::exception &e) {
    if (multiplayerHost_) {
      multiplayerHost_->stop();
    }
    appendConsoleEntry(consoleLogModel_, QStringLiteral("error"), QStringLiteral("runtime"),
                       QString::fromUtf8(e.what()), activeSceneId_, {}, {},
                       static_cast<qint64>(currentTick()));
    return fail(e);
  }
}

void EditorController::stopLocalMultiplayer() {
  if (!multiplayerHost_) {
    return;
  }
  const bool wasActive = multiplayerHost_->hasActiveResources();
  multiplayerHost_->stop();
  syncMultiplayerState();
  if (wasActive) {
    appendConsoleEntry(consoleLogModel_, QStringLiteral("info"), QStringLiteral("runtime"),
                       QStringLiteral("Stopped local multiplayer session"), activeSceneId_, {}, {},
                       static_cast<qint64>(currentTick()));
  }
}

bool EditorController::multiplayerEnabled() const {
  if (!document_) {
    return false;
  }
  return std::visit(
      [](const auto &d) -> bool {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return false;
        } else {
          return d.multiplayer.has_value() && d.multiplayer->enabled;
        }
      },
      document_->typed());
}

int EditorController::multiplayerMaxPlayers() const {
  if (!document_) {
    return 4;
  }
  return std::visit(
      [](const auto &d) -> int {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return 4;
        } else {
          return d.multiplayer.has_value() ? static_cast<int>(d.multiplayer->maxPlayers) : 4;
        }
      },
      document_->typed());
}

int EditorController::multiplayerSnapshotRate() const {
  if (!document_) {
    return 20;
  }
  return std::visit(
      [](const auto &d) -> int {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return 20;
        } else {
          return d.multiplayer.has_value() ? static_cast<int>(d.multiplayer->snapshotRate) : 20;
        }
      },
      document_->typed());
}

double EditorController::multiplayerReconnectGraceSeconds() const {
  if (!document_) {
    return 30.0;
  }
  return std::visit(
      [](const auto &d) -> double {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return 30.0;
        } else {
          return d.multiplayer.has_value() ? d.multiplayer->reconnectGraceSeconds : 30.0;
        }
      },
      document_->typed());
}

QString EditorController::multiplayerEndpoint() const {
  if (!document_) {
    return {};
  }
  return std::visit(
      [](const auto &d) -> QString {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return {};
        } else {
          return d.multiplayer.has_value() && d.multiplayer->endpoint.has_value()
                     ? QString::fromStdString(*d.multiplayer->endpoint)
                     : QString{};
        }
      },
      document_->typed());
}

bool EditorController::touchControlsEnabled() const {
  if (!document_) {
    return false;
  }
  return std::visit(
      [](const auto &d) -> bool {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return false;
        } else {
          return d.touchControls.has_value() && d.touchControls->enabled.value_or(false);
        }
      },
      document_->typed());
}

QString EditorController::touchControlsLayout() const {
  if (!document_) {
    return QStringLiteral("twin_stick");
  }
  return std::visit(
      [](const auto &d) -> QString {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return QStringLiteral("twin_stick");
        } else {
          if (!d.touchControls.has_value() || !d.touchControls->layout.has_value()) {
            return QStringLiteral("twin_stick");
          }
          const auto text = schema::toJsonString(*d.touchControls->layout);
          return QString::fromUtf8(text.data(), static_cast<qsizetype>(text.size()));
        }
      },
      document_->typed());
}

double EditorController::touchControlsDeadzone() const {
  if (!document_) {
    return 0.15;
  }
  return std::visit(
      [](const auto &d) -> double {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return 0.15;
        } else {
          return d.touchControls.has_value() ? d.touchControls->deadzone.value_or(0.15) : 0.15;
        }
      },
      document_->typed());
}

double EditorController::touchControlsLookSensitivity() const {
  if (!document_) {
    return 1.0;
  }
  return std::visit(
      [](const auto &d) -> double {
        if constexpr (std::is_same_v<std::decay_t<decltype(d)>, schema::OpaqueJson>) {
          return 1.0;
        } else {
          return d.touchControls.has_value() ? d.touchControls->lookSensitivity.value_or(1.0) : 1.0;
        }
      },
      document_->typed());
}

void EditorController::registerShellBridge(QObject *shellRoot, QObject *dockStore) {
  if (shellRoot_ == shellRoot && dockStore_ == dockStore) {
    return;
  }
  shellRoot_ = shellRoot;
  dockStore_ = dockStore;
  emit shellBridgeChanged();
}

void EditorController::setOffscreenGrabber(std::function<QImage()> grabber) {
  offscreenGrabber_ = std::move(grabber);
}

QImage EditorController::grabEditorWindowImage() const {
  if (offscreenGrabber_) {
    return offscreenGrabber_();
  }
  if (viewport_ && viewport_->window()) {
    return viewport_->window()->grabWindow();
  }
  if (auto *item = qobject_cast<QQuickItem *>(shellRoot_.data()); item && item->window()) {
    return item->window()->grabWindow();
  }
  return {};
}

void EditorController::attachViewport(GameViewport *viewport) {
  if (viewport_ && viewport_ != viewport) {
    disconnect(viewport_, &GameViewport::entityPicked, this, nullptr);
    disconnect(viewport_, &GameViewport::entityPickedTagged, this, nullptr);
    viewport_->setInputHandlerTyped({});
    viewport_->setInputEnabled(false);
    cancelPendingPicks();
  } else if (viewport_) {
    disconnect(viewport_, &GameViewport::entityPicked, this, nullptr);
    disconnect(viewport_, &GameViewport::entityPickedTagged, this, nullptr);
    viewport_->setInputHandlerTyped({});
    viewport_->setInputEnabled(false);
  }
  viewport_ = viewport;
  if (!viewport_) {
    cancelPendingPicks();
    return;
  }
  connect(viewport_, &GameViewport::entityPicked, this, &EditorController::select);
  // Connect tagged pick results to handlePickResult so 3D viewport selection and
  // deferred chat pick requests receive completed picks (R3-18).
  connect(viewport_, &GameViewport::entityPickedTagged, this, &EditorController::handlePickResult);
  viewport_->setMailbox(mailbox_);
  viewport_->setModels(models_);
  viewport_->setImages(images_);
  viewport_->setFonts(fonts_);
  viewport_->setInputHandlerTyped([this](const TickInput &value) {
    if (!playing() || paused() || !document_) {
      return;
    }
    const auto &doc = document_->typed();
    const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc);
    const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc);
    const std::vector<schema::NativeGameInputAction> emptyActions;
    const auto &inputActions =
        doc3d ? doc3d->inputActions : (doc2d ? doc2d->inputActions : emptyActions);
    player::applyViewportInput(playInput_, value, inputActions, false);
  });
  viewport_->setInputEnabled(playing() && !paused());
  publish();
  syncViewportOverlay();
}

int EditorController::loadedFontCount() const {
  return fonts_ ? static_cast<int>(fonts_->families.size()) : 0;
}

void EditorController::prepareAssets() {
  if (!document_) {
    return;
  }
  const auto key = computeAssetKey(stage_->root(), document_->typed());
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
  launchAssets();
}

namespace {

// Lane worker only. Decodes the assets of `doc` under `root`. A failure keeps
// what loaded before it and reports the error.
EditorController::AssetResult loadAssets(const schema::NativeGameDocument &doc,
                                         const std::vector<AssetManifestEntry> &manifest,
                                         const QString &root, const std::stop_token &stop) {
  auto models = std::make_shared<RenderModels>();
  auto images = std::make_shared<RenderImages>();
  std::shared_ptr<const RenderFonts> fonts = std::make_shared<RenderFonts>();
  HudFontBytes fontBytes;
  QString error;
  const auto cancelled = [stop] { return stop.stop_requested(); };
  try {
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      if (!doc3d->assets.empty()) {
        PreparedAssets prepared(root.toStdString(), manifest);
        *images = prepareImagesTyped(prepared, doc3d->assets);
        for (const auto &asset : doc3d->assets) {
          if (asset.kind == schema::NativeGameAssetKind::Model) {
            (*models)[asset.id] = prepared.model(asset.id, cancelled);
          }
        }
        // Fonts get their own byte budget, as they did before the stage.
        // QFontDatabase is GUI-thread only, so applyAssets registers them.
        PreparedAssets fontAssets(root.toStdString(), manifest);
        fontBytes = readHudFonts3DTyped(fontAssets, doc3d->assets);
      }
    } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
      if (!doc2d->assets.empty()) {
        PreparedAssets prepared(root.toStdString(), manifest);
        *images = prepareImagesTyped(prepared, doc2d->assets);
      }
    }
  } catch (const std::exception &e) {
    error = QString::fromUtf8(e.what());
  }
  return {std::move(models), std::move(images), std::move(fonts), std::move(error),
          std::move(fontBytes)};
}

} // namespace

void EditorController::launchAssets() {
  if (!document_) {
    return;
  }
  auto manifest = assetManifestOf(document_->typed());
  QPointer<EditorController> self(this);
  stage_->load<AssetResult>(
      manifest,
      [doc = document_->typed(), manifest](const StagedAssets &staged,
                                           std::stop_token stop) -> nodetool::Result<AssetResult> {
        auto loaded = loadAssets(doc, manifest, staged.root, stop);
        if (stop.stop_requested()) {
          return nodetool::Error{nodetool::Errc::Cancelled, "asset load cancelled", {}};
        }
        return loaded;
      },
      [self](nodetool::Result<AssetResult> result) {
        if (!self) {
          return;
        }
        if (!result) {
          self->applyAssets(
              AssetResult{std::make_shared<RenderModels>(), std::make_shared<RenderImages>(),
                          std::make_shared<RenderFonts>(),
                          QString::fromStdString(result.error().message)});
          return;
        }
        self->applyAssets(std::move(result.value()));
      });
}

void EditorController::applyAssets(AssetResult loaded) {
  models_ = std::move(loaded.models);
  images_ = std::move(loaded.images);
  fonts_ = std::move(loaded.fonts);
  if (!loaded.fontBytes.fonts.empty()) {
    try {
      fonts_ = buildHudFonts3D(loaded.fontBytes);
    } catch (const std::exception &e) {
      if (loaded.error.isEmpty()) {
        loaded.error = QString::fromUtf8(e.what());
      }
    }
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
}

void EditorController::ensurePreviewSceneCache(const schema::NativeGameDocument &typedDoc,
                                               const std::string &activeSceneId) const {
  const bool docIs2D = std::holds_alternative<schema::NativeGame2dDocument>(typedDoc);
  if (previewCache_.valid && previewCache_.documentGeneration == documentGeneration_ &&
      previewCache_.editGeneration == editGeneration_ &&
      previewCache_.activeSceneId == activeSceneId && previewCache_.is2D == docIs2D) {
    return;
  }

  PreviewSceneCache next;
  next.documentGeneration = documentGeneration_;
  next.editGeneration = editGeneration_;
  next.activeSceneId = activeSceneId;
  next.is2D = docIs2D;
  next.valid = true;

  auto resolvedPrefabs = resolvePrefabsTyped(typedDoc, activeSceneId);
  ++previewPrefabRebuildCount_;

  if (docIs2D) {
    next.baseEntities2d.reserve(resolvedPrefabs.size());
    next.indexById2d.reserve(resolvedPrefabs.size());
    for (std::size_t idx = 0; idx < resolvedPrefabs.size(); ++idx) {
      auto e2d = std::get<RuntimeEntity2D>(std::move(resolvedPrefabs[idx]));
      const auto &a = e2d.authored;
      if (!next.authoredCam2d.has_value() && a.camera2d.has_value()) {
        schema::NativeFrame2DCamera cam;
        cam.x = a.transform.x;
        cam.y = a.transform.y;
        cam.width = a.camera2d->width > 0.0 ? a.camera2d->width : 16.0;
        cam.height = a.camera2d->height > 0.0 ? a.camera2d->height : 9.0;
        cam.zoom = a.camera2d->zoom > 0.0 ? a.camera2d->zoom : 1.0;
        cam.omittedFields_.reset();
        next.authoredCam2d = cam;
      }
      next.authoredOrder2d.emplace(a.id, static_cast<std::int64_t>(idx));
      next.indexById2d.emplace(a.id, idx);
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
      next.baseEntities2d.push_back(std::move(fe));
    }
    previewCache_ = std::move(next);
    return;
  }

  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDoc);
  next.resolvedEntities3d.reserve(resolvedPrefabs.size());
  for (auto &entry : resolvedPrefabs) {
    auto e3d = std::get<RuntimeEntity3D>(std::move(entry));
    if (e3d.authored.visual.has_value()) {
      if (const auto *vm = std::get_if<schema::NativeGameVisualModel>(&*e3d.authored.visual)) {
        if (vm->cameraRelative.value_or(false)) {
          next.hasCameraRelativeEntities3d = true;
        }
      }
    }
    next.resolvedEntities3d.push_back(std::move(e3d));
  }

  const schema::NativeGameScene *activeScene = nullptr;
  for (const auto &scene : doc3d.scenes) {
    if (scene.id == activeSceneId) {
      activeScene = &scene;
      break;
    }
  }
  next.activeCameraId3d =
      activeScene ? activeScene->activeCameraId.value_or(std::string{}) : std::string{};
  if (activeScene && activeScene->environment.has_value()) {
    next.sceneEnvironment3d = activeScene->environment;
  }
  if (doc3d.presentation.has_value()) {
    next.docPresentation3d = doc3d.presentation;
  }
  next.docHud3d = doc3d.hud;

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

  auto resolved = resolveVisualHierarchy3DTyped(
      next.resolvedEntities3d, fallbackCamera, std::string_view{next.activeCameraId3d});
  ++previewHierarchyRebuildCount_;

  next.baseEntities3d.reserve(resolved.entities.size());
  next.indexById3d.reserve(resolved.entities.size());
  next.hasChildren3d.assign(resolved.entities.size(), false);
  for (std::size_t idx = 0; idx < resolved.entities.size(); ++idx) {
    const auto &a = resolved.entities[idx].authored;
    next.indexById3d.emplace(a.id, idx);
    next.baseEntities3d.push_back(buildFrameEntity3D(a));
  }
  for (const auto &e3d : resolved.entities) {
    if (e3d.authored.parentId.has_value()) {
      if (const auto pit = next.indexById3d.find(*e3d.authored.parentId);
          pit != next.indexById3d.end()) {
        next.hasChildren3d[pit->second] = true;
      }
    }
  }
  next.resolvedEntities3d = std::move(resolved.entities);
  next.baseWorldTransforms3d = std::move(resolved.worldTransforms);
  next.baseResolvedCamera3d = std::move(resolved.camera);
  previewCache_ = std::move(next);
}

schema::NativeFrame
EditorController::buildPreviewFrame(const schema::NativeGameDocument &typedDoc,
                                    const AuthoredEntity *overrideEntity) const {
  const std::string activeSceneId = resolveActiveSceneId(typedDoc);
  ensurePreviewSceneCache(typedDoc, activeSceneId);

  if (previewCache_.is2D) {
    schema::NativeFrame2D frame;
    frame.omittedFields_.set();
    frame.tick = 0;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_tick);
    frame.sceneId = activeSceneId;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_sceneId);
    frame.score = 0.0;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_score);
    frame.health = 100.0;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_health);
    frame.dimension = "2d";
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_dimension);
    frame.entities = previewCache_.baseEntities2d;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_entities);
    // Publish authored ranks already known from prefab expansion (R4-8 / R3-20).
    frame.authoredOrder = previewCache_.authoredOrder2d;
    frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_authoredOrder);
    // kOmitted_worldTransforms remains set so Scene2D derives world poses from
    // authored local parent hierarchies during open, stop, and drag previews.

    std::optional<schema::NativeFrame2DCamera> authoredCam2d = previewCache_.authoredCam2d;
    if (overrideEntity) {
      if (const auto *override2d = std::get_if<schema::NativeGame2dEntity>(overrideEntity)) {
        if (const auto it = previewCache_.indexById2d.find(override2d->id);
            it != previewCache_.indexById2d.end()) {
          auto &fe = frame.entities[it->second];
          fe.transform = override2d->transform;
          fe.omittedFields_ = override2d->omittedFields_;
          if (override2d->camera2d.has_value()) {
            schema::NativeFrame2DCamera cam;
            cam.x = override2d->transform.x;
            cam.y = override2d->transform.y;
            cam.width = override2d->camera2d->width > 0.0 ? override2d->camera2d->width : 16.0;
            cam.height = override2d->camera2d->height > 0.0 ? override2d->camera2d->height : 9.0;
            cam.zoom = override2d->camera2d->zoom > 0.0 ? override2d->camera2d->zoom : 1.0;
            cam.omittedFields_.reset();
            authoredCam2d = cam;
          }
        }
      }
    }
    if (camera_.has_value()) {
      if (const auto *cam2d = std::get_if<schema::NativeFrame2DCamera>(&*camera_)) {
        frame.camera = *cam2d;
        frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_camera);
      }
    } else if (authoredCam2d.has_value()) {
      frame.camera = *authoredCam2d;
      frame.omittedFields_.reset(schema::NativeFrame2D::kOmitted_camera);
    }
    return frame;
  }

  const bool hasEditorCamera =
      camera_.has_value() && std::holds_alternative<schema::NativeGameFixedCamera>(*camera_);
  const schema::NativeGameFixedCamera effectiveCamera =
      hasEditorCamera ? std::get<schema::NativeGameFixedCamera>(*camera_)
                      : previewCache_.baseResolvedCamera3d;

  schema::NativeFrame3D frame;
  frame.omittedFields_.set();
  frame.tick = 0;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_tick);
  frame.sceneId = activeSceneId;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_sceneId);
  frame.score = 0.0;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_score);
  frame.health = 100.0;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_health);
  frame.hud = previewCache_.docHud3d;
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_hud);
  frame.dimension = "3d";
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_dimension);
  if (previewCache_.sceneEnvironment3d.has_value()) {
    frame.environment = previewCache_.sceneEnvironment3d;
  }
  if (previewCache_.docPresentation3d.has_value()) {
    frame.presentation = previewCache_.docPresentation3d;
  }

  const auto *override3d =
      overrideEntity ? std::get_if<schema::NativeGameEntity>(overrideEntity) : nullptr;

  // Fast path: camera-only gesture with no camera-relative entities reuses the
  // cached resolved entities and worldTransforms without re-running hierarchy (R3-2).
  if (!override3d && !previewCache_.hasCameraRelativeEntities3d) {
    frame.entities = previewCache_.baseEntities3d;
    frame.worldTransforms = previewCache_.baseWorldTransforms3d;
    frame.camera = effectiveCamera;
    frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_worldTransforms);
    frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_entities);
    frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_camera);
    return frame;
  }

  // Fast path for single leaf-entity drag: update only the dragged entity's
  // transform and world transform in O(1) without rebuilding the hierarchy (R3-2).
  if (override3d && !previewCache_.hasCameraRelativeEntities3d) {
    const auto it = previewCache_.indexById3d.find(override3d->id);
    if (it != previewCache_.indexById3d.end() && !previewCache_.hasChildren3d[it->second] &&
        override3d->id != previewCache_.activeCameraId3d &&
        !previewCache_.resolvedEntities3d[it->second].visualOverride.has_value()) {
      const std::size_t idx = it->second;
      frame.entities = previewCache_.baseEntities3d;
      frame.worldTransforms = previewCache_.baseWorldTransforms3d;
      frame.entities[idx].transform = override3d->transform;
      frame.entities[idx].omittedFields_ = override3d->omittedFields_;

      schema::NativeGameTransform worldT = override3d->transform;
      worldT.omittedFields_.reset();
      if (override3d->parentId.has_value() && !override3d->parentId->empty()) {
        if (const auto pit = previewCache_.baseWorldTransforms3d.find(*override3d->parentId);
            pit != previewCache_.baseWorldTransforms3d.end()) {
          worldT = composeTransform3DChecked(pit->second, worldT);
        }
      }
      frame.worldTransforms[override3d->id] = worldT;
      frame.camera = effectiveCamera;
      frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_worldTransforms);
      frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_entities);
      frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_camera);
      return frame;
    }
  }

  // Fallback path (entity with children, active camera drag, or camera-relative
  // entities): mutate the single overridden entity temporarily in cached
  // resolvedEntities3d and re-resolve hierarchy with zero prefab expansion (R3-2).
  std::optional<std::size_t> patchedIndex;
  schema::NativeGameTransform savedTransform;
  if (override3d) {
    if (const auto it = previewCache_.indexById3d.find(override3d->id);
        it != previewCache_.indexById3d.end()) {
      patchedIndex = it->second;
      savedTransform = previewCache_.resolvedEntities3d[*patchedIndex].authored.transform;
      previewCache_.resolvedEntities3d[*patchedIndex].authored.transform = override3d->transform;
    }
  }
  struct RestoreTransformGuard {
    std::vector<RuntimeEntity3D> &entities;
    std::optional<std::size_t> index;
    schema::NativeGameTransform saved;
    ~RestoreTransformGuard() {
      if (index.has_value()) {
        entities[*index].authored.transform = saved;
      }
    }
  } restoreGuard{previewCache_.resolvedEntities3d, patchedIndex, savedTransform};

  auto resolved = resolveVisualHierarchy3DTyped(
      previewCache_.resolvedEntities3d, effectiveCamera,
      hasEditorCamera ? std::string_view{} : std::string_view{previewCache_.activeCameraId3d});
  ++previewHierarchyRebuildCount_;

  frame.entities = previewCache_.baseEntities3d;
  if (patchedIndex.has_value()) {
    frame.entities[*patchedIndex].transform = override3d->transform;
    frame.entities[*patchedIndex].omittedFields_ = override3d->omittedFields_;
  }
  frame.worldTransforms = std::move(resolved.worldTransforms);
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_worldTransforms);
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_entities);
  frame.camera = std::move(resolved.camera);
  frame.omittedFields_.reset(schema::NativeFrame3D::kOmitted_camera);
  return frame;
}

void EditorController::publish(std::optional<schema::NativeFrame> prebuiltFrame) {
  prepareAssets();
  if (document_) {
    const PublishedViewportState nextViewportState{
        .documentGeneration = documentGeneration_,
        .renderContentGeneration = renderContentGeneration_,
        .activeSceneId = activeSceneId_,
        .session = session_.get(),
        .viewport = viewport_.data(),
        .valid = true,
    };
    const bool presentationChanged = (nextViewportState != lastPublishedViewportState_);
    lastPublishedViewportState_ = nextViewportState;

    // Rebuild immutable shared document snapshot only when render-relevant document
    // content actually changes (R3-1 / R3-13).
    if (!publishedDocSnapshot_ || publishedDocGen_ != documentGeneration_ ||
        publishedDocRenderContentGen_ != renderContentGeneration_) {
      publishedDocSnapshot_ =
          std::make_shared<const schema::NativeGameDocument>(document_->typed());
      publishedDocGen_ = documentGeneration_;
      publishedDocRenderContentGen_ = renderContentGeneration_;
      ++publishedDocSnapshotBuilds_;
    }

    // While simulation is advancing, the playback worker is the exclusive writer
    // to FrameMailbox: never read-copy-republish the live simulation frame from
    // the GUI thread (R3-3).
    const bool workerOwnsMailbox = bool(session_) && advancing_.load();
    if (!workerOwnsMailbox) {
      schema::NativeFrame frame =
          prebuiltFrame.has_value()
              ? std::move(*prebuiltFrame)
              : (session_ ? session_->frameTyped() : buildPreviewFrame(document_->typed()));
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
        }
      }
      mailbox_->publishTyped(std::move(frame));
    }

    if (viewport_) {
      viewport_->setDocumentTyped(publishedDocSnapshot_, presentationChanged);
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
  static constexpr std::array<std::string_view, 15> kOperations = {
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
      "exportConflictDraft",
      "start",
      "step",
      "stop",
  };
  return kOperations;
}

void EditorController::dispatch(const Json &request, RpcDone done) {
  QPointer<EditorController> self(this);
  auto shared = std::make_shared<RpcDone>(std::move(done));
  std::function<void(bool)> saved = [self, shared](bool ok) {
    if (!self) {
      return;
    }
    if (ok) {
      const Json result{{"document", self->document()},
                        {"revision", self->revision()},
                        {"playing", self->playing()}};
      (*shared)(&result, nullptr);
    } else {
      const Error error("file_error", self->diagnostic_.toStdString());
      (*shared)(nullptr, &error);
    }
  };
  rpcSaveDone_ = &saved;
  try {
    const Json result = dispatch(request);
    const bool deferred = rpcSaveDone_ == nullptr;
    rpcSaveDone_ = nullptr;
    if (!deferred) {
      (*shared)(&result, nullptr);
    }
  } catch (const Error &error) {
    rpcSaveDone_ = nullptr;
    (*shared)(nullptr, &error);
  } catch (const std::exception &e) {
    rpcSaveDone_ = nullptr;
    const Error error("validation_error", e.what());
    (*shared)(nullptr, &error);
  }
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
    if (!rpcSaveDone_) {
      throw Error("unavailable", "save answers on completion, call dispatch with a completion");
    }
    const auto targetPath = optionalStringField(request, "path");
    if (targetPath.value_or(QString{}).isEmpty() && path_.isEmpty() && !saving_) {
      throw Error("file_error", "Choose a save path");
    }
    save(targetPath.value_or(QString{}), std::move(*rpcSaveDone_));
    rpcSaveDone_ = nullptr;
  } else if (op == "exportConflictDraft") {
    if (!rpcSaveDone_) {
      throw Error("unavailable", "exportConflictDraft answers on completion, call dispatch with a completion");
    }
    const auto targetPath = optionalStringField(request, "path");
    if (targetPath.value_or(QString{}).isEmpty()) {
      throw Error("validation_error", "path must be a non-empty string");
    }
    exportConflictDraft(*targetPath, std::move(*rpcSaveDone_));
    rpcSaveDone_ = nullptr;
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

QString EditorController::documentId() const {
  if (!document_) {
    return {};
  }
  return QString::fromStdString(documentIdOf(document_->typed()));
}

int EditorController::documentWidth() const {
  if (document_) {
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
      if (doc3d->presentation.has_value() && doc3d->presentation->hudWidth > 0.0) {
        return static_cast<int>(std::lround(doc3d->presentation->hudWidth));
      }
    }
  }
  return documentWidth_;
}

int EditorController::documentHeight() const {
  if (document_) {
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
      if (doc3d->presentation.has_value() && doc3d->presentation->hudHeight > 0.0) {
        return static_cast<int>(std::lround(doc3d->presentation->hudHeight));
      }
    }
  }
  return documentHeight_;
}

QStringList EditorController::collisionLayerNames() const {
  return {
      QStringLiteral("Default"),  QStringLiteral("Player"),       QStringLiteral("Enemy"),
      QStringLiteral("World"),    QStringLiteral("Trigger"),      QStringLiteral("Projectile"),
      QStringLiteral("Pickup"),   QStringLiteral("UI / Raycast"), QStringLiteral("Layer 8"),
      QStringLiteral("Layer 9"),  QStringLiteral("Layer 10"),     QStringLiteral("Layer 11"),
      QStringLiteral("Layer 12"), QStringLiteral("Layer 13"),     QStringLiteral("Layer 14"),
      QStringLiteral("Layer 15"),
  };
}

QString EditorController::activeSceneName() const {
  if (!document_) {
    return {};
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId) {
        return QString::fromStdString(scene.name);
      }
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId) {
        return QString::fromStdString(scene.name);
      }
    }
  }
  return {};
}

QString EditorController::activeSceneBackgroundColor() const {
  if (!document_) {
    return QStringLiteral("#202838");
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.environment.has_value()) {
        return QString::fromStdString(scene.environment->background);
      }
    }
    return QStringLiteral("#202838");
  }
  if (const auto it = scene2dBackgroundColors_.find(sceneId);
      it != scene2dBackgroundColors_.end()) {
    return it->second;
  }
  return QStringLiteral("#202838");
}

double EditorController::activeSceneGravityX() const {
  if (!document_) {
    return 0.0;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.gravity.has_value()) {
        return (*scene.gravity)[0];
      }
    }
    return doc3d->gravity.has_value() ? (*doc3d->gravity)[0] : 0.0;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId && scene.gravity.has_value()) {
        return scene.gravity->x;
      }
    }
    return doc2d->omittedFields_.test(schema::NativeGame2dDocument::kOmitted_gravity)
               ? 0.0
               : doc2d->gravity.x;
  }
  return 0.0;
}

double EditorController::activeSceneGravityY() const {
  if (!document_) {
    return -9.81;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.gravity.has_value()) {
        return (*scene.gravity)[1];
      }
    }
    return doc3d->gravity.has_value() ? (*doc3d->gravity)[1] : -9.81;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId && scene.gravity.has_value()) {
        return scene.gravity->y;
      }
    }
    return doc2d->omittedFields_.test(schema::NativeGame2dDocument::kOmitted_gravity)
               ? -9.81
               : doc2d->gravity.y;
  }
  return -9.81;
}

double EditorController::activeSceneGravityZ() const {
  if (!document_) {
    return 0.0;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.gravity.has_value()) {
        return (*scene.gravity)[2];
      }
    }
    return doc3d->gravity.has_value() ? (*doc3d->gravity)[2] : 0.0;
  }
  return 0.0;
}

QString EditorController::activeSceneEnvironmentPreset() const {
  if (!document_) {
    return {};
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId) {
        if (!scene.environment.has_value()) {
          return QStringLiteral("custom");
        }
        return matchEnvironmentPreset3d(*scene.environment);
      }
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId) {
        const auto lighting = scene.lighting.has_value() ? scene.lighting : doc2d->lighting;
        return matchEnvironmentPreset2d(activeSceneBackgroundColor(), lighting);
      }
    }
  }
  return QStringLiteral("custom");
}

bool EditorController::activeSceneFogEnabled() const {
  if (!document_) {
    return false;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId) {
        return scene.environment.has_value() && scene.environment->fog.has_value();
      }
    }
  }
  return false;
}

QString EditorController::activeSceneFogColor() const {
  if (!document_) {
    return QStringLiteral("#c8d6e5");
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.environment.has_value() &&
          scene.environment->fog.has_value()) {
        return QString::fromStdString(scene.environment->fog->color);
      }
    }
  }
  return QStringLiteral("#c8d6e5");
}

double EditorController::activeSceneFogNear() const {
  if (!document_) {
    return 0.0;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.environment.has_value() &&
          scene.environment->fog.has_value()) {
        return scene.environment->fog->baseHeight;
      }
    }
  }
  return 0.0;
}

double EditorController::activeSceneFogFar() const {
  if (!document_) {
    return 50.0;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.environment.has_value() &&
          scene.environment->fog.has_value() && scene.environment->fog->density > 0.0) {
        return 1.0 / scene.environment->fog->density;
      }
    }
  }
  return 50.0;
}

QString EditorController::activeSceneAmbientColor() const {
  if (!document_) {
    return QStringLiteral("#ffffff");
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.environment.has_value()) {
        return QString::fromStdString(scene.environment->ambient.color);
      }
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId && scene.lighting.has_value()) {
        return QString::fromStdString(scene.lighting->ambient.color);
      }
    }
    if (doc2d->lighting.has_value()) {
      return QString::fromStdString(doc2d->lighting->ambient.color);
    }
  }
  return QStringLiteral("#ffffff");
}

double EditorController::activeSceneAmbientIntensity() const {
  if (!document_) {
    return 0.35;
  }
  const std::string sceneId = resolveActiveSceneId(document_->typed());
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document_->typed())) {
    for (const auto &scene : doc3d->scenes) {
      if (scene.id == sceneId && scene.environment.has_value()) {
        return scene.environment->ambient.intensity;
      }
    }
    return 0.35;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_->typed())) {
    for (const auto &scene : doc2d->scenes) {
      if (scene.id == sceneId && scene.lighting.has_value()) {
        return scene.lighting->ambient.intensity;
      }
    }
    if (doc2d->lighting.has_value()) {
      return doc2d->lighting->ambient.intensity;
    }
    return 1.0;
  }
  return 0.35;
}

QStringList EditorController::selectedEntityScripts() const {
  QStringList out;
  if (!document_ || selected_.isEmpty()) {
    return out;
  }
  try {
    const auto authored = findActiveAuthoredEntity(document_->typed(), selected_);
    std::visit(
        [&](const auto &entity) {
          out.reserve(static_cast<qsizetype>(entity.behaviors.size()));
          for (const auto &b : entity.behaviors) {
            out.push_back(QString::fromStdString(b.scriptId));
          }
        },
        authored);
  } catch (...) {
    return {};
  }
  return out;
}

bool EditorController::isScriptAttachedToSelected(const QString &scriptId) const {
  if (scriptId.isEmpty()) {
    return false;
  }
  return selectedEntityScripts().contains(scriptId);
}

QString EditorController::pausedRuntimeSummary() const {
  if (!paused()) {
    return {};
  }
  int liveCount = entityCount();
  QString selectedDetail;
  if (const auto frame = mailbox_ ? mailbox_->latestTyped() : nullptr) {
    if (const auto *f3d = std::get_if<schema::NativeFrame3D>(frame.get())) {
      liveCount = static_cast<int>(f3d->entities.size());
      if (!selected_.isEmpty()) {
        const std::string target = selected_.toStdString();
        for (const auto &e : f3d->entities) {
          if (e.id == target) {
            selectedDetail = QStringLiteral(" · %1 (%2, %3, %4)")
                                 .arg(selected_)
                                 .arg(e.transform.position[0], 0, 'f', 2)
                                 .arg(e.transform.position[1], 0, 'f', 2)
                                 .arg(e.transform.position[2], 0, 'f', 2);
            break;
          }
        }
      }
    } else if (const auto *f2d = std::get_if<schema::NativeFrame2D>(frame.get())) {
      liveCount = static_cast<int>(f2d->entities.size());
      if (!selected_.isEmpty()) {
        const std::string target = selected_.toStdString();
        for (const auto &e : f2d->entities) {
          if (e.id == target) {
            selectedDetail = QStringLiteral(" · %1 (%2, %3)")
                                 .arg(selected_)
                                 .arg(e.transform.x, 0, 'f', 2)
                                 .arg(e.transform.y, 0, 'f', 2);
            break;
          }
        }
      }
    }
  }
  return QStringLiteral("Paused at tick %1 · Score %2 · %3 entities%4")
      .arg(currentTick())
      .arg(currentScore(), 0, 'f', 0)
      .arg(liveCount)
      .arg(selectedDetail);
}

void EditorController::setAssistantSession(QObject *session) {
  if (assistantSession_.data() == session) {
    return;
  }
  assistantSession_ = session;
  emit assistantSessionChanged();
  emit changed();
}

void EditorController::setServerUrl(const QString &url) {
  if (serverUrl_ == url) {
    return;
  }
  serverUrl_ = url;
  emit serverConfigChanged();
  emit changed();
}

void EditorController::setCloudGameId(const QString &gameId) {
  if (cloudGameId_ == gameId) {
    return;
  }
  cloudGameId_ = gameId;
  emit serverConfigChanged();
  emit changed();
}

bool EditorController::createScript(const QString &scriptId, const QString &initialSource,
                                    const QString &language) {
  try {
    const auto &doc = typedDocument();
    const std::string targetId = scriptId.trimmed().toStdString();
    if (targetId.empty()) {
      throw Error("validation_error", "Script ID cannot be empty");
    }
    for (const auto &existing : scriptsOf(doc)) {
      if (existing.id == targetId) {
        throw Error("validation_error", "Script already exists: " + targetId);
      }
    }
    const std::string langRaw =
        language.trimmed().isEmpty() ? std::string("luau") : language.trimmed().toStdString();
    const auto parsedLang = schema::fromJsonString_NativeGameScriptLanguage(langRaw);
    if (!parsedLang.has_value()) {
      throw Error("validation_error", "Unsupported script language: " + langRaw);
    }
    schema::NativeGameScript script;
    script.id = targetId;
    script.language = *parsedLang;
    script.source =
        initialSource.trimmed().isEmpty()
            ? (*parsedLang == schema::NativeGameScriptLanguage::Luau
                   ? std::string("return {\n  onFixedUpdate = function(ctx)\n  end,\n}\n")
                   : std::string("input => ({ commands: [] })"))
            : initialSource.toStdString();
    script.stateVersion = 1;
    script.omittedFields_.reset();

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

bool EditorController::deleteScript(const QString &scriptId) {
  try {
    const auto &doc = typedDocument();
    const std::string targetId = scriptId.trimmed().toStdString();
    if (targetId.empty()) {
      throw Error("validation_error", "Script ID cannot be empty");
    }
    bool found = false;
    for (const auto &existing : scriptsOf(doc)) {
      if (existing.id == targetId) {
        found = true;
        break;
      }
    }
    if (!found) {
      throw Error("validation_error", "Script does not exist: " + targetId);
    }
    schema::NativeGameOperationRemoveScript op;
    op.kind = "removeScript";
    op.scriptId = targetId;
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

bool EditorController::addBehaviorScript(const QString &entityId, const QString &scriptId) {
  try {
    const auto &doc = typedDocument();
    const std::string targetScript = scriptId.trimmed().toStdString();
    if (targetScript.empty()) {
      throw Error("validation_error", "Script ID cannot be empty");
    }
    bool scriptExists = false;
    for (const auto &s : scriptsOf(doc)) {
      if (s.id == targetScript) {
        scriptExists = true;
        break;
      }
    }
    if (!scriptExists) {
      throw Error("validation_error", "Script does not exist: " + targetScript);
    }
    auto authored = findActiveAuthoredEntity(doc, entityId);
    const std::string sceneId = sceneForActiveEntity(doc, entityId);
    auto appendBehavior = [&](auto &entity) {
      for (const auto &b : entity.behaviors) {
        if (b.scriptId == targetScript) {
          throw Error("validation_error", "Script is already attached to entity: " + targetScript);
        }
      }
      schema::NativeGameBehavior behavior;
      behavior.id = makeUniqueBehaviorId(targetScript, entity.behaviors);
      behavior.scriptId = targetScript;
      behavior.maxCommands = 128;
      behavior.maxTickMs = 20.0;
      behavior.maxStateBytes = 65536;
      behavior.maxTimers = 32;
      behavior.omittedFields_.reset();
      entity.behaviors.push_back(std::move(behavior));
    };
    if (auto *e3d = std::get_if<schema::NativeGameEntity>(&authored)) {
      appendBehavior(*e3d);
      e3d->omittedFields_.reset(schema::NativeGameEntity::kOmitted_behaviors);
      schema::NativeGameOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = std::move(*e3d);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    } else {
      auto &e2d = std::get<schema::NativeGame2dEntity>(authored);
      appendBehavior(e2d);
      e2d.omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_behaviors);
      schema::NativeGame2dOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = std::move(e2d);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
    }
    if (entityId == selected_) {
      emit selectionChanged();
    }
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::removeBehaviorScript(const QString &entityId, const QString &scriptId) {
  try {
    const auto &doc = typedDocument();
    const std::string targetScript = scriptId.trimmed().toStdString();
    auto authored = findActiveAuthoredEntity(doc, entityId);
    const std::string sceneId = sceneForActiveEntity(doc, entityId);
    auto eraseBehavior = [&](auto &entity) {
      auto it = std::find_if(entity.behaviors.begin(), entity.behaviors.end(),
                             [&](const schema::NativeGameBehavior &b) {
                               return b.scriptId == targetScript || b.id == targetScript;
                             });
      if (it == entity.behaviors.end()) {
        throw Error("validation_error", "Behavior script is not attached: " + targetScript);
      }
      entity.behaviors.erase(it);
    };
    if (auto *e3d = std::get_if<schema::NativeGameEntity>(&authored)) {
      eraseBehavior(*e3d);
      schema::NativeGameOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = std::move(*e3d);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    } else {
      auto &e2d = std::get<schema::NativeGame2dEntity>(authored);
      eraseBehavior(e2d);
      schema::NativeGame2dOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = std::move(e2d);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
    }
    if (entityId == selected_) {
      emit selectionChanged();
    }
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::moveBehaviorScript(const QString &entityId, int fromIndex, int toIndex) {
  try {
    const auto &doc = typedDocument();
    auto authored = findActiveAuthoredEntity(doc, entityId);
    const std::string sceneId = sceneForActiveEntity(doc, entityId);
    auto reorder = [&](auto &entity) -> bool {
      const int n = static_cast<int>(entity.behaviors.size());
      if (fromIndex < 0 || fromIndex >= n || toIndex < 0 || toIndex >= n) {
        throw Error("validation_error", "Behavior index out of range");
      }
      if (fromIndex == toIndex) {
        return false;
      }
      auto moved = std::move(entity.behaviors[static_cast<std::size_t>(fromIndex)]);
      entity.behaviors.erase(entity.behaviors.begin() + fromIndex);
      entity.behaviors.insert(entity.behaviors.begin() + toIndex, std::move(moved));
      return true;
    };
    if (auto *e3d = std::get_if<schema::NativeGameEntity>(&authored)) {
      if (!reorder(*e3d)) {
        return true;
      }
      schema::NativeGameOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = std::move(*e3d);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    } else {
      auto &e2d = std::get<schema::NativeGame2dEntity>(authored);
      if (!reorder(e2d)) {
        return true;
      }
      schema::NativeGame2dOperationUpdateEntity op;
      op.kind = "updateEntity";
      op.sceneId = sceneId;
      op.entity = std::move(e2d);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
    }
    if (entityId == selected_) {
      emit selectionChanged();
    }
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

void EditorController::jumpToConsoleTarget(const QString &targetId) {
  const ConsoleTarget target = ConsoleTarget::decode(targetId);
  if (!target.entityId.isEmpty()) {
    jumpToEntity(target.sceneId, target.entityId);
  }
}

void EditorController::jumpToEntity(const QString &sceneId, const QString &entityId) {
  if (!sceneId.isEmpty() && sceneId != activeSceneId_) {
    selectScene(sceneId);
  }
  if (!entityId.isEmpty()) {
    select(entityId);
  }
}

bool EditorController::editDocumentSetting(const QString &key, const QVariant &value) {
  try {
    const auto &doc = typedDocument();
    const QString k = key.trimmed();
    if (k == QStringLiteral("title")) {
      const std::string nextTitle = value.toString().toStdString();
      if (nextTitle.empty()) {
        throw Error("validation_error", "Document title cannot be empty");
      }
      schema::NativeGameOperationSetTitle op;
      op.kind = "setTitle";
      op.title = nextTitle;
      op.omittedFields_.reset();
      if (is2D()) {
        commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
      } else {
        commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
      }
      return true;
    }
    if (k == QStringLiteral("seed")) {
      bool ok = false;
      const int nextSeed = value.toInt(&ok);
      if (!ok || nextSeed < 0) {
        throw Error("validation_error", "Seed must be a non-negative integer");
      }
      documentSeed_ = nextSeed;
      emit documentChanged();
      emit changed();
      return true;
    }
    if (k == QStringLiteral("tickRate")) {
      bool ok = false;
      const double nextRate = value.toDouble(&ok);
      if (!ok || !std::isfinite(nextRate) || nextRate < 1.0 || nextRate > 240.0) {
        throw Error("validation_error", "Tick rate must be between 1 and 240 Hz");
      }
      documentTickRate_ = nextRate;
      profilerSampleModel_.setTickRate(documentTickRate_);
      emit documentChanged();
      emit changed();
      return true;
    }
    if (k == QStringLiteral("width") || k == QStringLiteral("height")) {
      bool ok = false;
      const int dim = value.toInt(&ok);
      if (!ok || dim < 64 || dim > 4096) {
        throw Error("validation_error", "Document dimension must be between 64 and 4096");
      }
      if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        auto updated = *doc3d;
        schema::NativeGamePresentation pres =
            updated.presentation.value_or(schema::NativeGamePresentation{
                .aspectRatio = 16.0 / 9.0, .hudWidth = 1280.0, .hudHeight = 720.0});
        if (k == QStringLiteral("width")) {
          pres.hudWidth = static_cast<double>(dim);
        } else {
          pres.hudHeight = static_cast<double>(dim);
        }
        if (pres.hudWidth <= 0.0) {
          pres.hudWidth = 1280.0;
        }
        if (pres.hudHeight <= 0.0) {
          pres.hudHeight = 720.0;
        }
        pres.aspectRatio = pres.hudWidth / pres.hudHeight;
        pres.omittedFields_.reset();
        updated.presentation = pres;
        schema::NativeGameOperationReplaceDocument op;
        op.kind = "replaceDocument";
        op.document = std::move(updated);
        op.omittedFields_.reset();
        commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
        return true;
      }
      if (k == QStringLiteral("width")) {
        documentWidth_ = dim;
      } else {
        documentHeight_ = dim;
      }
      emit documentChanged();
      emit changed();
      return true;
    }
    if (k.startsWith(QStringLiteral("multiplayer."))) {
      const auto applyMultiplayer = [&](auto &updatedDoc) {
        schema::NativeGameMultiplayerConfig mp =
            updatedDoc.multiplayer.value_or(schema::NativeGameMultiplayerConfig{});
        mp.omittedFields_.reset();
        if (k == QStringLiteral("multiplayer.enabled")) {
          mp.enabled = value.toBool();
        } else if (k == QStringLiteral("multiplayer.maxPlayers")) {
          bool ok = false;
          const int maxPlayers = value.toInt(&ok);
          if (!ok || maxPlayers < 1 || maxPlayers > 16) {
            throw Error("validation_error", "Multiplayer maxPlayers must be between 1 and 16");
          }
          mp.maxPlayers = maxPlayers;
        } else if (k == QStringLiteral("multiplayer.snapshotRate")) {
          bool ok = false;
          const int rate = value.toInt(&ok);
          if (!ok || rate < 1 || rate > 240) {
            throw Error("validation_error", "Multiplayer snapshotRate must be between 1 and 240");
          }
          mp.snapshotRate = rate;
        } else if (k == QStringLiteral("multiplayer.reconnectGraceSeconds")) {
          bool ok = false;
          const double grace = value.toDouble(&ok);
          if (!ok || !std::isfinite(grace) || grace < 0.0 || grace > 600.0) {
            throw Error("validation_error",
                        "Multiplayer reconnectGraceSeconds must be between 0 and 600");
          }
          mp.reconnectGraceSeconds = grace;
        } else if (k == QStringLiteral("multiplayer.endpoint")) {
          const QString trimmed = value.toString().trimmed();
          if (trimmed.isEmpty()) {
            mp.endpoint.reset();
          } else {
            if (!trimmed.startsWith(QStringLiteral("ws://")) &&
                !trimmed.startsWith(QStringLiteral("wss://"))) {
              throw Error("validation_error",
                          "Multiplayer endpoint must start with ws:// or wss://");
            }
            mp.endpoint = trimmed.toStdString();
          }
        } else {
          throw Error("validation_error", "Unknown multiplayer setting: " + k.toStdString());
        }
        updatedDoc.multiplayer = std::move(mp);
      };
      if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        auto updated = *doc3d;
        applyMultiplayer(updated);
        schema::NativeGameOperationReplaceDocument op;
        op.kind = "replaceDocument";
        op.document = std::move(updated);
        op.omittedFields_.reset();
        commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
        return true;
      }
      if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        auto updated = *doc2d;
        applyMultiplayer(updated);
        schema::NativeGame2dOperationReplaceDocument op;
        op.kind = "replaceDocument";
        op.document = std::move(updated);
        op.omittedFields_.reset();
        commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
        return true;
      }
    }
    if (k.startsWith(QStringLiteral("touchControls."))) {
      const auto applyTouch = [&](auto &updatedDoc) {
        schema::NativeGameTouchControls tc =
            updatedDoc.touchControls.value_or(schema::NativeGameTouchControls{});
        if (k == QStringLiteral("touchControls.enabled")) {
          tc.enabled = value.toBool();
        } else if (k == QStringLiteral("touchControls.layout")) {
          const std::string rawLayout = value.toString().trimmed().toStdString();
          const auto parsed = schema::fromJsonString_NativeGameTouchControlsLayout(rawLayout);
          if (!parsed.has_value()) {
            throw Error("validation_error",
                        "Touch controls layout must be twin_stick or dpad_buttons");
          }
          tc.layout = *parsed;
        } else if (k == QStringLiteral("touchControls.deadzone")) {
          bool ok = false;
          const double dz = value.toDouble(&ok);
          if (!ok || !std::isfinite(dz) || dz < 0.0 || dz > 0.5) {
            throw Error("validation_error", "Touch deadzone must be between 0 and 0.5");
          }
          tc.deadzone = dz;
        } else if (k == QStringLiteral("touchControls.lookSensitivity")) {
          bool ok = false;
          const double sens = value.toDouble(&ok);
          if (!ok || !std::isfinite(sens) || sens <= 0.0 || sens > 10.0) {
            throw Error("validation_error",
                        "Touch look sensitivity must be between 0.01 and 10.0");
          }
          tc.lookSensitivity = sens;
        } else {
          throw Error("validation_error", "Unknown touchControls setting: " + k.toStdString());
        }
        updatedDoc.touchControls = std::move(tc);
      };
      if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        auto updated = *doc3d;
        applyTouch(updated);
        schema::NativeGameOperationReplaceDocument op;
        op.kind = "replaceDocument";
        op.document = std::move(updated);
        op.omittedFields_.reset();
        commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
        return true;
      }
      if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        auto updated = *doc2d;
        applyTouch(updated);
        schema::NativeGame2dOperationReplaceDocument op;
        op.kind = "replaceDocument";
        op.document = std::move(updated);
        op.omittedFields_.reset();
        commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
        return true;
      }
    }
    throw Error("validation_error", "Unknown document setting: " + k.toStdString());
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editSceneSetting(const QString &key, const QVariant &value) {
  try {
    const auto &doc = typedDocument();
    const std::string sceneId = resolveActiveSceneId(doc);
    const QString k = key.trimmed();

    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      auto updated = *doc3d;
      schema::NativeGameScene *targetScene = nullptr;
      for (auto &scene : updated.scenes) {
        if (scene.id == sceneId) {
          targetScene = &scene;
          break;
        }
      }
      if (targetScene == nullptr) {
        throw Error("validation_error", "Active scene not found");
      }

      if (k == QStringLiteral("name")) {
        const std::string nextName = value.toString().trimmed().toStdString();
        if (nextName.empty()) {
          throw Error("validation_error", "Scene name cannot be empty");
        }
        targetScene->name = nextName;
        targetScene->omittedFields_.reset(schema::NativeGameScene::kOmitted_name);
      } else if (k == QStringLiteral("gravityX") || k == QStringLiteral("gravityY") ||
                 k == QStringLiteral("gravityZ")) {
        bool ok = false;
        const double v = value.toDouble(&ok);
        if (!ok || !std::isfinite(v)) {
          throw Error("validation_error", "Gravity component must be finite");
        }
        auto g = targetScene->gravity.value_or(
            updated.gravity.value_or(std::array<double, 3>{0.0, -9.81, 0.0}));
        if (k == QStringLiteral("gravityX")) {
          g[0] = v;
        } else if (k == QStringLiteral("gravityY")) {
          g[1] = v;
        } else {
          g[2] = v;
        }
        targetScene->gravity = g;
      } else if (k == QStringLiteral("backgroundColor")) {
        if (!targetScene->environment.has_value()) {
          targetScene->environment = makeDefaultEnvironment3d();
        }
        targetScene->environment->background = normalizeHexColor(value.toString());
        targetScene->environment->omittedFields_.reset(
            schema::NativeGameEnvironment3D::kOmitted_background);
      } else if (k == QStringLiteral("fogEnabled")) {
        if (!targetScene->environment.has_value()) {
          targetScene->environment = makeDefaultEnvironment3d();
        }
        if (value.toBool()) {
          if (!targetScene->environment->fog.has_value()) {
            targetScene->environment->fog = makeDefaultFog3d(targetScene->environment->background);
          }
        } else {
          targetScene->environment->fog.reset();
        }
      } else if (k == QStringLiteral("fogColor")) {
        if (!targetScene->environment.has_value()) {
          targetScene->environment = makeDefaultEnvironment3d();
        }
        if (!targetScene->environment->fog.has_value()) {
          targetScene->environment->fog = makeDefaultFog3d(targetScene->environment->background);
        }
        targetScene->environment->fog->color = normalizeHexColor(value.toString());
        targetScene->environment->fog->omittedFields_.reset(
            schema::NativeGameEnvironment3DFog::kOmitted_color);
      } else if (k == QStringLiteral("fogNear")) {
        bool ok = false;
        const double nearVal = value.toDouble(&ok);
        if (!ok || !std::isfinite(nearVal) || nearVal < -10000.0 || nearVal > 10000.0) {
          throw Error("validation_error", "Fog near/base height out of range");
        }
        if (!targetScene->environment.has_value()) {
          targetScene->environment = makeDefaultEnvironment3d();
        }
        if (!targetScene->environment->fog.has_value()) {
          targetScene->environment->fog = makeDefaultFog3d(targetScene->environment->background);
        }
        targetScene->environment->fog->baseHeight = nearVal;
        targetScene->environment->fog->omittedFields_.reset(
            schema::NativeGameEnvironment3DFog::kOmitted_baseHeight);
      } else if (k == QStringLiteral("fogFar")) {
        bool ok = false;
        const double farVal = value.toDouble(&ok);
        if (!ok || !std::isfinite(farVal) || farVal <= 0.1 || farVal > 1000000.0) {
          throw Error("validation_error", "Fog far distance must be positive");
        }
        if (!targetScene->environment.has_value()) {
          targetScene->environment = makeDefaultEnvironment3d();
        }
        if (!targetScene->environment->fog.has_value()) {
          targetScene->environment->fog = makeDefaultFog3d(targetScene->environment->background);
        }
        targetScene->environment->fog->density = std::clamp(1.0 / farVal, 0.000001, 10.0);
        targetScene->environment->fog->omittedFields_.reset(
            schema::NativeGameEnvironment3DFog::kOmitted_density);
      } else if (k == QStringLiteral("ambientColor")) {
        if (!targetScene->environment.has_value()) {
          targetScene->environment = makeDefaultEnvironment3d();
        }
        targetScene->environment->ambient.color = normalizeHexColor(value.toString());
        targetScene->environment->ambient.omittedFields_.reset(
            schema::NativeGameEnvironment3DAmbient::kOmitted_color);
        targetScene->environment->omittedFields_.reset(
            schema::NativeGameEnvironment3D::kOmitted_ambient);
      } else if (k == QStringLiteral("ambientIntensity")) {
        bool ok = false;
        const double intensity = value.toDouble(&ok);
        if (!ok || !std::isfinite(intensity) || intensity < 0.0 || intensity > 4.0) {
          throw Error("validation_error", "Ambient intensity must be between 0 and 4");
        }
        if (!targetScene->environment.has_value()) {
          targetScene->environment = makeDefaultEnvironment3d();
        }
        targetScene->environment->ambient.intensity = intensity;
        targetScene->environment->ambient.omittedFields_.reset(
            schema::NativeGameEnvironment3DAmbient::kOmitted_intensity);
        targetScene->environment->omittedFields_.reset(
            schema::NativeGameEnvironment3D::kOmitted_ambient);
      } else {
        throw Error("validation_error", "Unknown scene setting: " + k.toStdString());
      }

      schema::NativeGameOperationReplaceDocument op;
      op.kind = "replaceDocument";
      op.document = std::move(updated);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
      return true;
    }

    const auto &doc2d = std::get<schema::NativeGame2dDocument>(doc);
    auto updated = doc2d;
    schema::NativeGame2dScene *targetScene = nullptr;
    for (auto &scene : updated.scenes) {
      if (scene.id == sceneId) {
        targetScene = &scene;
        break;
      }
    }
    if (targetScene == nullptr) {
      throw Error("validation_error", "Active scene not found");
    }

    if (k == QStringLiteral("backgroundColor")) {
      const std::string hex = normalizeHexColor(value.toString());
      scene2dBackgroundColors_[sceneId] = QString::fromStdString(hex);
      emit activeSceneChanged();
      emit changed();
      return true;
    }
    if (k == QStringLiteral("name")) {
      const std::string nextName = value.toString().trimmed().toStdString();
      if (nextName.empty()) {
        throw Error("validation_error", "Scene name cannot be empty");
      }
      targetScene->name = nextName;
      targetScene->omittedFields_.reset(schema::NativeGame2dScene::kOmitted_name);
    } else if (k == QStringLiteral("gravityX") || k == QStringLiteral("gravityY")) {
      bool ok = false;
      const double v = value.toDouble(&ok);
      if (!ok || !std::isfinite(v)) {
        throw Error("validation_error", "Gravity component must be finite");
      }
      schema::NativeGame2dVector g = targetScene->gravity.value_or(
          updated.omittedFields_.test(schema::NativeGame2dDocument::kOmitted_gravity)
              ? schema::NativeGame2dVector{0.0, -9.81}
              : updated.gravity);
      if (k == QStringLiteral("gravityX")) {
        g.x = v;
      } else {
        g.y = v;
      }
      g.omittedFields_.reset();
      targetScene->gravity = g;
    } else if (k == QStringLiteral("gravityZ")) {
      return true;
    } else if (k == QStringLiteral("ambientColor")) {
      if (!targetScene->lighting.has_value()) {
        targetScene->lighting = updated.lighting.value_or(makeDefaultLighting2d());
      }
      targetScene->lighting->ambient.color = normalizeHexColor(value.toString());
      targetScene->lighting->ambient.omittedFields_.reset(
          schema::NativeGame2dSceneLightingAmbient::kOmitted_color);
      targetScene->lighting->omittedFields_.reset(
          schema::NativeGame2dSceneLighting::kOmitted_ambient);
    } else if (k == QStringLiteral("ambientIntensity")) {
      bool ok = false;
      const double intensity = value.toDouble(&ok);
      if (!ok || !std::isfinite(intensity) || intensity < 0.0 || intensity > 1.0) {
        throw Error("validation_error", "2D ambient intensity must be between 0 and 1");
      }
      if (!targetScene->lighting.has_value()) {
        targetScene->lighting = updated.lighting.value_or(makeDefaultLighting2d());
      }
      targetScene->lighting->ambient.intensity = intensity;
      targetScene->lighting->ambient.omittedFields_.reset(
          schema::NativeGame2dSceneLightingAmbient::kOmitted_intensity);
      targetScene->lighting->omittedFields_.reset(
          schema::NativeGame2dSceneLighting::kOmitted_ambient);
    } else if (k == QStringLiteral("fogEnabled") || k == QStringLiteral("fogColor") ||
               k == QStringLiteral("fogNear") || k == QStringLiteral("fogFar")) {
      throw Error("validation_error", "Fog settings are only available in 3D scenes");
    } else {
      throw Error("validation_error", "Unknown scene setting: " + k.toStdString());
    }

    schema::NativeGame2dOperationReplaceDocument op;
    op.kind = "replaceDocument";
    op.document = std::move(updated);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::applyEnvironmentPreset(const QString &preset) {
  try {
    const auto &doc = typedDocument();
    const EnvironmentPresetSpec *spec = findEnvironmentPreset(preset);
    if (spec == nullptr) {
      throw Error("validation_error",
                  "Unknown environment preset: " + preset.trimmed().toStdString());
    }
    const std::string sceneId = resolveActiveSceneId(doc);

    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      auto updated = *doc3d;
      schema::NativeGameScene *targetScene = nullptr;
      for (auto &scene : updated.scenes) {
        if (scene.id == sceneId) {
          targetScene = &scene;
          break;
        }
      }
      if (targetScene == nullptr) {
        throw Error("validation_error", "Active scene not found");
      }

      schema::NativeGameEnvironment3D env =
          targetScene->environment.value_or(makeDefaultEnvironment3d());
      env.background = spec->background;
      env.ambient.color = spec->ambientColor;
      env.ambient.intensity = spec->ambientIntensity;
      env.ambient.omittedFields_.reset();
      if (spec->fogEnabled) {
        schema::NativeGameEnvironment3DFog fog;
        fog.kind = "height";
        fog.color = spec->fogColor;
        fog.density = spec->fogDensity;
        fog.baseHeight = spec->fogBaseHeight;
        fog.heightFalloff = spec->fogHeightFalloff;
        fog.maxOpacity = spec->fogMaxOpacity;
        fog.omittedFields_.reset();
        env.fog = std::move(fog);
      } else {
        env.fog.reset();
      }
      if (spec->proceduralSky) {
        schema::NativeGameEnvironment3DSkyProcedural sky;
        sky.kind = "procedural";
        sky.turbidity = spec->skyTurbidity;
        sky.rayleigh = spec->skyRayleigh;
        sky.groundColor = spec->skyGroundColor;
        sky.intensity = spec->skyIntensity;
        sky.omittedFields_.reset();
        env.sky = std::move(sky);
      } else {
        schema::NativeGameEnvironment3DSkyColor sky;
        sky.kind = "color";
        sky.omittedFields_.reset();
        env.sky = std::move(sky);
      }
      env.postProcessing.enabled = true;
      env.postProcessing.exposure = spec->exposure;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.omittedFields_.reset();
      env.omittedFields_.reset();
      targetScene->environment = std::move(env);

      schema::NativeGameOperationReplaceDocument op;
      op.kind = "replaceDocument";
      op.document = std::move(updated);
      op.omittedFields_.reset();
      commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
      return true;
    }

    const auto &doc2d = std::get<schema::NativeGame2dDocument>(doc);
    auto updated = doc2d;
    schema::NativeGame2dScene *targetScene = nullptr;
    for (auto &scene : updated.scenes) {
      if (scene.id == sceneId) {
        targetScene = &scene;
        break;
      }
    }
    if (targetScene == nullptr) {
      throw Error("validation_error", "Active scene not found");
    }
    scene2dBackgroundColors_[sceneId] = QString::fromLatin1(spec->background);
    schema::NativeGame2dSceneLighting lighting =
        targetScene->lighting.value_or(updated.lighting.value_or(makeDefaultLighting2d()));
    lighting.ambient.color = spec->ambientColor;
    lighting.ambient.intensity = spec->ambientIntensity2D;
    lighting.ambient.omittedFields_.reset();
    lighting.omittedFields_.reset();
    targetScene->lighting = std::move(lighting);

    schema::NativeGame2dOperationReplaceDocument op;
    op.kind = "replaceDocument";
    op.document = std::move(updated);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGame2dOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::collisionMaskBit(int layerA, int layerB) const {
  if (layerA < 0 || layerA >= 16 || layerB < 0 || layerB >= 16) {
    return false;
  }
  const auto a = static_cast<std::size_t>(layerA);
  const auto b = static_cast<std::size_t>(layerB);
  return ((collisionMatrix_[a] & static_cast<std::uint16_t>(1U << b)) != 0U) &&
         ((collisionMatrix_[b] & static_cast<std::uint16_t>(1U << a)) != 0U);
}

bool EditorController::setCollisionMaskBit(int layerA, int layerB, bool enabled) {
  try {
    if (layerA < 0 || layerA >= 16 || layerB < 0 || layerB >= 16) {
      throw Error("validation_error", "Collision layer index must be between 0 and 15");
    }
    const auto a = static_cast<std::size_t>(layerA);
    const auto b = static_cast<std::size_t>(layerB);
    const auto bitA = static_cast<std::uint16_t>(1U << a);
    const auto bitB = static_cast<std::uint16_t>(1U << b);

    if (enabled) {
      collisionMatrix_[a] |= bitB;
      collisionMatrix_[b] |= bitA;
    } else {
      collisionMatrix_[a] &= static_cast<std::uint16_t>(~bitB);
      collisionMatrix_[b] &= static_cast<std::uint16_t>(~bitA);
    }

    if (document_) {
      const auto &doc = document_->typed();
      if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        std::vector<schema::NativeGameOperation> ops;
        for (const auto &scene : doc3d->scenes) {
          for (const auto &entity : scene.entities) {
            if (!entity.collider.has_value()) {
              continue;
            }
            auto updated = entity;
            bool modified = false;
            auto updateCollider = [&](auto &col) {
              if (col.layer == layerA) {
                const std::int64_t nextMask = enabled
                                                  ? (col.mask | static_cast<std::int64_t>(bitB))
                                                  : (col.mask & ~static_cast<std::int64_t>(bitB));
                if (nextMask != col.mask) {
                  col.mask = nextMask;
                  modified = true;
                }
              }
              if (col.layer == layerB) {
                const std::int64_t nextMask = enabled
                                                  ? (col.mask | static_cast<std::int64_t>(bitA))
                                                  : (col.mask & ~static_cast<std::int64_t>(bitA));
                if (nextMask != col.mask) {
                  col.mask = nextMask;
                  modified = true;
                }
              }
            };
            if (auto *prim = std::get_if<schema::NativeGameColliderOption0>(&*updated.collider)) {
              updateCollider(*prim);
              if (modified) {
                prim->omittedFields_.reset(schema::NativeGameColliderOption0::kOmitted_mask);
              }
            } else if (auto *mesh =
                           std::get_if<schema::NativeGameColliderOption1>(&*updated.collider)) {
              updateCollider(*mesh);
              if (modified) {
                mesh->omittedFields_.reset(schema::NativeGameColliderOption1::kOmitted_mask);
              }
            }
            if (modified) {
              schema::NativeGameOperationUpdateEntity op;
              op.kind = "updateEntity";
              op.sceneId = scene.id;
              op.entity = std::move(updated);
              op.omittedFields_.reset();
              ops.emplace_back(std::move(op));
            }
          }
        }
        if (!ops.empty()) {
          commitTyped(std::move(ops), revision());
          return true;
        }
      } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        std::vector<schema::NativeGame2dOperation> ops;
        for (const auto &scene : doc2d->scenes) {
          for (const auto &entity : scene.entities) {
            if (!entity.collider2d.has_value()) {
              continue;
            }
            auto updated = entity;
            bool modified = false;
            auto &col = *updated.collider2d;
            if ((col.category & static_cast<std::int64_t>(bitA)) != 0) {
              const std::int64_t nextMask = enabled ? (col.mask | static_cast<std::int64_t>(bitB))
                                                    : (col.mask & ~static_cast<std::int64_t>(bitB));
              if (nextMask != col.mask) {
                col.mask = nextMask;
                modified = true;
              }
            }
            if ((col.category & static_cast<std::int64_t>(bitB)) != 0) {
              const std::int64_t nextMask = enabled ? (col.mask | static_cast<std::int64_t>(bitA))
                                                    : (col.mask & ~static_cast<std::int64_t>(bitA));
              if (nextMask != col.mask) {
                col.mask = nextMask;
                modified = true;
              }
            }
            if (modified) {
              col.omittedFields_.reset(schema::NativeGame2dEntityCollider2d::kOmitted_mask);
              schema::NativeGame2dOperationUpdateEntity op;
              op.kind = "updateEntity";
              op.sceneId = scene.id;
              op.entity = std::move(updated);
              op.omittedFields_.reset();
              ops.emplace_back(std::move(op));
            }
          }
        }
        if (!ops.empty()) {
          commitTyped(std::move(ops), revision());
          return true;
        }
      }
    }

    emit documentChanged();
    emit changed();
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

void EditorController::stopScriptDiagnosticThread() {
  ++diagnosticRunId_;
  if (diagnosticThread_.joinable()) {
    diagnosticThread_.request_stop();
    diagnosticThread_.join();
  }
}

bool EditorController::runScriptDiagnostic(int seconds) {
  if (!document_ || seconds <= 0) {
    return false;
  }
  const int boundedSeconds = std::clamp(seconds, 1, 60);
  stopScriptDiagnosticThread();

  const schema::NativeGameDocument docCopy = document_->typed();
  const double tickRate = std::clamp(documentTickRate_, 1.0, 240.0);
  const auto totalTicks =
      static_cast<std::uint64_t>(std::max(1.0, std::round(boundedSeconds * tickRate)));
  const auto seed = static_cast<std::uint32_t>(std::max(1, documentSeed_));
  const quint64 runId = ++diagnosticRunId_;

  scriptDiagnosticRunning_ = true;
  scriptDiagnosticSummary_.clear();
  scriptDiagnosticError_.clear();
  emit scriptDiagnosticChanged();
  emit changed();

  // The result crosses back through the Receiver's mutex handoff, which TSan
  // sees, instead of Qt's event queue lock, which it does not.
  diagnosticThread_ = std::jthread([self = QPointer<EditorController>(this),
                                    receiver = diagnosticReceiver_, docCopy, totalTicks, seed,
                                    boundedSeconds, runId](std::stop_token stop) {
    const auto startTime = std::chrono::steady_clock::now();
    std::uint64_t completedTicks = 0;
    QString errorMsg;
    bool cancelled = false;
    try {
      Session isolated(docCopy, seed);
      for (std::uint64_t tick = 0; tick < totalTicks; ++tick) {
        if (stop.stop_requested()) {
          cancelled = true;
          break;
        }
        (void)isolated.stepTyped(TickInput{});
        ++completedTicks;
      }
    } catch (const std::exception &e) {
      errorMsg = QString::fromUtf8(e.what());
    }
    const double elapsedMs =
        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - startTime)
            .count();

    receiver->post(
        [self, runId, completedTicks, totalTicks, boundedSeconds,
         elapsedMs, cancelled, errorMsg = std::move(errorMsg)] {
          if (!self || self->diagnosticRunId_ != runId) {
            return;
          }
          self->scriptDiagnosticRunning_ = false;
          if (cancelled) {
            self->scriptDiagnosticSummary_ =
                QStringLiteral("Script diagnostic cancelled after %1/%2 ticks (%3 ms).")
                    .arg(static_cast<qulonglong>(completedTicks))
                    .arg(static_cast<qulonglong>(totalTicks))
                    .arg(elapsedMs, 0, 'f', 1);
            appendConsoleEntry(self->consoleLogModel_, 
                QStringLiteral("warning"), QStringLiteral("diagnostic"),
                self->scriptDiagnosticSummary_, {}, {}, {}, static_cast<qint64>(completedTicks));
          } else if (!errorMsg.isEmpty()) {
            self->scriptDiagnosticError_ = errorMsg;
            self->scriptDiagnosticSummary_ =
                QStringLiteral("Script diagnostic failed at tick %1/%2 (%3 ms): %4")
                    .arg(static_cast<qulonglong>(completedTicks))
                    .arg(static_cast<qulonglong>(totalTicks))
                    .arg(elapsedMs, 0, 'f', 1)
                    .arg(errorMsg);
            appendConsoleEntry(self->consoleLogModel_, 
                QStringLiteral("error"), QStringLiteral("diagnostic"),
                self->scriptDiagnosticSummary_, {}, {}, {}, static_cast<qint64>(completedTicks));
          } else {
            self->scriptDiagnosticSummary_ =
                QStringLiteral("Script diagnostic passed: %1 ticks (%2s simulated) in %3 ms.")
                    .arg(static_cast<qulonglong>(completedTicks))
                    .arg(boundedSeconds)
                    .arg(elapsedMs, 0, 'f', 1);
            appendConsoleEntry(self->consoleLogModel_, QStringLiteral("log"), QStringLiteral("diagnostic"),
                                               self->scriptDiagnosticSummary_, {}, {}, {},
                                               static_cast<qint64>(completedTicks));
          }
          emit self->scriptDiagnosticChanged();
          emit self->changed();
        });
  });
  return true;
}

void EditorController::cancelScriptDiagnostic() {
  const bool wasRunning = scriptDiagnosticRunning_ || diagnosticThread_.joinable();
  stopScriptDiagnosticThread();
  if (scriptDiagnosticRunning_ || wasRunning) {
    scriptDiagnosticRunning_ = false;
    if (scriptDiagnosticSummary_.isEmpty()) {
      scriptDiagnosticSummary_ = QStringLiteral("Script diagnostic cancelled.");
    }
    emit scriptDiagnosticChanged();
    emit changed();
  }
}

namespace {

template <typename RangeVariant, typename RangeStruct>
void updateParticleRangeBound(RangeVariant &target, bool isMin, double value, double minClamp) {
  double lo = minClamp;
  double hi = minClamp;
  if (const auto *scalar = std::get_if<double>(&target)) {
    lo = *scalar;
    hi = *scalar;
  } else if (const auto *range = std::get_if<RangeStruct>(&target)) {
    lo = range->min;
    hi = range->max;
  }
  const double clamped = std::max(minClamp, value);
  if (isMin) {
    lo = clamped;
    if (hi < lo) {
      hi = lo;
    }
  } else {
    hi = clamped;
    if (lo > hi) {
      lo = hi;
    }
  }
  RangeStruct next;
  next.min = lo;
  next.max = hi;
  next.omittedFields_.reset();
  target = next;
}

} // namespace

bool EditorController::addParticleEmitter(const QString &preset) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Particle emitters are supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.particles.has_value()) {
      entity.particles = schema::NativeGameParticles{};
    }
    if (entity.particles->emitters.size() >= 8) {
      throw Error("validation_error", "Entity already has the maximum of 8 particle emitters");
    }
    const QString base =
        preset.trimmed().isEmpty() ? QStringLiteral("sparks") : preset.trimmed().toLower();
    std::unordered_set<std::string> usedIds;
    for (const auto &em : entity.particles->emitters) {
      usedIds.insert(em.id);
    }
    QString emitterId;
    for (int suffix = 1; suffix <= 64; ++suffix) {
      const QString candidate = QStringLiteral("%1-%2").arg(base).arg(suffix);
      if (!usedIds.contains(candidate.toStdString())) {
        emitterId = candidate;
        break;
      }
    }
    if (emitterId.isEmpty()) {
      throw Error("validation_error", "Could not allocate a unique particle emitter ID");
    }
    entity.particles->emitters.push_back(ParticleEmitterModel::makePresetEmitter(emitterId, base));
    entity.particles->omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, selected_);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::removeParticleEmitter(const QString &emitterId) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Particle emitters are supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.particles.has_value()) {
      throw Error("validation_error", "Selected entity has no particles component");
    }
    const std::string targetId = emitterId.toStdString();
    auto &emitters = entity.particles->emitters;
    const auto it = std::find_if(emitters.begin(), emitters.end(),
                                 [&](const auto &em) { return em.id == targetId; });
    if (it == emitters.end()) {
      throw Error("validation_error", "Particle emitter not found: " + targetId);
    }
    emitters.erase(it);
    if (emitters.empty()) {
      entity.particles.reset();
    } else {
      entity.particles->omittedFields_.reset();
    }

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, selected_);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::applyParticlePreset(const QString &emitterId, const QString &preset) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Particle emitters are supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.particles.has_value()) {
      throw Error("validation_error", "Selected entity has no particles component");
    }
    const std::string targetId = emitterId.toStdString();
    auto &emitters = entity.particles->emitters;
    const auto it = std::find_if(emitters.begin(), emitters.end(),
                                 [&](const auto &em) { return em.id == targetId; });
    if (it == emitters.end()) {
      throw Error("validation_error", "Particle emitter not found: " + targetId);
    }
    *it = ParticleEmitterModel::makePresetEmitter(emitterId, preset);
    entity.particles->omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, selected_);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::editParticleEmitterField(const QString &emitterId, const QString &field,
                                                const QVariant &value) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Particle emitters are supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const auto authored = findActiveAuthoredEntity(doc, selected_);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.particles.has_value()) {
      throw Error("validation_error", "Selected entity has no particles component");
    }
    const std::string targetId = emitterId.toStdString();
    auto &emitters = entity.particles->emitters;
    const auto it = std::find_if(emitters.begin(), emitters.end(),
                                 [&](const auto &em) { return em.id == targetId; });
    if (it == emitters.end()) {
      throw Error("validation_error", "Particle emitter not found: " + targetId);
    }

    auto &em = *it;
    auto requireDouble = [&](const QVariant &v) -> double {
      bool ok = false;
      const double num = v.toDouble(&ok);
      if (!ok || !std::isfinite(num)) {
        throw Error("validation_error", "Expected finite number for particle field");
      }
      return num;
    };

    if (field == QLatin1StringView("playOnStart")) {
      em.playOnStart = value.toBool();
    } else if (field == QLatin1StringView("duration")) {
      em.duration = requireDouble(value);
    } else if (field == QLatin1StringView("loop")) {
      em.loop = value.toBool();
    } else if (field == QLatin1StringView("rate")) {
      em.rate = requireDouble(value);
    } else if (field == QLatin1StringView("maxParticles")) {
      bool ok = false;
      const int count = value.toInt(&ok);
      if (!ok || count < 1) {
        throw Error("validation_error", "Expected positive integer for maxParticles");
      }
      em.maxParticles = count;
    } else if (field == QLatin1StringView("shapeKind")) {
      const QString kind = value.toString().trimmed().toLower();
      if (kind == QLatin1StringView("point")) {
        schema::NativeGameParticleEmitterShapePoint shape;
        shape.kind = "point";
        shape.omittedFields_.reset();
        em.shape = shape;
      } else if (kind == QLatin1StringView("sphere")) {
        schema::NativeGameParticleEmitterShapeSphere shape;
        shape.kind = "sphere";
        shape.radius = 0.5;
        shape.fromSurface = false;
        shape.omittedFields_.reset();
        em.shape = shape;
      } else if (kind == QLatin1StringView("cone")) {
        schema::NativeGameParticleEmitterShapeCone shape;
        shape.kind = "cone";
        shape.angle = 25.0;
        shape.radius = 0.25;
        shape.omittedFields_.reset();
        em.shape = shape;
      } else if (kind == QLatin1StringView("box")) {
        schema::NativeGameParticleEmitterShapeBox shape;
        shape.kind = "box";
        shape.size = schema::NativeGameParticleEmitterShapeBoxSize{1.0, 1.0, 1.0};
        shape.omittedFields_.reset();
        em.shape = shape;
      } else {
        throw Error("validation_error", "Unknown particle shape kind: " + kind.toStdString());
      }
    } else if (field == QLatin1StringView("space")) {
      const QString spaceStr = value.toString().trimmed().toLower();
      if (spaceStr == QLatin1StringView("local")) {
        em.space = schema::NativeGameParticleEmitterSpace::Local;
      } else if (spaceStr == QLatin1StringView("world")) {
        em.space = schema::NativeGameParticleEmitterSpace::World;
      } else {
        throw Error("validation_error", "Unknown particle space: " + spaceStr.toStdString());
      }
    } else if (field == QLatin1StringView("lifetimeMin")) {
      updateParticleRangeBound<schema::NativeGameParticleEmitterLifetime,
                               schema::NativeGameParticleEmitterLifetimeOption1>(
          em.lifetime, true, requireDouble(value), 0.01);
    } else if (field == QLatin1StringView("lifetimeMax")) {
      updateParticleRangeBound<schema::NativeGameParticleEmitterLifetime,
                               schema::NativeGameParticleEmitterLifetimeOption1>(
          em.lifetime, false, requireDouble(value), 0.01);
    } else if (field == QLatin1StringView("speedMin")) {
      updateParticleRangeBound<schema::NativeGameParticleEmitterSpeed,
                               schema::NativeGameParticleEmitterSpeedOption1>(
          em.speed, true, requireDouble(value), 0.0);
    } else if (field == QLatin1StringView("speedMax")) {
      updateParticleRangeBound<schema::NativeGameParticleEmitterSpeed,
                               schema::NativeGameParticleEmitterSpeedOption1>(
          em.speed, false, requireDouble(value), 0.0);
    } else if (field == QLatin1StringView("sizeMin")) {
      updateParticleRangeBound<schema::NativeGameParticleEmitterSize,
                               schema::NativeGameParticleEmitterSizeOption1>(
          em.size, true, requireDouble(value), 0.0);
    } else if (field == QLatin1StringView("sizeMax")) {
      updateParticleRangeBound<schema::NativeGameParticleEmitterSize,
                               schema::NativeGameParticleEmitterSizeOption1>(
          em.size, false, requireDouble(value), 0.0);
    } else if (field == QLatin1StringView("color")) {
      em.color = value.toString().trimmed().toStdString();
    } else if (field == QLatin1StringView("opacity")) {
      em.opacity = requireDouble(value);
    } else if (field == QLatin1StringView("gravityX")) {
      em.gravity.x = requireDouble(value);
      em.gravity.omittedFields_.reset();
    } else if (field == QLatin1StringView("gravityY")) {
      em.gravity.y = requireDouble(value);
      em.gravity.omittedFields_.reset();
    } else if (field == QLatin1StringView("gravityZ")) {
      em.gravity.z = requireDouble(value);
      em.gravity.omittedFields_.reset();
    } else if (field == QLatin1StringView("drag")) {
      em.drag = requireDouble(value);
    } else if (field == QLatin1StringView("blend")) {
      const QString blendStr = value.toString().trimmed().toLower();
      if (blendStr == QLatin1StringView("additive")) {
        em.blend = schema::NativeGameParticleEmitterBlend::Additive;
      } else if (blendStr == QLatin1StringView("alpha") ||
                 blendStr == QLatin1StringView("normal")) {
        em.blend = schema::NativeGameParticleEmitterBlend::Normal;
      } else {
        throw Error("validation_error", "Unknown particle blend mode: " + blendStr.toStdString());
      }
    } else if (field == QLatin1StringView("unlit")) {
      em.unlit = value.toBool();
    } else {
      throw Error("validation_error", "Unknown particle emitter field: " + field.toStdString());
    }
    em.omittedFields_.reset();
    entity.particles->omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, selected_);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::ensureAnimator3D(const QString &entityId) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Animator3D is supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const QString targetId =
        entityId.trimmed().isEmpty()
            ? (selected_.isEmpty() ? animationGraphModel_.targetEntityId() : selected_)
            : entityId.trimmed();
    if (targetId.isEmpty()) {
      throw Error("validation_error", "Select a 3D entity first");
    }
    const auto authored = findActiveAuthoredEntity(doc, targetId);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (entity.animator3d.has_value()) {
      return true;
    }
    schema::NativeGameAnimator3D anim;
    anim.clips.emplace("idle", "clip:0");
    anim.initialClip = "idle";
    anim.playbackRate = 1.0;
    anim.loop = true;
    anim.omittedFields_.reset();
    entity.animator3d = std::move(anim);

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, targetId);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::addAnimationState(const QString &stateName, const QString &gltfClipName) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Animator3D is supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const QString targetId = animationGraphModel_.targetEntityId().isEmpty()
                                 ? selected_
                                 : animationGraphModel_.targetEntityId();
    if (targetId.isEmpty()) {
      throw Error("validation_error", "No animated entity selected");
    }
    const auto authored = findActiveAuthoredEntity(doc, targetId);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.animator3d.has_value()) {
      throw Error("validation_error", "Target entity has no animator3d component");
    }
    const std::string stateStd = stateName.trimmed().toStdString();
    if (stateStd.empty()) {
      throw Error("validation_error", "Animation state name is required");
    }
    auto &anim = *entity.animator3d;
    if (anim.clips.contains(stateStd)) {
      throw Error("validation_error", "Animation state already exists: " + stateStd);
    }
    const QString trimmedClip = gltfClipName.trimmed();
    const std::string clipStd =
        trimmedClip.isEmpty() ? std::string("clip:0") : trimmedClip.toStdString();
    anim.clips.emplace(stateStd, clipStd);
    if (anim.initialClip.empty()) {
      anim.initialClip = stateStd;
    }
    anim.omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, targetId);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::updateAnimationState(const QString &oldStateName,
                                            const QString &newStateName,
                                            const QString &gltfClipName) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Animator3D is supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const QString targetId = animationGraphModel_.targetEntityId().isEmpty()
                                 ? selected_
                                 : animationGraphModel_.targetEntityId();
    if (targetId.isEmpty()) {
      throw Error("validation_error", "No animated entity selected");
    }
    const auto authored = findActiveAuthoredEntity(doc, targetId);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.animator3d.has_value()) {
      throw Error("validation_error", "Target entity has no animator3d component");
    }
    auto &anim = *entity.animator3d;
    const std::string oldStd = oldStateName.trimmed().toStdString();
    const auto it = anim.clips.find(oldStd);
    if (it == anim.clips.end()) {
      throw Error("validation_error", "Animation state not found: " + oldStd);
    }
    const std::string newStd =
        newStateName.trimmed().isEmpty() ? oldStd : newStateName.trimmed().toStdString();
    const std::string clipStd =
        gltfClipName.trimmed().isEmpty() ? it->second : gltfClipName.trimmed().toStdString();
    if (newStd != oldStd) {
      if (anim.clips.contains(newStd)) {
        throw Error("validation_error", "Animation state already exists: " + newStd);
      }
      anim.clips.erase(it);
      anim.clips.emplace(newStd, clipStd);
      if (anim.initialClip == oldStd) {
        anim.initialClip = newStd;
      }
    } else {
      it->second = clipStd;
    }
    anim.omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, targetId);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::removeAnimationState(const QString &stateName) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Animator3D is supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const QString targetId = animationGraphModel_.targetEntityId().isEmpty()
                                 ? selected_
                                 : animationGraphModel_.targetEntityId();
    if (targetId.isEmpty()) {
      throw Error("validation_error", "No animated entity selected");
    }
    const auto authored = findActiveAuthoredEntity(doc, targetId);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.animator3d.has_value()) {
      throw Error("validation_error", "Target entity has no animator3d component");
    }
    auto &anim = *entity.animator3d;
    const std::string stateStd = stateName.trimmed().toStdString();
    const auto it = anim.clips.find(stateStd);
    if (it == anim.clips.end()) {
      throw Error("validation_error", "Animation state not found: " + stateStd);
    }
    anim.clips.erase(it);
    if (anim.clips.empty()) {
      entity.animator3d.reset();
    } else {
      if (anim.initialClip == stateStd) {
        anim.initialClip = anim.clips.begin()->first;
      }
      anim.omittedFields_.reset();
    }

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, targetId);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::setAnimatorInitialClip(const QString &stateName) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Animator3D is supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const QString targetId = animationGraphModel_.targetEntityId().isEmpty()
                                 ? selected_
                                 : animationGraphModel_.targetEntityId();
    if (targetId.isEmpty()) {
      throw Error("validation_error", "No animated entity selected");
    }
    const auto authored = findActiveAuthoredEntity(doc, targetId);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.animator3d.has_value()) {
      throw Error("validation_error", "Target entity has no animator3d component");
    }
    auto &anim = *entity.animator3d;
    const std::string stateStd = stateName.trimmed().toStdString();
    if (!anim.clips.contains(stateStd)) {
      throw Error("validation_error", "Initial clip must exist in animator3d clips: " + stateStd);
    }
    anim.initialClip = stateStd;
    anim.omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, targetId);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::setAnimatorPlaybackRate(double rate) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Animator3D is supported in 3D scenes only");
    }
    if (!std::isfinite(rate)) {
      throw Error("validation_error", "Playback rate must be finite");
    }
    const auto &doc = typedDocument();
    const QString targetId = animationGraphModel_.targetEntityId().isEmpty()
                                 ? selected_
                                 : animationGraphModel_.targetEntityId();
    if (targetId.isEmpty()) {
      throw Error("validation_error", "No animated entity selected");
    }
    const auto authored = findActiveAuthoredEntity(doc, targetId);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.animator3d.has_value()) {
      throw Error("validation_error", "Target entity has no animator3d component");
    }
    entity.animator3d->playbackRate = rate;
    entity.animator3d->omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, targetId);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

bool EditorController::setAnimatorLoop(bool loop) {
  try {
    if (is2D()) {
      throw Error("validation_error", "Animator3D is supported in 3D scenes only");
    }
    const auto &doc = typedDocument();
    const QString targetId = animationGraphModel_.targetEntityId().isEmpty()
                                 ? selected_
                                 : animationGraphModel_.targetEntityId();
    if (targetId.isEmpty()) {
      throw Error("validation_error", "No animated entity selected");
    }
    const auto authored = findActiveAuthoredEntity(doc, targetId);
    auto entity = std::get<schema::NativeGameEntity>(authored);
    if (!entity.animator3d.has_value()) {
      throw Error("validation_error", "Target entity has no animator3d component");
    }
    entity.animator3d->loop = loop;
    entity.animator3d->omittedFields_.reset();

    schema::NativeGameOperationUpdateEntity op;
    op.kind = "updateEntity";
    op.sceneId = sceneForActiveEntity(doc, targetId);
    op.entity = std::move(entity);
    op.omittedFields_.reset();
    commitTyped(std::vector<schema::NativeGameOperation>{std::move(op)}, revision());
    return true;
  } catch (const std::exception &e) {
    return fail(e);
  }
}

} // namespace nodetool::game
